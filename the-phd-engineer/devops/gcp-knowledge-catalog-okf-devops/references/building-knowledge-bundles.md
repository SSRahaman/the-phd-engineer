# Building knowledge bundles — from a real dataset to a real bundle

Two ways to produce an OKF bundle: run `GoogleCloudPlatform/knowledge-catalog`'s
`reference-agent` against a live BigQuery dataset (plus an optional web pass), or
write/script your own producer against the format directly (nothing in OKF requires
this specific agent — see `okf/README.md`'s own framing: "anyone can produce OKF").
This file covers both, plus the directory-layout and chunking decisions that matter
regardless of which producer you use.

## Table of contents

1. [Install and prerequisites](#install-and-prerequisites)
2. [The `enrich` command, in full](#the-enrich-command-in-full)
3. [The two-pass architecture](#the-two-pass-architecture)
4. [Web-pass safety rails](#web-pass-safety-rails)
5. [Iterating on one concept](#iterating-on-one-concept)
6. [The `visualize` command](#the-visualize-command)
7. [Choosing a directory layout: three archetypes](#choosing-a-directory-layout-three-archetypes)
8. [Hand-authoring: schema to prose without the agent](#hand-authoring-schema-to-prose-without-the-agent)
9. [Chunking for retrieval](#chunking-for-retrieval)
10. [Keeping it human-readable](#keeping-it-human-readable)

## Install and prerequisites

From the repo root, the package lives in `okf/` and installs with its dev extra
(brings in `pytest`):

```bash
python3.13 -m venv .venv
.venv/bin/pip install --index-url https://pypi.org/simple/ -e .[dev]
```

`okf/pyproject.toml` pins: `google-adk>=2.0`, `google-cloud-bigquery>=3.20`,
`pyyaml>=6.0`, `pydantic>=2.0`, `markdownify>=0.11`; Python `>=3.11` required. Package
name is `reference-agent`, version `0.1.0`; the installed console script is
`reference-agent`, or invoke as a module: `python -m reference_agent <command>`.

**Credentials, two independent sets:**

```bash
# BigQuery — public datasets are readable by anyone, but the caller's project
# is billed for query bytes scanned.
gcloud auth application-default login
gcloud config set project <your-billing-project>

# Gemini — pick ONE:
export GEMINI_API_KEY=<AI Studio key>
# — or — Vertex AI:
export GOOGLE_GENAI_USE_VERTEXAI=true
export GOOGLE_CLOUD_PROJECT=<id>
export GOOGLE_CLOUD_LOCATION=<region>
```

## The `enrich` command, in full

Full flag list, transcribed from `okf/src/reference_agent/cli.py` (this is the
authoritative source — the README shows only the common subset):

| Flag | Required | Default | Meaning |
|---|---|---|---|
| `--source` | Yes | — | Only `bq` is implemented today. |
| `--dataset` | Yes, for `--source bq` | — | `<project>.<dataset>`, e.g. `bigquery-public-data.crypto_bitcoin`. |
| `--billing-project` | No | ADC default project | GCP project billed for BigQuery queries. |
| `--out` | Yes | — | Bundle root directory to write into. |
| `--concept` | No | all concepts | Enrich only this concept id (e.g. `tables/events_`). Repeatable. |
| `--model` | No | `gemini-flash-latest` | Gemini model id for both BQ and web agents. |
| `--web-seed` | No | none | A seed URL for the web pass. Repeatable. |
| `--web-seed-file` | No | none | Path to a file, one seed URL per line, `#` comments allowed. Repeatable. |
| `--web-max-pages` | No | `100` | Hard cap on pages the web agent may fetch in one run. |
| `--web-allowed-host` | No | seed hosts only | Extra hostname the web agent may fetch beyond the seeds' own hosts. Repeatable. |
| `--web-allowed-path-prefix` | No | no restriction | Only fetch URLs whose path starts with one of these. Repeatable. |
| `--web-denied-path-substring` | No | none | Reject URLs whose path contains any of these (e.g. `/login`, `/pricing`). Repeatable. |
| `--web-max-depth` | No | `2` | Hard cap on hop distance from any seed URL (seeds = depth 0). |
| `--no-web` | No | off | Skip the web pass entirely — BQ-metadata-only bundle. |
| `-v` / `--verbose` | No | off | Debug logging for the `reference_agent` logger only (third-party loggers stay at WARNING). |

Minimal BQ-only invocation:

```bash
.venv/bin/python -m reference_agent enrich \
    --source bq \
    --dataset bigquery-public-data.crypto_bitcoin \
    --out ./bundles/crypto_bitcoin \
    --no-web
```

Full invocation with a web pass (the actual command that produced the bundle
reproduced in `references/okf-format-spec.md`):

```bash
.venv/bin/python -m reference_agent enrich \
    --source bq \
    --dataset bigquery-public-data.crypto_bitcoin \
    --web-seed-file samples/crypto_bitcoin/seeds.txt \
    --out ./bundles/crypto_bitcoin
```

On completion it prints `Enriched N concept(s) into <out>; web pass used K seed(s)` (or
`; web pass skipped`) to stderr.

## The two-pass architecture

Both passes are `google.adk.Agent` instances (`agent.py`) wired with `FunctionTool`s,
not a fixed template-fill pipeline — the model decides what to write.

**BQ pass** (`build_bq_agent`) — tools: `list_concepts`, `read_concept_raw`,
`sample_rows`, `read_existing_doc`, `write_concept_doc`. Writes one OKF doc per
concept the dataset advertises (the dataset itself, plus each table), using BigQuery
metadata and sampled rows alone — no internet access.

**Web pass** (`build_web_agent`) — tools: the same four, minus `sample_rows`, plus
`fetch_url`. Runs the LLM as its own crawler: given your seed URLs, it fetches each
seed, then *decides which outbound links are worth following* based on whether they
look like authoritative documentation for concepts that already exist from the BQ
pass. For every page it fetches, it chooses one of three actions: enrich an existing
concept doc, mint a new standalone `references/<slug>` doc (this is where GA4's
`references/joins/` and `references/metrics/` subdirectory concepts come from — see
`references/okf-format-spec.md`'s full example), or skip the page as irrelevant.

Run BQ-only first (`--no-web`) to get a fast, free-of-web-crawl-cost skeleton bundle,
review it, then run the web pass as a second `enrich` invocation once you're ready to
spend the crawl budget.

## Web-pass safety rails

The web agent cannot wander the open internet — the crawl budget is enforced *inside
the tool*, not just suggested to the LLM in a prompt:

- **`--web-max-pages`** (default 100) — hard cap on total fetches for the run.
- **`--web-max-depth`** (default 2) — hop distance from any seed; seeds are depth 0,
  their outbound links depth 1, links from those depth 2, and so on.
- **Same-domain allowlist by default** — the CLI derives `allowed_hosts` from the
  netloc of every seed URL automatically; `--web-allowed-host` only *adds* to that
  set, it doesn't replace the seed-derived baseline.
- **`--web-allowed-path-prefix`** / **`--web-denied-path-substring`** — optional
  additional path-level filtering (e.g. deny `/login`, `/pricing`, allow only `/docs/`).

Real seed file for the Bitcoin sample (`okf/samples/crypto_bitcoin/seeds.txt`,
reproduced verbatim — note the inline comments explaining *why* each seed was
chosen, which is worth copying as a convention for your own seed files):

```
# Canonical schema source — the bitcoin-etl repo's README documents the
# blocks / transactions / transaction_input / transaction_output schemas
# that map directly onto the crypto_bitcoin tables.
https://github.com/blockchain-etl/bitcoin-etl

# Foundational Google Cloud blog post on blockchain analytics in BigQuery.
# Note: it predates the crypto_bitcoin dataset name and references the
# older bitcoin_blockchain dataset, but provides authoritative context
# and links to newer material.
https://cloud.google.com/blog/products/gcp/bitcoin-in-bigquery-blockchain-analytics-on-public-data
```

**Cost caution, straight from the sample's own README:** `crypto_bitcoin.transactions`
is hundreds of GB. Keep `--web-max-pages` modest while iterating, and prefer
`--concept` for smoke runs rather than re-running a full-dataset `enrich`.

## Iterating on one concept

`--concept <type>/<name>` is repeatable and works with or without `--no-web`:

```bash
.venv/bin/python -m reference_agent enrich \
    --source bq --dataset bigquery-public-data.crypto_bitcoin \
    --concept tables/transactions \
    --out ./bundles/crypto_bitcoin
```

Use this while tuning seed lists or prompts — it's dramatically cheaper than
re-enriching an entire dataset, and it's how you'd pick up a schema change on one
table without re-touching everything else.

## The `visualize` command

Renders any bundle (yours or the agent's) as a **self-contained interactive HTML
file** — one file, no backend, nothing installed on the viewing side:

```bash
.venv/bin/python -m reference_agent visualize \
    --bundle ./bundles/crypto_bitcoin \
    --out /tmp/btc.html \
    --name "Bitcoin OKF"
```

| Flag | Default | Description |
|---|---|---|
| `--bundle` | *(required)* | Bundle root directory. |
| `--out` | `<bundle>/viz.html` | Output HTML path. |
| `--name` | bundle directory name | Display name in the viewer header. |

It builds a **force-directed graph** (Cytoscape.js, colored nodes by `type`, directed
edges from every cross-link found in concept bodies), a **detail panel** rendering the
selected concept's frontmatter + body (markdown via `marked`, with `[…](/path/to/x.md)`
links rewired to navigate inside the viewer instead of following the raw path), a
**"Cited by" backlinks** list (the reverse of the link graph), a search box, a type
filter, and switchable layouts (cose/concentric/breadth-first/circle/grid). Both
libraries load from a CDN; the bundle itself is parsed once at generation time and
embedded as a JSON blob, so no data leaves the page at view time. Commit `viz.html`
next to the bundle (as the repo's own three samples do) if you want a
zero-setup way for reviewers to browse a PR's bundle changes visually.

## Choosing a directory layout: three archetypes

The repo's three sample bundles are a genuinely useful decision framework, because
each represents a different shape of source data and a different resulting layout:

**1. Single wide, denormalized table — GA4.** One sharded BigQuery table
(`events_YYYYMMDD` / `events_intraday_YYYYMMDD`, concept id `tables/events_`) with
deeply nested `RECORD REPEATED` fields (`event_params`, `items`, `user_properties`).
Layout: `datasets/`, `tables/` (just the one table concept, but it's long — the real
`events_.md` is ~28 KB), `references/joins/` and `references/metrics/` for derived
concepts the web pass minted (e.g. `references/metrics/event_count.md`,
`references/joins/events___ads_clickstats.md` — a join to Google Ads click data).
When your source is one big analytics-events table, most of your authoring effort
goes into the nested-field prose, not the directory structure.

**2. Many independent entities — Stack Overflow.** 16 largely-independent tables
(`badges`, `comments`, `post_history`, `post_links`, `posts_questions`,
`posts_answers`, `tags`, `users`, `votes`, …) — a normalized schema mirroring the
Stack Exchange data dump. Layout: one concept file per table under `tables/`, each
relatively short and self-contained, cross-linked pairwise where an FK exists (e.g.
`votes` → `posts_questions`/`posts_answers` via `post_id`). This shape is the closest
to a traditional data-catalog "one page per table" layout, and it's also the best
retrieval shape for RAG — each concept is a small, focused, independently-useful chunk.

**3. Small set of tightly FK-linked fact tables — Bitcoin.** 4 tables
(`blocks`, `transactions`, `inputs`, `outputs`) where nearly every row in one
references rows in the others. Layout: same `datasets/`/`tables/` split, but almost
every concept's body prose exists specifically to state a join — this is the "cross-table
foreign-key relationships in prose" case the sample's own README calls out
explicitly. → see the full worked example in `references/okf-format-spec.md`.

**Takeaway for your own bundle:** let the *source data's* natural entity boundaries
decide your concept-file boundaries, not an arbitrary size target. A concept file
should be "the complete, self-contained answer to one question an agent might ask" —
a table, a metric, a playbook — not a fragment of one.

## Hand-authoring: schema to prose without the agent

If you're not going to run `reference-agent` (no BigQuery source, or you want more
editorial control), the recipe is the same shape it runs internally, done by hand or
your own script:

1. **Pull the schema.** For BigQuery:
   ```sql
   SELECT column_name, data_type, description
   FROM `project.dataset.INFORMATION_SCHEMA.COLUMN_FIELD_PATHS`
   WHERE table_name = 'orders';
   ```
   For any other source, whatever introspection API it offers (`\d table` in
   Postgres, an OpenAPI spec for a REST API, a `.proto` file for a gRPC service).
2. **Draft frontmatter.** `type` (required), plus `title`/`description`/`resource`/`tags`/`timestamp`
   (recommended — see `references/okf-format-spec.md` for the exact required-vs-recommended
   split, and the discrepancy with the reference agent's stricter internal rule).
3. **Write the body.** A one-paragraph overview, then `# Schema` (pick one of the
   three real formatting styles shown in `references/okf-format-spec.md` and stay
   consistent), then any FK relationships as prose + bundle-relative links, then
   optionally `# Examples`/`# Common query patterns`, then `# Citations`.
4. **Cross-link.** Add `/tables/other.md`-style links everywhere a schema field is
   actually a foreign key, and everywhere a concept is "part of" a parent (dataset →
   table, table → column group).
5. **Regenerate (or hand-write) `index.md` at each touched directory level.** If
   scripting this yourself, mirror the reference agent's own grouping convention
   (group entries by `type`, alphabetize) documented in
   `references/okf-format-spec.md`'s [Index files](okf-format-spec.md#index-files)
   section — it's a genuinely reasonable default even outside this specific tooling.

## Chunking for retrieval

This is the detail that makes OKF unusually pleasant for RAG compared to a raw docs
corpus: **the chunk boundary is already decided by the producer** — it's the concept
file. You don't need a sliding-window or recursive-character text splitter, because
each concept was authored to be a complete, self-contained unit in the first place.
The only per-consumer decision left is whether to embed the frontmatter alongside the
body (lets `title`/`description` influence the embedding vector) or keep frontmatter
purely as post-retrieval filter metadata (cleaner separation, but the embedding loses
the human-written title/description signal). See `references/agent-context-integration.md`
for the concrete tradeoff and code.

For the one genuinely large concept file in the sample bundles (GA4's ~28 KB
`events_.md`, which nests dozens of fields under `event`, `user`, `device`, `geo`,
`app_info`, `ecommerce`, `items` headings), a single concept **can** still exceed a
comfortable chunk size — that's the one case where sub-chunking by `##`/`###`
subheading within the concept (keeping the frontmatter attached to every sub-chunk)
is worth doing, rather than treating "one concept = one chunk" as an absolute rule.

## Keeping it human-readable

The spec's own motivation section is the checklist here: readable without tooling,
parseable without a bespoke SDK, diffable in version control, portable across tools
and time. In practice that means: don't let a producer script emit frontmatter values
an agent (or your CI linter) can't parse as plain YAML scalars (no embedded
un-escaped `---`, no wildly deep nesting in `tags`); keep `# Schema` tables narrow
enough to render in a GitHub PR diff without horizontal scrolling wherever
practical; and resist the urge to compress prose into a terse bullet-only style
purely to save tokens — the whole premise of OKF is that the prose *is* the value,
not overhead around a payload.
