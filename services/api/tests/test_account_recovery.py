import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from pydantic_ai.models.function import FunctionModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker
from test_report_pipeline import db as db  # noqa: PLC0414 - pytest fixture re-export
from test_tenant_auth import AUTH, PASSWORD, account, bearer

from sitetwin_api.account_security import MAX_OTP_ATTEMPTS, AccountSecurity
from sitetwin_api.main import create_app
from sitetwin_api.notifications import EmailNotifier
from sitetwin_api.settings import Settings
from sitetwin_facility_db.models import Facility, PendingSignup, User

NEW_PASSWORD = "a new synthetic passphrase"


def settings_for(tmp_path, **overrides):
    return Settings.model_validate(
        {
            "mcp_auth_token": "synthetic-mcp-key",
            "session_secret": "synthetic-account-signing-key-for-tests",
            "auth_tokens": {},
            "upload_dir": tmp_path,
            "sla_poll_seconds": 0,
            "app_base_url": "https://app.example.com",
        }
        | overrides
    )


@asynccontextmanager
async def client_for(engine, settings, notifier):
    app = create_app(
        settings,
        engine=engine,
        notifier=notifier,
        model=FunctionModel(lambda *_: pytest.fail("Auth must not call the model")),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://api.test"
    ) as client:
        yield client


@pytest.fixture
def outbox(tmp_path):
    messages = []

    def deliver(request):
        assert request.headers["authorization"] == "Bearer synthetic-resend-key"
        messages.append(json.loads(request.content))
        return httpx.Response(200, json={"id": "synthetic-message"})

    def configure(**options):
        settings = settings_for(
            tmp_path,
            email_provider="resend",
            resend_api_key="synthetic-resend-key",
            resend_from_email="sitetwin@example.com",
            **options,
        )
        notifier = EmailNotifier(settings, transport=httpx.MockTransport(deliver))
        return settings, notifier, messages

    return configure


async def test_default_registration_returns_an_instant_session(db, outbox):
    settings, notifier, messages = outbox()
    assert not settings.require_email_verification
    async with client_for(db, settings, notifier) as client:
        result = await client.post(f"{AUTH}/register", json=account("instant"))
        assert result.status_code == 201
        reply = await client.get(
            f"{AUTH}/me", headers=bearer(result.json()["access_token"])
        )
        assert reply.status_code == 200
        assert reply.json()["role"] == "manager"
    assert messages == []


async def test_password_reset_is_generic_hashed_single_use_and_revokes_sessions(
    db, outbox
):
    settings, notifier, messages = outbox()
    body = account("recovery")
    async with client_for(db, settings, notifier) as client:
        registered = await client.post(f"{AUTH}/register", json=body)
        original_session = bearer(registered.json()["access_token"])
        requested = await client.post(
            f"{AUTH}/forgot-password", json={"email": body["email"].upper()}
        )
        unknown = await client.post(
            f"{AUTH}/forgot-password", json={"email": "unknown@example.com"}
        )
        repeat = await client.post(
            f"{AUTH}/forgot-password", json={"email": body["email"]}
        )
        assert requested.status_code == unknown.status_code == repeat.status_code == 200
        assert requested.json() == unknown.json() == repeat.json()
        assert len(messages) == 1
        assert messages[0]["to"] == [body["email"]]
        link = next(
            line
            for line in messages[0]["text"].splitlines()
            if line.startswith("https://")
        )
        assert link.startswith("https://app.example.com/reset-password?token=")
        assert "SiteTwin · Facility Operations" in messages[0]["html"]
        assert f'href="{link}"' in messages[0]["html"]
        token = link.split("token=", 1)[1]
        assert token not in requested.text
        async with async_sessionmaker(db)() as session:
            user = await session.scalar(select(User).where(User.email == body["email"]))
            assert user.reset_token_hash and user.reset_token_hash != token
            expiry = user.reset_expires_at.replace(tzinfo=UTC)
            assert 890 <= (expiry - datetime.now(UTC)).total_seconds() <= 900

        change = {"token": token, "new_password": NEW_PASSWORD}
        assert (
            await client.post(f"{AUTH}/reset-password", json=change)
        ).status_code == 204
        assert (
            await client.post(f"{AUTH}/reset-password", json=change)
        ).status_code == 400
        assert (
            await client.get(f"{AUTH}/me", headers=original_session)
        ).status_code == 401
        login = {"email": body["email"], "password": PASSWORD}
        assert (await client.post(f"{AUTH}/login", json=login)).status_code == 401
        login["password"] = NEW_PASSWORD
        assert (await client.post(f"{AUTH}/login", json=login)).status_code == 200


