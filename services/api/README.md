# SiteTwin API

## Database setup

From the repository root, copy `.env.example` to `.env` and set a local `POSTGRES_PASSWORD`. Leave `DATABASE_URL` blank to use the `POSTGRES_*` settings, or set it explicitly for an existing PostgreSQL database. The migration role must be able to enable `vector` if the extension is absent.

```sh
uv sync --all-packages --locked
docker compose up -d --wait postgres
uv run alembic -c services/api/alembic.ini upgrade head
uv run python services/api/scripts/seed.py --root data/sops
uv run pytest services/api/tests
```

The seed inserts seven demo zones and four synthetic technicians while preserving existing zone and roster state. Ingestion treats `--root` as the full active corpus. Each anchored procedure produces one deterministic chunk. Bump the SOP version when procedures change and preserve existing citation IDs and anchors. Replaced versions remain addressable by their original chunk IDs. The initial migration leaves the shared `vector` extension installed on downgrade.

`EMBEDDING_PROVIDER=auto` uses the single configured key among `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, and `OPENAI_API_KEY`. With multiple keys, explicitly choose `gemini`, `openrouter`, or `openai`. Set `EMBEDDING_MODEL` to override the provider default with a model that supports 1,536 dimensions. Without keys, `auto` uses deterministic token hashing. Set `EMBEDDING_PROVIDER=local` to force offline mode. Provider errors abort the import transaction. After a provider or model change, rerun ingestion before starting retrieval and use the same embedding configuration for queries. [Gemini embeddings](https://ai.google.dev/api/embeddings) · [OpenRouter embeddings](https://openrouter.ai/docs/api/api-reference/embeddings/create-embeddings) · [OpenAI embeddings](https://platform.openai.com/docs/api-reference/embeddings/create)

## Run the API and worker

Set independent random values for `MCP_AUTH_TOKEN`, `SESSION_SECRET`, and the bearer tokens used in `API_AUTH_TOKENS`. Both services use the same database and MCP token. Configure `API_AUTH_TOKENS` as a JSON object in `.env`. Each key is a private bearer token and each value contains a role and a stable, opaque subject. A technician's subject must be their seeded `technicians.id`.

```dotenv
API_AUTH_TOKENS='{"<reporter-token>":{"role":"resident","subject":"resident-demo"},"<manager-token>":{"role":"manager","subject":"manager-demo"},"<scheduler-token>":{"role":"internal","subject":"scheduler-demo"}}'
```

Set `TRIAGE_PROVIDER` to `gemini`, `openrouter`, or `openai` and provide the corresponding API key. With `auto`, the API uses the first configured provider in that order. The Gemini default is `gemini-3.5-flash-lite`. Set `TRIAGE_MODEL` to a multimodal model that supports structured tool output on the chosen provider. Use `EMBEDDING_PROVIDER=local` for deterministic retrieval when conserving provider credits, and seed with the same embedding setting. The integration suite supplies a PydanticAI `FunctionModel` and local embeddings. A server without a configured model can still accept and surface direct reports of immediate danger and route other usable reports for review. [Gemini model pricing](https://ai.google.dev/gemini-api/docs/pricing.md) · [PydanticAI multimodal input](https://pydantic.dev/docs/ai/core-concepts/input/)

Start the services in separate terminals.

```sh
uv run sitetwin-mcp --transport streamable-http
uv run sitetwin-api serve
```

Open `http://127.0.0.1:8000/docs` for the interactive API reference. `WEB_ORIGIN` accepts a comma-separated list of frontend origins. The default report limit is ten authenticated submissions per client IP in 60 seconds, enforced per API process. Configure it with `REPORTS_PER_IP` and `REPORT_RATE_WINDOW_SECONDS`. Behind a reverse proxy, list the trusted proxy IPs in `API_FORWARDED_ALLOW_IPS`.

The API worker sweeps for due P1s every `SLA_POLL_SECONDS` and resumes interrupted triage or assignment. For a one-shot run from cron or GitHub Actions, use `uv run sitetwin-api sla-sweep` in an environment with database and MCP connectivity. It prints JSON counts and exits nonzero if a tool call failed. `SLA_POLL_SECONDS=0` disables the in-process jobs. With jobs enabled, expired normalized photos are removed from the private `UPLOAD_DIR` after `PHOTO_RETENTION_SECONDS`. Keep that directory outside the web server's public roots and share it among API replicas that recover one another's reports.

## Accounts and facility setup

Each facility represents one society or customer. Use `building_code` for a tower, block, or wing inside that facility. Floors and zones share the facility's manager and technician roster. Upgrade the database before starting either service. Migration `0003_facility_tenants` assigns existing zones, technicians, and work orders to Demo Building and keeps the built-in SOPs available to all facilities.

Set a random `SESSION_SECRET` of at least 32 bytes to enable account sign-in. Registration and login return `access_token`, `token_type`, `expires_in`, and `user` with the facility profile. Account session tokens expire after eight hours. The web sign-in uses a server-side proxy and an HTTP-only cookie. Static demo tokens continue to use Demo Building. The internal scheduler token processes due orders across all facilities. The demo geofence and SLA simulation apply to Demo Building.

