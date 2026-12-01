import asyncio
import math
import re
from uuid import UUID

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from sitetwin_contracts.decisions import RETRIEVAL_EVENT, RetrievedSopChunks
from sitetwin_contracts.mcp import SearchFacilitySopsIn, SearchFacilitySopsOut, SopHit
from sitetwin_facility_db.embeddings import Embedder
from sitetwin_facility_db.models import AgentTrace, SopChunk, WorkOrder
from sitetwin_mcp.errors import OperationError
from sitetwin_mcp.transactions import Transactions, require_active_run


def cosine_distance(first: list[float], second: list[float]) -> float:
    dot = math.fsum(a * b for a, b in zip(first, second, strict=True))
    similarity = dot / (math.hypot(*first) * math.hypot(*second))
    return max(0.0, min(2.0, 1.0 - similarity))


class SopRetrieval:
    def __init__(
        self, transactions: Transactions, embedder: Embedder, http: httpx.AsyncClient
    ) -> None:
        self.transactions = transactions
        self.embedder = embedder
        self.http = http

    async def search(self, request: SearchFacilitySopsIn) -> SearchFacilitySopsOut:
        query = " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", request.query).split())
        if not query:
            raise OperationError("INVALID_INPUT")

        async with self.transactions.sessions() as session:
            order = await session.get(WorkOrder, request.incident_id)
            if order is None:
                raise OperationError("NOT_FOUND")
            require_active_run(
                order,
                request.run_id,
                await self.transactions.now(session),
                allow_held_p1=True,
            )
            revision = order.evidence_revision

        # Embed outside the transaction and verify the run again before recording hits.
        async with asyncio.timeout(5):
            vector = await self.embedder.embed(self.http, query)

        async with self.transactions.write() as session:
            _, order = await self.transactions.lock_order(session, request.incident_id)
            require_active_run(
                order,
                request.run_id,
                await self.transactions.now(session),
                allow_held_p1=True,
            )
            if order.evidence_revision != revision:
                raise OperationError("CONFLICT")

            rows = await self._ranked_chunks(
                session, request, vector, order.facility_id
            )
            hits = [
                SopHit(
                    chunk_id=chunk.id,
                    sop_key=chunk.sop_key,
                    version=chunk.version,
                    source_path=chunk.source_path,
                    section_anchor=chunk.section_anchor,
                    domain=chunk.domain,
                    excerpt=chunk.body,
                    cosine_distance=distance,
                )
                for chunk, distance in rows
            ]
            details = RetrievedSopChunks(
                evidence_revision=revision, chunk_ids=[hit.chunk_id for hit in hits]
            )
            session.add(
                AgentTrace(
                    incident_id=order.id,
                    run_id=request.run_id,
                    event=RETRIEVAL_EVENT,
                    tool_name="search_facility_sops",
                    details=details.model_dump(mode="json"),
                )
            )
            return SearchFacilitySopsOut(hits=hits)

    async def _ranked_chunks(
        self,
        session: AsyncSession,
        request: SearchFacilitySopsIn,
        vector: list[float],
        facility_id: UUID,
    ) -> list[tuple[SopChunk, float]]:
        candidates = select(SopChunk).where(
            SopChunk.active.is_(True),
            or_(SopChunk.facility_id.is_(None), SopChunk.facility_id == facility_id),
        )
        if request.domain is not None:
            candidates = candidates.where(SopChunk.domain == request.domain)
        mismatch = candidates.where(SopChunk.embedding_model != self.embedder.identity)
        if await session.scalar(select(mismatch.exists())):
            raise OperationError("TEMPORARY_UNAVAILABLE")
        candidates = candidates.where(
            SopChunk.embedding_model == self.embedder.identity
        )

        if self.transactions.postgres:
            distance = SopChunk.embedding.cosine_distance(vector)
            ordered = (
                candidates.add_columns(distance.label("distance"))
                .options(defer(SopChunk.embedding))
                .order_by("distance", SopChunk.id)
                .limit(request.limit)
            )
            return [
                (chunk, max(0.0, min(2.0, score)))
                for chunk, score in (await session.execute(ordered)).all()
            ]

        rows = [
            (chunk, cosine_distance(vector, chunk.embedding))
            for chunk in await session.scalars(candidates)
        ]
        return sorted(rows, key=lambda hit: (hit[1], hit[0].id))[: request.limit]
