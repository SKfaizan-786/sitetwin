import asyncio

from alembic import context
from sqlalchemy.engine import Connection

from sitetwin_api.database import database_engine, database_url
from sitetwin_api.models import Base


def run_migrations(connection: Connection | None = None) -> None:
    options = (
        {"url": database_url(), "literal_binds": True}
        if connection is None
        else {"connection": connection}
    )
    context.configure(target_metadata=Base.metadata, **options)
    with context.begin_transaction():
        context.run_migrations()


async def run_online() -> None:
    engine = database_engine()
    try:
        async with engine.connect() as connection:
            await connection.run_sync(run_migrations)
    finally:
        await engine.dispose()


if context.is_offline_mode():
    run_migrations()
else:
    asyncio.run(run_online())
