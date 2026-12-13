# GCSFuse — mounting, the cache tiers, and consistency semantics

Deep dive for `github.com/GoogleCloudPlatform/gcsfuse` (Apache 2.0). Verified against
the GitHub repo, `docs.cloud.google.com/storage/docs/cloud-storage-fuse/*`, and the
repo's `docs/semantics.md` on 2026-07-18. Latest observed release: **v3.11.1**
(2026-07-17); the v2.x line is still patched (**v2.4.3**, 2026-05-29) for teams not
yet on v3. Re-check `github.com/GoogleCloudPlatform/gcsfuse/releases` before pinning
a version — this repo ships weekly-ish.

## Table of contents
1. [Install](#install)
2. [Basic mounting](#basic-mounting)
3. [The config-file YAML](#the-config-file-yaml)
4. [The cache tiers](#the-cache-tiers)
5. [Streaming Writes (V3 default)](#streaming-writes-v3-default)
6. [Parallel Downloads](#parallel-downloads)
7. [Buffered Reads (opt-in)](#buffered-reads-opt-in)
8. [Consistency semantics](#consistency-semantics)
9. [When NOT to use GCSFuse](#when-not-to-use-gcsfuse)
10. [Rapid Storage buckets](#rapid-storage-buckets)
11. [Troubleshooting](#troubleshooting)

## Install

**Linux (Debian/Ubuntu)** — apt repo keyed to your distro codename:

```bash
export GCSFUSE_REPO=gcsfuse-`lsb_release -c -s`
curl https://packages.cloud.google.com/apt/doc/apt-key.gpg | sudo tee /usr/share/keyrings/cloud.google.asc
echo "deb [signed-by=/usr/share/keyrings/cloud.google.asc] https://packages.cloud.google.com/apt $GCSFUSE_REPO main" | \
  sudo tee /etc/apt/sources.list.d/gcsfuse.list
sudo apt-get update && sudo apt-get install gcsfuse
```

**Linux (RHEL/CentOS/Rocky)** — yum repo:

```bash
sudo tee /etc/yum.repos.d/gcsfuse.repo > /dev/null <<EOF
[gcsfuse]
name=gcsfuse (packages.cloud.google.com)
baseurl=https://packages.cloud.google.com/yum/repos/gcsfuse-el7-x86_64
enabled=1
gpgcheck=1
repo_gpgcheck=0
gpgkey=https://packages.cloud.google.com/yum/doc/yum-key.gpg
       https://packages.cloud.google.com/yum/doc/rpm-package-key.gpg
EOF
sudo yum install gcsfuse
```

**SUSE**: same `baseurl` pattern, installed via `zypper install gcsfuse`.

**macOS**: the Homebrew formula was removed around 2021 and is **not** the supported
path any more. Build from source instead — install `macFUSE` (`brew install --cask
macfuse`) then build the `gcsfuse` Go binary against it. Don't chase `brew install
gcsfuse`; it will fail or install something unmaintained.

## Basic mounting

```bash
mkdir -p "$HOME/mount-folder"
gcsfuse my-training-bucket "$HOME/mount-folder"
# ... use it as a normal directory ...
fusermount -u "$HOME/mount-folder"     # Linux unmount
umount "$HOME/mount-folder"            # macOS unmount
```

Mount only a subtree with `--only-dir=SUBDIR` — this also cuts the blast radius of
list operations, since GCSFuse only has to enumerate that prefix.

`/etc/fstab` entries **must use underscores, not hyphens**, in flag names (the fstab
options parser splits on `,` and `-` has no special meaning there, but the flags
themselves were written expecting underscore aliases for this exact reason):

```
my-training-bucket /mnt/training gcsfuse rw,_netdev,allow_other,implicit_dirs,uid=1001,gid=1001 0 0
```

`_netdev` tells the boot sequence to wait for networking before attempting the
mount — omit it and you risk a boot-time hang or a silently-failed mount on a fresh
VM. If you use `allow_other` as a non-root user, you also need `user_allow_other` in
`/etc/fuse.conf`, or the mount will refuse non-owner access regardless of the fstab
line.

## The config-file YAML

`gcsfuse --config-file=config.yaml BUCKET MOUNTPOINT` is the sane way to manage more
than two or three flags. Every key below is the config-file equivalent of a CLI
flag of the same name (hyphens replaced by the section nesting); defaults shown are
current as of v3.11.x — treat this as the canonical skeleton and diff against
`gcsfuse --help` for your installed version before relying on an unfamiliar key:

```yaml
app-name: ""
logging:
  file-path: ""
  format: json
  severity: info
  log-rotate:
    max-file-size-mb: 512
    backup-file-count: 10
    compress: true
cache-dir: ""                       # "" = file cache DISABLED. Set this to enable it.
file-cache:
  max-size-mb: -1                   # -1 = unlimited (bounded by cache-dir's filesystem); 0 disables
  cache-file-for-range-read: false  # true = eagerly background-download the whole object on any random read
  enable-parallel-downloads: true   # no-op unless cache-dir is set — see "Parallel Downloads" below
  exclude-regex: ""
  include-regex: ""
  parallel-downloads-per-file: 16   # worker goroutines assigned to ONE file's download
  max-parallel-downloads: 32        # global cap across ALL files downloading concurrently (~2x vCPU count)
  download-chunk-size-mb: 200       # bytes per worker request
metadata-cache:
  negative-ttl-secs: 5              # how long a "doesn't exist" answer is cached
  stat-cache-max-size-mb: 34        # sized for ~20k files; see sizing math below
  ttl-secs: 60                      # -1 = unlimited, 0 = always revalidate
  enable-metadata-prefetch: false
  metadata-prefetch-entries-limit: 5000
  metadata-prefetch-max-workers: 10
only-dir: ""
gcs-auth:
  anonymous-access: false
  key-file: ""
  reuse-token-from-url: true
  token-url: ""
gcs-connection:
  billing-project: ""
  client-protocol: http1
  custom-endpoint: ""
  http-client-timeout: 0s
  limit-bytes-per-sec: "-1"
  limit-ops-per-sec: "-1"
  max-conns-per-host: 0
  max-idle-conns-per-host: 0
  sequential-read-size-mb: 200      # chunk size for a plain sequential GET, separate from file-cache's download-chunk-size-mb
implicit-dirs: false                # simulate directories from 0-byte "dir/" placeholder objects
file-system:
  kernel-list-cache-ttl-secs: 0     # 0 = disabled; caches `readdir` results at the kernel level
  ignore-interrupts: true
  dir-mode: "755"
  file-mode: "644"
  gid: -1                           # -1 = use the mounting process's gid
  rename-dir-limit: 0               # 0 = non-atomic directory rename DISALLOWED on flat-namespace buckets
  temp-dir: "/tmp"                  # staging dir for the legacy (non-streaming) write path
  uid: -1
foreground: false
gcs-retries:
  max-retry-attempts: 0             # 0 = unlimited retries
  max-retry-sleep: 30s
  multiplier: "2"
metrics:
  cloud-metrics-export-interval-secs: 0
  prometheus-port: 0
write:
  enable-streaming-writes: true     # default TRUE since v3.0.0
  global-max-blocks: 1600           # 1600 on high-spec machines, auto-lowered to 4 on low-spec
read:
  enable-buffered-read: false       # opt-in — see "Buffered Reads" below
  global-max-blocks: 40
profile: ""
```

## The cache tiers

GCSFuse has **four** independent caches. Confusing which one you are tuning is the
single most common misconfiguration:

| Tier | What it caches | Backed by | Default |
|---|---|---|---|
| **File cache** | Object *bytes* | Local SSD / Persistent Disk / `tmpfs`, whatever `cache-dir` points at | Disabled (`cache-dir: ""`) |
| **Stat cache** | Per-file metadata (size, mtime, generation) | In-memory | 34 MiB (`stat-cache-max-size-mb`), ~60s TTL |
| **Type cache** | Whether a name is a file or a directory | In-memory, per-directory | 4 MiB/directory (CSI driver default; CLI default differs slightly) |
| **Kernel list cache** | `readdir()` results | Kernel dentry cache | Disabled (`kernel-list-cache-ttl-secs: 0`) |

Sizing math for the metadata tiers: each cached file costs roughly **1.5 KiB** of
stat/type cache memory, so a dataset with 1M files needs on the order of 1.5 GiB of
metadata cache headroom — budget node memory accordingly before setting
`stat-cache-max-size-mb: -1` (unlimited) on a large tree.

The file cache uses **LRU eviction** once it approaches `max-size-mb`, and it is
**not persistent across unmounts or restarts** — the metadata index that makes the
cache usable is torn down on unmount even if stray bytes remain on disk, so don't
rely on it surviving a Pod restart or VM reboot. On GPU machine families with Local
SSD, GCSFuse (and the CSI driver) auto-select the SSD for the cache directory; on
TPU or other machines without Local SSD, back `cache-dir` with a `tmpfs` mount
instead (trades node RAM for cache capacity).

File Cache alone (V2+) is reported at **up to 2.3x faster training time and 3.4x
higher throughput** in multi-epoch training runs, because repeat reads across
epochs are served from local storage instead of round-tripping to GCS every time.

## Streaming Writes (V3 default)

Streaming Writes uploads data to GCS **as it is written**, instead of fully staging
the file under `file-system.temp-dir` (default `/tmp`) first and uploading only on
`close()`. This has been the default write path since **v3.0.0** (it was opt-in
starting v2.9.1); revert to the old stage-then-upload behavior with
`--enable-streaming-writes=false` if you hit a regression.

- **Benefit**: up to **40% faster** large sequential writes — the classic case is a
  multi-GB training checkpoint, where you were previously paying for both a local
  disk write and a network upload, serialized.
- **Memory control**: `write.global-max-blocks` bounds how much in-flight write data
  is buffered across all open files — auto-tuned to 1600 on high-memory machines,
  4 on low-spec ones (part of the v3.0+ auto-tuning behavior).
- **Concurrent reads during active writes** are supported on the streaming path.
- Small/short writes still fall back to the legacy staged path where streaming
  wouldn't help.

## Parallel Downloads

Parallel Downloads spins up multiple worker goroutines to fetch **one file's**
bytes concurrently, landing them in the file cache as a prefetch buffer — the
target use case is a single-threaded reader that needs to load one big file fast
(model weights at serving startup, a checkpoint restore), not a general
multi-file scan. Reported at **up to 9x faster model load times**.

Two flags govern it and are frequently confused:

- `file-cache.parallel-downloads-per-file` (default 16) — workers assigned to one file.
- `file-cache.max-parallel-downloads` (default ~2x vCPU count, shown as 32 in the
  reference config) — the global ceiling across every file downloading at once.

**The flag `file-cache.enable-parallel-downloads` defaults to `true`, but it only
does anything if the file cache itself is enabled** (`cache-dir` set to a real
directory). Enabling parallel downloads without a `cache-dir` is a silent no-op —
you will not get the speedup and there is no warning.

## Buffered Reads (opt-in)

Buffered Reads is a separate, newer mechanism from Parallel Downloads: it
asynchronously prefetches the *next* part of a file into an **in-memory** buffer
while you sequentially read the current part, rather than pre-downloading the whole
file into the on-disk cache. It reports **2-5x faster sequential reads** on large
files. Default is `read.enable-buffered-read: false` — turn it on explicitly with
`--enable-buffered-read`; `read.global-max-blocks` (default 40) bounds memory use.
GCSFuse monitors the access pattern and falls back to normal reads if it detects
random access, then re-enables buffering if the pattern turns sequential again — you
don't have to choose one mode permanently.

Rule of thumb: **Parallel Downloads** for "get this whole file into local storage as
fast as possible before I need it" (model load, checkpoint restore). **Buffered
Reads** for "I'm streaming through this file sequentially and want the network
ahead of my read pointer" (large sequential dataset scan without a durable local copy).

## Consistency semantics

GCSFuse implements **close-to-open and fsync-to-open consistency** — the same
family of guarantee NFS gives you, not the instant read-your-writes coherence of a
local disk. The full details live in the repo's `docs/semantics.md`; the load-bearing
points:

- **Concurrent writers, same object, different mounts**: last flush wins. GCS
  enforces this with a generation precondition on the write; the losing mount's
  `close()`/`fsync()` fails with `syscall.ESTALE`. GCSFuse's own guidance: "it is
  strongly recommended that multiple sources do not modify the same object."
- **Concurrent writers, same object, same mount**: behaves closer to a native
  filesystem, but after any write error you must close all open handles to that
  file before retrying — a half-open handle after an error is not safe to keep writing to.
- **Generation numbers**: every object has a (generation `G`, meta-generation `M`)
  pair giving a total order over its history. A local write bumps the inode's
  source generation while keeping the inode ID stable; an *external* update (from
  another writer) creates a **new inode** rather than mutating the one you might
  already have open — a process holding a stale fd across an external overwrite
  keeps reading the old generation's bytes, it does not transparently see the new object.
- **Directory rename, flat-namespace bucket**: **not atomic**. GCS has no native
  "rename a prefix" operation, so GCSFuse simulates it by rewriting and deleting
  every child object — "arbitrarily expensive" for a large tree, and abandoned
  mid-operation on failure leaves you in a half-renamed state. Disabled by default
  (`rename-dir-limit: 0`); if you must allow it on a bucket without Hierarchical
  Namespace, cap it (`rename-dir-limit: 200000`) rather than leaving it unbounded —
  but the real fix for checkpoint-style atomic-rename-into-place patterns is to put
  the bucket on **Hierarchical Namespace**, which gets a true atomic, metadata-only
  `RenameFolder` API call instead of a simulation.
- **Directory rename, HNS bucket**: atomic, single metadata operation, not
  proportional to child-object count.
- **Directory deletion**: not atomic either way — GCSFuse lists the directory to
  confirm it's empty, then deletes; a file created by another writer in that window
  becomes an orphaned, inaccessible child object.
- **List consistency**: eventually consistent with respect to objects created by
  other writers or mounts. If you've enabled the kernel list cache
  (`kernel-list-cache-ttl-secs > 0`), your *own* mount can also mask externally-added
  files until the TTL expires — a documented failure mode is `rm -R` failing with
  "Directory not empty" because a concurrent writer added a file the cached listing
  doesn't know about yet.
- **Stat/type caching and multi-writer buckets**: caching only preserves
  consistency if the bucket is *never* modified, or is modified *only* through the
  single mount doing the caching. Add a second writer or a second mount and cached
  readers will serve stale metadata with no error surfaced.
- **Name collisions**: nothing in GCS stops a bucket from containing both an object
  literally named `foo` and one named `foo/` — GCSFuse can't represent both in one
  namespace entry, so it renders the conflicting one as `foo` with a trailing line
  feed (`foo\n`) in directory listings. Seeing this is a sign something upstream is
  writing directly to the bucket outside GCSFuse's naming discipline.
- **Permissions**: `chmod`/`chown` (and equivalent syscalls) are accepted but
  **silently ignored** — all files appear owned by the mounting user with fixed
  `file-mode`/`dir-mode`. There is no way to enforce per-file Unix permissions
  through GCSFuse.
- **No hard links.** Limited lock support — don't build `flock()`-coordinated
  multi-process logic on top of a GCSFuse mount.
- **`mmap` durability**: writes through a memory-mapped file are not implicitly
  flushed. Call `msync(2)`, then `munmap(2)`, then `close(2)`, in that order, or a
  crash can lose the mapped writes.
- **No partial writes**: GCSFuse can only write whole objects. Any write — even a
  single-byte patch — triggers a full re-upload of the object on flush. There is no
  GCS-side "patch bytes 100-200" primitive to exploit.

## When NOT to use GCSFuse

- **Multiple writers modifying the same object from different machines.** No
  distributed locking; you get `ESTALE` errors and/or silent last-write-wins data loss.
- **Anything requiring real POSIX permissions, hard links, or advisory file locks.**
  Reach for **Filestore** (managed NFS with real locking and concurrent-writer support).
- **Small files (under ~50 MB) or sub-millisecond latency requirements.** Google's
  own architecture guidance states GCSFuse "isn't suitable" for this shape — every
  operation is a network round trip to GCS (tens of milliseconds class latency, not
  a local syscall). Bundle small config/tokenizer/weight files into the container
  image or serving binary instead of reading them through the mount on the request path.
- **Database files or anything doing high-IOPS random small writes.** No
  partial-object writes; every write re-uploads the whole object.
- **Workloads that need real-time visibility of another client's writes without
  cache tuning.** Cache TTLs and eventual list consistency mean external changes
  are invisible until a TTL expires or caching is disabled — which then re-adds
  request latency you were trying to avoid by caching in the first place.
- **Millions of small files with heavy metadata churn on a flat-namespace bucket.**
  Enable Hierarchical Namespace first (8x higher initial QPS), and if that's still
  not enough, look at **Parallelstore** (`references/storage-perf-tuning-ai.md`).

## Rapid Storage buckets

Rapid Storage (Rapid Buckets) is GCS's newest (2026, GA) zonal, low-latency storage
class — see `references/storage-perf-tuning-ai.md` for the full picture. The
GCSFuse-specific gotcha: GCSFuse's optimized read path for a Rapid Bucket relies on
the **kernel's own read-ahead algorithm**, and by default this path is **incompatible
with, and silently no-ops, both the file cache and Buffered Reads**. If you've
deliberately tuned `cache-dir`/`file-cache.*` or `read.enable-buffered-read` for a
workload that turns out to be on a Rapid Bucket, set `enable-kernel-reader: false`
at mount time to fall back to the standard read path where those features are
active again. This is a fast-moving area — re-verify against current docs before
depending on it, since Rapid Storage support in GCSFuse is new.

## Troubleshooting

- **Mount hangs / never returns.** Check network egress to `storage.googleapis.com`
  and that the service account (or ADC) has at least `roles/storage.objectViewer`
  on the target bucket. A hung `gcsfuse` process holding the mountpoint blocks
  everything that touches that path.
- **`transport endpoint is not connected` on any file access.** The GCSFuse process
  died (commonly OOM) while the kernel FUSE mount entry was still registered. Kill
  and remount; on GKE this maps to the sidecar OOM failure mode described in
  `references/gcs-fuse-csi-driver-gke.md`.
- **Stale reads that don't match `gcloud storage cat`.** Almost always a caching
  issue — check `metadata-cache.ttl-secs` and `kernel-list-cache-ttl-secs` before
  assuming a GCSFuse bug. Setting `ttl-secs: 0` forces revalidation on every access
  (at a latency cost) to confirm the diagnosis, then dial caching back up deliberately.
- **`rm -R` fails with "Directory not empty."** Classic kernel-list-cache race with
  a concurrent external writer — see Consistency semantics above. Lower the TTL or
  disable list caching for buckets under active concurrent write.
