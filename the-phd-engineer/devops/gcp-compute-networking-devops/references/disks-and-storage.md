# Disks and storage lifecycle

## Choosing a disk type

Two generations coexist. Classic **Persistent Disk** ties IOPS/throughput to disk
size and (for some types) machine shape; **Hyperdisk** decouples capacity from
performance — you provision IOPS and throughput independently of size.

| Type | Family | Notes |
|---|---|---|
| `pd-standard` | Classic PD (HDD-backed) | CLI default if `--type` is omitted. Cheapest, lowest performance — boot disks and cold data only. |
| `pd-balanced` | Classic PD (SSD-backed) | Good default for classic-PD workloads needing balanced cost/performance. |
| `pd-ssd` | Classic PD (SSD-backed) | Higher, more consistent IOPS than balanced; costs more. |
| `pd-extreme` | Classic PD (SSD-backed) | Provisioned IOPS on classic PD, for the highest classic-PD performance tier. |
| `hyperdisk-balanced` | Hyperdisk | **Recommended default for new workloads.** Up to 160,000 IOPS / 2,400 MiB/s per volume, sub-millisecond latency; IOPS/throughput/size provisioned independently. |
| `hyperdisk-extreme` | Hyperdisk | Highest IOPS tier — up to 350,000 IOPS per volume — for performance-critical databases. |
| `hyperdisk-throughput` | Hyperdisk | Throughput-provisioned (no IOPS knob), for bandwidth/capacity-bound, latency-insensitive workloads; cost-effective for cold/bulk data. |
| `hyperdisk-ml` | Hyperdisk | Purpose-built for loading static datasets/model weights into training or inference clusters at high read throughput. |

`gcloud compute disk-types list --zones=ZONE` shows what's actually available and
current machine-type compatibility in your target zone/region before you provision —
Hyperdisk types have machine-series compatibility requirements (generally current-gen
N4/C4/C3/N2/etc. families) that expand over time; don't hardcode an assumption, check
per deployment.

## Creating and attaching disks

```bash
# Standalone data disk
gcloud compute disks create app-data-1 \
  --zone=us-east1-b --size=200GB --type=hyperdisk-balanced \
  --provisioned-iops=15000 --provisioned-throughput=500

# Attach at instance creation
gcloud compute instances create db-1 --zone=us-east1-b \
  --create-disk=name=db-data,size=500GB,type=hyperdisk-balanced,provisioned-iops=50000,provisioned-throughput=1200,auto-delete=no

# Attach an existing disk to a running instance
gcloud compute instances attach-disk db-1 --zone=us-east1-b --disk=app-data-1
```

`auto-delete=no` on `--create-disk` (or `--no-boot-disk-auto-delete` for the boot
disk) keeps the disk alive when the instance is deleted — the right default for any
disk holding data you'd regret losing to an accidental `instances delete`.
`--provisioned-iops`/`--provisioned-throughput` apply to Hyperdisk and
provisioned-IOPS classic types; for a boot disk specifically, provisioned IOPS is
constrained to a documented range (10,000–120,000 in the current CLI help) — confirm
the live range for your disk type/size against `gcloud compute disks create --help`,
as these bounds have moved as Hyperdisk matured.

## Regional persistent disk

Synchronously replicated across two zones in a region, for workloads that need to
survive a zonal outage without restoring from a snapshot:

```bash
gcloud compute disks create db-data-regional \
  --region=us-east1 --replica-zones=us-east1-b,us-east1-c \
  --type=pd-balanced --size=500GB
```

