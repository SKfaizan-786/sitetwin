import hashlib
import math
import os
import re
from dataclasses import dataclass, field

import httpx

from sitetwin_facility_db.models import EMBEDDING_DIMENSIONS

PROVIDERS = {
    "gemini": ("GEMINI_API_KEY", "gemini-embedding-001"),
    "openrouter": ("OPENROUTER_API_KEY", "openai/text-embedding-3-small"),
    "openai": ("OPENAI_API_KEY", "text-embedding-3-small"),
}


@dataclass(frozen=True)
class Embedder:
    provider: str
    model: str
    api_key: str = field(default="", repr=False)

    @property
    def identity(self) -> str:
        return f"{self.provider}:{self.model}"

    async def embed(self, client: httpx.AsyncClient, content: str) -> list[float]:
        if self.provider == "local":
            vector = [0.0] * EMBEDDING_DIMENSIONS
            for token in re.findall(r"\w+", content.casefold()) or ["empty"]:
                digest = hashlib.sha256(token.encode("utf-8")).digest()
                index = int.from_bytes(digest[:4], "big") % EMBEDDING_DIMENSIONS
                vector[index] += 1
        else:
            vector = await self._remote_embedding(client, content)
        if len(vector) != EMBEDDING_DIMENSIONS or not all(
            math.isfinite(x) for x in vector
        ):
            raise ValueError("Embedding has invalid dimensions or non-finite values")
        norm = math.hypot(*vector)
        if not norm or not math.isfinite(norm):
            raise ValueError("Embedding has an invalid magnitude")
        return [value / norm for value in vector]

    async def _remote_embedding(
        self, client: httpx.AsyncClient, content: str
    ) -> list[float]:
        try:
            if self.provider == "gemini":
                model = self.model.removeprefix("models/")
                response = await client.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:embedContent",
                    headers={"x-goog-api-key": self.api_key},
                    json={
                        "content": {"parts": [{"text": content}]},
                        "outputDimensionality": EMBEDDING_DIMENSIONS,
                    },
                )
                response.raise_for_status()
                return response.json()["embedding"]["values"]
            endpoint = (
                "https://openrouter.ai/api/v1/embeddings"
                if self.provider == "openrouter"
                else "https://api.openai.com/v1/embeddings"
            )
            response = await client.post(
                endpoint,
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={
                    "input": content,
                    "model": self.model,
                    "dimensions": EMBEDDING_DIMENSIONS,
                },
            )
            response.raise_for_status()
            return response.json()["data"][0]["embedding"]
        except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError):
            raise RuntimeError(f"{self.provider} embedding request failed") from None


def configured_embedder() -> Embedder:
    if (
        int(os.getenv("EMBEDDING_DIMENSIONS") or EMBEDDING_DIMENSIONS)
        != EMBEDDING_DIMENSIONS
    ):
        raise ValueError("This database schema requires 1536-dimensional embeddings")
    provider = os.getenv("EMBEDDING_PROVIDER") or "auto"
    if provider == "auto":
        configured = [name for name, (key, _) in PROVIDERS.items() if os.getenv(key)]
        if len(configured) > 1:
            raise ValueError(
                "Select EMBEDDING_PROVIDER when multiple embedding keys are set"
            )
        provider = configured[0] if configured else "local"
    if provider == "local":
        return Embedder("local", "token-hash-v1")
    if provider not in PROVIDERS:
        raise ValueError("Unknown EMBEDDING_PROVIDER")
    key_name, default_model = PROVIDERS[provider]
    api_key = os.getenv(key_name)
    if not api_key:
        raise ValueError(f"{key_name} is required for {provider} embeddings")
    return Embedder(provider, os.getenv("EMBEDDING_MODEL") or default_model, api_key)
