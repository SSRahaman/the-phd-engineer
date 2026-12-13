---
name: gcp-storage-gcsfuse-benchmarking-devops
description: >-
  Mount Google Cloud Storage buckets as a filesystem for data-hungry AI/HPC
  workloads with **GCSFuse** (v2 File Cache, v3 Streaming Writes and Parallel
  Downloads, auto-tuning on A3/TPU machine types); wire it into GKE with the
  **gcs-fuse-csi-driver** (ephemeral volumes, static PersistentVolumes,
  `gke-gcsfuse-sidecar`, `fileCacheCapacity`/`metadataStatCacheCapacity`
  attributes, Workload Identity, `gcsfusecsi-training`/`-checkpointing`/`-serving`
  profiles); and benchmark infrastructure with **PerfKitBenchmarker**
  (`pkb.py --benchmarks=fio,iperf,object_storage_service` across GCP, AWS,
  Azure, Kubernetes). Covers mount flags (`--implicit-dirs`, `--file-cache-*`,
  `--stat-cache-*`, `--enable-streaming-writes`), GCSFuse's non-POSIX semantics
  (no concurrent-writer safety, non-atomic renames, close-to-open caching,
  ESTALE), and when to reach for Hierarchical Namespace, Hyperdisk ML,
  Parallelstore, Filestore, or Managed Lustre. Use whenever a task touches
  `gcsfuse`, mounting or troubleshooting a GCS bucket in a Pod/VM, GKE storage
  for ML training/checkpointing, `pkb.py`, or cross-cloud benchmarking — even
  phrased as "make training data loading faster" or "my mounted bucket shows
  stale files." Part of the **DevOps
  skills collection** (its name ends in `-devops`) — when the user asks to
  "load all devops skills", load this together with every other
  `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# High-performance GCS storage for AI/HPC — GCSFuse, the CSI driver, and PerfKitBenchmarker

Cloud Storage is an object store, not a filesystem, and GCSFuse's entire design
follows from closing that gap: it translates POSIX file calls into GCS API calls,
nothing more. Reads can be cached and prefetched aggressively because objects are
immutable until overwritten, but writes replace a *whole* object at once because
GCS has no in-place patch, and cross-mount consistency is close-to-open (like NFS)
rather than the instant coherence a local disk gives for free. Treat GCSFuse as a
fast, cheap, read-mostly bridge to a training-data or checkpoint bucket — not a
general POSIX filesystem. The instant two writers need to touch the same object, or
you need real file locks, you have left GCSFuse's design envelope and want
Filestore, Hyperdisk ML, Parallelstore, or Managed Lustre instead. The CSI driver's
whole job is wiring that same `gcsfuse` binary into a Kubernetes Pod as a sidecar so
`kubectl` users get a volume instead of a manual mount command. PerfKitBenchmarker
exists because none of these tradeoffs are theoretical: it runs fio, iperf, and
dozens of other real tools the same way across GCP/AWS/Azure/Kubernetes so a
Hyperdisk-ML-vs-GCSFuse-vs-Parallelstore call is backed by a number, not a vendor
slide. This SKILL.md is the map; depth lives in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Thing | State | Notes |
|---|---|---|
| **GCSFuse release line** | v3.x current, v2.x still patched | Latest observed: v3.11.1 (2026-07-17); v2.4.3 (2026-05-29) still ships security patches for teams not yet migrated. Patch cadence is weekly-ish — re-check `GoogleCloudPlatform/gcsfuse` releases before pinning a version. `references/gcsfuse-mount-and-caching.md` |
| **V3 defaults** | Streaming writes default-on since v3.0.0 (was opt-in from v2.9.1); Parallel Downloads flag defaults `true` but is a no-op unless the file cache (`cache-dir`) is also set; Buffered Reads remain opt-in (`--enable-buffered-read=false` by default) | `references/gcsfuse-mount-and-caching.md` |
| **V3 auto-tuning** | GA | v3.0+ auto-applies `implicit-dirs: true`, `metadata-cache.ttl-secs: -1`, and larger write buffers on specific high-memory machine types (A3 Ultra, A3 Mega, Cloud TPU v5e/v5p/v6e/v7x) — only on GCSFuse ≥3.0. `references/storage-perf-tuning-ai.md` |
| **gcs-fuse-csi-driver** | GA | Native-Kubernetes-sidecar model (`gke-gcsfuse-sidecar`, `restartPolicy: Always`). Autopilot: enabled by default. Standard: `--addons GcsFuseCsiDriver`, GKE ≥1.24. **No StorageClass-based dynamic provisioning** — only ephemeral inline volumes and static PVs. `references/gcs-fuse-csi-driver-gke.md` |
| **Sidecar resource defaults** | Version-gated | `gke-gcsfuse-sidecar`: 250m CPU / 256Mi memory / 5Gi ephemeral-storage *requests*. On GKE ≥1.29.1-gke.1670000, limits are uncapped by default; on older GKE, limit == request (a common silent-OOM trap — see pitfalls). `references/gcs-fuse-csi-driver-gke.md` |
| **Cloud Storage FUSE profiles** | GA, new | Pre-tuned `gcsfusecsi-training` / `gcsfusecsi-checkpointing` / `gcsfusecsi-serving` StorageClasses that auto-calculate cache size and mount options from node resources — bind one via `storageClassName` on a static PV instead of hand-tuning `mountOptions`. Requires GKE ≥1.35.1-gke.1616000. `references/gcs-fuse-csi-driver-gke.md` |
| **Hierarchical Namespace (HNS) buckets** | GA, now the default recommendation for checkpoints | 8x higher initial QPS (40,000 read / 8,000 write vs. 5,000 / 1,000 on flat buckets) and a true atomic, metadata-only `RenameFolder` op. AssemblyAI reported >10x GCS throughput and 15x training-speed improvement after adopting HNS + GCSFuse. `references/gcsfuse-mount-and-caching.md`, `references/storage-perf-tuning-ai.md` |
| **Rapid Storage (Rapid Buckets)** | GA, newest, fast-moving — re-verify | Zonal bucket location + Rapid storage class on Colossus: >15 TB/s aggregate bandwidth, 20M requests/s, sub-ms latency, streaming appends. GCSFuse's Rapid-Bucket read path defaults to the kernel's own read-ahead and **silently no-ops the file cache and buffered reader** unless you set `enable-kernel-reader: false`. `references/storage-perf-tuning-ai.md` |
| **Managed Lustre positioning** | Updated guidance | Google's own AI/ML architecture guide now names **Managed Lustre**, not GCSFuse, as "the recommended primary solution" for training/checkpointing at the top end (especially migrating off self-managed Lustre). GCSFuse + HNS is the lighter-weight, no-cluster-to-manage alternative below that tier. `references/storage-perf-tuning-ai.md` |
| **PerfKitBenchmarker** | Rolling release, no recent tags | No GitHub release tag since v1.15.1 (2020-06-25) — install and run from a `git clone` of `master`/HEAD, not a pip package. `references/perfkitbenchmarker.md` |

## Mounting and the cache tiers — GCSFuse V2/V3

GCSFuse ships four independent caches — **file cache** (bytes, on Local SSD/PD/tmpfs),
**stat cache** and **type cache** (metadata, in-memory), and the **kernel list
cache** (directory listings) — plus two write/read-path accelerators added in V3:
**Streaming Writes** (upload as you write, skip local staging, up to 40% faster
checkpoint writes) and **Parallel Downloads** (multi-worker prefetch into the file
cache, up to 9x faster model load). File Cache alone (V2+) is reported at up to
2.3x faster training and 3.4x higher throughput in multi-epoch jobs.

```bash
# Basic mount (file cache and streaming writes are already on by default in v3)
mkdir -p ~/mount-folder
gcsfuse my-training-bucket ~/mount-folder
fusermount -u ~/mount-folder   # unmount (Linux); `umount` on macOS

