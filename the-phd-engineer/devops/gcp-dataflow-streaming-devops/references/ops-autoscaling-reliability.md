# Production ops — Streaming Engine, Prime, autoscaling, drain/cancel/update, monitoring, cost

Table of contents: [Streaming Engine](#streaming-engine) · [Dataflow Prime and right fitting](#dataflow-prime-and-right-fitting) · [Horizontal autoscaling](#horizontal-autoscaling) · [Dataflow's own at-least-once vs exactly-once streaming mode](#dataflows-own-at-least-once-vs-exactly-once-streaming-mode) · [FlexRS](#flexrs-batch-cost-optimization) · [Drain vs cancel vs force-cancel](#drain-vs-cancel-vs-force-cancel) · [Updating a running pipeline](#updating-a-running-pipeline) · [Runner v2 / Portable Runner](#runner-v2--portable-runner-naming) · [DLQ and reprocessing](#dlq-and-reprocessing) · [Monitoring](#monitoring) · [Cost](#cost)

## Streaming Engine

Streaming Engine moves shuffle, state, and windowing bookkeeping off the worker VMs and into the Dataflow service backend, instead of holding it in worker memory/Persistent Disk. Effect: smaller, cheaper workers; more responsive horizontal autoscaling (the service can see queue depth directly, rather than inferring it from worker-side signals); no worker redeploy needed for Google-side service updates.

**Default-on status by SDK** (verify against your pinned SDK version before assuming):
| SDK | Default |
|---|---|
| Java | Opt-in — set `--enableStreamingEngine` (SDK 2.11.0+) or gcloud's `--enable-streaming-engine` |
| Python 3, SDK 2.21.0+ | On by default; **cannot be disabled** on SDK 2.45.0+ for streaming pipelines |
| Go, SDK 2.33.0+ | On by default; disable with `--experiments=disable_streaming_engine` if truly needed |

**Enabling/disabling**: Java `--enableStreamingEngine` / `--experiments=enable_streaming_engine` (SDK 2.10.0 only); Python/Go `--experiments=disable_streaming_engine` to opt out where still possible; gcloud `--enable-streaming-engine` (build or run) / `--additional-experiments=disable_streaming_engine`.

**Hard limits and gotchas:**
- **Cannot flip on for a running job** — enabling Streaming Engine requires a drain-and-restart (or a fresh launch), not an in-place update.
- **60 GB per key** cap on aggregated input data for open windows — a single hot key accumulating more than that in open-window state will fail, independent of overall pipeline scale.
- **No `--zone`** — Streaming Engine jobs must use `--region`, not zonal placement.
- **Billing**: legacy data-processed billing (metered by GB shuffled through the service) is still the default unless you opt into **resource-based billing** (`--dataflowServiceOptions=enable_streaming_engine_resource_based_billing`), which meters Streaming Engine Compute Units (SEUs) alongside plain worker vCPU/memory — resource-based billing is also the mode `streaming_mode_at_least_once` requires automatically.

## Dataflow Prime and right fitting

**Dataflow Prime** is Dataflow's compute/state-separated, more autonomous execution mode — GA, and the vehicle for **vertical autoscaling** (dynamically resizing worker *memory* to fit the pipeline, distinct from horizontal autoscaling's worker *count*). Prerequisite: enable the Cloud Autoscaling API on the project.

| SDK | Flag |
|---|---|
| Java | `--dataflowServiceOptions=enable_prime` |
| Python 2.29.0+ | `--dataflow_service_options=enable_prime` |
| Python 2.21.0–2.28.0 | `--experiments=enable_prime` |
| Go | `--dataflow_service_options=enable_prime` |

Append `=false` to disable. Vertical autoscaling is **on by default for new streaming Prime jobs**; for the best experience pair it with Streaming Engine (not required, but recommended). **Prime does not support**: custom `--worker_machine_type` selection, VPC Service Controls together with vertical autoscaling, SSH into worker VMs, or FlexRS — know these before committing a workload that needs any of them.

