# uthoctl CLI, utho-go SDK, PAT auth, and raw REST

Everything here is anchored to `github.com/uthoplatforms/utho-cli` and
`github.com/uthoplatforms/utho-go` (source read 2026-07-17). Command/flag/struct
names are copied from those repos; where a repo does not confirm a detail it is
marked **verify**.

## Table of contents
- [The PAT model](#the-pat-model)
- [Install uthoctl](#install-uthoctl)
- [Authenticate](#authenticate)
- [Command tree](#command-tree)
- [Common CLI recipes](#common-cli-recipes)
- [utho-go SDK](#utho-go-sdk)
- [Raw REST with curl](#raw-rest-with-curl)
- [Using the token in CI](#using-the-token-in-ci)
- [Sources](#sources)

## The PAT model

> "Personal Access Token (PAT) is the only method of authenticating with the API."
> — `utho-cli` README.

- Generate/manage tokens in the control panel: **https://console.utho.com/api**
  (the CLI's `auth` help and the cloud-controller docs both point here; the SDK
  README also references `console.utho.com/switch/api` — same Applications/API page,
  verify the current path in the console).
- Every request carries `Authorization: Bearer <PAT>`. There is no separate
  access-key/secret pair, no request signing, no STS-style temporary credentials.
- A PAT is **full account access**. Scope/rotation controls, if any, are managed in
  the panel — verify current options. Treat the token like a cloud root key.

## Install uthoctl

`uthoctl` is a Go/Cobra binary shipped as release tarballs (no Homebrew/apt formula
confirmed in-repo — check the releases page for newer channels).

```bash
# Linux amd64 — pick the version from the releases page
VER=<version>
curl -LO "https://github.com/uthoplatforms/utho-cli/releases/download/v${VER}/uthoctl_${VER}_linux_amd64.tar.gz"
tar xf "uthoctl_${VER}_linux_amd64.tar.gz"
sudo mv uthoctl /usr/local/bin/

# macOS Apple Silicon
curl -LO "https://github.com/uthoplatforms/utho-cli/releases/download/v${VER}/uthoctl_${VER}_darwin_arm64.tar.gz"
tar xf "uthoctl_${VER}_darwin_arm64.tar.gz" && sudo mv uthoctl /usr/local/bin/

uthoctl --help          # top-level help
```

Windows: download the release zip, extract, add to `PATH`.

## Authenticate

```bash
uthoctl auth            # prompts: "Enter your api token:" (input hidden)
```

`auth` reads the token with a hidden prompt and writes it via Viper to
**`~/.config/uthoctl.yaml`** as YAML:

```yaml
# ~/.config/uthoctl.yaml  (created by `uthoctl auth`)
token: <YOUR_PAT>          # stored in PLAINTEXT
```

Implications:
- On a laptop this is acceptable. On shared CI it is not — the token sits readable on
  disk. Prefer env injection for automation (see [CI](#using-the-token-in-ci)); the
  CLI reads the `token` key via Viper, so a `UTHO`/Viper-compatible env override may
  work, but the repo only *guarantees* the file path — **verify** env-var support
  against your CLI version before depending on it.
- `chmod 600 ~/.config/uthoctl.yaml` at minimum.

Verify the token immediately:

```bash
uthoctl account get     # returns account info if the PAT is valid
```

## Command tree

Verified from `utho-cli/cmd/*.go`. Every top-level noun follows the same
`create / get / list / delete` shape (Cobra), with extra subcommands where noted.

| Command | Purpose | Subcommands / notes |
|---|---|---|
| `uthoctl auth` | Save PAT to `~/.config/uthoctl.yaml` | interactive prompt |
| `uthoctl account get` | Account info | — |
| `uthoctl instance` | Compute instances | `create`, `get`, `list`, `delete` |
| `uthoctl loadbalancer` | Load balancers | `create`, `get`, `list`, `delete`, `acl` |
| `uthoctl firewall` | Firewalls | `create`/`get`/`list`/`delete` (+ rule subcommands) |
| `uthoctl domain` | DNS domains + records | manage domain and its records |
| `uthoctl vpc` | VPC networks | `create`/`get`/`list`/`delete` |
| `uthoctl kubernetes` | Managed K8s (UKC) | `create`, `get`, `list`, `delete` |
| `uthoctl targetgroup` | LB target groups | `create`/`get`/`list`/`delete` |
| `uthoctl autoscaling` | Autoscaling groups | `create`/`get`/`list`/`delete` |
| `uthoctl objectstorage` | S3-compatible object storage | `create`/`get`/`list`/`delete` |
| `uthoctl action` | Long-running action status | — |

Destructive `delete` commands call an interactive `y/n` confirmation
(`helper.Ask()`); cluster deletion additionally sends a fixed confirm string. Do not
assume deletes are non-interactive in scripts.

## Common CLI recipes

```bash
# Compute: create / list / inspect / delete
uthoctl instance create web-01 \
  --dcslug inmumbaizone2 --image ubuntu-22.04-x86_64 \
  --planid 10045 --billingcycle hourly \
  --firewall <firewall-id> --enablebackup false
uthoctl instance list
uthoctl instance get <instance-id>
uthoctl instance delete <instance-id>        # prompts y/n

# Instance create flags (from cmd/instance.go): --dcslug --image --planid --auth
#   --root_password --firewall --enablebackup --support --management
#   --billingcycle --backupid --snapshotid --sshkeys
# Provide EITHER --auth (ssh-key auth) OR --root_password.

# Load balancer (type is application | network)
uthoctl loadbalancer create edge-lb --dcslug inmumbaizone2 --type application
uthoctl loadbalancer get <lb-id>
uthoctl loadbalancer list

# Managed Kubernetes (UKC)
uthoctl kubernetes create prod-cluster \
  --dcslug inmumbaizone2 --cluster_version <ver> --cluster_label prod \
  --auth <auth> --vpc <vpc-id> --security_groups <sg-id>
uthoctl kubernetes list
uthoctl kubernetes get <cluster-id>
```

Caveat on `kubernetes create`: the CLI's create path constructs
`CreateKubernetesParams` but passes an **empty node-pool slice**, so worker pools are
not fully expressible through CLI flags today — drive node-pool topology through the
SDK/API or the control panel and use the CLI for lifecycle/list/get. **Verify**
against your `uthoctl` version.

Discover valid `--image`, `--planid`, `--cluster_version`, and `dcslug` values from
the API/panel (or the `utho_images` Terraform data source). Plan IDs are not stable
across accounts/regions — never hard-code them into shared scripts.

## utho-go SDK

```bash
go get github.com/uthoplatforms/utho-go
```

```go
package main

import (
	"fmt"
	"log"

	"github.com/uthoplatforms/utho-go/utho"
)

func main() {
	// PAT-authenticated client; base URL is https://api.utho.com/v2/ (const BaseUrl).
	client, err := utho.NewClient("YOUR_PAT")
	if err != nil {
		log.Fatal(err)
	}

	// --- Create a cloud instance -------------------------------------------------
	inst, err := client.CloudInstances().Create(utho.CreateCloudInstanceParams{
		Dcslug:         "inmumbaizone2",
		Image:          "ubuntu-22.04-x86_64",
		Planid:         "10045",
		Billingcycle:   "hourly",
		EnablePublicip: "true",
		Cpumodel:       "amd",
		Firewall:       "<firewall-id>",
		Cloud:          []utho.CloudHostname{{Hostname: "web-01"}},
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println("instance:", inst.ID, inst.Ipv4, inst.Status)

	// --- Create a managed Kubernetes cluster with a node pool --------------------
	k8s, err := client.Kubernetes().Create(utho.CreateKubernetesParams{
		Dcslug:         "inmumbaizone2",
		ClusterLabel:   "prod",
		ClusterVersion: "<ver>",
		Vpc:            "<vpc-id>",
		SecurityGroups: "<sg-id>",
		Nodepools: []utho.CreateNodepoolsParams{{
			Label:    "pool-1",
			Size:     "<plan-id>",   // node plan
			PoolType: "<type>",
			Count:    "3",
			// MaxCount + Policies enable autoscaling (verify field semantics vs API)
		}},
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println("cluster:", k8s.ID, k8s.Status)
}
```

Service accessors on the client (from `utho-go/utho/*.go`): `CloudInstances()`,
`Loadbalancers()`, `Kubernetes()`, `Firewall()`, plus services for account, action,
API keys, auto-scaling, domain, EBS, ISO, monitoring, object storage, SQS, SSL,
stacks, target groups, and VPC — each with `Create/Read/List/Delete`-style methods.

Verified input structs:

```go
// CreateLoadbalancerParams: Name, Dcslug, Type ("application" | "network")
lb, _ := client.Loadbalancers().Create(utho.CreateLoadbalancerParams{
	Name: "edge-lb", Dcslug: "inmumbaizone2", Type: "application",
})

// Delete a cluster — Confirm string is mandatory and fixed:
_, _ = client.Kubernetes().Delete(utho.DeleteKubernetesParams{
	ClusterId: <id>,
	Confirm:   "I am aware this action will delete data and cluster permanently",
})
```

The default HTTP client uses a 300-second timeout (`utho-go/utho/utho.go`) — long
enough for slow provisioning calls; wrap your own `context` deadlines around
orchestration logic rather than relying on it.

## Raw REST with curl

Every client is a wrapper over the same endpoints, so anything unmodeled can be hit
directly:

```bash
export UTHO_PAT=...    # never echo/commit this
BASE="https://api.utho.com/v2"

# List instances
curl -sS "$BASE/cloud" -H "Authorization: Bearer $UTHO_PAT"

# Create a load balancer
curl -sS -X POST "$BASE/loadbalancer" \
  -H "Authorization: Bearer $UTHO_PAT" \
  -H "Content-Type: application/json" \
  -d '{"name":"edge-lb","dcslug":"inmumbaizone2","type":"application"}'
```

Exact paths/verbs/field names per endpoint: read them off the SDK service file for
that resource (e.g. `utho/load_balancer.go`) or the API portal at
**https://utho.com/api-docs** — treat those as the source of truth, and **verify**
any path you did not read directly, since the v2 surface evolves.

## Using the token in CI

- Store the PAT as a masked/secret CI variable (`UTHO_PAT`), never in the repo.
- For `uthoctl` in CI, materialize the config file at runtime from the secret and
  delete it after, rather than committing it:

  ```bash
  install -m 600 /dev/null "$HOME/.config/uthoctl.yaml"
  printf 'token: %s\n' "$UTHO_PAT" > "$HOME/.config/uthoctl.yaml"
  uthoctl account get
  ```
- For Terraform, pass it as a sensitive variable via `TF_VAR_utho_token` (see
  `terraform-provider-utho.md`) — do not put it in a committed `.tfvars`.
- For the SDK, read `os.Getenv("UTHO_PAT")`; never bake it into the binary.
- Rotate the token on any suspected exposure; because one PAT is full account access,
  a leaked token = full compromise.

## Sources

- CLI: https://github.com/uthoplatforms/utho-cli (`cmd/`, `helper/helper.go`, README)
- SDK: https://github.com/uthoplatforms/utho-go (`utho/utho.go`, `utho/cloud_instances.go`, `utho/kubernetes.go`, `utho/load_balancer.go`, README)
- API portal: https://utho.com/api-docs • Token panel: https://console.utho.com/api
