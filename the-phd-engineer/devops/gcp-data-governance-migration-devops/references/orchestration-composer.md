# Orchestrating the migration: Cloud Composer DAGs + Cloud Run/Eventarc triggers

Verified 2026-07-18 against `docs.cloud.google.com/composer/docs/composer-3/*`,
`.../composer-2/triggering-with-gcf`, `github.com/GoogleCloudPlatform/data-migration-tool`,
and the installed `gcloud` SDK (575.0.0) via `--help`.

## Contents

1. [The rename, and what it means for you](#the-rename-and-what-it-means-for-you)
2. [Standing up an environment](#standing-up-an-environment)
3. [Event-driven triggering, not cron polling](#event-driven-triggering-not-cron-polling)
4. [A worked DAG graph: the data-migration-tool reference architecture](#a-worked-dag-graph-the-data-migration-tool-reference-architecture)
5. [Idempotency: making reruns safe](#idempotency-making-reruns-safe)
6. [Restart and reconciliation](#restart-and-reconciliation)
7. [The Composer remote MCP server](#the-composer-remote-mcp-server)
8. [Gotchas](#gotchas)

## The rename, and what it means for you

Google is renaming **Cloud Composer to "Managed Service for Apache Airflow"**
in its documentation (rollout visible from around April–May 2026 in doc
titles like *"Trigger Managed Service for Apache Airflow DAGs with Cloud Run
functions and Airflow REST API"*). Stated rationale: "To more strongly
embrace the success and growing customer preference for OSS solutions, Cloud
Composer is evolving to become Managed Service for Apache Airflow." This is a
**documentation and marketing rename** — confirmed directly against the
installed SDK:

```
$ gcloud composer --help
NAME
    gcloud composer - create and manage Cloud Composer Environments
...
GROUPS
     environments   Create and manage Cloud Composer environments.
     operations     Manage Cloud Composer operations.
```

The CLI command group is still `gcloud composer`, still describes itself as
"Cloud Composer," and the generation name is still "Composer 3"/"Gen 3." Use
whichever name matches your audience (docs and executive updates: "Managed
Service for Apache Airflow"; every script, Terraform file, and terminal
command: `composer`).

## Standing up an environment

```bash
gcloud composer environments create migration-orchestrator \
  --location=us-central1 \
  --image-version=composer-3-airflow-3.1.0-build.8 \
  --environment-size=medium \
  --service-account=composer-orchestrator@$PROJECT_ID.iam.gserviceaccount.com
```

`--image-version` (or `--airflow-version`, mutually exclusive) is **required**
for Composer 3/Gen 3 — omitting it defaults you to Gen 2, not Gen 3. Composer
3 supports Airflow 2 from image versions `composer-3-airflow-2.9.3-build.20`,
`composer-3-airflow-2.10.2-build.13`, `composer-3-airflow-2.10.5-build.0`, and
any later Airflow 2.10.x build; **Airflow 3 is GA from
`composer-3-airflow-3.1.0-build.8`** onward. Composer 1 and Composer 2.0.x
reach end of life **September 15, 2026** — if you're standing up new
migration infrastructure now, go straight to Composer 3; don't build on a
generation that's about to stop receiving updates. Composer 3's other
headline differences from Gen 2: simplified networking (no VPC-native cluster
config to reason about), "evergreen" automatic infrastructure patching, and
the environment's own GKE cluster no longer sits in your project (smaller
IAM/network surface to secure).

## Event-driven triggering, not cron polling

The production pattern is: something lands (a config file, a DDL export, a
"transfer complete" signal) → an event fires → a lightweight service parses
it and calls the **Airflow REST API** to start exactly the DAG run that
event calls for. This beats a cron-scheduled DAG polling a bucket, because a
migration's pace is dictated by upstream extraction/transfer completion, not
a clock.

```bash
# 1. GCS Object Finalize (new file / overwrite) → Pub/Sub or directly to Eventarc
gsutil notification create -t migration-configs -f json \
  -e OBJECT_FINALIZE gs://migration-configs-bucket

# 2. A Cloud Run function (or Cloud Run service) subscribed to that trigger
#    parses the event and calls the Airflow REST API
```

```python
# Cloud Run function handler — the current Composer-3-documented pattern,
# confirmed against docs.cloud.google.com/composer/docs/composer-3/triggering-with-gcf
import google.auth
from google.auth.transport.requests import AuthorizedSession

AUTH_SCOPE = "https://www.googleapis.com/auth/cloud-platform"
CREDENTIALS, _ = google.auth.default(scopes=[AUTH_SCOPE])

def make_airflow_web_server_request(url: str, method: str, **kwargs):
    session = AuthorizedSession(CREDENTIALS)
    return session.request(method, url, **kwargs)

def trigger_dag_request(web_server_url: str, airflow_version: str, dag_id: str,
                         data: dict, logical_date: str):
    # Airflow 2 environments use api/v1; Airflow 3 (Composer 3's GA default
    # going forward) uses api/v2 — pick based on your environment's version.
    endpoint = f"api/v1/dags/{dag_id}/dagRuns" if airflow_version == "2" \
        else f"api/v2/dags/{dag_id}/dagRuns"
    request_url = f"{web_server_url}/{endpoint}"
    json_data = {"conf": data, "logical_date": logical_date}
    response = make_airflow_web_server_request(request_url, "POST", json=json_data)
    response.raise_for_status()
    return response
```

The DAG run's `conf` (`{{ dag_run.conf }}` in Jinja templating, or
`context["dag_run"].conf` in a `PythonOperator`) is how the triggering
event's payload — which file landed, which source system, which batch ID —
flows into the DAG without hardcoding it. Authentication rides the calling
service's own Google credentials (`google.auth.default` +
`AuthorizedSession`, `cloud-platform` scope) rather than a separate
Airflow-native credential or a hand-managed IAP client ID — grant the
triggering service account **`roles/composer.user`** and nothing broader;
Google's own guidance is minimum-privilege here. (Older Composer 1/2
write-ups you may still find online show a different, IAP-client-ID-based
`id_token.fetch_id_token()` pattern — that still works on those generations,
but the `AuthorizedSession` approach above is what Google documents for
Composer 3 today, and it's simpler.)

## A worked DAG graph: the data-migration-tool reference architecture

**Currency flag**: `GoogleCloudPlatform/data-migration-tool` (DMT) — a full
open-source reference implementation of exactly this orchestration problem
for Teradata/Hive/Redshift/Oracle → BigQuery migrations — **was archived by
Google on June 19, 2026 and is now read-only.** Treat everything below as a
frozen historical reference for the *pattern*, not a tool you `git clone` and
run expecting support, updates, or a place to file an issue. It's still
worth reading closely — the DAG decomposition below is a genuinely good
template to reimplement in your own repo — just don't build a live
dependency on the upstream repo itself:

```
GCS config/DDL upload
        │  (Object Finalize event)
        ▼
   Pub/Sub topic ──► Cloud Run ──► a controller DAG
                                        │  (routes by config "type" field)
                    ┌───────────────────┼────────────────────┐
                    ▼                   ▼                    ▼
           a DDL-translation DAG   a per-source data-load DAG   a DML-translation DAG
          (BQMS batch SQL       (runs the migration agent      (translate + BigQuery
           translation, then     extraction, BQ Data Transfer   Dry Run API validation,
           creates BQ tables     Service load, schema           no dependency on prior
           from translated DDL)  validation)                    SQL translation)
                                        │
                                        ▼ (Pub/Sub notification on transfer completion)
                              a transfer-run-log DAG
                              (writes transfer-outcome audit tables to a
                               dmt_logs-style dataset, filters tables ready
                               for validation)
                                        │
                                        ▼
                              validation_dag  (confirmed real path:
                              src/translation/dags/validation_dag.py)
                              (runs DVT column or row validation via
                               KubernetesPodOperator, writes results to a
                               BigQuery audit table, on Cloud Run or GKE
                               per config)
```

The DAG names above are illustrative of the documented shape (per-source
routing off a controller, an audit-table-writing DAG per stage) rather than a
byte-for-byte reproduction of every identifier in the (now-archived, harder
to re-browse) repo — the one path independently confirmed against the actual
source tree is `src/translation/dags/validation_dag.py`, which does exactly
what the diagram says: templates `data-validation validate schema|column|row`
calls through a `KubernetesPodOperator`. Treat the rest of the graph as "the
pattern to copy," not commands to `grep` for in your own clone.

Key audit tables DMT maintains in a `dmt_logs` dataset —
`dmt_teradata_transfer_tracking` (maps transfer_id ↔ agent_id ↔ source
config), `dmt_teradata_transfer_run_summary` / `_run_jobwise_details`
(transfer outcomes, overall and per-table), `dmt_dvt_results` (validation
outcomes). The pattern worth stealing regardless of whether you use DMT
itself: **every stage writes its outcome to a queryable BigQuery table**, so
"what's done, what failed, what's still pending" is always a `SELECT`, not an
Airflow UI archaeology exercise.

## Idempotency: making reruns safe

A migration DAG *will* be retried — a flaky extract, a translation you fixed
and want to rerun, an Airflow worker that died mid-task. Design every task so
running it twice produces the same end state as running it once:

- **`WRITE_TRUNCATE` scoped to a partition**, not the whole table, when
  loading BigQuery — if the table is date-partitioned, truncate-and-reload
  only the partition(s) this run actually touched. A full-table
  `WRITE_TRUNCATE` on rerun silently discards partitions a previous run
  loaded that this run doesn't touch; a blind `WRITE_APPEND` duplicates rows
  on rerun. Neither is what you want.
- **`MERGE`/upsert or DELETE-then-INSERT inside a transaction** for anything
  that isn't a clean partition swap — e.g. validation-result tables that
  accumulate across many small runs.
- **Atomize tasks**: one task = one operation that can be safely rerun on its
  own (extract, translate, load, validate as four separate tasks, not one
  monolithic task doing all four) — this is also what lets Airflow's own
  task-level retry actually help you instead of forcing a full DAG rerun for
  one flaky step.
- **Real retry configuration on every production task** — not just the DAG
  default:

  ```python
  default_args = {
      "retries": 3,
      "retry_delay": timedelta(minutes=5),
      "retry_exponential_backoff": True,
      "max_retry_delay": timedelta(minutes=30),
  }
  ```

  Transient failures (a network blip, a rate limit, a momentary lock) are
  normal in a long-running migration; exponential backoff on anything calling
  an external API (the Teradata agent, the translation API, DVT against a
  live source) keeps a brief hiccup from cascading into a failed DAG run that
  needed a human to notice and manually retry.

## Restart and reconciliation

Because every stage in the DMT-style graph above writes its outcome to a
BigQuery audit table, a full pipeline restart doesn't have to mean
"reprocess everything from table 1." A `controller_dag` (or your equivalent)
can query the audit tables first and skip anything already marked complete
— turning "the pipeline died overnight, restart it" into a fast, mostly-
no-op rerun instead of a multi-hour reprocessing job. This is the concrete
payoff of the idempotency work above: it's not just safety, it's what makes
restarts *cheap*. When you do need to force a genuine reprocess of an
already-completed table (a validation caught a real problem after the fact),
make that an explicit, deliberate action — clearing the relevant audit-table
rows or passing an explicit `--force`/`conf` flag — rather than something
that happens accidentally because a DAG got rerun.

## The Composer remote MCP server

Also new in the same 2026 update that introduced the naming change: a
**preview** Cloud Composer remote MCP server, letting AI applications
(Gemini CLI, ChatGPT, Claude, custom MCP clients) connect directly to a
Composer environment — querying DAG/task state, triggering runs — without a
custom Airflow REST API wrapper. For an agent-assisted migration build (an
agent helping design or babysit the DAG graph above), this is the forward-
looking integration path; being preview, don't wire production alerting
through it yet, and expect the exposed tool surface to keep shifting.

## Gotchas

- **Treating the Composer/Airflow rename as an API change.** It isn't — see
  the confirmed `gcloud composer --help` output above. Don't spend time
  looking for commands under a `gcloud managed-airflow` group that doesn't
  exist.
- **Omitting `--image-version` on `environments create`.** You silently get
  Composer 2/Gen 2 behavior by default, not Gen 3 — always pin the image
  version explicitly for new environments.
- **Cron-polling instead of event-triggering.** A scheduled DAG either fires
  before the day's extract lands (spurious failure) or sits idle for hours
  after it's actually ready. Wire the GCS→Pub/Sub/Eventarc→Cloud Run→Airflow
  REST API path instead.
- **A blind `WRITE_TRUNCATE` on the whole table during a partitioned,
  incremental migration.** This is the single most common way a "just rerun
  the failed DAG" instinct turns into silent, hard-to-notice data loss on
  partitions the rerun didn't intend to touch.
- **No audit-table-driven skip logic on restart.** Without it, every restart
  reprocesses the entire migration from scratch — fine for a 10-table pilot,
  a real problem at 5,000 tables with an 18-hour full run time.
- **Under-provisioning retries on tasks calling external services** (the
  Teradata agent, DTS, the translation API, a live-source DVT connection).
  These are exactly the tasks most likely to hit a transient failure, and
  exactly the ones where a human-paged failure is most avoidable with
  `retry_exponential_backoff=True`.
- **Composer 1 / Composer 2.0.x in production past Sept 15, 2026.** That's
  an end-of-life date, not a soft suggestion — plan the upgrade to Composer 3
  now if you haven't already.