Exactly two `--replica-zones`, and one of them must be the zone the attaching
instance actually runs in. Regional PD costs roughly double zonal PD for the same
size/type (you're paying for the replica) — reserve it for the RPO-zero tier, not
every disk by default.

## Local SSD — fast, and ephemeral

```bash
gcloud compute instances create cache-1 --zone=us-east1-b \
  --local-ssd=interface=NVME
```

Fixed **375 GB per partition**; repeat `--local-ssd` for more (up to 24 partitions /
9 TB per instance). `NVME` generally outperforms the default `SCSI` interface — pick
it unless the guest OS lacks NVMe driver support. Local SSD data is **lost on stop,
not just delete** — this trips people up with Spot VMs specifically, since Spot
reclamation is effectively a forced stop. If you need to preserve local SSD contents
across a planned stop, use `--discard-local-ssds-at-termination-timestamp` semantics
deliberately (it exists precisely because the default behavior is "discard"), and
design the workload so Local SSD only ever holds regenerable scratch/cache data —
never a system of record.

## Formatting and mounting (Linux)

```bash
# Identify the new disk (by-id is stable; /dev/sdb-style names can shift)
lsblk

sudo mkfs.ext4 -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard /dev/DEVICE_NAME

sudo mkdir -p /mnt/disks/data
sudo mount -o discard,defaults /dev/DEVICE_NAME /mnt/disks/data

# Persist across reboots — by UUID, not device name
sudo blkid /dev/DEVICE_NAME   # copy the UUID
echo "UUID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx /mnt/disks/data ext4 discard,defaults,nofail 0 2" | sudo tee -a /etc/fstab
```

Why each `mkfs` flag: `-m 0` reserves **zero** blocks for the root user (the 5%
reservation `mkfs.ext4` defaults to makes sense for a root filesystem running low on
space, not a purpose-built data disk); `lazy_itable_init=0,lazy_journal_init=0` — read
carefully, the flag *values* here are `0` meaning lazy init is **requested**
(counter-intuitively, `mke2fs`'s option semantics treat these as "do the lazy/deferred
version"), which lets `mkfs` return almost immediately while a kernel thread finishes
zeroing the inode table and journal in the background instead of blocking on it
up front; `discard` at format time (and again as a mount option) enables continuous
TRIM so the underlying block storage knows which blocks are free. `nofail` in fstab
stops a missing/detached data disk from blocking boot entirely — worth it for
non-root disks. Mount by **UUID**, never `/dev/sdX` — device enumeration order isn't
guaranteed stable across reboots, especially with multiple attached disks.

If continuous `discard` causes latency jitter under heavy write load, drop it from
both `mkfs` and the mount options and instead run periodic `fstrim` via a systemd
timer or cron — a common trade for latency-sensitive database disks.

## Formatting and mounting (Windows)

The GUI path is Server Manager → File and Storage Services → Disks → bring the disk
online, initialize, create a volume. For anything you're automating, use PowerShell
instead:

```powershell
Get-Disk | Where-Object PartitionStyle -eq 'RAW'
Initialize-Disk -Number 1 -PartitionStyle GPT
New-Partition -DiskNumber 1 -UseMaximumSize -AssignDriveLetter
Format-Volume -DriveLetter D -FileSystem NTFS -NewFileSystemLabel "data" -Confirm:$false
```

This is the automatable equivalent of the Server Manager click-path and belongs in
the same `sysprep-specialize-script-ps1` or `windows-startup-script-ps1` metadata key
discussed in `references/startup-scripts-and-images.md`.

## Resizing

```bash
gcloud compute disks resize db-data --zone=us-east1-b --size=1000GB
```

Disks only **grow**, never shrink, and most types resize online (no downtime) — but
`disks resize` only grows the block device. The filesystem inside doesn't
automatically claim the new space:

```bash
# ext4, online
sudo resize2fs /dev/DEVICE_NAME

# or for a partitioned disk, grow the partition first
sudo growpart /dev/DEVICE_NAME 1 && sudo resize2fs /dev/DEVICE_NAME1
```

On Windows, the PowerShell equivalent is `Resize-Partition -DriveLetter D -Size
(Get-PartitionSupportedSize -DriveLetter D).SizeMax`.

## Snapshots and scheduled backups

Snapshots are **incremental** — each one only stores blocks changed since the last
snapshot of that disk, so ongoing snapshot cost is far lower than the full disk size
suggests, even though each snapshot is independently restorable to a full disk.

```bash
gcloud compute disks snapshot db-data --zone=us-east1-b \
  --snapshot-names=db-data-manual-$(date +%Y%m%d) \
  --storage-location=us
```

For production, use a **snapshot schedule** (a resource policy) rather than manual/cron
snapshots — it's a first-class GCP resource with retention built in:

```bash
gcloud compute resource-policies create snapshot-schedule daily-snap-policy \
  --region=us-east1 \
  --max-retention-days=14 \
  --daily-schedule --start-time=07:00 \
  --on-source-disk-delete=keep-auto-snapshots \
  --storage-location=us

gcloud compute disks add-resource-policies db-data \
  --zone=us-east1-b --resource-policies=daily-snap-policy
```

`--on-source-disk-delete=keep-auto-snapshots` (vs `apply-retention-policy`) decides
whether snapshots outlive the disk they came from — set this deliberately; the
default matters a lot in an incident where someone deletes the wrong disk.
`--guest-flush` on either `disks snapshot` or the schedule attempts an
application-consistent flush (via the guest agent) before the snapshot — worth it for
databases without their own point-in-time backup mechanism, unnecessary overhead for
stateless data disks.

## Gotchas

- **Boot disk auto-delete is on by default.** `--no-boot-disk-auto-delete` (or
  `auto-delete=no` when attaching) is the deliberate choice for anything you don't
  want vanishing with the instance.
- **Resizing the disk without resizing the filesystem.** The single most common
  "I resized the disk but `df -h` still shows the old size" support case —
  `resize2fs`/`growpart` (Linux) or `Resize-Partition` (Windows) is a separate step.
  Always required.
- **Local SSD data loss on stop.** Not just on delete/terminate — a plain `instances
  stop`, or Spot reclamation, wipes it. Never store anything there you can't
  regenerate.
- **Hyperdisk/pd-extreme machine-type compatibility.** Not every disk type attaches
  to every machine series. Check `gcloud compute disk-types list` /
  `machine-types describe` for your target zone before designing around a specific
  IOPS number — this compatibility matrix has changed release over release.
- **Regional PD cost surprise.** Roughly 2x zonal pricing for the same size — use it
  for the tier that actually needs zone-outage survivability, not as a blanket default.
- **Forgetting `--on-source-disk-delete` on a snapshot schedule.** Decide up front
  whether snapshots should survive their source disk being deleted; the default isn't
  always what an incident responder expects.
- **Continuous `discard` causing write-latency jitter on busy database disks.** If you
  see it, switch to periodic `fstrim` instead of the `discard` mount option.

## Sources

- [Persistent Disk | Compute Engine](https://docs.cloud.google.com/compute/docs/disks/persistent-disks)
- [Google Cloud Hyperdisk overview](https://docs.cloud.google.com/compute/docs/disks/hyperdisks)
- [About Hyperdisk Balanced](https://docs.cloud.google.com/compute/docs/disks/hd-types/hyperdisk-balanced)
- [Format and mount a non-boot disk on Linux](https://docs.cloud.google.com/compute/docs/disks/format-mount-disk-linux)
- [Local SSD](https://docs.cloud.google.com/compute/docs/disks/local-ssd)
- [Scheduled snapshots](https://docs.cloud.google.com/compute/docs/disks/scheduled-snapshots)
