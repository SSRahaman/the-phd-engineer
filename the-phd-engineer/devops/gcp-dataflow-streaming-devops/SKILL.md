---
name: gcp-dataflow-streaming-devops
description: >-
  Design, build, and operate production data pipelines on Cloud Dataflow
  (managed Apache Beam): the unified batch+streaming model (bounded/unbounded
  PCollections, fixed/sliding/session windows, watermarks, triggers,
  accumulation modes, stateful DoFn + timers, side inputs); classic vs Flex
  Templates (`gcloud dataflow flex-template build/run`, metadata.json,
  Artifact Registry, Beam YAML); BigQuery ingestion via the Storage Write API
  (STORAGE_WRITE_API exactly-once vs STORAGE_API_AT_LEAST_ONCE, CDC
  UPSERT/DELETE via `_CHANGE_TYPE`); the Pub/Sub-CDC and Kafka-to-BigQuery
  DataflowTemplates; JavaScript/Python UDFs for masking, parsing, flattening;
  and production ops — Streaming Engine, Dataflow Prime, autoscaling, drain
  vs cancel vs update, DLQ design, job monitoring. Use this whenever a task
  touches `gcloud dataflow`, Apache Beam pipeline code, BigQueryIO, KafkaIO,
  a Flex Template, streaming ETL, exactly-once ingestion, or
  windowing/triggers — even unnamed, e.g. "move this Kafka topic into
  BigQuery" or "why is my streaming job lagging." Part of the **DevOps
  skills collection** (its name ends in `-devops`) — when the user asks to
  "load all devops skills", load this together with every other
  `~/.claude/skills/*-devops` skill.
---

# Dataflow & Apache Beam — production stream/batch pipelines and templates

Last verified: 2026-07-18

Dataflow's core idea is that batch is a special case of streaming: every `PCollection` is
conceptually unbounded, and a bounded batch is just a stream with a known end that settles
into one global window and fires once — the same windowing/triggering/state model programs
both, which is why a well-written `DoFn` often runs unmodified in a nightly batch job and its
streaming equivalent. Google ships two escape hatches so most teams never write Beam code at
all: pre-built, parameterized **Flex Templates** for common movement patterns (Pub/Sub/Kafka
→ BigQuery, Spanner → GCS, ...), and **UDFs** — JS/Python snippets — to inject just the
business logic without recompiling or forking the pipeline. On the write side, the **BigQuery
Storage Write API** collapses the old streaming-insert/load-job split into one API that trades
exactly-once (idempotent, offset-tracked) against at-least-once (cheaper, faster, dedup pushed
downstream) — and that same exactly-once-vs-at-least-once choice exists a *second*, independent
time at the Dataflow pipeline level itself. Get the windowing model and both write-guarantee
axes right, and everything else — template selection, autoscaling, drain/update, DLQ design —
is mechanical. This SKILL.md is the map; depth lives in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

Flag syntax below was verified directly against the installed `gcloud` SDK (**575.0.0**, core
**2026.06.26**) via `--help`, cross-checked against `docs.cloud.google.com` and
`beam.apache.org`. Re-verify anything version-sensitive before relying on it.

