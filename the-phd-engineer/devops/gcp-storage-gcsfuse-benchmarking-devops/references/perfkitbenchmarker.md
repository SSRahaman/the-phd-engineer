# PerfKitBenchmarker — installing, running, and reading results

Deep dive for `github.com/GoogleCloudPlatform/PerfKitBenchmarker` (Apache 2.0).
Verified against the repo's `README.md`, `pkb.py`, `requirements.txt`, and its
GitHub wiki on 2026-07-18.

## Table of contents
1. [What PKB is](#what-pkb-is)
2. [Install](#install)
3. [Running a benchmark](#running-a-benchmark)
4. [Config YAML anatomy](#config-yaml-anatomy)
5. [Flag priority](#flag-priority)
6. [The benchmark catalog](#the-benchmark-catalog)
7. [object_storage_service in depth](#object_storage_service-in-depth)
8. [Benchmarking a GCSFuse mount specifically](#benchmarking-a-gcsfuse-mount-specifically)
9. [Multi-cloud comparison workflow](#multi-cloud-comparison-workflow)
10. [Reading results](#reading-results)
11. [Cost and cleanup](#cost-and-cleanup)

## What PKB is

PerfKitBenchmarker is a **vendor-neutral wrapper and workload-definition set**
around real, well-known benchmark tools (fio, iperf, pgbench, TensorFlow, …), not a
benchmark PKB itself invented. Its stated design goal is to use each tool's default
settings so results "reflect what most users will see," which is the whole point
when the deliverable is a cross-cloud comparison rather than a hand-tuned
best-case number for one provider.

**There has been no tagged GitHub release since v1.15.1 (2020-06-25).** This is a
rolling, HEAD-of-`master` project — do not look for a pip package or a version to
pin the way you would for a normal library. Re-`git pull` before any benchmarking
campaign; the repo (and individual benchmark definitions) moves without cutting versions.

## Install

```bash
git clone https://github.com/GoogleCloudPlatform/PerfKitBenchmarker
cd PerfKitBenchmarker
pip3 install -r requirements.txt
```

Core dependencies pinned in `requirements.txt` (verbatim, 2026-07-18): `absl-py`,
`beautifulsoup4`, `blinker>=1.3`, `colorlog[windows]==2.6.0`, `google-cloud-core`,
`google-cloud-monitoring>=2.0.0`, `immutabledict`, `jinja2>=2.10.2`,
`numpy>=1.16.5`, `packaging`, `pandas>=1.1.5`, `pint`, `pytz`, `PyYAML>=5.4.1`,
`pywinrm`, `requests`, `rsa>=4.7.2`, `seaborn`, `setuptools>=40.3,<81`,
`six>=1.13.0`, `timeout-decorator`, `scipy`. Each provider has its own extra
requirements file — install the one(s) you'll actually run against:

```bash
pip3 install -r perfkitbenchmarker/providers/gcp/requirements.txt
pip3 install -r perfkitbenchmarker/providers/aws/requirements.txt
pip3 install -r perfkitbenchmarker/providers/azure/requirements.txt
```

## Running a benchmark

```bash
# GCP
./pkb.py --project=YOUR_GCP_PROJECT --benchmarks=iperf --machine_type=n2-standard-8 --zone=us-central1-a

# AWS
./pkb.py --cloud=AWS --benchmarks=iperf --machine_type=t3.medium

# Azure
./pkb.py --cloud=Azure --machine_type=Standard_D4s_v3 --benchmarks=iperf

# Kubernetes (bring your own cluster + kubeconfig — GKE walkthrough in the wiki)
./pkb.py --benchmarks=fio --vm_platform=Kubernetes
```

GCP is PKB's implicit default cloud, so `--cloud=GCP` is usually omittable once
`--project` is set; AWS/Azure/other providers need `--cloud` explicitly.

## Config YAML anatomy

A benchmark config is a nested dictionary keyed by benchmark name, with per-group
VM and disk specs underneath:

```yaml
iperf:
  vm_groups:
    vm_1:
      cloud: GCP
      vm_spec:
        GCP:
          zone: us-central1-b
          machine_type: n2-standard-4
    vm_2:
      cloud: GCP
      vm_spec:
        GCP:
          zone: europe-west1-d
          machine_type: n2-standard-4
```

`vm_groups` maps an arbitrary group name (`vm_1`, `master`, `workers`, whatever the
benchmark expects) to a spec containing both a `vm_spec` (machine type, zone/region,
image) and, where relevant, a `disk_spec` (disk type/size — e.g. `pd-ssd` vs
`pd-standard` on GCP, or `remote_ssd` naming on other providers) needed to create
that group's members.

Point a run at a config file with `--benchmark_config_file`:

```bash
./pkb.py --benchmark_config_file=my_iperf_config.yml --benchmarks=iperf
```

Override a single nested key without editing the file (repeatable flag):

```bash
./pkb.py --benchmarks=cluster_boot \
  --config_override="cluster_boot.vm_groups.default.vm_count=10"
```

For pre-provisioned machines you don't want PKB to create/destroy (on-prem boxes,
an existing GKE node, a machine outside your cloud budget), use the **static VM**
provider — list IP, SSH key, and user directly in the config instead of a `cloud:`
block, and PKB drives the benchmark on the box without touching its lifecycle.

## Flag priority

Highest to lowest: **explicit command-line flags** > `--config_override` >
`--benchmark_config_file` > the benchmark's built-in defaults. Keep this order in
mind when a run doesn't behave as the YAML says it should — a leftover
`--machine_type` on the command line silently wins over whatever the config file specifies.

## The benchmark catalog

PKB organizes dozens of benchmarks by category; the ones actually shipped as
`linux_benchmarks/*.py` in the repo, grouped by what they exercise:

| Category | Benchmarks |
|---|---|
| Disk I/O | `fio`, `bonnie++` |
| Network | `iperf`, `netperf` |
| Machine learning | `mlperf`, TensorFlow benchmarks, `mxnet_benchmark` |
| Relational DB | `pgbench` (PostgreSQL), `sysbench_oltp` |
| NoSQL | `cassandra_stress`, `cassandra_ycsb`, `aerospike`, `mongodb_ycsb` |
| CPU | `speccpu2006`, `coremark`, `unixbench` |
| Big data | `hadoop_terasort`, `hpcc` |
| Object storage | `object_storage_service` (see below) |
| Cluster/boot | `cluster_boot` (VM provisioning + boot-time latency itself) |

Supported cloud providers: GCP, AWS, Azure, IBM Cloud, AliCloud, DigitalOcean,
OpenStack, Kubernetes, Mesos, CloudStack, Rackspace, plus the static/pre-provisioned
VM provider described above.

## object_storage_service in depth

This is the benchmark most directly adjacent to GCS, but it is **not** a GCSFuse
benchmark — it drives GCS's own JSON/XML API (or S3's, or Azure Blob's) directly,
bypassing any FUSE layer entirely. Two scenario families:

- **CLI scenario** (`--object_storage_scenario=cli`): mimics a typical user
  workflow — upload/download files of varying sizes to/from a local directory using
  each provider's own CLI (`gcloud storage`, `aws s3`, `az storage`).
- **API scenarios** (`api_data`, `api_namespace`, `api_multistream`, …): measure
  single-byte-object latency, list-after-write and list-after-update consistency,
  and single-stream large-object throughput directly against the storage API.

Key flags: `--object_storage_region`, `--object_storage_scenario`,
`--object_storage_streams_per_vm`, `--object_storage_multistream_objects_per_stream`,
`--object_storage_object_sizes`, `--object_storage_bucket_name`,
`--object_storage_list_consistency_iterations`. Supported providers: GCP, AWS,
Azure, OpenStack.

Use `object_storage_service` when the question is "how fast/consistent is the raw
object store itself, comparably across clouds." Use it for capacity planning of
upload/download pipelines, not for predicting GCSFuse-mounted application throughput.

## Benchmarking a GCSFuse mount specifically

Since GCSFuse presents as a normal mounted directory, point the **disk** benchmarks
at the mountpoint instead of a block device — this is standard PKB usage, not a
special mode:

```yaml
fio_gcsfuse:
  vm_groups:
    default:
      cloud: GCP
      vm_spec:
        GCP: {zone: us-central1-a, machine_type: n2-standard-8}
      # mount GCSFuse onto the VM via a startup script/prepare step, then:
```

```bash
# Confirm the exact fio flag names/values for your checked-out PKB revision first —
# the fio benchmark's flag set (target-mode/fill-size naming) has changed across
# PKB history and is not worth hard-coding here:
./pkb.py --helpmatch=fio_benchmark

./pkb.py --benchmark_config_file=fio_gcsfuse.yml --benchmarks=fio \
  --fio_jobfile=/path/to/your/gcsfuse_mount_jobfile.fio
```

`--fio_jobfile` points at a standard `fio` job file, which is where you actually
control read/write mix, block size, and parallelism — write that job file to target
a path under the GCSFuse mountpoint the way you'd target any local path (an
`fio` job file's `directory=`/`filename=` just needs to point into the mount). This
is how you get a number for "my actual GCSFuse mount + mount-flag combination under
this I/O pattern," as opposed to `object_storage_service`'s "the GCS API in the
abstract." Run `./pkb.py --helpmatch=fio` for the full, version-accurate flag list
rather than trusting a hard-coded example — PKB's per-benchmark flags are not API-stable.

## Multi-cloud comparison workflow

PKB's founding use case: define the **same** benchmark with different `vm_groups`
per cloud in one config, run once, get comparable JSON rows tagged by
cloud/zone/machine_type. This is exactly how you'd back a Hyperdisk-ML-vs-GCSFuse
or a GCS-vs-S3-vs-Blob decision with a number instead of a vendor slide — run `fio`
or `object_storage_service` against each candidate with matched parameters
(same object/file sizes, same stream count, same region tier) and diff the output rows.

## Reading results

- **`NewlineDelimitedJSONPublisher`** writes one JSON object per line, directly
  compatible with `bq load --source_format=NEWLINE_DELIMITED_JSON` for loading
  straight into BigQuery for analysis.
- **`--completion_status_file`** writes a small JSON file recording which
  benchmark/config combinations completed, so a large multi-benchmark sweep can be
  resumed or audited without re-parsing full result logs.
- Optional publishers exist for **Elasticsearch** and **InfluxDB** if you want
  results flowing into an existing dashboard instead of ad hoc JSON files.

## Cost and cleanup

PKB provisions real cloud resources (VMs, disks, sometimes clusters) for the
duration of a run and tears them down automatically at the end of a **normal**
completion. A `Ctrl-C`, a crashed driver process, or a killed CI job mid-benchmark
can leave billed resources behind with no automatic cleanup — always check the
console (or `gcloud compute instances list` / equivalent) after an aborted run
rather than trusting the process's exit code. For repeated benchmarking campaigns,
budget for this failure mode explicitly (a scheduled sweep-and-delete job tagged to
PKB-created resource labels is a common mitigation).
