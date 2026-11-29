import argparse
import asyncio
import os

import uvicorn
from dotenv import load_dotenv

from sitetwin_api.main import build_pipeline
from sitetwin_api.mcp_client import FacilityClient
from sitetwin_api.settings import Settings
from sitetwin_api.worker import sweep
from sitetwin_facility_db.database import database_engine


async def run_once() -> int:
    settings = Settings.from_env()
    engine = database_engine()
    try:
        result = await sweep(build_pipeline(settings, engine, FacilityClient(settings)))
        print(result.model_dump_json())
        return int(result.failures > 0)
    finally:
        await engine.dispose()


def main() -> None:
    load_dotenv()
    parser = argparse.ArgumentParser(description="SiteTwin API and SLA worker")
    parser.add_argument(
        "command", choices=("serve", "sla-sweep"), nargs="?", default="serve"
    )
    args = parser.parse_args()
    if args.command == "sla-sweep":
        raise SystemExit(asyncio.run(run_once()))
    uvicorn.run(
        "sitetwin_api.main:create_app",
        factory=True,
        access_log=False,
        host=os.getenv("API_HOST") or "127.0.0.1",
        port=int(os.getenv("API_PORT") or "8000"),
        # The limiter needs the original socket peer to enforce its trust list.
        proxy_headers=False,
    )


if __name__ == "__main__":
    main()