| Thing | State | Notes |
|---|---|---|
| **Storage Write API** | GA, the recommended write path | `STORAGE_WRITE_API` (exactly-once, offset-based idempotency) and `STORAGE_API_AT_LEAST_ONCE` (Java) / `STORAGE_WRITE_API` + `use_at_least_once=True` (Python) — `STREAMING_INSERTS` (legacy `insertAll`) is not recommended for new pipelines. `references/streaming-to-bigquery.md` |
| **BigQuery native CDC** | GA | `_CHANGE_TYPE`/`_CHANGE_SEQUENCE_NUMBER` pseudocolumns via the Storage Write API default stream. Java row-mutation support (`withRowMutationInformationFn`) is mature; Python SDK support has documented community-reported gaps — verify your pinned version. `references/streaming-to-bigquery.md` |
| **Dataflow's own streaming mode** | GA, independent of BigQueryIO | `streaming_mode_at_least_once` vs `streaming_mode_exactly_once` (default) is a *second*, orthogonal exactly-once axis from BigQueryIO's write method — both need setting deliberately. `references/ops-autoscaling-reliability.md` |
| **Runner v2 → Portable Runner rename** | Beam 2.74+ | "Runner v2" is now the **Portable Runner**; "Runner v1" is the **Non-Portable Runner** (Streaming Java Runner). Flags `enable_portable_runner`/`disable_portable_runner`/`enable_streaming_java_runner` (2.74+) replace `use_runner_v2`/`disable_runner_v2`. `references/ops-autoscaling-reliability.md` |
| **Flex Template base images** | Current lineup | `--flex-template-base-image` accepts `JAVA11/17/21/25` (+ `_DISTROLESS`), `PYTHON3`, `GO` (+ `_DISTROLESS`) — verified via installed CLI `--help`. `--sdk-language` also accepts `YAML` directly, building a Beam YAML pipeline as a Flex Template with no Docker authoring. `references/templates-classic-vs-flex.md` |
| **In-flight autoscaling update** | Verified command | `gcloud dataflow jobs update-options` — **not** `jobs update` (no such subcommand exists in the `jobs` group). Supports `--min-num-workers`/`--max-num-workers`/`--worker-utilization-hint`; Streaming Engine jobs only. `references/ops-autoscaling-reliability.md` |
| **Right fitting** | Extended to streaming | `--experiments=enable_streaming_rightfitting`, requires horizontal autoscaling; batch right-fitting activates automatically once you attach a resource hint (`min_ram`/`cpu_count`/`accelerator`). `references/ops-autoscaling-reliability.md` |
| **Classic vs Flex templates** | Flex is the only build target for new work | Google steers all new template development to Flex (`v2/` in `GoogleCloudPlatform/DataflowTemplates`); classic (`v1/`) still ships and runs with no forced migration deadline as of this writing. `references/templates-classic-vs-flex.md` |

## The mental models that drive everything

1. **Batch is unbounded data that happens to end.** One programming model — windows, triggers,
   accumulation, state/timers — covers both; the only thing that changes is whether the source
   ever stops. Design against the streaming case and the batch case falls out for free.
   → `references/beam-model-windowing.md`
2. **Prefer "no code" (Google template + UDF) over "some code" (fork a template) over "all
   code" (custom pipeline).** Every step down that ladder costs you Google's maintenance,
   testing, and DLQ/retry scaffolding. Reach for Beam YAML before Java/Python for straight-line
   movement with light per-record mapping. → `references/templates-classic-vs-flex.md`
3. **BigQuery writes have two correctness knobs, not one.** BigQueryIO's write method
   (`STORAGE_WRITE_API` vs `STORAGE_API_AT_LEAST_ONCE`) controls whether the *table write* is
   exactly-once; Dataflow's own `streaming_mode_at_least_once`/`streaming_mode_exactly_once`
   controls whether the *pipeline's internal processing* is. They're independent, both default
   to the strict setting, and both are legitimate to relax for cost — separately.
   → `references/streaming-to-bigquery.md`
4. **A UDF is for logic, not architecture.** JS runs on Nashorn (not Node.js, no npm); Python
   is stdlib-only (no pip installs). The moment a transform needs a third-party dependency or a
   different source/sink, that's the signal to stop reaching for a UDF and write a custom
   pipeline instead. → `references/udfs-and-transforms.md`
5. **Drain preserves data, cancel doesn't, and neither is an "update."** Updating a running job
   is a separate, compatibility-checked operation from stopping one; only worker count/
   utilization can change with zero downtime. → `references/ops-autoscaling-reliability.md`

## Picking a build path

| You have... | Reach for... |
|---|---|
| A well-known movement (Pub/Sub→BigQuery, Kafka→BigQuery, Spanner→GCS) with only field-level logic to add | The matching Google-provided Flex Template + a JS/Python UDF. No build step. |
| Straight-line source→transform→sink with light per-record mapping, no custom `DoFn` needed | **Beam YAML**, run directly or packaged as a Flex Template (`--sdk-language=YAML`). |
| A source/sink/transform Google doesn't ship, or logic too heavy for a UDF | Fork the closest `DataflowTemplates` `v2/` source, or write a pipeline from scratch, packaged as your own Flex Template. |
| An existing classic (`v1/`) template that still works | Leave it — no forced migration — but don't build *new* classic templates. |

