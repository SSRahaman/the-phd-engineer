# Provider auto-fetch cheat sheet

Per-provider recipe for the live model fetch: **endpoint · auth · response shape
· capability fields · current families · gotchas**. Verified **2026-07-17**;
model *names* churn — trust the live fetch, use the monthly protocol
([versions-and-updates.md](versions-and-updates.md)) to re-verify endpoints/auth.

**Table of contents**
- [The two wire protocols](#the-two-wire-protocols)
- [OpenAI](#openai)
- [Anthropic (Claude)](#anthropic-claude)
- [Google Gemini](#google-gemini)
- [DeepSeek](#deepseek)
- [Mistral](#mistral)
- [xAI (Grok)](#xai-grok)
- [Aggregators (OpenRouter · LiteLLM · Ollama · Together · Groq)](#aggregators)
- [Quick matrix](#quick-matrix)

---

## The two wire protocols

Nearly every provider speaks one of two dialects. Recognize which and you can
add a provider in minutes.

**A. OpenAI-compatible** (OpenAI, DeepSeek, Mistral, xAI, Together, Groq,
OpenRouter, LiteLLM, Ollama, and Gemini's compat proxy):
```
GET  {base}/models
Authorization: Bearer <API_KEY>
→ { "data": [ { "id": "...", "object": "model", ... }, ... ] }
```
Completion: `POST {base}/chat/completions`.

**B. Anthropic-style** (Claude):
```
GET  {base}/v1/models?limit=1000
x-api-key: <API_KEY>
anthropic-version: 2023-06-01
→ { "data": [ { "id": "...", "display_name": "..." } ], "has_more": bool }
```
Completion: `POST {base}/v1/messages`.

**The exception — native Google Gemini:** key in the query string, different
envelope (`models[]` not `data[]`). Worth using over the compat proxy because it
returns context window + the thinking flag. See below.

---

## OpenAI

| | |
|---|---|
| Base | `https://api.openai.com/v1` |
| Endpoint | `GET /models` |
| Auth | `Authorization: Bearer sk-...` (optionally `OpenAI-Organization`) |
| Response | `{ data: [ { id, object, created, owned_by } ] }` |
| Capabilities in metadata? | **No** — ids only. Annotate from id conventions. |

**Filtering** — `/models` returns embeddings, TTS, whisper, image, moderation,
realtime, and dated snapshots alongside chat. Keep chat with
`^(gpt|o[0-9]|chatgpt)` and drop the NOISE set
(`embed|whisper|tts|audio|realtime|image|dall-?e|moderation|rerank`).

**Capability heuristics** (only because OpenAI reports none):
- reasoning: `^o[0-9]` (o3, o4-mini, …).
- vision: `gpt-4o | gpt-4.1 | gpt-4-turbo | gpt-5`.
- function-calling: effectively all current gpt/o chat models → `true`.

**Current families (2026):** `gpt-5` family (flagship), `gpt-4.1`, `gpt-4o` /
`gpt-4o-mini` (multimodal), `o3` / `o4-mini` (reasoning), `chatgpt-4o-latest`
(the ChatGPT-tuned alias). **Deprecated/retiring:** `gpt-4`, `gpt-4-32k`,
`gpt-3.5-turbo`, older `gpt-4-vision-preview` — filter or expect them to vanish.

**Gotchas:** dated snapshots (`gpt-4o-2024-…`) clutter the list — dedupe by base
family or keep the `-latest`/bare alias for the picker. `/models` requires a
valid key; with none, use the static fallback.

---

## Anthropic (Claude)

| | |
|---|---|
| Base | `https://api.anthropic.com` |
| Endpoint | `GET /v1/models?limit=1000` |
| Auth | `x-api-key: sk-ant-...` **and** `anthropic-version: 2023-06-01` |
| Response | `{ data: [ { id, display_name, created_at, type:"model" } ], has_more, first_id, last_id } ` |
| Capabilities in metadata? | Partial — `display_name` only; no per-model caps. |

**The `anthropic-version` header is required** — omit it and you get a 400. It
is a dated API contract, not the model version; `2023-06-01` remains current.

**Capabilities:** all current Claude *chat* models are multimodal (vision),
tool-capable, and support extended thinking, so annotate the whole family
`{vision:true, reasoning:true, functionCalling:true}` rather than guessing per
id. (If a text-only or specialized model appears, refine.)

**Current families (2026):** Claude Opus 4.x (flagship — e.g. `claude-opus-4-…`),
Claude Sonnet (mid — `claude-sonnet-4-5` / newer), Claude Haiku
(`claude-haiku-4-5`, fast/cheap). API ids are dated/versioned
(`claude-sonnet-4-5-YYYYMMDD`) with `-latest` aliases. **Pagination:** the list
is small but honor `has_more` + `last_id` (`?after_id=`) if it grows.

**Subscription (CLI) path:** the `claude` CLI signed into a Pro/Max plan exposes
fixed aliases (`opus`, `sonnet`, `haiku`) — no `/models` call; treat as static.

---

## Google Gemini

Two ways in. **Prefer the native endpoint** for richer metadata.

**Native (recommended):**
| | |
|---|---|
| Base | `https://generativelanguage.googleapis.com/v1beta` |
| Endpoint | `GET /models?pageSize=1000&key=<API_KEY>` |
| Auth | **API key in the query string** (`?key=`) — keep server-side only |
| Response | `{ models: [ { name:"models/…", displayName, description, supportedGenerationMethods:[], inputTokenLimit, outputTokenLimit, thinking } ], nextPageToken }` |
| Capabilities in metadata? | **Yes, richest** — generation methods, token limits, thinking flag |

- Chat filter: keep models whose `supportedGenerationMethods` includes
  `generateContent` (drop `embedContent`, `predict`, `generateAnswer`/aqa).
- `name` is prefixed `models/` — strip it for the id.
- `inputTokenLimit` → `contextWindow`; `thinking === true` → reasoning; current
  Gemini chat models are multimodal → `vision:true`; function-calling → `true`.
- Honor `nextPageToken` (`&pageToken=`) if present.

**OpenAI-compat proxy (simpler, less metadata):**
`https://generativelanguage.googleapis.com/v1beta/openai` with `Authorization:
Bearer <key>` and `GET /models` → `{data:[{id}]}`. Use for *completion* uniformity,
but for *discovery* the native endpoint gives you context windows the proxy drops.

**Current families (2026):** Gemini 2.5 Pro / 2.5 Flash (current flagship +
fast), Gemini 2.0 Flash. `-flash-lite` variants for cheap/high-volume.
**Retiring:** Gemini 1.5 Pro / 1.5 Flash. **Subscription:** the `gemini` CLI
signed into a Google account (research, no key).

**Security note:** because the key rides in the URL, it is doubly important to
keep this call server-side — never build this URL in browser code, never log it.

---

## DeepSeek

| | |
|---|---|
| Base | `https://api.deepseek.com` |
| Endpoint | `GET /models` |
| Auth | `Authorization: Bearer sk-...` |
| Response | `{ data: [ { id, object, owned_by } ] }` (OpenAI-compatible, minimal) |
| Capabilities in metadata? | **No** — ids only. |

**Capabilities:** the id is meaningful and stable here — `deepseek-reasoner` →
reasoning; `deepseek-chat` → function-calling. Two ids is the norm; the list is
tiny.

**Current families (2026):** `deepseek-chat` (general, points at the latest V3.x)
and `deepseek-reasoner` (chain-of-thought, latest R-series). Newer generations
keep these two stable aliases even as the underlying model advances — a nice
property; you rarely need to change code.

**Gotcha:** the base is `https://api.deepseek.com` (the `/v1` is optional and
accepted; both `…/models` and `…/v1/models` work). Very low cost — a good
default "budget" provider.

---

## Mistral

| | |
|---|---|
| Base | `https://api.mistral.ai/v1` |
| Endpoint | `GET /models` |
| Auth | `Authorization: Bearer ...` |
| Response | `{ data: [ { id, name, max_context_length, capabilities:{ completion_chat, completion_fim, function_calling, vision } } ] }` |
| Capabilities in metadata? | **Yes** — explicit `capabilities` object + `max_context_length` |

**This is the gold standard for capability metadata.** Read it directly:
- keep `capabilities.completion_chat !== false`;
- `max_context_length` → `contextWindow`;
- `capabilities.vision` → vision; `capabilities.function_calling` → tools.
Never regex a Mistral id — it lies to you (`codestral` does FIM, `pixtral` does
vision) but the `capabilities` object is authoritative.

**Current families (2026):** `mistral-large-latest` (flagship),
`mistral-small-latest`, `pixtral-*` (vision), `codestral-*` (code/FIM),
`ministral-*` (edge/small), `magistral-*` (reasoning). `-latest` aliases track
the newest snapshot.

---

## xAI (Grok)

| | |
|---|---|
| Base | `https://api.x.ai/v1` |
| Endpoint | `GET /models` (also `GET /language-models` for richer metadata) |
| Auth | `Authorization: Bearer xai-...` |
| Response | OpenAI-compatible `{ data:[{id}] }`; `/language-models` adds modality + pricing |
| Capabilities in metadata? | Partial via `/language-models` (input/output modalities) |

OpenAI-compatible, so it drops straight into the same code path as OpenAI/
DeepSeek. **Current families (2026):** Grok 4 / Grok 4 heavy, Grok 3 / Grok 3
mini, `grok-*-vision` variants. Use `/language-models` when you want modality
without guessing.

---

## Aggregators

One endpoint, *many* providers' models — the fastest way to "support everything".
All are OpenAI-compatible, so a single **Custom (OpenAI-compatible)** provider
with a user-set `baseUrl` covers them all.

| Aggregator | Base | Notes |
|---|---|---|
| **OpenRouter** | `https://openrouter.ai/api/v1` | `GET /models` returns hundreds with `context_length`, `architecture.modality`, `pricing`, `supported_parameters`. Richest aggregator metadata — map `architecture.input_modalities` → vision, `supported_parameters.includes("tools")` → function-calling, `supported_parameters.includes("reasoning")` → reasoning. Ids are `vendor/model`. |
| **LiteLLM** | your proxy `…/v1` | Self-hosted gateway that re-exposes 100+ providers as one OpenAI-compatible API; `GET /model/info` for metadata. You run it; great for a server owner who wants one key vault + budgets. |
| **Ollama** | `http://localhost:11434/v1` | Local models, **no key**. `GET /api/tags` (native) or `/v1/models` (compat). Fully offline — ideal for a local-first app. |
| **Together / Groq / Fireworks** | provider `…/v1` | OpenAI-compatible; `GET /models`. Groq is ultra-low-latency; Together/Fireworks host many open-weights. |

**Why aggregators matter for a gateway:** they turn "add N providers" into "add
one base URL", and OpenRouter's `/models` already returns normalized capability
metadata close to UnifiedModel — sometimes the least-code path to a rich picker.

---

## Quick matrix

| Provider | Endpoint | Auth | Caps in metadata | Chat filter |
|---|---|---|---|---|
| OpenAI | `GET /v1/models` | `Bearer` | ✗ (id heuristics) | `^(gpt\|o[0-9]\|chatgpt)` |
| Anthropic | `GET /v1/models` | `x-api-key` + `anthropic-version` | family-level | `type=="model"` |
| Gemini (native) | `GET /v1beta/models?key=` | key in query | ✓ richest | `supportedGenerationMethods⊇generateContent` |
| DeepSeek | `GET /models` | `Bearer` | ✗ (id: reasoner) | keep all (tiny list) |
| Mistral | `GET /v1/models` | `Bearer` | ✓ `capabilities{}` | `completion_chat!==false` |
| xAI (Grok) | `GET /v1/models` | `Bearer` | partial (`/language-models`) | keep all |
| OpenRouter | `GET /v1/models` | `Bearer` | ✓ `architecture`+`pricing` | `architecture.modality` |
| Ollama | `GET /v1/models` | none | partial (native `/api/show`) | keep all |

Universal rule: **timeout + static fallback + friendly non-secret error**, and
**normalize into one UnifiedModel shape** regardless of which row you're on.
