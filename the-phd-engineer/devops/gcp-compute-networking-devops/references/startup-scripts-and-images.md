# Startup scripts, images, and VM identity

Immutable infrastructure on Compute Engine rests on two decisions: how a VM configures
itself at boot (metadata-driven startup scripts vs a pre-baked image), and how it
authenticates to Google Cloud APIs once it's running (access scopes vs IAM roles on a
service account). Get both right and a MIG can replace a broken instance with a
healthy clone in under a minute, with no human touching a running box.

## Startup scripts — the three metadata keys

Compute Engine's guest agent (present on all official images) watches for these
metadata keys and special-cases them:

| Key | Behavior |
|---|---|
| `startup-script` | Inline script content, executed on every boot (Linux) via `google-startup-scripts.service`. |
| `startup-script-url` | Same, but content is fetched from a public or authenticated URL at boot — the recommended form for anything beyond a few lines. |
| `windows-startup-script-ps1` / `-cmd` / `-bat` / `-url` | Windows equivalents, run by `GCEStartup` on every boot. |
| `sysprep-specialize-script-ps1` / `-cmd` / `-bat` / `-url` | Windows-only, runs **once** during Sysprep specialize (image-bake time), not on every boot. |

```bash
gcloud compute instances create web-1 \
  --zone=us-east1-b \
  --machine-type=e2-standard-4 \
  --image-family=debian-12 --image-project=debian-cloud \
  --metadata-from-file=startup-script=./install-web.sh \
  --tags=http-server \
  --service-account=web-vm@my-project.iam.gserviceaccount.com \
  --scopes=cloud-platform \
  --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring
```

Prefer `startup-script-url` over inline `startup-script` once the script is more than
a handful of lines: it's diffable in source control, cacheable, and doesn't bloat
instance metadata (metadata has a **512 KB total** / **256 KB per-value** cap).

```bash
gcloud compute instances create web-1 \
  --zone=us-east1-b \
  --metadata=startup-script-url=gs://prod-bootstrap/install-web.sh \
  --service-account=web-vm@my-project.iam.gserviceaccount.com \
  --scopes=cloud-platform
```

`startup-script-url` accepts any URL the guest agent can reach, but in practice that
means a Cloud Storage object URL (`gs://` is resolved via the metadata server's
authenticated fetch) or an unauthenticated public HTTPS URL. For a private bucket the
**VM's service account** — not your own user credentials — needs read access, resolved
by (a) real IAM permission on the object and (b) the VM having network access to
`storage.googleapis.com` (Private Google Access if the VM has no external IP, see
`references/vpc-firewall-design.md`).

### Fetching from GCS the current way: cloud-platform scope + IAM, not `storage-ro`

Compute Engine has two authorization gates that must **both** pass: the instance's
**access scopes** (a legacy, coarse OAuth-scope allowlist baked into the VM's
metadata-server token) and the **IAM roles** granted to its service account. Older
guides set a narrow scope like `storage-ro` to fetch a startup script; that pattern is
legacy. Google's current documented guidance is:

1. Set the broad `--scopes=cloud-platform` access scope on the VM (or omit `--scopes`
   at instance-template level and rely on it being the modern default posture) — this
   stops access scopes from being a second puzzle to debug.
2. Do all real authorization with **IAM roles** on a **user-managed service account**,
   scoped to only what the workload needs — never leave a VM on the Compute Engine
   default service account with project-level Editor.

```bash
# Create a purpose-built service account instead of using the default SA
gcloud iam service-accounts create web-vm \
  --display-name="web-1 VM identity"

# Grant read on exactly the bucket the startup script lives in — not the project
gcloud storage buckets add-iam-policy-binding gs://prod-bootstrap \
  --member="serviceAccount:web-vm@my-project.iam.gserviceaccount.com" \
  --role="roles/storage.objectViewer"

gcloud compute instances create web-1 \
  --zone=us-east1-b \
  --metadata=startup-script-url=gs://prod-bootstrap/install-web.sh \
  --service-account=web-vm@my-project.iam.gserviceaccount.com \
  --scopes=cloud-platform
```

`roles/storage.objectViewer` grants `storage.objects.get` + `storage.objects.list` —
enough to fetch the script, nothing else. Binding it on the **bucket** (not the
project) means this service account can't read any other bucket in the project even
though its access scope is broad. This is the actual security boundary now; access
scopes are a legacy backstop, not the control to reach for.

## Troubleshooting a startup script that "didn't run"

- **Serial console first.** `gcloud compute instances get-serial-port-output web-1
  --zone=us-east1-b` — the guest agent logs script fetch, execution, and exit code
  here even if SSH never comes up.
- **On a running Linux VM**, `sudo journalctl -u google-startup-scripts.service` shows
  the last run's full stdout/stderr.
- **A failed startup script does not fail instance creation.** The VM still reaches
  `RUNNING`; `gcloud compute instances create` returns success regardless of script
  exit code. Don't treat "the create command succeeded" as "the app is configured."
- **Editing metadata on a running VM does not re-run the script.** `startup-script`
  runs at boot. To force a re-run after changing the metadata, reset the instance:
  `gcloud compute instances reset web-1 --zone=us-east1-b` (this is a hard reboot, not
  a graceful shutdown).
- **Windows**: check `C:\Program Files\Google\Compute Engine\sysprep\log` and the
  Windows Event Log (`Application` source `GCEStartup`) rather than a serial-console
  grep — Windows logs its own way.

## Bake vs boot-time config — when to build a custom image

