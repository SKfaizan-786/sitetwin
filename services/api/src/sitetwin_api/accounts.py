import asyncio
from datetime import UTC, datetime, timedelta
from hashlib import scrypt
from secrets import compare_digest, token_bytes
from typing import Annotated, Literal
from uuid import UUID, uuid4

import jwt
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Request,
    Response,
)
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, EmailStr, StringConstraints
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from sitetwin_api.account_security import INVALID_OTP, MAX_OTP_ATTEMPTS, AccountSecurity
from sitetwin_api.auth import (
    SESSION_AUDIENCE,
    SESSION_ISSUER,
    SESSION_SECONDS,
    ReportRateLimiter,
    allow,
    authenticated,
    session_key,
    user_principal,
)
from sitetwin_api.intake import Code, ZoneTag
from sitetwin_api.notifications import EmailNotifier
from sitetwin_api.repository import ACTIVE_STATUSES, MissingRecord, Repository, utc
from sitetwin_api.settings import Principal, Role, Settings
from sitetwin_api.views import ZoneView
from sitetwin_contracts.mcp import Domain
from sitetwin_facility_db.models import (
    Facility,
    PendingSignup,
    Technician,
    User,
    WorkOrder,
    Zone,
)

Manager = Annotated[Principal, Depends(allow("manager"))]
Authenticated = Annotated[Principal, Depends(authenticated)]
Label = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=160,
        pattern=r"^[^\x00-\x1f\x7f]+$",
    ),
]
Slug = Annotated[
    str,
    StringConstraints(min_length=1, max_length=80, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$"),
]
Password = Annotated[str, StringConstraints(min_length=12, max_length=256)]


class AccountInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LoginInput(AccountInput):
    email: EmailStr
    password: Annotated[str, StringConstraints(min_length=1, max_length=256)]


class CurrentPasswordInput(AccountInput):
    current_password: Annotated[str, StringConstraints(min_length=1, max_length=256)]


class TransferManagementInput(CurrentPasswordInput):
    successor_id: UUID


class ChangePasswordInput(CurrentPasswordInput):
    new_password: Password


class UpdateProfileInput(AccountInput):
    name: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True,
            min_length=2,
            max_length=80,
            pattern=r"^[^\x00-\x1f\x7f]+$",
        ),
    ]


class RegisterDetails(AccountInput):
    name: Label
    facility_name: Label
    facility_slug: Slug
    address_label: Label


class RegisterInput(RegisterDetails):
    email: EmailStr
    password: Password


class JoinDetails(AccountInput):
    name: Label
    facility_slug: Slug
    role: Literal["resident", "guard", "technician"]
    trade: Domain | None = None


class JoinInput(JoinDetails):
    email: EmailStr
    password: Password


class ForgotPasswordInput(AccountInput):
    email: EmailStr


class ResetPasswordInput(AccountInput):
    token: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]
    new_password: Password


class SignupChallenge(AccountInput):
    signup_id: UUID


class VerifyOtpInput(SignupChallenge):
    code: Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]


class TechnicianInput(AccountInput):
    name: Label
    email: EmailStr
    trade: Domain
    password: Password


class ZoneInput(ZoneTag):
    label: Label
    svg_element_id: Code | None = None


class FacilityView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    slug: str
    address_label: str


class Profile(BaseModel):
    trade: Domain | None = None
    id: UUID | None
    subject: str
    name: str | None
    email: str | None
    role: Role
    technician_id: UUID | None
    facility: FacilityView

    @classmethod
    def from_records(
        cls,
        principal: Principal,
        facility: Facility,
        user: User | None,
    ) -> "Profile":
        return cls(
            id=principal.user_id,
            subject=principal.subject,
            name=user.name if user else None,
            email=user.email if user else None,
            role=principal.role,
            facility=FacilityView.model_validate(facility),
            technician_id=UUID(principal.subject)
            if principal.role == "technician"
            else None,
        )