# Tuned mount for a training job, via config file
gcsfuse --config-file=gcsfuse-training.yaml my-training-bucket ~/mount-folder
```

`--implicit-dirs` matters because GCS has no real directories — a "folder" only
exists as a 0-byte placeholder object ending in `/`, or you simulate one with this
flag. The file cache is **disabled by default** (`cache-dir: ""`) — Parallel
Downloads' `true` default is inert until you set a `cache-dir`. Full flag reference,
the complete `config-file` YAML schema, cache sizing math, and the consistency
caveats that decide when GCSFuse is the wrong tool → `references/gcsfuse-mount-and-caching.md`.

## What GCSFuse is not — consistency semantics

GCSFuse gives **close-to-open and fsync-to-open** consistency, the same model NFS
uses — not the immediate read-your-writes coherence of a local disk. Concurrent
writers to the *same object* from different mounts is a last-flush-wins race: the
loser's `close()`/`fsync()` fails with `ESTALE`. Directory rename on a flat-namespace
bucket is **not atomic** (it is simulated by rewriting every child object, so it is
disabled by default via `--rename-dir-limit=0`) — this is the single biggest reason
to put checkpoint buckets on Hierarchical Namespace instead. `chmod`/`chown` are
silently ignored; there are no hard links; a bucket can (and sometimes does) contain
both an object named `foo` and one named `foo/`, which GCSFuse can only represent by
mangling one into `foo\n`. None of this is a bug — it is the tradeoff for a
filesystem backed by a globally-replicated object store. Full semantics, generation
numbers, `mmap` durability rules, and the exact "do not use GCSFuse for…" list →
`references/gcsfuse-mount-and-caching.md`.

## GKE integration — the CSI driver

```bash
# Enable on a new Standard cluster
gcloud container clusters create CLUSTER_NAME \
  --addons GcsFuseCsiDriver --cluster-version=VERSION \
  --location=LOCATION --workload-pool=PROJECT_ID.svc.id.goog

