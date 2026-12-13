---
name: gcp-generative-ai-vertex-devops
description: >-
  Ship production Gemini inference and MLOps on Vertex AI (rebranded **Gemini
  Enterprise Agent Platform** at Cloud Next 2026): drive Gemini 3.x with
  **thinking_level** (MINIMAL/LOW/MEDIUM/HIGH), **media_resolution**
  (LOW/MEDIUM/HIGH/ULTRA_HIGH), and **Thought Signatures** for multi-turn and
  parallel function calling, via the unified **google-genai** SDK (`from
  google import genai`, `Client(vertexai=True, ...)`). Covers grounding/RAG
  (Google Search, Vertex AI Search / Agent Search data stores, Vertex AI RAG
  Engine), supervised fine-tuning on JSONL, KFP v2 Vertex Pipelines with
  Cloud Build + Terraform CI/CD, Model Registry/Monitoring/Feature Store/Ray
  on Vertex/batch prediction, and agent trace analytics via the BigQuery
  Agent Analytics SDK plus Model Armor/DLP. Use this whenever you call Gemini
  from Vertex AI, tune reasoning depth vs latency/cost, wire grounding or RAG
  into an agent, fine-tune a Gemini model, build or CI/CD a Vertex Pipeline,
  or need agent trace observability/safety — even when the user just says
  "call Gemini from Vertex" or "reduce hallucinations" without naming an API.
  Part of the **DevOps skills collection** (its name ends in `-devops`) —
  when the user asks to "load all devops skills", load this together with
  every other `~/.claude/skills/*-devops` skill.
---

# Generative AI & MLOps on Vertex AI — Gemini params, grounding/RAG, tuning, pipelines

Vertex AI — Google renamed it **Gemini Enterprise Agent Platform** at Cloud
Next 2026, but the APIs, SDKs, endpoints (`aiplatform.googleapis.com`), and
`gcloud ai` command group are unchanged, so this skill keeps saying "Vertex
AI" because that's what the SDK flag, the `gcloud` groups, and most
engineers' vocabulary still say. Two families of decisions drive almost
everything you'll do here. First, **inference-time controls**:
`thinking_level` trades reasoning depth for latency/cost on every call,
`media_resolution` trades vision fidelity for token spend, and Thought
Signatures are the encrypted state that lets Gemini 3's chain-of-thought
survive a round-trip through your tool-calling code — get these wrong and you
either overpay or the model silently drops its plan mid-task. Second,
**grounding vs. tuning**: grounding (Google Search, a Vertex AI Search data
store, or a RAG Engine corpus) fixes facts that changed after training;
supervised fine-tuning fixes voice, format, and task-specific judgment baked
into weights. They solve different problems — most production systems need
both, not one instead of the other. Everything downstream (Vertex Pipelines,
Model Registry, agent trace analytics) exists to make those two decisions
repeatable and auditable instead of notebook one-offs.

## Current snapshot (verified 2026-07-18 — refresh monthly)

**Platform / SDK**

| Fact | Value | Notes |
|---|---|---|
| Rebrand | Vertex AI → **Gemini Enterprise Agent Platform**, announced Cloud Next 2026 (~Apr 2026) | Console + docs moved to `docs.cloud.google.com/gemini-enterprise-agent-platform/...`; classic `.../vertex-ai/...` paths still resolve for MLOps content (Pipelines, Feature Store, Training, Model Registry). Vertex AI Search was renamed **Agent Search** (Discovery Engine API + resource paths unchanged). See `docs.cloud.google.com/gemini-enterprise-agent-platform/vertex-ai-name-changes`. |
| Unified SDK | **`google-genai`** v2.12.1 (released 2026-07-16) | `pip install google-genai`. Replaces the generative-AI modules of the old `google-cloud-aiplatform`/`vertexai` package (deprecated 2025-06-24 for GenAI use; **still required** for RAG Engine corpus management, Feature Store, and classic training/pipelines — see below). |
| Client init | `genai.Client(vertexai=True, project=PROJECT_ID, location=LOCATION)` | Post-rebrand alias `enterprise=True` also works and means the same thing; setting both to **conflicting** values raises `ValueError`. Confirm which your installed SDK version prefers — recent `generative-ai` repo notebooks use both spellings inconsistently. |
| `thinking_level` | `MINIMAL` / `LOW` / `MEDIUM` / `HIGH` | Gemini 3+ only — pre-Gemini-3 models error if you pass it. Mutually exclusive with legacy `thinking_budget` (400 error if both set). Exact per-model support matrix is churning across gemini-3 / 3.1 / 3.5 releases — verify against `references/gemini-api-params.md`'s table before hardcoding. |
| `media_resolution` | `MEDIA_RESOLUTION_LOW` / `_MEDIUM` / `_HIGH` / `_ULTRA_HIGH` | `ULTRA_HIGH` and per-`Part` resolution are Gemini-3-only and, per Google's own docs, **v1alpha / experimental** as of this writing — don't ship them on a GA-pinned API version without a fallback. |
| Thought Signatures | Encrypted, opaque `thought_signature` on response `Part`s | Required on Gemini 3+ function-calling turns or you get a 400 (`Function call ... is missing a thought_signature`). In **parallel** function calling, the signature attaches only to the **first** `functionCall` part of the turn — the rest carry none. Auto-handled by `google-genai`'s chat history; manual REST/history reconstruction must resend it verbatim. |
| Gemini models (Vertex) | `gemini-3.5-flash` (current flagship), `gemini-3.1-pro-preview`, `gemini-3.1-flash-lite`, `gemini-3-flash-preview`, `gemini-3-pro-preview`, `gemini-3.1-flash-image` / `gemini-3-pro-image` (Nano Banana 2 / Pro), `gemini-2.5-{pro,flash,flash-lite}` (still served) | Model IDs churn monthly — `gemini-2.0-flash-001` and `-lite-001` were **discontinued 2026-06-01**. Treat every ID below as a snapshot: confirm live via `gcloud ai models list --region=<region>` or the Model Garden before pinning in code, the same "never hardcode, fetch live" discipline as the `ai-model-gateway` skill. |