A startup script that installs packages, pulls dependencies, and warms caches on
every boot is slow and non-deterministic (an upstream package mirror hiccup becomes a
fleet-wide incident). Once boot-time work exceeds "clone a repo and start a service,"
bake a custom image instead and let the startup script only inject environment-specific
config (which backend to talk to, which secret to pull).

### Option A — `gcloud compute images create` from a golden disk

Simple, no extra tooling: boot a VM, configure it by hand or with a one-shot script,
stop it, then snapshot its disk into an image.

```bash
gcloud compute instances create golden-builder --zone=us-east1-b \
  --image-family=debian-12 --image-project=debian-cloud

# ... configure the instance, then stop it ...
gcloud compute instances stop golden-builder --zone=us-east1-b

gcloud compute images create web-golden-v12 \
  --source-disk=golden-builder --source-disk-zone=us-east1-b \
  --family=web-golden \
  --storage-location=us
```

`--family` lets later instance creates resolve "the latest non-deprecated image in
this family" via `--image-family=web-golden --image-project=my-project`, so a MIG's
instance template can roll forward just by cutting a new image in the same family and
starting a rolling update — no template edit needed if you pin to the family, not a
specific image name. `--storage-location` controls where image bytes live (cost and
residency), independent of where the source disk was.

### Option B — Packer's `googlecompute` builder (repeatable, CI-driven)

For a reproducible, code-reviewed image pipeline, use HashiCorp Packer with the
official plugin, **`github.com/hashicorp/packer-plugin-googlecompute`**
(`hashicorp/googlecompute` in the Packer registry):

```hcl
packer {
  required_plugins {
    googlecompute = {
      version = ">= 1.1.0"
      source  = "github.com/hashicorp/googlecompute"
    }
  }
}

source "googlecompute" "web" {
  project_id          = "my-project"
  source_image_family  = "debian-12"
  zone                = "us-east1-b"
  image_name          = "web-golden-{{timestamp}}"
  image_family        = "web-golden"
  ssh_username        = "packer"
  machine_type        = "e2-standard-4"
  disk_size           = 20
}

build {
  sources = ["source.googlecompute.web"]
  provisioner "shell" {
    script = "./provision.sh"
  }
}
```

Run with `packer init .` (fetches the plugin) then `packer build .`. Wire this into
Cloud Build or any CI runner so a merged PR produces a new image in the family
automatically — this is the "immutable infra" loop closing: code change → new image →
MIG rolling replace, never an in-place `apt upgrade` on a running fleet.

### OS Config / VM Manager — patching without rebaking

For fleets that can't rebake on every CVE, **VM Manager** (OS Config agent, patch
management, OS inventory, OS policies) can apply patches or enforce configuration on
running VMs on a schedule. Treat it as a complement for slow-moving base-OS patches,
not a replacement for baking application deploys into images — verify current OS
Config command surface (`gcloud compute os-config` / `gcloud os-config`) against
`docs.cloud.google.com` before scripting against it, as this surface has moved
command groups before.

## Machine type and identity defaults worth knowing

- The `gcloud compute instances create` CLI default machine type, if `--machine-type`
  is omitted, is **`n1-standard-1`** — almost never what you want in production. Pick
  explicitly: `e2-standard-4`/`e2-medium` for general-purpose cost efficiency,
  `n2`/`n2d`/`c3` families for compute-bound workloads, `c3d`/`c4` for the newest
  Intel/AMD generations. Confirm current family availability in your target region
  with `gcloud compute machine-types list --zones=ZONE`.
- `--shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring` — Shielded
  VM is free, has no meaningful downside for standard Linux/Windows images, and should
  be the default on every VM you create; the only reason to omit it is an unsigned
  custom kernel that secure boot would reject.
- `--confidential-compute` / `--confidential-compute-type` — Confidential VM
  memory-encrypts the running instance (AMD SEV, AMD SEV-SNP, or Intel TDX depending
  on machine series and region); reach for it for regulated or highly sensitive
  workloads. Confirm the exact `--confidential-compute-type` enum values and
  machine-series compatibility for your target region against current docs before
  scripting — this matrix expands as new machine series ship.
- `--provisioning-model=SPOT` — Spot VMs (the current name for what used to be called
  "preemptible," now with no fixed 24-hour max runtime but still reclaimable any time
  Google needs the capacity back) at a steep discount. Pair with
  `--instance-termination-action=STOP` if you want the VM stopped-not-deleted on
  reclaim, and always run Spot capacity inside a MIG with autohealing so reclaimed
  instances get replaced automatically (see `references/load-balancing.md`).
- **Never use the Compute Engine default service account** for anything beyond a
  throwaway sandbox — it historically carries broad project Editor-equivalent access
  by default in older projects. Create a purpose-built service account per workload,
  as shown above.
- **Never embed secrets in metadata or a baked image.** Instance metadata is readable
  by anything with `compute.instances.get`/the metadata server itself; a baked image
  can be copied by anyone with access to it. Pull secrets at boot from Secret Manager
  using the VM's own IAM identity instead.

## Sources

- [Running startup scripts](https://cloud.google.com/compute/docs/startupscript)
- [Service accounts | Compute Engine](https://docs.cloud.google.com/compute/docs/access/service-accounts)
- [Create a VM that uses a user-managed service account](https://docs.cloud.google.com/compute/docs/access/create-enable-service-accounts-for-instances)
- [Packer googlecompute builder](https://developer.hashicorp.com/packer/integrations/hashicorp/googlecompute/latest/components/builder/googlecompute)
- [Building VM images using Packer](https://cloud.google.com/build/docs/building/build-vm-images-with-packer)
