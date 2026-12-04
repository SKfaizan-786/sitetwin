import asyncio
from datetime import UTC, datetime, timedelta
from hashlib import scrypt
from secrets import compare_digest, token_bytes
from typing import Annotated, Literal
from uuid import UUID, uuid4

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, EmailStr, StringConstraints
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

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
from sitetwin_api.repository import MissingRecord, Repository, utc
from sitetwin_api.settings import Principal, Role, Settings
from sitetwin_api.views import ZoneView
from sitetwin_contracts.mcp import Domain
from sitetwin_facility_db.models import Facility, Technician, User, Zone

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


class ChangePasswordInput(AccountInput):
    current_password: Annotated[str, StringConstraints(min_length=1, max_length=256)]
    new_password: Password


class RegisterInput(AccountInput):
    name: Label
    email: EmailStr
    password: Password
    facility_name: Label
    facility_slug: Slug
    address_label: Label


class JoinInput(AccountInput):
    name: Label
    email: EmailStr
    password: Password
    facility_slug: Slug
    role: Literal["resident", "guard", "technician"]
    trade: Domain | None = None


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


def account_routes(repo: Repository, settings: Settings) -> APIRouter:
    router = APIRouter(prefix="/api/v1")
    limiter = ReportRateLimiter(settings, credentials=True)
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

    @router.post("/auth/register", tags=["Auth"], status_code=201)
    async def register(
        body: RegisterInput, request: Request, response: Response
    ) -> SessionView:
        limiter.check(request)
        key = signing_key()
        facility = Facility(
            id=uuid4(),
            name=body.facility_name,
            slug=body.facility_slug,
            address_label=body.address_label,
        )
        user = User(
            id=uuid4(),
            name=body.name,
            email=body.email.casefold(),
            facility_id=facility.id,
            role="manager",
            password_hash=await hash_password(body.password),
        )
        try:
            async with repo.sessions.begin() as session:
                session.add(facility)
                await session.flush()
                session.add(user)
        except IntegrityError:
            raise HTTPException(
                409, "Email or facility slug is already in use"
            ) from None
        return issue_session(key, user, facility, response)

    @router.post("/auth/join", tags=["Auth"], status_code=201)
    async def join(
        body: JoinInput, request: Request, response: Response
    ) -> SessionView:
        limiter.check(request)
        key = signing_key()
        if (body.role == "technician") != (body.trade is not None):
            raise HTTPException(422, "Select a trade only for a technician")
        password_hash = await hash_password(body.password)
        try:
            async with repo.sessions.begin() as session:
                facility = await session.scalar(
                    select(Facility).where(Facility.slug == body.facility_slug)
                )
                if facility is None:
                    raise HTTPException(404, "Unknown facility join code")
                user = User(
                    id=uuid4(),
                    facility_id=facility.id,
                    name=body.name,
                    email=body.email.casefold(),
                    role=body.role,
                    password_hash=password_hash,
                )
                if body.trade is not None:
                    tech = Technician(
                        id=uuid4(),
                        facility_id=facility.id,
                        display_name=body.name,
                        email=user.email,
                        trade=body.trade,
                    )
                    session.add(tech)
                    await session.flush()
                    user.technician_id = tech.id
                session.add(user)
        except IntegrityError:
            raise HTTPException(409, "Email is already in use") from None
        return issue_session(key, user, facility, response)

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
            version, salt, expected = user.password_hash.split(":")
            actual = await derive(body.current_password, bytes.fromhex(salt))
            if version != "scrypt-v1" or not compare_digest(
                actual, bytes.fromhex(expected)
            ):
                raise HTTPException(400, "Current password is incorrect")
            user.password_hash = await hash_password(body.new_password)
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
