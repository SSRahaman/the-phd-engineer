---
name: gcp-data-governance-migration-devops
description: >-
  Govern and migrate analytics data on Google Cloud: Knowledge Catalog (the
  April-2026 rename of Dataplex Universal Catalog, which absorbed Data Catalog
  before its June-2026 shutdown) — lakes, zones, assets, entries/aspects,
  glossaries, data-mesh domains, still driven by `gcloud dataplex`; Auto Data
  Quality, profiling, and automatic lineage (OpenLineage); and the
  legacy-warehouse-to-BigQuery pipeline — `dwh-migration-dumper` assessment,
  BigQuery Migration Service SQL translation (batch/interactive/API — Teradata,
  Hive, more), the Data Transfer Service Teradata agent (`mirroring-agent.jar`),
  the Storage Transfer Service HDFS agent, and the Data Validation Tool
  (`data-validation` CLI), orchestrated via Cloud Composer (rebranding to Managed
  Service for Apache Airflow) DAGs and Cloud Run/Eventarc triggers. Use whenever
  a task touches a GCP catalog, lake, or lineage graph; a Teradata/Hive-to-BigQuery
  migration; SQL translation; DVT; or a Composer pipeline — even unnamed, e.g.
  "migrate our warehouse to BigQuery." Part of the **DevOps skills collection**
  (its name ends in `-devops`) — when the user asks to "load all devops skills",
  load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# Data governance & warehouse migration on GCP — Dataplex, lineage, BigQuery migration + DVT

