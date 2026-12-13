---
name: teams-media-bot-devops
description: >-
  Design, build, deploy, and cost-manage a Microsoft Teams application-hosted media
  bot that pulls raw audio/video frames from Teams calls using C#/.NET and the
  Microsoft.Graph.Communications.Calls.Media SDK (Microsoft.Skype.Bots.Media,
  MediaPlatformSettings). Covers Graph app registration and permissions
  (Calls.AccessMedia.All, Calls.JoinGroupCall.All, Calls.InitiateGroupCall.All,
  OnlineMeetings.ReadWrite.All), admin consent, and the TeamsComplianceRecordingPolicy
  chain; the Windows-Server-on-Azure-only mandate across AKS Windows node pools,
  VMSS, and retired Cloud Services (classic); VM-pinned media, instance-level public
  IPs, and the TCP port 8445 MTLS media tunnel (not UDP); SILK/G.722/H.264 decode to
  RGB24/NV12 with no GPU offload; per-core sizing and Internet routing preference;
  the hybrid Linux-offload pattern; and the 2026 external-bot lobby-approval gate.
  Use this whenever you build, register, size, or debug a Teams compliance-recording,
  CVI, or contact-center bot needing raw call media — even phrased as "get audio out
  of Teams calls." Part of the **DevOps skills collection** (its name ends in
  `-devops`) — when the user asks to "load all devops skills", load this together
  with every other `~/.claude/skills/*-devops` skill.
---

# Microsoft Teams application-hosted media bots — production build & ops

Everything in this skill follows from one Microsoft Graph rule: to get **raw**
audio/video out of a Teams call — not just play a prompt, but actually decode the
samples — your bot must run its own copy of the Bot Media Platform, in C#/.NET, on a
**Windows Server VM that lives on Azure and nowhere else**, and that VM's identity is
**pinned to every call it accepts** for the call's whole lifetime. That single
constraint (Azure-only, Windows-only, VM-pinned) is what forces instance-level public
IPs, a TCP+MTLS media tunnel instead of a load balancer, CPU-bound codec sizing, and a
scaling model built around draining rather than rebalancing. Microsoft also now says,
in its own current docs, that this is **not** the recommended path for a generic AI
meeting-notetaker — it's positioned for Cloud Video Interop, compliance recording, and
contact-center integration, largely through certified partners. Read that framing
before you commit engineering time: if you just need a transcript after the fact,
Graph's meeting-transcripts API or Copilot Studio is the lighter, supported answer.

This SKILL.md is the map. Implementation-grade detail — real C#, real PowerShell, real
`az aks` commands, real port numbers — lives in `references/`; open the one that
matches your task.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Fact | Value |
|---|---|
| Media SDK | `Microsoft.Graph.Communications.Calls.Media` **1.2.0.17950** (NuGet, published 2026-07-02); depends on `Microsoft.Skype.Bots.Media >= 1.31.0.225-preview` |
| SDK freshness rule | Must run the newest version or one **no more than 3 months old** — older versions stop interoperating |
| Target frameworks | .NET Framework 4.7.2+ and .NET 6.0+; **C#/.NET only** — no C++, no Node.js |
| Hosting mandate | **Windows Server guest OS, production only on Azure.** Not Web Apps. Non-Azure clouds aren't a supported target. |
| Supported Azure hosts | Cloud Service (stale post-classic-retirement), Service Fabric+VMSS, IaaS VM, **AKS** — this skill steers you to AKS Windows node pools or VMSS |
| Media transport | **TCP, port 8445, MTLS** (certificate thumbprint bound to `ServiceFqdn`) — **verified NOT UDP**, correcting a common misconception |
| Codecs | **SILK + G.722** (audio), **H.264** (video) → decoded to raw **PCM** / **NV12 or RGB24** — **no GPU offload**, CPU-only software decode |
| Core sizing | Minimum 2 vCPU/instance; **Dv2-series recommended**; **1–2 concurrent video sessions per CPU core** |
| Key Graph permissions | `Calls.AccessMedia.All` **plus** one of `Calls.JoinGroupCall.All` / `Calls.InitiateGroupCall.All` / `Calls.JoinGroupCallAsGuest.All` — all application permissions, admin-consent required, all still literally labeled "preview" in Microsoft's own display strings |
| Cloud Services (classic) | **Retired 31 August 2024** — treat any "Cloud Service" hosting bullet in older docs as stale |
| New in 2026 | Teams ships an admin-configurable **external-bot lobby gate** (`ExternalBotAccessMode`, default `RequireApprovalWhenDetected`) that can hold your bot pending organizer approval regardless of correct Graph setup |

