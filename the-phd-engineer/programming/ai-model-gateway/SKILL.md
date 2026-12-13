---
name: ai-model-gateway
description: >-
  Build a dynamic, multi-provider AI model gateway — auto-fetch the LIVE model
  list from each provider (OpenAI, Anthropic/Claude, Google Gemini, DeepSeek,
  Mistral, xAI/Grok, plus aggregators like OpenRouter, LiteLLM, Ollama), read
  real capabilities from each provider's OWN metadata (never regex the model
  id), normalize everything into one UnifiedModel shape, and pick the right auth
  paradigm (subscription JWT/RBAC vs BYOK with local / client-encrypted /
  server-vault key storage). Use this WHENEVER the task involves: fetching or
  listing available AI models, a model picker/dropdown that must stay current,
  connecting a user's own API key (BYOK), supporting multiple LLM providers
  behind one interface, a third-party AI model SDK or "AI gateway/router",
  capability metadata (context window, vision, reasoning, function-calling),
  provider `/models` endpoints, or keeping model lists from going stale as
  vendors ship and retire models. Model names churn constantly, so prefer a
  live fetcher over any hard-coded list — reach for this skill even if the user
  only says "let users choose a model" or "add support for <provider>".
---

# AI Model Gateway — dynamic multi-provider model fetching & auth

AI providers ship, rename, and retire models almost weekly. Any app with a
hard-coded model list is **stale the day it ships**. The durable design is a
**gateway**: at runtime, ask each provider what it currently offers, read what
each model can actually do from the provider's own metadata, and present one
consistent, normalized shape to the rest of your app. Layer the right
**authentication** model on top (the user's subscription, or their own API key
stored safely) and you have something that stays correct without code changes.

This skill is the playbook for building that. It is provider-current as of
**2026-07-17** and is kept fresh by the monthly skills refresh (see
[references/versions-and-updates.md](references/versions-and-updates.md)) — so
treat the specific model *names* below as illustrative and always trust the
live fetch.

## The three problems a gateway solves

1. **Discovery** — *what models exist right now?* Fetch each provider's
   `/models` endpoint live; fall back to a small static list only when there's
   no key yet or the call fails. → [references/providers.md](references/providers.md)
2. **Normalization** — *what can each model do, in one shape?* Every provider's
   `/models` schema differs. Read capabilities (context window, vision,
   reasoning, function-calling) from the provider's OWN fields; never infer them
   with a regex on the id when the provider tells you directly. →
   [references/orchestration.md](references/orchestration.md)
3. **Authentication** — *who's allowed, and where does the key live?* Two
   paradigms: **subscription** (your app's JWT/RBAC tiers gate access to a
   shared backend key) and **BYOK** (each user brings their own key; you choose
   local / client-encrypted / server-vault storage). →
   [references/auth-and-byok.md](references/auth-and-byok.md)

## The core principle: metadata over guesswork

The single most important rule. It is tempting to decide "is this a vision
model?" by pattern-matching the id (`/gpt-4o|vision/`). **Don't, when the
provider reports it.** Model ids are marketing strings that change; capability
metadata is a contract.

- Mistral returns a `capabilities` object: `{completion_chat, vision, function_calling}`.
- Gemini's native endpoint returns `supportedGenerationMethods[]`, `inputTokenLimit`, and a `thinking` flag.
- Anthropic returns `{id, display_name}` (all current Claude chat models are multimodal + tool-capable, so annotate from the family).
- OpenAI and DeepSeek report **no** per-model capabilities — *only here* do you fall back to stable id conventions (`o[0-9]` → reasoning; `gpt-4o|gpt-4.1|gpt-5` → vision), and you flag that annotation as a heuristic.

Prefer the richest endpoint each provider offers even when a simpler
OpenAI-compatible one exists (e.g. Gemini's native `…/v1beta/models` gives you
context windows and the thinking flag that its OpenAI-compat proxy omits).

## Workflow: adding or refreshing a provider

1. **Identify the wire protocol.** Almost every provider is either
   *OpenAI-compatible* (`GET {base}/models` → `{data:[{id}]}`, `Authorization:
   Bearer`) or *Anthropic-style* (`x-api-key` + `anthropic-version`). Native
   Google is the main exception (key in query string, `models[]`). Look up the
   exact shape in [references/providers.md](references/providers.md).
