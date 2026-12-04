from collections import deque
from collections.abc import Callable
from ipaddress import IPv4Address, IPv6Address, ip_address
from math import ceil
from secrets import compare_digest
from time import monotonic
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from sitetwin_api.settings import Principal, Role, Settings
from sitetwin_facility_db.models import User

bearer = HTTPBearer(auto_error=False)
SESSION_SECONDS = 8 * 60 * 60
SESSION_ISSUER = "sitetwin-api"
SESSION_AUDIENCE = "sitetwin-session"


def session_key(settings: Settings) -> str | None:
    key = settings.session_secret.get_secret_value()
    return key if len(key.strip().encode()) >= 32 else None


def user_principal(user: User) -> Principal:
    return Principal(
        role=user.role,
        subject=str(user.technician_id or user.id),
        facility_id=user.facility_id,
        user_id=user.id,
    )


async def authenticated(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Security(bearer)],
) -> Principal:
    if credentials:
        settings = request.app.state.settings
        supplied = credentials.credentials.encode()
        for token, principal in settings.auth_tokens.items():
            if compare_digest(supplied, token.get_secret_value().encode()):
                return principal
        if (key := session_key(settings)) and len(supplied) <= 2048:
            try:
                claims = jwt.decode(
                    credentials.credentials,
                    key,
                    algorithms=["HS256"],
                    issuer=SESSION_ISSUER,
                    audience=SESSION_AUDIENCE,
                    options={"require": ["sub", "exp", "iat"]},
                )
                user_id = UUID(claims["sub"])
            except (jwt.InvalidTokenError, ValueError):
                pass
            else:
                async with request.app.state.repo.sessions() as session:
                    user = await session.get(User, user_id)
                    if (
                        user is not None
                        and claims.get("ver", 0) == user.session_version
                    ):
                        return user_principal(user)
    raise HTTPException(401, "Authentication required", {"WWW-Authenticate": "Bearer"})


def allow(*roles: Role) -> Callable:
    def authorize(principal: Annotated[Principal, Depends(authenticated)]) -> Principal:
        if principal.role not in roles:
            raise HTTPException(403, "Insufficient permissions")
        return principal

    return authorize


def normalize_address(
    value: str | IPv4Address | IPv6Address,
) -> IPv4Address | IPv6Address:
    address = ip_address(value)
    if isinstance(address, IPv6Address) and address.ipv4_mapped:
        return address.ipv4_mapped
    return address


class ReportRateLimiter:
    def __init__(self, settings: Settings, *, credentials: bool = False) -> None:
        self.limit = 10 if credentials else settings.reports_per_ip
        self.window = 60 if credentials else settings.report_rate_window_seconds
        self.detail = (
            "Authentication rate limit exceeded"
            if credentials
            else "Report rate limit exceeded"
        )
        self.trusted_proxies = {
            normalize_address(address) for address in settings.forwarded_allow_ips
        }
        self.hits: dict[str, deque[float]] = {}
        self.next_cleanup = 0.0

    def check(self, request: Request) -> None:
        now = monotonic()
        cutoff = now - self.window
        if now >= self.next_cleanup:
            self.hits = {
                ip: hits for ip, hits in self.hits.items() if hits[-1] > cutoff
            }
            self.next_cleanup = now + self.window
        ip = self.client_key(request)
        hits = self.hits.setdefault(ip, deque())
        while hits and hits[0] <= cutoff:
            hits.popleft()
        if len(hits) >= self.limit:
            raise HTTPException(
                429,
                self.detail,
                {"Retry-After": str(ceil(hits[0] + self.window - now))},
            )
        hits.append(now)

    def client_key(self, request: Request) -> str:
        peer = request.client.host if request.client else "unknown"
        try:
            address = normalize_address(peer)
        except ValueError:
            return peer
        # The ingress sends one validated IP. Accept it only from a trusted peer.
        if address in self.trusted_proxies:
            for name in ("x-forwarded-for", "x-real-ip"):
                for value in request.headers.get(name, "").split(","):
                    try:
                        return str(normalize_address(value.strip()))
                    except ValueError:
                        continue
        return str(address)