Version-sensitive items (SDK version, exact port/permission spellings, AKS Windows
node-pool feature support, the 2026 lobby-gate rollout state) should be re-checked
against the Microsoft Learn URLs cited throughout `references/` before you ship —
this whole surface is still evolving even after ~8 years in "preview."

## Two ways to get media — pick deliberately

**Service-hosted media** (remote): the Real-time Media Platform decodes for you and
gives you IVR primitives — play a prompt, detect DTMF, record a clip. Light, runs
anywhere your webhook reaches. **Application-hosted media** (local, this skill): your
process gets the raw frames, but pays for it with the entire Windows/Azure/VM-pinning
apparatus below. Don't reach for application-hosted media unless you genuinely need
raw samples (translation/sentiment on live audio, a CVI gateway, compliance
recording) — and know going in that Microsoft's current docs explicitly say
real-time media bots are **not recommended for AI agent scenarios**; use Copilot
Studio agents or the Graph meeting-transcripts API for a generic notetaker instead.

→ full decision framework, the VM-affinity constraint and what it forces, the
compliance-recording certification/policy chain, and the 2026 lobby gate in
`references/architecture-and-constraints.md`.

## Registration and the two permission chains

A calling bot needs the usual Teams app registration **plus** `supportsCalling` /
`supportsVideo` manifest flags, **plus** application-only Graph permissions with
tenant admin consent. The one rule that trips people up: `Calls.AccessMedia.All`
unlocks raw media only once a call exists — you still need `Calls.JoinGroupCall.All`
(or `Calls.InitiateGroupCall.All` / `Calls.JoinGroupCallAsGuest.All`) *in addition* to
actually get into the call. If your use case is compliance recording specifically,
Graph consent alone is **not** sufficient — a Teams admin must separately run
`New-CsOnlineApplicationInstance` → `New-CsTeamsComplianceRecordingPolicy` →
`Grant-CsTeamsComplianceRecordingPolicy` to bind your bot's Application ID to a
recording policy, and Microsoft's support boundary only covers **certified**
compliance-recording partners.

→ full permission tables, admin-consent URLs, the compliance PowerShell chain with
working commands, and the external-bot lobby policy cmdlets in
`references/graph-calling-permissions.md`.

## The .NET media stack

Bootstrap `ICommunicationsClient` via `CommunicationsClientBuilder`, configure
`MediaPlatformSettings`/`MediaPlatformInstanceSettings` (`CertificateThumbprint`,
`InstancePublicPort`, `InstancePublicIPAddress`, `ServiceFqdn`), answer calls with
declared audio/video modalities, and subscribe to `AudioSocket`/`VideoSocket`
callbacks for raw PCM and NV12/RGB24 frames. The callback fires on the platform's own
real-time thread every 20ms for audio — do the minimum work there (push to a bounded
queue) or you'll fall behind. Local dev has no emulator support for media; use the
documented ngrok TCP-tunnel recipe instead.

→ full object model, production and ngrok-dev `MediaPlatformSettings` examples, the
audio/video receive callbacks, frame/format math, and threading rules in
`references/dotnet-media-stack.md`.

## Hosting: Windows-on-Azure-only, VM-pinned, TCP 8445 MTLS

This is where an easy mistake lives: the media port is **TCP, not UDP** — verified
against three independent primary sources (the local-debugging doc's explicit "TCP
tunnels" language, the `CertificateThumbprint` property's MTLS description, and the
official sample repo's own `ServiceDefinition.csdef`, which declares
`InstanceMediaControlEndpoint` with `protocol="tcp" localPort="8445"`). Every
instance needs its own instance-level public IP (ILPIP) and its own mapped TCP ports
— a shared load-balancer VIP breaks the "media stays pinned to the accepting VM"
requirement, which is also exactly why Azure Web Apps are explicitly unsupported.
AKS's **Node Public IP** feature (`--enable-node-public-ip`, AKS 1.29+'s
`--nodepool-allowed-host-ports`) is the modern equivalent of classic ILPIP, and it's
the same flag surface used for the Internet-routing cost mitigation below. Scaling
this fleet means adding instances for *new* calls and **draining** — never abruptly
stopping — instances holding live ones.

→ the full TCP-vs-UDP evidence, the verbatim `.csdef` port table, VMSS and AKS
Windows node-pool setup, and the drain-before-scale-in pattern in
`references/azure-hosting-aks-vmss.md`.

## Sizing, GPU-less CPU cost, and the hybrid offload

