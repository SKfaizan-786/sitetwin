import hashlib
import math
import re
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import Select, func, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from sitetwin_facility_db.models import SopChunk

RRF_OFFSET = 60


def candidate_chunks(facility_id: UUID, domain: str | None) -> Select:
    query = select(SopChunk).where(
        SopChunk.active.is_(True),
        or_(SopChunk.facility_id.is_(None), SopChunk.facility_id == facility_id),
    )
    return query.where(SopChunk.domain == domain) if domain is not None else query


async def corpus_version(
    session: AsyncSession, candidates: Select, *, postgres: bool
) -> tuple[bytes, set[str]]:
    # PostgreSQL's row version also covers in-place re-embedding. SQLite test
    # corpora use immutable versioned chunks and local deterministic embeddings.
    revision = literal_column("sop_chunks.xmin::text") if postgres else SopChunk.body
    rows = await session.execute(
        candidates.with_only_columns(
            SopChunk.id,
            SopChunk.version,
            SopChunk.source_path,
            SopChunk.embedding_model,
            revision,
        ).order_by(SopChunk.id)
    )
    digest = hashlib.sha256()
    models = set()
    for row in rows:
        digest.update(repr(tuple(row)).encode())
        models.add(row.embedding_model)
    return digest.digest(), models


def cosine_distance(first: Sequence[float], second: Sequence[float]) -> float:
    dot = math.fsum(a * b for a, b in zip(first, second, strict=True))
    similarity = dot / (math.hypot(*first) * math.hypot(*second))
    return max(0.0, min(2.0, 1.0 - similarity))


def tokens(text: str) -> set[str]:
    return set(re.findall(r"[^\W_]+", text.casefold()))


async def ranked_chunks(
    session: AsyncSession,
    candidates: Select,
    query: str,
    vector: Sequence[float],
    limit: int,
    *,
    postgres: bool,
) -> list[tuple[SopChunk, float]]:
    terms = tokens(query)
    if postgres:
        distance = SopChunk.embedding.cosine_distance(list(vector))
        semantic = candidates.with_only_columns(
            SopChunk.id,
            distance.label("distance"),
            func.row_number().over(order_by=(distance, SopChunk.id)).label("rank"),
        ).cte("semantic")
        document = func.to_tsvector("english", SopChunk.body)
        # Independent terms let long intake queries match even a single equipment
        # keyword. Quoting tokens keeps user text out of the query syntax.
        lexemes = " OR ".join(f'"{term}"' for term in sorted(terms))
        tsquery = func.websearch_to_tsquery("english", lexemes)
        relevance = func.ts_rank(document, tsquery)
        lexical = (
            candidates.with_only_columns(
                SopChunk.id,
                func.row_number()
                .over(order_by=(relevance.desc(), SopChunk.id))
                .label("rank"),
            )
            .where(document.bool_op("@@")(tsquery))
            .cte("lexical")
        )
        score = 1.0 / (RRF_OFFSET + semantic.c.rank) + func.coalesce(
            1.0 / (RRF_OFFSET + lexical.c.rank), 0.0
        )
        statement = (
            select(SopChunk, semantic.c.distance)
            .join(semantic, semantic.c.id == SopChunk.id)
            .outerjoin(lexical, lexical.c.id == SopChunk.id)
            .options(defer(SopChunk.embedding))
            .order_by(score.desc(), semantic.c.distance, SopChunk.id)
            .limit(limit)
        )
        return [
            (chunk, max(0.0, min(2.0, distance)))
            for chunk, distance in (await session.execute(statement)).tuples()
        ]

    rows = sorted(
        (
            (chunk, cosine_distance(vector, chunk.embedding))
            for chunk in await session.scalars(candidates)
        ),
        key=lambda row: (row[1], row[0].id),
    )
    overlap = sorted(
        ((len(terms & tokens(chunk.body)), chunk.id) for chunk, _ in rows),
        key=lambda item: (-item[0], item[1]),
    )
    lexical_scores = {
        chunk_id: 1 / (RRF_OFFSET + rank)
        for rank, (matches, chunk_id) in enumerate(overlap, 1)
        if matches
    }
    fused = sorted(
        enumerate(rows, 1),
        key=lambda item: (
            -(1 / (RRF_OFFSET + item[0]) + lexical_scores.get(item[1][0].id, 0)),
            item[1][1],
            item[1][0].id,
        ),
    )
    return [row for _, row in fused[:limit]]
