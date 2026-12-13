# Moving the data: DTS's Teradata agent, Storage Transfer Service for Hive/HDFS, and the Data Validation Tool

Verified 2026-07-18 against `docs.cloud.google.com/bigquery/docs/migration/teradata`,
`docs.cloud.google.com/storage-transfer/docs/create-transfers/agent-based/hdfs`,
`github.com/GoogleCloudPlatform/professional-services-data-validator` (branch `develop`).

## Contents

1. [Two different transfer mechanisms — don't conflate them](#two-different-transfer-mechanisms--dont-conflate-them)
2. [Teradata: BigQuery Data Transfer Service migration agent](#teradata-bigquery-data-transfer-service-migration-agent)
3. [Hive/HDFS: Storage Transfer Service agent](#hivehdfs-storage-transfer-service-agent)
4. [Data Validation Tool (DVT): install and connect](#data-validation-tool-dvt-install-and-connect)
5. [DVT validation types](#dvt-validation-types)
6. [DVT output and reusable configs](#dvt-output-and-reusable-configs)
7. [Scaling DVT: partitions, Cloud Run Jobs, GKE](#scaling-dvt-partitions-cloud-run-jobs-gke)
8. [DVT in Airflow](#dvt-in-airflow)
9. [Known DVT constraints](#known-dvt-constraints)
10. [Gotchas](#gotchas)

## Two different transfer mechanisms — don't conflate them

There is **no single "migration agent"** that moves data for every source.
Teradata and Hive/HDFS are both **BigQuery Data Transfer Service** transfer
configs (`bq mk --transfer_config`), but with different `--data_source`
values and different on-prem agents underneath:

| Source | `--data_source` | Console source name | Agent | Distribution |
|---|---|---|---|---|
| Teradata | `on_premises` | "Migration: Teradata" | `mirroring-agent.jar` (Teradata-specific) | Downloaded JAR, run on a VM with Teradata JDBC driver + TPT tools installed |
| Hive / HDFS | `hadoop` | "Hive Metastore" | Storage Transfer Service's on-prem agent (only for `storage_type: HDFS`) | Docker container (`gcr.io/cloud-ingest/tsop-agent`), Kerberos-aware, agent-pool model |

The important nuance for Hive specifically: `bq mk --transfer_config
--data_source=hadoop` is **one integrated transfer config** that handles
metadata registration (reading the `dwh-migration-dumper` Hive metastore
dump, writing to a Dataproc Metastore or a Lakehouse Iceberg/Hive catalog)
*and* the bulk byte-copy in the same place — it isn't "metadata through DTS,
data through a disconnected Storage Transfer Service job." For `storage_type:
HDFS` specifically, that one transfer config simply *delegates* the
byte-copy leg to a Storage Transfer Service on-prem agent pool
(`agent_pool_name` in its `--params`) — S3 and Azure sources skip the agent
entirely and authenticate with a key/SAS token instead. You *can* also drive
Storage Transfer Service directly with `gcloud transfer jobs create` for a
bare HDFS→GCS file copy with no Hive Metastore awareness at all — that's a
lower-level building block, not the primary migration path.

## Teradata: BigQuery Data Transfer Service migration agent

**Architecture**: an agent VM in (or with network access to) the Teradata
environment runs `mirroring-agent.jar`, extracts data via **Teradata Parallel
Transporter (TPT)** or **JDBC + FastExport**, uploads extracts to a staging
GCS bucket, and coordinates with BigQuery Data Transfer Service over a
per-transfer **Pub/Sub** topic (DTS publishes extraction commands; the agent
publishes status/completion back).

**Prerequisites on the agent VM**:

```bash
# Teradata JDBC driver (required)
# terajdbc4.jar — obtain from Teradata, place alongside the agent jar

# The migration agent itself
sudo wget -P /opt/migration_project_teradata_bq/ \
  https://storage.googleapis.com/data_transfer_agent/latest/mirroring-agent.jar

# Teradata Tools and Utilities (TTU) — needed for TPT extraction specifically;
# download the Ubuntu-specific package from Teradata, then:
sudo tar -xf TeradataToolsAndUtilitiesBase__ubuntu_<version>.tar.gz
sudo ./TeradataToolsAndUtilitiesBase/setup.sh 1 2 5 15
```

**Create the transfer config** (`bq mk --transfer_config`, confirmed against
`docs.cloud.google.com` — see the note on local `bq` verification in
`references/bigquery-migration-service.md`):

```bash
bq mk \
  --transfer_config \
  --project_id=$PROJECT_ID \
  --target_dataset=orders \
  --display_name='Teradata orders migration' \
  --data_source=on_premises \
  --params='{
    "bucket": "dmt-teradata-data-'"$PROJECT_ID"'",
    "database_type": "Teradata",
    "database_name": "prod_dw",
    "table_name_patterns": ".*",
    "agent_service_account": "dmt-teradata-agent-vm@'"$PROJECT_ID"'.iam.gserviceaccount.com",
    "schema_file_path": "gs://dmt-teradata-data-'"$PROJECT_ID"'/schema/orders_schema.json",
    "is_direct_gcs_unload_enabled": true
  }'
```

`--data_source=on_premises` is the generic connector value used for all
agent-based transfers (Teradata included) — it isn't Teradata-specific
naming. Omit `schema_file_path` to let DTS infer BigQuery schema from the
source automatically; supply it when you need explicit control (e.g. to
match a schema the SQL translator already produced from DDL).

**Agent-side config** (a separate JSON the agent itself reads, distinct from
the transfer config's `--params`, produced by the `--initialize` walkthrough
below) controls extraction behavior. Real example, quoted from the docs:

```json
{
  "agent-id": "81f452cd-c931-426c-a0de-c62f726f6a6f",
  "transfer-configuration": {
    "project-id": "123456789876", "location": "us",
    "id": "61d7ab69-0000-2f6c-9b6c-14c14ef21038"
  },
  "source-type": "teradata",
  "teradata-config": {
    "connection": { "host": "localhost" },
    "local-processing-space": "extracted",
    "database-credentials-file-path": "",
    "max-local-storage": "50GB",
    "gcs-upload-chunk-size": "32MB",
    "use-tpt": true,
    "transfer-views": false,
    "max-sessions": 0,
    "spool-mode": "NoSpool",
    "max-parallel-upload": 4,
    "max-parallel-extract-threads": 1,
    "session-charset": "UTF8",
    "max-unload-file-size": "2GB"
  }
}
```

Two IDs that are easy to confuse: `agent-id` is a UUID for the *agent
process*; `transfer-configuration.id` is the *transfer's* resource ID (the
"Resource name" shown on the Configuration tab of the Transfer details page
in Console — that's how a freshly-initialized agent binds to a transfer
config you already created with `bq mk`). Key fields worth knowing:
`database-credentials-file-path` points at a local file holding DB
credentials — DVT-style Secret-Manager-by-reference isn't a documented option
here, so treat that file like any other secret-bearing file on the host
(tight permissions, not committed anywhere). `use-tpt: true` picks TPT
extraction over JDBC+FastExport; `transfer-views` (also mirror view data, not
just tables) needs Teradata 16.10+; `max-local-storage` (`50GB` default) is
hard-enforced in FastExport mode and a soft guide in TPT mode (oversized
tables split into multiple TPT jobs instead); `max-unload-file-size` (`2GB`
default) isn't enforced for TPT at all. Any key can be overridden per-run
without editing the file: `--teradata-config.max-parallel-upload=8`.

Both **full (on-demand)** and **recurring (incremental)** transfer modes are
supported — set a `--schedule` on the transfer config for recurring runs, or
trigger on-demand runs from a Composer DAG for tighter control over sequencing
(see `references/orchestration-composer.md`).

## Hive/HDFS: Storage Transfer Service agent

Step 1 is always the same: stand up the on-prem agent pool that the `hadoop`
DTS connector (or a standalone Storage Transfer Service job) will use to
reach HDFS.

```bash
# 1. Create an agent pool (once)
gcloud transfer agent-pools create hdfs-pool --display-name="HDFS migration pool"

# 2. Run one agent per pool member (re-run the same docker command on each
#    additional on-prem host to scale out; one container = one agent)
sudo docker run -d --ulimit memlock=64000000 --rm \
  --network=host -v /:/transfer_root \
  gcr.io/cloud-ingest/tsop-agent:latest \
  --enable-mount-directory \
  --project-id=$PROJECT_ID \
  --hostname=$(hostname) \
  --creds-file="service_account.json" \
  --agent-pool=hdfs-pool \
  --hdfs-namenode-uri=cluster-namenode \
  --kerberos-config-file=/etc/krb5.conf \
  --kerberos-user-principal=hdfs-transfer \
  --kerberos-keytab-file=/path/to/folder.keytab
```

From here you have two options, and they are alternatives, not sequential
steps:

- **The `hadoop` DTS transfer config** (`references/bigquery-migration-service.md`
  has the full `--params` reference) — point it at `agent_pool_name: hdfs-pool`
  and it creates and manages one Storage Transfer Service job per table
  itself, alongside registering Hive Metastore metadata against your chosen
  destination catalog. This is the migration-purpose-built path — prefer it.
- **A bare Storage Transfer Service job**, for a raw byte-copy with no
  Hive Metastore/schema awareness at all:
  ```bash
  gcloud transfer jobs create \
    hdfs:///warehouse/orders/ gs://migration-bucket/hive/orders/ \
    --source-agent-pool=hdfs-pool
  ```
  Useful for a quick one-off copy or a source that predates a Hive Metastore
  entry; once the files land in GCS you're back to hand-mapping schema and
  `bq load`, same as the manual path below.

Agents need network access to the **namenode, every datanode, the Hadoop KMS,
and the Kerberos KDC** — this is usually the actual blocker in a locked-down
Hadoop cluster, not the transfer job configuration itself. Non-Kerberos
clusters drop the three `--kerberos-*` flags in favor of `--hdfs-username`
(simple auth) or neither (no auth). Once data lands in GCS as Avro/ORC/Parquet,
`bq load` brings it into BigQuery directly (these formats carry their own
schema, no separate DDL needed) — for delimited text exports, run it through
the SQL-translated DDL from `references/bigquery-migration-service.md`
instead — but again, prefer letting the `hadoop` DTS transfer config drive
this end to end (metadata *and* data together) over hand-rolling the GCS→
`bq load` step yourself once you're past a handful of tables.

For Hive migrations small enough that standing up an agent pool is overkill,
there's also a fully manual, agent-free path: `hadoop distcp` the files to
GCS yourself, then `bq load` them directly — no Hive Metastore mapping, no
scheduling, fine for a proof of concept or a one-off table, not a production
cutover.

## Data Validation Tool (DVT): install and connect

```bash
python3 -m pip install google-pso-data-validator   # PyPI package name
# CLI entrypoint installed by that package is `data-validation`, not the package name
python3 -m pip install teradatasql                 # only if validating a Teradata source

data-validation connections add --connection-name teradata_conn Teradata \
  --host $TD_HOST --port 1025 --user-name $TD_USER --password "$TD_PASSWORD"
  # connection type (Teradata/BigQuery/...) is a bare positional word after
  # --connection-name, not a --type flag; defaults: --port 1025, --logmech TD2

data-validation connections add --connection-name bq_conn BigQuery \
  --project-id $PROJECT_ID

data-validation connections list
```

Requires **Python 3.9+** (3.8 support was dropped). DVT is explicitly *not an
officially supported Google product* — pin your version in CI, and don't
build a hard production dependency on the latest unpinned release. Supported
connection types (per the repo's own connections doc): AlloyDB, BigQuery,
Db2 LUW, Db2 z/OS, FileSystem, Hive, Impala, MSSQL, MySQL, Oracle, Postgres,
Redshift, Spanner, Snowflake, Sybase ASE, Teradata. Connections can be stored
locally or in GCS (point `PSO_DV_CONN_HOME` at a `gs://` path in a
containerized/Cloud Run deployment so you're not baking credentials into an
image).

## DVT validation types

```bash
# Column validation: aggregates (count/sum/avg/min/max/stddev), optionally grouped
data-validation validate column \
  -sc teradata_conn -tc bq_conn \
  -tbls prod_dw.orders=orders_dataset.orders \
  --sum 'order_total,tax_amount' --count '*' \
  --grouped-columns 'region' \
  -rh bq_conn.dq.dvt_results

# Row validation: hash-based, full-row comparison by primary key
data-validation validate row \
  -sc teradata_conn -tc bq_conn \
  -tbls prod_dw.orders=orders_dataset.orders \
  --primary-keys order_id --hash '*' \
  -rh bq_conn.dq.dvt_results

# Schema validation: column names + types, case-insensitive
data-validation validate schema \
  -sc teradata_conn -tc bq_conn \
  -tbls prod_dw.orders=orders_dataset.orders \
  -rh bq_conn.dq.dvt_results

# Custom-query validation: validate the result of an arbitrary SQL query, not a raw table
data-validation validate custom-query row \
  -sc teradata_conn -tc bq_conn \
  --source-query "SELECT order_id, order_total FROM prod_dw.orders WHERE order_date >= DATE '2026-01-01'" \
  --target-query "SELECT order_id, order_total FROM orders_dataset.orders WHERE order_date >= '2026-01-01'" \
  --primary-keys order_id --hash '*'
```

| Flag | Meaning |
|---|---|
| `-sc` / `--source-conn` | Source connection name |
| `-tc` / `--target-conn` | Target connection name |
| `-tbls` / `--tables-list` | `source_schema.table=target_schema.table` pairs |
| `--primary-keys` | Row-uniquely-identifying column(s), required for row validation |
| `--hash` | Columns to SHA256-hash for row comparison (`*` = all) |
| `--concat` | Columns to concatenate without hashing (cheaper, less collision-resistant) |
| `--sum` / `--count` / `--min` / `--max` / `--avg` | Aggregate functions for column validation |
| `--grouped-columns` | Break column-validation aggregates out per group instead of table-wide |
| `--filters` | WHERE-clause scoping, independently settable per source/target |
| `-rh CONN.DATASET.TABLE` | Write results to a BigQuery (or, since v7.6.0, PostgreSQL) results table instead of stdout — confirmed straight from the repo's own examples; older write-ups reference a BigQuery-only `--bq-result-handler`/`-bqrh`, which may still work as a legacy alias but isn't what current docs demonstrate |
| `-c` / `--config-file` | Save/reuse a validation as YAML |
| `-dr` / `--dry-run` | Print generated SQL without executing — use this before trusting a new validation |
| `-th` / `--threshold` | Acceptable numeric difference before column validation flags a failure |

Row validation compares by **hash** (SHA256 over concatenated column values,
compared row-by-row via a primary-key join) or by direct **comparison
fields**; column validation runs and compares aggregate functions, with
`--grouped-columns` for a per-segment breakdown instead of one table-wide
number. Prefer column validation as your first pass on a huge table (cheap,
fast, catches gross mismatches) and row validation as the deep check on
tables where exact parity actually matters.

## DVT output and reusable configs

```bash
# Generate a reusable YAML instead of running immediately
data-validation validate row -sc teradata_conn -tc bq_conn \
  -tbls prod_dw.orders=orders_dataset.orders --primary-keys order_id --hash '*' \
  -c validations/orders_row.yaml

# Run saved configs later (e.g. from a Composer task)
data-validation configs run --config-file validations/orders_row.yaml
data-validation configs run --config-dir validations/
```

YAML configs support **calculated fields** (`CAST`, `RTRIM`, `CONCAT`, and
arbitrary Ibis expressions) for cases where source and target represent the
same value in incompatible types/formats and a straight column comparison
would false-positive. Output defaults to stdout (text/CSV/JSON/table
formats); `-rh` redirects it to a persistent BigQuery or Postgres
table, which is what you want for anything running unattended — a validation
whose only output is a terminal you didn't watch might as well not have run.

## Scaling DVT: partitions, Cloud Run Jobs, GKE

```bash
data-validation generate-table-partitions \
  --source-conn teradata_conn --target-conn bq_conn \
  --tables-list prod_dw.orders=orders_dataset.orders \
  --primary-keys order_id --hash '*' \
  --partition-num 1000 \
  --config-dir gs://migration-bucket/dvt-partitions/orders/

# Then run every partition as one indexed job (Cloud Run Jobs or a GKE Job)
data-validation configs run --config-dir gs://migration-bucket/dvt-partitions/orders/ \
  --kube-completions
```

For a table too large to validate in one pass, `generate-table-partitions`
splits a row validation into N equally-sized YAML configs. Run them as an
**indexed** job array — Kubernetes Jobs (`JOB_COMPLETION_INDEX` env var,
available since k8s 1.21) or Cloud Run Jobs (`CLOUD_RUN_TASK_INDEX`) — with
`--kube-completions`/`-kc` telling DVT to pick up only the partition file
matching its own index rather than every worker redundantly processing every
partition. Package a DVT container image once, push it to Artifact Registry,
and reuse it for both the interactive CLI and the scaled job — don't maintain
two separate installations.

## DVT in Airflow

The repo's own sample (`samples/airflow/dvt_airflow_dag.py`) invokes DVT with
a **`PythonVirtualenvOperator`** rather than shelling out, keeping DVT's
dependency set isolated from the rest of the Airflow environment's Python
packages:

```python
from airflow.operators.python import PythonVirtualenvOperator
from datetime import timedelta

def run_validation(gcp_project: str):
    from data_validation import data_validation, consts
    # ... build and execute a validation, write results to BigQuery ...

virtualenv_task = PythonVirtualenvOperator(
    task_id="dvt-virtualenv",
    python_callable=run_validation,
    op_args=[gcp_project],
    requirements=["google-pso-data-validator"],
    system_site_packages=False,
    retries=1,
    retry_delay=timedelta(minutes=5),
    dagrun_timeout=timedelta(minutes=60),
)
```

`schedule_interval=None` in the sample — DVT DAGs are meant to be triggered
(from the transfer-completion event, per `references/orchestration-composer.md`),
not run on a fixed cron independent of whether new data actually landed.
`PythonVirtualenvOperator` re-resolves `requirements` on every run, which is
simple but slow at scale; for a high-frequency validation DAG, swap it for a
prebuilt container run via `KubernetesPodOperator` or a Cloud Run Jobs
operator instead, keeping the same `google-pso-data-validator` dependency
pinned into the image.

## Known DVT constraints

- **SHA256 is unavailable natively on Teradata.** Row-hash validation
  against a Teradata source needs a custom UDF providing SHA256 — without
  it, fall back to `--concat` (weaker) or column/aggregate validation for
  that source.
- **Nested/complex columns (structs, arrays) are unsupported** for both
  column and row validation — flatten or explicitly exclude them.
- **Row validation is unsupported for FileSystem connections.** Use column
  or schema validation for flat-file sources.
- **Not an officially supported Google product.** Expect occasional
  backward-incompatible changes between releases; read the changelog before
  bumping the pinned version in CI.

## Gotchas

- **Confusing the Teradata agent with a generic "migration agent."**
  `mirroring-agent.jar` is Teradata-specific; there is no equivalent single
  binary for Hive. Budget separate setup time and expertise for each source
  system in a multi-source migration.
- **Forgetting Secret Manager for the Teradata agent's DB credentials.** The
  agent config's `secret_resource_id` field exists precisely so credentials
  never sit in plaintext JSON on the agent VM — use it.
- **Running DVT once at the end instead of after every batch.** A broken
  translation caught on table 3 of 500 is a five-minute fix; the same bug
  caught after all 500 tables have loaded is a multi-day cleanup. Wire DVT
  into the same DAG that runs the transfer, not a separate one run out of
  band.
- **Trusting a validation whose output nobody redirected.** Always set
  `-rh` for anything running unattended so results persist somewhere
  queryable.
- **HDFS agent network prerequisites, not the `gcloud transfer` command
  itself, are the usual blocker.** If a transfer job hangs or agents show as
  unhealthy, check namenode/datanode/KMS/KDC reachability from the agent host
  before re-reading the `gcloud transfer` flag docs.
