# Versions & monthly update protocol

This skill documents a **fast-moving** domain: providers ship, rename, and
retire models almost weekly, and occasionally change endpoints, auth headers, or
`/models` response shapes. The skill stays useful only if it's refreshed.

**Last verified: 2026-07-17.**

## Who runs this

The existing global scheduled task **`monthly-skills-refresh`** (cron `0 9 1 * *`
— 1st of each month, 9am) refreshes ALL `~/.claude/skills/` from their upstream
sources, following each skill's `references/versions-and-updates.md`. This file
IS that instruction set for `ai-model-gateway`.

> **Do NOT create a new per-skill scheduled task.** The single
> `monthly-skills-refresh` task already covers this skill. Adding another would
> duplicate work (a standing user directive).

If you are that monthly run (or a user asked to "refresh the ai-model-gateway
skill"), do the steps below and bump the "Last verified" date.

## What to re-verify each month

For **each provider** in [providers.md](providers.md), confirm against the
official docs (URLs below) and update if changed:

1. **Endpoint & method** — is `GET {base}/models` (or the Anthropic/Gemini
   variant) still correct? Any new list endpoint (e.g. xAI `/language-models`)?
2. **Auth headers** — still `Authorization: Bearer` / `x-api-key` +
   `anthropic-version`? Has the required `anthropic-version` date changed? Any
   new required header?
3. **Response shape** — still `data[]` / `models[]` with the same fields? Any new
   capability field worth mapping into UnifiedModel (e.g. a new modality flag)?
4. **Current model families** — refresh the "Current families" lines: add newly
   GA models, mark **deprecated/retiring** ones (providers publish deprecation
   schedules). This is the highest-value, highest-churn update.
5. **NOISE / chat filters** — did a provider add a new *non-chat* modality
   (video, audio-native, new embedding line) that the NOISE regex should catch?
6. **New providers / aggregators** — any notable new provider or a change to
   OpenRouter/LiteLLM/Ollama endpoints or metadata.
7. **Pricing signals** (light touch) — only if you maintain the optional
   `pricing` fields; note major price-tier shifts.

Then update **SKILL.md** and the reference files where any of the above changed,
and set **Last verified** here to the run date.

## Official sources to check (canonical)

Model catalogs and API references — check the "models" / "API reference" /
"deprecations" pages:

- **OpenAI** — https://platform.openai.com/docs/models ·
  https://platform.openai.com/docs/deprecations · `GET https://api.openai.com/v1/models`
- **Anthropic (Claude)** — https://docs.anthropic.com/en/docs/about-claude/models ·
  https://docs.anthropic.com/en/api/models-list · `GET https://api.anthropic.com/v1/models`
- **Google Gemini** — https://ai.google.dev/gemini-api/docs/models ·
  https://ai.google.dev/api/models · `GET https://generativelanguage.googleapis.com/v1beta/models?key=…`
- **DeepSeek** — https://api-docs.deepseek.com/ (Models list) · `GET https://api.deepseek.com/models`
- **Mistral** — https://docs.mistral.ai/getting-started/models/ ·
  https://docs.mistral.ai/api/ (List Models) · `GET https://api.mistral.ai/v1/models`
- **xAI (Grok)** — https://docs.x.ai/docs/models · `GET https://api.x.ai/v1/models`
- **OpenRouter** — https://openrouter.ai/docs · `GET https://openrouter.ai/api/v1/models`
- **LiteLLM** — https://docs.litellm.ai/docs/ (proxy `/model/info`)
- **Ollama** — https://github.com/ollama/ollama/blob/main/docs/api.md (`/api/tags`, `/v1/models`)
- **Vercel AI SDK** — https://sdk.vercel.ai/docs (provider list, for the SDK section)

Prefer verifying the **live `/models` output** (with a throwaway key or the
public catalog) over prose — the endpoint is the ground truth. Cross-check the
docs for deprecation dates the live list won't show yet.

## How to apply changes safely

- Keep model *names* illustrative in the prose; the code (and any consuming app
  like kflow) fetches live, so the skill's job is to keep **endpoints, auth,
  shapes, filters, and the deprecation picture** correct — not to be a model
  registry.
- When an endpoint/auth/shape genuinely changes, update the matching provider
  section in [providers.md](providers.md) AND note it in the changelog below so
  the next reader knows what moved.
- If a consuming app (kflow `lib/ai/models.ts`) relies on a shape that changed,
  flag it — the skill update should mention "consumers using X must update to Y".

## Changelog

- **2026-07-17** — Skill authored. Providers covered: OpenAI, Anthropic, Gemini
  (native + compat), DeepSeek, Mistral, xAI/Grok, aggregators (OpenRouter,
  LiteLLM, Ollama, Together, Groq). Documented the two wire protocols,
  UnifiedModel normalization (metadata over id-regex), the two auth paradigms +
  three BYOK storage strategies, and the parallel-fetch/caching/runtime notes.
  Reference implementation: kflow-next `src/lib/ai/{models,providerKinds}.ts`.