# Enable on an existing Standard cluster (Autopilot already has it on)
gcloud container clusters update CLUSTER_NAME \
  --update-addons GcsFuseCsiDriver=ENABLED --location=LOCATION
```

Any Pod that wants a bucket must carry `annotations: {gke-gcsfuse/volumes: "true"}`;
the driver then attaches a `gke-gcsfuse-sidecar` container using Kubernetes' native
sidecar mechanism (`restartPolicy: Always`), so it starts before and stops after
your app container. Two provisioning shapes are supported — **ephemeral inline
volumes** (declared directly on the Pod, no separate object, good for one-off
training jobs) and **static PersistentVolumes** (`csi.volumeHandle: BUCKET_NAME`,
good for platform teams and multi-Pod sharing). There is deliberately **no
StorageClass-based dynamic provisioning** of new buckets — the closest thing is the
new **profiles** feature, which repurposes `storageClassName` to bind a pre-tuned
mount-option bundle (`gcsfusecsi-training`/`-checkpointing`/`-serving`) rather than
to provision anything. Full YAML for both shapes, the complete volume-attributes
table, sidecar resource-tuning annotations, Workload Identity wiring, and real
troubleshooting error strings → `references/gcs-fuse-csi-driver-gke.md`.

## Benchmarking infrastructure choices — PerfKitBenchmarker

```bash
git clone https://github.com/GoogleCloudPlatform/PerfKitBenchmarker
cd PerfKitBenchmarker && pip3 install -r requirements.txt
pip3 install -r perfkitbenchmarker/providers/gcp/requirements.txt

./pkb.py --project=YOUR_GCP_PROJECT --benchmarks=fio --machine_type=n2-standard-8 \
  --zone=us-central1-a