async def test_expired_password_reset_rejects_token(db, outbox):
    settings, notifier, messages = outbox()
    body = account("expired")
    async with client_for(db, settings, notifier) as client:
        assert (await client.post(f"{AUTH}/register", json=body)).status_code == 201
        await client.post(f"{AUTH}/forgot-password", json={"email": body["email"]})
        token = messages[0]["text"].split("token=", 1)[1].splitlines()[0]
        async with async_sessionmaker(db).begin() as session:
            user = await session.scalar(select(User).where(User.email == body["email"]))
            user.reset_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        reply = await client.post(
            f"{AUTH}/reset-password",
            json={"token": token, "new_password": NEW_PASSWORD},
        )
        assert reply.status_code == 400
        assert (
            await client.post(
                f"{AUTH}/login", json={"email": body["email"], "password": PASSWORD}
            )
        ).status_code == 200


async def test_otp_expiry_resend_rotation_and_activation(db, outbox, monkeypatch):
    codes = iter(("012345", "234567"))
    monkeypatch.setattr(AccountSecurity, "code", staticmethod(lambda: next(codes)))
    settings, notifier, messages = outbox(require_email_verification=True)
    body = account("otp")
    async with client_for(db, settings, notifier) as client:
        pending = await client.post(f"{AUTH}/register", json=body)
        assert pending.status_code == 202
        signup_id = pending.json()["signup_id"]
        assert set(pending.json()) == {"signup_id"}
        assert "012345" in messages[0]["text"]
        assert "012345" in messages[0]["html"]
        assert "Verification code" in messages[0]["html"]
        assert 'href="https://app.example.com/"' in messages[0]["html"]
        assert "012345" not in pending.text
        assert (
            await client.post(
                f"{AUTH}/login", json={"email": body["email"], "password": PASSWORD}
            )
        ).status_code == 401
        assert (
            await client.post(f"{AUTH}/request-otp", json={"signup_id": signup_id})
        ).status_code == 429
        async with async_sessionmaker(db).begin() as session:
            stored = await session.get(PendingSignup, UUID(signup_id))
            assert stored.otp_hash != "012345"
            assert stored.password_hash.startswith("scrypt-v1:")
            assert "password" not in stored.details
            assert stored.otp_expires_at - stored.sent_at == timedelta(minutes=10)
            assert (
                await session.scalar(
                    select(Facility.id).where(Facility.slug == body["facility_slug"])
                )
                is None
            )
            stored.sent_at -= timedelta(minutes=11)
            stored.otp_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        confirm = {"signup_id": signup_id, "code": "012345"}
        assert (
            await client.post(f"{AUTH}/verify-otp", json=confirm)
        ).status_code == 400
        assert (
            await client.post(f"{AUTH}/request-otp", json={"signup_id": signup_id})
        ).status_code == 204
        assert "234567" in messages[1]["text"]
        assert (
            await client.post(f"{AUTH}/verify-otp", json=confirm)
        ).status_code == 400
        confirm["code"] = "234567"
        verified = await client.post(f"{AUTH}/verify-otp", json=confirm)
        assert verified.status_code == 200, verified.text
        assert verified.json()["user"]["facility"]["slug"] == body["facility_slug"]
        assert (
            await client.post(f"{AUTH}/verify-otp", json=confirm)
        ).status_code == 400
    async with async_sessionmaker(db)() as session:
        assert await session.get(PendingSignup, UUID(signup_id)) is None


async def test_otp_attempt_limit_also_protects_facility_join(db, outbox, monkeypatch):
    monkeypatch.setattr(AccountSecurity, "code", staticmethod(lambda: "063278"))
    settings, notifier, messages = outbox(require_email_verification=True)
    async with client_for(db, settings, notifier) as client:
        join = {
            "name": "Synthetic Technician",
            "email": "tech@example.com",
            "password": PASSWORD,
            "facility_slug": "demo-building",
            "role": "technician",
            "trade": "plumbing",
        }
        start = await client.post(f"{AUTH}/join", json=join)
        assert start.status_code == 202
        assert messages[0]["to"] == [join["email"]]
        confirm = {"signup_id": start.json()["signup_id"], "code": "999999"}
        for _ in range(MAX_OTP_ATTEMPTS):
            assert (
                await client.post(f"{AUTH}/verify-otp", json=confirm)
            ).status_code == 400
        confirm["code"] = "063278"
        assert (
            await client.post(f"{AUTH}/verify-otp", json=confirm)
        ).status_code == 400
        assert (
            await client.post(
                f"{AUTH}/request-otp", json={"signup_id": confirm["signup_id"]}
            )
        ).status_code == 400
        assert (
            await client.post(
                f"{AUTH}/login", json={"email": join["email"], "password": PASSWORD}
            )
        ).status_code == 401
    assert len(messages) == 1
