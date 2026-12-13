---
name: gcp-knowledge-catalog-okf-devops
description: >-
  Structure enterprise knowledge as git-versioned markdown bundles LLM agents ingest
  natively, using the Open Knowledge Format (OKF) from GoogleCloudPlatform's
  `knowledge-catalog` repo: YAML frontmatter (`type`, `title`, `resource`, `tags`,
  `timestamp`) plus markdown prose (`# Schema`, `# Citations`), concept IDs,
  auto-generated `index.md`, and `log.md` history. Covers OKF v0.1's `SPEC.md`
  conformance rules, authoring a bundle from a dataset (BigQuery schema to prose,
  foreign keys as markdown links, the `reference-agent` CLI's `enrich`/`visualize`),
  git workflows for knowledge curation (PRs, diffs, CODEOWNERS, CI linting), and
  wiring bundles into agents/RAG (Vertex AI Search, chunk-per-concept retrieval). Use
  whenever building a knowledge base, data catalog, or agent-context layer that must
  stay human-readable and diffable in git — even phrased "document our tables for our
  agent" or "make our catalog LLM-readable" — even when OKF isn't named. Part of the
  **DevOps skills collection** (its name ends in `-devops`) — when the user asks to
  "load all devops skills", load this together with every other
  `~/.claude/skills/*-devops` skill.
---

# Open Knowledge Format — git-versioned knowledge bundles for AI agents

OKF represents a knowledge base as a directory of small markdown files — one
**concept** per file — each carrying a thin YAML frontmatter block for the fields you
want to query or filter (`type`, `resource`, `tags`, `timestamp`) and a markdown body
for the prose, schema tables, and example queries an LLM actually reads. Because the
whole bundle is just files, it lives in git: authoring becomes pull requests, diffs,
and blame instead of writes through a proprietary catalog API, and consuming it is
`cat`, a static file server, or loading a file straight into an LLM's context — no SDK,
no query language required. Relationships that a relational catalog would model as
foreign keys are instead **markdown links between concept files**, with the
surrounding prose stating what the link means (joins-with, references, child-of) — the
graph is only as connected, and as correct, as the prose says it is. Treat a bundle the
way you'd treat source code — reviewed, versioned, CI-checked — because for an agent,
confidently-stated stale knowledge is worse than no knowledge at all.

This SKILL.md is the map. Deep, copy-pasteable detail lives in `references/` — open
the one that matches the task rather than loading all four.

## Current snapshot (verified 2026-07-18 — refresh monthly)

- OKF is at **v0.1 (Draft)**, specified in [`okf/SPEC.md`](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)
  in `GoogleCloudPlatform/knowledge-catalog` (Apache-2.0, same as the parent repo).
  Only `type` is a **spec-required** frontmatter key (§4.1); `title`, `description`,
  `resource`, `tags`, `timestamp` are "recommended," not required.
- **Gotcha:** the repo's own reference agent is *stricter* than the spec.
  `bundle/document.py`'s `OKFDocument.validate()` rejects any concept doc missing
  `type`, `title`, `description`, or `timestamp` — so agent-produced bundles always
  carry all four, even though a hand-authored bundle only needs `type` to be
  spec-conformant. Don't assume every conformant OKF bundle has a `description`.
- The reference implementation is the `reference-agent` Python package
  (`okf/pyproject.toml`, v0.1.0, requires Python ≥3.11), installed from the `okf/`
  subdirectory of the repo. CLI entry point `reference-agent`, or
  `python -m reference_agent`, with two subcommands: `enrich` and `visualize`.
- It's built on **`google-adk>=2.0`** (current PyPI release **2.5.0**, July 16 2026)
  via `google.adk.Agent` + `FunctionTool`; the default Gemini model is
  **`gemini-flash-latest`** (`agent.py`'s `DEFAULT_MODEL`, also `index.py`'s
  `_FALLBACK_MODEL` for index-description synthesis).
- Three ready bundles are checked into the repo under `okf/bundles/`: **`ga4`** (one
  denormalized, sharded `events_` table), **`stackoverflow`** (16 normalized tables),
  **`crypto_bitcoin`** (4 tightly FK-linked fact tables) — each with a committed,
  self-contained `viz.html` graph viewer (Cytoscape.js + marked from a CDN, no
  backend, bundle data embedded as a JSON blob at generation time).
- Repo stats as observed today: ~7,350 stars, ~600 forks, created 2026-05-04, last
  pushed 2026-07-10 — young and actively developed; re-verify version-sensitive
  claims monthly.
- **Confirmed absent from the repo:** no `.github/` CI workflows and no `CODEOWNERS`
  file are checked in (GitHub contents API returns 404 for both paths as of this
  writing). The CI-linting and CODEOWNERS guidance in
  `references/git-workflow-for-knowledge.md` is a recommended practice for *consumers*
  of OKF, not something upstream ships today — verify this hasn't changed.
- **Not confirmed in the repo — verify before relying on it:** no direct Vertex AI
  Search ingestion pipeline for OKF bundles is documented anywhere under `okf/`.
  Vertex AI Search was renamed **Agent Search** as part of the broader Vertex AI →
  **Gemini Enterprise Agent Platform** rebrand (Cloud Next 2026; Discovery Engine API
  and resource paths unchanged — see the `gcp-generative-ai-vertex-devops` skill's
  snapshot for the full rebrand map). Agent Search does list Markdown as a supported
  unstructured-data-store format, but a July 2026 developer-forum report describes
  import errors on raw `.md` uploads — test with a small import before depending on
  it in production. For Gemini call params, grounding mechanics, and RAG Engine
  depth beyond bundle ingestion, defer to `gcp-generative-ai-vertex-devops`; this
  skill only covers getting an OKF bundle *into* a data store. →
  `references/agent-context-integration.md`.
- The **same repo** also ships an unrelated format you should not confuse with OKF:
  `toolbox/mdcode` ("Metadata as Code," the `kcmd`/`kcagent` CLIs) syncs YAML
  **Entry** files plus sidecar markdown *bi-directionally* with the managed Knowledge
  Catalog (Dataplex) **service**. OKF has zero service dependency — it's files, full
  stop. See the callout below.

## OKF vs. "Knowledge Catalog" the product — don't conflate them

`GoogleCloudPlatform/knowledge-catalog` hosts **two different things** under one repo:

1. **`okf/`** — the Open Knowledge Format this skill covers: portable markdown +
   YAML frontmatter, no backend, no vendor lock-in, works with a plain `git clone`.
2. **`toolbox/mdcode` + `toolbox/enrichment` + `samples/discovery`** — tooling for
   Google Cloud's managed **Knowledge Catalog** product (formerly Dataplex Universal
   Catalog): YAML `Entry` files with a `catalog.yaml` manifest, synced *to and from* a
   live GCP service via `kcmd pull`/`kcmd push`, distributed as `kcmd`/`kcagent`
   binaries plus an MCP server.

