import os

from dotenv import load_dotenv
from sqlalchemy import URL, make_url
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine


def database_url() -> URL:
    load_dotenv()
    configured = os.getenv("DATABASE_URL")
    if configured:
        url = make_url(configured)
        if url.drivername in {"postgres", "postgresql"}:
            return url.set(drivername="postgresql+asyncpg")
        if url.drivername != "postgresql+asyncpg":
            raise ValueError("DATABASE_URL must use PostgreSQL with asyncpg")
        return url
    password = os.getenv("POSTGRES_PASSWORD")
    if not password:
        raise ValueError("Set DATABASE_URL or POSTGRES_PASSWORD")
    return URL.create(
        "postgresql+asyncpg",
        username=os.getenv("POSTGRES_USER", "sitetwin"),
        password=password,
        host=os.getenv("POSTGRES_HOST", "localhost"),
        port=int(os.getenv("POSTGRES_PORT", "5432")),
        database=os.getenv("POSTGRES_DB", "sitetwin"),
    )


def database_engine() -> AsyncEngine:
    return create_async_engine(database_url(), pool_pre_ping=True)