2. **Fetch live, with a timeout and a fallback.** Wrap the call in an
   `AbortSignal.timeout` (~8s). On any non-OK / thrown / empty result, return
   the small static list so the UI is never empty. Surface a friendly,
   non-secret reason (401 → "key rejected", 429 → "rate limited").
3. **Filter to the relevant models.** `/models` lists include embeddings, TTS,
   moderation, image, rerank endpoints. Drop them with a NOISE regex on the id,
   plus a provider-specific chat filter (OpenAI: keep `^(gpt|o[0-9]|chatgpt)`).
4. **Normalize to UnifiedModel.** Map into `{id, label, contextWindow?, vision?,
   reasoning?, functionCalling?}`, reading each flag from provider metadata.
   Dedupe by id, sort predictably.
5. **Never leak the key.** The user's key (typed or decrypted) is used for the
   fetch and NEVER logged, echoed, returned to the browser, or placed in a URL
   query the way Gemini requires — treat that query-string key as sensitive and
   keep it server-side only.
6. **Cache briefly.** Model lists change on the order of days, not seconds.
   Cache per (provider, key-hash) for a few minutes to avoid hammering
   `/models` on every settings render.

For aggregators (one endpoint, many providers' models) and third-party SDKs
(Vercel AI SDK, LangChain, LiteLLM, OpenRouter), see the "Aggregators & SDKs"
section of [references/orchestration.md](references/orchestration.md).

## How kflow implements this (reference implementation)

kflow-next is a working instance of this whole pattern — read it as a concrete
example:

- **`src/lib/ai/providerKinds.ts`** — client-safe provider metadata + the
  `AIModel` (UnifiedModel) type + the static fallback lists. `wireKind()`,
  `modelsFor()`, `baseUrlFor()`. No secrets, so the settings UI imports it
  directly.
- **`src/lib/ai/models.ts`** — `listProviderModels()`: the live,
  capability-aware fetcher. Server-only. Branches per provider (Anthropic /
  Mistral / Gemini-native / OpenAI-compatible), normalizes to `AIModel`, dedupes
  + sorts, times out to the static fallback, and returns a friendly message on
  error. This file IS the "metadata over guesswork" rule in code.
- **`src/lib/data/aiProviders.ts` + `lib/crypto/secrets.ts`** — BYOK storage:
  the user's key is AES-256-GCM encrypted at rest and only a `hasKey` flag ever
  crosses to the browser (`AIProviderPublic`).
- **`src/components/AIProvidersPanel.tsx`** — the picker that shows capability
  chips (context window, vision, reasoning, tools) from the fetched metadata.

When enhancing kflow's gateway, the natural next steps are: a **Custom
(OpenAI-compatible)** provider with a user-set `baseUrl` (unlocks OpenRouter /
LiteLLM / Ollama / any compatible endpoint with the existing `openai` wire
path), and adding **xAI (Grok)** — both are small additions to the
`AI_PROVIDERS` array plus, for the custom one, a base-URL field.

## Reference files

Read the one that matches the task — don't load them all up front.

- **[references/providers.md](references/providers.md)** — per-provider
  auto-fetch cheat sheet: endpoint, auth headers, response shape, capability
  fields, current model families, deprecated aliases, gotchas.
- **[references/auth-and-byok.md](references/auth-and-byok.md)** — the two auth
  paradigms; the three BYOK key-storage strategies and when to use each;
  subscription JWT/RBAC tiers; the security checklist (never log/echo/return a
  key; encrypt at rest; has-key flags only).
- **[references/orchestration.md](references/orchestration.md)** — UnifiedModel
  normalization, parallel fetch across providers, filtering, caching, edge-vs-
  node runtime notes, and the aggregators + third-party SDK landscape.
- **[references/versions-and-updates.md](references/versions-and-updates.md)** —
  the MONTHLY UPDATE PROTOCOL + the official doc URLs to re-verify. Picked up by
  the existing `monthly-skills-refresh` scheduled task — do NOT create a new
  per-skill task.
