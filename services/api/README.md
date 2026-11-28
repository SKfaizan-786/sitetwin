# SiteTwin database setup

From the repository root, copy `.env.example` to `.env` and set a local `POSTGRES_PASSWORD`. Leave `DATABASE_URL` blank to use the `POSTGRES_*` settings, or set it explicitly for an existing PostgreSQL database. The migration role must be able to enable `vector` if the extension is absent.

```sh
uv sync --all-packages --locked
docker compose up -d --wait postgres
uv run alembic -c services/api/alembic.ini upgrade head
uv run python services/api/scripts/seed.py --root data/sops
uv run pytest services/api/tests
```

The seed inserts seven demo zones and four synthetic technicians while preserving existing zone and roster state. Ingestion treats `--root` as the full active corpus. Each anchored procedure produces one deterministic chunk. Bump the SOP version when procedures change and preserve existing citation IDs and anchors. Replaced versions remain addressable by their original chunk IDs. The initial migration leaves the shared `vector` extension installed on downgrade.

`EMBEDDING_PROVIDER=auto` uses the single configured key among `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, and `OPENAI_API_KEY`. With multiple keys, explicitly choose `gemini`, `openrouter`, or `openai`. Set `EMBEDDING_MODEL` to override the provider default with a model that supports 1,536 dimensions. Without keys, `auto` uses deterministic token hashing. Set `EMBEDDING_PROVIDER=local` to force offline mode. Provider errors abort the import transaction. After a provider or model change, rerun ingestion before starting retrieval and use the same embedding configuration for queries. [Gemini embeddings](https://ai.google.dev/api/embeddings) · [OpenRouter embeddings](https://openrouter.ai/docs/api/api-reference/embeddings/create-embeddings) · [OpenAI embeddings](https://platform.openai.com/docs/api-reference/embeddings/create)
