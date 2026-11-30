# Stage 2 — SiteTwin build plan

This plan implements the [Stage 1 brief](01-understand.md) for one seeded apartment or campus site. Feature work ends **December 20, 2026**. December 21–22 are reserved for final verification and submission.

## Monorepo and service boundaries

```text
apps/web/
  app/                     Next.js App Router reporting, manager, and technician views
  components/              shadcn/ui, Tailwind, and the 2D SVG twin
  lib/                     Browser capture, API client, and Zustand UI state
  tests/                   Browser and capture tests
services/api/
  src/sitetwin_api/         FastAPI, PydanticAI triage, and the worker entry point
  migrations/              Alembic migrations for the shared database
  tests/                   Pytest, integration tests, and Golden Fault Dataset runner
services/mcp/
  src/sitetwin_mcp/         Independently runnable FastMCP server and tool repositories
  tests/                   Pytest MCP wire-contract and database behavior tests
packages/contracts/        Shared Pydantic request, result, and decision types
data/sops/
  electrical-motor.md
  plumbing-water.md
  hvac-ac.md
  civil-safety.md
docs/                      Challenge stages and runbooks
```

- **Web.** The TypeScript PWA owns photo capture, local audio analysis, location permission, and the building/floor/zone selector. Zustand keeps transient UI state. The browser uses only the FastAPI interface. It polls the authenticated twin read endpoint every two seconds, reads the `agent_traces` drawer by incident ID, and reloads persisted state on reconnect.
- **API.** FastAPI authenticates resident/guard, manager, and technician operations. It validates intake, manages report drafts and retakes, owns the triage and SLA worker, and handles human acknowledgement, priority/routing corrections, and resolution. The API owns migrations and public read projections. PydanticAI produces a structured assessment. Application policy validates it before invoking write tools through the MCP client.
- **MCP.** Run FastMCP as its own process over authenticated private Streamable HTTP at `/mcp`. It exposes five tools with typed results and owns their repository transactions. It can run without the API process. The API and MCP share schema and contracts through `packages/contracts` and PostgreSQL. Service modules never import each other.
- **SOPs.** Each Markdown pack has a stable SOP key, version, domain, explicit section IDs, and approved source provenance. Ingest sections into pgvector before the demo. Keep historical versions addressable for existing citations. Seed the demo floor plan and technician roster with synthetic data.

