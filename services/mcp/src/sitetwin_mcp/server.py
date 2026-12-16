import logging
from collections.abc import Awaitable, Callable
from secrets import compare_digest
from typing import TypeVar, get_type_hints

from fastmcp import FastMCP
from fastmcp.exceptions import NotFoundError, ToolError
from fastmcp.server.auth import AccessToken, TokenVerifier
from fastmcp.server.middleware import CallNext, Middleware, MiddlewareContext
from fastmcp.tools.tool import Tool, ToolResult
from mcp.types import CallToolRequestParams
from pydantic import BaseModel, ValidationError

from sitetwin_contracts.mcp import (
    AssignTechnicianIn,
    AssignTechnicianOut,
    CreateWorkOrderIn,
    CreateWorkOrderOut,
    EscalateSlaIn,
    EscalateSlaOut,
    SearchFacilitySopsIn,
    SearchFacilitySopsOut,
    UpdateDigitalTwinIn,
    UpdateDigitalTwinOut,
)
from sitetwin_mcp.errors import OperationError
from sitetwin_mcp.orders import OrderOperations
from sitetwin_mcp.retrieval import SopRetrieval

logger = logging.getLogger(__name__)
Request = TypeVar("Request")
Response = TypeVar("Response")


class PrivateTokenVerifier(TokenVerifier):
    def __init__(self, token: str) -> None:
        super().__init__()
        self._token = token.encode()

    async def verify_token(self, token: str) -> AccessToken | None:
        if compare_digest(token.encode(), self._token):
            return AccessToken(token=token, client_id="sitetwin-internal", scopes=[])
        return None


class ToolValidation(Middleware):
    def __init__(self, request_models: dict[str, type[BaseModel]]) -> None:
        self.request_models = request_models

    async def on_call_tool(
        self,
        context: MiddlewareContext[CallToolRequestParams],
        call_next: CallNext[CallToolRequestParams, ToolResult],
    ) -> ToolResult:
        arguments = context.message.arguments or {}
        if arguments.keys() != {"request"}:
            raise ToolError("INVALID_INPUT")
        try:
            model = self.request_models.get(context.message.name)
            if model is not None:
                # Reject invalid input before FastMCP logs Pydantic error details.
                model.model_validate(arguments["request"])
            return await call_next(context)
        except ValidationError:
            raise ToolError("INVALID_INPUT") from None
        except NotFoundError:
            raise ToolError("NOT_FOUND") from None


async def invoke(
    operation: Callable[[Request], Awaitable[Response]], request: Request
) -> Response:
    try:
        return await operation(request)
    except OperationError as exc:
        raise ToolError(str(exc)) from None
    # FastMCP logs unexpected exceptions with their original context. Keep that
    # context inside the tool boundary because it can contain report or DB data.
    except Exception as exc:  # noqa: BLE001
        logger.warning("MCP operation failed (%s)", type(exc).__name__)
        raise ToolError("TEMPORARY_UNAVAILABLE") from None


def build_server(
    orders: OrderOperations, retrieval: SopRetrieval, *, bearer_token: str | None = None
) -> FastMCP:
    request_models: dict[str, type[BaseModel]] = {}
    server = FastMCP(
        "SiteTwin",
        auth=PrivateTokenVerifier(bearer_token) if bearer_token else None,
        middleware=[ToolValidation(request_models)],
        # Validate in the middleware to preserve sanitized tool errors.
        strict_input_validation=False,
    )

    async def search_facility_sops(
        request: SearchFacilitySopsIn,
    ) -> SearchFacilitySopsOut:
        """Retrieve versioned SOP excerpts for an active incident run."""
        return await invoke(retrieval.search, request)

    async def create_work_order(request: CreateWorkOrderIn) -> CreateWorkOrderOut:
        """Issue the incident draft using the current API-approved decision."""
        return await invoke(orders.create, request)

    async def assign_technician(request: AssignTechnicianIn) -> AssignTechnicianOut:
        """Assign an eligible technician of the order's trade."""
        return await invoke(orders.assign, request)

    async def update_digital_twin(request: UpdateDigitalTwinIn) -> UpdateDigitalTwinOut:
        """Recompute the zone projection from its active issued incidents."""
        return await invoke(orders.project, request)

    async def escalate_sla(request: EscalateSlaIn) -> EscalateSlaOut:
        """Record a due, unacknowledged P1 escalation for an issued work order."""
        return await invoke(orders.escalate, request)

    for operation in (
        search_facility_sops,
        create_work_order,
        assign_technician,
        update_digital_twin,
        escalate_sla,
    ):
        hints = get_type_hints(operation)
        request_models[operation.__name__] = hints["request"]
        tool = Tool.from_function(
            operation,
            output_schema=hints["return"].model_json_schema(mode="serialization"),
        )
        tool.parameters["properties"]["request"] = hints["request"].model_json_schema()
        tool.parameters["additionalProperties"] = False
        server.add_tool(tool)
    return server
