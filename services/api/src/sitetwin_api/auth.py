from collections import deque
from collections.abc import Callable
from math import ceil
from secrets import compare_digest
from time import monotonic
from typing import Annotated

from fastapi import Depends, HTTPException, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from sitetwin_api.settings import Principal, Role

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


class ReportRateLimiter:
    def __init__(self, limit: int, window: int) -> None:
        self.limit = limit
        self.window = window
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
        ip = request.client.host if request.client else "unknown"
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
