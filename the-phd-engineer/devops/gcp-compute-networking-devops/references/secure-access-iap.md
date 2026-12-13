# Secure access: IAP TCP forwarding instead of a bastion host

## Why not a public bastion

A public bastion/jump host is itself an internet-facing attack surface that needs
its own patching, monitoring, and hardening — and once compromised, it's a direct
pivot point into every private VM it can reach. IAP TCP forwarding removes the box
entirely: **Identity-Aware Proxy** tunnels an IAM-authenticated, TLS-encrypted TCP
stream from the caller's machine, through Google's network, to the target VM's
**internal** IP address. The VM needs no public IP, no open inbound port to
`0.0.0.0/0`, and no bastion in the path — authorization is "does this principal hold
`roles/iap.tunnelResourceAccessor`," not "can this IP reach this subnet."

## The two prerequisites, always

1. **A firewall rule** allowing ingress from IAP's TCP-forwarding source range to the
   port you're tunneling to.
2. **IAM roles** on the caller granting tunnel access (and, if using OS Login,
   POSIX-account provisioning).

```bash
gcloud compute firewall-rules create allow-ssh-ingress-from-iap \
  --network=prod-vpc --direction=INGRESS --action=allow \
  --rules=tcp:22 --source-ranges=35.235.240.0/20

gcloud compute firewall-rules create allow-rdp-ingress-from-iap \
  --network=prod-vpc --direction=INGRESS --action=allow \
  --rules=tcp:3389 --source-ranges=35.235.240.0/20
```

`35.235.240.0/20` (IPv4) is the fixed range IAP uses for all TCP forwarding traffic;
the IPv6 equivalent is `2600:2d00:1:7::/64`. Add a rule per port you need tunneled —
the range is the same, but the rule (and its `--rules=tcp:PORT`) is specific to what
you're allowing. If a hardened environment blocks all direct SSH/RDP from
`0.0.0.0/0` by default (as it should once IAP is set up), these are the *only*
SSH/RDP-shaped ingress rules that should exist.

```bash
gcloud projects add-iam-policy-binding my-project \
  --member="user:alice@example.com" \
  --role="roles/iap.tunnelResourceAccessor"
```

`roles/iap.tunnelResourceAccessor` can be scoped at the project, or narrower (a
specific instance, or an IAP-protected resource), via IAM conditions or by granting
on the resource directly rather than the project — narrow it to the specific
principals and instances that need it, the same way you'd scope any other IAM grant.

## Making the connection

```bash
# The convenient wrapped form — handles the tunnel and the ssh/scp invocation together
gcloud compute ssh my-vm --zone=us-east1-b --tunnel-through-iap

# The raw tunnel, for anything that isn't gcloud compute ssh — RDP, an internal
# admin UI, a database port, a Windows remote desktop client, etc.
gcloud compute start-iap-tunnel my-vm 3389 \
  --local-host-port=localhost:3389 --zone=us-east1-b
```

`start-iap-tunnel` binds a local port and forwards it through the tunnel; point any
local client (an RDP client, `psql`, a browser for an internal web UI) at
`localhost:LOCAL_PORT`. Omit the local port (`--local-host-port=localhost:0`, the
default) to let `gcloud` pick an arbitrary free one and print it. `gcloud compute
ssh --troubleshoot --tunnel-through-iap` runs IAP-aware connectivity diagnostics
(VM status, network reachability, IAP port forwarding) when a tunnel that should work
isn't — worth reaching for before manually re-deriving the firewall/IAM checklist.

### Tunneling to on-prem or non-Compute-Engine targets

Both `start-iap-tunnel` and `compute ssh` accept `--region --network` (plus, for
`start-iap-tunnel`, `--dest-group`) to tunnel to an **IP address or FQDN** instead of
a Compute Engine instance name — useful for reaching on-prem hosts over the same
VPC/hybrid connectivity IAP already has a path to, without a separate VPN client:

```bash
gcloud compute start-iap-tunnel 10.1.2.3 3389 \
  --region=us-east1 --network=prod-vpc
```

## OS Login — binding SSH identity to Google identity

OS Login replaces per-instance/per-project SSH key metadata with IAM-governed POSIX
account provisioning:

```bash
# Project-wide (every VM in the project)
gcloud compute project-info add-metadata --metadata=enable-oslogin=TRUE

# Or per-instance — instance metadata overrides the project setting either direction
gcloud compute instances add-metadata my-vm --zone=us-east1-b \
  --metadata=enable-oslogin=TRUE
```

Enabling OS Login makes Compute Engine **delete the VM's `authorized_keys` file** and
stop accepting connections from project/instance metadata SSH keys — it's a real
behavior switch, not an additive feature; roll it out deliberately, not on a
production fleet mid-incident.