Use a root uv workspace for the Python packages, pnpm for the web app, and Docker Compose for local PostgreSQL with pgvector. [Next.js App Router setup](https://nextjs.org/docs/app/getting-started/installation) · [FastMCP server](https://gofastmcp.com/docs/servers/server) · [PydanticAI structured output](https://pydantic.dev/docs/ai/core-concepts/output/)

## PostgreSQL and pgvector schema

Each `id` is a primary key. Use UTC `timestamptz` for clocks and SQL checks for enums and finite numeric ranges. Repository commands enforce state transitions. Columns are required unless marked `?`. Store JSONB only for validated structured evidence, parts, and trace details.

| Table | Columns | Constraints and access paths |
| --- | --- | --- |
| `sop_chunks` | `id uuid`, `sop_key text`, `version text`, `domain text`, `source_path text`, `section_anchor text`, `chunk_index int`, `body text`, `embedding vector(1536)`, `embedding_model text`, `active boolean`, `created_at timestamptz` | Unique `(sop_key, version, section_anchor, chunk_index)`. Index `(domain, active)`. Ingest and query use the same configured 1,536-dimensional embedding model. Query active chunks by exact cosine distance (`<=>`), optionally filtered by domain, with UUID tie-breaking. Re-embed before switching models. |
| `zones` | `id uuid`, `building_code text`, `floor_code text`, `zone_code text`, `label text`, `svg_element_id text`, `view_state text`, `view_version bigint`, `projection_dirty boolean`, `updated_at timestamptz` | Unique `(building_code, floor_code, zone_code)` and `(building_code, floor_code, svg_element_id)`. State is `clear`, `routine`, `urgent`, `critical`, or `escalated`. Version starts at 0. Index dirty zones for reconciliation. |
| `technicians` | `id uuid`, `display_name text`, `trade text`, `active boolean`, `on_duty boolean` | `trade` uses the same values as `Domain`. Index `(trade, active, on_duty, id)` for dispatch. Seed only synthetic display names. |
| `work_orders` | `id uuid`, `zone_id uuid → zones`, `reporter_ref text`, `evidence_revision int`, `evidence jsonb`, `run_id uuid?`, `run_lease_until timestamptz?`, `status text`, `domain text?`, `priority text?`, `assessment jsonb?`, `parts jsonb`, `dispatch_ready boolean`, `technician_id uuid? → technicians`, `triaged_at timestamptz?`, `issued_at timestamptz?`, `ack_due_at timestamptz?`, `acknowledged_at timestamptz?`, `escalated_at timestamptz?`, `reported_at timestamptz`, `updated_at timestamptz` | `id` is the incident ID from first intake. Index `(zone_id, status)` and `(status, run_lease_until)` for projection and intake. Partial index on `(ack_due_at, id)` for issued, unacknowledged, unescalated `P1` rows in `open` or `assigned`. A row becomes an issued order when `issued_at` is set. Issued rows require a priority and `ack_due_at`. |
| `agent_traces` | `id bigint generated always as identity`, `incident_id uuid → work_orders`, `run_id uuid?`, `event text`, `tool_name text?`, `idempotency_key uuid?`, `request_hash text?`, `details jsonb`, `created_at timestamptz` | Append-only. Index `(incident_id, id)` for the drawer and `(incident_id, run_id, event)` for retrieval and approved decisions. Partial unique `(incident_id, event, idempotency_key)` for intake receipts and completed tool calls with keys. Trace projected outcomes and citation identifiers. |

`work_orders.status` is `reported`, `needs_retake`, `needs_review`, `open`, `assigned`, `acknowledged`, `resolved`, or `dismissed`. `reported`, `needs_retake`, and `needs_review` are pre-dispatch states. An issued P1 awaiting human review stays `open` with `dispatch_ready=false`, so its SLA can still escalate. The first submission uses a client-generated UUID as the incident ID. Replay requires the same authenticated reporter and payload hash. A retake has its own submission UUID and increments the evidence revision on the same draft. A worker claims a draft with a short renewable lease and checks both `run_id` and the evidence revision before storing a decision, so a superseded run cannot issue an order.

Evidence stores a private photo object key, an acoustic feature summary, the selected zone, and a coarse GPS corroboration result. Keep raw media and precise coordinates out of traces and responses. Reduce GPS to a site match, mismatch, or unavailable before storing it. Keep photo objects behind authorized access with short expiration. The app sends acoustic features only. Parts use `{name, part_number, evidence_chunk_id}` entries with cited support for any part number. An empty list and `part_disposition=verify_on_site` represents insufficient evidence in the persisted assessment.

Postgres is authoritative for orders and escalation. An order mutation takes locks in zone-then-order order and marks the zone dirty in the same transaction. Projection takes the zone lock, examines all its active issued orders, and picks the highest state by `escalated > critical > urgent > routine > clear`. Increment `view_version` only when the visible state changes and clear the dirty flag atomically. The API worker retries dirty zones independently of the browser. Start with exact vector search for the four small SOP packs. [pgvector distance operators and indexing](https://github.com/pgvector/pgvector#querying)

## FastMCP contracts

Each tool accepts one named `request` parameter of its input type and returns the corresponding output model as structured content. IDs are JSON UUID strings and datetimes are ISO 8601 values with offsets. Inputs forbid unknown keys. Output fields are required, including fields that can be `null`. [FastMCP tool parameters and structured output](https://gofastmcp.com/docs/servers/tools)

```python
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

Domain = Literal["electrical_motor", "plumbing", "hvac_ac", "civil_safety"]
Priority = Literal["P1", "P2", "P3"]
ZoneState = Literal["clear", "routine", "urgent", "critical", "escalated"]
TopK = Annotated[int, Field(strict=True, ge=1, le=8)]
Query = Annotated[str, Field(min_length=1, max_length=1_000)]
Excerpt = Annotated[str, Field(min_length=1, max_length=2_000)]
CosineDistance = Annotated[float, Field(ge=0, le=2, allow_inf_nan=False)]
Version = Annotated[int, Field(ge=0)]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SearchFacilitySopsIn(Contract):
    incident_id: UUID
    run_id: UUID
    query: Query
    domain: Domain | None = None
    limit: TopK = 4


class SopHit(Contract):
    chunk_id: UUID
    sop_key: str
    version: str
    source_path: str
    section_anchor: str
    domain: Domain
    excerpt: Excerpt
    cosine_distance: CosineDistance


class SearchFacilitySopsOut(Contract):
    hits: Annotated[list[SopHit], Field(max_length=8)]


class WorkOrderCommand(Contract):
    work_order_id: UUID
    request_id: UUID


class CreateWorkOrderIn(WorkOrderCommand):
    run_id: UUID


class CreateWorkOrderOut(Contract):
    work_order_id: UUID
    zone_id: UUID
    status: Literal["open"]
    priority: Priority
    domain: Domain | None
    sop_chunk_ids: list[UUID]
    dispatch_ready: bool
    ack_due_at: AwareDatetime


class AssignTechnicianIn(WorkOrderCommand):
    pass


class AssignTechnicianOut(Contract):
    work_order_id: UUID
    outcome: Literal[
        "assigned", "already_assigned", "no_eligible_technician", "dispatch_held"
    ]
    technician_id: UUID | None


class UpdateDigitalTwinIn(WorkOrderCommand):
    pass


class UpdateDigitalTwinOut(Contract):
    zone_id: UUID
    state: ZoneState
    version: Version
    changed: bool


class EscalateSlaIn(WorkOrderCommand):
    pass


class EscalateSlaOut(Contract):
    work_order_id: UUID
    outcome: Literal[
        "escalated", "already_escalated", "not_due", "acknowledged", "not_p1", "closed"
    ]
    escalated_at: AwareDatetime | None
```

| Tool and models | Validated operation |
| --- | --- |
| `search_facility_sops` · `SearchFacilitySopsIn` → `SearchFacilitySopsOut` | Verify the incident and active run, embed the sanitized query, return up to `limit` ordered active hits, and record retrieved IDs for that run. An empty hit list is valid. A retrieval outage is an error and follows the triage fallback. |
| `create_work_order` · `CreateWorkOrderIn` → `CreateWorkOrderOut` | Lock and issue the existing draft ID using the API-approved decision for the current run and evidence revision. Load the domain, priority, vetted citation IDs, supported parts, and dispatch hold from that decision. Calculate `ack_due_at` from `reported_at` and configured priority duration. Reject stale runs and drafts without approval to issue. |
| `assign_technician` · `AssignTechnicianIn` → `AssignTechnicianOut` | For a dispatch-ready open order, select an active, on-duty technician of the matching trade in deterministic roster order (`id` ascending). Persist the assignment once and move to `assigned`. Return the existing assignee on `already_assigned`. Return `technician_id=null` for `dispatch_held` or `no_eligible_technician` and surface the open order for manager routing. |
| `update_digital_twin` · `UpdateDigitalTwinIn` → `UpdateDigitalTwinOut` | Resolve the zone from the order ID, recompute from all its active issued orders, and return the committed projection. `changed` reports whether the visible state changed. The reconciliation worker can use any existing order ID in the dirty zone to run the same tool with a fresh request ID. |
| `escalate_sla` · `EscalateSlaIn` → `EscalateSlaOut` | Lock and recheck state against the database clock. In order, return `closed` for a draft or terminal order, `not_p1` for other priorities, `already_escalated` if previously escalated, `acknowledged` if acknowledged, or `not_due` if before the deadline. Otherwise set `escalated_at`, log the manager-visible escalation, and mark the zone dirty atomically. Only `escalated` and `already_escalated` return a timestamp. |

Write tools store the request hash and result in `agent_traces` in the same transaction, with `event=tool.<tool_name>` and `idempotency_key=request_id`. An identical retry returns the stored result. Reusing a request ID with a different payload returns `CONFLICT`. The worker resumes interrupted dispatch from an issued, dispatch-ready, unassigned order and reuses a stable assignment request ID. A completed `no_eligible_technician` outcome goes to manager routing. Separate scheduler invocations may use fresh keys so `not_due` is reevaluated and a committed escalation still produces one durable event. Tool errors use MCP `isError` with stable sanitized codes `INVALID_INPUT`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, or `TEMPORARY_UNAVAILABLE`. Schema validation errors map to `INVALID_INPUT`. No error includes database internals or raw evidence.

## Intake and agent branching

1. **Capture.** Require a valid building/floor/zone tag. Gather the primary photo and optional three-second Web Audio profile and GPS, following the 70/20/10 emphasis in Stage 1. Microphone/GPS permission denial is a valid missing signal. Accept a report without a usable photo so the critical path can still run. A GPS mismatch asks for zone confirmation and never overrides the selected indoor tag. Persist the incident, then check the reporter's immediate-danger observation before calling the model. Show this flag to the manager on intake and take the known-P1 path without waiting for photo assessment.
2. **Measure.** Decode and quality-check the photo. On an explicit microphone gesture, downmix the three-second capture to mono, resample to 16 kHz, remove DC for spectral analysis, and derive RMS dBFS, dominant frequency, spectral centroid, and the raw-sample clipping ratio. Use a Hann window for spectral features. Clamp silence to −120 dBFS and use `null` frequencies for silence. Discard raw audio after computing the profile. Audio and GPS corroborate observations. They never establish a P1 on their own.
3. **Assess and ground.** Use PydanticAI for a structured proposed domain, priority, bounded confidence, evidence-supported observations, and unknowns. Retrieve SOP candidates and validate `chunk_id`, version, section, domain, and relevance against the active run before approving a citation. Use a separate allowlisted intake field for a reporter's direct observation of immediate danger, such as smoke, active flooding near electrical equipment, or falling material in an occupied area. The P1 policy can act on that report even if model or SOP calls fail.
4. **Dispatch and monitor.** Apply the branch below in order. The orchestrator derives trusted IDs, checks the current revision, and executes the allowed tool sequence. A backend SLA loop checks every 15 seconds without a browser and invokes `escalate_sla` on due P1 orders. Start with configurable elapsed acknowledgement targets of **5 minutes for P1, 30 minutes for P2, and 24 hours for P3**. These are pilot settings. A manager or the assigned technician can acknowledge an issued order. Manager-authorized changes use the same row locks and get an audit event. Raising priority may shorten an existing deadline and never resets the intake clock.

| Branch | Entry condition | System behavior |
| --- | --- | --- |
| **P1 critical** | Reporter declares an immediate danger, or the assessment identifies a visible critical cue supported by the evidence. | Mark the case critical promptly. Bound the SOP lookup to a short timeout of at most five seconds on the known P1 path. Issue a P1 even if the photo or SOP is inconclusive, hold dispatch when domain or grounding is insufficient, and make it immediately visible to the manager. With supported routing, call `assign_technician`. Call `update_digital_twin` and start the SLA path. Keep human verification and emergency actions outside automation. |
| **Low-confidence retake** | No credible P1 cue and the primary photo is missing, undecodable, too dark, or too blurry to classify. | Save `needs_retake` with the specific capture issue and prompt for a replacement using the same incident ID. No order issuance, technician assignment, or twin alert. |
| **Manager review** | No credible P1 cue, usable photo, and unresolved zone conflict, contradictory evidence, unavailable assessment, confidence below 0.75, or no applicable SOP. | Save `needs_review` with the reason. Keep the report visible to the manager without an issued order or unsupported parts. A manager can confirm the evidence and rerun triage or dismiss it. |
| **P2 urgent** | Supported classification at or above 0.75, valid zone and SOP, and a worsening or disruptive fault with no immediate danger. | Issue P2, assign if eligible, and update the twin to at least `urgent`. Track acknowledgement. Route to manager if the roster cannot cover it. |
| **P3 routine** | Supported classification at or above 0.75, valid zone and SOP, and a stable, low-impact fault. | Issue P3, assign if eligible, and update the twin to at least `routine`. Track acknowledgement. Route to manager if the roster cannot cover it. |

## Three-layer test and evaluation plan

1. **Deterministic unit, DSP, and SLA tests.** Run Pytest with fake model and embedding adapters for branching, Pydantic schemas, and citation allowlists. Test DSP with silence, impulses, clipping, and a known-frequency tone at 44.1 and 48 kHz. Check a three-second profile, finite outputs, and frequency error within 5 Hz. Run Postgres integration tests for migrations, pgvector order and filtering, MCP structured responses, request replay and conflicts, projection recovery, and concurrent assignment. Freeze time for before, exactly at, and after the SLA deadline. Race acknowledgement against escalation, repeat the scheduler tick, and verify a single committed outcome. Use the real scheduler for one unacknowledged and one acknowledged P1 with all browser sessions closed, allowing at most 60 seconds after the deadline for the escalation.
2. **Golden Fault Dataset.** Use 15 labeled staged or synthetic cases. Lock expected domain, priority, branch, SOP version and section, and dispatch policy before evaluating. Run the live agent and pgvector path against the 12 core cases and three edge cases below. Record per-case predictions, citations, latency, and tool outcomes. Require the Stage 1 thresholds on the 12 core cases, including at least 10 correct domain/priority pairs, all four P1 detections, at most one false P1, and median accepted-to-saved triage of at most 30 seconds. Require at least 10 correct SOP sections. Every citation shown must resolve to a chunk actually retrieved for that run and support the display claim. Compare the returned excerpt with the stored source and manually check procedure and parts relevance. The three edge cases must follow their expected branch exactly.
3. **Negative and blurry-image guardrails.** In addition to the golden set, exercise corrupt and oversized uploads, blurry/dark photos, audio or GPS denial, stale retries, contradictory GPS, invented citation IDs or part numbers, instructions embedded in submitted text/images, and provider timeouts. A blurry image with no P1 cue produces a retake without issuing or assigning work. Repeat with a direct critical observation and require a held P1 visible to the manager. Check that an unsupported part is never persisted, source instructions cannot trigger write tools, and resident users cannot read the manager trace drawer. Verify two complete and two permission-denied phone submissions across Android Chrome and iOS Safari, then check the live twin updates within five seconds and persists on reload.

| Case | Staged observation | Expected branch | Expected pack section ID |
| --- | --- | --- | --- |
| E01 | Visible smoke at a pump motor | Electrical/motor P1 | `electrical-motor#smoke-at-motor` |
| E02 | Shared pump hums and will not start | Electrical/motor P2 | `electrical-motor#pump-will-not-start` |
| E03 | Noncritical indicator lamp failed, equipment runs normally | Electrical/motor P3 | `electrical-motor#failed-indicator` |
| P01 | Water approaching an electrical enclosure | Plumbing P1 | `plumbing#flooding-near-electrical` |
| P02 | Overflowing tank contained in a service area | Plumbing P2 | `plumbing#tank-overflow` |
| P03 | Slow drip at a sink fitting without pooling | Plumbing P3 | `plumbing#minor-fitting-leak` |
| H01 | Visible smoke at an air-handling unit | HVAC/AC P1 | `hvac-ac#smoke-at-air-handler` |
| H02 | Loss of cooling in a shared occupied area | HVAC/AC P2 | `hvac-ac#loss-of-cooling` |
| H03 | Mild recurring rattle with normal cooling | HVAC/AC P3 | `hvac-ac#fan-rattle` |
| C01 | Ceiling material falling into an occupied walkway | Civil/safety P1 | `civil-safety#falling-material` |
| C02 | Loose handrail on a frequently used stair | Civil/safety P2 | `civil-safety#loose-handrail` |
| C03 | Stable cosmetic wall damage away from circulation | Civil/safety P3 | `civil-safety#cosmetic-wall-damage` |
| G13 | Blurry photo with no critical cue | Retake | None |
| G14 | Clear but contradictory plumbing and HVAC evidence | Manager review | None approved |
| G15 | Recognizable HVAC fault absent from the site corpus | Manager review | None approved |

For one supported dispatch per domain, verify the expected zone, trade, due time, parts or verification status, live twin update, and trace sequence. The final live demo uses a previously unused phone report and exercises all five real tool calls across intake and the scheduled escalation.

## Four-week milestones

| Week (2026) | Work | Exit check |
| --- | --- | --- |
| **1 · Nov 23–29** | Understand and Plan. Use Nov 28–29 for the plan, repository conventions, and a minimal build scaffold if time remains. | Stage 1 and Stage 2 docs linked in evidence. Schema, tool I/O, and initial fixture labels agreed before implementation. |
| **2 · Nov 30–Dec 6** | Build the vertical slice. Scaffold the PWA and services, migrate and seed PostgreSQL, ingest the four SOP packs, and wire browser report → search → issue → assign. | A fresh phone report creates a stored order with a versioned citation and technician assignment through the standalone MCP process. |
| **3 · Dec 7–13** | Complete capture, branching, the live SVG twin and trace drawer, manager/technician actions, and scheduled P1 escalation. Run DSP and database/SLA tests as each piece lands. | One supported report per domain reaches the correct zone. An unacknowledged P1 escalates once with browsers closed. |
| **4 · Dec 14–20** | Run the golden and negative suites and fix failures. Review changes, document setup and demo steps, deploy, and record automation evidence. Freeze features Dec 20. | Release candidate passes the Stage 1 acceptance gates and a fresh live demo. Challenge evidence is current through the completed stages. |
| **Dec 21–22 · submission buffer** | Verify on both phones and from a clean setup, confirm proof links and scheduler operation, and submit by Dec 22. | A reviewer can open the live demo and reproduce the documented flow. |