**Right fitting** lets different *stages* of one pipeline use different resources instead of one machine type sized for the hungriest stage — set per-transform resource hints:
- `min_ram` — minimum RAM (GB, aggregate across a worker's vCPUs)
- `cpu_count` — vCPUs per worker
- `accelerator` — `"type:GPU_TYPE;count:N;machine_type:TYPE"` for GPU-needing stages

Batch pipelines activate right fitting automatically the moment you attach a resource hint. **Streaming** right fitting needs an explicit `--experiments=enable_streaming_rightfitting` and **requires horizontal autoscaling enabled** — it was extended from batch-only to streaming as one of the 2025 Dataflow feature pushes. Not supported: FlexRS, the Go SDK, or the `worker_accelerator` service option; "Auto VM Selection" (automatic machine-type picking when you set `min_ram`/`cpu_count` without an accelerator) is incompatible with Dataflow Prime specifically. If you mix GPU stages, keep NVIDIA driver versions consistent across the whole pipeline.

## Horizontal autoscaling

**Batch**: on by default, re-evaluates worker count roughly every 30 seconds based on estimated remaining work; the relationship is sublinear (doubling the backlog doesn't double the worker count), and Dataflow holds or shrinks worker count when average CPU is under ~5% or when the source/sink can't usefully parallelize further (e.g., writing to a fixed set of existing GCS files, reading one non-splittable compressed file).

**Streaming**: automatic once Streaming Engine is enabled. Without Streaming Engine, enable explicitly:
```bash
# Java
--autoscalingAlgorithm=THROUGHPUT_BASED --maxNumWorkers=N
# Python / Go
--autoscaling_algorithm=THROUGHPUT_BASED --max_num_workers=N
```
`--max_num_workers`/`--maxNumWorkers` defaults to 2,000 if unset; set a lower bound with `--dataflow-service-options=min_num_workers=N`; disable autoscaling entirely with `--autoscaling_algorithm=NONE` and a fixed `--num_workers`/`--numWorkers`.

**Adjusting a running streaming job's autoscaling bounds in-flight** — this is the one true "no redeploy" update Dataflow supports, and it uses a dedicated subcommand, **not** `gcloud dataflow jobs update` (that subcommand does not exist — the actual command group is `archive | cancel | describe | drain | list | run | show | update-options`):
```bash
gcloud dataflow jobs update-options JOB_ID \
  --region=us-central1 \
  --min-num-workers=5 --max-num-workers=20
```
Also supports `--worker-utilization-hint=0.7` (nudge the target CPU-utilization horizontal autoscaling scales toward) and `--unset-worker-utilization-hint` (revert to the default target). **Only Streaming Engine jobs support this** — attempting it against a batch job or a non-Streaming-Engine ("Streaming Appliance") job fails outright. Allow a few minutes for a change to take effect.

## Dataflow's own at-least-once vs exactly-once streaming mode

Distinct from — and orthogonal to — BigQueryIO's write-method choice (`references/streaming-to-bigquery.md` covers that axis in depth). This flag controls the **pipeline's own internal processing guarantee**:

| Mode | Behavior |
|---|---|
| **Exactly-once** (default) | Deterministic key-based shuffling + persistent-store reads for dedup. Strongest guarantee, most expensive, most exposed to straggler-induced head-of-line blocking. |
| **At-least-once** | Skips persistent-store dedup reads; uses a least-loaded-key shuffle strategy for better load balancing and throughput consistency under stragglers. Duplicates possible in output/intermediate stages. |

Enable: Java `--dataflowServiceOptions=streaming_mode_at_least_once`; Python/Go `--dataflow_service_options=streaming_mode_at_least_once`; gcloud template run `--additional-experiments=streaming_mode_at_least_once`. Mutually exclusive with `streaming_mode_exactly_once`; GA; requires Streaming Engine with resource-based billing (auto-enabled alongside it). Best fits: map-only/idempotent ETL, Pub/Sub-sourced pipelines (at-least-once reading is specifically optimized here), and any sink doing its own dedup (BigQuery CDC upsert, `INSERT ... ON CONFLICT`-style destinations). Avoid it for pipelines that must produce exact aggregates or perform non-idempotent side effects per element.

## FlexRS (batch cost optimization)

Flexible Resource Scheduling trades job-start-time flexibility for cost — Dataflow picks the best time to start within a delay window and runs a mix of preemptible and regular VMs, using the Dataflow Shuffle service (no Persistent Disk spend for shuffle data as a side effect):
```bash
--flexrs_goal=COST_OPTIMIZED   # pipeline option
# or, for gcloud flex-template run:
--flexrs-goal=COST_OPTIMIZED   # or SPEED_OPTIMIZED
```
Batch-only; **not compatible with Dataflow Prime**. Real-world reports (Google's own genomics variant-transform case study) cite roughly **50% cost reduction**. Good fit for non-time-critical, non-interactive batch (nightly/monthly jobs); wrong fit for anything with an SLA measured in minutes.

## Drain vs cancel vs force-cancel

Verified directly against the installed CLI (`gcloud dataflow jobs {drain,cancel} --help`):

| | Cancel | Drain | Force-cancel |
|---|---|---|---|
| Command | `gcloud dataflow jobs cancel JOB_ID` | `gcloud dataflow jobs drain JOB_ID` | `gcloud dataflow jobs cancel JOB_ID --force` |
| Applies to | Batch and streaming | **Streaming only** | Batch and streaming |
| In-flight data | May be lost — processing halts immediately, resources shut down fast | Preserved — "stops accepting new inputs... watermark advances to infinity... elements already in the pipeline continue to be processed" (from `jobs drain --help`) | May be lost, and worker VMs "are not necessarily released" — can leak |
| Open windows | N/A (halted) | Closed immediately, all triggers fire — partial/incomplete results for windows still accumulating | N/A |
| When to use | Data loss acceptable, want it stopped now | Preventing data loss matters, standard way to retire a streaming job | Regular cancel has been tried and the job has been stuck for **at least 30 minutes** |

**Drain gotchas**: not supported for batch pipelines; a pipeline with a **looping timer with no natural exit condition may never finish draining** (Dataflow explicitly documents this) — design timers to eventually stop re-arming, or accept you'll need `cancel` for that job. Splittable DoFns must support truncation to drain cleanly. A window drained mid-accumulation (say, at minute 34 of a 60-minute fixed window) fires with partial data; if you immediately restart a replacement job reading the same source from the same point, you risk that same window re-materializing and double-processing/overwriting output — consider a **snapshot** before draining if you need a clean resume point. Repeated `--force` cancels accumulate leaked Compute Engine instances against your quota — treat force-cancel as a last resort, not a habit.

## Updating a running pipeline

Three distinct mechanisms, from lightest to heaviest:

**1. In-flight worker-count/utilization tuning** (no code change, no restart) — `gcloud dataflow jobs update-options`, covered above.

**2. In-place replacement update** (new code, same job identity, Dataflow drains the old job and hands off to the new one) — requires Streaming Engine and passes a mandatory **compatibility check**:
```bash
# Classic/template-based, Java/Python direct submission:
python pipeline.py --update --job_name=existing-job-name --runner=DataflowRunner --project=$PROJECT --region=$REGION

# Flex Template:
gcloud dataflow flex-template run existing-job-name \
  --template-file-gcs-location=gs://my-bucket/templates/my-pipeline.json \
  --region=$REGION --update \
  --transform-name-mappings='{"oldTransformName":"newTransformName"}'
```
The compatibility check fails (blocking the update) on structural changes — most notably **adding or removing side inputs on an existing step**, and other topology changes that would invalidate in-flight state/watermark tracking. `--transform-name-mappings` is how you tell Dataflow "this renamed transform is really the same logical step" when you've refactored code without changing behavior — omit it and an innocuous rename can register as an incompatible topology change.

**3. Automated stop-and-replace** (2026-era addition, for cases where the compatibility check would otherwise force a manual drain-then-relaunch):
```bash
gcloud dataflow jobs run new-job-name \
  --gcs-location=... \
  --additional-experiments=parallel_replace_job_name=OLD_JOB_NAME \
  --additional-experiments=parallel_replace_job_max_stop_duration=30m
```
Launches the new job immediately while the old one drains in parallel in the background; the new job must start at least 2 minutes after the old one to avoid a duplicate-parallel-update race. If the source is Pub/Sub, reusing the **same subscription** across old and new jobs during the overlap window is a documented correctness risk (both jobs pulling from one subscription) — use separate subscriptions on the same topic, or accept the brief overlap risk consciously.

## Runner v2 / Portable Runner naming

As of Beam 2.74+, Google renamed "Dataflow Runner v2" to the **Portable Runner**, and the legacy JVM-native runner to the **Non-Portable Runner** (the streaming-specific legacy runner is also called the "Streaming Java Runner" in some UI/log strings) — same underlying architectures, new names. Flags changed alongside the rename:

| SDK range | Enable Portable Runner | Disable (fall back to Non-Portable) |
|---|---|---|
| Beam 2.74+ | `enable_portable_runner` (batch) | `disable_portable_runner` (batch) / `enable_streaming_java_runner` (streaming) |
| Beam ≤2.73 | `use_runner_v2` | `disable_runner_v2` |

Default-on rules: **Java batch** — on by default from SDK 2.54.0+. **Java streaming** — no forced default; the legacy Non-Portable/Streaming-Java runner remains a live, explicitly selectable option for high-scale Java streaming jobs (see the Kafka-latency caveat in `references/streaming-to-bigquery.md`). **Python** — on by default from 2.21.0+, and the **only** available runner from 2.45.0+ (no opt-out). **Go** — the Portable Runner is the only runner; there never was a non-portable Go path. The Portable Runner **requires Streaming Engine** for any streaming job, and known gaps as of this writing include `MapState`/`SetState` and `AfterSynchronizedProcessingTime` being unsupported under it for Java streaming — verify current support before depending on either in a Portable-Runner Java streaming job.

## DLQ and reprocessing

Two independent layers, both worth having:
- **Pub/Sub-level DLQ** — a dead-letter topic configured on the subscription itself, catching messages Pub/Sub could not get acknowledged after `maxDeliveryAttempts` (typically tuned 5–10: too low DLQs transient blips, too high wastes latency retrying doomed messages).
- **Application-level DLQ** — inside Dataflow, for records successfully delivered but that failed UDF/transform logic or a sink write (`references/udfs-and-transforms.md` for the pattern).

Monitor **DLQ growth rate**, not absolute count — a sudden spike is almost always an upstream schema change or bad deploy, worth paging on; a slow background trickle of one-off malformed records usually isn't. Build an explicit reprocessing path (a batch job or a second streaming pipeline reading the DLQ table/topic) for after the root cause is fixed, rather than manually re-publishing records ad hoc.

## Monitoring

Two headline streaming metrics, and they mean different things:
- **System lag** — how far behind real-time the pipeline is; the single most load-bearing number for "is this streaming job healthy." A system lag of 30s means data is, on average, processed ~30s after it arrived.
- **Data freshness** — the gap between an element's event-time timestamp and when it was actually processed, tracked as the *maximum* delay across in-flight elements (since Dataflow processes many elements in parallel, one straggler dominates the chart).

Reading them together: **both climbing monotonically** → the pipeline is stuck (a stage is wedged, not just slow). **Data freshness climbing while backlog bytes stay flat** → one or more work items are stuck (a poison-pill record, a hung external call in a `DoFn`) rather than the whole pipeline being under-provisioned. **Backlog bytes climbing** with source-side event timestamps diverging from the watermark → a genuine source-side bottleneck (undersized Kafka partitions, a slow upstream producer), not a Dataflow-side problem — check the source before touching worker counts. The **data-freshness-by-stage** breakdown in the Dataflow monitoring UI flags "potential slowness" vs "potential stuckness" per stage, which is usually the fastest way to narrow down which transform to investigate first. All of this is queryable as Cloud Monitoring metrics (`dataflow.googleapis.com/job/*`) for programmatic alerting, not just the Console UI.

## Cost

Dataflow bills via **Data Compute Units (DCUs)** — a metering unit folding together vCPU, memory, and either Dataflow Shuffle data processed (batch) or Streaming Engine data processed (streaming), plus Persistent Disk billed separately. Streaming Engine's *resource-based* billing mode (opt-in, see above) instead charges Streaming Compute per-vCPU-hour and Streaming State/I-O per-GB-hour directly.

Default worker shapes: batch workers default to 1 vCPU / 3.75 GB memory / 250 GB PD (or just 25 GB PD if using the Shuffle service, since shuffle data no longer lives on worker disk); streaming workers default to 4 vCPU / 15 GB memory / 400 GB PD (30 GB with Streaming Engine, same disk-offload logic). Levers, cheapest-to-implement first: enable **Streaming Engine** (smaller worker disks, better autoscaling responsiveness); consider **Dataflow's at-least-once streaming mode** if duplicates are tolerable (up to 50–70% reported for compatible ETL jobs — see `references/streaming-to-bigquery.md`); use **FlexRS** for non-urgent batch (~40% discounted vCPU/memory rate via the preemptible+regular VM mix, independent of the ~50% end-to-end case-study number cited above which also credits Shuffle-service disk savings); apply **right fitting** so oversized stages don't set the machine type for the whole pipeline; and treat **committed use discounts** as a lever once workload volume is predictable enough to commit against.

The **Dataflow Shuffle service** (batch's analog to Streaming Engine — moves `GroupByKey`/`CoGroupByKey`/`Combine` shuffle off worker VMs and into the service backend) is opt-in via `--experiments=shuffle_mode=service` and requires `--region` (no `--zone`); it's the same underlying mechanism FlexRS leans on for its PD savings, and worth enabling on any large batch job independent of FlexRS for the CPU/memory/disk relief alone.
