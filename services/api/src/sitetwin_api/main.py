import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import UUID

from fastapi import Depends, FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, StringConstraints
from pydantic_ai.models import Model
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine

from sitetwin_api.accounts import account_routes
from sitetwin_api.assessment import build_agent, configured_model
from sitetwin_api.auth import ReportRateLimiter, allow
from sitetwin_api.intake import JSONReport, PhotoStore, ZoneTag, parse_report, prepare
from sitetwin_api.mcp_client import FacilityClient, ToolFailure
from sitetwin_api.notifications import EmailNotifier
from sitetwin_api.pipeline import Pipeline
from sitetwin_api.repository import (
    MissingRecord,
    ReleasedDispatch,
    Repository,
    ReviewAction,
    StateConflict,
)
from sitetwin_api.settings import Principal, Settings
from sitetwin_api.views import (
    ActivityFeed,
    LocationView,
    OrderDetailView,
    OrderView,
    ReadViews,
    ReporterIncident,
    ReportView,
    TechnicianOption,
    TraceView,
    TriageProgress,
    ZoneList,
)
from sitetwin_api.worker import SweepResult, periodic, recover, sweep
from sitetwin_contracts.mcp import Contract
from sitetwin_facility_db.database import database_engine
from sitetwin_facility_db.models import DEMO_FACILITY_ID

logger = logging.getLogger(__name__)
Reporter = Annotated[Principal, Depends(allow("resident", "guard", "manager"))]
ResidentOrGuard = Annotated[Principal, Depends(allow("resident", "guard"))]
Manager = Annotated[Principal, Depends(allow("manager"))]
OrderUser = Annotated[Principal, Depends(allow("manager", "technician"))]
AssignedTechnician = Annotated[Principal, Depends(allow("technician"))]
Internal = Annotated[Principal, Depends(allow("internal"))]


class Health(BaseModel):
    database: bool
    mcp: bool


class ReviewRequest(Contract):
    request_id: UUID
    action: ReviewAction


class CompleteWorkRequest(Contract):
    repair_note: (
        Annotated[
            str, StringConstraints(max_length=240, pattern=r"^[^\x00-\x1f\x7f]*$")
        ]
        | None
    ) = None


class ManualAssignmentRequest(Contract):
    technician_id: UUID
    safety_cleared: bool = False


def build_pipeline(
    settings: Settings,
    engine: AsyncEngine,
    mcp: FacilityClient,
    model: Model | None = None,
) -> Pipeline:
    photos = PhotoStore(settings.upload_dir, settings.photo_retention_seconds)
    repo = Repository(engine, photos)
    return Pipeline(repo, mcp, build_agent(model) if model is not None else None)