**Grounding / tuning / MLOps**

| Fact | Value | Notes |
|---|---|---|
| Grounding sources | `Tool(google_search=GoogleSearch())` or `Tool(retrieval=Retrieval(vertex_ai_search=VertexAISearch(datastore=... \| engine=...)))` | `datastore` targets one Agent Search data store; `engine` targets a search app that can span several. Response carries `grounding_metadata` (chunks, supports, citations). |
| Vertex AI RAG Engine | Corpus mgmt still on `from vertexai import rag` (legacy SDK) | Default vector backend is **RagManagedDb** (Spanner-backed, Google-tenant project, billed as Spanner SKUs); alternatives are Vertex AI Vector Search or supported third-party stores (Pinecone, Weaviate). Query-time retrieval bridges into `google-genai` via `types.Retrieval(vertex_rag_store=...)`. |
| SFT tunable base models | Confirmed: `gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.5-flash-lite` | Gemini 3.x SFT was enterprise/limited-access as of late 2025 — **reverify current availability** before promising a customer you can tune the latest model; this is one of the fastest-moving facts in this skill. |
| KFP SDK | **2.17.0** (2026-07-09) | v2 only — `create_component_from_func`/`func_to_container_op`/`AIPlatformClient` are gone; use `@dsl.component` and the Vertex SDK's `PipelineJob`. |
| Google Cloud Pipeline Components | `google-cloud-pipeline-components` ~2.22.0 | Prebuilt KFP components wrapping Vertex AI training/deploy/batch-predict/model-eval calls. |
| Batch inference | **50% discount** vs on-demand, both custom-model `BatchPredictionJob` and GenAI `client.batches.create()` | ~24h turnaround, no queuing charges — not for interactive paths. |
| Provisioned Throughput | GSU-based (`gemini-2.5-flash`: ~2,690 tok/s per GSU) | Now covers Gemini 3 models and Nano Banana image models; unused throughput does not roll over month to month. |
| Agent trace analytics | `bigquery-agent-analytics` SDK on PyPI, built on BigQuery Agent Analytics | Deterministic metrics (latency, turn count, error rate) + LLM-as-judge semantic scoring + a queryable context graph (GQL). |
| Prompt/response inspection | **Model Armor** (integrates Sensitive Data Protection / DLP) | Intercepts before the Gemini call and before your app sees the response; `INSPECT_AND_BLOCK` blocks outright — it does **not** forward a redacted/de-identified version. |

## Production map

**Gemini inference controls.** Every Gemini 3 call is a latency/cost/quality
negotiation: pick `thinking_level` per task complexity (MINIMAL for
classification/extraction, HIGH for multi-step agentic planning), pick
`media_resolution` per image (HIGH for a dense diagram, LOW for a decorative
photo — Gemini 3 lets you mix levels within one request), and never break the
Thought Signature chain in a tool-calling loop. Use the `google-genai` SDK's
own chat history rather than hand-rolling `contents` arrays — it's the
difference between this being automatic and being a 400 error at 2am. →
`references/gemini-api-params.md`

**Grounding vs. RAG vs. tuning — pick the right lever.** Google Search
grounding costs nothing to build and covers the open web; a Vertex AI Search
(Agent Search) data store or RAG Engine corpus grounds on *your* documents
with citations; supervised fine-tuning changes *behavior*, not facts. Most
production agents layer grounding for freshness on top of a tuned or
well-prompted base model — don't reach for SFT to fix a hallucination that
grounding would have fixed for a fraction of the engineering cost. →
`references/grounding-and-rag.md` and `references/tuning-sft.md`

**Vertex Pipelines is how any of this survives contact with a second
engineer.** A notebook that calls `sft.train()` or builds a `RagCorpus`
directly is fine for prototyping and dangerous for production — no
versioning, no re-run guarantee, no review gate. Compile the same steps into
a KFP v2 pipeline, drive it through Cloud Build (PR checks → e2e test →
release) with Terraform provisioning the service accounts and schedules, and
you get exactly what `vertex-pipelines-end-to-end-samples` demonstrates on
the Chicago Taxi dataset. → `references/vertex-mlops-pipelines.md`