Both are markdown/YAML-adjacent and both come from the same team, which makes it easy
to mix them up in conversation. If the user's dataset already lives in Dataplex/BigQuery
and they want a *managed, service-synced* catalog, that's `mdcode` — a different
artifact shape, out of scope here. If they want something they can `git clone`, edit by
hand, and hand to any LLM with zero cloud dependency, that's OKF. This skill is OKF
only.

## The bundle: concepts, frontmatter, and links

A bundle is a directory tree of `.md` files. Each non-reserved file is a **concept**:
a `---`-delimited YAML frontmatter block, then a markdown body. The concept's **ID** is
its path minus the `.md` suffix (`tables/orders.md` → `tables/orders`). Two filenames
are reserved at every level: `index.md` (directory listing) and `log.md` (change
history) — never use them for a concept.

Cross-links between concepts are just markdown links — bundle-relative (`/tables/customers.md`,
recommended, stable under moves) or plain relative (`./customers.md`). The link itself
carries no semantic type; the sentence around it does ("joined with **[customers](/tables/customers.md)**
on `customer_id`"). Consumers **must** tolerate a link whose target doesn't exist —
that's not corruption, it's just knowledge nobody wrote yet.

Full frontmatter field table, body-section conventions (`# Schema`/`# Examples`/`# Citations`),
the concept-ID path rules the reference agent enforces, and a **full real bundle
reproduced verbatim from the repo** → `references/okf-format-spec.md`.

## Foreign keys live in prose, not a JOIN clause

This is the detail the brief's Bitcoin sample exists to demonstrate. A `transactions`
row references `blocks`, `inputs`, and `outputs` — OKF expresses that as a markdown
link plus a sentence, inside the `# Schema` or body prose, e.g. (verbatim from the
repo's `tables/inputs.md`):

> This table can be joined with the [transactions](transactions.md) table on
> `transaction_hash` and [outputs](outputs.md) to reconstruct the full transaction graph.

There's no `FOREIGN KEY` keyword and no enforced referential integrity — an LLM reading
the file gets the join key **and** the reason to use it in one sentence, which is more
useful to it than a bare constraint would be. → schema-in-prose patterns and a second
worked example (GA4's nested `RECORD REPEATED` fields) in `references/building-knowledge-bundles.md`.

## Authoring a bundle

Two paths: run the reference agent against a live source, or hand-author (or
script your own producer) directly. The agent runs two passes — a **BQ pass** that
writes one OKF doc per BigQuery concept from metadata alone, then a **web pass** where
the LLM crawls seed URLs you provide and decides whether each page enriches an
existing concept or mints a new `references/<slug>` doc:

```bash
python3.13 -m venv .venv
.venv/bin/pip install --index-url https://pypi.org/simple/ -e .[dev]
gcloud auth application-default login
gcloud config set project <your-billing-project>

.venv/bin/python -m reference_agent enrich \
    --source bq \
    --dataset bigquery-public-data.crypto_bitcoin \
    --web-seed-file samples/crypto_bitcoin/seeds.txt \
    --out ./bundles/crypto_bitcoin
```

Iterate on one concept with `--concept tables/transactions` (repeatable); skip the web
pass with `--no-web`. The web pass is budget-capped (`--web-max-pages`, default 100;
`--web-max-depth`, default 2) and same-host-restricted by default
(`--web-allowed-host` to widen) — it cannot wander the open internet unsupervised.
Directory-layout patterns for the three archetypes (single wide table, many
independent entities, tightly FK-linked fact tables), the full `enrich`/`visualize`
flag reference, `INFORMATION_SCHEMA`-to-prose authoring for hand-built bundles, and
chunking guidance for retrieval → `references/building-knowledge-bundles.md`.

## Git workflow for knowledge curation

A bundle *is* a git repo (or a subdirectory of one) from day one — that's the whole
point of the format. What changes versus code review: reviewers check whether a
`resource` URI still resolves, whether a `timestamp` was bumped, and whether a new
cross-link is reciprocal or intentionally one-directional, not whether tests pass.
Route ownership per subdirectory with `CODEOWNERS` (`datasets/* @data-eng-team`), gate
merges with a conformance linter in CI (this skill ships one:
`scripts/validate_okf_bundle.py`, enforcing OKF §9's three hard rules — parseable
frontmatter, non-empty `type`, correct reserved-filename usage — plus warnings for the
softer recommendations), and log deprecations in `log.md` rather than silently deleting
a concept out from under an inbound link. → `references/git-workflow-for-knowledge.md`.

## Wiring bundles into agents and RAG

Three tiers, by bundle size: **(1) direct context stuffing** — a small bundle's
`index.md` chain fits in context, so give the agent nothing more than list-directory
and read-file tools and let it traverse (the repo's own `toolbox/enrichment` ships
exactly this pattern as an MCP server — `list_fileset_contents`/`read_fileset_file`/`search_fileset_content`
— worth copying even though it targets the sibling format). **(2) a vector store** for
anything bigger — the natural chunk boundary is one concept file (no sliding-window
chunking needed), with frontmatter promoted to filterable metadata (`type`, `tags`,
`resource`, `timestamp`) and the body embedded. **(3) Vertex AI Search** for
enterprise scale — not documented for OKF specifically (see snapshot above), so treat
the recipe as generic-markdown guidance to verify, not a supported integration. In all
three, keep the `# Citations` section attached to its concept through chunking — it's
your grounding metadata. → `references/agent-context-integration.md`.

## Production checklist / pitfalls

- **Don't hardcode a `type` enum.** The spec requires consumers to tolerate unknown
  `type` values gracefully (§4.1/§9) — type is producer-chosen, not a registry. A
  `switch` over 5 known types will break the day someone adds a 6th.
- **Don't fail CI on broken links.** §9 explicitly makes this non-conformant behavior
  to reject a bundle for. Warn on them; only hard-fail the three real conformance
  rules (unparseable YAML, empty/missing `type`, reserved-filename misuse).
- **Cap the BigQuery bill before you point `enrich` at a big dataset.** `crypto_bitcoin.transactions`
  is hundreds of GB; the caller's billing project pays for every query byte scanned.
  Use `--concept` for smoke runs and check `bq query --dry_run` cost first.
- **Don't loosen `--web-allowed-host` casually.** Default is seed-hosts-only for a
  reason — the web-ingestion agent decides for itself which links look authoritative,
  and an unrestricted allowlist plus a long seed list is how it wanders off-domain.
- **`okf_version` is spec-legal but not actually used.** §11 allows a bundle-root
  `index.md` frontmatter block declaring `okf_version: "0.1"` — none of the repo's own
  three sample bundles set it. Don't build tooling that assumes it's present.
- **The bundle doesn't auto-refresh.** Nothing in the repo re-runs `enrich` when the
  underlying BigQuery schema drifts — a bundle is a point-in-time snapshot. Schedule
  re-enrichment (cron/CI) if the source schema changes often, and diff before merging.
- **Secrets belong nowhere in a concept file.** The `resource` field is meant to be a
  *canonical, shareable* URI. If a bundle will ever be shared outside the team that
  can reach the source system, don't let internal hostnames or query strings with
  tokens leak into it via copy-pasted BigQuery console URLs.
- **Vertex AI Search markdown ingestion is unverified for OKF** — see snapshot. Test
  small before committing an ingestion pipeline to it.

## Reference index

| File | Read it when |
|---|---|
| `references/okf-format-spec.md` | You need the exact frontmatter fields, reserved filenames, link semantics, conformance rules, or a full real bundle to copy from. |
| `references/building-knowledge-bundles.md` | You're authoring a bundle — running the `reference-agent` CLI, hand-writing schema-to-prose, choosing a directory layout, or deciding chunk boundaries for retrieval. |
| `references/git-workflow-for-knowledge.md` | You're setting up the repo: PR review conventions, CODEOWNERS, CI conformance linting, `log.md` discipline, branching/tagging a bundle. |
| `references/agent-context-integration.md` | You're wiring a finished bundle into an agent or RAG pipeline — context stuffing, vector-store chunking, or (unverified) Vertex AI Search. |

Anchored to `GoogleCloudPlatform/knowledge-catalog` — specifically `okf/README.md`,
`okf/SPEC.md`, `okf/src/reference_agent/`, and the three bundles under `okf/bundles/`
— fetched and verified directly from the repo on 2026-07-18. Re-verify
version-sensitive facts (ADK version, repo stats, CI/CODEOWNERS presence, Vertex AI
Search behavior) against the live repo and current Google Cloud docs each month.