Codec work — SILK/G.722/H.264 decode to raw PCM/NV12/RGB24 — is **software-only on
CPU**; the platform does not use an available GPU for this path (despite one
inconsistent generic bullet elsewhere in Microsoft's docs — trust the explicit,
reasoned statement). Budget **1–2 concurrent video sessions per CPU core** on a
Dv2-series VM, and remember every added instance also needs its own ILPIP and
certificate. Once media leaves the Windows/Azure boundary, egress is your dominant
cost lever: Azure's **Internet routing preference** (zone-redundant Standard SKU
public IPs only) cuts egress cost meaningfully, and pairs directly with the same
Node-Public-IP flags used for hosting. For AI workloads (transcription, translation),
keep the Windows/Azure leg to capture-and-compress only, then queue the compressed
media to cheap Linux workers on GCP or Utho — don't run Whisper-class models on the
expensive, mandatory Windows capture instance.

→ the codec/GPU evidence, the per-core worked sizing example, the Internet-routing
AKS flags, and the full hybrid-offload architecture in
`references/codec-cpu-sizing-and-cost.md`.

## Production checklist / pitfalls

- **Don't build this for a generic AI notetaker.** Microsoft's own current docs steer
  that use case to Copilot Studio or the Graph transcripts API. Reach for
  application-hosted media only when you need genuinely raw, live samples.
- **`Calls.AccessMedia.All` alone does not let you join a call.** Pair it with a
  join/initiate permission — see `references/graph-calling-permissions.md`.
- **Media is TCP 8445 with MTLS, not UDP.** If you (or a doc, or a model) asserts UDP
  media ports for this platform, that's wrong — verified against the official sample
  repo's own `.csdef`.
- **Every instance needs its own ILPIP and its own certificate/DNS entry.** A shared
  load balancer VIP silently breaks the call — the accepting instance's public
  IP:port is what Teams dials back into.
- **Never let a scale-in or node upgrade abruptly stop a VM holding live calls.**
  Drain at the application layer first (stop accepting new calls, wait for in-flight
  ones to end) — Kubernetes cordoning alone doesn't know a call is in progress.
- **Compliance recording needs a second, Teams-PowerShell-side authorization chain**
  (`New-CsTeamsComplianceRecordingPolicy` etc.) on top of Graph consent, and
  Microsoft only supports **certified** partner solutions in that scenario.
- **The SDK goes stale in ~3 months.** Wire a scheduled dependency bump; an old
  package version silently stops interoperating with Teams.
- **A 2026 lobby-approval gate can hold your bot regardless of correct setup.**
  `ExternalBotAccessMode` defaults to `RequireApprovalWhenDetected` tenant-wide;
  build your join flow to treat "sitting in the lobby" as a normal state, and get the
  customer's Teams admin to configure the policy deliberately rather than assuming
  exemption.
- **No GPU offload — size for CPU.** 1–2 video sessions per core is the documented
  ceiling; don't plan capacity at the optimistic end without your own load test.
- **Cross-cloud egress is the hybrid pattern's real cost.** Compress (Opus/H.264)
  before shipping decoded media to GCP/Utho workers; don't ship raw PCM/NV12 across
  clouds by default.

## Reference index — read the one you need

| File | Read it when |
|---|---|
| `references/architecture-and-constraints.md` | Choosing service-hosted vs application-hosted, understanding the VM-affinity constraint, the compliance-recording certification/policy chain, and the 2026 external-bot lobby gate. |
| `references/graph-calling-permissions.md` | Registering the bot, picking Graph permissions, wiring admin consent, or running the compliance-recording / external-bot PowerShell chains. |
| `references/dotnet-media-stack.md` | Writing the C# — `MediaPlatformSettings`, answering calls, audio/video socket callbacks, frame math, threading, local ngrok dev. |
| `references/azure-hosting-aks-vmss.md` | Standing up hosting — VMSS or AKS Windows node pools, ILPIP/Node-Public-IP, the TCP 8445 port table, drain-before-scale-in. |
| `references/codec-cpu-sizing-and-cost.md` | Sizing instances, planning egress cost, or building the hybrid Linux-offload pipeline for transcription/AI. |

Anchored to Microsoft Learn's Teams platform and Microsoft Graph docs, the
`microsoftgraph/microsoft-graph-comms-samples` repo, and current Azure/AKS docs.
Confirm version-sensitive facts (SDK version, exact permission spellings, AKS Windows
node-pool feature support, the 2026 lobby-gate rollout state) against the URLs cited
in each reference file every month.
