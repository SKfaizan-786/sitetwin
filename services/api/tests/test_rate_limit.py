import httpx
from fastapi import FastAPI, Request

from sitetwin_api.auth import ReportRateLimiter
from sitetwin_api.settings import Settings


async def test_forwarded_rate_limit_buckets_require_a_trusted_socket_peer():
    settings = Settings(
        session_secret="synthetic-secret",
        mcp_auth_token="synthetic-mcp",
        auth_tokens={},
        reports_per_ip=1,
        forwarded_allow_ips=["192.0.2.10"],
    )
    limiter = ReportRateLimiter(settings)
    app = FastAPI()

    @app.post("/reports")
    async def report(request: Request):
        limiter.check(request)
        return {"accepted": True}

    def client(peer):
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, client=(peer, 54321)),
            base_url="http://testserver",
        )

    async with client("::ffff:192.0.2.10") as proxy:
        first = {"X-Forwarded-For": "invalid, 198.51.100.1"}
        second = {"X-Real-IP": "198.51.100.2"}
        assert (await proxy.post("/reports", headers=first)).status_code == 200
        assert (await proxy.post("/reports", headers=second)).status_code == 200
        limited = await proxy.post("/reports", headers=first)
        assert limited.status_code == 429
        assert int(limited.headers["Retry-After"]) > 0

    async with client("192.0.2.20") as direct:
        assert (await direct.post("/reports", headers=first)).status_code == 200
        assert (await direct.post("/reports", headers=second)).status_code == 429
        assert (await direct.post("/reports")).status_code == 429


def test_forwarded_allow_ips_loads_literal_addresses_from_environment(monkeypatch):
    monkeypatch.setenv("SESSION_SECRET", "synthetic-secret")
    monkeypatch.setenv("MCP_AUTH_TOKEN", "synthetic-token")
    monkeypatch.setenv("API_AUTH_TOKENS", "{}")
    monkeypatch.setenv("API_FORWARDED_ALLOW_IPS", "127.0.0.1, ::1")
    assert {str(ip) for ip in Settings.from_env().forwarded_allow_ips} == {
        "127.0.0.1",
        "::1",
    }