def create_app(
    settings: Settings | None = None,
    *,
    engine: AsyncEngine | None = None,
    model: Model | None = None,
    mcp: FacilityClient | None = None,
    notifier: EmailNotifier | None = None,
) -> FastAPI:
    settings = settings or Settings.from_env()
    owns_engine = engine is None
    engine = engine if engine is not None else database_engine()
    model = model if model is not None else configured_model()
    pipeline = build_pipeline(settings, engine, mcp or FacilityClient(settings), model)
    views = ReadViews(pipeline.repo)
    rate_limit = ReportRateLimiter(settings)
    notifier = notifier if notifier is not None else EmailNotifier(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        tasks = []
        if settings.sla_poll_seconds:
            tasks = [
                asyncio.create_task(
                    periodic(lambda: sweep(pipeline), settings.sla_poll_seconds)
                ),
                asyncio.create_task(
                    periodic(lambda: recover(pipeline), settings.sla_poll_seconds)
                ),
                asyncio.create_task(
                    periodic(
                        lambda: notifier.drain(pipeline.repo), settings.sla_poll_seconds
                    )
                ),
            ]
        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if owns_engine:
                await engine.dispose()

    app = FastAPI(title="SiteTwin API", version="1.0.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.repo = pipeline.repo
    app.include_router(account_routes(pipeline.repo, settings, notifier))
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.web_origins,
        allow_methods=["GET", "PATCH", "POST"],
        allow_headers=["Authorization", "Content-Type"],
        expose_headers=["Retry-After"],
    )

    @app.exception_handler(MissingRecord)
    async def missing_record(request: Request, error: MissingRecord) -> JSONResponse:
        return JSONResponse({"detail": "Zone or incident not found"}, status_code=404)

    @app.exception_handler(StateConflict)
    async def state_conflict(request: Request, error: StateConflict) -> JSONResponse:
        return JSONResponse(
            {"detail": "Submission or order state conflicts"}, status_code=409
        )

    @app.exception_handler(RequestValidationError)
    async def invalid_input(
        request: Request, error: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            {
                "detail": [
                    {"loc": item["loc"], "msg": item["msg"], "type": item["type"]}
                    for item in error.errors()
                ]
            },
            status_code=422,
        )

    @app.exception_handler(SQLAlchemyError)
    async def database_failure(
        request: Request, error: SQLAlchemyError
    ) -> JSONResponse:
        logger.warning("Database request failed (%s)", type(error).__name__)
        return JSONResponse(
            {"detail": "Database temporarily unavailable"}, status_code=503
        )

    @app.get("/health", responses={503: {"model": Health}})
    async def health(response: Response) -> Health:
        """Check PostgreSQL and authenticated MCP reachability."""

        async def database_ready() -> bool:
            try:
                async with asyncio.timeout(3):
                    await pipeline.repo.ping()
                return True
            except (SQLAlchemyError, OSError, TimeoutError):
                return False

        db_ok, mcp_ok = await asyncio.gather(database_ready(), pipeline.mcp.ping())
        if not (db_ok and mcp_ok):
            response.status_code = 503
        return Health(database=db_ok, mcp=mcp_ok)

    @app.post(
        "/api/v1/reports",
        tags=["Reports"],
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    "application/json": {
                        "schema": {"$ref": "#/components/schemas/JSONReport"}
                    },
                    "multipart/form-data": {
                        "schema": {"$ref": "#/components/schemas/MultipartReport"}
                    },
                },
            }
        },
        responses={
            202: {"model": ReportView, "description": "Accepted and processing"},
            401: {"description": "Authentication required"},
            404: {"description": "Unknown zone or incident"},
            409: {"description": "Conflicting replay or invalid retake state"},
            413: {"description": "Report or photo too large"},
            415: {"description": "Unsupported content type"},
            422: {"description": "Invalid report payload"},
            429: {"description": "Per-IP intake rate exceeded"},
        },
    )
    async def report(
        request: Request, response: Response, principal: Reporter
    ) -> ReportView:
        """Submit a facility incident or retry a capture using a new submission ID."""
        rate_limit.check(request)
        fields, photo = await parse_report(request)
        prepared = await asyncio.to_thread(
            prepare,
            fields,
            photo,
            settings,
            use_demo_geofence=principal.facility_id == DEMO_FACILITY_ID,
        )
        run = await pipeline.repo.register(prepared, principal)
        if run:
            try:
                await pipeline.triage(run, prepared.photo)
            except ToolFailure:
                # The durable draft or issued order can be recovered by the worker.
                logger.warning("Report pipeline paused after an MCP failure")
        result = await views.report(fields.incident_id, principal)
        if result.status == "reported":
            response.status_code = 202
        return result

    @app.get("/api/v1/reports/mine", tags=["Reports"])
    async def my_reports(
        principal: ResidentOrGuard,
        limit: Annotated[int, Query(ge=1, le=100)] = 25,
        offset: Annotated[int, Query(ge=0)] = 0,
    ) -> list[ReporterIncident]:
        """Read the current reporter's incident history within their facility."""
        return await views.reporter_incidents(principal, limit, offset)

    @app.post(
        "/api/v1/incidents/{incident_id}/confirm-zone",
        tags=["Incidents"],
        responses={
            202: {"model": ReportView, "description": "Accepted and processing"},
            404: {"description": "Incident unavailable to this reporter"},
            409: {"description": "Incident or zone cannot be confirmed"},
        },
    )
    async def confirm_zone(
        incident_id: UUID,
        tag: ZoneTag,
        response: Response,
        principal: Reporter,
    ) -> ReportView:
        """Confirm the recorded indoor tag as the original reporter or a manager."""
        action = await pipeline.repo.confirm_zone(incident_id, tag, principal)
        if action:
            try:
                if isinstance(action, ReleasedDispatch):
                    await pipeline.dispatch(action.incident_id, action.run_id)
                else:
                    await pipeline.resume(action)
            except ToolFailure:
                logger.warning("Confirmed report pipeline paused after an MCP failure")
        result = await views.report(incident_id, principal)
        if result.status == "reported":
            response.status_code = 202
        return result

    @app.post(
        "/api/v1/incidents/{incident_id}/review",
        tags=["Incidents"],
        responses={
            202: {"model": ReportView, "description": "Triage in progress"},
            409: {"description": "Invalid state or conflicting action replay"},
        },
    )
    async def review_incident(
        incident_id: UUID, review: ReviewRequest, response: Response, principal: Manager
    ) -> ReportView:
        """Rerun or dismiss a review draft, rerun a held P1 order, or resolve an issued order."""
        run, project_zone = await pipeline.repo.review(
            incident_id, review.request_id, review.action, principal.facility_id
        )
        try:
            if run:
                await pipeline.resume(run)
            elif project_zone:
                await pipeline.project(incident_id, None)
        except ToolFailure:
            logger.warning("Manager review follow-up paused after an MCP failure")
        result = await views.report(incident_id, principal)
        if result.status == "reported":
            response.status_code = 202
        return result

    @app.get("/api/v1/facility/locations", tags=["Facility"])
    async def locations(principal: Reporter) -> list[LocationView]:
        return await views.locations(principal.facility_id)

    @app.get("/api/v1/twin/zones", tags=["Twin"])
    async def zones(principal: Manager) -> ZoneList:
        """Read zone severity, active incidents, and UTC acknowledgement deadlines."""
        return await views.snapshot(principal.facility_id, include_orders=False)

    @app.get("/api/v1/twin/activity", tags=["Twin"])
    async def activity(principal: Manager) -> ActivityFeed:
        """Read the facility's recent persisted work milestones."""
        return await views.activity(principal.facility_id)

    @app.get(
        "/api/v1/twin/stream",
        tags=["Twin"],
        response_class=StreamingResponse,
        responses={200: {"content": {"text/event-stream": {}}}},
    )
    async def stream(principal: Manager) -> StreamingResponse:
        """Stream a fresh snapshot and persisted zone, order, and escalation changes."""
        return StreamingResponse(
            views.stream(
                settings.sse_poll_seconds,
                principal.facility_id,
                manager_id=principal.user_id,
            ),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/v1/work-orders", tags=["Work orders"])
    async def orders(
        principal: OrderUser,
        limit: Annotated[int, Query(ge=1, le=200)] = 100,
        offset: Annotated[int, Query(ge=0)] = 0,
    ) -> list[OrderView]:
        """List orders and report drafts visible to the authenticated actor."""
        return await views.orders(principal, limit, offset)

    @app.post("/api/v1/work-orders/{id}/acknowledge", tags=["Work orders"])
    async def acknowledge(id: UUID, principal: OrderUser) -> OrderView:
        """Acknowledge an issued order as its assigned technician or a manager."""
        order = await pipeline.repo.acknowledge(id, principal)
        async with pipeline.repo.sessions() as session:
            return OrderView.from_order(order, await pipeline.repo.now(session))

    @app.post("/api/v1/work-orders/{order_id}/complete-work", tags=["Work orders"])
    async def complete_work(
        order_id: UUID,
        principal: AssignedTechnician,
        completion: CompleteWorkRequest | None = None,
    ) -> OrderView:
        """Record the assigned technician's repair for manager verification."""
        note = (completion.repair_note or "").strip() if completion else ""
        order = await pipeline.repo.complete_work(order_id, principal, note or None)
        async with pipeline.repo.sessions() as session:
            return OrderView.from_order(order, await pipeline.repo.now(session))

    @app.post("/api/v1/work-orders/{order_id}/assign", tags=["Work orders"])
    async def assign_work_order(
        order_id: UUID, assignment: ManualAssignmentRequest, principal: Manager
    ) -> OrderView:
        """Manually dispatch an issued incident as a facility manager."""
        order = await pipeline.repo.assign_manually(
            order_id,
            principal,
            assignment.technician_id,
            safety_cleared=assignment.safety_cleared,
        )
        async with pipeline.repo.sessions() as session:
            return OrderView.from_order(order, await pipeline.repo.now(session))

    @app.get("/api/v1/work-orders/{order_id}/assignment-options", tags=["Work orders"])
    async def assignment_options(
        order_id: UUID, principal: Manager
    ) -> list[TechnicianOption]:
        """List eligible technicians for the manager's order without contact details."""
        return await views.assignment_options(order_id, principal)

    @app.get("/api/v1/work-orders/{id}/detail", tags=["Work orders"])
    async def order_detail(id: UUID, principal: OrderUser) -> OrderDetailView:
        """Read grounded evidence and assignment details for a visible order."""
        return await views.order_detail(
            id, principal, settings.enable_demo_sla_simulation
        )

    @app.get(
        "/api/v1/work-orders/{id}/thumbnail",
        tags=["Work orders"],
        response_class=Response,
        responses={200: {"content": {"image/jpeg": {}}}},
    )
    async def thumbnail(id: UUID, principal: OrderUser) -> Response:
        """Serve a small retained JPEG to a manager or the assigned technician."""
        return Response(
            await views.thumbnail(id, principal),
            media_type="image/jpeg",
            headers={"Cache-Control": "private, no-store"},
        )

    @app.post(
        "/api/v1/work-orders/{id}/simulate-sla-breach",
        tags=["Work orders"],
        responses={503: {"model": SweepResult}},
    )
    async def simulate_sla_breach(
        id: UUID, principal: Manager, response: Response
    ) -> SweepResult:
        """In demo mode, make one unacknowledged P1 overdue and run the MCP sweep."""
        if (
            not settings.enable_demo_sla_simulation
            or principal.facility_id != DEMO_FACILITY_ID
        ):
            raise MissingRecord
        await pipeline.repo.backdate_demo_sla(id, principal.facility_id)
        result = await sweep(pipeline, target=id)
        if result.failures:
            response.status_code = 503
        return result

    @app.get("/api/v1/incidents/{incident_id}/progress", tags=["Incidents"])
    async def progress(incident_id: UUID, principal: Reporter) -> TriageProgress:
        """Read triage step status as the reporter or a manager."""
        return await views.progress(incident_id, principal)

    @app.get("/api/v1/incidents/{incident_id}/traces", tags=["Incidents"])
    async def traces(incident_id: UUID, principal: Manager) -> list[TraceView]:
        """Read the incident's ordered assessment summaries and MCP receipts."""
        return await views.traces(incident_id, principal)

    @app.post("/api/v1/sla/sweep", tags=["Internal"])
    async def sla_sweep(principal: Internal, response: Response) -> SweepResult:
        """Sweep due P1 work orders and reconcile dirty projections."""
        result = await sweep(pipeline)
        if result.failures:
            response.status_code = 503
        return result

    add_intake_schema(app)
    return app


def add_intake_schema(app: FastAPI) -> None:
    generate = app.openapi

    def openapi() -> dict:
        schema = generate()
        models = schema.setdefault("components", {}).setdefault("schemas", {})
        if "JSONReport" not in models:
            report = JSONReport.model_json_schema(
                ref_template="#/components/schemas/{model}"
            )
            models.update(report.pop("$defs"))
            models["JSONReport"] = report
            models["MultipartReport"] = {
                **report,
                "title": "MultipartReport",
                "properties": {
                    **report["properties"],
                    "photo": {"type": "string", "format": "binary"},
                    "gps": {
                        "type": "string",
                        "description": "JSON object containing lat and lng.",
                    },
                    "acoustic_profile": {
                        "type": "string",
                        "description": "AcousticProfile as JSON.",
                    },
                },
            }
        return schema

    app.openapi = openapi
