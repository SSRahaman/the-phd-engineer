# Orchestration, normalization & SDKs

How to turn N different `/models` responses into one predictable list, fetch
them efficiently, and decide whether to hand-roll or use a third-party SDK.

**Table of contents**
- [The UnifiedModel shape](#the-unifiedmodel-shape)
- [Normalization: metadata → UnifiedModel](#normalization-metadata--unifiedmodel)
- [Parallel fetch across providers](#parallel-fetch-across-providers)
- [Filtering the noise](#filtering-the-noise)
- [Caching](#caching)
- [Runtime: edge vs node](#runtime-edge-vs-node)
- [Aggregators & third-party SDKs](#aggregators--third-party-sdks)
- [A minimal fetcher skeleton](#a-minimal-fetcher-skeleton)

---

## The UnifiedModel shape

One shape, every provider. Keep it small — only fields you can populate from
*some* provider's metadata, all optional except id/label:

```ts
interface UnifiedModel {
  id: string;             // provider model id, e.g. "gpt-4o", "claude-sonnet-4-5"
  label: string;          // human name (display_name / name / id)
  contextWindow?: number; // max input tokens, when reported
  vision?: boolean;       // accepts image input
  reasoning?: boolean;    // native "thinking" / chain-of-thought
  functionCalling?: boolean; // tool/function calling
  // optional extensions when you need them:
  // pricing?: { inputPerM?: number; outputPerM?: number };
  // maxOutput?: number; provider?: string; deprecated?: boolean;
}
```

Optionality is deliberate: a provider that doesn't report a field leaves it
`undefined` — the picker shows a capability chip only when the flag is truthy,
so you never assert a capability you didn't verify.

---

## Normalization: metadata → UnifiedModel

The heart of the gateway. Read each flag from the provider's OWN field; fall
back to id conventions ONLY for providers that report nothing.

| UnifiedModel field | OpenAI | Anthropic | Gemini (native) | Mistral | DeepSeek | OpenRouter |
|---|---|---|---|---|---|---|
| `contextWindow` | — (unknown) | — | `inputTokenLimit` | `max_context_length` | — | `context_length` |
| `vision` | id: `gpt-4o\|4.1\|5` | family: true | multimodal: true | `capabilities.vision` | — | `architecture.input_modalities⊇image` |
| `reasoning` | id: `^o[0-9]` | family: true | `thinking===true` | — | id: `reasoner` | `supported_parameters⊇reasoning` |
| `functionCalling` | true | family: true | true | `capabilities.function_calling` | id: not `reasoner` | `supported_parameters⊇tools` |

**Rule of thumb:** if the column has a real field (Mistral, Gemini, OpenRouter),
use it and never override with a regex. If it says "id:", that's a documented
heuristic *because the provider reports nothing* — mark it as best-effort and
never invent numbers (don't fabricate a context window from an id).

Finish every branch the same way: **dedupe by id** (`new Map(models.map(m =>
[m.id, m]))`) and **sort predictably** (alphabetical, or flagship-first) so the
picker is stable across refreshes.

---

## Parallel fetch across providers

When you need *all* connected providers' models at once (e.g. an admin view or a
"all my models" picker), fetch them concurrently — one slow provider shouldn't
serialize the rest:

```ts
const lists = await Promise.all(
  connected.map(p =>
    listProviderModels(p.id, p.authMode, decrypt(p.key), p.baseUrl)
      .catch(() => ({ live: false, models: staticFor(p.id) })) // isolate failures
  )
);
```

- **Isolate failures** — one provider's 401/timeout must not reject the whole
  batch (`.catch` per item, or `Promise.allSettled`). Each returns its static
  fallback instead.
- **Per-call timeout** — every fetch wraps `AbortSignal.timeout(~8s)`; the batch
  is then bounded by the slowest *survivor*, not an infinite hang.
- **Don't over-fetch** — a single-provider picker needs only that provider; only
  fan out when the UI genuinely shows all of them.

---

## Filtering the noise

`/models` endpoints return far more than chat models. Two-stage filter:

1. **NOISE regex** (all providers) — drop obvious non-chat endpoints:
   `embed|embedding|whisper|tts|audio|realtime|transcrib|image|imagen|dall-?e|moderation|rerank|ocr|guard|aqa|search|tuning`.
2. **Provider chat filter** — OpenAI: keep `^(gpt|o[0-9]|chatgpt)`; Gemini: keep
   `supportedGenerationMethods ⊇ generateContent`; Mistral: keep
   `capabilities.completion_chat !== false`; DeepSeek/others: keep all (tiny
   lists).

Keep the NOISE list in one place and reuse it — it's the highest-churn part
(providers add new non-chat modalities), and the monthly protocol re-checks it.

---

## Caching

Model lists change on the order of **days**, not requests. Fetching `/models` on
every settings render is wasteful and can trip rate limits.

- Cache per **(provider, hash(key), baseUrl)** for a few minutes (in-memory Map,
  or a short-TTL store). Never cache under the raw key — hash it.
- Invalidate on: key change, "refresh models" click, or TTL expiry.
- Serve the cache instantly and optionally revalidate in the background
  (stale-while-revalidate) so the picker feels instant.
- The static fallback is the zeroth cache layer — the UI is never empty even on a
  cold miss + failed fetch.

---

## Runtime: edge vs node

- The fetch itself is a plain `fetch` and runs anywhere. But **decrypting the
  BYOK key** typically needs Node crypto → run the fetcher in a **node runtime**
  (server action / route handler), not edge. kflow marks `models.ts`
  `import "server-only"`.
- Set a request timeout (`AbortSignal.timeout`) — edge and some serverless
  platforms kill long requests, and you want a graceful fallback, not a 504.
- Gemini's `?key=` URL must be built server-side only (see BYOK security).

---

## Aggregators & third-party SDKs

**Decision: hand-roll vs library.**

- **Hand-roll** (like kflow) when you support a handful of providers, want zero
  extra dependencies, full control over normalization, and a tight security
  boundary. The whole fetcher is ~130 lines.
- **Use a library** when you want breadth fast or provider-agnostic completion:

| Tool | What it gives you | When |
|---|---|---|
| **Vercel AI SDK** (`ai` + `@ai-sdk/*`) | Unified `generateText`/`streamText` across providers; typed; great for Next.js | You want one completion API + streaming and are already in the JS/Next ecosystem |
| **LangChain / LlamaIndex** | Provider abstractions + chains/agents/RAG | You need orchestration beyond chat (tools, retrieval, agents) |
| **OpenRouter** | One key, one OpenAI-compatible endpoint, hundreds of models with rich `/models` metadata | You want maximum model breadth with least code; its `/models` is already near-UnifiedModel |
| **LiteLLM** (proxy) | Self-hosted gateway re-exposing 100+ providers as one OpenAI API + budgets/keys | A server owner wants one vault, spend caps, and per-team keys |
| **Ollama** | Local models, no key, OpenAI-compatible | Offline / privacy / zero-cost local inference |

**Key insight for a gateway:** aggregators collapse "add N providers" into "add
one OpenAI-compatible `baseUrl`". A single **Custom (OpenAI-compatible)**
provider entry — provider kind `openai`, user-supplied `baseUrl` + key — lets
users point at OpenRouter, LiteLLM, Ollama, Groq, Together, Fireworks, or any
compatible endpoint, and your existing OpenAI branch fetches + normalizes their
`/models` for free. This is usually the highest-leverage single feature you can
add to a hand-rolled gateway.

---

## A minimal fetcher skeleton

The shape every provider branch shares (kflow's `listProviderModels` is the full
version):

```ts
async function listModels(provider, authMode, apiKey, baseUrl): Promise<ModelList> {
  const kind = wireKind(provider, authMode);
  const fallback = { live: false, models: staticFor(provider, authMode) };
  if (kind === "cli") return fallback;         // subscription = fixed aliases
  if (!apiKey) return fallback;                // no key yet → static

  const base = (baseUrl || defaultBase(provider)).replace(/\/+$/, "");
  const signal = AbortSignal.timeout(8000);
  try {
    const { url, headers } = request(provider, base, apiKey); // per-provider
    const res = await fetch(url, { headers, signal });
    if (!res.ok) return { ...fallback, message: friendly(res.status) };
    const raw = await res.json();
    const models = normalize(provider, raw)     // metadata → UnifiedModel
      .filter(keepChat)                          // NOISE + provider chat filter
      .filter((m, i, a) => a.findIndex(x => x.id === m.id) === i) // dedupe
      .sort((a, b) => a.id.localeCompare(b.id));
    return models.length ? { live: true, models } : fallback;
  } catch (e) {
    return { ...fallback, message: `Couldn't fetch models (${reason(e)}). Showing defaults.` };
  }
}
```

Invariants to preserve in any implementation: **timeout**, **static fallback**,
**non-secret friendly error**, **capabilities from metadata**, **dedupe+sort**,
**key never logged/returned**.
