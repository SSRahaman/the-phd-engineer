# Grounding and RAG on Vertex AI — Google Search, Agent Search, RAG Engine

Deep dive for `references/grounding-and-rag.md`. Grounding and RAG both
anchor Gemini's output to a retrievable source instead of parametric memory
— the difference is *where the source lives* and *how much control you want
over retrieval*. This file covers all three managed paths; `tuning-sft.md`
covers the complementary "change the model's behavior" lever.

## Table of contents

1. [Pick the right lever](#pick-the-right-lever)
2. [Grounding with Google Search](#grounding-with-google-search)
3. [Grounding with Vertex AI Search / Agent Search](#grounding-with-vertex-ai-search--agent-search)
4. [Vertex AI RAG Engine](#vertex-ai-rag-engine)
5. [Reading grounding_metadata and citations](#reading-grounding_metadata-and-citations)
6. [Evaluating grounded/RAG responses](#evaluating-groundedrag-responses)
7. [Doc index](#doc-index)

## Pick the right lever

| Need | Use | Why |
|---|---|---|
| Answers that depend on facts newer than the model's training cutoff, from the open web | **Google Search grounding** | Zero setup, Google-hosted index, citations included |
| Answers grounded in *your* documents (support docs, contracts, internal wikis) with minimal engineering | **Vertex AI Search (Agent Search) data store** | Managed ingestion + retrieval + citations in one `Tool`; retrieval happens inside the Gemini call |
| Answers grounded in your documents **with control over chunking, embeddings, retrieval config, and vector backend** | **Vertex AI RAG Engine** | Same "attach a retrieval Tool" ergonomics, but you own the corpus, chunking strategy, and can swap the vector store |
| The model's *voice, format, or judgment* is wrong, not its facts | **Supervised fine-tuning** — not this file | Grounding cannot fix "answers correctly but in the wrong style/schema" — see `tuning-sft.md` |

All three grounding/RAG paths share one architectural property worth
internalizing: **retrieval happens inside the `generate_content` call.** You
attach a `Tool`, the service retrieves, and the response arrives already
grounded with citations. That's simpler than a hand-rolled RAG pipeline but
means you cannot inspect, re-rank, or filter retrieved chunks before they
reach the model. If you need that control (e.g. a re-ranker, a permissions
filter on retrieved chunks per end-user), do retrieval yourself against
Vertex AI Search's search API or your vector store directly and stuff the
result into the prompt instead of using the managed `Tool`.

## Grounding with Google Search

```python
from google import genai
from google.genai import types

client = genai.Client(vertexai=True, project=PROJECT_ID, location="us-central1")

google_search_tool = types.Tool(google_search=types.GoogleSearch())

response = client.models.generate_content(
    model="gemini-3.5-flash",
    contents="What were the major announcements at the most recent Google Cloud Next?",
    config=types.GenerateContentConfig(tools=[google_search_tool]),
)
print(response.text)
```

No data store to provision — this is the fastest way to cut hallucination on
anything time-sensitive (pricing, current events, "what's the latest version
of X"). Every grounded response includes `grounding_metadata.web_search_queries`
(what the model actually searched) and `grounding_metadata.search_entry_point`
(a Google-hosted, brand-guideline-compliant "Search Suggestions" widget you
are required to render if you show grounded results to end users — check the
current Grounding with Google Search terms of service for the display
requirement before shipping a public-facing feature on this).

## Grounding with Vertex AI Search / Agent Search

**Naming note:** Vertex AI Search was renamed **Agent Search** as part of
the Vertex AI → Gemini Enterprise Agent Platform rebrand (Cloud Next 2026).
The underlying resource paths and the **Discovery Engine API**
(`discoveryengine.googleapis.com`) are unchanged — only the marketing name
and some doc URLs moved. This file uses "Vertex AI Search" for the resource
type since that's what the SDK types and most existing infra-as-code still
call it; expect "Agent Search" in the console and newer docs.

**1. Create a data store** (one-time, via `gcloud` or console — ingest your
documents from Cloud Storage, BigQuery, or a website crawl):

```bash
gcloud alpha discovery-engine data-stores create my-support-docs \
  --project=$PROJECT_ID \
  --location=global \
  --collection=default_collection \
  --industry-vertical=GENERIC \
  --solution-types=SOLUTION_TYPE_SEARCH \
  --content-config=CONTENT_REQUIRED
```

Then import documents (Cloud Storage JSONL/unstructured, or a website
connector) — this is a longer-running, separate ingestion step; treat it as
infrastructure, not something you re-run inline in a request handler.

**2. Ground a Gemini call against it:**

```python
from google.genai import types

# Targets ONE specific data store:
vertex_search_tool = types.Tool(
    retrieval=types.Retrieval(
        vertex_ai_search=types.VertexAISearch(
            datastore=f"projects/{PROJECT_ID}/locations/global/collections/default_collection/dataStores/my-support-docs",
        ),
    ),
)

# Alternative: target a search APP/ENGINE instead, which can blend results
# across multiple underlying data stores:
vertex_search_tool_engine = types.Tool(
    retrieval=types.Retrieval(
        vertex_ai_search=types.VertexAISearch(
            engine=f"projects/{PROJECT_ID}/locations/global/collections/default_collection/engines/my-search-app",
        ),
    ),
)

response = client.models.generate_content(
    model="gemini-3.5-flash",
    contents="What is our refund policy for enterprise customers?",
    config=types.GenerateContentConfig(tools=[vertex_search_tool]),
)
```

Use `datastore` when you know exactly which corpus to search; use `engine`
when you've configured a search app spanning multiple data stores (e.g.
"support docs" + "product docs" + "internal wiki") and want Vertex AI Search
itself to decide which to draw from.

## Vertex AI RAG Engine

RAG Engine is the right choice over a bare Vertex AI Search data store when
you need control over **chunking, embedding model choice, retrieval top-k,
or the vector backend** — Vertex AI Search's data store is closer to a
managed black box; RAG Engine exposes the pipeline's knobs.

**Important SDK note:** corpus management (`create_corpus`, `import_files`,
listing/deleting files) is **still on the legacy `vertexai` package**
(`google-cloud-aiplatform`), not yet on `google-genai`. Install both:

```bash
pip install --upgrade google-genai google-cloud-aiplatform
```

**1. Create a corpus with an explicit embedding model:**

```python
import vertexai
from vertexai import rag

vertexai.init(project=PROJECT_ID, location="us-central1")

embedding_model_config = rag.RagEmbeddingModelConfig(
    vertex_prediction_endpoint=rag.VertexPredictionEndpoint(
        publisher_model="publishers/google/models/text-embedding-005",
    ),
)

rag_corpus = rag.create_corpus(
    display_name="support-docs-corpus",
    # Default backend if you omit backend_config is RagManagedDb — a
    # Google-managed, Spanner-backed store provisioned in a Google-tenant
    # project and billed under standard Spanner SKUs. Swap in Vertex AI
    # Vector Search (or a supported third-party store: Pinecone, Weaviate)
    # via backend_config when you need ANN at very large scale or want the
    # index in your own project for cost/ops reasons.
    backend_config=rag.RagVectorDbConfig(
        rag_embedding_model_config=embedding_model_config,
    ),
)
```

**2. Ingest files** (Cloud Storage, Google Drive, or direct upload; chunking
config controls how source documents are split before embedding):

```python
rag.import_files(
    rag_corpus.name,
    paths=["gs://my-bucket/support-docs/"],
    transformation_config=rag.TransformationConfig(
        chunking_config=rag.ChunkingConfig(
            chunk_size=512,      # tokens per chunk
            chunk_overlap=100,   # overlap between adjacent chunks
        ),
    ),
)
```

Smaller chunks improve retrieval precision (less irrelevant text per hit)
but increase the number of chunks needed to answer a question that spans
multiple sections — 512/100 is a reasonable starting point for prose
documentation; tighten `chunk_size` for dense reference material (API docs,
tables) and loosen it for narrative content.

**3. Query it — bridge into a `google-genai` retrieval `Tool`:**

```python
from google.genai import types

rag_tool = types.Tool(
    retrieval=types.Retrieval(
        vertex_rag_store=types.VertexRagStore(
            rag_resources=[
                types.VertexRagStoreRagResource(rag_corpus=rag_corpus.name),
            ],
            rag_retrieval_config=types.RagRetrievalConfig(
                top_k=10,
                filter=types.RagRetrievalConfigFilter(vector_distance_threshold=0.5),
            ),
        ),
    ),
)

response = client.models.generate_content(
    model="gemini-3.5-flash",
    contents="Summarize the escalation process for a P1 incident.",
    config=types.GenerateContentConfig(tools=[rag_tool]),
)
```

`top_k` trades recall for prompt-size/cost (more retrieved chunks = more
context tokens); `vector_distance_threshold` is your relevance floor — set
it too loose and irrelevant chunks dilute the answer, too tight and thin
corpora return nothing. Tune both against a held-out set of real questions,
not by intuition.

RAG Engine also supports feeding a **Vertex AI Feature Store** as the
retrieval backend for structured/tabular grounding data alongside document
chunks — relevant if your grounding source is a mix of documents and
row-level business data (see `vertex-mlops-pipelines.md` for Feature Store
setup).

## Reading grounding_metadata and citations

Every grounded response (Google Search, Vertex AI Search, or RAG Engine)
returns the same shape of metadata on the candidate:

```python
candidate = response.candidates[0]
metadata = candidate.grounding_metadata

for support in metadata.grounding_supports:
    # support.segment gives the character range in response.text this
    # citation covers; support.grounding_chunk_indices points into
    # metadata.grounding_chunks
    print(support.segment.text, "-> chunk(s)", support.grounding_chunk_indices)

for i, chunk in enumerate(metadata.grounding_chunks):
    # For Google Search: chunk.web.uri / chunk.web.title
    # For Vertex AI Search / RAG Engine: chunk.retrieved_context.uri / .title
    source = chunk.web or chunk.retrieved_context
    print(i, source.title, source.uri)
```

Render citations from `grounding_supports` + `grounding_chunks`, not by
asking the model to cite itself in the answer text — the structured metadata
is authoritative and machine-checkable; a model-generated citation string is
not.

## Evaluating grounded/RAG responses

Treat grounding quality as a first-class metric, not an afterthought:

- **Citation precision/recall** — for a labeled eval set, check whether
  `grounding_chunks` actually contain the source of the claims made in the
  answer (precision) and whether all claims that needed a citation got one
  (recall).
- **Faithfulness** — does the generated answer actually follow from the
  retrieved chunks, or did the model ignore them and answer from parametric
  memory anyway? This is a common silent failure mode with `MINIMAL`/`LOW`
  `thinking_level` on complex multi-chunk synthesis — if faithfulness drops,
  raise the thinking level before blaming retrieval.
- Vertex AI's **Gen AI evaluation service** (`vertexai.preview.evaluation`
  in the legacy SDK, being folded into `google-genai` — check current SDK
  surface before committing to an import path) supports groundedness and
  citation-quality metrics out of the box against a labeled dataset; use it
  instead of hand-rolling an LLM-as-judge harness unless you have
  domain-specific criteria it doesn't cover.

## Doc index

- `docs.cloud.google.com/gemini-enterprise-agent-platform/models/grounding/grounding-with-google-search`
- `docs.cloud.google.com/gemini-enterprise-agent-platform/models/grounding/grounding-with-vertex-ai-search`
- `docs.cloud.google.com/gemini-enterprise-agent-platform/models/vertex-ai-search` — Agent Search / Vertex AI Search overview + rename note
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/rag-engine/rag-overview` — RAG Engine overview
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/rag-engine/use-ragmanageddb-with-rag` — RagManagedDb specifics
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/rag-engine/supported-rag-models`
- `github.com/GoogleCloudPlatform/generative-ai` —
  `gemini/grounding/intro-grounding-gemini.ipynb`,
  `search/vertexai-search-options/vertexai_search_options.ipynb`,
  `gemini/rag-engine/rag_engine_vector_search.ipynb`
