# The .NET media stack — SDK objects, MediaPlatformSettings, raw frames

Everything here builds on the **`Microsoft.Graph.Communications.Calls.Media`** NuGet
package, which layers raw-media access on top of the base
**`Microsoft.Graph.Communications.Calls`** stateful calling SDK. This reference covers
the objects you actually instantiate: the platform bootstrap, the media
sockets/callbacks, and the local dev loop.

## Contents
- [Package versions and the 3-month rule](#versions)
- [MediaPlatformSettings and MediaPlatformInstanceSettings](#platform-settings)
- [Bootstrapping the CommunicationsClient](#bootstrap)
- [Answering a call and declaring media modalities](#answer)
- [Receiving raw audio](#audio-rx)
- [Receiving raw video](#video-rx)
- [Sending media back](#tx)
- [Frame/format math](#format-math)
- [Threading and the callback discipline](#threading)
- [Local dev loop with ngrok](#ngrok)
- [Official docs](#docs)

<a id="versions"></a>
## Package versions and the 3-month rule

Verified from NuGet as of this writing:

| Package | Version | Notes |
|---|---|---|
| `Microsoft.Graph.Communications.Calls.Media` | **1.2.0.17950** (published 2026-07-02) | The raw-media extension package. |
| `Microsoft.Graph.Communications.Calls` | **1.2.0.17950** (pinned dependency, same version) | Base stateful calling SDK. |
| `Microsoft.Skype.Bots.Media` | `>= 1.31.0.225-preview` | The native Bot Media Platform underneath — still shipping as `-preview` in its own version string. |
| `Microsoft.Identity.Client` | `>= 4.83.1` | MSAL, for the app-only token acquisition. |

Target frameworks: **.NET Framework 4.7.2+** and **.NET 6.0+** (both are supported;
Microsoft's docs explicitly rule out C++ and Node.js for real-time media — C#/.NET
only). Re-check `nuget.org/packages/Microsoft.Graph.Communications.Calls.Media` for
the current version before you build — Microsoft enforces the **3-month freshness
rule** described in `architecture-and-constraints.md` server-side: an old package
version silently stops interoperating with Teams. Wire a scheduled job (monthly, at
minimum) that bumps this dependency and re-deploys; don't let it become a surprise
outage.

<a id="platform-settings"></a>
## MediaPlatformSettings and MediaPlatformInstanceSettings

`MediaPlatformSettings` (namespace `Microsoft.Skype.Bots.Media`) is what you build
once at process startup to initialize the Bot Media Platform:

| Property | Type | Purpose |
|---|---|---|
| `ApplicationId` | `string` | Uniquely identifies the app that initializes the platform. |
| `MediaPlatformInstanceSettings` | `MediaPlatformInstanceSettings` | The instance-level network config (below). |
| `HostingEnvironmentConfiguration` | `HostingEnvironmentConfiguration` | Hosting environment specifics. |
| `MediaPlatformLogger` | `IMediaPlatformLogger` | Optional logger sink for platform traces. |
| `RegionAffinity` | `string` | Reserved for internal use. |

`MediaPlatformInstanceSettings` is the part that ties directly to the networking in
`azure-hosting-aks-vmss.md`:

| Property | Type | Purpose |
|---|---|---|
| `CertificateThumbprint` | `string` | Thumbprint of a local server certificate. **"To support MTLS authentication of the Media Platform with the Microsoft Skype/Teams calling services."** Must match `ServiceFqdn`. |
| `InstanceInternalPort` | `int` | The port your process listens on **locally**. |
| `InstancePublicPort` | `int` | The port Teams connects to **externally** (the NAT/ILPIP-mapped port). In production this is typically `8445` mapped 1:1. |
| `InstancePublicIPAddress` | `IPAddress` | The instance's public IP (the ILPIP). |
| `ServiceFqdn` | `string` | The FQDN of the Azure service hosting the platform — **must match the certificate's subject/SAN.** |
| `MediaPortRange` | `PortRange` | Optional explicit range for allocated media ports; specifying it is optional. |

Production initialization (Azure VM/VMSS/AKS with a real ILPIP and certificate
already provisioned):

```csharp
var mediaPlatformSettings = new MediaPlatformSettings
{
    ApplicationId = appSettings.AadAppId,
    MediaPlatformInstanceSettings = new MediaPlatformInstanceSettings
    {
        CertificateThumbprint = appSettings.MediaCertificateThumbprint,
        InstanceInternalPort = 8445,
        InstancePublicPort = 8445,
        InstancePublicIPAddress = IPAddress.Parse(appSettings.InstancePublicIp), // the ILPIP
        ServiceFqdn = appSettings.MediaServiceFqdn,                             // e.g. bot-01.media.contoso.com
    },
};

var builder = new CommunicationsClientBuilder(
        appSettings.AadAppName,
        appSettings.AadAppId,
        logger)
    .SetAuthenticationProvider(authenticationProvider)
    .SetNotificationUrl(new Uri(appSettings.CallControlBaseUrl + "/notification"))
    .SetMediaPlatformSettings(mediaPlatformSettings)
    .SetServiceBaseUrl(appSettings.GraphServiceBaseUrl);

this.Client = builder.Build();
```

`InstanceInternalPort` and `InstancePublicPort` are commonly the *same* value (8445)
when you have a true 1:1 NAT via ILPIP; they diverge in the ngrok dev setup below,
where the public-facing port ngrok exposes differs from your localhost port.

<a id="bootstrap"></a>
## Bootstrapping the CommunicationsClient

`ICommunicationsClient` (built via `CommunicationsClientBuilder.Build()`) is your
process-wide handle to the calling SDK. It owns:

- **Authentication** — an `IRequestAuthenticationProvider` that stamps outbound Graph
  calls with an app-only OAuth token (client credentials flow, via
  `Microsoft.Identity.Client`/MSAL) and validates inbound Graph notification
  signatures.
- **The notification URL** — the same HTTPS webhook you registered in
  `graph-calling-permissions.md`; Graph POSTs `Microsoft.Graph.Communications.Common.Telemetry`-wrapped
  call-state notifications here.
- **The media platform** — the `MediaPlatformSettings` above; `Build()` is what
  actually starts the native Bot Media Platform and binds `InstanceInternalPort`.

`ICommunicationsClient.Calls()` is the collection of live `ICall` objects — this is
your "stateful" surface: each accepted call becomes a long-lived object your process
holds until it ends.

<a id="answer"></a>
## Answering a call and declaring media modalities

On an incoming-call notification, you must declare which modalities you support and
in which direction *before* answering — Teams needs this to negotiate the media
session:

```csharp
var mediaSession = this.Client.CreateMediaSession(
    new AudioSocketSettings
    {
        StreamDirections = StreamDirection.Sendrecv,
        SupportedAudioFormat = AudioFormat.Pcm16K, // decoded PCM, 16 kHz
    },
    new VideoSocketSettings
    {
        StreamDirections = StreamDirection.Recvonly,
        ReceiveColorFormat = VideoColorFormat.NV12,
    });

await call.AnswerAsync(mediaSession).ConfigureAwait(false);
```

A bot handling 1:1 calls typically needs `Sendrecv` audio but only `Recvonly` video
(it doesn't need to see its own caller's video sent back). In a multi-party meeting,
declare how many simultaneous video sockets you want — the platform allows a bot to
receive **up to 10 main video streams per media session**, plus separate
video-based-screen-sharing sockets.

<a id="audio-rx"></a>
## Receiving raw audio

```csharp
mediaSession.AudioSocket.AudioMediaReceived += (sender, args) =>
{
    // args.Buffer: raw PCM, args.Length bytes, args.Timestamp
    this.audioProcessingQueue.Enqueue(args.Buffer, args.Length, args.Timestamp);
    args.Buffer.Dispose(); // the SDK hands you a pooled/unmanaged buffer — dispose promptly
};
```

The wire codecs Teams uses for calls — **SILK and G.722** — are decoded for you by
the Bot Media Platform before this callback fires; you receive PCM, not SILK/G.722
frames. (Microsoft's own newer AI-enhanced codec, **Satin**, is documented as the
default across Teams/Skype calling generally, but the Bot Media Platform docs
specifically and consistently cite **SILK and G.722** as what the platform decodes
for bots — unconfirmed whether Satin-negotiated calls get transcoded to SILK/G.722
before reaching the bot layer, or whether the bot platform negotiates SILK/G.722
directly regardless of what human clients use elsewhere in the call. Don't build
logic that assumes a specific wire codec; consume the PCM the SDK gives you.)

<a id="video-rx"></a>
## Receiving raw video

```csharp
mediaSession.VideoSocket.VideoMediaReceived += (sender, args) =>
{
    // args.Buffer: raw NV12 (or RGB24, per ReceiveColorFormat), args.Width, args.Height
    this.frameProcessingQueue.Enqueue(args.Buffer, args.Width, args.Height, args.Timestamp);
    args.Buffer.Dispose();
};
```

Video arrives decoded from **H.264** into whichever raw color format you requested —
**NV12** (12 bits/pixel, the cheaper choice) or **RGB24** (24 bits/pixel). See
`codec-cpu-sizing-and-cost.md` for the CPU-cost math this decode implies — it is
**software decode on the CPU only; the platform does not use any available GPU** for
this path.

An advanced option: request encoded H.264 frames directly (skip the raw-bitmap step)
if your own pipeline already speaks H.264 — the platform supports bots providing
their own H.264 encoder/decoder instead of consuming raw RGB24/NV12.

<a id="tx"></a>
## Sending media back

Symmetric to receive — write PCM into `AudioSocket.Send(AudioMediaBuffer)` and raw
NV12/RGB24 (or encoded H.264) into `VideoSocket.Send(VideoMediaBuffer)`. Audio frames
are expected at the same 20ms/50fps cadence described below; sending off-cadence
causes jitter/underrun on the Teams side. If your bot doesn't send video (most
compliance-recording/transcription bots don't), simply don't create a send-capable
video socket — declare `Recvonly` as shown above.

<a id="format-math"></a>
## Frame/format math

Straight from Microsoft's docs, useful for capacity planning and for sanity-checking
your own buffers:

- **Audio**: 16,000 samples/sec, 16 bits/sample. A 20ms frame = 320 samples = **640
  bytes**. 50 frames/sec.
- **Video frame sizes**: 640×360, 1280×720, 1920×1080. **30 frames/sec** (33.3ms per
  frame).
- **NV12** = 12 bits/pixel. **RGB24** = 24 bits/pixel (1 byte each R/G/B).
- Worked example: a 720p RGB24 frame is 1280×720×3 bytes = **2,764,800 bytes**. At
  30fps that's roughly **80 MB/sec of raw, uncompressed video per stream** before
  H.264 ever compresses it for network transport — this is the number that should
  scare you into requesting NV12 instead of RGB24 wherever your downstream processing
  can tolerate YUV, and into never holding more than one or two decoded frames in
  memory per stream at a time.

<a id="threading"></a>
## Threading and the callback discipline

`AudioMediaReceived`/`VideoMediaReceived` fire on the platform's own threads at
real-time cadence (every 20ms for audio). Two rules that keep a bot from silently
under-running:

- **Do the absolute minimum in the callback.** Copy/reference the buffer, push it
  onto a bounded, lock-free-ish queue (a `Channel<T>` in modern .NET), and return.
  Any blocking I/O, disk write, or heavy CPU work inside the callback risks falling
  behind the 20ms audio cadence, which the platform and Teams will notice as
  jitter/drops.
- **Bound your queues.** Since a call is CPU-pinned to this instance (
  `architecture-and-constraints.md`) and you're already budgeting 1-2 media sessions
  per core (`codec-cpu-sizing-and-cost.md`), an unbounded queue under sustained
  backpressure just delays an eventual crash — fail fast (drop frames with a metric,
  don't OOM) if a consumer falls behind.

<a id="ngrok"></a>
## Local dev loop with ngrok

Bot Framework Emulator does not support the media path, so Microsoft's own local-dev
story is ngrok TCP tunnels. This reproduces the official recipe with both files shown
together (the two pieces that must match: certificate thumbprint ↔ `ServiceFqdn`):

`ngrok.yml`:

```yaml
authtoken: <your ngrok authtoken>
tunnels:
  signaling:
    addr: 12345
    proto: http
  media:
    addr: 8445
    proto: tcp
```

```
ngrok.exe start -all -config ngrok.yml

Forwarding  https://signal.ngrok.io -> localhost:12345
Forwarding  tcp://1.tcp.ngrok.io:12332 -> localhost:8445
```

Here `12345` is your local signaling/webhook port, `8445` is your local media port,
and `12332` is the ngrok-assigned remote media port. You need a DNS CNAME (e.g.
`1.bot.contoso.com` → `1.tcp.ngrok.io`) and a wildcard cert (`*.bot.contoso.com`)
whose thumbprint you install locally and reference below:

```csharp
statefulClientBuilder.SetNotificationUrl(
    new Uri("https://signal.ngrok.io/notificationEndpoint"));

var mediaPlatform = new MediaPlatformSettings
{
    ApplicationId = appSettings.AadAppId,
    MediaPlatformInstanceSettings = new MediaPlatformInstanceSettings
    {
        CertificateThumbprint = "<your SSL cert thumbprint>",
        InstanceInternalPort = 8445,          // localhost media port
        InstancePublicPort = 12332,           // ngrok-exposed remote media port
        InstancePublicIPAddress = new IPAddress(0x0),
        ServiceFqdn = "1.bot.contoso.com",    // must match the cert
    },
};
```

Caveats Microsoft calls out explicitly: free ngrok accounts don't provide end-to-end
encryption (TLS terminates at ngrok, then flows unencrypted to `localhost` — fine for
dev, never for anything with real meeting content); and because the callback URL is
dynamic per ngrok session, incoming-call scenarios need frequent endpoint updates
unless you're on a paid ngrok plan with fixed subdomains.

<a id="docs"></a>
## Official docs

- Microsoft.Graph.Communications.Calls.Media on NuGet — https://www.nuget.org/packages/Microsoft.Graph.Communications.Calls.Media
- Graph Communications Bot Media SDK reference — https://microsoftgraph.github.io/microsoft-graph-comms-samples/docs/bot_media/index.html
- `MediaPlatformSettings` class — https://microsoftgraph.github.io/microsoft-graph-comms-samples/docs/bot_media/Microsoft.Skype.Bots.Media.MediaPlatformSettings.html
- `MediaPlatformInstanceSettings` class — https://microsoftgraph.github.io/microsoft-graph-comms-samples/docs/bot_media/Microsoft.Skype.Bots.Media.MediaPlatformInstanceSettings.html
- Debug Calling & Meeting Bots Locally (ngrok recipe) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/debugging-local-testing-calling-meeting-bots
- Real-time Media Call & Meeting for Bots (format/codec math) — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts
- Local media samples (LocalMediaSamples) — https://github.com/microsoftgraph/microsoft-graph-comms-samples/tree/master/Samples/V1.0Samples/LocalMediaSamples
- Policy Recording Bot sample — https://github.com/microsoftgraph/microsoft-graph-comms-samples/tree/master/Samples/V1.0Samples/LocalMediaSamples/PolicyRecordingBot
