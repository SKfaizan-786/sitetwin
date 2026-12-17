import hmac
import logging
from datetime import timedelta
from secrets import randbelow, token_urlsafe
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.exc import SQLAlchemyError

from sitetwin_api.email_templates import branded_email
from sitetwin_api.notifications import EmailNotifier
from sitetwin_api.repository import Repository, utc
from sitetwin_facility_db.models import PendingSignup, User

RESET_TTL = timedelta(minutes=15)
OTP_TTL = timedelta(minutes=10)
SIGNUP_TTL = timedelta(minutes=30)
SEND_INTERVAL = timedelta(minutes=1)
MAX_OTP_ATTEMPTS = 5
MAX_OTP_SENDS = 3
INVALID_OTP = "Invalid or expired verification code"
logger = logging.getLogger(__name__)


class AccountSecurity:
    def __init__(self, repo: Repository, notifier: EmailNotifier, secret: str) -> None:
        self.repo = repo
        self.notifier = notifier
        self.secret = secret.encode()

    def digest(self, value: str) -> str:
        return hmac.digest(self.secret, value.encode(), "sha256").hex()

    def reset_digest(self, token: str) -> str:
        return self.digest(f"reset:{token}")

    async def send_reset(self, email: str) -> None:
        token = token_urlsafe(32)
        try:
            async with self.repo.write() as session:
                user = await session.scalar(
                    select(User).where(User.email == email).with_for_update()
                )
                if user is None:
                    return
                now = await self.repo.now(session)
                if (
                    user.reset_expires_at
                    and utc(user.reset_expires_at) > now + RESET_TTL - SEND_INTERVAL
                ):
                    return
                user.reset_token_hash = self.reset_digest(token)
                user.reset_expires_at = now + RESET_TTL
        except SQLAlchemyError:
            logger.warning("Account recovery could not save a reset request")
            return
        link = f"{self.notifier.workspace_url.rstrip('/')}/reset-password?token={token}"
        subject = "Reset your SiteTwin password"
        expiry = "Use this link within 15 minutes to reset your password"
        ignore = "If you did not request a password reset, you can ignore this email."
        await self.notifier.send(
            email,
            subject,
            f"{expiry}:\n{link}\n\n{ignore}",
            f"password-reset/{uuid4()}",
            sensitive=True,
            html_body=branded_email(
                subject, f"{expiry}.\n\n{ignore}", link, "Reset password"
            ),
        )

    async def start_signup(
        self, email: str, kind: str, details: dict, password_hash: str
    ) -> PendingSignup:
        code = self.code()
        async with self.repo.write() as session:
            if self.repo.postgres:
                # Serialize new signups for the same address across API workers.
                await session.execute(
                    select(func.pg_advisory_xact_lock(func.hashtext(email)))
                )
            now = await self.repo.now(session)
            await session.execute(
                delete(PendingSignup).where(
                    PendingSignup.created_at <= now - SIGNUP_TTL
                )
            )
            if await session.scalar(select(User.id).where(User.email == email)):
                raise HTTPException(409, "Email is already in use")
            if await session.scalar(
                select(PendingSignup.id)
                .where(
                    PendingSignup.email == email,
                    PendingSignup.sent_at > now - SEND_INTERVAL,
                )
                .limit(1)
            ):
                raise HTTPException(
                    429, "A code was recently sent. Please try again shortly."
                )
            signup_id = uuid4()
            signup = PendingSignup(
                id=signup_id,
                email=email,
                kind=kind,
                details=details,
                password_hash=password_hash,
                otp_hash=self.otp_digest(signup_id, code),
                otp_expires_at=now + OTP_TTL,
                created_at=now,
                sent_at=now,
            )
            session.add(signup)
        await self.send_otp(signup, code)
        return signup

    async def resend_otp(self, signup_id: UUID) -> None:
        async with self.repo.write() as session:
            signup = await session.get(PendingSignup, signup_id, with_for_update=True)
            now = await self.repo.now(session)
            if signup is None or utc(signup.created_at) + SIGNUP_TTL <= now:
                raise HTTPException(400, "Registration expired. Start signup again.")
            if signup.attempts >= MAX_OTP_ATTEMPTS or signup.sends >= MAX_OTP_SENDS:
                raise HTTPException(
                    400, "Verification limit reached. Start signup again."
                )
            if utc(signup.sent_at) + SEND_INTERVAL > now:
                raise HTTPException(
                    429, "A code was recently sent. Please try again shortly."
                )
            code = self.code()
            digest = self.otp_digest(signup_id, code)
            while digest == signup.otp_hash:
                code = self.code()
                digest = self.otp_digest(signup_id, code)
            signup.otp_hash = digest
            signup.otp_expires_at = min(
                now + OTP_TTL, utc(signup.created_at) + SIGNUP_TTL
            )
            signup.sent_at = now
            signup.sends += 1
        await self.send_otp(signup, code)

    async def send_otp(self, signup: PendingSignup, code: str) -> None:
        subject = "Verify your SiteTwin email"
        await self.notifier.send(
            signup.email,
            subject,
            f"Your SiteTwin verification code is {code}. Use it within 10 minutes.",
            f"signup-otp/{signup.id}/{signup.sends}",
            sensitive=True,
            html_body=branded_email(
                subject,
                "Enter this code on the signup page within 10 minutes.",
                self.notifier.workspace_url,
                rows=(("Verification code", code),),
            ),
        )

    def otp_digest(self, signup_id: UUID, code: str) -> str:
        return self.digest(f"otp:{signup_id}:{code}")

    @staticmethod
    def code() -> str:
        return f"{randbelow(1_000_000):06d}"
