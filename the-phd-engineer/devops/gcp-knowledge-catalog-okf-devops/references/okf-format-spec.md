# OKF format spec — frontmatter, body conventions, links, and a full real bundle

Source of truth for everything in this file: [`okf/SPEC.md`](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)
(the formal OKF v0.1 Draft spec) and [`okf/README.md`](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/README.md)
in `GoogleCloudPlatform/knowledge-catalog`, cross-checked against the reference
agent's own implementation (`okf/src/reference_agent/bundle/document.py` and
`bundle/paths.py`) and the three real bundles checked into `okf/bundles/`. Fetched
and verified 2026-07-18. Where the spec and the implementation disagree, both are
called out explicitly — don't paper over it.

## Table of contents

1. [Terminology](#terminology)
2. [Bundle structure and reserved filenames](#bundle-structure-and-reserved-filenames)
3. [Concept documents: frontmatter](#concept-documents-frontmatter)
4. [Spec vs. reference-agent: a real discrepancy](#spec-vs-reference-agent-a-real-discrepancy)
5. [Concept IDs and filename rules](#concept-ids-and-filename-rules)
6. [Body conventions](#body-conventions)
7. [Expressing schemas and foreign keys in prose](#expressing-schemas-and-foreign-keys-in-prose)
8. [Cross-linking](#cross-linking)
9. [Index files](#index-files)
10. [Log files](#log-files)
11. [Citations](#citations)
12. [Conformance — the three hard rules](#conformance--the-three-hard-rules)
13. [Versioning](#versioning)
14. [A full real bundle, reproduced verbatim](#a-full-real-bundle-reproduced-verbatim)

## Terminology

- **Knowledge Bundle** — a self-contained, hierarchical collection of knowledge
  documents; the unit of distribution. Bundles MAY be distributed as a git repo
  (recommended — history, attribution, diffs), a tarball/zip, or a subdirectory of a
  larger repo.
- **Concept** — a single unit of knowledge, represented as one markdown document. May
  describe a tangible asset (a table, an API) or an abstract idea (a metric, a
  playbook).
- **Concept ID** — the concept's file path within the bundle, `.md` suffix stripped.
  `tables/users.md` → concept ID `tables/users`.
- **Frontmatter** — the YAML metadata block delimited by `---` at the top of a file.
- **Body** — everything after the frontmatter's closing `---`.
- **Link** — a standard markdown link from one concept to another, expressing a
  relationship beyond the implicit parent/child of the directory tree.
- **Citation** — a link from a concept to an *external* source backing a claim in the
  body.

## Bundle structure and reserved filenames

A bundle is a directory tree of markdown files. The layout is domain-driven — there is
no prescribed taxonomy of subdirectory names. The repo's own convention (visible in
all three sample bundles) is `datasets/`, `tables/`, and `references/` at the root,
but that's a convention, not a rule.

```
path/to/bundle/
├── index.md                      # Optional. Directory listing for progressive disclosure.
├── log.md                        # Optional. Chronological history of updates.
├── <concept>.md                  # A concept at the bundle root.
└── <subdirectory>/               # Subdirectories group concepts however makes sense.
    ├── index.md
    ├── <concept>.md
    └── <subdirectory>/
        └── …
```

Two filenames are **reserved** at every level of the hierarchy and MUST NOT be used
for concept documents:

| Filename | Purpose |
|---|---|
| `index.md` | Directory listing — see [Index files](#index-files). |
| `log.md` | Update history — see [Log files](#log-files). |

Every other `.md` file is a concept document. There is no separate file format for
"all concepts tagged X" — tag-browsing views, if you want one, are synthesized at
consumption time by scanning frontmatter across the bundle.

## Concept documents: frontmatter

```yaml
---
type: <Type name>                  # REQUIRED
title: <Optional display name>
description: <Optional one-line summary>
resource: <Optional canonical URI for the underlying asset>
tags: [<tag>, <tag>, …]            # Optional
timestamp: <ISO 8601 datetime>     # Optional last-modified time
# … other producer-defined key/value pairs
---
```

| Key | Spec status | Meaning |
|---|---|---|
| `type` | **Required** | Short string identifying the kind of concept (`BigQuery Table`, `BigQuery Dataset`, `Playbook`, `Reference`, …). **Not centrally registered.** Producers should pick descriptive values; consumers MUST tolerate unknown types gracefully — do not hardcode a closed enum. |
| `title` | Recommended | Human-readable display name. Consumers MAY derive one from the filename if absent. |
| `description` | Recommended | One sentence. Used by `index.md` generation, search snippets, previews. |
| `resource` | Recommended | Canonical URI identifying the underlying asset. Absent for concepts describing abstract ideas rather than physical resources (e.g. a `Playbook`). |
| `tags` | Recommended | YAML list of short strings for cross-cutting categorization. |
| `timestamp` | Recommended | ISO 8601 datetime of last meaningful change. |
| *(anything else)* | Extension | Producers MAY add arbitrary additional keys. Consumers SHOULD preserve unknown keys when round-tripping and MUST NOT reject a document for having them. |

The priority order above (`title` > `description` > `resource` > `tags` > `timestamp`)
is the spec's own recommended-field ordering (§4.1) — follow it when a producer has to
choose which optional fields to populate first under time pressure.

## Spec vs. reference-agent: a real discrepancy

**The spec (§4.1, §9) only requires `type`.** A bundle missing `title`/`description`/`timestamp`
on every document is still fully spec-conformant.

**The reference agent's own code is stricter.** `bundle/document.py` defines:

```python
REQUIRED_FRONTMATTER_KEYS = ("type", "title", "description", "timestamp")
```

and `OKFDocument.validate()` raises `OKFDocumentError` if any of those four are
missing or falsy. This means every concept doc the `enrich` command actually writes
carries all four keys — but that's the reference *agent's* house rule, not an OKF
requirement. If you're validating bundles you didn't produce with this specific agent
(hand-authored ones, or ones from a different producer), don't reject them for
lacking `description` or `timestamp` — that's over-enforcing. Pick which bar your own
tooling holds to and say so explicitly; don't assume "conformant" implies "has all
four."

`resource` and `tags` are **not** in `REQUIRED_FRONTMATTER_KEYS` either — they stay
truly optional even under the agent's stricter internal rule.

## Concept IDs and filename rules

The spec defines concept ID as "path minus `.md`" and says nothing further about
legal characters. The reference agent's path handling
(`bundle/paths.py`) does enforce a concrete rule worth matching even in hand-authored
bundles, for interop with this tooling:

```python
_SEGMENT_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.\-]*")
```

Each path segment (directory or filename-minus-extension) must start with an
alphanumeric or underscore, then continue with alphanumerics, underscore, period, or
hyphen. `tables/events_` (GA4's sharded-table concept ID, trailing underscore) is
legal; segments starting with a dot, a slash-adjacent empty segment, or most
punctuation are not. Concept IDs are parsed via `parse_concept_id()`, which also
rejects empty strings and strips leading/trailing slashes.

## Body conventions

The body is standard markdown. Favor structural markdown — headings, lists, tables,
fenced code — over freeform prose; it aids both human skimming and agent retrieval.
No body section is required. Three headings carry **conventional** (not mandatory)
meaning and SHOULD be used when applicable:

| Heading | Purpose |
|---|---|
| `# Schema` | Structured description of an asset's columns/fields. |
| `# Examples` | Concrete usage examples, often fenced code blocks. |
| `# Citations` | External sources backing claims in the body — see [Citations](#citations). |

The real bundles add their own conventional headings beyond the spec's three — `# Common query patterns`
(all three sample bundles), `# Joins` (spec's own Appendix A example), `# Overview`
and `# Metrics` (GA4's `events_.md`). None of these are spec-defined; they're
producer conventions that happened to be useful. Feel free to add your own — the
spec's non-goal list explicitly disclaims "defining a fixed taxonomy of concept
types" or body sections.

## Expressing schemas and foreign keys in prose

This is the part worth studying closely, because the real bundles are **not**
consistent with each other on `# Schema` formatting — the spec only mandates the
heading, not a table shape. Three real styles observed in the repo:

**Markdown table** (`tables/blocks.md`, crypto_bitcoin):

```markdown
# Schema

| Field | Type |
| --- | --- |
| hash | hex_string |
| number | bigint |
| transaction_count | bigint |
```

**Flat bullet list with inline type** (`tables/outputs.md`, crypto_bitcoin):

```markdown
# Schema

- `transaction_hash`: The hash of the transaction this output belongs to.
- `value`: The value of the output in satoshis.
```

**Nested bullets for RECORD/nested fields** (`tables/transactions.md`, crypto_bitcoin,
and GA4's `events_.md`):

```markdown
# Schema
- `inputs` RECORD REPEATED: Transaction inputs
  - `spent_transaction_hash` STRING: The hash of the transaction which contains the output that this input spends
  - `spent_output_index` INTEGER: The index of the output this input spends
```

Pick one style per bundle and stay consistent within it — the inconsistency across
the *sample* bundles is a byproduct of independent LLM-generated runs, not a
recommendation to mix styles inside one bundle.

**Foreign keys are markdown links plus a sentence, not a keyword.** There is no
`FOREIGN KEY` frontmatter field or body syntax. The producer states the join
explicitly in prose, with a link to the referenced concept. Verbatim from the repo:

```markdown
This table, part of the public [crypto_bitcoin](../datasets/crypto_bitcoin.md) dataset,
contains detailed information about every input used in Bitcoin transactions. […]
This table can be joined with the [transactions](transactions.md) table on
`transaction_hash` and [outputs](outputs.md) to reconstruct the full transaction graph.
```

and, inside a `# Schema` field description itself:

```markdown
| Column        | Type      | Description                              |
|---------------|-----------|-------------------------------------------|
| `customer_id` | STRING    | Foreign key into [customers](/tables/customers.md). |
```

Both placements are legitimate — the join key can live in the surrounding prose or
inline in a schema row's description column. An agent reading either gets the join
column name **and** the reason to use it in the same sentence it gets the link, which
is strictly more useful than a bare `REFERENCES customers(id)` constraint. The
tradeoff: there's no referential-integrity enforcement, and nothing stops the prose
from being wrong or stale — see `references/git-workflow-for-knowledge.md` for review
discipline that catches this in PRs.

## Cross-linking

Two link forms, both standard markdown:

**Absolute (bundle-relative)** — begins with `/`, resolved against the bundle root.
**Recommended** because it survives the linked document being moved within its own
subdirectory.

```markdown
See the [customers table](/tables/customers.md) for the join key.
```

**Relative** — standard relative path.

```markdown
See the [neighboring concept](./other.md).
```

**Link semantics:** a link from A to B asserts *a* relationship; the specific kind
(parent/child, references, joins-with, depends-on) is conveyed by the surrounding
prose, not the link syntax itself. A consumer building a graph view (like the
bundled Cytoscape.js visualizer) treats every link as one directed, untyped edge.

**Broken links are not malformed.** Consumers MUST tolerate a link whose target
doesn't exist in the bundle — it may simply be knowledge nobody has written yet. Do
not build a validator that hard-fails a bundle for a dangling link (see
[Conformance](#conformance--the-three-hard-rules) below); warn instead.

**Cross-bundle links are not specified.** OKF v0.1 defines link resolution only
*within* one bundle (absolute = bundle-relative, not filesystem- or repo-relative).
If your agent needs to traverse multiple bundles (e.g. a `ga4` bundle plus an internal
`playbooks` bundle) there is no spec-defined syntax for "concept X in bundle Y" —
you'll need your own convention (a URI scheme, a bundle-name prefix, or resolving via
your retrieval layer instead of the markdown itself). Flag this explicitly if you
build multi-bundle tooling; don't assume the spec covers it.

## Index files

`index.md` MAY appear in any directory, including bundle root, for **progressive
disclosure** — letting an agent or human see what's available one level at a time
instead of loading the whole bundle. Index files carry **no frontmatter**, with one
exception (see [Versioning](#versioning)). Body format:

```markdown
# Section / Group Heading

* [Title 1](relative-url-1) - short description of item 1
* [Title 2](relative-url-2) - short description of item 2

# Another Section

* [Subdirectory](subdir/) - short description of the subdirectory
```

Entries SHOULD reuse the linked concept's frontmatter `description`. Producers MAY
generate `index.md` automatically; consumers MAY synthesize one on the fly if none
exists.

**How the reference agent actually generates them** (`bundle/index.py`,
`regenerate_indexes()`), since this explains the real index.md files you'll see: it
groups entries **by the `type` frontmatter field** into one section per type (heading
= the literal `type` string, e.g. `# BigQuery Table`), alphabetizes sections by type
name and entries within a section by title, and gives subdirectories their own
`# Subdirectories` section. When a directory's own description is needed for its
*parent's* index entry, it reuses the single child's description if there's exactly
one entry, otherwise it calls Gemini (`synthesize_description`, same
`gemini-flash-latest` default model) to write a one-line summary of the directory's
contents. This is why real generated `index.md` files group by type rather than by
curated topic — it's a mechanical fold over frontmatter, not hand-curated.

## Log files

`log.md` MAY appear at any level to record that scope's change history — a flat list
of date-grouped entries, newest first:

```markdown
# Directory Update Log

## 2026-05-22
* **Update**: Added new BigQuery table reference for [Customer Metrics](/tables/customer-metrics.md).
* **Creation**: Established the [Dataplex Playbook](/playbooks/dataplex.md).

## 2026-05-15
* **Initialization**: Created foundational directory structure.
* **Update**: Added progressive-disclosure guidelines to the root [index](/index.md).
```

Date headings **MUST** use ISO 8601 `YYYY-MM-DD`. The leading bold word
(`**Update**`, `**Creation**`, `**Deprecation**`, …) is a convention, not a
requirement — the log body is otherwise free prose. None of the three sample bundles
in the repo actually ship a `log.md` — treat this section as spec guidance to adopt
yourself, not a pattern you can copy from a live example.

## Citations

When body prose makes a claim sourced from external material, list it under a
trailing `# Citations` heading. The spec shows a numbered format:

```markdown
# Citations

[1] [BigQuery public dataset announcement](https://cloud.google.com/blog/products/data-analytics/...)
[2] [Internal data quality runbook](https://wiki.acme.internal/data/quality)
```

**In practice the sample bundles are inconsistent here too** — some concept files use
the numbered `[1] [Title](url)` form (`datasets/crypto_bitcoin.md`, `tables/inputs.md`),
others use a bare bullet list (`tables/blocks.md`: `- https://github.com/blockchain-etl/bitcoin-etl`).
Both parse fine as markdown and both satisfy "list sources under `# Citations`" — the
spec doesn't mandate numbering. Citation links MAY be absolute URLs, bundle-relative
paths, or paths into a `references/` subdirectory that mirrors external material as
first-class OKF concepts (exactly what the GA4 bundle's `references/joins/` and
`references/metrics/` subdirectories do — see the full example below).

## Conformance — the three hard rules

Per §9, a bundle is conformant with OKF v0.1 if and only if:

1. Every non-reserved `.md` file contains a parseable YAML frontmatter block.
2. Every frontmatter block has a non-empty `type` field.
3. Every reserved filename (`index.md`, `log.md`) follows the structure in the
   respective sections above, when present.

**Everything else is soft guidance.** The spec is explicit that consumers MUST NOT
reject a bundle over: missing optional frontmatter fields, unknown `type` values,
unknown extra frontmatter keys, broken cross-links, or missing `index.md` files. This
permissiveness is deliberate — OKF is meant to stay useful as bundles grow, get
refactored, and are partially machine-generated. Build your own linters to this bar;
see `scripts/validate_okf_bundle.py` (repo root of this skill) for a working
implementation of exactly these three rules plus opt-in warnings for the softer
recommendations.

## Versioning

OKF itself versions as `<major>.<minor>`. A **minor** bump adds backward-compatible
optionals (new optional fields, new conventional headings); a **major** bump may
break things (renaming required fields, changing reserved filenames). Current: **0.1**.

A bundle MAY declare the OKF version it targets via `okf_version: "0.1"` in a
**bundle-root** `index.md` frontmatter block — the *only* place frontmatter is
permitted in an `index.md` anywhere in the hierarchy. Consumers that don't recognize
the declared version SHOULD attempt best-effort consumption rather than refusing the
bundle outright.

**None of the three sample bundles in the repo actually set `okf_version`** — their
root `index.md` files have no frontmatter at all (verified: `okf/bundles/crypto_bitcoin/index.md`
starts directly with `# Subdirectories`, no `---` block). Don't build consumer
tooling that assumes this field is present; treat its absence as the common case, not
an error.

## A full real bundle, reproduced verbatim

Everything below is copied as-is from `okf/bundles/crypto_bitcoin/` in
`GoogleCloudPlatform/knowledge-catalog` (Apache-2.0), fetched 2026-07-18. This is the
sample the repo's own docs describe as exercising "cross-table foreign-key
relationships in prose" — it's the best real illustration of the whole format working
together: a dataset concept, four table concepts, auto-generated indexes, and the FK
links from the section above in their original context.

**Directory layout actually on disk:**

```
okf/bundles/crypto_bitcoin/
├── index.md
├── viz.html                        # generated by `reference-agent visualize`, not hand-written
├── datasets/
│   ├── index.md
│   └── crypto_bitcoin.md
└── tables/
    ├── index.md
    ├── blocks.md
    ├── inputs.md
    ├── outputs.md
    └── transactions.md
```

**`index.md`** (bundle root — no frontmatter, per §6):

```markdown
# Subdirectories

* [datasets](datasets/index.md) - This BigQuery public dataset contains a complete history of the Bitcoin blockchain and updates every 10 minutes.
* [tables](tables/index.md) - This directory contains BigQuery table details for Bitcoin blocks, transactions, inputs, and outputs.
```

**`datasets/crypto_bitcoin.md`** — a dataset-level concept, `resource`-bound, linking
down into its four tables:

```markdown
---
type: BigQuery Dataset
resource: https://bigquery.googleapis.com/v2/projects/bigquery-public-data/datasets/crypto_bitcoin
title: Cryptocurrency Bitcoin
description: This BigQuery public dataset contains a complete history of the Bitcoin
  blockchain and updates every 10 minutes.
tags:
- cryptocurrency
- bitcoin
- blockchain
- public data
- gcp
- data-analytics
timestamp: '2026-05-28T22:44:47+00:00'
---

The `crypto_bitcoin` dataset provides a comprehensive and up-to-date record of the entire Bitcoin blockchain. It includes detailed information about [blocks](../tables/blocks.md), [transactions](../tables/transactions.md), transaction [inputs](../tables/inputs.md), and [outputs](../tables/outputs.md). This dataset is part of the BigQuery Public Datasets program, making it freely accessible for analysis and research into Bitcoin's operations, economics, and historical trends.

# Schema

This dataset contains the following tables, providing a complete history of the Bitcoin blockchain:

*   [blocks](../tables/blocks.md)
*   [inputs](../tables/inputs.md)
*   [outputs](../tables/outputs.md)
*   [transactions](../tables/transactions.md)

# Common query patterns

```sql
-- Count the total number of blocks in the Bitcoin blockchain
SELECT
    COUNT(*)
FROM
    `bigquery-public-data.crypto_bitcoin.blocks`;
```

# Citations

[1] [BigQuery Public Dataset: crypto_bitcoin](https://bigquery.googleapis.com/v2/projects/bigquery-public-data/datasets/crypto_bitcoin)
[2] [Bitcoin in BigQuery: blockchain analytics on public data](https://cloud.google.com/blog/products/gcp/bitcoin-in-bigquery-blockchain-analytics-on-public-data)
```

**`tables/transactions.md`** — the richest FK example; note the nested-RECORD schema
style and three separate FK mentions (to the dataset, to `blocks`, to `inputs`/`outputs`):

```markdown
---
type: BigQuery Table
resource: https://bigquery.googleapis.com/v2/projects/bigquery-public-data/datasets/crypto_bitcoin/tables/transactions
title: Bitcoin Transactions
description: A comprehensive table detailing all transactions on the Bitcoin blockchain.
tags:
- bitcoin
- blockchain
- transactions
- crypto
- public data
- etl
timestamp: '2026-05-28T22:45:04+00:00'
---

The `transactions` table in the [crypto_bitcoin](../datasets/crypto_bitcoin.md) dataset provides a complete record of every transaction ever processed on the Bitcoin blockchain. Each row represents a single transaction, offering granular details such as its hash, size, associated [block](blocks.md) information (hash, number, timestamp), and the total input and output values. Importantly, it includes detailed arrays for both [inputs](inputs.md) and [outputs](outputs.md), each specifying spent transaction details, script information, involved addresses, and values. The grain is one row per transaction, partitioned by `block_timestamp_month`.

# Schema
- `hash` STRING REQUIRED: The hash of this transaction
- `block_hash` STRING REQUIRED: Hash of the block which contains this transaction
- `block_number` INTEGER REQUIRED: Number of the block which contains this transaction
- `input_count` INTEGER: The number of inputs in the transaction
- `output_count` INTEGER: The number of outputs in the transaction
- `fee` NUMERIC: The fee paid by this transaction
- `inputs` RECORD REPEATED: Transaction inputs
  - `index` INTEGER REQUIRED: 0-indexed number of an input within a transaction
  - `spent_transaction_hash` STRING: The hash of the transaction which contains the output that this input spends
  - `spent_output_index` INTEGER: The index of the output this input spends
  - `value` NUMERIC: The value in base currency attached to the spent output
- `outputs` RECORD REPEATED: Transaction outputs
  - `index` INTEGER REQUIRED: 0-indexed number of an output within a transaction
  - `addresses` STRING REPEATED: Addresses which own this output
  - `value` NUMERIC: The value in base currency attached to this output

# Common query patterns
```sql
-- Find transactions involving a specific address as an output
SELECT
    t.hash AS transaction_hash,
    t.block_timestamp
FROM
    `bigquery-public-data.crypto_bitcoin.transactions` AS t,
    UNNEST(t.outputs) AS output
WHERE
    '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa' IN UNNEST(output.addresses)
LIMIT 10;
```

# Citations
[1] [Bitcoin Transactions](https://bigquery.googleapis.com/v2/projects/bigquery-public-data/datasets/crypto_bitcoin/tables/transactions)
[2] [Bitcoin ETL](https://github.com/blockchain-etl/bitcoin-etl)
[3] [Bitcoin in BigQuery: blockchain analytics on public data](https://cloud.google.com/blog/products/gcp/bitcoin-in-bigquery-blockchain-analytics-on-public-data)
```

*(Schema field lists above are trimmed from the full ~20-field originals for length —
the trim is marked by omission, not altered content. Fetch the raw files yourself for
the complete field lists: `https://raw.githubusercontent.com/GoogleCloudPlatform/knowledge-catalog/main/okf/bundles/crypto_bitcoin/tables/transactions.md`.)*

**`tables/inputs.md`** — shows the third FK style (a "can be joined with X and Y"
sentence naming two other tables at once):

```markdown
---
type: BigQuery Table
resource: https://bigquery.googleapis.com/v2/projects/bigquery-public-data/datasets/crypto_bitcoin/tables/inputs
title: Bitcoin Transaction Inputs
description: Details about transaction inputs on the Bitcoin blockchain.
tags:
- bitcoin
- blockchain
- cryptocurrency
- transactions
- inputs
- etl
timestamp: '2026-05-28T22:44:24+00:00'
---

This table, part of the public [crypto_bitcoin](../datasets/crypto_bitcoin.md) dataset, contains detailed information about every input used in Bitcoin transactions. Each row represents a single transaction input, which typically references an unspent output from a previous transaction. It records where the coins originated (`spent_transaction_hash` and `spent_output_index`) and the associated `value` transferred. This table can be joined with the [transactions](transactions.md) table on `transaction_hash` and [outputs](outputs.md) to reconstruct the full transaction graph.

# Schema

*   `transaction_hash`: STRING
*   `spent_transaction_hash`: STRING
*   `spent_output_index`: INTEGER
*   `value`: NUMERIC

# Citations

[1] [BigQuery Table: inputs](https://bigquery.googleapis.com/v2/projects/bigquery-public-data/datasets/crypto_bitcoin/tables/inputs)
[2] [blockchain-etl/bitcoin-etl](https://github.com/blockchain-etl/bitcoin-etl)
```

**`tables/index.md`** (auto-generated — note the single `# BigQuery Table` section,
since every entry here shares that `type`):

```markdown
# BigQuery Table

* [Bitcoin Blocks Table](blocks.md) - Details about the Bitcoin Blocks BigQuery table, including its schema.
* [Bitcoin Transaction Inputs](inputs.md) - Details about transaction inputs on the Bitcoin blockchain.
* [Bitcoin Transactions](transactions.md) - A comprehensive table detailing all transactions on the Bitcoin blockchain.
* [Outputs](outputs.md) - Outputs from all transactions in the Bitcoin blockchain.
```

Browse the rest yourself (`blocks.md`, `outputs.md`, `datasets/index.md`, and the
generated `viz.html`) at
[`github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf/bundles/crypto_bitcoin`](https://github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf/bundles/crypto_bitcoin).
The recipe that produced this exact bundle — seed URLs and the precise `enrich`
invocation — is [`okf/samples/crypto_bitcoin/README.md`](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/samples/crypto_bitcoin/README.md).