| Method and path | Authentication | Body or result |
| --- | --- | --- |
| `POST /api/v1/auth/register` | Public | Send `name`, `email`, `password`, `facility_name`, `facility_slug`, and `address_label`. Creates the facility and its manager atomically. |
| `POST /api/v1/auth/login` | Public | Send `email` and `password` for a session. |
| `POST /api/v1/auth/forgot-password` | Public | Send `email`. Valid email submissions receive the same 200 response. A registered address can receive a reset link valid for 15 minutes. |
| `POST /api/v1/auth/reset-password` | Public | Send `token` and `new_password`. Success returns 204 and invalidates the reset link and all existing sessions for that account. |
| `POST /api/v1/auth/request-otp` | Public | Send `signup_id` from a pending registration to request a replacement code. Success returns 204. |
| `POST /api/v1/auth/verify-otp` | Public | Send `signup_id` and the six-digit `code`. Activates the signup and returns the account session. |
| `GET /api/v1/auth/me` | Bearer token | Returns the current principal with facility information. |
| `GET /api/v1/facility` | Bearer token | Returns the caller's facility. |
| `POST /api/v1/facility/zones` | Manager | Send `building_code`, `floor_code`, `zone_code`, and `label`. Optionally provide `svg_element_id`. |
| `GET /api/v1/facility/technicians` | Manager | Lists the facility's roster. |
| `POST /api/v1/facility/technicians` | Manager | Send `name`, `email`, `trade`, and an initial `password` of at least 12 characters. The technician can sign in and open My Assigned Jobs. |

## Email notifications

Set `APP_BASE_URL` to the public web origin used in account recovery links. `EMAIL_PROVIDER=auto` prefers configured Resend and tries SMTP if Resend is unavailable or rejects the send. Use `resend` or `smtp` to select one provider, or `dry_run` to disable delivery.

