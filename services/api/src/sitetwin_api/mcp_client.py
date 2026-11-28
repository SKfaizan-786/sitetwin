import asyncio
from collections.abc import Callable
from typing import TypeVar

import httpx
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from mcp.types import TextContent

from sitetwin_api.settings import Settings
from sitetwin_contracts.mcp import Contract

Result = TypeVar("Result", bound=Contract)
ERROR_CODES = {
    "INVALID_INPUT",
    "FORBIDDEN",
    "NOT_FOUND",
    "CONFLICT",
    "TEMPORARY_UNAVAILABLE",
}


class ToolFailure(Exception):
    def __init__(self, code: str = "TEMPORARY_UNAVAILABLE") -> None:
        super().__init__(code)
        self.code = code


class FacilityClient:
    def __init__(
        self,
        settings: Settings,
        http_client_factory: Callable[..., httpx.AsyncClient] | None = None,
    ) -> None:
        self.settings = settings
        self.http_client_factory = http_client_factory

    def client(self, timeout: float) -> Client:
        transport = StreamableHttpTransport(
            self.settings.mcp_url,
            headers={
                "Authorization": f"Bearer {self.settings.mcp_auth_token.get_secret_value()}"
            },
            httpx_client_factory=self.http_client_factory,
        )
        return Client(transport, timeout=timeout, init_timeout=timeout)

    async def ping(self) -> bool:
        try:
            async with asyncio.timeout(3), self.client(3) as client:
                return await client.ping()
        except Exception:  # noqa: BLE001 - Treat protocol and connection failures as unavailable.
            return False

    async def call(
        self,
        name: str,
        request: Contract,
        result_type: type[Result],
        *,
        timeout: float,
    ) -> Result:
        try:
            async with asyncio.timeout(timeout), self.client(timeout) as client:
                result = await client.call_tool(
                    name,
                    {"request": request.model_dump(mode="json")},
                    raise_on_error=False,
                )
            if result.is_error:
                for content in result.content:
                    if isinstance(content, TextContent) and content.text in ERROR_CODES:
                        raise ToolFailure(content.text)
                raise ToolFailure
            return result_type.model_validate(result.structured_content)
        except ToolFailure:
            raise
        except Exception:  # noqa: BLE001 - Remote protocol and SDK errors share one boundary.
            # Transport and schema exceptions can include headers or response bodies.
            raise ToolFailure from None