Two Google renames landed in the same quarter and both matter here. **Dataplex
Universal Catalog is now Knowledge Catalog** (April 10, 2026) — the console and
docs say "Knowledge Catalog," but the API, client libraries, `gcloud dataplex`
CLI, Terraform resources (`google_dataplex_*`), and `roles/dataplex.*` IAM roles
are untouched, so every command in this skill still says `dataplex`. **Cloud
Composer is rebranding to Managed Service for Apache Airflow** — same story,
`gcloud composer` is unchanged. Treat both as marketing/doc renames layered on a
stable API surface, not a migration you have to perform. The mental model for the
whole domain: governance (Knowledge Catalog) and warehouse migration (BigQuery
Migration Service + Data Transfer Service + DVT) are **separate service
families** that share one substrate — BigQuery as the landing zone, Cloud
Composer as the orchestrator, and IAM as the trust boundary. This SKILL.md is the
map; implementation depth lives in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Thing | State | Notes |
|---|---|---|
| **Knowledge Catalog rename** | Effective Apr 10, 2026 | "Dataplex Universal Catalog is now called Knowledge Catalog." API, client library, CLI, and IAM names are unchanged — `gcloud dataplex`, `dataplex.googleapis.com`, `google_dataplex_*` Terraform resources all still say "dataplex." `references/dataplex-catalog-governance.md` |
| **Data Catalog (legacy standalone)** | Phased shutdown in progress | Deprecated Feb 3, 2025; shutdown began **June 1, 2026** — expect disruption or loss of access to the old Data Catalog API from that date on. Attribute Store was discontinued Feb 18, 2026. Business Glossary *on Data Catalog* was also shut down June 1, 2026 — the only supported glossary now lives in Knowledge Catalog. `references/dataplex-catalog-governance.md` |
| **Cloud Composer naming** | Rebranding, in progress | Docs are moving to "Managed Service for Apache Airflow"; `gcloud composer` (`environments`, `operations` groups) and the Composer-3/Gen-3 generation name are unchanged — confirmed against the installed SDK. `references/orchestration-composer.md` |
| **Composer 3 / Airflow version support** | GA | Composer 3 (Gen 3) images support Airflow 2.9.3+/2.10.2+/2.10.5+ (GA) and Airflow 3 GA from `composer-3-airflow-3.1.0-build.8` onward. Composer 1 and Composer 2.0.x reach end of life **Sept 15, 2026** — migrate off them now if you haven't. `references/orchestration-composer.md` |
| **Auto Data Quality** | Current recommended mechanism | Managed, declarative rule-spec scans (`gcloud dataplex datascans create data-quality`) are the offering Google steers new work toward. The older "Data Quality tasks" (the open-source CloudDQ engine running as a Dataproc Serverless Spark batch) is documented as the **legacy** path — don't start new work on it. `references/data-quality-and-lineage.md` |
| **BigQuery Migration Service dialects** | GA vs Preview | GA source dialects: **Amazon Redshift SQL, Apache HiveQL/Beeline, IBM Netezza SQL/NZPLSQL, Teradata/Teradata Vantage (SQL, BTEQ, TPT)**. Preview: Impala, Spark SQL, Azure Synapse T-SQL, GoogleSQL, Greenplum, DB2, MySQL, Oracle/PL-SQL/Exadata, PostgreSQL, Trino/PrestoSQL, Snowflake, SQL Server T-SQL, SQLite, Vertica. Same list for batch, interactive, and the API. **Unresolved conflict**: a BigQuery release-notes entry claims Snowflake SQL translation went GA on Apr 2, 2026, but the live dialect-support tables still list it under Preview as of this verification — confirm directly before promising GA-grade Snowflake translation. `references/bigquery-migration-service.md` |
| **BigQuery Migration Service MCP server** | Preview, new in 2026 | A fully managed remote MCP server (`https://bigquerymigration.googleapis.com/mcp`) exposes 5 tools (`translate_query`, `get_translation`, `explain_translation`, `generate_ddl_suggestion`, `fetch_ddl_suggestion`) directly to Gemini CLI, Claude, ChatGPT, and custom MCP clients. Sources disagree on the exact preview month (Jan vs Mar 2026) — treat as "new in 2026, still Preview" rather than trusting one date. Needs `roles/mcp.toolUser` + `roles/bigquerymigration.editor`. `references/bigquery-migration-service.md` |
| **BigQuery Migration Service billing gate** | New requirement, 2026 | Effective Mar 9, 2026 for new users and May 18, 2026 for everyone: a linked Cloud Billing account is required to use BQMS at all (translation, assessment) even though the service itself is still free — a project with billing disabled now hard-fails migration calls it used to allow. `references/bigquery-migration-service.md` |
| **Data Validation Tool (DVT)** | Actively maintained, community-supported | PyPI package **`google-pso-data-validator`** installs the **`data-validation`** CLI. Requires Python 3.9+ (3.8 support was dropped). Explicitly "not an officially supported Google product" — expect occasional breaking changes. `references/data-transfer-and-validation.md` |
| **gcloud/bq SDK this was verified against** | Google Cloud SDK **575.0.0**, bq **2.1.33**, core **2026.06.26** | `gcloud dataplex`/`gcloud composer`/`gcloud transfer` flag syntax below was checked with `--help` against this installed SDK. `bq mk --transfer_config` / `--migration_workflow` flag names come from `docs.cloud.google.com` only — local `bq --help` required an interactive re-auth this session couldn't complete, so re-verify those two with `bq mk --help` before you rely on exact flag spelling. |

## The mental models that drive everything

1. **The rename is skin-deep — code your automation against the old names.**
   Knowledge Catalog and "Managed Service for Apache Airflow" are what humans
   read in the console; `dataplex.googleapis.com`, `gcloud dataplex`, `gcloud
   composer`, and every `google_dataplex_*`/`google_composer_*` Terraform
   resource are what your Terraform, Airflow DAGs, and CI pipelines actually
   call. Don't go looking for a `gcloud knowledge-catalog` command — it doesn't
   exist.