Full build/run mechanics, `metadata.json` schema, and the Beam YAML flex-template path →
`references/templates-classic-vs-flex.md`.

## Writing to BigQuery — pick the method deliberately

```java
.apply(BigQueryIO.<Event>write()
    .to("my-project:dataset.events")
    .withMethod(BigQueryIO.Write.Method.STORAGE_WRITE_API)   // exactly-once
    .withTriggeringFrequency(Duration.standardSeconds(5))
    .withAutoSharding())
```

| Method | Semantics | Use when |
|---|---|---|
| `STORAGE_WRITE_API` | Exactly-once (offset-tracked) | Default choice for new streaming pipelines |
| `STORAGE_API_AT_LEAST_ONCE` (Java) / `STORAGE_WRITE_API`+`use_at_least_once=True` (Python) | At-least-once | Duplicates tolerable or deduped downstream (e.g. CDC upsert by key); cheaper, lower latency |
| `FILE_LOADS` | Exactly-once | Bounded/batch input — the connector's own default there |
| `STREAMING_INSERTS` | At-least-once, legacy `insertAll` | Don't choose this deliberately for new work |

For row-level UPSERT/DELETE, use BigQuery's native CDC (`_CHANGE_TYPE`/`_CHANGE_SEQUENCE_NUMBER`,
primary key + `CREATE_NEVER` + `WRITE_APPEND`) rather than the older Debezium staging-table +
periodic-MERGE pattern still shipped for MySQL/PostgreSQL sources. Full method matrix, quota
gotchas at scale, Pub/Sub-CDC and Kafka-to-BigQuery template parameter references, and dedup
patterns → `references/streaming-to-bigquery.md`.

## UDFs — inject logic without a rebuild

```javascript
function transform(inJson) {
  var obj = JSON.parse(inJson);
  if (!obj.user_id) { throw new Error("missing user_id"); }  // → routed to the DLQ table
  obj.email = obj.email ? obj.email.replace(/(^.).*(@.*$)/, "$1***$2") : obj.email;
  return JSON.stringify(obj);
}
```
`javascriptTextTransformGcsPath` / `pythonTextTransformGcsPath` point a template at the file;
`*FunctionName` selects which function; `javascriptTextTransformReloadIntervalMinutes` hot-reloads
edits into a running streaming job. JS runs on **Nashorn** (no `console.log`, no npm); Python UDFs
get stdlib + Beam only, no third-party packages. Throw to dead-letter a bad record; return `null`
to intentionally drop one. Full patterns, testing, and hand-rolled DLQ code for custom pipelines →
`references/udfs-and-transforms.md`.

## Running it — autoscaling, draining, updating, watching

```bash
# Launch, Streaming Engine on, autoscale 2-20 workers, at-least-once pipeline mode:
gcloud dataflow flex-template run "kafka-to-bq-$(date +%Y%m%d-%H%M%S)" \
  --template-file-gcs-location=gs://my-bucket/templates/my-pipeline.json \
  --region=us-central1 --enable-streaming-engine --max-workers=20 --num-workers=2 \
  --additional-experiments=streaming_mode_at_least_once \
  --parameters=...

# Retune a running job with zero downtime (Streaming Engine jobs only):
gcloud dataflow jobs update-options JOB_ID --region=us-central1 \
  --min-num-workers=5 --max-num-workers=20

# Retire it without losing in-flight data (streaming only):
gcloud dataflow jobs drain JOB_ID --region=us-central1
```

Drain preserves buffered data and fires all open-window triggers; cancel is immediate and may
lose in-flight data; neither is the same operation as an in-place **update** (`--update
--transform-name-mappings`, gated by a compatibility check that blocks side-input topology
changes). Streaming Engine and Dataflow Prime (vertical autoscaling, right fitting) are both
opt-in-by-language, not universally default-on — check the snapshot table above before assuming
either is active. Full drain/cancel/update semantics, Streaming Engine/Prime enablement per
language, FlexRS, DLQ + reprocessing design, and reading system-lag vs data-freshness apart →
`references/ops-autoscaling-reliability.md`.

## Production checklist / pitfalls that actually bite