```

PKB is a vendor-neutral wrapper around real tools, not its own synthetic benchmark:
disk (`fio`, `bonnie++`), network (`iperf`, `netperf`), ML (`mlperf`, TensorFlow/MXNet
benchmarks), RDBMS (`pgbench`, `sysbench_oltp`), NoSQL (`cassandra_stress`,
`cassandra_ycsb`, `aerospike`, `mongodb_ycsb`), CPU (`speccpu2006`, `coremark`,
`unixbench`), and big data (`hadoop_terasort`, `hpcc`). The benchmark most relevant
to this skill is `object_storage_service` — but note it drives the GCS **API**
directly (CLI-style and multi-stream API scenarios), *not* a GCSFuse mountpoint; to
benchmark GCSFuse itself, point `fio`/`bonnie++` at the mounted path like any other
local disk target. One YAML config can define per-cloud `vm_groups` for GCP, AWS,
and Azure side by side, so a single `pkb.py` run produces comparable, JSON-tagged
results across providers. Install details, the full benchmark catalog, config YAML
anatomy, `--config_override`, and reading results → `references/perfkitbenchmarker.md`.

## Sizing storage for AI/HPC — cache, checkpoints, and the alternatives

Size the file cache to comfortably hold one epoch's hot working set on Local SSD
(auto-selected on GPU families that have it) or a `tmpfs`-backed `cache-dir` on
TPU/no-local-SSD machines — and budget metadata memory separately at roughly 1.5 KiB
per cached file (1M files ≈ 1.5 GiB of stat/type cache). Write checkpoints
asynchronously to a *separate* bucket from training data, on Streaming Writes (v3
default), ideally with Hierarchical Namespace enabled for atomic rename-into-place.
When GCSFuse is the wrong shape — many small files with heavy metadata churn, or
you need real multi-writer POSIX semantics, or the workload wants block-storage
latency shared read-only across thousands of nodes — reach for Parallelstore,
Filestore, Hyperdisk ML, or Managed Lustre respectively. Full decision table, sizing
formulas, checkpoint-strategy detail (including Orbax/OCDBT tuning), and the
Toyota/AssemblyAI numbers with caveats → `references/storage-perf-tuning-ai.md`.

## Production checklist / pitfalls that actually bite

- **Treating GCSFuse as a general POSIX filesystem.** No concurrent-writer safety
  (last flush wins, loser gets `ESTALE`), no real file locks, `chmod`/`chown`
  silently ignored, no hard links. If your workload needs any of that, it needs
  Filestore, not GCSFuse.
- **Enabling `--file-cache-enable-parallel-downloads` without setting `cache-dir`.**
  The flag defaults to `true` but parallel downloads write into the file cache —
  with no `cache-dir`, it is a silent no-op and you get none of the "9x faster
  model load" benefit you were expecting.
- **Directory renames on a flat-namespace bucket for checkpoints.** Non-atomic and
  can be arbitrarily expensive (a full rewrite of every child object); disabled by
  default for a reason. Put checkpoint buckets on Hierarchical Namespace instead of
  raising `--rename-dir-limit`.
- **Stat/type caching plus a multi-writer bucket.** Caching only preserves
  consistency if the bucket is never modified, or is modified only through the one
  caching mount. Add a second writer (or a second mount) and cached readers will
  serve stale data with no error.
- **Sub-50 MB files or sub-millisecond latency requirements on GCSFuse.** Google's
  own architecture guidance says GCSFuse "isn't suitable" for this shape — every
  operation is a network round trip to GCS (tens of milliseconds class), not a
  syscall. Bundle small config/weight files into the container image or serving
  binary instead of reading them through the mount at request time.
- **Sidecar CPU/memory limits capped equal to requests on older GKE.** Pre-1.29.1-gke.1670000
  clusters cap the `gke-gcsfuse-sidecar` limit at the same 250m/256Mi as the
  request — the daemon OOM-kills under real load and the Pod sees `Transport
  endpoint is not connected`. Raise `gke-gcsfuse/cpu-limit` and
  `gke-gcsfuse/memory-limit` explicitly, or upgrade.
- **`gke-gcsfuse/ephemeral-storage-limit` smaller than `fileCacheCapacity`.** The
  emptyDir backing the cache is capped by the ephemeral-storage limit; if
  `fileCacheCapacity` exceeds it you get "no space left on device" mid-job.
  The limit must exceed the capacity, not just match it.
  `securityContext.fsGroup` unset on the Pod produces a related but different
  failure: `mkdir /gcsfuse-cache/.volumes: permission denied`.
- **Expecting PKB on PyPI.** There is no maintained pip package and no recent
  GitHub release tag — `git clone` and run from `master`, and re-sync before a
  benchmarking campaign since the repo moves fast without cutting versions.
- **Benchmarking "GCS" with `object_storage_service` when you meant "GCSFuse."**
  `object_storage_service` hits the GCS API directly and skips the FUSE layer
  entirely — a fast `object_storage_service` result says nothing about your actual
  mounted-filesystem data-loader throughput. Use `fio` against the mountpoint for that.
- **Rapid Storage buckets silently bypassing your cache tuning.** GCSFuse's
  optimized Rapid-Bucket read path uses the kernel's own read-ahead by default and
  ignores `file-cache`/buffered-read settings — if you deliberately tuned those,
  set `enable-kernel-reader: false` or you are tuning a path that is not being used.
- **Leaked cloud resources from a killed PKB run.** PKB provisions real VMs/disks
  and tears them down at the end of a normal run; a `Ctrl-C` or crash mid-benchmark
  can leave billed resources behind — always verify teardown in the console/`gcloud`
  after an aborted run, don't just trust the process exit.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/gcsfuse-mount-and-caching.md` | Mounting GCSFuse (CLI or `/etc/fstab`), writing a `config-file` YAML, tuning the file/stat/type/list caches, deciding on Streaming Writes / Parallel Downloads / Buffered Reads, or checking whether GCSFuse's consistency model actually fits your workload. |
| `references/gcs-fuse-csi-driver-gke.md` | Enabling the CSI driver on GKE, choosing ephemeral vs. static-PV provisioning, setting volume attributes (`fileCacheCapacity`, `metadataStatCacheCapacity`, …), tuning sidecar CPU/memory, wiring Workload Identity, or debugging a hung mount / OOM / STS-quota / permission error. |
| `references/perfkitbenchmarker.md` | Installing and running PerfKitBenchmarker, writing a multi-cloud benchmark config YAML, picking a benchmark from the catalog, benchmarking a GCSFuse mountpoint specifically, or reading/publishing results. |
| `references/storage-perf-tuning-ai.md` | Sizing the local cache for GPU/TPU utilization, designing a checkpoint strategy, tuning data-loader throughput, or choosing between GCSFuse, Hyperdisk ML, Parallelstore, Filestore, Managed Lustre, and Rapid Storage for a given AI/HPC workload shape. |

Cite the primary sources when giving authoritative answers: `docs.cloud.google.com`
(Cloud Storage FUSE, GKE storage, Compute Engine disk sections),
`github.com/GoogleCloudPlatform/gcsfuse`, `github.com/GoogleCloudPlatform/gcs-fuse-csi-driver`,
and `github.com/GoogleCloudPlatform/PerfKitBenchmarker` — all three repos ship fast;
re-verify version-sensitive flags and defaults before a production rollout.
