# Auto Data Quality, data profiling, and data lineage

Verified 2026-07-18 against `docs.cloud.google.com/dataplex/docs/auto-data-quality-overview`,
`.../use-auto-data-quality`, `.../data-profiling-overview`, `.../about-data-lineage`,
`.../open-lineage`, the `terraform-google-dataplex-auto-data-quality` repo, and the
installed `gcloud` SDK (575.0.0) via `--help`.

## Contents

1. [Three quality mechanisms — pick Auto Data Quality](#three-quality-mechanisms--pick-auto-data-quality)
2. [Auto Data Quality: full rule-type reference](#auto-data-quality-full-rule-type-reference)
3. [Rule reusability: templates](#rule-reusability-templates)
4. [Creating and scheduling a scan](#creating-and-scheduling-a-scan)
5. [Rules as code: the Terraform auto-DQ module](#rules-as-code-the-terraform-auto-dq-module)
6. [Data profiling](#data-profiling)
7. [Pricing](#pricing)
8. [Data lineage](#data-lineage)
9. [OpenLineage ingestion](#openlineage-ingestion)
10. [Gotchas](#gotchas)

Where the GenAI policy-as-code governance agent lives: that pattern is written
up in `references/dataplex-catalog-governance.md` (it's built on aspects/entries,
the catalog primitives, not on data-quality scans) — see that file's "GenAI
policy-as-code governance agent" section.

## Three quality mechanisms — pick Auto Data Quality

Google Cloud has shipped three generations of "check my data" tooling under
the Dataplex/Knowledge Catalog umbrella; know which one you're looking at
before you copy an example off the internet:

1. **Data Quality tasks (legacy).** Runs the open-source
   **[CloudDQ](https://github.com/GoogleCloudPlatform/cloud-data-quality)**
   engine as a Dataproc Serverless Spark batch job. Correction if you've seen
   this called with a dedicated `datascans` verb elsewhere: there isn't one —
   it's just a generic Dataplex **task** whose Spark payload happens to be the
   CloudDQ driver, created with plain `gcloud dataplex tasks create TASK
   --lake=LAKE --location=LOCATION --trigger-type=RECURRING
   --trigger-schedule="0 3 * * *" --execution-service-account=SA
   --spark-python-script-file=gs://.../clouddq_pyspark_driver.py
   --spark-file-uris=gs://.../dq-rules.yaml,gs://.../dq-connections.yaml
   --container-image=IMAGE` — confirmed against the installed SDK that
   `tasks create` only understands generic `--spark-*`/`--notebook-*`
   payloads (see `gcloud dataplex tasks create --help`); the exact CloudDQ
   jar/driver path and image tag depend on which CloudDQ release you deploy,
   so treat the paths above as illustrative, not copy-paste. Docs explicitly
   label this the offering to move **off** of. You'll still see it in older
   tutorials and existing pipelines — don't build new work on it.
2. **Auto Data Quality (current default).** A managed, serverless scan type —
   `gcloud dataplex datascans create data-quality` — no Spark cluster, no jar
   to maintain. Rules run only against **BigQuery and Iceberg REST Catalog
   tables**. This is what the rest of this file covers.
3. **Data profiling.** A related but distinct scan type
   (`datascans create data-profile`) that computes column statistics
   (null %, cardinality, min/max/mean, top values) without you writing any
   rules, and can auto-suggest Auto DQ rules from what it finds. Profile
   first on an unfamiliar table, then promote its suggestions into an Auto DQ
   scan.

## Auto Data Quality: full rule-type reference

A data quality scan validates against one or more of **seven built-in
dimensions**: `COMPLETENESS`, `VALIDITY`, `ACCURACY`, `CONSISTENCY`,
`UNIQUENESS`, `FRESHNESS`, `VOLUME`. Every rule declares exactly one
dimension. Rules are either **row-level** (evaluated per row, rolled up
against a pass-rate `threshold`) or **aggregate** (evaluated once over the
whole table/column, resolving to boolean pass/fail). A scan supports up to
**1000 rules**.

```yaml
# dq-orders.yaml — one file per table/domain, versioned in git
rules:
  # Row-level: uniqueness
  - column: order_id
    dimension: UNIQUENESS
    uniquenessExpectation: {}
    threshold: 1.0

  # Row-level: not null
  - column: customer_id
    dimension: COMPLETENESS
    nonNullExpectation: {}
    threshold: 1.0

  # Row-level: numeric range
  - column: order_total
    dimension: VALIDITY
    rangeExpectation:
      minValue: "0"
      maxValue: "1000000"
    threshold: 0.99

  # Row-level: enum membership
  - column: order_status
    dimension: VALIDITY
    setExpectation:
      values: ["PENDING", "SHIPPED", "DELIVERED", "CANCELLED"]
    threshold: 1.0

  # Row-level: format
  - column: email
    dimension: VALIDITY
    regexExpectation:
      regex: "^[^@]+@[^@]+\\.[^@]+$"
    threshold: 0.98

  # Aggregate: a computed column statistic within bounds (mean/min/max only —
  # the statisticRangeExpectation.statistic enum is MEAN | MIN | MAX, nothing else)
  - column: order_total
    dimension: ACCURACY
    statisticRangeExpectation:
      statistic: MEAN
      minValue: "50"
      maxValue: "500"

  # Row-level: arbitrary SQL boolean per row
  - dimension: CONSISTENCY
    rowConditionExpectation:
      sqlExpression: "ship_date >= order_date"
    threshold: 1.0

  # Aggregate: arbitrary SQL boolean over the whole table — this is how you do
  # row-count/volume bounds; there is no ROW_COUNT statistic to lean on
  - dimension: VOLUME
    tableConditionExpectation:
      sqlExpression: "COUNT(*) BETWEEN 10000 AND 5000000"

  # Aggregate: a full custom SQL assertion (most flexible, least structured)
  - dimension: CONSISTENCY
    sqlAssertion:
      sqlStatement: |
        SELECT order_id FROM orders o
        LEFT JOIN customers c USING (customer_id)
        WHERE c.customer_id IS NULL

samplingPercent: 100.0
rowFilter: "order_date >= '2024-01-01'"

postScanActions:
  bigqueryExport:
    resultsTable: projects/PROJECT_ID/datasets/dq/tables/dq_results
  notificationReport:
    recipients:
      emails: ["data-team@example.com"]
    scoreThresholdTrigger:
      scoreThreshold: 0.95
    jobFailureTrigger: {}
    jobEndTrigger: {}

catalogPublishingEnabled: true
```

Field notes:

- **`threshold`** (0.0–1.0) is the minimum fraction of rows that must pass a
  row-level rule for the *rule* to pass — it is not the scan-level pass rate.
- **`samplingPercent`** (0.0–100.0, up to 3 decimals) trades cost/speed for
  completeness on very large tables; `rowFilter` is a plain SQL `WHERE`
  fragment scoping the whole scan (e.g. only this month's partition).
- **`postScanActions.bigqueryExport`** is how you build a historical
  dashboard — every scan run appends rows; reuse one `resultsTable` across
  many scans rather than one table per scan.
- **`notificationReport`** can fire on a score threshold, any job failure, or
  every job end — email only, no native Pub/Sub/Slack hook in the spec itself
  (wire that downstream off the BigQuery export table or a Cloud Logging
  sink on the scan's completion log instead).
- **`catalogPublishingEnabled: true`** writes the latest scan result back onto
  the source table's own catalog entry as a Google-managed system aspect (the
  exact aspect-type name isn't documented, so don't hardcode one — read it
  back via `gcloud dataplex entries describe` if you need to consume it
  programmatically) — this is what makes a quality failure visible to someone
  (or something) browsing the catalog, not just to whoever reads the results
  table. It's opt-in per scan, and re-enabling `catalogPublishingEnabled` on
  an *existing* scan requires an explicit edit — it doesn't retroactively
  apply.

## Rule reusability: templates

Shipped April 17, 2026 — new enough that a lot of existing tutorials predate
it. Instead of copy-pasting the same `rangeExpectation`/`regexExpectation`
block into every table's rule YAML, reference a **rule template** by name and
supply only the parameters that differ:

```json
{
  "templateReference": {
    "name": "projects/dataplex-templates/locations/global/entryGroups/rule-library/entries/non_null_expectation",
    "values": {"COLUMN_NAME": {"value": "customer_id"}}
  },
  "column": "customer_id",
  "name": "customer-id-not-null"
}
```

Two tiers:

- **System rule templates** — Google-managed, global, browsable in the
  console under **Data profiling & quality → Rule libraries → System**. Their
  resource names all live under the fixed project
  `projects/dataplex-templates/locations/global/entryGroups/rule-library/entries/<template-id>`
  — that literal path (not your own project) is what you put in
  `templateReference.name` to use one.
- **Custom rule templates** — your own reusable SQL logic, authored once and
  stored as a catalog entry (of entry type
  `projects/dataplex-types/locations/global/entryTypes/data-quality-rule-template`)
  in your own project, then referenced by every table that needs it. A
  template body uses placeholder syntax — `${param(name)}` for a declared
  parameter, `${column()}` for the target column, `${data()}` for the scan's
  filtered source rows, `${table()}` for the fully qualified
  `PROJECT.DATASET.TABLE` path, `$${...}` to escape a literal `${...}` — e.g.
  a range-check template body is roughly
  `SELECT * FROM ${data()} WHERE NOT((${column()}>=${param(min_value)} AND
  ${column()}<=${param(max_value)}) IS TRUE)`.

Why bother: one template edit propagates to every rule that references it,
instead of hunting down N copies of near-identical SQL across N tables' YAML
— treat templates the way you'd treat a shared library function, not
boilerplate to duplicate.

## Creating and scheduling a scan

```bash
# On-demand, ad hoc run
gcloud dataplex datascans create data-quality dq-orders --location=us-central1 \
  --data-quality-spec-file=dq-orders.yaml \
  --data-source-resource="//bigquery.googleapis.com/projects/$PROJECT_ID/datasets/orders/tables/orders"

gcloud dataplex datascans run dq-orders --location=us-central1

# Scheduled (cron, in the scan's own timezone unless specified), incremental on a timestamp column
gcloud dataplex datascans create data-quality dq-orders-daily --location=us-central1 \
  --data-quality-spec-file=dq-orders.yaml \
  --data-source-resource="//bigquery.googleapis.com/projects/$PROJECT_ID/datasets/orders/tables/orders" \
  --schedule="0 3 * * *" \
  --incremental-field=order_date
```

`--data-source-resource` targets a BigQuery table directly by its resource
name; `--data-source-entity` targets a Dataplex-catalog entity instead
(`projects/.../lakes/.../zones/.../entities/...`) when the table is already
inside a lake/zone. `--incremental-field` scopes each scheduled run to only
new rows since the last run (by that timestamp/date column) instead of
rescanning the full table every time — use it on any table too large to
re-profile nightly. Both `create data-quality` and `create data-profile`
accept exactly one of `--schedule` / `--one-time` / `--on-demand` for trigger
mode — verified against the installed SDK's `--help`.

## Rules as code: the Terraform auto-DQ module

`GoogleCloudPlatform/terraform-google-dataplex-auto-data-quality` wraps
`google_dataplex_datascan` behind a YAML-in, resource-out module so rules live
in version control instead of being clicked together in the console:

```hcl
module "dataplex_auto_data_quality" {
  source                  = "github.com/GoogleCloudPlatform/terraform-google-dataplex-auto-data-quality//modules/deploy"
  project_id              = var.project_id
  data_quality_spec_file  = "rules/orders.dev.yaml"
  environment             = "dev"
}
```

Internally it uses a custom `yaml_to_dataplex_dq` submodule that parses the
same rule YAML shown above and emits `google_dataplex_datascan` resources —
one source of truth for rule *content*, whatever the deployment target. The
module's documented GitOps flow, wired through Cloud Build + GitHub:

1. A developer pushes rule YAML changes to a personal branch.
2. A PR from the personal branch into the shared `dev` branch triggers Cloud
   Build, which applies the Terraform against the `dev` environment.
3. A PR promoting `dev` → `prod` triggers a second Cloud Build run, applying
   the same rules against production.

This gives you a real review step (the PR diff *is* the rule-change review)
and an environment-parity guarantee (the same YAML that passed in dev is
exactly what ships to prod) — treat rule YAML the same way you'd treat
application code, including tests: a `terraform plan` in CI that fails loudly
if a rule references a column that doesn't exist beats finding out at 3am
because the nightly scan errored.

## Data profiling

```bash
gcloud dataplex datascans create data-profile profile-orders --location=us-central1 \
  --data-source-resource="//bigquery.googleapis.com/projects/$PROJECT_ID/datasets/orders/tables/orders" \
  --sampling-percent=10.0 \
  --row-filter="order_date >= '2026-01-01'" \
  --export-results-table=projects/$PROJECT_ID/datasets/dq/tables/profile_results \
  --schedule="0 2 * * 0"
```

Profiling computes null %, distinct-value %, top-10 values with occurrence %,
and (numeric columns) average/stddev/min/max/approx-quartiles per column, and
— critically — can surface **rule suggestions** in the console based on what
it finds (e.g. "this column is 100% non-null across the sample, add a
`nonNullExpectation`?"). Treat profiling as the discovery step: run it once
against an unfamiliar or newly-migrated table, review the suggestions, and
hand-pick which ones actually reflect a real business invariant (not every
column that happens to be non-null *should* be required going forward) before
promoting them into a `data-quality` scan's rule YAML.

Two things worth knowing before you profile a wide or latency-sensitive
table:

- **Column limit is 10,000, not 300.** Profile scans were capped at 300
  columns per BigQuery table until May 2025; today all 10,000 columns a
  BigQuery table can have are scannable. If you're relying on an older
  writeup that mentions a 300-column ceiling, it's stale.
- **`mode: LIGHTWEIGHT`** (Preview, shipped April 2026) trades completeness
  for latency — results in seconds instead of a full scan pass, aimed at
  grounding an AI agent's response or an interactive "let me peek at this
  table" moment rather than a dashboard. It's mutually exclusive with
  `samplingPercent`/`rowFilter`/column include-exclude filters, and isn't
  supported on views or external tables — reach for the `STANDARD` (default)
  mode for anything you're publishing to a results table.

## Pricing

Both scan types bill on the Dataplex **premium processing** SKU, metered in
**DCU-hours** (Dataplex Compute Units), billed per-second with a one-minute
minimum; the effective cost depends on rows scanned, columns scanned, bytes
scanned, rule count/complexity, and whether the table is
partitioned/clustered (scans that can prune partitions are cheaper). Premium
processing starts around **$0.089/DCU-hour**; catalog metadata storage bills
separately around **$0.0027/GiB-hour** (~$2/GiB-month). One exception: DQ
**anomaly-detection** scans (a different, ML-based feature) bill as ordinary
BigQuery compute/storage/BQML, not DCU-hours. To separate DQ spend from other
Dataplex processing in a Cloud Billing report, filter or group by the
`goog-dataplex-workload-type` label (`DATA_QUALITY` / `DATA_PROFILE`). Verify
current rates on the Knowledge Catalog pricing page before quoting a number —
this is exactly the kind of figure that drifts between skill refreshes.

## Data lineage

Lineage is **automatic and free** for BigQuery, BigLake, Cloud Composer, and
Dataproc — enable the **Data Lineage API**
(`datalineage.googleapis.com`) on the project and it starts capturing without
any code change, by intercepting query jobs/transformations. The data model
is a three-level hierarchy:

```
projects/{project}/locations/{location}/processes/{process}
  /runs/{run}
    /lineageEvents/{lineageEvent}
```

- A **process** is a logical pipeline/job definition (e.g. "the nightly
  orders ETL").
- A **run** is one execution of that process.
- A **lineageEvent** is the actual edge: it records data flowing from source
  asset(s) to target asset(s) within that run, via a `links` field.

Query it through the **BigQuery Studio lineage graph** in the console (an
interactive, clickable up/downstream view for any table), or directly via the
REST API — `searchLinks`/`batchSearchLinkProcesses` for "what feeds this
table" queries, or the newer **`searchLineageStreaming`** (Preview, shipped
May 2026), a breadth-first upstream/downstream walk from a fully qualified
name that Google now documents as "the primary and recommended way to
retrieve lineage programmatically" — reach for it over the older `searchLinks`
in new code. **Latency is 30 minutes to 24 hours** — this is not a real-time
stream, so don't build an incident-response workflow that assumes lineage
reflects the last five minutes.

Cloud Composer/Managed Airflow lineage is genuinely automatic, not a Preview
add-on: every Composer environment ships the
`apache-airflow-providers-openlineage` package preinstalled, and it emits
OpenLineage events to the Data Lineage API by default for supported operators
(`BigQueryInsertJobOperator` and friends — `BigQueryToBigQueryOperator`
specifically needs `apache-airflow-providers-google>=11.0.0`). Toggle it with
`gcloud composer environments update ENV --location=LOCATION
--enable-cloud-data-lineage-integration` /
`--disable-cloud-data-lineage-integration` if you need to turn it off for a
sensitive environment. What actually reached GA very recently (July 17, 2026)
is **lineage ingestion *control*** — the ability to allow/deny lineage
ingestion per service at the org/folder/project level — not lineage capture
itself, which has been live for longer; don't confuse the two when reading
"GA" in a release note. Dataproc/Managed Service for Apache Spark extends the
graph to Spark jobs the same way.

**The gap that matters for a migration pipeline**: column-level lineage is
*not* collected for BigQuery **load jobs** (the exact job type a
Teradata/Hive migration produces via `bq load` or DTS) or for routines, and
upstream column-level lineage isn't collected for external tables either — you
get table-level lineage on the load step automatically, but column-level
detail only starts showing up on the first downstream `SELECT`/`INSERT`/`MERGE`
that reads the loaded table. If you need column-level lineage on the load
step itself, you have to emit it yourself via `ProcessOpenLineageRunEvent`
(below) rather than rely on automatic capture. Also capped: a single job that
produces more than 1,500 column-level links only gets table-level lineage
recorded, silently.

## OpenLineage ingestion

For anything outside Google's auto-captured integrations — dbt, a custom
Spark job, an on-prem ETL tool — the Data Lineage API accepts standard
**OpenLineage** events (spec major version 1) via
`ProcessOpenLineageRunEvent`. This endpoint is **consume-only**: Google
services (Managed Service for Apache Spark, Managed Airflow) can *emit*
OpenLineage events into it via their own built-in producers, but the API
itself doesn't produce OpenLineage output for other tools to consume — it's
strictly an inbound integration point. Practically: if you already run dbt or
another OpenLineage-instrumented tool, point its OpenLineage transport at
this endpoint instead of building custom lineage capture; if you're
integrating a bespoke pipeline, emit standard OpenLineage `RunEvent` JSON and
POST it there rather than reverse-engineering Dataplex's native lineage
schema.

## Gotchas

- **Auto Data Quality only runs on BigQuery and Iceberg REST Catalog
  tables.** A GCS-only asset with no BigQuery external table on top of it
  cannot be scanned by Auto DQ — profile/scan a BigQuery (or BigLake) view
  over it instead.
- **Legacy Data Quality tasks and Auto Data Quality are not the same
  billing model or the same YAML schema.** Don't copy a Data Quality *task*
  spec into a `datascans create data-quality --data-quality-spec-file` call
  and expect it to work — the rule shapes differ.
- **`threshold` is per-rule, not per-scan.** A scan with nine rules at
  `threshold: 1.0` and one rule you left at the default is not "99% strict" —
  read the whole file before trusting a scan's aggregate pass/fail.
  `catalogPublishingEnabled` and `postScanActions` are opt-in; a scan created
  without them silently produces no dashboard row and no catalog aspect,
  which looks like "the scan didn't run" when it actually did.
- **Lineage latency means it's an audit tool, not a monitoring tool.** Don't
  page someone off a lineage gap — the data may simply not have landed yet.
- **`ProcessOpenLineageRunEvent` doesn't backfill.** It ingests events at
  call time; there's no batch-import-your-dbt-history path documented — plan
  for lineage coverage to start from whenever you wire the integration up,
  not retroactively.
