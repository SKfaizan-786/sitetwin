import argparse
import asyncio
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import httpx
from sqlalchemy import select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from sitetwin_api.database import database_engine
from sitetwin_api.embeddings import Embedder, configured_embedder
from sitetwin_api.models import SopChunk, Technician, Zone
from sitetwin_api.sops import SopSection, load_sections
from sitetwin_facility_db.models import DEMO_FACILITY_ID, Facility

ZONES = (
    ("B", "pump-room", "Basement Pump Room"),
    ("G", "lobby", "Ground Lobby"),
    ("G", "electrical-panel", "Ground Electrical Panel"),
    ("1", "common-area", "Floor 1 Common Area"),
    ("2", "common-area", "Floor 2 Common Area"),
    ("3", "common-area", "Floor 3 Common Area"),
    ("T", "water-tank", "Terrace Water Tank"),
)
TECHNICIANS = (
    ("electrical_motor", "Demo Electrical Technician"),
    ("plumbing", "Demo Plumbing Technician"),
    ("hvac_ac", "Demo HVAC Technician"),
    ("civil_safety", "Demo Civil Technician"),
)


async def seed_fixtures(session: AsyncSession) -> None:
    await session.execute(
        insert(Facility)
        .values(
            id=DEMO_FACILITY_ID,
            name="Demo Building",
            slug="demo-building",
            address_label="Demo Building",
        )
        .on_conflict_do_nothing(index_elements=["id"])
    )
    zones = insert(Zone).values(
        [
            {
                "id": uuid5(NAMESPACE_URL, f"sitetwin/demo/zone/{floor}/{code}"),
                "facility_id": DEMO_FACILITY_ID,
                "building_code": "demo",
                "floor_code": floor,
                "zone_code": code,
                "label": label,
                "svg_element_id": f"zone-{floor.lower()}-{code}",
            }
            for floor, code, label in ZONES
        ]
    )
    await session.execute(
        zones.on_conflict_do_nothing(
            index_elements=["facility_id", "building_code", "floor_code", "zone_code"]
        )
    )
    technicians = insert(Technician).values(
        [
            {
                "id": uuid5(NAMESPACE_URL, f"sitetwin/demo/technician/{trade}"),
                "facility_id": DEMO_FACILITY_ID,
                "trade": trade,
                "display_name": name,
            }
            for trade, name in TECHNICIANS
        ]
    )
    await session.execute(technicians.on_conflict_do_nothing(index_elements=["id"]))


async def ingest_sections(
    session: AsyncSession,
    sections: list[SopSection],
    embedder: Embedder,
    client: httpx.AsyncClient,
) -> None:
    # The input is the full active corpus. Older versions remain available by ID.
    existing = {
        chunk.id: chunk
        for chunk in await session.scalars(
            select(SopChunk).where(SopChunk.facility_id.is_(None))
        )
    }
    requested = {section.id: section for section in sections}
    versions = {(section.sop_key, section.version) for section in sections}
    existing_versions = {(chunk.sop_key, chunk.version) for chunk in existing.values()}
    if any(
        (chunk.sop_key, chunk.version) in versions and chunk.id not in requested
        for chunk in existing.values()
    ):
        raise ValueError("Removing a procedure requires a new SOP version")

    for section in sections:
        chunk = existing.get(section.id)
        if chunk is None:
            if (section.sop_key, section.version) in existing_versions:
                raise ValueError(
                    f"Adding {section.citation_id} requires a new SOP version"
                )
            session.add(
                SopChunk(
                    id=section.id,
                    sop_key=section.sop_key,
                    version=section.version,
                    domain=section.domain,
                    source_path=section.source_path,
                    section_anchor=section.section_anchor,
                    chunk_index=0,
                    body=section.body,
                    embedding=await embedder.embed(client, section.body),
                    embedding_model=embedder.identity,
                    active=True,
                )
            )
            continue
        if chunk.body != section.body or chunk.domain != section.domain:
            raise ValueError(
                f"Changing {section.citation_id} requires a new SOP version"
            )
        if chunk.embedding_model != embedder.identity:
            chunk.embedding = await embedder.embed(client, section.body)
            chunk.embedding_model = embedder.identity
        chunk.source_path = section.source_path
        chunk.active = True

    await session.execute(
        update(SopChunk)
        .where(
            SopChunk.facility_id.is_(None),
            SopChunk.active,
            SopChunk.id.not_in(requested),
        )
        .values(active=False)
    )


async def seed(engine: AsyncEngine, root: Path, embedder: Embedder) -> int:
    sections = load_sections(root)
    sessions = async_sessionmaker(engine)
    async with httpx.AsyncClient(timeout=15) as client, sessions.begin() as session:
        # Serialize seed transactions so concurrent imports cannot activate mixed corpora.
        if engine.dialect.name == "postgresql":
            await session.execute(text("SELECT pg_advisory_xact_lock(1920475071)"))
        await seed_fixtures(session)
        await ingest_sections(session, sections, embedder, client)
    return len(sections)


async def run(root: Path) -> None:
    engine = database_engine()
    try:
        embedder = configured_embedder()
        count = await seed(engine, root, embedder)
        print(
            f"Seeded demo zones and technicians and activated {count} SOP chunks ({embedder.identity})."
        )
    finally:
        await engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Seed SiteTwin and ingest its active SOP corpus"
    )
    parser.add_argument("--root", type=Path, default=Path("data/sops"))
    args = parser.parse_args()
    asyncio.run(run(args.root))


if __name__ == "__main__":
    main()
