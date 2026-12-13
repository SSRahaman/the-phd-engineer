# Architecture and constraints — why this bot looks the way it does

Every hard requirement in this skill traces back to one sentence in Microsoft's docs:
*"a real-time media call is pinned to the virtual machine (VM) instance that accepted
or started the call."* That single constraint is why you can't use a normal
stateless-pod-behind-a-load-balancer design, why the VM needs its own public IP, and
why "scaling" means something different here than it does for a web API.

## Contents
- [Service-hosted vs application-hosted — pick before you build](#pick)
- [Microsoft's current steer: this is not the AI-notetaker path](#steer)
- [The VM-affinity constraint and what it forces](#affinity)
- [Application-hosted media bot requirements (verbatim)](#requirements)
- [The compliance-recording path is a separate, parallel authorization chain](#compliance)
- [The 2026 external-bot lobby gate](#lobby)
- [Official docs](#docs)

<a id="pick"></a>
## Service-hosted vs application-hosted — pick before you build

Microsoft Graph's cloud communications API gives you two ways to put a bot into a
Teams call, and they trade off exactly like Zoom's headless-SDK-vs-RTMS choice or
Meet's Media-API-vs-REST choice documented in the sibling skills:

| | Service-hosted media (remote) | Application-hosted media (local) |
|---|---|---|
| Who decodes audio/video | The Real-time Media Platform, remotely | **Your process**, on your VM |
| What you get | IVR primitives: play a prompt, collect DTMF, record a clip | **Raw frames**: PCM-ish audio, H.264 video, screen share |
| Hosting | Anywhere your bot's HTTPS endpoint reaches (Azure Bot Service, App Service, containers) | **Windows Server on Azure only** — see below |
| Weight | Light — a normal webhook-driven bot | Heavy — a stateful, CPU-sized, network-pinned service |
| Use it for | Custom greetings, phone-tree IVR, simple call transfer | Compliance recording, Cloud Video Interop, contact-center integration, live transcription/translation off raw media |

If your need is "play a prompt" or "detect a DTMF tone," stop here and build a
service-hosted bot — it is dramatically cheaper to run and does not carry any of the
constraints in this skill. Application-hosted media is the heavy option; reach for it
only when you need the actual audio/video samples. (Microsoft Learn, ["Choose a media
hosting option"](https://learn.microsoft.com/en-us/graph/cloud-communications-media).)

<a id="steer"></a>
## Microsoft's current steer: this is not the AI-notetaker path

This matters enough to say before any networking or SDK detail: as of the current
"Real-time Media Call & Meeting for Bots" page, Microsoft explicitly narrows the
intended audience for application-hosted media bots to three scenarios, and says so
in these words:

> **Building AI agents for meetings?** Real-time Media bots are not recommended for AI
> agent scenarios. Instead, use: Microsoft Copilot Studio agents for building agents
> that participate in Teams meetings; Graph API meeting transcripts to access meeting
> content after transcription; Meeting transcripts overview for transcript access
> without raw media processing.

The three scenarios the page *does* list — Cloud Video Interop (CVI), Compliance
Recording, and Contact Center Integration — are each described as "provided via
managed partners and in some cases certified by Microsoft." Compliance Recording in
particular has a formal certification program (see below) and Microsoft's own support
boundary explicitly excludes non-certified solutions from support.

Practical read: if you're building a generic "AI note-taker that joins any meeting,"
build it on the **Graph meeting-transcripts API** or **Copilot Studio**, not this
stack — it's lighter, supported, and not fighting Windows/Azure/VM-affinity
constraints. Reach for application-hosted media only when the requirement is
genuinely raw-media access (translation/sentiment on live audio, a CVI gateway, a
telephony/contact-center bridge) and you've accepted the hosting and certification
overhead. This skill assumes you've made that call deliberately.
(Source: [Real-time Media Call & Meeting for Bots](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts), current revision.)

<a id="affinity"></a>
## The VM-affinity constraint and what it forces

Quoting the requirements page directly:

> Real-time media calls stay on the computer where they were created. A real-time
> media call is pinned to the virtual machine (VM) instance that accepted or started
> the call. Media from a Teams call or meeting flows to that VM instance, and media
> the bot sends back to Teams must also originate from that VM. If there are any
> real-time media calls in progress when the VM is stopped, those calls are abruptly
> terminated.

This one paragraph forces four downstream design decisions covered elsewhere in this
skill:

1. **No shared media plane.** You cannot terminate the media TCP tunnel at a load
   balancer and fan it out to any healthy backend — Teams dials back into the
   *specific* public IP/port the call was accepted on. → `azure-hosting-aks-vmss.md`.
2. **Every instance needs its own public identity.** An instance-level public IP
   (ILPIP) plus a dedicated public port per instance, not a shared VIP. →
   `azure-hosting-aks-vmss.md`.
3. **Scaling adds capacity for *new* calls; it does not rebalance existing ones.**
   Autoscaling a fleet means bringing up fresh instances to accept the next incoming
   call/join, and — symmetrically — **draining** an instance (stop accepting new
   calls, let in-flight ones finish) before you ever recycle it. A bare scale-in or
   VM stop *abruptly terminates* whatever calls that instance was holding; there is
   no live migration. → `azure-hosting-aks-vmss.md`.
4. **The bot must be stateful.** Microsoft says it plainly: "Application-hosted media
   bots must be stateful to use the Bot Media SDK." Treat each instance as owning a
   set of live call/media-session objects in memory — you cannot fail a call over to
   another process without re-establishing it as a brand-new call.

<a id="requirements"></a>
## Application-hosted media bot requirements (verbatim)

Straight from the current "Build Application-hosted Media Bots" page — treat every
line as a hard constraint, not a recommendation:

- The bot **must be developed using C# and the standard .NET Framework**, deployed on
  Microsoft Azure. **"You can't use C++ or Node.js APIs to access real-time media."**
  .NET Core / modern .NET is supported — "the SDK provides support for .NET 6.0."
- The bot can be hosted in exactly one of: **Cloud Service**, **Service Fabric with
  Virtual Machine Scale Sets (VMSS)**, **Infrastructure as a Service (IaaS) VM**, or
  **Azure Kubernetes Service (AKS)**.
- **"The bot can't be deployed as an Azure web app."** This is explicit and absolute —
  Web Apps sit behind a shared, NAT'd front end that cannot give one instance a
  dedicated public IP and an arbitrary mapped TCP port, which the media tunnel
  requires (see `azure-hosting-aks-vmss.md`).
- **Production must run on a Windows Server guest OS in Azure.** Non-production
  (dev/test) may run on-prem Windows Server. Non-Windows guest OSes are not an
  option; non-Azure clouds (AWS, GCP, on-prem production) are not listed as supported
  targets anywhere in the current docs. Treat "Windows Server on Azure" as the whole
  addressable hosting surface for production.
- The bot must track the SDK closely: **"either the newest available version of the
  NuGet package, or a version that isn't more than three months old. Older versions
  ... don't work after a few months."** This is an operational SLA on your own CI/CD,
  not just hygiene — build a scheduled dependency-bump job. → `dotnet-media-stack.md`.

One internal inconsistency worth flagging: the "Cloud Service" hosting option listed
above predates the retirement of **Cloud Services (classic)** on **31 August 2024**.
Read that bullet as **Cloud Services (extended support)** at best, and prefer **AKS
Windows node pools or VMSS** — the brief for this skill, and the direction the rest of
the Azure ecosystem has moved, both point to AKS/VMSS as the durable choice. →
`azure-hosting-aks-vmss.md`.

<a id="compliance"></a>
## The compliance-recording path is a separate, parallel authorization chain

If your use case is compliance recording specifically, Graph app permissions and
admin consent (`graph-calling-permissions.md`) are **necessary but not sufficient**.
Production compliance recording additionally requires a Teams-admin-side PowerShell
chain that associates your bot's Azure AD Application ID with a **compliance
recording policy**, independent of and in addition to the Graph permission grant:

1. `New-CsOnlineApplicationInstance` — creates a service-account-like UPN bound to
   your bot's Application ID.
2. `Sync-CsOnlineApplicationInstance` — provisions it in Teams.
3. `New-CsTeamsComplianceRecordingPolicy` / `Set-CsTeamsComplianceRecordingPolicy`
   (attaches the application instance to the policy via
   `New-CsTeamsComplianceRecordingApplication`).
4. `Grant-CsTeamsComplianceRecordingPolicy` — assigns the policy to specific users, a
   security group, or the whole tenant.

Full commands are in `graph-calling-permissions.md`. Two facts that change the shape
of a production deployment:

- **Microsoft's support boundary is partner-gated.** Quoting the compliance-recording
  admin doc directly: *"Microsoft only supports compliance recording solutions from
  the listed, certified partners... Microsoft reserves the right to reject support
  cases where a non-certified Compliance Recording solution is used."* A self-built
  bot works technically, but if you intend to sell or operate it as an actual
  compliance-recording product, budget for the certification program (intake at
  `aka.ms/CallingPlatformIntake`) — not just the engineering.
- **National cloud availability is not universal.** The Graph API backing third-party
  recording status is available in **Global**, **US Government L4 (GCC High)**, and
  **US Government L5 (DoD)** — and explicitly **not available in the China cloud
  operated by 21Vianet**.
- **Firewall shape is prescribed**, independent of the media-port detail in
  `azure-hosting-aks-vmss.md`: the recorder bot's *outbound* firewall destination
  must be open to the [Azure public IP
  ranges](https://www.microsoft.com/download/details.aspx?id=56519), and its
  *inbound* source must accept the [Teams/M365 IP
  ranges](https://learn.microsoft.com/microsoft-365/enterprise/urls-and-ip-address-ranges).
- **Scale is bounded and documented**: the Compliance Recording platform is "tested
  to scale up to 750 users per meeting" in paired-bot mode; beyond that, Microsoft's
  own guidance is to steer large audiences to Teams Events (town-hall format)
  instead.

<a id="lobby"></a>
## The 2026 external-bot lobby gate — a new production risk

Independent of everything above, Teams now ships an admin-configurable control that
can hold your bot in the meeting lobby regardless of how correctly you've registered
it and consented to permissions. This is genuinely new (rolled out through mid-2026)
and not mentioned in most existing bot-building guides — verify current behavior
against the live doc before you rely on any detail here.

Per the official ["Manage external bots and their access to meetings"](https://learn.microsoft.com/en-us/microsoftteams/manage-external-bots)
page (current as of this verification):

- Teams runs **built-in detection** ("a combination of infrastructural and behavioral
  signals") to identify likely external bots as they attempt to join a meeting.
  Detected participants are placed in the meeting lobby **irrespective of the
  meeting's own lobby configuration**, in a separate "Suspected threats" grouping,
  and the organizer/co-organizer must explicitly admit them.
- This is controlled by a **Teams meeting policy** setting named **"Manage external
  bots and their access to meetings,"** in the Meeting Join and Lobby policy section.
  The documented PowerShell values for the underlying `ExternalBotAccessMode`
  attribute are:
  - `AllowBots` — bots aren't detected/marked; they join like any other participant.
  - `RequireApprovalWhenDetected` — **the default.** Detected bots are held in the
    lobby until explicitly admitted.
- **Documentation inconsistency to flag:** the same page's prose says to manage this
  with `Set-CsTeamsMeetingPolicy`, but its own code samples use a different cmdlet,
  `Set-CsTeamsEventsPolicy -Identity <policy name> -ExternalBotAccessMode
  RequireApprovalWhenDetected`. Confirm the correct cmdlet against your tenant's
  actual PowerShell module before scripting this — the two module surfaces
  (`MicrosoftTeams` meeting policies vs. events policies) are not interchangeable in
  general, and this looks like an unresolved doc error rather than an intentional
  dual-cmdlet design.
- Multiple third-party Microsoft 365 admin outlets (not Microsoft Learn) additionally
  report a rolling deployment with distinct waves — targeted release, standard
  release, and an eventual tenant-wide default-on state — and mention a possible
  future **block** mode (beyond today's two documented options) arriving later in
  2026. None of that wave-by-wave schedule or a third "block" setting is confirmed in
  the official Learn page as of this verification — treat it as directionally likely
  (Microsoft is clearly investing in bot governance) but **re-check the Teams Admin
  Center and the Learn page's current option list before you plan around specific
  dates or a block mode.**
- **Not confirmed either way:** whether a bot registered as a **single-tenant Entra ID
  application inside the customer's own tenant** (as opposed to a multi-tenant ISV
  app) is treated as "external" by this detector. Secondary sources suggest same-
  tenant apps are excluded, but the official doc text does not state this explicitly.
  Don't assume exemption — **have the customer's Teams admin set
  `ExternalBotAccessMode` (or test admission behavior directly)** rather than relying
  on registration shape alone.

Design implication: your join/answer-call code path needs to handle "call accepted
but bot sits in lobby for N seconds/minutes/indefinitely" as a normal, expected state
— not an error — and your compliance/CVI/contact-center rollout runbook should
include a step where the customer's Teams admin either allowlists your app or sets
`RequireApprovalWhenDetected`-aware organizer training, since `RequireApprovalWhenDetected`
is the tenant-wide default your bot will hit unless the admin changes it.

<a id="docs"></a>
## Official docs

- Build Application-hosted Media Bots (requirements) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots
- Real-time Media Call & Meeting for Bots (concepts, current steer) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts
- Choose a media hosting option — https://learn.microsoft.com/en-us/graph/cloud-communications-media
- Microsoft Teams compliance recording (third-party) — https://learn.microsoft.com/en-us/microsoftteams/teams-recording-compliance
- Manage external bots and their access to meetings — https://learn.microsoft.com/en-us/microsoftteams/manage-external-bots
- Cloud Services (classic) retirement — https://azure.microsoft.com/en-us/updates/cloud-services-classic-retirement-announcement-feb2024/