class SessionView(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int = SESSION_SECONDS
    user: Profile


class TechnicianView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    display_name: str
    email: str | None
    trade: Domain
    active: bool
    on_duty: bool


class ResidentOrGuardView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    email: str
    role: Literal["resident", "guard"]
    created_at: datetime


class FacilityMembers(BaseModel):
    technicians: list[TechnicianView]
    residents_and_guards: list[ResidentOrGuardView]


def derive_password(password: str, salt: bytes) -> bytes:
    return scrypt(
        password.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024**2, dklen=32
    )


def issue_session(
    key: str, user: User, facility: Facility, response: Response
) -> SessionView:
    now = datetime.now(UTC)
    response.headers["Cache-Control"] = "no-store"
    token = jwt.encode(
        {
            "sub": str(user.id),
            "iss": SESSION_ISSUER,
            "aud": SESSION_AUDIENCE,
            "ver": user.session_version,
            "iat": now,
            "exp": now + timedelta(seconds=SESSION_SECONDS),
        },
        key,
        algorithm="HS256",
    )
    return SessionView(
        access_token=token,
        user=Profile.from_records(user_principal(user), facility, user),
    )


async def create_account(
    session: AsyncSession,
    body: RegisterDetails | JoinDetails,
    email: str,
    password_hash: str,
) -> tuple[User, Facility]:
    if isinstance(body, RegisterDetails):
        facility = Facility(
            id=uuid4(),
            name=body.facility_name,
            slug=body.facility_slug,
            address_label=body.address_label,
        )
        session.add(facility)
        await session.flush()
        role, trade = "manager", None
    else:
        facility = await session.scalar(
            select(Facility).where(Facility.slug == body.facility_slug)
        )
        if facility is None:
            raise HTTPException(404, "Unknown facility join code")
        role, trade = body.role, body.trade
    user = User(
        id=uuid4(),
        facility_id=facility.id,
        name=body.name,
        email=email,
        role=role,
        password_hash=password_hash,
    )
    if trade is not None:
        tech = Technician(
            id=uuid4(),
            facility_id=facility.id,
            display_name=user.name,
            email=email,
            trade=trade,
        )
        session.add(tech)
        await session.flush()
        user.technician_id = tech.id
    session.add(user)
    return user, facility


def account_routes(
    repo: Repository, settings: Settings, notifier: EmailNotifier
) -> APIRouter:
    router = APIRouter(prefix="/api/v1")
    limiter = ReportRateLimiter(settings, credentials=True)
    recovery_limiter = ReportRateLimiter(settings, credentials=True)
    otp_limiter = ReportRateLimiter(settings, credentials=True)
    security = AccountSecurity(
        repo, notifier, settings.session_secret.get_secret_value()
    )
    password_slots = asyncio.Semaphore(4)

    def signing_key() -> str:
        if key := session_key(settings):
            return key
        raise HTTPException(503, "Session authentication is unavailable")

    async def derive(password: str, salt: bytes) -> bytes:
        async with password_slots:
            return await run_in_threadpool(derive_password, password, salt)

    async def hash_password(password: str) -> str:
        salt = token_bytes(16)
        return f"scrypt-v1:{salt.hex()}:{(await derive(password, salt)).hex()}"

    async def signup(
        body: RegisterInput | JoinInput, request: Request, response: Response
    ) -> SessionView | SignupChallenge:
        limiter.check(request)
        key = signing_key()
        registering = isinstance(body, RegisterInput)
        if not registering and (body.role == "technician") != (body.trade is not None):
            raise HTTPException(422, "Select a trade only for a technician")
        email = body.email.casefold()
        password_hash = await hash_password(body.password)
        if settings.require_email_verification:
            async with repo.sessions() as session:
                facility_id = await session.scalar(
                    select(Facility.id).where(Facility.slug == body.facility_slug)
                )
            if registering and facility_id is not None:
                raise HTTPException(409, "Email or facility slug is already in use")
            if not registering and facility_id is None:
                raise HTTPException(404, "Unknown facility join code")
            pending = await security.start_signup(
                email,
                "register" if registering else "join",
                body.model_dump(mode="json", exclude={"email", "password"}),
                password_hash,
            )
            response.status_code = 202
            response.headers["Cache-Control"] = "no-store"
            return SignupChallenge(signup_id=pending.id)

        try:
            async with repo.sessions.begin() as session:
                user, facility = await create_account(
                    session, body, email, password_hash
                )
        except IntegrityError:
            raise HTTPException(
                409, "Email or facility slug is already in use"
            ) from None
        return issue_session(key, user, facility, response)

    @router.post(
        "/auth/register",
        tags=["Auth"],
        status_code=201,
        responses={202: {"model": SignupChallenge}},
    )
    async def register(
        body: RegisterInput, request: Request, response: Response
    ) -> SessionView | SignupChallenge:
        return await signup(body, request, response)

    @router.post(
        "/auth/join",
        tags=["Auth"],
        status_code=201,
        responses={202: {"model": SignupChallenge}},
    )
    async def join(
        body: JoinInput, request: Request, response: Response
    ) -> SessionView | SignupChallenge:
        return await signup(body, request, response)

    @router.post("/auth/request-otp", tags=["Auth"], status_code=204)
    async def request_otp(body: SignupChallenge, request: Request) -> Response:
        otp_limiter.check(request)
        await security.resend_otp(body.signup_id)
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    @router.post("/auth/verify-otp", tags=["Auth"])
    async def verify_otp(
        body: VerifyOtpInput, request: Request, response: Response
    ) -> SessionView:
        otp_limiter.check(request)
        key = signing_key()
        try:
            async with repo.write() as session:
                pending = await session.get(
                    PendingSignup, body.signup_id, with_for_update=True
                )
                if (
                    pending is None
                    or utc(pending.otp_expires_at) <= await repo.now(session)
                    or pending.attempts >= MAX_OTP_ATTEMPTS
                ):
                    raise HTTPException(400, INVALID_OTP)
                matches = compare_digest(
                    pending.otp_hash, security.otp_digest(pending.id, body.code)
                )
                if matches:
                    details_type = (
                        RegisterDetails if pending.kind == "register" else JoinDetails
                    )
                    user, facility = await create_account(
                        session,
                        details_type.model_validate(pending.details),
                        pending.email,
                        pending.password_hash,
                    )
                    await session.delete(pending)
                else:
                    pending.attempts += 1
        except IntegrityError:
            raise HTTPException(
                409, "Email or facility slug is already in use"
            ) from None
        if not matches:
            raise HTTPException(400, INVALID_OTP)
        return issue_session(key, user, facility, response)

    @router.post("/auth/forgot-password", tags=["Auth"])
    async def forgot_password(
        body: ForgotPasswordInput,
        request: Request,
        response: Response,
        background: BackgroundTasks,
    ) -> dict[str, str]:
        try:
            recovery_limiter.check(request)
        except HTTPException:
            pass  # Throttled requests receive the same response without queuing a send.
        else:
            background.add_task(security.send_reset, body.email.casefold())
        response.headers["Cache-Control"] = "no-store"
        return {
            "message": "If an account exists for that email, we'll send a reset link."
        }

    @router.post("/auth/reset-password", tags=["Auth"], status_code=204)
    async def reset_password(body: ResetPasswordInput, request: Request) -> Response:
        recovery_limiter.check(request)
        digest = security.reset_digest(body.token)
        async with repo.write() as session:
            user = await session.scalar(
                select(User).where(User.reset_token_hash == digest).with_for_update()
            )
            if (
                user is None
                or user.reset_expires_at is None
                or utc(user.reset_expires_at) <= await repo.now(session)
            ):
                raise HTTPException(400, "Invalid or expired reset link")
            user.password_hash = await hash_password(body.new_password)
            user.reset_token_hash = user.reset_expires_at = None
            user.session_version += 1
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    @router.post("/auth/login", tags=["Auth"])
    async def login(
        body: LoginInput, request: Request, response: Response
    ) -> SessionView:
        limiter.check(request)
        key = signing_key()
        async with repo.sessions() as session:
            row = (
                await session.execute(
                    select(User, Facility)
                    .join(Facility, User.facility_id == Facility.id)
                    .where(User.email == body.email.casefold())
                )
            ).one_or_none()
        version, salt, expected = (
            row.User.password_hash.split(":")
            if row
            else ("scrypt-v1", "00" * 16, "00" * 32)
        )
        actual = await derive(body.password, bytes.fromhex(salt))
        if (
            not compare_digest(actual, bytes.fromhex(expected))
            or row is None
            or version != "scrypt-v1"
        ):
            raise HTTPException(401, "Invalid email or password")
        return issue_session(key, row.User, row.Facility, response)

    async def verify_current_password(user: User, password: str) -> None:
        version, salt, expected = user.password_hash.split(":")
        actual = await derive(password, bytes.fromhex(salt))
        if version != "scrypt-v1" or not compare_digest(
            actual, bytes.fromhex(expected)
        ):
            raise HTTPException(400, "Current password is incorrect")

    @router.post("/auth/change-password", tags=["Auth"], status_code=204)
    async def change_password(
        body: ChangePasswordInput, principal: Authenticated, request: Request
    ) -> Response:
        if principal.user_id is None:
            raise HTTPException(403, "A signed-in account is required")
        limiter.check(request)
        async with repo.sessions.begin() as session:
            user = await session.scalar(
                select(User)
                .where(
                    User.id == principal.user_id,
                    User.facility_id == principal.facility_id,
                )
                .with_for_update()
            )
            if user is None:
                raise HTTPException(401, "Authentication required")
            await verify_current_password(user, body.current_password)
            user.password_hash = await hash_password(body.new_password)
            user.reset_token_hash = user.reset_expires_at = None
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    @router.get("/auth/me", tags=["Auth"])
    async def me(principal: Authenticated, response: Response) -> Profile:
        async with repo.sessions() as session:
            facility = await session.get(Facility, principal.facility_id)
            if facility is None:
                raise MissingRecord
            user = (
                await session.get(User, principal.user_id)
                if principal.user_id
                else None
            )
            if principal.user_id and user is None:
                raise HTTPException(401, "Authentication required")
            profile = Profile.from_records(principal, facility, user)
            if profile.technician_id:
                technician = await session.get(Technician, profile.technician_id)
                if technician and technician.facility_id == facility.id:
                    profile.trade = technician.trade
        response.headers["Cache-Control"] = "no-store"
        return profile

    @router.patch("/auth/me", tags=["Auth"])
    async def update_profile(
        body: UpdateProfileInput, principal: Authenticated, response: Response
    ) -> Profile:
        if principal.user_id is None:
            raise HTTPException(403, "A signed-in account is required")
        async with repo.write() as session:
            user = await session.scalar(
                select(User)
                .where(
                    User.id == principal.user_id,
                    User.facility_id == principal.facility_id,
                )
                .with_for_update()
            )
            if user is None:
                raise HTTPException(401, "Authentication required")
            facility = await session.get(Facility, user.facility_id)
            if facility is None:
                raise MissingRecord
            user.name = body.name
            profile = Profile.from_records(user_principal(user), facility, user)
            if user.technician_id:
                technician = await session.scalar(
                    select(Technician)
                    .where(
                        Technician.id == user.technician_id,
                        Technician.facility_id == user.facility_id,
                    )
                    .with_for_update()
                )
                if technician is not None:
                    technician.display_name = user.name
                    profile.trade = technician.trade
        response.headers["Cache-Control"] = "no-store"
        return profile

    @router.post("/facility/transfer-management", tags=["Facility"], status_code=204)
    async def transfer_management(
        body: TransferManagementInput, principal: Manager, request: Request
    ) -> Response:
        if principal.user_id is None:
            raise HTTPException(403, "A signed-in account is required")
        limiter.check(request)
        async with repo.write() as session:
            # Serialize with deletion and other handoffs before rechecking both roles.
            await session.scalar(
                select(Facility.id)
                .where(Facility.id == principal.facility_id)
                .with_for_update()
            )
            manager = await session.scalar(
                select(User)
                .where(
                    User.facility_id == principal.facility_id,
                    User.id == principal.user_id,
                    User.role == "manager",
                )
                .with_for_update()
            )
            if manager is None:
                raise HTTPException(403, "Manager access required")
            await verify_current_password(manager, body.current_password)
            successor = await session.scalar(
                select(User)
                .where(
                    User.facility_id == principal.facility_id,
                    User.id == body.successor_id,
                    User.role.in_(("resident", "guard")),
                )
                .with_for_update()
            )
            if successor is None:
                raise HTTPException(
                    409, "Choose a current resident or guard of this facility."
                )
            successor.role = "manager"
            manager.role = "resident"
            for account in (manager, successor):
                account.session_version += 1
                account.reset_token_hash = account.reset_expires_at = None
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    @router.delete("/auth/me", tags=["Auth"], status_code=204)
    async def delete_account(
        body: CurrentPasswordInput, principal: Authenticated, request: Request
    ) -> Response:
        if principal.user_id is None:
            raise HTTPException(403, "A signed-in account is required")
        limiter.check(request)
        async with repo.write() as session:
            if repo.postgres:
                # Serialize deletion with management transfers before checking the role.
                await session.scalar(
                    select(Facility.id)
                    .where(Facility.id == principal.facility_id)
                    .with_for_update()
                )
            user = await session.scalar(
                select(User)
                .where(
                    User.id == principal.user_id,
                    User.facility_id == principal.facility_id,
                )
                .with_for_update()
            )
            if user is None:
                raise HTTPException(401, "Authentication required")
            await verify_current_password(user, body.current_password)
            if user.role == "manager":
                raise HTTPException(
                    409, "Transfer management before deleting your account."
                )
            await session.execute(
                update(WorkOrder)
                .where(
                    WorkOrder.facility_id == user.facility_id,
                    WorkOrder.reporter_ref == principal.subject,
                )
                .values(reporter_ref="deleted-account")
            )
            if user.technician_id:
                # Manual and automatic dispatch lock this roster row before assigning.
                await session.scalar(
                    select(Technician.id)
                    .where(
                        Technician.id == user.technician_id,
                        Technician.facility_id == user.facility_id,
                    )
                    .with_for_update()
                )
                unfinished = select(WorkOrder.id).where(
                    WorkOrder.facility_id == user.facility_id,
                    WorkOrder.technician_id == user.technician_id,
                    WorkOrder.status.in_(ACTIVE_STATUSES),
                    WorkOrder.repair_completed_at.is_(None),
                )
                if await session.scalar(select(unfinished.exists())):
                    raise HTTPException(
                        409,
                        "Cannot delete account while you have active assigned work orders. "
                        "Complete them or contact your facility manager first.",
                    )
                await session.execute(
                    update(Technician)
                    .where(
                        Technician.id == user.technician_id,
                        Technician.facility_id == user.facility_id,
                    )
                    .values(active=False, on_duty=False, email=None)
                )
            # Authentication checks the user row on every request, revoking all tokens.
            await session.delete(user)
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    @router.get("/facility", tags=["Facility"])
    async def facility(principal: Authenticated) -> FacilityView:
        async with repo.sessions() as session:
            record = await session.get(Facility, principal.facility_id)
            if record is None:
                raise MissingRecord
            return FacilityView.model_validate(record)

    @router.post("/facility/zones", tags=["Facility"], status_code=201)
    async def add_zone(body: ZoneInput, principal: Manager) -> ZoneView:
        zone_id = uuid4()
        zone = Zone(
            id=zone_id,
            facility_id=principal.facility_id,
            label=body.label,
            building_code=body.building_code,
            floor_code=body.floor_code,
            zone_code=body.zone_code,
            svg_element_id=body.svg_element_id or f"zone-{zone_id}",
        )
        try:
            async with repo.sessions.begin() as session:
                session.add(zone)
        except IntegrityError:
            raise HTTPException(
                409, "Zone location or SVG element already exists"
            ) from None
        return ZoneView.model_validate(zone, from_attributes=True).model_copy(
            update={"updated_at": utc(zone.updated_at)}
        )

    @router.delete("/facility/zones/{zone_id}", tags=["Facility"], status_code=204)
    async def delete_zone(zone_id: UUID, principal: Manager) -> Response:
        if principal.user_id is None:
            raise HTTPException(403, "A signed-in account is required")
        zone_scope = (Zone.id == zone_id, Zone.facility_id == principal.facility_id)
        history = (
            select(WorkOrder.id)
            .where(
                WorkOrder.zone_id == zone_id,
                WorkOrder.facility_id == principal.facility_id,
            )
            .exists()
        )
        conflict = "Cannot delete a zone that has existing incident history."
        try:
            async with repo.sessions.begin() as session:
                deleted = await session.scalar(
                    delete(Zone).where(*zone_scope, ~history).returning(Zone.id)
                )
                if deleted is None:
                    if await session.scalar(select(Zone.id).where(*zone_scope)) is None:
                        raise MissingRecord
                    raise HTTPException(409, conflict)
        except IntegrityError as exc:
            # A concurrent incident may have acquired the zone foreign key first.
            if getattr(exc.orig, "sqlstate", None) != "23503":
                raise
            raise HTTPException(409, conflict) from None
        return Response(status_code=204)

    @router.get("/facility/technicians", tags=["Facility"])
    async def technicians(principal: Manager) -> list[TechnicianView]:
        async with repo.sessions() as session:
            rows = await session.scalars(
                select(Technician)
                .where(Technician.facility_id == principal.facility_id)
                .order_by(Technician.display_name, Technician.id)
            )
            return [TechnicianView.model_validate(row) for row in rows]

    @router.get("/facility/members", tags=["Facility"])
    async def members(principal: Manager) -> FacilityMembers:
        roster = await technicians(principal)
        async with repo.sessions() as session:
            rows = await session.scalars(
                select(User)
                .where(
                    User.facility_id == principal.facility_id,
                    User.role.in_(("resident", "guard")),
                )
                .order_by(User.name, User.id)
            )
            return FacilityMembers(
                technicians=roster,
                residents_and_guards=[
                    ResidentOrGuardView.model_validate(row) for row in rows
                ],
            )

    @router.post("/facility/technicians", tags=["Facility"], status_code=201)
    async def add_technician(
        body: TechnicianInput, principal: Manager
    ) -> TechnicianView:
        tech = Technician(
            id=uuid4(),
            facility_id=principal.facility_id,
            display_name=body.name,
            email=body.email.casefold(),
            trade=body.trade,
        )
        user = User(
            id=uuid4(),
            facility_id=tech.facility_id,
            technician_id=tech.id,
            email=tech.email,
            name=tech.display_name,
            role="technician",
            password_hash=await hash_password(body.password),
        )
        try:
            # Committing the eligible roster entry also makes matching orders
            # with a roster-miss receipt visible to assignment recovery.
            async with repo.sessions.begin() as session:
                session.add(tech)
                await session.flush()
                session.add(user)
        except IntegrityError:
            raise HTTPException(409, "Email is already in use") from None
        return TechnicianView.model_validate(tech)

    return router
