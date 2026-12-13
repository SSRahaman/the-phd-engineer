# Clients & SDKs

Chroma keeps the **same API across deployment modes** — code written against a
`PersistentClient` moves to `HttpClient`/`CloudClient` with minimal change. SDKs:
Python, TypeScript, Rust, plus beta mobile (Swift, Android).

## Python — full vs thin client

The full `chromadb` package carries heavy deps (local ML models, SQLite binaries,
data-science libs). In serverless/microservice contexts (e.g. AWS Lambda) shipping
it is an **anti-pattern**.

- **Thin client:** install **`chromadb-client`** — a pure **HTTP wrapper** with zero
  DB logic and no local embedding capability. With it, **vector generation must be
  offloaded to an external API** (OpenAI, Cohere, Gemini…).

```python
import chromadb
from chromadb.utils.embedding_functions import OpenAIEmbeddingFunction

client = chromadb.HttpClient(host="api.internal.network", port=8000)   # thin client
ef = OpenAIEmbeddingFunction(api_key_env_var="OPENAI_API_KEY",
                             model_name="text-embedding-3-small")
col = client.get_or_create_collection(name="global_knowledge_base",
                                      embedding_function=ef)

from chromadb import Search, K, Knn
pipeline = (Search()
    .where((K("department") == "legal") & (K("year") >= 2024))
    .rank(Knn(query="Intellectual property updates"))
    .limit(5).select(K.ID, K.DOCUMENT))
results = col.search(pipeline)
```

## TypeScript / Node.js

Promise-based, non-blocking — fits web backends.
```ts
import { ChromaClient } from "chromadb";
const client = new ChromaClient({ host: "10.0.1.45", port: 8000 });
const col = await client.getOrCreateCollection({ name: "ecommerce_catalog" });
const results = await col.query({
  queryTexts: ["Wireless noise cancelling headphones"],
  nResults: 10,
  where: { features: { $contains: "bluetooth" } },
});
```

## Rust

Type-safe bindings for maximum throughput/memory safety; filters are built as an
AST (`Where::Metadata(MetadataExpression { key, comparison, ... })`) via the
`chroma` crate + `tokio`.

## Mobile / edge (beta)

- **iOS/macOS (Swift):** `ChromaSwift` spins up a local vector instance, using
  `ChromaEmbedder` + **MLX** to run multimodal embeddings on Apple Silicon —
  on-device, no cloud.
- **Android (Kotlin/Java):** an `aar` package exposing `EphemeralClient` (in-memory)
  and `PersistentClient`, tuned for mobile memory constraints via the NDK.

## Practical guidance

- **Serverless / microservice → thin client + API EF.** Don't bundle the full
  `chromadb`.
- **Data/notebook/local prototype → full `chromadb` PersistentClient** (local EFs OK).
- **Keep the EF identical for writes and queries** regardless of SDK.
- **Async everywhere** you ingest in bulk (see the perf reference).

## Topic-wise official reference URLs

- Overview / SDKs — https://docs.trychroma.com/reference/overview
- Clients (Cloud/Persistent/Ephemeral/Http) — https://docs.trychroma.com/docs/run-chroma/clients
- General performance (thin client) — https://docs.trychroma.com/guides/performance/general
- Swift SDK — https://github.com/chroma-core/chroma-swift
- Android SDK — https://github.com/chroma-core/chroma-android
