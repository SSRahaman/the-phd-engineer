# BigQuery Migration Service — assessment, SQL translation, and the MCP server

Verified 2026-07-18 against `docs.cloud.google.com/bigquery/docs/migration-assessment`,
`.../batch-sql-translator`, `.../interactive-sql-translator`, `.../api-sql-translator`,
`.../use-bigquery-migration-mcp`, and `github.com/google/dwh-migration-tools`.

## Contents

1. [The four-stage shape](#the-four-stage-shape)
2. [Stage 1 — migration assessment](#stage-1--migration-assessment)
3. [Stage 2 — SQL translation: three interfaces, one engine](#stage-2--sql-translation-three-interfaces-one-engine)
4. [Supported dialects](#supported-dialects)
5. [Batch translation in depth](#batch-translation-in-depth)
6. [Interactive translation and Gemini-assisted rules](#interactive-translation-and-gemini-assisted-rules)
7. [The translation API](#the-translation-api)
8. [The BigQuery Migration Service MCP server](#the-bigquery-migration-service-mcp-server)
9. [Common translation errors](#common-translation-errors)
10. [IAM](#iam)
11. [Gotchas](#gotchas)

## The four-stage shape

BigQuery Migration Service (BQMS) covers the first two of the four stages a
warehouse migration actually needs — it does **not** move data and does
**not** validate parity. Keep the boundary clear:

| Stage | Service | Reference |
|---|---|---|
| 1. Assess | BQMS assessment + `dwh-migration-dumper` | this file |
| 2. Translate SQL | BQMS batch / interactive / API | this file |
| 3. Move data | BigQuery Data Transfer Service — `--data_source=on_premises` (Teradata) or `--data_source=hadoop` (Hive/HDFS, itself backed by a Storage Transfer Service on-prem agent pool) | `references/data-transfer-and-validation.md` |
| 4. Validate parity | Data Validation Tool (DVT) | `references/data-transfer-and-validation.md` |

## Stage 1 — migration assessment

Before translating a single query, run an assessment so effort estimation is
based on your actual workload, not guesswork. The extraction tool is
`dwh-migration-dumper` (Java 8+, ships as a cross-platform zip,
`github.com/google/dwh-migration-tools`) — it connects to the *source*
warehouse and produces metadata/query-log archives that BQMS ingests.

```bash
# Metadata (schema/DDL) extraction — always required
dwh-migration-dumper \
  --connector teradata \
  --host $TD_HOST --user $TD_USER --password "$TD_PASSWORD" \
  --assessment

# Query-log extraction — strongly recommended, at least two weeks of history
dwh-migration-dumper \
  --connector teradata-logs \
  --host $TD_HOST --user $TD_USER --password "$TD_PASSWORD" \
  --query-log-start 2026-06-01 --query-log-end 2026-07-01 \
  --assessment
```

Hive has no username/password path at all — the dumper talks to the **Hive
metastore** (default port 9083) and supports **Kerberos authentication only**:

```bash
# Hive metastore extraction — Kerberos is mandatory, there is no --user/--password
JAVA_OPTS="-Djavax.security.auth.useSubjectCredsOnly=false" \
  dwh-migration-dumper \
  --connector hiveql --host $HMS_HOST --port 9083 \
  --hive-kerberos-url hive/_HOST@YOUR-REALM
```

`--connector` supports Teradata, Redshift, Oracle, Apache Hive, Databricks,
Cloudera, Snowflake, and others — each with source-specific auth flags (e.g.
Snowflake's `--private-key-file`/`--private-key-password`/`--role`/
`--warehouse` in place of a plain password). The `-logs` connector variant is
what pulls query history rather than schema. Upload both archives to a Cloud
Storage bucket (create it with `--pap` / public-access-prevention on — this is
sensitive data), point the Console's **BigQuery Assessment** flow (or the
equivalent API call) at that bucket plus an empty destination BigQuery
dataset, and run it. The Hive metadata dump (`hive-dumper-output.zip`) also
feeds straight into the DTS `hadoop` transfer config's
`table_metadata_path` param — see `references/data-transfer-and-validation.md`
— so extracting it here does double duty for assessment and for the data-move
step later.

**Output**: table size distribution, query complexity classification, a
workload breakdown (which query patterns dominate, which will translate
cleanly vs. need manual rework), delivered as a Looker Studio report plus raw
detail tables queryable directly in BigQuery. **Time**: extraction alone can
take up to a full day for a source with roughly 50,000 tables — budget for
it, don't schedule it the same day as the translation kickoff meeting.

## Stage 2 — SQL translation: three interfaces, one engine

Batch, interactive, and the API all share the same translation engine and the
same dialect support list — pick the interface based on workflow, not
capability:

- **Batch** — bulk files in, translated files out, via Console, `bq mk
  --migration_workflow`, or the standalone `dwh-migration-client` CLI. Use
  this for the initial bulk port of hundreds/thousands of scripts.
- **Interactive** — one query at a time in the Console, with preview
  Gemini-assisted natural-language explanations and custom rule authoring.
  Use this to debug/fine-tune the handful of queries batch didn't translate
  cleanly.
- **API** (`MigrationService.CreateMigrationWorkflow`,
  `POST https://bigquerymigration.googleapis.com/v2/{parent=projects/*/locations/*}/workflows`
  with a `MigrationWorkflow` resource) — use this to embed translation inside
  your own tooling (a Composer task, a CI step, a custom migration console).
  Confirmed via the published `google.cloud.bigquery.migration.v2` proto:
  the GA structure is a `TranslationConfigDetails` message with a
  `Dialect` oneof whose members are named `teradata_dialect`,
  `hiveql_dialect`, `bigquery_dialect`, `oracle_dialect`, `redshift_dialect`,
  `snowflake_dialect`, `sparksql_dialect`, `presto_dialect`, `netezza_dialect`,
  `azure_synapse_dialect`, `vertica_dialect`, `db2_dialect`,
  `postgresql_dialect`, `mysql_dialect`, `sql_server_dialect`,
  `sqlite_dialect`, `greenplum_dialect` (17 total) — set exactly one, e.g.
  `"sourceDialect": {"teradataDialect": {}}`. You may also see an older
  `"type": "Teradata2BigQuery_Translation"` task-type-string convention in
  older samples/docs; how that maps onto the current `Dialect`-oneof shape
  isn't clearly documented — prefer the `Dialect` oneof for anything new, and
  treat the string convention as legacy/unconfirmed rather than copying it
  verbatim.

All three need **metadata DDL** to resolve object references correctly —
translating raw `.sql` text with no schema context is what produces
`RelationNotFound`/`AttributeNotFound` errors (see below). Always run
`dwh-migration-dumper` first and hand its output to the translator, even if
you skip the full assessment report.

## Supported dialects

Identical list across batch, interactive, and API as of verification:

| Status | Source dialects |
|---|---|
| **GA** | Amazon Redshift SQL · Apache HiveQL and Beeline CLI · IBM Netezza SQL and NZPLSQL · Teradata and Teradata Vantage (SQL, BTEQ, TPT) |
| **Preview** | Apache Impala SQL · Apache Spark SQL · Azure Synapse T-SQL · GoogleSQL (BigQuery-to-BigQuery, e.g. legacy SQL → GoogleSQL) · Greenplum SQL · IBM DB2 SQL · MySQL · Oracle SQL/PL-SQL/Exadata · PostgreSQL · Trino/PrestoSQL · Snowflake SQL¹ · SQL Server T-SQL · SQLite · Vertica SQL |

¹ **Unresolved as of this verification**: a BigQuery release-notes entry
(dated Apr 2, 2026) states Snowflake SQL translation "is now generally
available," but the live dialect-support tables on both the batch and
interactive translator docs still list Snowflake under Preview. Possible
explanations are doc lag or the release note referring to something narrower
than the general dialect table — either way, check both pages directly before
you commit to a GA SLA for Snowflake translation in a customer-facing plan.
Snowflake **migration assessment** (a separate feature from SQL translation)
is unambiguously GA — don't let doubt about one bleed into the other.

Target is always GoogleSQL. Teradata is fully GA across every interface —
treat it as the most battle-tested path in this service. Preview-status
dialects work but carry the standard "expect rough edges, check current docs"
caveat; don't promise Snowflake/Oracle translation quality equal to Teradata's
without testing your own workload first.

## Batch translation in depth

**Via `bq mk`:**

```json
// translation_config.json — the older, widely-copied "type" string convention;
// see the caveat above the dialect list on why the Dialect-oneof shape is the
// safer bet for anything you're writing fresh in 2026
{
  "displayName": "teradata-orders-batch",
  "tasks": {
    "translation_task": {
      "type": "Teradata2BigQuery_Translation",
      "translationDetails": {
        "sourceTargetMapping": [{
          "sourceSpec": {"baseUri": "gs://migration-bucket/input/orders"},
          "targetSpec": {"relativePath": "output/orders"}
        }],
        "targetBaseUri": "gs://migration-bucket",
        "targetTypes": ["sql"],
        "sourceEnvironment": {
          "defaultDatabase": "prod_dw",
          "schemaSearchPath": ["prod_dw", "shared_views"]
        }
      }
    }
  }
}
```

```bash
bq mk --migration_workflow --location=us --config_file=translation_config.json
bq ls  --migration_workflow --location=us
bq show --migration_workflow projects/$PROJECT_ID/locations/us/workflows/$WORKFLOW_ID
```

*(`bq mk --migration_workflow --config_file=` is confirmed straight from a
local `bq help mk` — it's real, not just docs prose. `ls`/`show` follow the
same `--migration_workflow` flag family; if a future `bq` release renames
anything here it'll show up in `bq help mk`/`bq help ls`.)*

**Input bucket layout**: your SQL files, plus (strongly recommended) the DDL
metadata files `dwh-migration-dumper` produced, plus optional per-input
YAML configuration files for object-name remapping. **Output bucket layout**
(auto-generated): translated `.sql` files mirroring your input tree, a
`translation_report.csv`, and a `consumed_output_name_mapping.json` recording
every name substitution actually applied.

`translation_report.csv` columns: `Timestamp, FilePath, ScriptLine, Severity,
Category, Message, Action, ScriptContext` — grep this for `Severity=ERROR`
before you consider a batch "done"; a batch job can complete without throwing
while individual files inside it failed to translate.

**`dwh-migration-client`** (the standalone CLI, separate download from the
dumper) is the alternative to `bq mk` when you want translation driven from a
local `config.yaml` (`project_number`, `gcs_bucket`, `input_directory`,
`output_directory`) rather than hand-writing the JSON workflow config — run
`bin/dwh-migration-client` after populating the input directory with source
files and (optionally) dumper metadata.

## Interactive translation and Gemini-assisted rules

The Console's interactive translator adds capability batch doesn't have,
**all currently Preview**:

- **Natural-language explanations** — a plain-English summary of what changed
  between source and translated query, and where the translator is uncertain.
- **Gemini-assisted custom rules** — express a transformation either as a
  literal pattern replacement (e.g. "replace all `months_between(X, Y)` with
  `date_diff(X, Y, MONTH)`") or as a natural-language description of the
  desired change, and Gemini generalizes it into a reusable rule.
- **Suggested fixes** — for a failed translation (typically a relation/
  attribute resolution error), Gemini proposes a corrected snippet you can
  apply and immediately rerun.
- You can open a batch job's specific failing query directly in interactive
  mode ("Open Interactive Translation") — it carries over the batch job's
  metadata context so you're debugging with the same schema information
  batch had, not a stripped-down ad hoc session.

Gemini-backed features are region-limited — confirm availability in your
target processing region before promising them to a customer/team.

## The translation API

For embedding translation into your own pipeline (a Composer task, e.g. — see
`references/orchestration-composer.md`): submit a job with
`projects.locations.workflows.create`, supplying a `MigrationWorkflow`
resource with the appropriate task type (mirrors the batch JSON config's
`tasks.<name>.type`/`translationDetails` shape). This is the same underlying
mechanism as `bq mk --migration_workflow` — `bq mk` is a thin CLI wrapper
around this API — so anything you can do via the JSON config file you can do
programmatically with the same fields.

## The BigQuery Migration Service MCP server

New in 2026 (**Preview** — sources disagree on the exact month, seen dated
both January and March 2026 across different pages; treat it as "new this
year," not a fixed date) — a fully managed, remote MCP server exposing BQMS
capabilities directly to MCP-speaking clients (Gemini CLI, Claude, ChatGPT,
custom agent code) without you standing up any translation infrastructure
yourself. Endpoint: `https://bigquerymigration.googleapis.com/mcp` (HTTP
transport). Confirmed tool surface, 5 tools:

- `translate_query` — translate a query into GoogleSQL
- `get_translation` — fetch a previously run translation's result
- `explain_translation` — natural-language explanation of what changed
- `generate_ddl_suggestion` — generate DDL statements from a source query
- `fetch_ddl_suggestion` — fetch a previously generated DDL suggestion

IAM: the caller needs both `roles/mcp.toolUser` and
`roles/bigquerymigration.editor` — the first gates MCP tool invocation itself,
the second gates the underlying BQMS action, and it's easy to grant only one
and get a confusing permission-denied. This is the natural entry point if
you're building or using an AI coding agent to help drive a migration
interactively rather than scripting `bq mk` calls — point the agent's MCP
client at the managed endpoint per
`docs.cloud.google.com/bigquery/docs/use-bigquery-migration-mcp` rather than
standing up your own wrapper. Being Preview, expect the tool surface to keep
changing — check the current doc before depending on a specific tool name in
production automation. There's also a separate, more general-purpose
**BigQuery MCP server** (`use-bigquery-mcp`, for querying/job management, not
migration) — don't conflate the two when searching docs or granting IAM.

## Common translation errors

- **`RelationNotFound` / `AttributeNotFound`** — the translator couldn't
  resolve a table/column reference because it never saw that object's
  schema. Fix: generate metadata DDL with `dwh-migration-dumper` and include
  it in the input, rather than translating bare `.sql` text.
- **User-defined functions in a non-SQL language** (e.g. a Teradata UDF
  written in C) can't be parsed or translated by definition — the documented
  workaround is to create a placeholder SQL UDF with the *same signature* so
  the translator can resolve call sites correctly, then hand-port the UDF
  body separately.
- **A batch job reporting "complete" is not the same as "clean."** Always
  check `translation_report.csv` for `Severity=ERROR`/`WARNING` rows — job
  completion means the workflow finished, not that every file translated
  without issue.

## IAM

Grant `roles/bigquerymigration.editor` (Migration Workflow Editor) for
day-to-day use of BQMS — creating and running translation/assessment
workflows. Roles with the `bigquerymigration.*` prefix are managed via the
gcloud CLI / IAM API (not a separate console panel) — check
`docs.cloud.google.com/iam/docs/roles-permissions/bigquerymigration` for the
current full role list before granting anything broader than editor.

## Gotchas

- **Assessment and translation are separate steps that both need
  `dwh-migration-dumper` output** — don't assume running an assessment
  automatically primes a later translation job with the same metadata; point
  the translator at the same (or fresh) dumper archive explicitly.
- **Preview dialects are real but not equal-quality to the GA four.** If a
  migration's success criteria assumes Teradata-grade translation accuracy
  on, say, Oracle PL/SQL, validate that assumption against a representative
  sample before committing to a timeline.
- **The MCP server is Preview and region-limited** — don't wire a production
  CI pipeline through it yet without checking current GA status; use `bq mk
  --migration_workflow` or the direct API for anything that needs to be
  stable today.
- **`schemaSearchPath` order matters** for unqualified object resolution —
  list the most specific schema first, shared/fallback schemas after, mirror
  whatever your source warehouse's own search-path behavior was.
- **A Cloud Billing account is now mandatory, even though BQMS itself is
  free.** Effective Mar 9, 2026 for new users and May 18, 2026 for everyone,
  BigQuery Migration Service calls (translation, assessment) fail on a
  project with no linked Cloud Billing account — this is an access gate, not
  a pricing change, but it will surprise a sandbox/free-tier project that
  never needed billing enabled before.
- **Snowflake's GA-vs-Preview status is genuinely unresolved** (see the
  footnote on the dialect table) — don't copy a "Snowflake translation is
  GA" claim from a release note into a customer SLA without checking the
  live dialect table yourself first.
