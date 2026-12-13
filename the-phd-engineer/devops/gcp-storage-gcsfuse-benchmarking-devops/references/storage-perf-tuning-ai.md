# Storage performance tuning for AI/HPC — cache sizing, checkpoints, and picking the right tier

Synthesizes `docs.cloud.google.com/architecture/optimize-ai-ml-workloads-cloud-storage-fuse`,
`docs.cloud.google.com/storage/docs/cloud-storage-fuse/performance`, the Hyperdisk
ML, Parallelstore, Filestore, and Rapid Storage docs, and two public case studies
(Woven by Toyota, AssemblyAI). Verified 2026-07-18 — the storage-tier landscape here
(Rapid Storage GA, Managed Lustre positioning) is genuinely new for 2025-2026;
re-check before treating any of it as settled.

## Table of contents
1. [Sizing the cache tier for GPU/TPU utilization](#sizing-the-cache-tier-for-gputpu-utilization)
2. [Checkpoint strategy](#checkpoint-strategy)
3. [Data-loader throughput tuning](#data-loader-throughput-tuning)
4. [Decision table — which storage tier wins](#decision-table--which-storage-tier-wins)
5. [The alternatives in detail](#the-alternatives-in-detail)
6. [Real-world numbers, with caveats](#real-world-numbers-with-caveats)
7. [Benchmark the decision, don't guess](#benchmark-the-decision-dont-guess)

## Sizing the cache tier for GPU/TPU utilization

The goal is simple to state and easy to get wrong: the file cache needs to be big
enough that a GPU/TPU is never idle waiting on GCS after the first epoch. Concretely:

- **Machine families with Local SSD** (most A2/A3/G2 GPU families): GCSFuse and the
  CSI driver auto-select the Local SSD for `cache-dir`. Size `fileCacheCapacity` (or
  `file-cache.max-size-mb`) to comfortably hold at least one epoch's **hot working
  set** — if your shuffled shard rotation touches the whole dataset once per epoch
  and the dataset fits, set it to `-1` (unlimited, bounded only by the SSD itself);
  if the dataset is larger than local SSD, size to the largest chunk you can
  guarantee stays resident between accesses.
- **TPU and other machines without Local SSD**: back `cache-dir` with a `tmpfs`
  mount instead — this trades node RAM for cache capacity, so size it against total
  node memory, and remember the *separate* metadata cache budget below eats into
  the same pool if you're also being generous with stat/type cache TTLs.
- **Metadata memory, budgeted separately from the byte cache**: each cached file
  costs roughly **1.5 KiB** of stat/type cache memory. A dataset with 1M files
  needs on the order of 1.5 GiB just for metadata caching — this is easy to forget
  when you're focused on the (much larger) byte-cache number, and it's what makes
  `metadata-cache.ttl-secs: -1` (unlimited) a real memory commitment on
  million-file datasets, not a free win.
- **On A3 Ultra, A3 Mega, and Cloud TPU v5e/v5p/v6e/v7x**, GCSFuse v3.0+ auto-applies
  a tuned configuration (`implicit-dirs: true`, `metadata-cache.ttl-secs: -1`,
  larger write buffers) when it detects the machine type — verify you're actually
  on GCSFuse ≥3.0 before assuming this kicked in; the auto-tuning does not apply retroactively.
- **Network-bound multi-NIC machines (A4X and similar)**: enabling Receive Flow
  Steering (RFS, `rps_flow_cnt_per_queue: 65536` per-queue) can raise throughput up
  to 40% — but mostly helps multi-flow workloads; a single-threaded reader won't
  see much benefit from RFS alone and should look at Parallel Downloads instead.

## Checkpoint strategy

- **Write checkpoints to a bucket separate from your training-data bucket.** This
  is a blast-radius/security boundary, not a performance optimization — it stops a
  checkpoint-bucket misconfiguration from exposing raw training data and vice versa.
- **Streaming Writes** (GCSFuse v3 default) uploads checkpoint data as it's written
  instead of fully staging it to local disk first — up to 40% faster for large
  sequential checkpoint writes, and it removes the local-disk headroom requirement
  the old staged path needed.
- **Put the checkpoint bucket on Hierarchical Namespace.** Checkpoint frameworks
  commonly write to a temp path and atomically rename into place on success — on a
  flat-namespace bucket that rename is simulated (non-atomic, potentially very
  expensive); on HNS it's a true atomic, metadata-only `RenameFolder` call. Google's
  own benchmark reports up to 20x faster checkpoint writes on HNS vs. flat.
- **Orbax/OCDBT users**: tune `ocdbt_target_data_file_size` to roughly 200 MiB.
  OCDBT's default chunking can otherwise produce pathologically many tiny objects
  per checkpoint, which then pays the per-object request-latency tax at both write
  and restore time.
- **`rename-dir-limit`**: if you cannot move a non-HNS checkpoint bucket to HNS,
  raise `rename-dir-limit` to something bounded (Google's own guidance cites
  200,000) rather than leaving simulated renames unbounded — but treat this as a
  stopgap, not the fix.
- **At thousands-of-nodes training scale, look at GKE Multi-Tier Checkpointing**
  (GA, requires GKE ≥1.32.4-gke.1415000, enabled via the `HighScaleCheckpointing`
  addon) instead of hand-rolling the strategy above. It orchestrates checkpoint
  data across local node storage, peer nodes, and a Cloud Storage backup tier
  (via the gcs-fuse-csi-driver) automatically, so recovery from a node failure
  reads from a fast local/peer copy first and only falls back to the GCS-backed
  copy in the worst case. It writes backups to Cloud Storage and never modifies
  or deletes them — you still own retention policy on that bucket.

## Data-loader throughput tuning

- **File Cache + Parallel Downloads together** is the standard combination for
  "load this large file (model weights, a checkpoint) as fast as possible" —
  `file-cache:max-size-mb:-1` plus `file-cache:enable-parallel-downloads:true`, and
  remember Parallel Downloads is a no-op without an enabled file cache
  (`references/gcsfuse-mount-and-caching.md`).
- **Buffered Reads** (`--enable-buffered-read`) is the right tool instead when
  you're streaming sequentially through large files without wanting a durable local
  copy — 2-5x faster sequential reads by prefetching ahead of the read pointer into
  an in-memory buffer.
- **`sequential-read-size-mb`** (default 200 MiB) controls the chunk size for a
  plain sequential GET, separate from the file cache's own
  `download-chunk-size-mb` (also 200 MiB by default, coincidentally) — tune them
  independently if you're profiling and find one path is chunked wrong for your object sizes.
- **`--only-dir`** on the mount reduces the scope of list/metadata operations to a
  subtree — cheap win if your training job only ever touches one prefix of a much larger bucket.
- **`read_ahead_kb`** at the OS block-device level: Google's own guidance
  recommends 1024 KB for sequential-read-heavy workloads like model serving or
  checkpoint restores — this is a kernel/device tunable alongside, not instead of,
  the GCSFuse-level flags above.

## Decision table — which storage tier wins

| Workload shape | Reach for | Why |
|---|---|---|
| Read-mostly training data, moderate file count, want zero infrastructure to manage | **GCSFuse** (+ File Cache, Parallel Downloads) | No cluster, no pre-provisioning, pay only for GCS + local cache disk. |
| Same shape but checkpoint-heavy with atomic rename-into-place | **GCSFuse + Hierarchical Namespace** | Atomic metadata-only rename, 8x initial QPS. |
| Millions of small files, heavy metadata churn, data loader is metadata-bound not bytes-bound | **Parallelstore** | Purpose-built parallel filesystem; up to 3.9x faster training / 3.7x higher throughput than native framework loaders on exactly this shape. Scratch tier — assume it can be rebuilt from GCS, don't treat it as durable. |
| Same model weights/dataset read repeatedly, read-only, by many nodes at once (serving fleet, multi-node inference) | **Hyperdisk ML** | Block-storage-grade latency, `ReadOnlyMany` multi-attach up to thousands of nodes, no per-request GCS cost on every replica restart. Not for writing checkpoints — read-only-many by design. |
| Multiple pods must concurrently **write** the same files/dirs, or need real POSIX locks | **Filestore** | Managed NFS, real `flock()`, true concurrent-writer `ReadWriteMany` — GCSFuse's last-write-wins/`ESTALE` model is the wrong shape here. |
| Top-end training/checkpointing at HPC scale, or migrating an existing self-managed Lustre estate | **Managed Lustre** | Google's own current AI/ML architecture guidance names this, not GCSFuse, as "the recommended primary solution" for this tier. |
| Ultra-low-latency, zonal-colocated, extreme request-rate workload (feature stores, real-time serving) | **Rapid Storage (Rapid Buckets)** | Sub-ms latency, >15 TB/s aggregate bandwidth, 20M requests/s, zonal colocation with compute, streaming appends. Newest tier — GCSFuse's file cache/buffered reader are no-ops here by default (`enable-kernel-reader: false` to change that). |
| Sub-50 MB files or sub-1ms latency requirement of any kind | **Not GCSFuse, full stop** | Google's own docs state this shape "isn't suitable" for GCSFuse. Bundle small files into the image/binary instead. |

## The alternatives in detail

**Hyperdisk ML** — throughput-provisioned block storage (no separate IOPS knob;
16 IOPS per provisioned MiB/s, up to ~33.5M IOPS at the ceiling), ranging 400 MiB/s
to 2 TiB/s per volume, default throughput `MAX(24 * size_GiB, 400)` MiB/s if
unspecified. `ReadOnlyMany` multi-attach scales from 2,500 concurrent nodes on
volumes ≤512 GiB down to 30 nodes on volumes >16 TiB — bigger volume, fewer
concurrent attachers. GA. You must pre-populate the disk with your data (there is a
documented GCS-to-Hyperdisk-ML population workflow); it is not "mount a bucket," it
is "load a bucket onto a disk once, then fan that disk out read-only."

**Parallelstore** — managed parallel filesystem (DAOS-based), positioned as
**scratch**: backed by Local SSD with 2+1 erasure coding, mean-time-to-data-loss of
2-16 months depending on provisioned capacity. Capacity 12 TiB-100 TiB; throughput
scales with capacity (~115 GiB/s at 100 TiB), up to 1 TB/s read and millions of IOPS
at the top end, ~0.3ms latency. Import from GCS at roughly 20 GB/s for files over
32 MB, or roughly 5,000 files/s for smaller files — small-file import rate is
usually the actual bottleneck for a cold start, not the steady-state throughput
number. GKE integration via its own Parallelstore CSI driver. GA. Because it's
scratch, never store anything here you can't regenerate from GCS.

**Filestore** — managed NFS. The only option in this table with genuine concurrent
multi-writer support and real POSIX file locking. SSD tiers give low-latency random
I/O. Reach for it the moment a requirement reads "multiple pods write the same
file/directory" or "the app calls `flock()`" — that requirement disqualifies every
other row in the decision table above, including GCSFuse.

**Managed Lustre** — Google's managed, DDN-backed Lustre offering. As of this
writing, Google's own "Optimize AI and ML workloads" architecture guidance
positions Managed Lustre — not GCSFuse — as the recommended primary solution for
training and checkpointing AI workloads, particularly for teams migrating off
self-managed Lustre. This is a **positioning shift worth being explicit about**:
older public case studies (Toyota, below) describe moving *away* from a
self-managed Lustre-on-object-storage setup *to* GCSFuse successfully, which reads
as "GCSFuse beats Lustre" if taken out of context. Google's current official
guidance is more precise than that: GCSFuse (+ HNS) is the lighter-weight,
no-cluster-to-manage option below the top tier; Managed Lustre is the recommended
answer at the top tier, now that it's a managed offering rather than something you
run yourself. Treat "GCSFuse vs. Lustre" as tier-dependent, not a settled winner either way.

**Rapid Storage (Rapid Buckets)** — the newest tier (GA, 2026): a zonal bucket
location plus the Rapid storage class, built on Colossus (the same system behind
Gemini and YouTube). Documented at over 15 TB/s aggregate bandwidth, 20M requests/s,
and sub-millisecond latency in a single zonal bucket, plus a new capability —
**stateful streaming appends** to an existing object without a full rewrite, which
no other GCS storage class offers. Colocating a bucket with your compute zone is
the mechanism behind the latency win. GCSFuse integration is still maturing: the
default Rapid-Bucket read path uses kernel read-ahead and silently disables the
file cache and buffered reader unless you explicitly set `enable-kernel-reader:
false`. Treat this whole tier as fast-moving and re-verify before depending on specifics.

## Real-world numbers, with caveats

**Woven by Toyota** (Google Cloud case study): moving off a self-managed
Lustre-on-object-storage setup to GCSFuse produced a **14% reduction in training
time** and **50% overall cost savings** in initial testing, with **97% storage cost
savings** specifically (removing the Lustre service layer entirely). Adding the
GCSFuse **file cache** on top improved this further: **33% faster second-epoch
time** and **20% faster total training time**. Caveat: this was specifically a
migration *off* a self-managed Lustre deployment whose own operational cost had
grown 10x year-over-year — the comparison baseline was an expensive,
operationally-heavy Lustre setup, not Managed Lustre as it exists today. Don't
generalize "GCSFuse beat Lustre by 14%" to every Lustre comparison.

**AssemblyAI** (Google Cloud blog, 2025): adopting Hierarchical Namespace buckets
together with GCSFuse for training on 12.5M hours of audio produced **>10x
increase in GCS throughput** and a **15x improvement in training speed**,
attributed to HNS's atomic `RenameFolder` and higher initial QPS replacing what had
been thousands of individual object rewrites/deletes for folder-rename-heavy
checkpoint and dataset-versioning operations. Caveat: the size of the win here is
proportional to how rename-heavy the original workload was — a workload that
barely renames directories will see the QPS benefit but not a 15x number.

Both of these are single-customer, single-workload numbers from vendor case
studies — they establish plausible upper bounds and the *mechanism* behind the
speedup (cache hits, atomic rename, higher initial QPS), not a guarantee for a
different dataset shape or access pattern. Confirm with your own benchmark
(next section) before sizing a migration business case on either number.

## Benchmark the decision, don't guess

Every row in the decision table above is a testable claim, not a rule to apply
blindly — see `references/perfkitbenchmarker.md` for the mechanics. Concretely:
run `fio` against a GCSFuse mountpoint with your real access pattern (block size,
read/write mix, file-size distribution) and compare against the same `fio` job
pointed at a Hyperdisk ML or Parallelstore volume with the same parameters, using
the same PKB config shape so the results are directly comparable JSON rows rather
than numbers pulled from different tools or different vendors' marketing pages.
