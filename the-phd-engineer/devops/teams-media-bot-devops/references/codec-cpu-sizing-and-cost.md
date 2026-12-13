# Codec/CPU sizing and cost — per-core session math, egress mitigation, hybrid offload

Two facts drive every capacity and cost decision in this stack: **codec work is
CPU-only software decode with no GPU offload**, and **egress out of Azure is the
dominant variable cost** once you're moving raw or lightly-compressed media anywhere
off-instance. This reference gives you the math for both, plus the hybrid pattern
that keeps the expensive Windows/Azure footprint as thin as possible.

## Contents
- [The codec set](#codecs)
- [No GPU offload — and a documentation contradiction to know about](#no-gpu)
- [Per-core session math](#per-core)
- [Sizing worked example](#worked-example)
- [Egress cost mitigation: Azure routing preference](#routing-preference)
- [The hybrid Linux-offload pattern](#hybrid)
- [Official docs](#docs)

<a id="codecs"></a>
## The codec set

Quoting the current "Real-time Media Call & Meeting for Bots" page directly: *"It uses
codecs such as **SILK and G.722** for audio and **H.264** for video."* These are
decoded/encoded for you by the Bot Media Platform; you never touch SILK/G.722/H.264
bitstreams directly (see `dotnet-media-stack.md` for the socket-level receive API).

Raw output formats, also confirmed on that page:

- **Audio**: PCM, 16,000 samples/sec × 16 bits/sample (640 bytes per 20ms frame).
- **Video**: your choice of **NV12** (12 bits/pixel) or **RGB24** (24 bits/pixel), at
  640×360, 1280×720, or 1920×1080, 30 fps.

Microsoft's newer **Satin** codec (AI-enhanced, used broadly across Teams/Skype
calling since ~2021, operating 6–36 kbps at 32kHz) is **not** named anywhere in the
Bot Media Platform's own documentation as a codec the platform decodes for bots —
only SILK/G.722/H.264 are. This is worth flagging rather than assuming: it's
unconfirmed whether Satin-negotiated legs get transcoded to SILK/G.722 before
reaching your bot, or whether the platform simply doesn't offer Satin to bot
endpoints at all. Either way, don't hardcode assumptions about the wire codec — build
against the raw PCM/NV12/RGB24 the SDK hands you.

<a id="no-gpu"></a>
## No GPU offload — and a documentation contradiction to know about

The requirements page is explicit and gives the reason:

> "The Real-time Media Platform doesn't take advantage of any Graphics Processing
> Units (GPU) available on the VM to off-load H.264 video encoding/decoding. Instead,
> video encode and decode are done in software on the CPU. If a GPU is available, the
> bot may take advantage of it for its own graphics rendering, for example, if the
> bot is using a 3D graphics engine."

That's unambiguous and repeated consistently across search verification. **However**,
a separate, newer overview page ("Real-time Media Call & Meeting for Bots," in a
generic "significant infrastructure investment" bullet list) lists **"Windows Server
VMs with GPU capabilities for video processing"** as an infrastructure requirement —
which contradicts the explicit statement above. This looks like stale/generic
boilerplate on the newer page rather than a real platform change (nothing else in
current docs, samples, or the codec-math section describes any GPU-accelerated code
path, and the explicit no-GPU statement gives a specific technical reason). **Size
your instances assuming CPU-only decode.** If you find evidence GPU offload actually
shipped, that would be a significant, worth-re-verifying platform change — don't take
the single generic bullet as confirmation on its own.

<a id="per-core"></a>
## Per-core session math

Also from the requirements page, verbatim: *"A video-enabled bot may be able to
sustain only **one or two concurrent media sessions per CPU core** (if using the
'raw' RGB24 or NV12 video formats)."*

- **Minimum VM shape**: at least 2 CPU cores; **Dv2-series recommended** on Azure
  specifically, or a minimum 4 vCPU for other VM families.
- **Dv2-series reference point** (`Standard_D3_v2`, the size used in both official
  samples' `.csdef` files): **4 vCPU / 14 GiB RAM**, roughly **$0.293/hr on-demand**
  per third-party pricing trackers at time of writing — treat that price as a
  point-in-time estimate to re-check in the Azure Pricing Calculator for your region;
  it was not sourced from a live Azure pricing API in this verification pass.
- **Audio-only bots** (no video socket) are meaningfully cheaper per session than the
  video math above — Microsoft doesn't publish a specific audio-only sessions/core
  number, so treat any audio-only capacity figure you use as an estimate to
  load-test yourself, not a documented guarantee.
- This budget is **per instance**, and every instance independently needs its own
  ILPIP + mapped TCP 8445 (`azure-hosting-aks-vmss.md`) — so "add capacity" always
  means "add another fully-provisioned, publicly-addressable instance," never "add a
  worker behind an existing IP."

<a id="worked-example"></a>
## Sizing worked example

Say you need to sustain **40 concurrent 1:1 calls**, each with audio + 720p NV12
video in and audio out (a typical compliance-recording shape):

1. Video-enabled → budget **1 session/core** (the conservative end of the 1-2 range;
   don't plan capacity at the optimistic end without your own load test backing it).
2. 40 sessions ÷ 1 session/core = **40 cores** of decode capacity needed.
3. On `Standard_D3_v2` (4 vCPU each): **40 ÷ 4 = 10 instances**, each running near its
   sizing ceiling — in practice, run fewer sessions per instance than the ceiling
   (e.g., 3 of the 4 cores) so a burst in frame complexity or a co-located control
   -plane process doesn't push you into audio/video jitter. A realistic plan is
   **12-13 instances** at that size for headroom.
4. Each of those 12-13 instances needs: its own ILPIP, its own TCP 8445/10100 mapped
   ports, its own certificate (or a wildcard cert covering all instance FQDNs), and
   its own DNS entry kept in sync per the reconciler note in
   `azure-hosting-aks-vmss.md`.
5. Re-run this math whenever you change video resolution/format — dropping from
   RGB24 to NV12 roughly halves the raw bitstream your CPU has to move per frame
   (12 vs 24 bits/pixel) even though the *decode* cost (H.264 → raw) is the dominant
   CPU line item, not the raw format itself; the format choice mostly affects memory
   bandwidth and whatever you do with the frame downstream.

<a id="routing-preference"></a>
## Egress cost mitigation: Azure routing preference

Azure's **Routing Preference** feature lets you choose how traffic exits Azure to the
internet:

- **Default: Microsoft global network** — your traffic rides Microsoft's own
  backbone as far as possible before handing off to the destination ISP. Best
  latency/performance; standard (higher) egress pricing.
- **"Internet" routing preference** — minimizes travel on Microsoft's backbone,
  handing off to transit ISPs earlier. Comparable performance to other cloud
  providers' default routing, at meaningfully lower egress cost (reported by
  Microsoft's own blog as cutting egress cost close to half versus the default route
  — a directional claim worth confirming against your own metered bill rather than
  treating as an exact discount).

Constraints that matter for this stack specifically: **Internet routing preference
only works with zone-redundant Standard SKU public IP addresses** — it does not
support Basic or "Standard v2" SKU public IPs. Since your bot instances already need
dedicated public IPs for the ILPIP/Node-Public-IP requirement
(`azure-hosting-aks-vmss.md`), make sure whichever public IP resource you provision
for each instance is a **Standard SKU, zone-redundant** IP so it's eligible for this
routing choice — you're not adding a new resource, just picking the right SKU/tag on
the one you already need.

On AKS specifically, this is a single flag on the same node-public-ip mechanism used
for the ILPIP requirement (**AKS 1.29+**):

```bash
az aks nodepool add \
    --cluster-name <aksClusterName> --name <nodePoolName> \
    --resource-group <resourceGroup> --location <region> \
    --enable-node-public-ip \
    --node-public-ip-tags RoutingPreference=Internet
```

This is a clean example of "the ILPIP requirement and the cost-mitigation strategy
are the same Azure resource, configured together" — don't treat them as separate
workstreams.

<a id="hybrid"></a>
## The hybrid Linux-offload pattern

The Windows-Server-on-Azure mandate applies to **media capture** — the leg that
answers the call, holds the MTLS tunnel, and decodes SILK/G.722/H.264 into raw
buffers. It does **not** apply to whatever you do with those buffers next
(transcription, diarization, translation, sentiment analysis). That downstream work
has no Teams-imposed OS or cloud constraint, and Windows/Azure compute is the
expensive part of this whole stack — so keep it as thin as possible and push
everything else to wherever compute is cheapest.

**Architecture:**

```
Teams call
   │  TCP 8445 MTLS (azure-hosting-aks-vmss.md)
   ▼
Windows VM / AKS Windows pod (Azure, ILPIP)
   │  decode SILK/G.722 → PCM, H.264 → NV12   (mandatory here — codec-cpu-sizing-and-cost.md)
   │  re-encode/compress for transport: PCM → Opus, NV12 → H.264 (small GOP) or just JPEG keyframes
   ▼
Message queue / object store  (Azure Service Bus, Blob Storage, or a self-hosted
                                Redis/Kafka reachable from both clouds)
   │  cross-cloud egress — this is the line item Internet routing preference reduces
   ▼
Linux workers on GCP or Utho (cheap, elastic, GPU-available if your AI models want it)
   │  Whisper/transcription, diarization, translation, sentiment, etc.
   ▼
Results → your app / storage / webhook back to the customer
```

Why this shape specifically:

- **Compress before you cross clouds.** Don't ship raw PCM/NV12 across the wire to
  GCP/Utho — even though you just paid the CPU cost to decode it, re-encoding to
  Opus (audio) and H.264 or periodic JPEG keyframes (video, if you need frames at
  all rather than just audio) cuts the egress bill by an order of magnitude versus
  raw. If your AI model genuinely needs raw samples (some diarization/voice-biometric
  pipelines do), budget for that egress explicitly rather than discovering it in the
  bill.
- **Queue, don't call synchronously.** A message-queue boundary (rather than the
  Windows capture process calling a Linux service directly per-frame) absorbs the
  Windows side's real-time cadence constraints (`dotnet-media-stack.md`'s "do the
  minimum in the callback" rule) and lets the Linux side scale independently on its
  own queue-depth metric. For the actual queue/worker/autoscaling mechanics —
  reliable-queue patterns, claim/visibility-timeout, autoscaling workers on queue
  depth — don't reinvent it here; that's exactly what the sibling
  `meeting-bot-orchestration-devops` skill covers (Redis reliable queue,
  KEDA queue-depth autoscaling, the crash-isolated single-job-per-worker model). The
  same fleet-orchestration patterns apply once your media leaves the Windows/Azure
  boundary.
- **GCP or Utho for the Linux leg** are both reasonable per the brief's direction —
  pick based on where your AI/ML tooling and data-residency requirements already
  point. If sovereignty/data-residency is a driver, see the `utho-sovereign-cloud-devops`
  skill; otherwise GCP's managed AI services (Speech-to-Text, Vertex AI) are a common
  default for the transcription leg specifically.
- **This does not relax the Teams-side mandate.** The Windows/Azure VM is still
  running the exact stack described in `dotnet-media-stack.md` and
  `azure-hosting-aks-vmss.md` — the hybrid pattern only changes what happens
  *after* you have the decoded PCM/NV12 buffer in hand, not how you got it.

<a id="docs"></a>
## Official docs

- Build Application-hosted Media Bots (per-core sizing, no-GPU statement) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots
- Real-time Media Call & Meeting for Bots (codec list, format math, GPU bullet) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts
- Routing preference in Azure — https://learn.microsoft.com/en-us/azure/virtual-network/ip-services/routing-preference-overview
- Architect and optimize internet traffic with Azure routing preference (Azure blog) — https://azure.microsoft.com/en-us/blog/architect-and-optimize-your-internet-traffic-with-azure-routing-preference/
- Use instance-level public IPs in AKS (routing-preference IP tags) — https://learn.microsoft.com/en-us/azure/aks/use-node-public-ips
- Dv2-series specs — https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/general-purpose/dv2-series
- Satin codec background (Microsoft Tech Community) — https://techcommunity.microsoft.com/t5/microsoft-teams-blog/satin-microsoft-s-latest-ai-powered-audio-codec-for-real-time/ba-p/2141382
