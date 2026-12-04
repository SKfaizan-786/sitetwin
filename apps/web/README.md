# SiteTwin web app

Run the [FastAPI and MCP setup](../../services/api/README.md) first so the API can retrieve SOPs and use the seven seeded zones.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --dir apps/web dev
```

Create `apps/web/.env.local` with the following server-only settings.

| Variable | Value |
| --- | --- |
| `SITETWIN_API_URL` | FastAPI origin. Defaults to `http://127.0.0.1:8000`. |
| `WEB_DEMO_ENABLED` | Set to `true` for an isolated local or judge demo. Visitors to an enabled instance can select any configured demo role. |
| `WEB_DEMO_SESSION_SECRET` | Independent random secret of at least 32 characters for signing the demo role cookie. |
| `WEB_DEMO_RESIDENT_TOKEN`, `WEB_DEMO_GUARD_TOKEN`, `WEB_DEMO_MANAGER_TOKEN`, `WEB_DEMO_TECHNICIAN_TOKEN` | Corresponding bearer tokens from the API's `API_AUTH_TOKENS` configuration. Unconfigured roles are hidden. |
| `WEB_ORIGIN` | Canonical public web origin when serving behind a reverse proxy. Local direct requests use their origin. |
| `WEB_FORWARDED_ALLOW_IPS` | Optional comma-separated literal IP addresses of reverse proxies directly connecting to Next.js. Leave blank for direct browser connections. |

A technician token's API subject must match an actual technician roster UUID. SiteTwin stores the role in a signed HTTP-only session cookie. The browser calls the same-origin Next.js proxy. The proxy forwards only supported routes and adds the selected role token server-side. Use HTTPS when testing phones over a network. Browser camera, microphone, GPS, and service worker availability depend on a secure context.

In an isolated demo where Next.js also receives `API_AUTH_TOKENS` in its server environment, a single configured identity for a role can supply that role's demo token. When multiple identities share a role, set the corresponding `WEB_DEMO_*_TOKEN` explicitly. Choose a roster identity for the trade used in the demo report, then open **My Assigned Jobs** and acknowledge the assignment.

The sample field cases contain synthetic images and acoustic summaries. Select a case and submit it through the same report form used for new evidence. The real backend decides the outcome. The PWA provides an offline reconnect page and sends reports when connected.

The manager feed reconnects automatically and replaces its state with the next backend snapshot. The technician view refreshes assigned orders every four seconds. Keep SSE buffering disabled at any reverse proxy. Demo role selection is shared within a browser profile. Use separate profiles or devices to test resident intake and the manager feed side by side.

The intake stepper polls the reporter's progress route while triage runs. SOP retrieval can begin before visual assessment completes because the model receives the retrieved excerpts. The manager drawer shows retained evidence in **Operations** and tool attempts in **Agent & MCP Trace**. With `ENABLE_DEMO_SLA_SIMULATION=true` on FastAPI, **Simulate SLA Breach** is available on an issued, unacknowledged P1. Use a fresh synthetic P1 to see the real sweep change the zone to Escalated.

### Per-client report rate limits

Set `API_FORWARDED_ALLOW_IPS=127.0.0.1,::1` in the root `.env` when Next.js connects to FastAPI on the same host. Across hosts, list the immediate Next.js proxy's literal IP address instead. An empty list makes FastAPI rate-limit by the direct socket peer. Keep FastAPI private to the web tier when enabling proxy trust, and use `uv run sitetwin-api serve` so the application can validate the socket peer before using the forwarded address.

Run the web app with the documented `pnpm dev` or `pnpm start` scripts. The web server replaces forwarded addresses from direct browser connections with the socket address. If a trusted reverse proxy sits in front of Next.js, the public ingress must overwrite `X-Forwarded-For` with the actual client address and strip or overwrite `X-Real-IP` before forwarding. Restart both servers after changing the trust settings.

## Verify

```sh
pnpm --dir apps/web lint
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build
```

The frontend tests cover FFT extraction and sensor-denial fallbacks, report creation, the seven-zone map, SSE state updates, and the manager and technician action contracts.

Demo technician switching uses one API bearer per seeded technician. Configure the four trade-specific server variables in `.env.example` with the corresponding technician bearers from `API_AUTH_TOKENS`, or share that mapping with the web server. Restart both services after configuration changes.