- **Choosing `STREAMING_INSERTS` (or its Python equivalent) for a new pipeline.** It's the
  unbounded-input default if you set no method at all — always set `STORAGE_WRITE_API`
  explicitly; the connector does not upgrade you to it silently.
- **Conflating the two exactly-once axes.** BigQueryIO's write method and Dataflow's
  `streaming_mode_at_least_once`/`exactly_once` are independent flags. Relaxing one without
  realizing the other is still strict (or vice versa) leads to either surprise duplicates or
  surprise cost — set both deliberately.
- **`STORAGE_WRITE_API` stream-quota exhaustion** on a batch job at 1,000+ vCPUs, or a streaming
  job auto-sharding against many destination tables — Beam doesn't throttle batch write-stream
  count for you. Switch to at-least-once or cut destination cardinality before you hit the wall.
- **Draining a pipeline with a looping timer that never stops re-arming.** The drain may never
  complete — design timers with an exit condition, or plan to `cancel` that job instead.
- **JS UDFs assuming Node.js.** Nashorn has no `console.log`, no `Number.isNaN` (use global
  `isNaN`), no `require`/npm. Test locally with `jjs --language=es6` before deploying.
- **Python UDFs assuming pip is available.** Stdlib + Beam only — a UDF needing `requests` or
  `pandas` is a sign to write a custom transform, not fight the sandbox.
- **BigQuery CDC on a table missing `CREATE_NEVER`/a primary key**, or trying `WRITE_TRUNCATE`
  on a CDC-enabled table (rejected outright) — pre-create the table with a `PRIMARY KEY NOT
  ENFORCED` and write with `CREATE_NEVER` + `WRITE_APPEND`.
- **Assuming `gcloud dataflow jobs update` exists.** It doesn't — in-flight autoscaling changes
  go through `jobs update-options`; a code/graph update goes through `flex-template run --update`
  or `jobs run --update`, a structurally different operation gated by a compatibility check.
- **Force-cancelling repeatedly.** Leaked Compute Engine instances accumulate against quota;
  reserve `--force` for a job stuck at least 30 minutes after a regular cancel.
  Instead, investigate why the job is stuck.
- **Side inputs materialized as `asList`/`asMap`/`asSingleton` on a large or high-cardinality
  dataset.** They must fit in memory per window; use `asIterable`/`asMultimap`, or restructure
  as a `CoGroupByKey` join.
- **No dead-letter destination wired up at all.** A UDF or transform that throws with nowhere
  to route the failure either stalls the pipeline on retry or silently drops data — always give
  a template's `outputDeadletterTable`/equivalent an explicit value rather than relying on a
  default naming convention.
- **Streaming Engine's 60 GB-per-key open-window state limit.** A single hot key accumulating
  more than that in open-window aggregation state fails regardless of overall pipeline capacity
  — key more granularly or window more tightly for high-skew keys.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/beam-model-windowing.md` | Choosing a window/trigger/accumulation strategy, writing a stateful `DoFn` with timers, or wiring a side input — for either a batch or streaming pipeline. |
| `references/templates-classic-vs-flex.md` | Deciding classic vs Flex vs Beam YAML, building/running a Flex Template end to end, or writing `metadata.json`. |
| `references/streaming-to-bigquery.md` | Picking a BigQueryIO write method, wiring the Pub/Sub-CDC or Kafka-to-BigQuery template, implementing native BigQuery CDC upsert/delete, or designing dedup. |
| `references/udfs-and-transforms.md` | Writing a JS/Python UDF, routing UDF failures to a DLQ, or building hand-rolled dead-lettering in a custom pipeline. |
| `references/ops-autoscaling-reliability.md` | Enabling Streaming Engine/Dataflow Prime, tuning autoscaling, choosing drain vs cancel vs update, or reading system-lag/data-freshness metrics. |

Cite the primary sources when giving authoritative answers: `docs.cloud.google.com/dataflow`,
`beam.apache.org/documentation`, the `GoogleCloudPlatform/DataflowTemplates` repo READMEs, and
`gcloud dataflow ... --help` against the operator's actual installed SDK version — Dataflow's
flag surface (Runner v2/Portable Runner naming, `update-options` hint flags, Flex Template base
image labels) has shifted release to release even across 2026.