| Role | Grants |
|---|---|
| `roles/compute.osLogin` | Log in as a non-sudo POSIX user. |
| `roles/compute.osAdminLogin` | Log in with sudo. |
| `roles/iap.tunnelResourceAccessor` | Required in addition, for the IAP tunnel itself. |
| `roles/iam.serviceAccountUser` | Required if the target VM has an attached service account. |
| `roles/compute.osLoginExternalUser` | Org-level grant, for users outside the VM's own organization. |

Two-factor: `gcloud compute project-info add-metadata --metadata=enable-oslogin-2fa=TRUE`
requires connecting users to have 2-Step Verification on their Google account first;
service accounts are exempt (they can't do interactive 2FA). OS Login doesn't support
every OS/image — it's unsupported on Windows Server, SQL Server images, Fedora CoreOS,
and SLES 16 at minimum; confirm current OS coverage before assuming it's universal.

Per-instance override is genuinely useful: leave `enable-oslogin=TRUE` project-wide,
then set `enable-oslogin=FALSE` on one specific break-glass/troubleshooting VM that
needs to fall back to metadata SSH keys for some legacy tooling reason — instance
metadata wins over project metadata either direction.

## IAP for TCP forwarding vs IAP on a load balancer

Same underlying product name, two different attachment points — don't conflate them:

- **This file**: IAP **TCP forwarding** tunnels raw TCP (SSH, RDP, a DB port) to a
  VM's internal IP. Configured via firewall rule + `roles/iap.tunnelResourceAccessor`
  + `gcloud compute start-iap-tunnel`.
- **`references/load-balancing.md`**: IAP **on a backend service**
  (`--iap=enabled,oauth2-client-id=...,oauth2-client-secret=...`) gates **HTTP(S)
  requests** through a load balancer behind a Google sign-in page — an
  authentication front door for a web app, no tunnel or `start-iap-tunnel` involved.

A team that's enabled one often assumes the other is "already handled" — verify which
one a given requirement actually needs.

## Audit and logging

IAP tunnel connections are IAM-authenticated actions and show up in **Cloud Audit
Logs**; add `--enable-logging` to the IAP-source firewall rules to also get VPC Flow
Logs / firewall rule logging entries for every tunnel connection from
`35.235.240.0/20`. Between the two, you get both "who was authorized" (Audit Logs)
and "what actually connected, when" (firewall/flow logs) — worth having both before
you need to reconstruct an access timeline during an incident.

For access policies richer than "has this IAM role" — device trust, geographic
restriction, requiring a managed/compliant device — layer **Context-Aware Access** /
BeyondCorp Enterprise access levels on top of IAP; that's a distinct, deeper product
surface beyond IAP TCP forwarding's default behavior and worth a dedicated look if
the requirement is coming from a compliance or zero-trust initiative rather than
"stop running a bastion."

## Gotchas

- **Missing the firewall rule.** By far the most common failure — the tunnel just
  hangs/times out with no useful client-side error. Check the firewall rule and the
  port it allows *first*.
- **Rule allows the wrong port.** The IAP source-range rule needs `--rules=tcp:PORT`
  for whatever port you're actually tunneling to — a rule that only opens `tcp:22`
  won't help a `start-iap-tunnel my-vm 3389` call.
- **Leaving old public SSH/RDP rules in place "just in case."** Defeats the security
  benefit of setting up IAP in the first place — once IAP tunneling works, remove or
  tighten the `0.0.0.0/0` rules.
- **Enabling OS Login without telling anyone it deletes `authorized_keys`.** Existing
  key-based access breaks the moment it's turned on; communicate before enabling
  project-wide.
- **Forgetting `roles/iam.serviceAccountUser` when the VM has an attached SA.** OS
  Login + IAP tunnel access alone isn't enough if the connecting principal also needs
  to interact with the VM's service account identity.
- **Assuming `--zone` is optional everywhere.** `start-iap-tunnel` and `compute ssh`
  will prompt interactively (breaking any non-interactive script) if `--zone` isn't
  set and can't be inferred — always pass it explicitly in automation.
- **VPC Service Controls or org policy additionally gating IAP.** Large orgs
  sometimes layer a service perimeter or org policy constraint on top of IAP access —
  if tunnel access fails despite correct firewall/IAM, check for an org-level policy
  before assuming a config mistake on the project. Confirm the exact constraint name
  relevant to your org against current docs rather than guessing at one.

## Sources

- [Use IAP for TCP forwarding](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding)
- [Set up IAP TCP forwarding](https://docs.cloud.google.com/iap/docs/tcp-by-host)
- [About OS Login](https://docs.cloud.google.com/compute/docs/oslogin)
- [Set up OS Login](https://docs.cloud.google.com/compute/docs/oslogin/set-up-oslogin)
