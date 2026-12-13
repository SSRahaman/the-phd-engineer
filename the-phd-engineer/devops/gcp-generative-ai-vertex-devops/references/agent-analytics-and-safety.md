# Agent trace analytics, safety, and cost controls on Vertex AI

Deep dive for `references/agent-analytics-and-safety.md`. An agent you can't
observe is an agent you can't debug, and a Gemini deployment without a
safety gate in front of *both* the prompt and the response is one prompt
injection away from an incident. This file covers the BigQuery Agent
Analytics SDK for observability/eval, Model Armor + Sensitive Data
Protection for the safety gate, Gemini's own safety settings, and the cost
levers worth automating rather than hoping engineers remember.

## BigQuery Agent Analytics SDK

An open-source, consumption-layer Python SDK (`bigquery-agent-analytics` on
PyPI) built on top of **BigQuery Agent Analytics**, for analyzing,
evaluating, and curating agent traces that are already landing in BigQuery
(e.g. from an ADK agent, or anything you log in a compatible trace schema).

```bash
pip install bigquery-agent-analytics
```

```python
from bigquery_agent_analytics import Client

client = Client(project_id=PROJECT_ID, dataset_id="agent_analytics")

trace = client.get_trace("trace-abc-123")
trace.render()   # reconstructs the causal chain of events: nested tool
                  # calls, LLM calls, and their ordering, for one session —
                  # the thing you actually want when debugging "why did the
                  # agent do that" across multiple turns
```

**Evaluation** covers two different question types, and you want both:

- **Deterministic/code-based metrics** — latency, turn count, error rate,
  token efficiency, cost — cheap to compute, no LLM call needed, run these
  on every trace continuously.
- **Semantic / LLM-as-judge scoring** — correctness, hallucination,
  sentiment, and custom rubric criteria — more expensive (it's an LLM call
  per trace), so typically sampled rather than run on 100% of traffic.

```python
from bigquery_agent_analytics import evaluation

results = evaluation.run(
    traces=client.query_traces(start_date="2026-07-01", end_date="2026-07-17"),
    metrics=["latency_p50", "latency_p99", "turn_count", "error_rate"],           # deterministic
    judge_metrics=["correctness", "hallucination"],                               # LLM-as-judge, sampled
    sample_rate=0.1,
)
```

**Trajectory matching** — compare an agent's actual sequence of tool calls
against an expected trajectory (exact match, in-order subsequence, or any-
order set match) — is the right eval mode for "did the agent take the right
*path*," which correctness scoring on the final answer alone will miss (an
agent can reach the right answer via a wasteful or unsafe sequence of tool
calls and a naive correctness judge won't catch it).

The SDK's **context graph** materializes traces as a queryable BigQuery
property graph — the requests an agent handled, the options it weighed, and
the outcomes it chose — queryable with **GQL (Graph Query Language)** so you
can ask "why did this decision happen," not just "did this event get
logged." This is the feature to reach for when a single-trace `render()` and
aggregate metrics both fail to explain a systemic pattern (e.g. "why does
the agent always pick tool B over tool A when both are valid").

If you're building on **ADK** (Agent Development Kit), there's a **BigQuery
Agent Analytics plugin** that wires trace export automatically — check
`google.github.io/adk-docs/integrations/bigquery-agent-analytics/` before
hand-rolling your own trace-to-BigQuery pipeline.

## Safety settings recap

Gemini's own `HarmCategory`/`HarmBlockThreshold` safety settings filter the
*model's own generations* for harm categories (harassment, hate speech,
sexually explicit, dangerous content, civic integrity) — full parameter
reference and code in `gemini-api-params.md#safety-settings`. These are
necessary but not sufficient: they say nothing about prompt injection,
jailbreak attempts, or PII leakage, which is what Model Armor is for.

## Model Armor + Sensitive Data Protection

**Model Armor** is a gateway that sits in front of the model call, not a
setting on the call itself — it intercepts the **prompt before it reaches
Gemini** and the **response before your application sees it**, and (per your
configured policy) inspects or blocks traffic for:

