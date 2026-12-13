# Embedding functions & multimodal retrieval

## The embedding function is a real choice

An **embedding function (EF)** turns your text/images into vectors. Chroma calls it
automatically on `add`/`query` if attached to the collection. Two rules:
- **Use the same EF for writes and queries.** A mismatch (different model/dimension/
  normalization) silently destroys recall.
- **Local vs API.** Local EFs (OpenCLIP, sentence-transformers) pull heavy ML deps;
  API EFs (`OpenAIEmbeddingFunction`, Cohere, Gemini) keep the client thin — pair
  them with the **`chromadb-client` thin client** in serverless/microservice
  deployments (see clients reference). With a thin client, embedding generation
  **must** be offloaded to an external API (no local ML).

```python
from chromadb.utils.embedding_functions import OpenAIEmbeddingFunction
ef = OpenAIEmbeddingFunction(api_key_env_var="OPENAI_API_KEY",
                             model_name="text-embedding-3-small")
col = client.get_or_create_collection("kb", embedding_function=ef)
```

## Multimodal: one unified vector space

Multimodal embedding models project **different data types into a single shared
space**, so a text query ("a chef mixing ingredients") lands near an actual kitchen
photo — cross-modal retrieval with no change to query logic (no separate silos/
indices per modality).

- **OpenCLIP** — `OpenCLIPEmbeddingFunction` runs local inference (PyTorch +
  OpenCLIP), embedding both text strings and image arrays into a shared space.
- **Google Gemini** — `gemini-embedding-*` natively embeds text, images, video
  segments, and PDFs. A common agentic pattern: `yt-dlp` to download video →
  `ffmpeg` to extract frames (e.g. 1/sec) → Gemini EF to populate a collection → a
  reasoning agent runs agentic search loops over visual + transcript data together.
- **Superlinked (SIE)** — `SIEEmbeddingFunction` ingests **pre-computed** embeddings
  from advanced models (SigLIP, ColPali).

## Data loaders + URI references (keep binaries OUT of the DB)

Storing raw JPEGs/MP4s in the database (SQLite or object storage) bloats state and
tanks performance. Instead use the **URI-reference + Data Loader** pattern:

1. **Ingest URIs**, not raw bytes: pass an array of `uris` (local paths or cloud
   bucket URLs) alongside metadata.
2. On `add`/`upsert`, a registered **data loader** (e.g. the built-in `ImageLoader`)
   fetches the asset at each URI, computes the embedding via the active EF, and
   stores **only the vector + the URI string**.
3. On retrieval, include the `data` flag (`include=[..., "data"]`) and the query
   executor re-fetches the raw asset via the loader, serving it alongside distances
   and metadata.

Net effect: the vector DB stays lean; the heavy binaries live in the filesystem or
object bucket and are pulled on demand.

## Topic-wise official reference URLs

- Multimodal embeddings & data loaders — https://docs.trychroma.com/docs/embeddings/multimodal
- OpenCLIP — https://docs.trychroma.com/integrations/embedding-models/open-clip
- Google Gemini — https://docs.trychroma.com/integrations/embedding-models/google-gemini
- Superlinked — https://docs.trychroma.com/integrations/embedding-models/superlinked
- Generate dense embeddings — https://docs.trychroma.com/reference/embeddings-api/generate-dense-embeddings
