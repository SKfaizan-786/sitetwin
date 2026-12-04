import asyncio
import re
from collections import OrderedDict
from typing import TypeVar
from uuid import UUID

import httpx

from sitetwin_contracts.decisions import RETRIEVAL_EVENT, RetrievedSopChunks
from sitetwin_contracts.mcp import SearchFacilitySopsIn, SearchFacilitySopsOut, SopHit
from sitetwin_facility_db.embeddings import Embedder
from sitetwin_facility_db.models import AgentTrace, SopChunk, WorkOrder
from sitetwin_facility_db.sop_search import (
    candidate_chunks,
    corpus_version,
    ranked_chunks,
)
from sitetwin_mcp.errors import OperationError
from sitetwin_mcp.transactions import Transactions, require_active_run

CACHE_SIZE = 128
MAX_HITS = 8
CacheKey = tuple[UUID, str, str | None, str, bytes]
Value = TypeVar("Value")


def cache_get(cache: OrderedDict[CacheKey, Value], key: CacheKey) -> Value | None:
    if key not in cache:
        return None
    cache.move_to_end(key)
    return cache[key]


def cache_put(cache: OrderedDict[CacheKey, Value], key: CacheKey, value: Value) -> None:
    cache[key] = value
    cache.move_to_end(key)
    if len(cache) > CACHE_SIZE:
        cache.popitem(last=False)


class SopRetrieval:
    def __init__(
        self, transactions: Transactions, embedder: Embedder, http: httpx.AsyncClient
    ) -> None:
        self.transactions = transactions
        self.embedder = embedder
        self.http = http
        self.embeddings: OrderedDict[CacheKey, tuple[float, ...]] = OrderedDict()
        self.results: OrderedDict[CacheKey, str] = OrderedDict()

    async def search(self, request: SearchFacilitySopsIn) -> SearchFacilitySopsOut:
        query = " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", request.query).split())
        if not query:
            raise OperationError("INVALID_INPUT")

        model = self.embedder.identity
        postgres = self.transactions.postgres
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
            revision, facility_id = order.evidence_revision, order.facility_id
            candidates = candidate_chunks(facility_id, request.domain)
            version, models = await corpus_version(
                session, candidates, postgres=postgres
            )
            if models - {model}:
                raise OperationError("TEMPORARY_UNAVAILABLE")

        key = (facility_id, query, request.domain, model, version)
        # Embedding can wait on a provider, so keep it outside the write transaction.
        vector = cache_get(self.embeddings, key)
        if vector is None:
            async with asyncio.timeout(5):
                vector = tuple(await self.embedder.embed(self.http, query))
            cache_put(self.embeddings, key, vector)

        async with self.transactions.write() as session:
            _, order = await self.transactions.lock_order(session, request.incident_id)
            require_active_run(
                order,
                request.run_id,
                await self.transactions.now(session),
                allow_held_p1=True,
            )
            if order.evidence_revision != revision or order.facility_id != facility_id:
                raise OperationError("CONFLICT")

            current_version, models = await corpus_version(
                session, candidates, postgres=postgres
            )
            if models - {model}:
                raise OperationError("TEMPORARY_UNAVAILABLE")
            key = (facility_id, query, request.domain, model, current_version)
            cached = cache_get(self.results, key)
            if cached is None:
                rows = await ranked_chunks(
                    session,
                    candidates.where(SopChunk.embedding_model == model),
                    query,
                    vector,
                    MAX_HITS,
                    postgres=postgres,
                )
                result = SearchFacilitySopsOut(
                    hits=[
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
                )
                # A PostgreSQL reseed can commit between statements at READ COMMITTED.
                # Cache only if the ranked rows came from the same visible corpus.
                if (
                    not postgres
                    or (await corpus_version(session, candidates, postgres=True))[0]
                    == current_version
                ):
                    cache_put(self.results, key, result.model_dump_json())
            else:
                result = SearchFacilitySopsOut.model_validate_json(cached)

            hits = result.hits[: request.limit]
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