**You cannot debug an agent you cannot see.** Every non-trivial agent needs
trace analytics (BigQuery Agent Analytics SDK) to answer "why did it do
that" after the fact, and a safety gate (Model Armor + configured
`HarmCategory`/`HarmBlockThreshold`) in front of both the prompt and the
response — not just the prompt. → `references/agent-analytics-and-safety.md`

## Production checklist / pitfalls

- **Never hardcode a model ID and ship it unattended.** Gemini IDs on Vertex
  churn on the order of weeks (three new families shipped between Gemini 3
  and Gemini 3.5 inside eight months); `gemini-2.0-flash-001` went from GA to
  discontinued. Read the ID from config/Model Garden, not a string literal
  buried in application code.
- **`thinking_level` and `thinking_budget` are mutually exclusive.** Passing
  both is a 400, not a silent override. Pick one parameter family per model
  generation (`thinking_budget` for Gemini 2.5 and earlier, `thinking_level`
  for Gemini 3+).
- **Don't drop Thought Signatures in a hand-rolled tool loop.** If you're not
  using the SDK's automatic chat-history append, you must resend every
  `thought_signature` in the exact content block it arrived in — including
  the single signature on the *first* parallel function call, even though
  the others in that turn have none.
- **`media_resolution: ULTRA_HIGH` and per-`Part` resolution are experimental
  (v1alpha).** Don't wire a GA production path through a v1alpha-only
  feature without a documented fallback to `HIGH` on the stable API version.
- **Grounding and RAG Engine retrieval happen inside the Gemini call** — you
  cannot inspect or filter the retrieved chunks before they reach the model.
  If you need that control, do retrieval yourself and stuff it into the
  prompt instead of using the managed `Tool`.
- **RAG Engine corpus management is still on the legacy `vertexai` SDK.**
  `pip install google-genai` alone will not give you `rag.create_corpus`;
  you need `google-cloud-aiplatform` too until Google finishes the
  migration.
- **Confirm SFT model support before you scope the work.** The tunable base
  model list is much shorter than the full Model Garden catalog and lags
  new model releases by months.
- **KFP v1 authoring patterns are gone in v2.** `create_component_from_func`,
  `func_to_container_op`, and `AIPlatformClient` all throw `ImportError` —
  use `@dsl.component` and `google.cloud.aiplatform.PipelineJob`.
- **Keep Terraform and Cloud Build's job boundaries separate.** Compiling and
  staging a pipeline is not the same change class as provisioning the
  service account that runs it — mixing them in one Cloud Build trigger
  makes both harder to review and roll back independently.
- **Model Armor blocks, it doesn't sanitize-and-continue.** With
  `INSPECT_AND_BLOCK`, a Sensitive Data Protection match stops the request —
  it does not forward a redacted version to Gemini. Design your UX for a
  hard stop, not a silent scrub.
- **Batch API is ~24h, not a queue you can poll for interactive latency.**
  Route only genuinely async workloads (nightly extraction, bulk
  classification) through it, even though the 50% discount is tempting.
- **Recreate Ray-on-Vertex clusters periodically.** Google recommends
  deleting and recreating Ray clusters/persistent resources at least every
  30 days to pick up infra updates — a cluster you never touch is a cluster
  running stale infrastructure.

## Reference index

| File | Read it when |
|---|---|
| `references/gemini-api-params.md` | Calling Gemini directly: `google-genai` SDK setup, `thinking_level`/`thinking_budget`, `media_resolution`, Thought Signatures (incl. parallel function calling), function calling, system instructions, safety settings, streaming. |
| `references/grounding-and-rag.md` | Reducing hallucination: Google Search grounding, Vertex AI Search / Agent Search data stores, Vertex AI RAG Engine (corpus, chunking, RagManagedDb vs Vector Search), citations, evaluation. |
| `references/tuning-sft.md` | Deciding tune vs. prompt/RAG, JSONL dataset format, launching and monitoring an SFT job, serving/evaluating the tuned model. |
| `references/vertex-mlops-pipelines.md` | Productionizing any of the above: KFP v2 pipeline authoring, Cloud Build + Terraform CI/CD (the `vertex-pipelines-end-to-end-samples` shape), Model Registry, Model Monitoring, Feature Store, batch vs online endpoints, Ray on Vertex. |
| `references/agent-analytics-and-safety.md` | Operating an agent in production: BigQuery Agent Analytics SDK (trace analysis, eval, context graph), safety settings, Model Armor + DLP, cost controls (batch discount, Provisioned Throughput, caching). |

Each reference ends with the official `cloud.google.com` / `ai.google.dev` doc
URLs for its topics — cite those, and re-confirm anything version-sensitive
(model IDs, per-model `thinking_level` support, SFT-tunable models) against
live docs before shipping, since this whole surface is mid-rebrand and
shipping new model generations every few months.
