# Stage 7 · Ship SiteTwin

| Production endpoint | Deployment |
| --- | --- |
| [SiteTwin web](https://sitetwin.skfaizanuddin.dev) | Next.js on Vercel in Sydney (`syd1`) |
| [SiteTwin API](https://api.sitetwin.skfaizanuddin.dev) | FastAPI on Ubuntu 24.04 EC2 in AWS Sydney (`ap-southeast-2`). DNS points to an Elastic IP and Caddy terminates HTTPS. PostgreSQL with pgvector and standalone FastMCP use an internal Docker network. |

## 1. Prepare EC2 and Docker

1. Launch an Ubuntu Server 24.04 EC2 instance in a public subnet in `ap-southeast-2` and associate an Elastic IP. In the EC2 security group, allow inbound TCP 80 and 443 for Caddy and TCP 22 only from your administration IP if using SSH. Leave 5432, 8000, and 8001 unpublished and closed to inbound traffic. Allow outbound access to the registries, Let's Encrypt, Resend, and the configured model provider.
2. Connect as `ubuntu`. Configure the official Docker apt repository using the Ubuntu instructions, then install Docker Engine with Compose. [Docker Engine installation](https://docs.docker.com/engine/install/ubuntu/)

   ```bash
   sudo apt update
   sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo systemctl enable --now docker
   sudo docker compose version
   ```

3. Clone the repository and check out the reviewed release commit or tag. Use the same revision for the Vercel deployment.

   ```bash
   git clone https://github.com/SKfaizan-786/sitetwin.git
   cd sitetwin
   git checkout --detach <release-ref>
   (umask 077; touch .env.production)
   chmod 600 .env.production
   ```

## 2. Configure Name.com DNS and Resend

1. In Vercel, import the Git repository and add `sitetwin.skfaizanuddin.dev` under **Settings → Domains**. Copy the project-specific CNAME target and any required ownership record.
2. In Resend, add `sitetwin.skfaizanuddin.dev` as a sending domain. Open **Name.com → My Domains → skfaizanuddin.dev → Manage DNS**. Use the authoritative DNS provider if the domain's nameservers are elsewhere. [Name.com DNS instructions](https://www.name.com/support/articles/206127137-adding-dns-records-and-templates)

   | Type | Name.com host relative to `skfaizanuddin.dev` | Value |
   | --- | --- | --- |
   | A | `api.sitetwin` | The EC2 Elastic IPv4 address |
   | CNAME | `sitetwin` | The target shown by Vercel |
   | TXT | The Vercel verification host, if requested | The verification value shown by Vercel |
   | TXT | `resend._domainkey.sitetwin`, or the DKIM host shown by Resend | The Resend DKIM value |
   | MX and TXT | `send.sitetwin`, or the SPF hosts shown by Resend | The Resend MX target and priority, and the SPF TXT value |

3. Check that `dig +short api.sitetwin.skfaizanuddin.dev A` returns the EC2 Elastic IP and Vercel marks the frontend domain valid. Remove any stale AAAA record at the API hostname if the instance has no public IPv6. Wait for Resend to verify the sending domain, then create a sending API key scoped to it. The sender is `noreply@sitetwin.skfaizanuddin.dev`. [Vercel custom domains](https://vercel.com/docs/domains/set-up-custom-domain) · [Resend verified domains](https://resend.com/docs/dashboard/domains/introduction)

## 3. Set backend environment variables

Edit `.env.production` on EC2. Replace every angle-bracketed placeholder with a deployment value. Generate independent secrets with `openssl rand -hex 32` for the database password, MCP token, session secret, and scheduler token. Restrict access to the file and keep it out of Git.

```dotenv
API_DOMAIN=api.sitetwin.skfaizanuddin.dev
WEB_ORIGIN=https://sitetwin.skfaizanuddin.dev
APP_BASE_URL=https://sitetwin.skfaizanuddin.dev
POSTGRES_DB=sitetwin
POSTGRES_USER=sitetwin
POSTGRES_PASSWORD=<database-password>
MCP_AUTH_TOKEN=<private-api-to-mcp-token>
SESSION_SECRET=<account-session-secret>
API_AUTH_TOKENS='{"<scheduler-token>":{"role":"internal","subject":"scheduler"},"<demo-manager-token>":{"role":"manager","subject":"manager-demo"}}'
TRIAGE_PROVIDER=gemini
GEMINI_API_KEY=<gemini-key>
EMAIL_PROVIDER=resend
RESEND_API_KEY=<resend-sending-key>
RESEND_FROM_EMAIL=noreply@sitetwin.skfaizanuddin.dev
REQUIRE_EMAIL_VERIFICATION=true
SLA_POLL_SECONDS=15
ENABLE_DEMO_SLA_SIMULATION=false
```

Ingestion and retrieval both use deterministic local SOP embeddings so MCP can run entirely on the internal Docker network. The API uses the configured remote provider for triage. If the proxy subnet overlaps an existing Docker or host network, set `EDGE_SUBNET` to a free private subnet and `EDGE_DYNAMIC_RANGE` to a smaller range inside it. Set `CADDY_PROXY_IP` to a usable address inside the subnet and outside the dynamic range.

## 4. Validate, build, migrate, and start the backend

Run these commands from the repository root on EC2. The multi-stage API image installs the application and Alembic in `/app/.venv` during the build. The lean runtime image omits `uv`, so invoke `alembic` and `python` directly. Ingestion seeds the four versioned SOP packs and the synthetic Demo Building zones and roster.

```bash
prod() { sudo docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }
prod config --quiet
prod build --pull api mcp
prod up -d --wait postgres
prod run --rm --no-deps api alembic -c services/api/alembic.ini upgrade head
prod run --rm --no-deps api alembic -c services/api/alembic.ini current --check-heads
prod run --rm --no-deps api python -m sitetwin_api.ingest_sops --root data/sops
sudo docker run --rm --network none -e API_DOMAIN=api.sitetwin.skfaizanuddin.dev \
  -v "$PWD/docker/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine \
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
prod up -d --wait
prod ps
curl --fail --silent --show-error https://api.sitetwin.skfaizanuddin.dev/health
```

`/health` verifies PostgreSQL and authenticated MCP communication. If HTTPS is still provisioning, check the API DNS records, ports 80 and 443, and `prod logs --tail=100 caddy`, then retry. Preserve the Caddy volumes for certificate renewal. Preserve PostgreSQL and the private API upload volume across container replacement. Keep the normal in-process SLA poll enabled for timely escalation and notification delivery. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

For an update, back up PostgreSQL to a private location with `pg_dump` (and back up any retained uploads required by your policy). Build the reviewed revision, stop API and MCP for schema or corpus changes, then repeat the migration, ingestion, startup, and health checks. Retain the previous revision and a compatible database backup for rollback.

## 5. Deploy the Vercel frontend

1. Set **Framework Preset** to **Next.js** and **Root Directory** to `apps/web`. Enable **Include source files outside of the Root Directory in the Build Step** so the build can use the root pnpm workspace and lockfile. Use the detected pnpm version from the root `packageManager`, the frozen install, and `pnpm build` in the app. Use Vercel's native Next.js runtime and set the Functions region to Sydney (`syd1`). [Vercel monorepos](https://vercel.com/docs/monorepos)
2. Add the following server-side variables in Vercel's **Production** environment, then deploy the reviewed revision. The public showcase uses a dedicated demo identity scoped to the synthetic Demo Building. [Web environment variables](../apps/web/README.md)

   | Variable | Value |
   | --- | --- |
   | `SITETWIN_API_URL` | `https://api.sitetwin.skfaizanuddin.dev` |
   | `WEB_ORIGIN` | `https://sitetwin.skfaizanuddin.dev` |
   | `WEB_DEMO_ENABLED` | `true` |
   | `WEB_DEMO_SESSION_SECRET` | An independent random secret of at least 32 characters |
   | `WEB_DEMO_MANAGER_TOKEN` | The dedicated Demo Building bearer from `API_AUTH_TOKENS` |
   | `WEB_DEMO_RESIDENT_TOKEN`, `WEB_DEMO_GUARD_TOKEN` | Use distinct Demo Building bearers with roles `resident` and `guard` and separate subjects in the API mapping. |
   | `WEB_DEMO_TECHNICIAN_ELECTRICAL_TOKEN`, `WEB_DEMO_TECHNICIAN_PLUMBING_TOKEN`, `WEB_DEMO_TECHNICIAN_HVAC_TOKEN`, `WEB_DEMO_TECHNICIAN_CIVIL_TOKEN` | Match each technician bearer to its seeded trade. Only configured roles appear in the switcher. |

3. Open the custom HTTPS domain, sign in, and submit a fresh staged report. Vercel's native runtime uses a shared report rate-limit bucket per egress IP at the API. Keep test photo uploads small enough for Vercel's 4.5 MB request limit, including multipart overhead. The twin client reconnects when a Vercel streaming invocation reaches its duration limit. [Vercel Function limits](https://vercel.com/docs/functions/limitations)

## 6. Enable the GitHub Actions SLA sweep

In the repository, open **Settings → Secrets and variables → Actions** and add these repository secrets.

| Secret | Value |
| --- | --- |
| `SITETWIN_API_URL` | `https://api.sitetwin.skfaizanuddin.dev` |
| `SITETWIN_SCHEDULER_TOKEN` | The same bearer used for the `internal` entry in EC2's `API_AUTH_TOKENS` |

Use **Actions → SLA sweep and health check → Run workflow**. Check for HTTP 200 on both health and sweep before relying on the 15-minute scheduled run as a backstop. Verify CI on the release revision, including the absence of Node 20 action warnings. [Stage 8 automation](08-automate.md)

## 7. Production smoke results

| Check | Observed during production testing |
| --- | --- |
| [Public API health](https://api.sitetwin.skfaizanuddin.dev/health) | `HTTP/2 200` with `{"database":true,"mcp":true}`. |
| Manager signup | Resend delivered a live six-digit verification code. The verified manager reached Facility Setup. |
| [One-click Demo Building](https://sitetwin.skfaizanuddin.dev) | The landing-page demo opened the seeded building without account signup. |
| GitHub Actions SLA sweep and health check | Manually triggered run #8 completed successfully on `main` at `7a2f496`. [Run screenshot](evidence/16-live-sla-sweep.png) |

### Remaining release checks

1. Open the twin as a manager and check that its stream receives the initial snapshot while the connection remains open. In another browser session, submit a new staged report and verify the affected zone updates within five seconds and survives reload.
2. Open the QR modal from the landing footer or workspace sidebar. Scan from Android Chrome and iOS Safari, use each browser's Add to Home Screen action, and start SiteTwin from the installed icon. Verify two complete and two permission-denied phone submissions across both platforms. Verify that a supported report reaches the expected zone and technician with versioned SOP evidence.
3. On a disposable deployed stack, run the [15-case live scorecard](04-test.md#opt-in-live-scorecard) with synthetic photos and its disposable credentials. Use a fresh P1 for the browser-closed SLA check. Close browser sessions before the deadline, then verify exactly one escalation within 60 seconds after the deadline and no escalation for a P1 acknowledged before its deadline. Verify the assignment, escalation, and recovery emails using test inboxes. Enable email verification only after testing delivery.
4. Record each gate and link sanitized proof in the [Codex evidence tracker](../CODEX_EVIDENCE.md). [Stage 2 acceptance plan](02-plan.md#three-layer-test-and-evaluation-plan)

## PR #15 offline Golden Fault scorecards

Both runs used the scripted model and local embeddings. The PostgreSQL run used a disposable pgvector database at Alembic head with the four SOP packs seeded.

| Metric | SQLite | PostgreSQL |
| --- | --- | --- |
| P1 recall | 4/4 | 4/4 |
| False P1s | 0/8 | 0/8 |
| Correct domain and priority | 12/12 | 12/12 |
| Expected SOP section and version | 12/12 | 12/12 |
| Grounded citations | 12/12 | 12/12 |
| Guardrails | 3/3 | 3/3 |
| Verified dispatch | 4/4 trades | 4/4 trades |
| Median triage latency | 0.830 s | 1.290 s |

The local production smoke test built both images, migrated and seeded pgvector, and confirmed that both application containers ran as UID 10001 without pytest installed. The API could write to its mounted upload volume. Through a loopback-only Caddy proxy, `/health` reported a working database and authenticated MCP connection, and the twin stream delivered its initial snapshot while the connection remained open.

The SQLite suite finished with 138 passes and two PostgreSQL-only skips. The PostgreSQL suite finished with 139 passes and one failure in `test_order_detail_retained_thumbnail_and_progress`, which received an empty grounded-SOP list. That test passed when rerun by itself. Ruff, frontend lint and typechecking, all 56 frontend tests with one worker, and the Next.js production build passed.

The deployed release gates still include the live-provider scorecard, Android and iOS acceptance, and browser-closed SLA verification with fresh P1s. Check the hosted CI logs for the Node 20 warning fix on the release revision.
