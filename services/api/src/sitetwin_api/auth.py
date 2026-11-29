from collections import deque
from collections.abc import Callable
from ipaddress import IPv4Address, IPv6Address, ip_address
from math import ceil
from secrets import compare_digest
from time import monotonic
from typing import Annotated

from fastapi import Depends, HTTPException, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from sitetwin_api.settings import Principal, Role, Settings

bearer = HTTPBearer(auto_error=False)


def authenticated(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Security(bearer)],
) -> Principal:
    if credentials:
        supplied = credentials.credentials.encode()
        for token, principal in request.app.state.settings.auth_tokens.items():
            if compare_digest(supplied, token.get_secret_value().encode()):
                return principal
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
    def __init__(self, settings: Settings) -> None:
        self.limit = settings.reports_per_ip
        self.window = settings.report_rate_window_seconds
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
                "Report rate limit exceeded",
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