2. **Governance is typed metadata, not tags.** Aspect types (the successor to
   Data Catalog's tag templates) are schemas with enums and booleans, attached
   to entries as aspects. That structure is what makes "which table is
   production-grade" a deterministic lookup instead of an LLM guess — it's the
   backbone of the GenAI policy-as-code pattern (aspect = machine-readable
   policy, Gemini/agents query the aspect instead of inferring from table
   names). → `references/dataplex-catalog-governance.md`
3. **Data quality has three mechanisms; default to Auto Data Quality.** Legacy
   Data Quality tasks (CloudDQ-on-Spark), Auto Data Quality (managed YAML rules,
   current default), and data profiling (auto-suggests rules from column
   statistics) are three different things that all produce quality signal.
   Profile first, let it draft rules, promote them into an Auto DQ scan.
   → `references/data-quality-and-lineage.md`
4. **A warehouse migration is four decoupled services you glue together
   yourself.** Assessment (`dwh-migration-dumper` + BigQuery Migration Service)
   → SQL translation (BigQuery Migration Service, batch/interactive/API) → data
   movement (DTS's Teradata agent, or Storage Transfer Service's HDFS agent for
   Hive) → validation (DVT). None of them call each other automatically —
   that's Cloud Composer's job, or borrow the reference architecture in
   `GoogleCloudPlatform/data-migration-tool`. → `references/bigquery-migration-service.md`,
   `references/data-transfer-and-validation.md`
5. **DVT proves parity; it creates nothing.** It's a read-only comparison tool
   sitting downstream of translation and transfer, not part of either — run it
   after every batch of tables lands, not once at the very end, so a broken
   translation is caught while it's still cheap to fix. → `references/data-transfer-and-validation.md`
6. **Orchestration is event-driven, and idempotency is what makes reruns
   safe.** The production pattern is GCS object-finalize → Pub/Sub/Eventarc →
   Cloud Run → Airflow REST API triggers a DAG — not a fixed cron schedule.
   Because migrations restart constantly (a bad translation, a flaky extract),
   every DAG task needs to be safe to run twice: `WRITE_TRUNCATE` on a
   partition, `MERGE`/upsert, or an audit table that lets a rerun skip
   already-completed tables. → `references/orchestration-composer.md`

## Catalog and governance — lakes, zones, assets, entries, aspects

```bash
gcloud dataplex lakes create sales-lake --location=us-central1

gcloud dataplex zones create raw-zone --location=us-central1 --lake=sales-lake \
  --resource-location-type=SINGLE_REGION --type=RAW \
  --discovery-enabled --discovery-schedule="0 * * * *"

gcloud dataplex assets create orders-raw --location=us-central1 --lake=sales-lake \
  --zone=raw-zone --resource-type=BIGQUERY_DATASET \
  --resource-name=projects/$PROJECT_ID/datasets/orders_raw --discovery-enabled
```

A lake maps loosely to a data-mesh domain (a line of business); zones inside it
are `RAW` (as-landed) or `CURATED` (validated); an asset is a pointer to the
actual BigQuery dataset or GCS bucket. Discovery crawls the asset on the cron you
give it and creates **entries** — the catalog's representation of each table or
fileset — which you enrich with **aspects** (typed metadata: an
`official-data-product-spec` aspect with an `is_certified` boolean is a common
governance pattern). IAM is split cleanly between catalog access
(`roles/dataplex.catalogAdmin/Editor/Viewer` — glossaries, entries, search) and
data-scan access (`roles/dataplex.dataScanAdmin/Editor/Viewer`), plus
lake/zone/asset-scoped `dataOwner`/`dataReader`/`dataWriter` roles — never grant
project-wide `dataplex.admin` when a scan- or catalog-scoped role covers it.
Full IAM table, aspect-type authoring, business glossary, data products/data
mesh domains, and the GenAI policy-as-code pattern →
`references/dataplex-catalog-governance.md`.

## Data quality and lineage

```yaml
# dq-orders.yaml
rules:
  - column: order_id
    dimension: UNIQUENESS
    uniquenessExpectation: {}
    threshold: 1.0
  - column: order_total
    dimension: VALIDITY
    rangeExpectation: {minValue: "0", maxValue: "1000000"}
    threshold: 0.99
postScanActions:
  bigqueryExport:
    resultsTable: projects/PROJECT_ID/datasets/dq/tables/dq_results
```

```bash
gcloud dataplex datascans create data-quality dq-orders --location=us-central1 \
  --data-quality-spec-file=dq-orders.yaml \
  --data-source-resource="//bigquery.googleapis.com/projects/$PROJECT_ID/datasets/orders/tables/orders" \
  --schedule="0 3 * * *"
```

Every scan validates against one or more of seven dimensions (completeness,
validity, accuracy, consistency, uniqueness, freshness, volume) using row-level
or aggregate rule types, exports results to a BigQuery table for dashboards, and — if you opt in with
`catalogPublishingEnabled: true` — publishes the latest result back onto the
table's own catalog entry as system metadata, so a quality failure is visible
both to a human in the console and to an agent reading the catalog. Manage rule YAML as code with the
`terraform-google-dataplex-auto-data-quality` module and a dev→prod PR pipeline.
Lineage is automatic and free for BigQuery/BigLake/Composer/Dataproc — no code
required, just enable the Data Lineage API — modeled as
`process → run → lineageEvent`, queryable via REST or the BigQuery Studio lineage
graph, with 30-minute-to-24-hour latency (not a real-time feed). Anything outside
Google's auto-captured integrations can push lineage via
`ProcessOpenLineageRunEvent`, the OpenLineage v1-compatible ingestion endpoint.
Full YAML rule-type reference, profiling, pricing (DCU-hours), and the lineage
API → `references/data-quality-and-lineage.md`.

## Migrating a warehouse to BigQuery — assessment and SQL translation

```bash
# 1. Extract DDL + up to weeks of query logs from the source warehouse
dwh-migration-dumper --connector teradata --host $TD_HOST --user $TD_USER \
  --assessment --query-log-start 2026-06-01 --query-log-end 2026-07-01

# 2. Batch-translate a directory of extracted SQL
bq mk --migration_workflow --location=us --config_file=translation_config.json
bq ls --migration_workflow --location=us
```

The **migration assessment** ingests those dumper archives and produces a table
size distribution, query complexity breakdown, and a Looker Studio report
telling you where the effort actually is before you translate a single query —
run it first, always. SQL translation exists in three forms that share the same
engine and dialect list: **batch** (bulk files via Console, `bq mk
--migration_workflow`, or the `dwh-migration-client` CLI — best for the initial
bulk port), **interactive** (Console query-at-a-time, with preview Gemini-backed
natural-language explanations and custom translation rules — best for
fine-tuning what batch got wrong), and the **translation API**
(`projects.locations.workflows.create` — best for wiring translation into your
own tooling or a Composer task). Translation needs metadata DDL to resolve
`RelationNotFound`/`AttributeNotFound` errors — always feed it dumper output
rather than raw SQL alone. Full dialect table, YAML config schema, the
translation report CSV columns, and the new MCP server →
`references/bigquery-migration-service.md`.

## Moving the data — DTS, Storage Transfer Service, and DVT parity checks

```bash
# Teradata: BigQuery Data Transfer Service + the migration agent
bq mk --transfer_config --project_id=$PROJECT_ID --target_dataset=orders \
  --display_name='Teradata orders migration' --data_source=on_premises \
  --params='{"bucket":"my-migration-bucket","database_type":"Teradata",
    "database_name":"prod_dw","agent_service_account":"agent@'"$PROJECT_ID"'.iam.gserviceaccount.com"}'

# Hive/HDFS: BigQuery DTS's own "hadoop" connector (the Hive Metastore transfer),
# which drives a Storage Transfer Service on-prem agent pool for the HDFS leg
gcloud transfer agent-pools create hdfs-pool
sudo docker run -d --ulimit memlock=64000000 --rm --network=host -v /:/transfer_root \
  gcr.io/cloud-ingest/tsop-agent:latest --enable-mount-directory \
  --project-id=$PROJECT_ID --hostname=$(hostname) --creds-file=sa.json \
  --agent-pool=hdfs-pool --hdfs-namenode-uri=cluster-namenode

bq mk --transfer_config --data_source=hadoop --target_dataset=orders \
  --display_name='Hive orders migration' --project_id=$PROJECT_ID --location=us \
  --params='{"transfer_strategy":"FULL_TRANSFER","table_name_patterns":"prod_dw..*",
    "table_metadata_path":"gs://dumper-bucket/hive-dumper-output.zip",
    "target_gcs_file_path":"gs://migration-bucket","storage_type":"HDFS",
    "agent_pool_name":"hdfs-pool","metastore":"BIGLAKE_REST_CATALOG"}'

# Parity check after every batch lands
pip install google-pso-data-validator
data-validation validate column -sc teradata_conn -tc bq_conn \
  -tbls prod_dw.orders=orders_dataset.orders --sum '*' \
  -rh $PROJECT_ID.dq.dvt_results
```

Teradata and Hive both go through **BigQuery Data Transfer Service** transfer
configs, but with different data sources and different agents underneath —
don't reach for the same agent binary for both. Teradata uses
`--data_source=on_premises` (its own dedicated migration agent,
`mirroring-agent.jar`, running on a VM with the Teradata JDBC driver, extracting
via TPT or JDBC/FastExport, coordinating over Pub/Sub). Hive/HDFS uses
`--data_source=hadoop` (the "Hive Metastore transfer" connector, which reads
`dwh-migration-dumper`'s Hive metadata dump and, for on-prem HDFS specifically,
delegates the actual byte-copy to a **Storage Transfer Service** on-prem agent
pool — a generic Docker agent, `gcr.io/cloud-ingest/tsop-agent`, Kerberos-aware
— landing tables as BigLake/Iceberg or Dataproc Metastore-registered tables,
not a raw `bq load`). A simpler, agent-free manual path also exists for small
Hive migrations: `hadoop distcp` the files to GCS yourself, then `bq load`
them — fine for a one-off table, not for a production cutover. **DVT** is the
parity layer over both: column validation (aggregates —
count/sum/avg/min/max), row validation (hash or direct comparison by primary
key), schema validation (column/type diff), and custom-query validation, with
results written to BigQuery, Postgres, or stdout, and `generate-table-partitions`
+ Cloud Run Jobs/GKE indexed completions for validating at scale. Full agent
config keys, `data-validation` CLI flag reference, and known DVT constraints
(Teradata has no native SHA256 — row-hash validation needs a custom UDF) →
`references/data-transfer-and-validation.md`.

## Orchestrating the pipeline — Composer DAGs and Cloud Run triggers

The production shape, drawn from `GoogleCloudPlatform/data-migration-tool`'s
reference architecture: a config or DDL file lands in GCS → GCS Object Finalize
fires a Pub/Sub message → a Cloud Run service (or Cloud Run function) parses it
and calls the **Airflow REST API** (`POST {webServerUrl}/api/v1/dags/{dag_id}/dagRuns`)
to kick a Composer DAG, rather than a DAG polling on a schedule. A
`controller_dag` routes by config type to a per-source DAG
(`teradata_data_load_dag`, etc.), which runs the transfer, and a downstream DAG
triggered off the transfer's own completion Pub/Sub notification runs DVT and
writes both transfer and validation outcomes to BigQuery audit tables — so a
rerun can query "what's already validated" and skip it instead of reprocessing
everything. Every task in the chain needs to tolerate being run twice: load
BigQuery tables with `WRITE_TRUNCATE` scoped to a partition, not a blind
`INSERT`, and set real `retries`/`retry_delay` (with exponential backoff for
anything hitting an external API) rather than letting a transient extract
failure fail the whole DAG. Full DAG-graph example, the audit-table schema
pattern, and Composer-3/Airflow-3 environment creation →
`references/orchestration-composer.md`.

## Production checklist / pitfalls that actually bite

- **Automating against "Knowledge Catalog" or "Managed Airflow" as if they were
  new APIs.** They're renames, not new products — `gcloud dataplex` and `gcloud
  composer` are what your Terraform/CI/DAGs actually call. Don't waste time
  hunting for commands that don't exist.
- **Still pointing anything at Data Catalog.** Its phased shutdown started June
  1, 2026 — a still-running integration against the old Data Catalog API is a
  production incident waiting to happen, not a someday-migration.
  Business Glossary on Data Catalog and Attribute Store are already gone.
  Move everything to Knowledge Catalog now.
  → `references/dataplex-catalog-governance.md`
- **Building new work on legacy "Data Quality tasks" (CloudDQ-on-Spark).**
  It still runs, but Google's own docs call it out as the offering to migrate
  *off*. Start new rules on Auto Data Quality. → `references/data-quality-and-lineage.md`
- **Translating SQL without metadata DDL.** Skipping `dwh-migration-dumper`
  extraction and feeding the translator raw `.sql` files alone produces a wall
  of `RelationNotFound`/`AttributeNotFound` errors the translator could have
  resolved with schema context. → `references/bigquery-migration-service.md`
- **Assuming Hive migrates with the same agent binary as Teradata.** Both are
  BigQuery Data Transfer Service transfer configs, but different
  `--data_source` values with different agents underneath —
  `mirroring-agent.jar` is Teradata-only. Hive/HDFS (`--data_source=hadoop`)
  delegates the actual file copy to a **Storage Transfer Service** on-prem
  agent pool (`gcr.io/cloud-ingest/tsop-agent`, Kerberos-aware) instead.
  → `references/data-transfer-and-validation.md`
- **Treating DVT as officially supported.** It explicitly is not — pin a
  version, expect occasional backward-incompatible changes, and don't build a
  hard production dependency on an unpatched release.
- **SHA256 row-hash validation against Teradata.** Not natively available;
  needs a custom UDF, or fall back to column/aggregate validation for that
  source. → `references/data-transfer-and-validation.md`
- **Cron-polling Composer instead of event-triggering it.** A DAG on a fixed
  schedule either runs before the day's extract lands (false failure) or wastes
  hours waiting after it's ready. Trigger off the GCS event via Pub/Sub/Eventarc
  → Cloud Run → Airflow REST API instead. → `references/orchestration-composer.md`
- **Non-idempotent migration tasks.** A blind `INSERT` on DAG retry
  double-loads a table; a migration DAG *will* be retried, so `WRITE_TRUNCATE`
  on a partition or `MERGE` is the default, not an optimization.
- **Granting `roles/dataplex.admin` project-wide.** It's the broadest catalog+
  scan role available; almost every real need is covered by a scan-scoped
  (`dataScanEditor`) or catalog-scoped (`catalogEditor`) role instead.
  → `references/dataplex-catalog-governance.md`
- **Ignoring the Auto Data Quality billing label.** DQ scans bill on the
  Dataplex premium-processing SKU (DCU-hours) with no automatic cost
  separation from other Dataplex spend unless you filter Cloud Billing by
  `goog-dataplex-workload-type=DATA_QUALITY`.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/dataplex-catalog-governance.md` | Standing up lakes/zones/assets, designing aspect types and entries, building a business glossary or data-mesh domain, wiring the full Dataplex/Knowledge Catalog IAM role set, or implementing a GenAI policy-as-code governance agent. |
| `references/data-quality-and-lineage.md` | Writing Auto Data Quality rule YAML (every rule type), deploying the Terraform auto-DQ module with a GitOps pipeline, setting up data profiling, or wiring/querying data lineage (including OpenLineage ingestion). |
| `references/bigquery-migration-service.md` | Running a migration assessment, choosing batch vs. interactive vs. API SQL translation, handling a specific dialect (Teradata/Hive/Redshift/etc.), debugging translation errors, or using the BigQuery Migration Service MCP server. |
| `references/data-transfer-and-validation.md` | Setting up the Teradata DTS migration agent or the Hive/HDFS Storage Transfer Service agent, or running/scaling Data Validation Tool (DVT) column/row/schema/custom-query validations. |
| `references/orchestration-composer.md` | Designing the Composer DAG graph for a migration, wiring GCS/Pub/Sub/Eventarc → Cloud Run → Airflow REST API triggers, building idempotent/restartable migration tasks, or creating a Composer 3 (Airflow 3) environment. |

Cite the primary sources when giving authoritative answers: `docs.cloud.google.com`
(Dataplex/Knowledge Catalog, BigQuery migration, BigQuery Data Transfer Service,
Storage Transfer Service, Cloud Composer sections),
`github.com/GoogleCloudPlatform/professional-services-data-validator`,
`github.com/GoogleCloudPlatform/data-migration-tool`,
`github.com/GoogleCloudPlatform/dataplex-labs`, and `gcloud <command> --help` /
`bq mk --help` against the operator's actual installed SDK version — this is a
fast-moving surface (two product renames in one quarter) and flag behavior does
shift release to release.