- For Resend, supply `RESEND_API_KEY` and `RESEND_FROM_EMAIL` from a verified sending domain.
- For SMTP, set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM_EMAIL`. Port 465 uses implicit TLS. Other ports require STARTTLS, including the default port 587. A Gmail sender can use its mailbox address and a Google App Password. The hosting environment needs outbound access to the configured SMTP port.

`REQUIRE_EMAIL_VERIFICATION=false` allows immediate signup by default. Enable verification after testing the selected mail provider. With verification enabled, `/auth/register` and `/auth/join` return 202 with a `signup_id`. Codes expire after 10 minutes. Each signup permits five incorrect guesses and up to three sends spaced at least one minute apart. A replacement invalidates the previous code. The signup expires after 30 minutes.

Recovery and verification logs omit recipients, links, codes, and message content. For assignment and escalation dry runs, the worker captures up to 100 recent messages in process memory. Assignment emails go to the assigned technician, and P1 SLA escalation emails go to managers of the affected facility. Legacy roster entries can have no email address.

MCP queues each notification with its assignment or escalation. The API worker processes the queue separately with the configured polling interval. The `notification.email` trace records counts for `accepted`, `failed`, `dry_run`, or `no_recipient`. Acceptance indicates that the configured provider accepted the send request. A failed send is recorded as a completed attempt, and order and escalation state remain durable. [Resend send endpoint](https://resend.com/docs/api-reference/emails/send-email)

## Endpoints

| Method and path | Authentication | Behavior |
| --- | --- | --- |
| `GET /health` | Public | Checks database and authenticated MCP connectivity. Returns 503 when either is unavailable. |
| `POST /api/v1/reports` | Resident, guard, or manager | Accepts new reports and retakes. Returns the stored status, decision branch, and whether zone confirmation is needed. A durable report still processing returns 202. |
| `GET /api/v1/incidents/{incident_id}/progress` | Original reporter or manager | Reads the current run's sensor, retrieval, work-order, and twin progress without exposing raw traces. |
| `POST /api/v1/incidents/{incident_id}/confirm-zone` | Original reporter or manager | Confirms the recorded indoor tag and resumes triage for a report held by a GPS mismatch. |
| `POST /api/v1/incidents/{incident_id}/review` | Manager | Reruns or dismisses a review draft, or resolves an issued order. |
| `GET /api/v1/twin/zones` | Manager | Lists zones with projection state, active incidents, UTC deadlines, and the server clock. |
| `GET /api/v1/twin/stream` | Manager | Streams a current snapshot and subsequent order, zone, and escalation changes. |
| `GET /api/v1/work-orders` | Manager or technician | Lists manager-visible reports and work orders or the technician's assigned orders. Supports `limit` and `offset`. |
| `GET /api/v1/work-orders/{id}/detail` | Manager or assigned technician | Reads the display code, roster details, retained acoustic summary, runtime model, and stored versions of grounded SOP excerpts. |
| `GET /api/v1/work-orders/{id}/thumbnail` | Manager or assigned technician | Serves a private, non-cacheable JPEG up to 480 pixels on its longest edge while the normalized photo is retained. |
| `POST /api/v1/work-orders/{id}/acknowledge` | Manager or assigned technician | Records the first acknowledgment transactionally with the same lock order as the escalation tool. |
| `POST /api/v1/work-orders/{id}/simulate-sla-breach` | Manager | Requires `ENABLE_DEMO_SLA_SIMULATION=true`. Makes an issued, unacknowledged P1 overdue and runs the real MCP sweep for that order. |
| `GET /api/v1/incidents/{incident_id}/traces` | Manager | Lists ordered assessment summaries, retrieval receipts, policy decisions, and MCP tool outcomes. |
| `POST /api/v1/sla/sweep` | Internal | Runs the same due-P1 sweep and zone reconciliation as the CLI. |

### Submit reports

Send `Authorization: Bearer <token>`. Generate a fresh `incident_id` (UUID) and provide the exact `building_code`, `floor_code`, and `zone_code`. Replay with the same reporter and fields to retrieve current status. For a requested retake, reuse the incident ID and zone and supply a new `submission_id` (UUID). Conflicting changes to a received submission return 409.

In JSON, `photo` contains plain base64 of JPEG, PNG, or WebP bytes. In multipart, use the same field names with `photo` as a file part and encode nested `gps` and `acoustic_profile` as JSON strings. The photo limit is 5 MiB. Missing or unusable photos can still accompany an immediate-danger report. `immediate_danger` accepts `smoke_at_motor`, `smoke_at_air_handler`, `flooding_near_electrical`, or `falling_material`.

Omit `acoustic_profile` or `gps` when permission is declined. The acoustic profile contains `duration_seconds`, `rms_dbfs`, `dominant_frequency_hz`, `spectral_centroid_hz`, and `clipping_ratio`. GPS takes `lat` and `lng`. Set `SITE_LATITUDE`, `SITE_LONGITUDE`, and optionally `SITE_RADIUS_METERS` to compare GPS against the site. On mismatch, the submitter can confirm the indoor tag with `zone_confirmed=true` before submitting. Only the corroboration result is stored. The API strips photo metadata before retention and model calls.

New acoustic captures can also include `peak_dbfs`, `band_energy` as three low/mid/high proportions, and `pattern` as `quiet`, `steady`, `rattling`, or `hiss`. Older reports retain their original replay hashes and show whichever features were captured.

### Confirm a zone

If a report is held in `needs_review` with reason `zone_confirmation_required`, send its recorded `building_code`, `floor_code`, and `zone_code` as JSON to the confirmation endpoint. A successful confirmation reuses the saved evidence and creates one new triage run. Repeating the confirmation returns the current report status. A response of 202 means triage is in progress. The original submission keeps its original replay hash.

For an open or acknowledged P1 held for the same reason, confirmation releases dispatch when the existing assessment has approved SOP grounding. The issued work order, acknowledgment, and original SLA deadline are preserved.

### Review and close incidents

Send a JSON object with a fresh UUID `request_id` and an `action` of `rerun` or `dismiss` for an incident in `needs_review`. A rerun reuses the stored evidence and original report clock. If the photo has expired, triage can request a retake. Replaying the same action and request ID returns current state. Reusing that ID with a different action returns 409. Use `resolve` for an issued incident after it has been handled, including one that escalated.

| State | Available transition |
| --- | --- |
| `reported` | Intake runs triage. The recovery worker reclaims an expired run lease. |
| `needs_retake` | The original reporter submits a new capture with a new submission ID on the same incident. |
| `needs_review` | A manager reruns or dismisses the draft. A zone mismatch also supports zone confirmation. |
| `open`, `assigned`, `acknowledged` | Eligible orders can be assigned or recovered. Acknowledgment stops SLA escalation. A manager can resolve the order, and a grounded P1 held for a zone mismatch can release dispatch after confirmation. |
| Escalated | Escalation is a timestamp on an issued order. A manager can acknowledge or resolve the order. |
| `resolved`, `dismissed` | Terminal states. Closed incidents leave the active twin and remain in order and trace history. |

### Subscribe to changes

Use a streaming `fetch` with the manager's Bearer header. The first SSE event is `snapshot` with `server_time`, `zones`, and `work_orders`. Apply `work_order` and `zone` updates by ID and use `escalation` for escalation alerts. Reconnect with the same header and replace the local state with the new snapshot. The browser can compute countdowns from `ack_due_at` and the initial server clock. Keep buffering disabled for this endpoint at reverse proxies.

## Verify

```sh
uv run pytest
uv run ruff check .
uv run ruff format --check services packages
```

The intake suite drives both HTTP services over loopback and streams real SSE frames. It defaults to disposable SQLite data. To run it and the MCP PostgreSQL tests on pgvector, first migrate and seed a disposable database with local embeddings and set `SITETWIN_TEST_POSTGRES_URL` to its asyncpg URL.