- **Prompt injection / jailbreak detection**
- **Responsible AI content filters** (a policy layer distinct from, and
  configurable independently of, Gemini's own safety settings)
- **Sensitive Data Protection (SDP)** — Google's DLP capability, natively
  integrated — detecting 150+ PII types (credit cards, SSNs, API keys,
  etc.) in both prompts and responses

```python
# Conceptual shape — Model Armor is configured as a template + integration,
# not primarily a per-request SDK call. Confirm current API surface against
# docs.cloud.google.com/model-armor before implementing; this is a newer
# product area with an actively evolving Python/REST surface.
from google.cloud import modelarmor_v1

ma_client = modelarmor_v1.ModelArmorClient()
template = ma_client.create_template(
    parent=f"projects/{PROJECT_ID}/locations/us-central1",
    template_id="prod-prompt-response-filter",
    template=modelarmor_v1.Template(
        filter_config=modelarmor_v1.FilterConfig(
            sdp_settings=modelarmor_v1.SdpFilterSettings(
                basic_config=modelarmor_v1.SdpBasicConfig(filter_enforcement="ENABLED"),
            ),
            pi_and_jailbreak_filter_settings=modelarmor_v1.PiAndJailbreakFilterSettings(
                filter_enforcement="ENABLED",
                confidence_level="MEDIUM_AND_ABOVE",
            ),
        ),
    ),
)
```

**The detail that changes your UX design:** with enforcement type
`INSPECT_AND_BLOCK`, a Sensitive Data Protection match **blocks the request
outright** — Model Armor does **not** forward a redacted/masked/hashed
version of the content back into the Gemini call. If your product intends
"scrub the SSN and continue," that's a different enforcement mode/design
than what `INSPECT_AND_BLOCK` gives you — confirm which enforcement modes
support pass-through-with-redaction vs. hard-block before designing the
user-facing error state, since a hard block with no graceful degradation is
a bad experience for a false positive on, say, a phone number that isn't
actually sensitive in context.

Sensitive Data Protection can also run as a **standalone discovery** scan
over data *feeding into* Vertex AI (training sets, RAG corpora) —
`docs.cloud.google.com/sensitive-data-protection/docs/discovery-for-vertex-ai`
— catching PII at the data-ingestion stage rather than only at
inference-request time.

## Cost controls, consolidated

Four independent levers, stack them rather than picking one:

1. **`thinking_level` (Gemini 3+) / `thinking_budget` (≤2.5).** The biggest
   per-call lever for agentic/reasoning-heavy workloads — dropping from
   `HIGH` to `LOW`/`MINIMAL` on tasks that don't need deep multi-step
   planning is frequently a 2-4x reduction in thinking tokens with no
   measurable quality loss. See `gemini-api-params.md`.
2. **`media_resolution`.** For any image/video/PDF-heavy workload, this is
   often a bigger cost driver than the text tokens — don't leave every image
   at the ~1120-token default `HIGH`-equivalent resolution when `LOW`/
   `MEDIUM` is visually sufficient for the task. See `gemini-api-params.md`.
3. **Batch API — flat 50% discount** on eligible input/output tokens for
   both GenAI batch (`client.batches.create`) and custom-model
   `BatchPredictionJob`, ~24h turnaround. Route every non-interactive
   workload (nightly extraction, bulk classification, offline scoring)
   through it — this is close to "free money" for workloads that already
   tolerate async latency, and it's the most commonly *under*-used lever
   because teams default everything to the on-demand path out of habit.
4. **Provisioned Throughput (GSU-based) vs. Context/prompt caching.**
   Provisioned Throughput is the right lever for *sustained, predictable*
   high-volume interactive traffic (guarantees capacity, deprioritizes
   nobody). Context/prompt caching is the right lever for *repeated shared
   context* (a large system prompt, a big retrieved document reused across
   many calls) — cached input tokens are billed at a steep discount vs. full
   price. These are complementary, not alternatives: a high-volume
   interactive agent with a large shared system prompt should use both.

## Observability

Beyond agent-trace analytics, enable **Cloud Logging request-response
logging** for Gemini calls at the Vertex AI endpoint/model level for a raw,
queryable audit trail independent of whatever tracing your application code
does — useful as a source of truth when debugging a discrepancy between what
your app logged and what was actually sent to the model (e.g. after a
Thought-Signature-related 400, or to confirm exactly which `thinking_level`
a given production request used). Combine with the BigQuery Agent Analytics
context graph for the "why," and raw request/response logs for the "what
exactly was sent."

## Doc index

- `github.com/GoogleCloudPlatform/BigQuery-Agent-Analytics-SDK` — SDK source,
  `docs/ontology/ontology.md`, `examples/dashboard_v2.ipynb`
- `docs.cloud.google.com/bigquery/docs/bigquery-agent-analytics`
- `google.github.io/adk-docs/integrations/bigquery-agent-analytics/`
- `docs.cloud.google.com/model-armor/model-armor-vertex-integration`
- `docs.cloud.google.com/sensitive-data-protection/docs/discovery-for-vertex-ai`
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/safety-overview`
- `docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/configure-safety-filters`
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/provisioned-throughput/measure-provisioned-throughput`
