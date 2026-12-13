# Azure hosting: AKS Windows node pools, VMSS, and the TCP 8445 MTLS media port

This is the networking reference, and it starts with a correction to a claim you may
have seen elsewhere (including in earlier drafts of this very research): **the
application-hosted media port is TCP, not UDP.**

## Contents
- [TCP 8445 MTLS — the verified correction](#tcp8445)
- [Ground truth from the official sample repo](#ground-truth)
- [Why Web Apps and plain container services can't do this](#why-not-webapps)
- [VMSS: ILPIP the classic way](#vmss)
- [AKS Windows node pools: the modern path](#aks)
- [AKS Node Public IP — the ILPIP equivalent](#node-public-ip)
- [Opening the media port through AKS's managed NSG](#host-ports)
- [Windows node pool specifics](#windows-node-pool)
- [Scaling without abruptly killing calls](#scaling)
- [Health probes](#health)
- [Official docs](#docs)

<a id="tcp8445"></a>
## TCP 8445 MTLS — the verified correction

An earlier pass at this research asserted the media port used **UDP**. That is
**wrong**, and it's a genuinely easy mistake to make — most RTP-based VoIP media
planes *are* UDP, and at least one open GitHub issue against the official sample repo
is titled around "MediaPlatform not opening UDP ports," which reads at a glance like
confirmation. It isn't: that issue is a developer's own misdiagnosis of a binding
failure, not documentation of the actual protocol.

The protocol is **TCP**, secured with **mutual TLS (MTLS)**, on a port **conventionally
8445** (it's configurable, but every official sample and doc uses 8445). Three
independent, primary sources confirm this:

1. **Microsoft Learn, "Debug Calling & Meeting Bots Locally,"** states it in plain
   prose: *"Messaging bots use HTTP, but calls and online meeting bots use the
   lower-level TCP,"* and the worked ngrok example is explicit:
   ```yaml
   media:
       addr: 8445
       proto: tcp
   ```
   with the surrounding text calling 8445 "the application-hosted port" and
   describing the whole local-media setup as using **"certificates and TCP
   tunnels."**
2. **The `MediaPlatformInstanceSettings.CertificateThumbprint` class doc** describes
   its purpose as *"Thumbprint of a local server certificate to support **MTLS
   authentication** of the Media Platform with the Microsoft Skype/Teams calling
   services"* — TLS-family mutual auth is a TCP/TLS concept; it doesn't apply to a
   bare UDP/RTP stream.
3. **The official sample repo's own Azure Cloud Services configs** (both
   `AudioVideoPlaybackBot` and `PolicyRecordingBot`) declare the media endpoint with
   `protocol="tcp"` explicitly — see below.

Treat **"TCP 8445, MTLS-secured, certificate thumbprint must match `ServiceFqdn`"**
as the correct, verified answer. If you encounter guidance (including AI-generated
guidance) asserting UDP media ports for application-hosted bots, it's wrong.

<a id="ground-truth"></a>
## Ground truth from the official sample repo

The `ServiceDefinition.csdef` for both official Local Media samples define three
endpoints identically. This is the actual infrastructure-as-config Microsoft ships,
and it's the clearest evidence of the real port/protocol shape:

```xml
<Endpoints>
  <!-- Signaling / notification webhook — public 443, forwarded to local 9441 -->
  <InputEndpoint name="DefaultEndpoint" protocol="tcp" port="443" localPort="9441" />

  <!-- Low-level call-control channel, one public port per instance -->
  <InstanceInputEndpoint name="InstanceCallControlEndpoint" protocol="tcp" localPort="10100">
    <AllocatePublicPortFrom>
      <FixedPortRange max="10199" min="10100" />
    </AllocatePublicPortFrom>
  </InstanceInputEndpoint>

  <!-- The media tunnel — TCP, MTLS, one public port per instance -->
  <InstanceInputEndpoint name="InstanceMediaControlEndpoint" protocol="tcp" localPort="8445">
    <AllocatePublicPortFrom>
      <FixedPortRange max="20199" min="20100" />
    </AllocatePublicPortFrom>
  </InstanceInputEndpoint>
</Endpoints>
```

Three distinct TCP surfaces, all confirmed `protocol="tcp"` in Microsoft's own
sample config:

| Endpoint | Protocol | Local port | Public port | Purpose |
|---|---|---|---|---|
| `DefaultEndpoint` | TCP | 9441 | 443 | HTTPS notification/webhook callback (Graph → bot signaling) |
| `InstanceCallControlEndpoint` | TCP | 10100 | 10100–10199 (per instance) | Low-level call-control channel |
| `InstanceMediaControlEndpoint` | TCP | 8445 | 20100–20199 (per instance) | **The MTLS media tunnel** |

Note the two `InstanceInputEndpoint`s (call-control and media) each allocate from a
**fixed public port range with one port per instance** — this is the concrete
mechanism behind "each VM instance needs its own public-facing port mapped to that
specific instance" from `architecture-and-constraints.md`. Reproduce this shape
(dedicated per-instance TCP ports from a fixed range, not a shared LB VIP) on
whichever substrate you choose below.

<a id="why-not-webapps"></a>
## Why Web Apps and plain container services can't do this

Azure Web Apps (and most "just run a container" PaaS offerings) terminate inbound
traffic at a shared, multi-tenant front end and NAT/route to your instance — there is
no way to hand one specific customer/call an instance-addressable public IP and an
arbitrary TCP port 1:1 mapped to a single backend process. The media tunnel needs
exactly that: Teams dials back into *the specific IP:port the accepting instance
published*, not a load-balanced VIP that could land on a different backend. That's
the whole reason the supported list is Cloud Service / Service Fabric+VMSS / IaaS VM
/ AKS and explicitly excludes Web Apps.

<a id="vmss"></a>
## VMSS: ILPIP the classic way

For a VM Scale Set, get one public IP per instance via **"Public IPv4 per virtual
machine"** (the VMSS-native ILPIP mechanism — a per-instance `PublicIPAddress`
resource attached to each NIC, not a load-balancer frontend), then configure a **NAT
rule on the load balancer** (or per-instance public IP directly) so the
media/call-control ports land on that instance specifically. See [Public IPv4 per
virtual machine](https://learn.microsoft.com/en-us/azure/virtual-machine-scale-sets/virtual-machine-scale-sets-networking#public-ipv4-per-virtual-machine)
and [instance-level public IP (classic overview)](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-instance-level-public-ip)
for the setup mechanics — the terminology "instance-level public IP (ILPIP)" persists
across both the classic Cloud Services docs and the modern VMSS docs.

<a id="aks"></a>
## AKS Windows node pools: the modern path

This skill's brief and the direction of the Azure ecosystem both point here over
VMSS/Cloud Services for new builds: **AKS with a dedicated Windows node pool**,
because it gives you Kubernetes-native scheduling, health, and rollout tooling on top
of what is fundamentally still "a fleet of Windows VMs each needing their own public
IP" underneath.

<a id="node-public-ip"></a>
## AKS Node Public IP — the ILPIP equivalent

AKS's **Node Public IP** feature is the direct analog of VMSS's "public IPv4 per
virtual machine" / classic ILPIP — each node in the pool gets its own dedicated
public IP, verifiable via the underlying VMSS instances:

```bash
# New cluster, nodes get individual public IPs:
az aks create \
    --resource-group <resourceGroup> \
    --name <aksClusterName> \
    --location <region> \
    --enable-node-public-ip \
    --generate-ssh-keys

# Or add a node pool to an existing cluster:
az aks nodepool add \
    --resource-group <resourceGroup> \
    --cluster-name <aksClusterName> \
    --name <newNodePool> \
    --enable-node-public-ip
```

For stable addressing (a public IP prefix you control, rather than arbitrary
ephemeral IPs each time a node is replaced), bring your own prefix:

```bash
az network public-ip prefix create \
    --length 28 --location <region> \
    --name <publicIPPrefixName> --resource-group <resourceGroup>

az aks nodepool add \
    --resource-group <resourceGroup> --cluster-name <aksClusterName> \
    --name <newNodePool> --enable-node-public-ip \
    --node-public-ip-prefix-id /subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.Network/publicIPPrefixes/<publicIPPrefixName>
```

**Operational gotcha this creates:** `ServiceFqdn` and the MTLS certificate must
match a **stable** DNS name (`azure-hosting-aks-vmss.md` / `dotnet-media-stack.md`),
but a node's specific public IP is not guaranteed stable across node
recreation/upgrade unless you're pinned to a prefix you own. Plan a small reconciler
(or an AKS admission/startup hook) that re-publishes each node's current public IP to
your DNS zone (one A/CNAME record per instance, e.g. `bot-<nodeName>.media.contoso.com`)
whenever a node comes up — don't assume the IP-to-hostname mapping is static.

Locate a node's current public IP with:

```bash
az vmss list-instance-public-ips \
    --resource-group <MC_region_aksClusterName_region> \
    --name <virtualMachineScaleSetName>
```

(AKS backs node pools with a VM Scale Set internally — the node resource group,
prefixed `MC_`, is where that VMSS actually lives.)

<a id="host-ports"></a>
## Opening the media port through AKS's managed NSG

AKS manages its own NSG on the node pool's subnet; nodes using node-public-IPs that
listen on a host port need an explicit allow rule, which AKS can generate for you
(**requires AKS 1.29+**):

```bash
az aks create \
    --resource-group <resourceGroup> \
    --name <aksClusterName> \
    --nodepool-name <nodePoolName> \
    --enable-node-public-ip \
    --nodepool-allowed-host-ports 8445/tcp,10100-10199/tcp,443/tcp \
    --generate-ssh-keys

# Or on an existing node pool:
az aks nodepool update \
    --resource-group <resourceGroup> --cluster-name <aksClusterName> \
    --name <nodePoolName> \
    --allowed-host-ports 8445/tcp,10100-10199/tcp,443/tcp
```

Bind your pod's container port directly to the node's host port
(`hostPort: 8445` in the pod spec, or use AKS's automatic host-port assignment
feature) so the media tunnel terminates on the exact node that owns the call — this
preserves the VM-affinity semantics from `architecture-and-constraints.md`, whereas
routing through a Kubernetes `Service`/Ingress would reintroduce the shared-VIP
problem the whole design exists to avoid.

**Flag for verification:** official AKS docs demonstrate the host-port-allowlist and
automatic-host-port-assignment features with **Linux** node-selector examples
(`nodeSelector: kubernetes.io/os: linux`); I could not directly confirm from primary
docs, in this pass, that `--enable-node-public-ip` plus `--allowed-host-ports`
together are fully supported on a **Windows** node pool specifically (some
Windows-node-pool + Standard-Load-Balancer + node-public-IP combinations have
historically needed separate feature work per AKS's own GitHub issue tracker).
Confirm against `az aks nodepool add --help` and the current [AKS release
notes](https://github.com/Azure/AKS/releases) for your target AKS version before
committing to this exact flag combination on Windows; if it's not yet supported, fall
back to per-node NSG rules applied directly (bypassing the managed
`--allowed-host-ports` convenience flag) or to VMSS.

<a id="windows-node-pool"></a>
## Windows node pool specifics

- **OS SKU**: use **Windows Server 2022** or **Windows Server 2025**. **Windows
  Server 2019 is not supported starting Kubernetes 1.33** — don't provision new 2019
  pools, and plan migration off any that exist before upgrading past 1.33.
- **Generation 2 VMs**: supported starting Windows Server 2022, and the default on
  Windows Server 2025 — prefer Gen2 where your chosen VM size supports it.
- AKS clusters require at least one **Linux** system node pool alongside any Windows
  user node pools — you cannot run an all-Windows cluster. Put your media-bot
  deployment on a dedicated Windows **user** node pool with a `nodeSelector`/taint
  keeping other workloads off it (each node is sized for 1-2 media sessions per core
  per `codec-cpu-sizing-and-cost.md` — you don't want unrelated pods competing for
  that CPU budget). Re-verify this system-pool requirement against current AKS docs;
  it reflects long-standing, well-established AKS behavior but was not re-fetched
  from a primary source in this specific verification pass.
- **Windows node pools don't support service-principal rotation** — use a managed
  identity instead (`az aks update --enable-managed-identity`), which sidesteps the
  issue entirely.
- The default **TCP idle timeout inside Windows OS is a fixed 4 minutes**, not
  configurable, for connections between containers on the same node — unlikely to
  affect the externally-facing MTLS tunnel itself, but worth knowing if you add any
  intra-node sidecar communication (e.g., shipping decoded frames to a local
  transcription sidecar over TCP) that might sit idle longer than that.

<a id="scaling"></a>
## Scaling without abruptly killing calls

Because a call is pinned to the instance that accepted it
(`architecture-and-constraints.md`), "scale" and "drain" are not the Kubernetes
defaults:

- **Scale out** = add nodes/pods that can accept *new* incoming calls. This is
  ordinary HPA/cluster-autoscaler behavior on a custom metric (e.g., active-call
  count or CPU), nothing special.
- **Scale in / upgrade / node image update** = never just terminate a node holding
  live calls. Microsoft's own words: *"If there are any real-time media calls in
  progress when the VM is stopped, those calls are abruptly terminated."* Before
  removing a node:
  1. Mark it **unschedulable for new calls** at your application layer (stop
     answering/joining new calls on that instance — this is your own logic, not a
     Kubernetes primitive; Kubernetes cordoning a node doesn't tell Teams anything).
  2. Wait for its in-flight call count to reach zero (poll your own `ICall`
     collection), with a bounded max-drain timeout for calls that never end cleanly.
  3. Only then cordon/drain the Kubernetes node and let the scale-in or upgrade
     proceed.
  - On VMSS directly (including the VMSS backing an AKS node pool), pair this with
    **VMSS instance protection** (`protectFromScaleIn`) so the scale-set autoscaler
    cannot pick a node mid-call for removal out from under your drain logic.
  - Implement this as a `preStop` hook / graceful-termination controller with a
    `terminationGracePeriodSeconds` long enough to cover your worst-case drain (a
    30-60 minute compliance-recording call is not unusual — size the grace period to
    your real p99 call length, not a generic Kubernetes default of 30 seconds).

<a id="health"></a>
## Health probes

Standard Kubernetes liveness/readiness probes work for the *process* (is the
`ICommunicationsClient` up, is the notification webhook responding), but they cannot
see call-level health. Add your own metrics/alerting for: media-socket connect
failures (cert/`ServiceFqdn` mismatches show up here), sustained per-core session
count above your sizing budget (`codec-cpu-sizing-and-cost.md`), and drain-timeout
breaches from the scaling logic above — these are the failure modes that actually
bite in production, and generic HTTP health checks won't surface any of them.

<a id="docs"></a>
## Official docs

- Build Application-hosted Media Bots (hosting options, ILPIP) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots
- Debug Calling & Meeting Bots Locally (TCP tunnel confirmation) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/debugging-local-testing-calling-meeting-bots
- AudioVideoPlaybackBot ServiceDefinition.csdef — https://github.com/microsoftgraph/microsoft-graph-comms-samples/blob/master/Samples/V1.0Samples/LocalMediaSamples/AudioVideoPlaybackBot/ServiceDefinition.csdef
- PolicyRecordingBot ServiceDefinition.csdef — https://github.com/microsoftgraph/microsoft-graph-comms-samples/blob/master/Samples/V1.0Samples/LocalMediaSamples/PolicyRecordingBot/ServiceDefinition.csdef
- Public IPv4 per virtual machine (VMSS) — https://learn.microsoft.com/en-us/azure/virtual-machine-scale-sets/virtual-machine-scale-sets-networking#public-ipv4-per-virtual-machine
- Use instance-level public IPs in AKS (Node Public IP) — https://learn.microsoft.com/en-us/azure/aks/use-node-public-ips
- Windows Server on AKS FAQ — https://learn.microsoft.com/en-us/azure/aks/windows-faq
- Cloud Services (classic) retirement — https://azure.microsoft.com/en-us/updates/cloud-services-classic-retirement-announcement-feb2024/
- VMSS instance protection — https://learn.microsoft.com/en-us/azure/virtual-machine-scale-sets/virtual-machine-scale-sets-instance-protection
