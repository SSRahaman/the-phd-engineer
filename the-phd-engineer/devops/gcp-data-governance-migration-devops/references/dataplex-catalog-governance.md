# Dataplex Universal Catalog / Knowledge Catalog — lakes, zones, assets, entries, aspects, governance

Verified 2026-07-18 against `docs.cloud.google.com/dataplex`, `cloud.google.com/dataplex/docs/iam-roles`,
and the installed `gcloud` SDK (575.0.0, core 2026.06.26) via `--help`.

## Contents

1. [The rename, precisely](#the-rename-precisely)
2. [Lakes, zones, assets](#lakes-zones-assets)
3. [Entries and aspects](#entries-and-aspects)
4. [Business glossary](#business-glossary)
5. [Data mesh: domains and data products](#data-mesh-domains-and-data-products)
6. [IAM roles — full table](#iam-roles--full-table)
7. [Terraform resources](#terraform-resources)
8. [GenAI policy-as-code governance agent](#genai-policy-as-code-governance-agent)
9. [Gotchas](#gotchas)

## The rename, precisely

Two renames happened in the same doc set; keep them straight:

- **"Dataplex Universal Catalog" → "Knowledge Catalog"**, effective **April 10,
  2026**. Google's framing: "To better reflect the vision of unifying data
  governance with generative AI capabilities, Dataplex Universal Catalog is now
  Knowledge Catalog." The product page is literally titled *"Knowledge Catalog
  (formerly Dataplex)."* Knowledge Catalog is now marketed as "a Gemini-powered
  data catalog that provides universal business context and governance for your
  entire data estate," building a "context graph that grounds AI agents in
  enterprise truth."
- **What did NOT change**: "The API, client library, CLI, and IAM names remain
  unchanged." Concretely — `dataplex.googleapis.com`, `gcloud dataplex ...`,
  every `google_dataplex_*` Terraform resource, and every `roles/dataplex.*`
  IAM role. This skill (and its commands) use "Dataplex" throughout because
  that's what your code, IaC, and terminal actually say. Say "Knowledge
  Catalog" when writing docs or talking to stakeholders; say "Dataplex" when
  writing `gcloud`/Terraform/YAML.
- **Old Data Catalog (the pre-2021 standalone product) is being shut down, not
  merged politely.** Full deprecation timeline, all confirmed from the official
  deprecations page:

  | Feature | Deprecated | Shutdown | Replacement |
  |---|---|---|---|
  | Data Catalog (standalone) | Feb 3, 2025 | **June 1, 2026** (phased — already begun) | Knowledge Catalog. See `/dataplex/docs/transition-to-dataplex-catalog`. |
  | Business Glossary *on Data Catalog* | May 19, 2025 | **June 1, 2026** | Business glossary on Knowledge Catalog (below). |
  | Ingestion of catalog entities into Data Catalog | Feb 3, 2025 | Sept 30, 2025 (already passed) | n/a — stopped functioning. |
  | Attribute Store | Feb 18, 2025 | **Feb 18, 2026** (already passed) | Aspect types + aspects. |

  If you inherit an environment still calling `datacatalog.googleapis.com`
  directly or referencing Attribute Store, treat it as an active incident, not
  a backlog item — as of this skill's verification date those shutdowns have
  already started or completed. Aspect types are the successor to Data
  Catalog's tag templates; aspects are the successor to tags; entries carry
  over conceptually unchanged.

## Lakes, zones, assets

A **lake** is the top-level container — it most commonly maps to a data-mesh
domain or a line of business. A **zone** inside a lake groups data by quality
level (`RAW` = as-landed/unvalidated, `CURATED` = validated/production-ready).
An **asset** is a pointer to the actual storage: a BigQuery dataset or a GCS
bucket. Lake/zone IDs become part of generated database/dataset names when
publishing metadata to Hive Metastore or BigQuery, so they're constrained:
lowercase letters/numbers/hyphens, start with a letter, end with a letter or
number, 1–63 characters, unique within project+location (lakes) or across the
whole project (zones).

```bash
gcloud dataplex lakes create sales-lake --location=us-central1 \
  --display-name="Sales domain" \
  --metastore-service=projects/$PROJECT_ID/locations/us-central1/services/sales-hms

gcloud dataplex zones create raw-zone --lake=sales-lake --location=us-central1 \
  --resource-location-type=SINGLE_REGION --type=RAW \
  --discovery-enabled --discovery-schedule="0 * * * *" \
  --discovery-include-patterns="raw/**"

gcloud dataplex zones create curated-zone --lake=sales-lake --location=us-central1 \
  --resource-location-type=SINGLE_REGION --type=CURATED --discovery-enabled

gcloud dataplex assets create orders-raw --lake=sales-lake --zone=raw-zone \
  --location=us-central1 --display-name="Orders (raw)" \
  --resource-type=STORAGE_BUCKET --resource-name=projects/$PROJECT_ID/buckets/orders-raw \
  --discovery-enabled

gcloud dataplex assets create orders-curated --lake=sales-lake --zone=curated-zone \
  --location=us-central1 --resource-type=BIGQUERY_DATASET \
  --resource-name=projects/$PROJECT_ID/datasets/orders --discovery-enabled
```

`--metastore-service` attaches a Dataproc Metastore instance so Spark/Hive jobs
can resolve lake tables through a shared metastore — omit it for a
BigQuery-only lake. `--resource-type` is `STORAGE_BUCKET` or `BIGQUERY_DATASET`
— an asset is 1:1 with exactly one bucket or dataset; you don't attach multiple
buckets to one asset. Discovery (the `--discovery-*` flags) is what turns raw
files/tables into catalog **entries** automatically; without
`--discovery-enabled` nothing gets cataloged from that asset. CSV/JSON discovery
flags (`--csv-header-rows`, `--csv-delimiter`, `--json-disable-type-inference`,
etc.) matter when an asset is a GCS bucket of flat files rather than a BigQuery
dataset. All of the above were verified against the installed `gcloud` SDK via
`--help`; `gcloud dataplex zones update` / `assets update` / `... delete`
mirror the same flag shapes.

## Entries and aspects

An **entry** represents one data asset (a table, a fileset, a model — anything
catalogable) inside an **entry group**, a logical container. An **aspect
type** is a schema — the successor to Data Catalog's tag templates — and an
**aspect** is a typed instance of that schema attached to an entry, the
successor to a Data Catalog tag. The distinction that matters operationally:
aspect types enforce real types (`enum`, `bool`, `datetime`, not just free
text), which is what makes catalog metadata something an LLM agent can query
deterministically instead of pattern-matching table names.

```bash
# 1. Define the schema (an aspect type) from a metadata template file
cat > product-spec-template.json <<'EOF'
{
  "recordFields": [
    {"name": "product_tier", "type": "ENUM", "enumValues": [
      {"name": "GOLD_CRITICAL"}, {"name": "SILVER_STANDARD"}, {"name": "BRONZE_ADHOC"}]},
    {"name": "data_domain", "type": "STRING"},
    {"name": "is_certified", "type": "BOOL"}
  ]
}
EOF

gcloud dataplex aspect-types create official-data-product-spec \
  --location=us-central1 --metadata-template-file-name=product-spec-template.json \
  --display-name="Official data product spec" --data-classification=SENSITIVE

# 2. Group entries logically (mirrors zones, but for catalog-only, non-Dataplex-managed sources)
gcloud dataplex entry-groups create finance-systems --location=us-central1 \
  --display-name="Finance source systems"

# 3. Create/attach an entry (e.g. cataloging an asset outside a lake, or a custom source)
gcloud dataplex entries create quarterly_revenue \
  --location=us-central1 --entry-group=finance-systems \
  --entry-type=projects/$PROJECT_ID/locations/us-central1/entryTypes/generic-table \
  --aspects=aspects.yaml

# 4. Attach/update an aspect on an existing entry
gcloud dataplex entries update quarterly_revenue \
  --location=us-central1 --entry-group=finance-systems \
  --aspects=aspects.yaml --update-mask=aspects
```

`--aspects` takes a YAML/JSON file keyed by aspect-type path, e.g.:

```yaml
projects/PROJECT_ID/locations/us-central1/aspectTypes/official-data-product-spec:
  data:
    product_tier: GOLD_CRITICAL
    data_domain: finance
    is_certified: true
```

Assets discovered automatically inside a lake/zone already have entries
created for you — `entries create` is for entries Dataplex didn't discover on
its own (an external system, a custom/non-GCP source, or a logical grouping
that doesn't map to one physical asset). `entry-types` (a separate command
group) defines what *kind* of thing an entry is (table, fileset, model) and
which aspect types are valid on it — `entryTypeOwner` manages entry types,
`entryTypeUser` uses an existing entry type to create entries. Full-text
catalog search (console, or the `SearchEntries` API/`google_dataplex_...`
provider data sources) matches on aspect field values, entry names, and
descriptions — this is what replaces Data Catalog's tag-based search.

For bulk metadata ingestion from a non-GCP or non-auto-discovered source, use
`gcloud dataplex metadata-jobs` (import/export entry groups at scale) rather
than scripting thousands of individual `entries create` calls —
`entryGroupImporter`/`entryGroupExporter` IAM roles gate this path
specifically.

## Business glossary

A **glossary** is a collection of **categories** and **terms** — the
standardized business vocabulary layer that reduces "which column is actually
`revenue`" ambiguity. As of June 2025 glossaries on Knowledge Catalog are GA;
the old Data Catalog taxonomy-based glossary is dead (table above).

```bash
gcloud dataplex glossaries create finance-glossary --location=us-central1 \
  --display-name="Finance glossary" --description="Canonical finance terms"

gcloud dataplex glossaries categories create revenue-metrics \
  --glossary=finance-glossary --location=us-central1 \
  --parent="projects/$PROJECT_ID/locations/us-central1/glossaries/finance-glossary" \
  --display-name="Revenue metrics"

gcloud dataplex glossaries terms create arr \
  --glossary=finance-glossary --location=us-central1 \
  --parent="projects/$PROJECT_ID/locations/us-central1/glossaries/finance-glossary/categories/revenue-metrics" \
  --display-name="ARR" --description="Annual recurring revenue, computed as ..."
```

`--parent` on both `categories create` and `terms create` is what nests a term
under a category (or a category under another category) — pass the glossary's
own path to create a top-level category. Link a term to a specific table or
column through the entry's linked-resources UI/API so a business user
searching "ARR" finds the columns that implement it. If you're migrating off
Data Catalog taxonomies, `/dataplex/docs/migrate-glossaries` (automatic) and
`/dataplex/docs/migrate-glossaries-manual` (manual) are the two documented
paths — do this before June 1, 2026 makes it moot.

## Data mesh: domains and data products

Knowledge Catalog has first-class data-mesh primitives beyond lake-as-domain:
**data domains** (organizational ownership boundaries with their own IAM,
`dataDomainAdmin`/`Editor`/`Viewer`/`EntryReader` roles) and **data products**
(curated, contract-bearing bundles of BigQuery tables/views/datasets/models
for consumption, gated by `dataProductsAdmin`/`Editor`/`Viewer`/`Consumer`
roles — `Consumer` is deliberately the most restricted, read-only role,
intended for people who consume a product without seeing the underlying
domain's full catalog). This is newer and less universally documented than
lakes/zones — treat data products as the mesh's "public API" layer sitting on
top of zones/assets, not a replacement for them. See
`/dataplex/docs/create-data-products` for the current console/API workflow;
one capability in that flow (Gemini-generated documentation and sample
queries from data insights) is explicitly marked **Pre-GA** as of
verification.

## IAM roles — full table

Grant the narrowest role that covers the job. Catalog access and data-scan
access are deliberately split so a data steward doesn't need scan-admin rights
just to edit a glossary, and vice versa.

| Role | Grants |
|---|---|
| `roles/dataplex.admin` | Full access to Dataplex resources, **except** catalog resources (entries, entry groups) |
| `roles/dataplex.editor` | Write access, except catalog resources and glossaries |
| `roles/dataplex.viewer` | Read access, except catalog resources and glossaries |
| `roles/dataplex.developer` | Run data analytics workloads in a lake |
| `roles/dataplex.dataScanAdmin` | Full access to DataScan resources |
| `roles/dataplex.dataScanEditor` | Write access to DataScan resources |
| `roles/dataplex.dataScanViewer` | Read DataScan resources, **excluding results** |
| `roles/dataplex.dataScanDataViewer` | Read DataScan resources, **including results** |
| `roles/dataplex.dataScanCreator` | Create new DataScan resources only |
| `roles/dataplex.catalogAdmin` | Full access to entries, entry groups, glossaries; can set IAM policy |
| `roles/dataplex.catalogEditor` | Write catalog resources; cannot set IAM policy |
| `roles/dataplex.catalogViewer` | Read catalog resources; can view IAM policy |
| `roles/dataplex.metadataReader` | Read-only metadata within table/fileset entities and partitions |
| `roles/dataplex.metadataWriter` | Read/write metadata within table/fileset entities and partitions |
| `roles/dataplex.entryGroupOwner` | Owns an entry group and the entries in it |
| `roles/dataplex.entryOwner` | Owns metadata entries and entry links |
| `roles/dataplex.entryTypeOwner` | Create/manage entry types (not entries themselves) |
| `roles/dataplex.entryTypeUser` | Use an entry type to create/modify entries |
| `roles/dataplex.aspectTypeOwner` | Create/manage aspect types (not entries themselves) |
| `roles/dataplex.aspectTypeUser` | Use an aspect type to create/modify entries with that aspect |
| `roles/dataplex.entryGroupImporter` / `entryGroupExporter` | Bulk metadata-job import/export for an entry group |
| `roles/dataplex.dataOwner` / `dataReader` / `dataWriter` | Owner/read/write on the **underlying data** — grant only on Lake, Zone, or Asset |
| `roles/dataplex.taxonomyAdmin` / `taxonomyViewer` | Full/read access to DataTaxonomy and DataAttribute resources |
| `roles/dataplex.bindingAdmin` | Full access to DataAttribute Binding resources |
| `roles/dataplex.dataProductsAdmin` / `Editor` / `Viewer` / `Consumer` | Full/write/read/restricted-consumer access to Data Products |
| `roles/dataplex.dataDomainAdmin` / `Editor` / `Viewer` / `EntryReader` | Manage / edit / view a Data Domain and its bindings; discover its entries |
| `roles/dataplex.encryptionAdmin` | Manage CMEK encryption configurations |
| `roles/dataplex.metadataFeedOwner` / `Viewer` | Create/manage or read Metadata Feeds |
| `roles/dataplex.metadataJobOwner` / `Viewer` | Create/manage or read Metadata Jobs (bulk import/export) |
| `roles/dataplex.securityAdmin` | Configure ResourceAccess/DataAccess specs on Data Attributes |
| `roles/dataplex.workflowAdmin` / `workflowApprover` / `changeRequestOwner` | Approval-workflow administration for governed Change Requests |

For BigQuery-specific data quality/profiling billing separation, filter Cloud
Billing reports by the `goog-dataplex-workload-type` label
(`DATA_QUALITY`/`DATA_PROFILE`) — Dataplex premium processing bills in
DCU-hours (~$0.089/DCU-hour as of verification) plus catalog metadata storage
(~$0.0027/GiB-hour, roughly $2/GiB-month); re-check current rates on the
Knowledge Catalog pricing page before quoting a number to a customer.

## Terraform resources

The `hashicorp/google` provider exposes the same surface 1:1 with the API
(unaffected by the console rename):

```hcl
resource "google_dataplex_lake" "sales" {
  name     = "sales-lake"
  location = "us-central1"
  project  = var.project_id
}

resource "google_dataplex_zone" "raw" {
  name     = "raw-zone"
  lake     = google_dataplex_lake.sales.name
  location = "us-central1"
  project  = var.project_id
  type     = "RAW"
  discovery_spec { enabled = true }
  resource_spec  { location_type = "SINGLE_REGION" }
}

resource "google_dataplex_asset" "orders_curated" {
  name     = "orders-curated"
  lake     = google_dataplex_lake.sales.name
  zone     = google_dataplex_zone.raw.name
  location = "us-central1"
  project  = var.project_id
  discovery_spec { enabled = true }
  resource_spec {
    name = "projects/${var.project_id}/datasets/orders"
    type = "BIGQUERY_DATASET"
  }
}

resource "google_dataplex_datascan" "dq_orders" {
  data_scan_id = "dq-orders"
  location     = "us-central1"
  project      = var.project_id
  data { resource = "//bigquery.googleapis.com/projects/${var.project_id}/datasets/orders/tables/orders" }
  execution_spec { trigger { schedule { cron = "0 3 * * *" } } }
  data_quality_spec {
    rules {
      column     = "order_id"
      dimension  = "UNIQUENESS"
      uniqueness_expectation {}
      threshold  = 1.0
    }
  }
}
```

`google_dataplex_entry_group`, `google_dataplex_entry_type`,
`google_dataplex_aspect_type`, and `google_dataplex_glossary` /
`google_dataplex_glossary_category` / `google_dataplex_glossary_term` round out
the catalog side — check the current `hashicorp/google` provider docs for
exact argument names before use, since new Dataplex resources (data products,
data domains) land in the provider on a lag behind the API.

## GenAI policy-as-code governance agent

The pattern documented in Google's own two-part governance codelab
(`governance-context-part1`/`part2`) and mirrored in `dataplex-labs`'s
policy-as-code lab: instead of writing imperative access-control code, you
**describe governance as data** (aspect types + aspects) and let an agent
reason over it.

1. **Define a typed governance aspect** (as in the entries/aspects section
   above) — e.g. `official-data-product-spec` with an enum `product_tier`
   (`GOLD_CRITICAL`/`SILVER_STANDARD`/`BRONZE_ADHOC`) and a boolean
   `is_certified`. This is the schema an agent will trust.
2. **Tag entries** with that aspect via `gcloud dataplex entries update
   ... --aspects=...` — production tables get `GOLD_CRITICAL` +
   `is_certified: true`; sandbox/dev tables get `BRONZE_ADHOC` +
   `is_certified: false`.
3. **Write the policy as a prompt, not code** — a `GEMINI.md` (or equivalent
   system-prompt file for your agent framework) that states the routing rule
   in natural language: *"For requests needing 'finalized, trustworthy' data,
   only use tables tagged `GOLD_CRITICAL` and `is_certified: true`."* Scope the
   agent to one project explicitly (`projectid:${PROJECT_ID}`) — without that,
   an agent with broad catalog-search credentials will search every project it
   can see, including ones you didn't intend it to touch.
4. **Force a two-phase lookup**: the agent must first resolve the aspect-type
   definition, then query the catalog for entries matching it — never let it
   guess a table's trust level from its name. This is what "deterministic AI
   using metadata" buys you over letting a model free-associate table names.
5. **Production deployment**: expose catalog search to the agent through the
   catalog's search API or a Dataplex-backed MCP tool (the second codelab
   deploys this as a Cloud Run-hosted MCP server) rather than raw BigQuery
   access, so the aspect-based policy is actually in the agent's only path to
   data — an agent with direct `bigquery.tables.getData` on everything can
   bypass the aspect check entirely regardless of how good the prompt is. IAM
   is still the enforcement boundary; the aspect/prompt layer is what makes the
   agent *choose* correctly within whatever IAM already allows.

## Gotchas

- **`roles/dataplex.admin` does not include catalog access.** It explicitly
  excludes entries/entry groups — a common surprise when someone expects "admin"
  to mean everything. Pair it with `catalogAdmin` if both are genuinely needed.
- **Zone/lake IDs feed into generated Hive/BigQuery names.** Renaming a lake or
  zone isn't just cosmetic — it can break downstream Hive Metastore/BigQuery
  dataset name expectations. Plan IDs like you'd plan a public API.
  `--metastore-service` requires a Dataproc Metastore instance to already exist
  in the same region; Dataplex won't create one for you.
- **Discovery must be explicitly enabled per zone/asset.** A freshly created
  asset with `--discovery-enabled` omitted sits there uncataloged until you
  update it — a frequent "why isn't my table showing up in search" cause.
- **`entries create` is for what Dataplex didn't already discover.** Don't
  hand-create entries for assets living inside a lake/zone with discovery
  on — you'll get duplicates fighting the auto-discovered entry.
- **The old Data Catalog API is mid-shutdown, not "still fine for now."** See
  the deprecation table above — June 1, 2026 has already passed as of this
  skill's verification date.
