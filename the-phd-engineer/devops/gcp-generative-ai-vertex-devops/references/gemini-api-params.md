# Gemini API parameters on Vertex AI — thinking, media, signatures, tools

Deep dive for `references/gemini-api-params.md`, referenced from the main
`SKILL.md`. Covers the `google-genai` SDK setup, `thinking_level` +
`thinking_budget`, `media_resolution`, Thought Signatures (including parallel
function calling), function calling, system instructions, safety settings,
and streaming — all against Vertex AI (Gemini Enterprise Agent Platform).

## Table of contents

1. [SDK setup and auth](#sdk-setup-and-auth)
2. [thinking_level (Gemini 3+)](#thinking_level-gemini-3)
3. [thinking_budget (legacy, Gemini ≤2.5)](#thinking_budget-legacy-gemini-25)
4. [Thought summaries](#thought-summaries)
5. [media_resolution](#media_resolution)
6. [Thought Signatures](#thought-signatures)
7. [Function calling](#function-calling)
8. [System instructions](#system-instructions)
9. [Safety settings](#safety-settings)
10. [Streaming](#streaming)
11. [Doc index](#doc-index)

## SDK setup and auth

Install the unified SDK — this replaced the generative-AI surface of the
older `vertexai`/`google-cloud-aiplatform` package (that package is
deprecated for GenAI use as of 2025-06-24, but you still need it for RAG
Engine corpus management and classic ML training/pipelines — see
`vertex-mlops-pipelines.md` and `grounding-and-rag.md`):

```bash
pip install --upgrade google-genai
# verified current: 2.12.1 (2026-07-16) — pin a version, don't float on main
```

```python
from google import genai

# Vertex AI / Gemini Enterprise Agent Platform — the classic, most widely
# documented flag:
client = genai.Client(
    vertexai=True,
    project="my-project-id",
    location="us-central1",   # or "global" for models that support it
)

# Post-rebrand alias — same meaning, newer docs use this name. Setting BOTH
# vertexai and enterprise to conflicting boolean values raises ValueError.
# Confirm which your pinned SDK version documents before standardizing a
# codebase on one — recent generative-ai repo notebooks use both.
client = genai.Client(
    enterprise=True,
    project="my-project-id",
    location="us-central1",
)
```

Auth is standard Application Default Credentials — no API key on Vertex:

```bash
gcloud auth application-default login          # local dev
# or attach a service account with roles/aiplatform.user (minimum) to the
# runtime (Cloud Run, GKE Workload Identity, GCE service account) in prod
```

The **same code** targets the Gemini Developer API instead by swapping the
client construction to `genai.Client(api_key="GEMINI_API_KEY")` — useful for
local prototyping before you have a GCP project wired up, but production
traffic that needs VPC-SC, CMEK, data residency, or Provisioned Throughput
must go through the Vertex AI (`vertexai=True`/`enterprise=True`) path.

## thinking_level (Gemini 3+)

Four levels, and Google is explicit that they are **relative allowances for
thinking, not token budgets** — the model decides how to spend the allowance:

| Level | Meaning | Use for |
|---|---|---|
| `MINIMAL` | Fewest internal reasoning tokens; lowest latency | Classification, extraction, short-form chat — Flash-family models only, not available on either Pro model |
| `LOW` | Light reasoning | High-throughput tasks where speed matters more than depth |
| `MEDIUM` | Balanced — more capable than LOW, lower latency than HIGH | Moderate-complexity tasks that benefit from *some* reasoning |
| `HIGH` | Deepest multi-step planning; highest latency/cost | Complex agentic tasks, verified code generation, multi-step tool orchestration |

```python
from google.genai import types

response = client.models.generate_content(
    model="gemini-3.5-flash",
    contents="Design a database schema for a multi-tenant SaaS app.",
    config=types.GenerateContentConfig(
        thinking_config=types.ThinkingConfig(
            thinking_level=types.ThinkingLevel.HIGH,
        ),
    ),
)
print(response.text)
```

**Hard rules, all independently confirmed:**

- Pass `thinking_level` to a **pre-Gemini-3** model and the API returns an
  error — it doesn't silently ignore the field.
- `thinking_level` and the legacy `thinking_budget` are **mutually
  exclusive** — sending both in one request is a 400.
- Per-model support is not uniform and is the fastest-changing fact in this
  document. As of this verification pass: `gemini-3-pro-preview` supports
  only `LOW`/`HIGH` (no `MEDIUM`, no `MINIMAL`); `gemini-3.1-pro-preview`
  adds `MEDIUM`; Flash-family models (`gemini-3-flash-preview`,
  `gemini-3.5-flash`) support the full `MINIMAL`–`HIGH` range; default level
  varies by model (seen defaults: `HIGH` for the Pro-preview family,
  `MEDIUM` for `gemini-3.5-flash`). **Confirm the live matrix** at
  `ai.google.dev/gemini-api/docs/thinking` before hardcoding a level for a
  specific model — two officially-published tables disagreed slightly on
  defaults during this verification, which tells you the table itself is
  still being finalized.

Cost/latency lever: lower `thinking_level` → fewer billed "thinking" output
tokens and lower time-to-first-token, at the cost of shallower multi-step
reasoning. Don't default every call to `HIGH` "to be safe" — profile a
representative task at each level before picking a default; MINIMAL/LOW are
frequently indistinguishable in output quality for extraction-shaped tasks
and are 2–4x cheaper in thinking tokens.

## thinking_budget (legacy, Gemini ≤2.5)

Gemini 2.5 models predate `thinking_level` and use an explicit integer token
budget instead:

```python
config = types.GenerateContentConfig(
    thinking_config=types.ThinkingConfig(
        thinking_budget=1024,   # explicit token count
        # or -1 for dynamic (model decides), or 0 to disable thinking
        # (gemini-2.5-flash / gemini-2.5-flash-lite only — gemini-2.5-pro
        # cannot fully disable thinking)
    ),
)
```

Migrating a 2.5 → 3.x call means **swapping the parameter family**, not just
the value — `thinking_budget=0` becomes `thinking_level=types.ThinkingLevel.MINIMAL`,
not `thinking_level=0` (invalid).

## Thought summaries

Both generations support returning a natural-language summary of the model's
internal reasoning without exposing the raw (encrypted, non-human-readable)
thoughts:

```python
config = types.GenerateContentConfig(
    thinking_config=types.ThinkingConfig(
        thinking_level=types.ThinkingLevel.HIGH,
        include_thoughts=True,
    ),
)
response = client.models.generate_content(model=MODEL_ID, contents=prompt, config=config)
for part in response.candidates[0].content.parts:
    if getattr(part, "thought", False):
        print("THOUGHT SUMMARY:", part.text)
    elif part.text:
        print("ANSWER:", part.text)
```

`include_thoughts` (boolean, on `ThinkingConfig`) is the field for the
classic `generate_content`/chat surface used throughout this skill. A newer,
separate **stateful Interactions API** (`client.interactions.create(...)`,
OpenAI-Responses-API-shaped, with `previous_interaction_id` server-side
history) exposes an analogous `thinking_summaries: "auto" | "none"` string
option — flagging this because the two surfaces are easy to conflate in
search results and this skill anchors to the classic `generate_content` /
chat-history surface that the `generative-ai` repo notebooks use. If you hit
`client.interactions.create`, you're on the newer surface — verify its
parameter names separately before assuming they match what's documented
here.

Thought summaries cost thinking tokens to generate (there's no free
introspection) and are not the same object as a Thought Signature — a
summary is human-readable and optional; a signature is opaque, encrypted,
and load-bearing for correctness (see below).

## media_resolution

Controls how many tokens an image/video/PDF part consumes — directly trades
detail for cost and latency. Gemini 3 adds **per-Part** resolution so you can
mix levels in one request (e.g. `HIGH` on the one diagram that matters,
`LOW` on decorative screenshots).

```python
# Global — applies to every media part in the request unless overridden
config = types.GenerateContentConfig(
    media_resolution=types.MediaResolution.MEDIA_RESOLUTION_HIGH,
)

# Per-part (Gemini 3 only). Google's own docs mark this v1alpha/experimental
# as of this verification — don't put it on a GA-pinned API version without
# a tested fallback to the global setting.
image_part = types.Part.from_bytes(
    data=image_bytes,
    mime_type="image/jpeg",
    media_resolution=types.MediaResolution.MEDIA_RESOLUTION_HIGH,
)
response = client.models.generate_content(
    model="gemini-3.5-flash",
    contents=["Describe this diagram in detail:", image_part],
)
```

Enum values: `MEDIA_RESOLUTION_UNSPECIFIED`, `MEDIA_RESOLUTION_LOW`,
`MEDIA_RESOLUTION_MEDIUM`, `MEDIA_RESOLUTION_HIGH`,
`MEDIA_RESOLUTION_ULTRA_HIGH` (per-part only, Gemini 3, needed for
fine-print/computer-use-grade image reading).

Approximate token cost per item at each level (Gemini 3 models — treat as
directional, reverify for your exact model since this table has shifted
release to release):

| Level | Image | Video (per frame) | PDF page |
|---|---|---|---|
| unspecified (default) | 1120 | 70 | 560 + native text |
| low | 280 | 70 | 280 + native text |
| medium | 560 | 70 | 560 + native text |
| high | 1120 | 280 | 1120 + native text |
| ultra_high | 2240 | n/a | n/a |

Practical guidance: `HIGH` for images with small text or fine detail,
`MEDIUM` for general photos, `LOW` for thumbnails/decorative images; for
video, stay at `LOW`/`MEDIUM` unless the content is text-heavy (slides,
screen recordings), where `HIGH` avoids losing on-screen text. For long
videos or huge multi-file PDF batches, dropping to `LOW` globally is
frequently the only way to fit inside the context window at all — the
resolution knob is also a context-budget knob, not just a quality knob.

## Thought Signatures

An encrypted, opaque blob (`thought_signature`, bytes) that Gemini 3 attaches
to response `Part`s. It's the model's saved reasoning state for that turn —
send it back on the next request and the model resumes its chain of thought
instead of re-deriving it from scratch. This matters most for function
calling, where the "next request" is you returning a tool's result.

**The rule that bites in production:** on Gemini 3+, a function-calling turn
**requires** its thought signature to be present when you send the
conversation back. Omit it and you get a 400 with a message of the exact
shape:

```
Function call `<function name>` in the `<index>` content block is missing a thought_signature.
```

**Parallel function calling — the specific, non-obvious behavior verified
against Google's docs and the `generative-ai` repo's
`parallel_function_calling.ipynb`:** when the model emits *multiple*
function calls in a single turn, **only the first `functionCall` part
carries a signature** — the rest of that turn's calls have none, and that's
correct/expected, not a bug to work around. Don't try to synthesize or copy
a signature onto them.

```python
from google.genai import types

MODEL_ID = "gemini-3.5-flash"   # per the generative-ai repo's
                                  # parallel_function_calling.ipynb

search_wikipedia = types.FunctionDeclaration(
    name="search_wikipedia",
    description="Search for articles on Wikipedia",
    parameters={"type": "OBJECT", "properties": {"query": {"type": "STRING"}}},
)
suggest_wikipedia = types.FunctionDeclaration(
    name="suggest_wikipedia",
    description="Suggest related Wikipedia article titles",
    parameters={"type": "OBJECT", "properties": {"query": {"type": "STRING"}}},
)
wikipedia_tool = types.Tool(function_declarations=[search_wikipedia, suggest_wikipedia])

contents = [types.Content(role="user", parts=[types.Part(text="Look up Ada Lovelace and suggest related pages.")])]

response = client.models.generate_content(
    model=MODEL_ID,
    contents=contents,
    config=types.GenerateContentConfig(tools=[wikipedia_tool]),
)

# The model turn (with however many function calls, and the ONE signature on
# the first) gets appended verbatim — this is what makes signature handling
# "automatic": you never touch the field yourself.
contents.append(response.candidates[0].content)

function_response_parts = []
for part in response.candidates[0].content.parts:
    if part.function_call:
        result = call_your_real_function(part.function_call.name, dict(part.function_call.args))
        function_response_parts.append(
            types.Part.from_function_response(name=part.function_call.name, response={"result": result})
        )
contents.append(types.Content(role="user", parts=function_response_parts))

response2 = client.models.generate_content(model=MODEL_ID, contents=contents, config=types.GenerateContentConfig(tools=[wikipedia_tool]))
```

**Sequential (multi-step) function calling**: each step is its own model
turn, so each step's first function call gets its own signature, and *all*
of them must still be present in `contents` when you make the next call —
this is why appending the raw `response.candidates[0].content` object (as
above) rather than reconstructing content by hand is the safe pattern.

**Automatic vs. manual handling:**

- Using the official `google-genai` SDK's chat session (`client.chats.create(...)`)
  or appending the full `response.candidates[0].content` to your own
  `contents` list (as above) — signatures are carried automatically. This is
  the documented, recommended path and what every `generative-ai` repo
  notebook does.
- Using the raw REST API, or reconstructing `contents` from a database/log
  instead of the live SDK object — you must copy the `thoughtSignature`
  field into the **exact same content block position** it was received in.
  Google's docs are explicit: "you must return this signature in the exact
  part where it was received."
- Built-in tools (e.g. Google Search grounding used inside a function-calling
  turn) can carry their own distinct signatures on the call/result blocks —
  another reason to prefer round-tripping the whole `Content` object over
  hand-assembling one.

This requirement holds **even at `thinking_level=MINIMAL`** — "minimal
thinking" does not mean "no signature required."

## Function calling

Standard declarative tool definition, `Tool`/`FunctionDeclaration`, plus
forced-calling via `ToolConfig`:

```python
from google.genai import types

get_weather = types.FunctionDeclaration(
    name="get_weather",
    description="Get current weather for a city",
    parameters={
        "type": "OBJECT",
        "properties": {"city": {"type": "STRING"}},
        "required": ["city"],
    },
)
weather_tool = types.Tool(function_declarations=[get_weather])

# AUTO (default) — model decides whether to call a tool.
# ANY — model MUST call one of the allowed functions this turn.
# NONE — model must not call a tool this turn (useful mid-conversation to
# force a plain-text answer).
forced_config = types.GenerateContentConfig(
    tools=[weather_tool],
    tool_config=types.ToolConfig(
        function_calling_config=types.FunctionCallingConfig(
            mode="ANY",
            allowed_function_names=["get_weather"],
        ),
    ),
)
```

The Python SDK also supports **automatic function calling**: pass plain
Python callables (with type hints and docstrings) directly as `tools=[my_python_func]`
and the SDK generates the `FunctionDeclaration`, executes the call locally,
and feeds the result back for you in a single `generate_content` call —
useful for simple single-turn tool use, but you lose visibility into
individual Thought Signature handling, so prefer the manual loop above for
anything with parallel or multi-step calls where you need to reason about
signatures or add your own retry/timeout logic around the tool execution.

## System instructions

```python
config = types.GenerateContentConfig(
    system_instruction="You are a terse, senior SRE. Never pad answers with caveats.",
    temperature=0.2,
)
```

System instructions don't count against the same "user turn" budget as
few-shot examples and are the right place for persona/format/safety
constraints that should survive the whole conversation — put per-request
context in `contents`, not here.

## Safety settings

```python
from google.genai import types

safety_settings = [
    types.SafetySetting(
        category=types.HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
        threshold=types.HarmBlockThreshold.BLOCK_ONLY_HIGH,
    ),
    types.SafetySetting(
        category=types.HarmCategory.HARM_CATEGORY_HARASSMENT,
        threshold=types.HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
    ),
]
config = types.GenerateContentConfig(safety_settings=safety_settings)
```

`HarmCategory` members: `HARM_CATEGORY_HARASSMENT`, `HARM_CATEGORY_HATE_SPEECH`,
`HARM_CATEGORY_SEXUALLY_EXPLICIT`, `HARM_CATEGORY_DANGEROUS_CONTENT`, and
`HARM_CATEGORY_CIVIC_INTEGRITY` (election-related content — confirm this
category is still active for your model/region, civic-integrity filtering
has moved between on/off-by-default across releases).

`HarmBlockThreshold` members (least to most aggressive blocking):
`BLOCK_NONE`, `BLOCK_ONLY_HIGH`, `BLOCK_MEDIUM_AND_ABOVE`,
`BLOCK_LOW_AND_ABOVE`. These are independent of Model Armor / Sensitive Data
Protection (`references/agent-analytics-and-safety.md`) — safety settings
filter Gemini's own output for harm categories; Model Armor is a separate
gateway that inspects both prompt and response for PII, prompt injection,
and jailbreak patterns.

A small set of core protections (e.g. CSAM) are always enforced and are not
configurable at any threshold.

## Streaming

```python
for chunk in client.models.generate_content_stream(
    model="gemini-3.5-flash",
    contents="Write a 500-word explainer on Raft consensus.",
    config=types.GenerateContentConfig(
        thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW),
    ),
):
    if chunk.text:
        print(chunk.text, end="", flush=True)
```

Thought summary parts and function-call parts can appear interleaved with
text chunks in a streamed response — check `chunk.candidates[0].content.parts`
for `part.thought` / `part.function_call` rather than assuming every chunk is
plain text, especially at `thinking_level=HIGH` where thought-summary chunks
are common.

## Doc index

- `ai.google.dev/gemini-api/docs/gemini-3` — Gemini 3 developer guide (model
  IDs, `thinking_level`, `media_resolution` overview)
- `ai.google.dev/gemini-api/docs/thinking` — canonical `thinking_level` /
  `thinking_budget` / thought-summary reference, including the
  per-model support table (re-verify — it was still shifting at time of
  writing)
- `ai.google.dev/gemini-api/docs/generate-content/thought-signatures` —
  Thought Signature semantics, exact error format, parallel-call behavior
- `ai.google.dev/gemini-api/docs/generate-content/media-resolution` —
  `media_resolution` enum, per-part usage, v1alpha status
- `docs.cloud.google.com/gemini-enterprise-agent-platform/models/tools/function-calling` —
  Vertex-side function calling reference
- `github.com/GoogleCloudPlatform/generative-ai` — `gemini/getting-started/intro_gemini_3_1_pro.ipynb`,
  `gemini/function-calling/parallel_function_calling.ipynb`,
  `gemini/thinking/intro_thought_signatures.ipynb` (source-anchor notebooks
  for this reference)
- `googleapis.github.io/python-genai/` — `google-genai` Python API reference
