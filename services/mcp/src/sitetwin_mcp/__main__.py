import argparse
import asyncio
import os
from datetime import timedelta

import httpx
from dotenv import load_dotenv

from sitetwin_contracts.mcp import Priority
from sitetwin_facility_db.database import database_engine
from sitetwin_facility_db.embeddings import configured_embedder
from sitetwin_mcp.orders import OrderOperations
from sitetwin_mcp.retrieval import SopRetrieval
from sitetwin_mcp.server import build_server
from sitetwin_mcp.transactions import Transactions

ACK_DEFAULTS: dict[Priority, int] = {"P1": 300, "P2": 1800, "P3": 86400}


def configured_ack_targets() -> dict[Priority, timedelta]:
    targets = {}
    for priority, default in ACK_DEFAULTS.items():
        key = f"SLA_{priority}_ACK_SECONDS"
        seconds = int(os.getenv(key) or default)
        if seconds <= 0:
            raise ValueError(f"{key} must be positive")
        targets[priority] = timedelta(seconds=seconds)
    return targets


async def run(transport: str, token: str | None, host: str, port: int) -> None:
    engine = database_engine(allow_sqlite=True)
    try:
        async with httpx.AsyncClient(timeout=5) as http:
            transactions = Transactions(engine)
            orders = OrderOperations(transactions, configured_ack_targets())
            retrieval = SopRetrieval(transactions, configured_embedder(), http)
            server = build_server(orders, retrieval, bearer_token=token)
            if transport == "stdio":
                await server.run_async(
                    transport="stdio", show_banner=False, log_level="INFO"
                )
            else:
                path = "/sse" if transport == "sse" else "/mcp"
                await server.run_async(
                    transport=transport,
                    show_banner=False,
                    log_level="INFO",
                    host=host,
                    port=port,
                    path=path,
                    stateless_http=transport == "streamable-http",
                    uvicorn_config={"access_log": False},
                )
    finally:
        await engine.dispose()


def main() -> None:
    load_dotenv()
    parser = argparse.ArgumentParser(
        description="Run the standalone SiteTwin MCP server"
    )
    parser.add_argument(
        "--transport", choices=("stdio", "streamable-http", "sse"), default="stdio"
    )
    parser.add_argument("--host", default=os.getenv("MCP_HOST") or "127.0.0.1")
    parser.add_argument("--port", type=int, default=os.getenv("MCP_PORT") or "8001")
    args = parser.parse_args()
    token = None
    if args.transport != "stdio":
        token = (os.getenv("MCP_AUTH_TOKEN") or "").strip()
        if not token:
            parser.error("Set MCP_AUTH_TOKEN for network transports")
    asyncio.run(run(args.transport, token, args.host, args.port))


if __name__ == "__main__":
    main()
