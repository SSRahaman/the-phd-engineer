# Supervised fine-tuning (SFT) for Gemini on Vertex AI

Deep dive for `references/tuning-sft.md`. Tuning changes what the model
*does* by default (voice, output format, task-specific judgment); it does
not give the model new facts at inference time the way grounding/RAG does.
Confusing the two is the single most common wasted-engineering-effort
mistake in this space.

## When to tune vs. prompt/RAG

Try these in order — each is more expensive and slower to iterate than the
last:

1. **Prompt engineering** (system instructions, few-shot examples,
   structured output schemas). Free to iterate, ships instantly. Covers most
   "the model isn't following our format" problems.
2. **Grounding/RAG** (`grounding-and-rag.md`) when the problem is *facts*,
   not behavior — the model doesn't know something, or knows something
   stale.
3. **Supervised fine-tuning** when, after (1) and (2), the model still
   consistently gets the *behavior* wrong in a way that's expensive to fix
   with an ever-growing system prompt: a house style that's hard to specify
   declaratively, a classification task with many subtle edge cases you have
   labeled examples for, or a need to shrink a large few-shot prompt (cost
   latency) into weights so every call doesn't pay for 20 examples of tokens.

Signs you actually need SFT rather than a better prompt: your system prompt
has grown past a few thousand tokens of "when X happens, do Y" rules and is
still missed on edge cases; you have hundreds of labeled input/output pairs
sitting in a support queue or review log that already encode the correct
behavior; latency/cost matters enough that trimming few-shot examples out of
every request is worth the one-time tuning cost.

Tuning does **not** fix hallucination on facts outside training data — a
tuned model without grounding will confidently make things up in exactly the
same way the base model does. Layer grounding on top of a tuned model when
you need both correct facts and a specific voice/format.

## JSONL dataset format

One JSON object per line, each a `contents` array in the same shape as a
Gemini chat turn. Single-turn:

```json
{"contents": [{"role": "user", "parts": [{"text": "Classify the sentiment: 'The onboarding flow was confusing.'"}]}, {"role": "model", "parts": [{"text": "negative"}]}]}
```

Multi-turn (the whole conversation up to and including the final model turn
is the training example — earlier turns provide context, only the final
assistant turn is what the model is being trained to produce for that row):

```json
{"contents": [{"role": "user", "parts": [{"text": "I need a refund."}]}, {"role": "model", "parts": [{"text": "I'm sorry to hear that. Can you share your order number?"}]}, {"role": "user", "parts": [{"text": "Order #A1234"}]}, {"role": "model", "parts": [{"text": "Thanks — I've started a refund for order #A1234. It will post in 5-7 business days."}]}]}
```

Multimodal examples follow the same `parts` array with `inline_data` or
`file_data` parts alongside `text`, identical to a normal `generate_content`
request. You can optionally include a top-level `systemInstruction` per
example if different rows need different system framing (uncommon — usually
the system instruction is fixed and applied at serving time instead).

**Dataset requirements:**

- File must be JSONL in a **Cloud Storage** URI (`gs://...`) — not a local
  path, not inline in the API call.
- Google's stated minimum is around 100–500 examples for a signal to
  emerge; more matters far less than **quality and production-realism** —
  examples that don't resemble real traffic (paraphrased/synthetic edge
  cases instead of actual logged requests) teach the model the wrong
  distribution.
- Hold out a separate **validation** JSONL file in the same format — pass it
  as `validation_dataset` so you get a held-out loss curve, not just
  training loss (which will look great even when the model is overfitting).

## Launching a tuning job

```python
import time
import vertexai
from vertexai.tuning import sft

vertexai.init(project=PROJECT_ID, location="us-central1")

sft_tuning_job = sft.train(
    source_model="gemini-2.5-flash",
    train_dataset="gs://my-bucket/tuning/train.jsonl",
    validation_dataset="gs://my-bucket/tuning/validation.jsonl",
    tuned_model_display_name="support-ticket-classifier-v1",
    epochs=3,                      # optional — Vertex picks a default if omitted
    adapter_size=4,                # optional — LoRA-style adapter rank; larger
                                    # = more trainable parameters, more capacity
                                    # to fit complex behavior, more risk of
                                    # overfitting on small datasets
    learning_rate_multiplier=1.0,  # optional — scale off Google's recommended
                                    # default; lower to reduce overfitting risk
)

while not sft_tuning_job.has_ended:
    time.sleep(60)
    sft_tuning_job.refresh()

print(sft_tuning_job.tuned_model_endpoint_name)
```

**Confirmed tunable base models at time of writing:** `gemini-2.5-pro`,
`gemini-2.5-flash`, `gemini-2.5-flash-lite`. Gemini 3.x SFT was
enterprise/limited-access as of late 2025 in every source checked for this
skill — **this is one of the fastest-moving facts here; check
`docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini-supervised-tuning`
for the current list before scoping any tuning work**, especially before
committing to a customer-facing timeline. Don't assume the latest
flagship model is tunable just because it's GA for inference.

If the base model supports `thinking_budget`/`thinking_level`, Google's own
tuning guidance recommends **disabling thinking for tuned inference calls**
— `thinking_budget=0` for Gemini 2.5, `thinking_level=MINIMAL` for Gemini 3+
— since the tuned weights already encode the target behavior directly; extra
inference-time reasoning on top of a tuned model tends to add latency
without improving the now-specialized task.

## Serving the tuned model

A completed SFT job produces a tuned-model **endpoint resource name**, which
you call exactly like a base model — the adapter is served transparently
behind that endpoint:

```python
from google import genai
from google.genai import types

client = genai.Client(vertexai=True, project=PROJECT_ID, location="us-central1")

response = client.models.generate_content(
    model=sft_tuning_job.tuned_model_endpoint_name,   # projects/.../endpoints/...
    contents="Classify the sentiment: 'Support fixed my issue in five minutes, amazing.'",
)
```

Treat the tuned endpoint like any other deployed model for cost purposes —
it consumes dedicated or shared serving capacity depending on how it was
provisioned; check current per-token or per-node pricing for tuned models
specifically, since it is **not** automatically identical to base-model
on-demand pricing.

## Evaluating the tuned model

Never ship a tuned model on "the loss curve looked good." Run the same
held-out set through both the base model (with your best prompt) and the
tuned model, and compare on the metric that actually matters for the task
(classification accuracy/F1, a rubric-based LLM-as-judge score for
generative tasks, or human review on a sample). Two failure modes to check
for specifically:

- **Regression on out-of-distribution inputs** — a model tuned tightly on
  your labeled set can get *worse* at handling inputs that don't resemble
  training examples. Include some deliberately unusual/edge-case inputs in
  the eval set, not just more of the training distribution.
- **Catastrophic forgetting of general capability** — if the tuned model is
  still expected to do general reasoning/formatting outside the tuned task
  (e.g. it's one persona in a multi-purpose agent), verify those other
  capabilities didn't degrade. A high `adapter_size` and many epochs on a
  narrow dataset are the usual causes.

## Doc index

- `docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini-supervised-tuning` —
  current tunable-model list (check before scoping work)
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/model-reference/tuning` —
  Tuning API reference
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/samples/generativeaionvertexai-tuning-basic`
- `codelabs.developers.google.com/codelabs/production-ready-ai-with-gc/9-ai-finetuning/finetune-gemini-vertex-ai`
- `generative-ai` repo — the SFT notebooks under `gemini/tuning/` in
  `github.com/GoogleCloudPlatform/generative-ai`
