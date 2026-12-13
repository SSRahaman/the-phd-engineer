# Deployment density, fleet sizing, and operations

The reason to endure the Media API's Developer Preview gating and WebRTC engineering
cost is **density**: done right, one node holds far more *concurrent conference
connections* than the equivalent fleet of Zoom/Teams headless bots. This reference
makes that claim concrete — what actually bounds per-node cost, how to size a fleet,
what "reconnect" really means when a worker dies, and what this costs versus the
alternatives. Numbers below are attributed per-source; where Google hasn't published a
figure, that gap is called out rather than filled in.

## Contents
- [Why bounded ingestion changes the cost model](#density)
- [Concrete comparison: Meet Media API vs. Zoom vs. Teams](#comparison)
- [Sizing a fleet](#sizing)
- [Reconnection, reliability, and the single-connection constraint](#reliability)
- [Cost](#cost)
- [Production pitfalls](#pitfalls)
- [Official docs](#docs)

<a id="density"></a>
## Why bounded ingestion changes the cost model

Every "join a meeting programmatically" architecture pays a per-conference cost. What
changes between approaches is **what that cost scales with**:

- **Headless-browser bot** (the common Zoom/Teams pattern — Playwright/Puppeteer
  driving a real Chromium tab): cost scales with **rendering**, not just media. The
  browser composites a live call UI — gallery tiles, layout, DOM — and you capture the
  tab. More participants in view, higher resolution, active screen-share: all of it
  adds compositor and decode work, on top of running an entire browser process per
  meeting.
- **Teams application-hosted bot** (Microsoft's native Real-time Media Platform, no
  browser): no DOM/compositor tax, but Microsoft's own guidance is explicit that
  encode/decode is **software, on the CPU** — "the Real-time Media Platform doesn't
  take advantage of any Graphics Processing Units (GPU)... video encode and decode are
  done in software on the CPU." Cost scales with **how many video subscriptions you
  hold open** (up to 10 per session) and how many sessions you pack onto a core.
- **Meet Media API**: the SFU has already done speaker/relevance selection before
  anything reaches you. You always offer **exactly 3 audio + 1–3 video** receive-only
  media descriptions — a 4-person standup and a 400-person town hall cost you
  identically at the transport layer, because you were never going to receive more
  than 3+3 streams from either. There is no browser, no compositor, and no per-tile
  decode fan-out: you decode a small, fixed number of Opus/VP8/VP9/AV1 streams
  (`meet-media-api-webrtc.md`) regardless of roster size.

The density claim rests entirely on that last point: **per-connection cost is flat and
small, not proportional to meeting size.** That's a structural argument, not a
benchmark — see [Sizing a fleet](#sizing) for what Google does and doesn't publish
about the actual number.

<a id="comparison"></a>
## Concrete comparison: Meet Media API vs. Zoom vs. Teams

| Approach | Per-node cost driver | Reported figures | Source |
|---|---|---|---|
| **Meet Media API** (WebRTC/SFU) | Fixed 3 audio + 1–3 video decode; no rendering | Client should sustain **≥4 Mbps**; no published sessions-per-core number | Google, official, verified |
| **Zoom-style headless-browser bot** | Full Chromium tab render + tab-capture; scales with gallery/roster | **~4 CPU cores**, **≥500 MB RAM** per bot; **p99 150 MB/s** of video data received per bot | Recall.ai engineering blog — **their own fleet's numbers, not a Zoom-published spec** |
| **Teams application-hosted bot** (Real-time Media Platform) | Native H.264 encode/decode, software-only (no GPU offload) | **~1–2 concurrent media sessions per CPU core**; **≥2–4 vCPU minimum** VM; call **pinned to the VM** that accepted it | Microsoft Learn, official |

Read each row with its caveat attached:

- **Meet Media API row**: "Clients should maintain a minimum bandwidth of 4 Mbps" is
  Google's own get-started guidance — a bandwidth floor, not a CPU/core density
  number. Google has **not** published how many simultaneous `connectActiveConference`
  sessions a given machine class can decode; that gap is real and you must close it
  with your own load test (below).
- **Zoom row**: these are Recall.ai's disclosed operating numbers for *their* bot
  fleet, not a Zoom SDK specification — Zoom doesn't publish a per-bot resource floor
  for third-party headless automation because headless-browser joining isn't an
  official Zoom-sanctioned integration pattern. Treat the numbers as a credible,
  large-scale empirical data point, not a contract. Recall also notes plainly that
  "Chromium was not built to run hundreds of instances simultaneously on a single
  machine" — container failures and dropped meetings show up well before you'd hit
  a theoretical core-count budget.
- **Teams row**: this *is* an official Microsoft figure, from the application-hosted
  media bot guidance, and it's a useful proxy for "native, non-browser, still
  CPU-bound" — even without a browser in the loop, software H.264 codec work caps you
  at roughly one call per core. It also comes with a structural constraint the Media
  API doesn't have: a real-time media call is **pinned to the VM instance** that
  accepted it — "if there are any real-time media calls in progress when the VM is
  stopped, those calls are abruptly terminated" — so you can't freely rebalance load
  across a Teams bot fleet after connection, only at accept-time.

<a id="sizing"></a>
## Sizing a fleet

**Start from the constraint that shapes fleet topology, not the density pitch.** Per
Google's own troubleshooting guide: *"Only one Meet Media API client may connect to a
conference at a time."* This is the load-bearing fact for fleet design — you cannot
pool multiple lightweight consumers against one conference, run a hot spare alongside
a live worker, or fan a single connection out to several downstream processes at the
protocol level. The topology is strictly **one worker process, one live
`connectActiveConference` session, one conference** — the density win is entirely
about how *cheap* each of those 1:1 connections is, not about multiplexing.

Given that, a fleet is really a **supervisor that maps active conferences to
worker processes**: watch for conferences to join (Workspace Events, a queue, or
your own trigger), spin up one worker per conference, hold the connection for the
conference's lifetime, tear the worker down on graceful leave. (The general
queue/autoscale/one-job-per-worker control-plane pattern — Redis-backed queues, KEDA
autoscaling, crash isolation — is covered platform-agnostically in the
`meeting-bot-orchestration-devops` skill; this section is specifically about what a
*Meet Media API* worker costs, which determines how many you can run per node.)

**What you can size from published numbers — network:**

```
target concurrent conferences × 4 Mbps  ≈  aggregate bandwidth floor

e.g. 200 concurrent conferences × 4 Mbps ≈ 800 Mbps
     → comfortably inside a single 10 Gbps NIC, or a handful of 1 Gbps nodes
```

4 Mbps is Google's *recommended minimum*, not a hard cap — budget headroom for
higher-resolution canvases (below) and don't treat 800 Mbps as your true ceiling.

**What you cannot size from published numbers — CPU.** Google has not published a
sessions-per-core figure for the Media API the way Microsoft has for Teams
application-hosted bots. You must benchmark your own decode pipeline — Opus + one of
VP8/VP9/AV1 via your WebRTC stack's decoders (`libvpx`/`dav1d` in the reference C++
client) — under realistic canvas counts and resolutions before committing to a
node : conference ratio. Structurally, expect meaningfully better density than either
row in the comparison table above (no rendering, no per-tile fan-out, a hard 3+3 cap
regardless of roster) — but "meaningfully better" is a direction, not a number you can
put in a capacity plan without measuring it yourself.

**Practical sizing levers:**

- **Canvas resolution/FPS** (`video-assignment`, `meet-media-api-webrtc.md`) is the
  one thing *you* control that scales decode cost within a connection — request small,
  low-FPS canvases if you're doing analysis rather than display, and you shrink both
  the bandwidth and CPU envelope per connection.
- **Audio-only** deployments can request the audio-only media scope
  (`meetings.conference.media.audio.readonly`) and skip video canvases entirely,
  cutting decode cost further for use cases that don't need frames (live captioning,
  diarized notes).
- **Rate-limit your own ramp-up.** The **6000 requests/minute** default quota on the
  Media API applies to calls like `connectActiveConference` — spinning up (or
  reconnecting) a large fleet in a burst can hit `RESOURCE_EXHAUSTED` well before you
  hit any compute ceiling. Ramp fleet starts with jitter; request a higher quota from
  Workspace Developer Support if a real burst (e.g., a Monday-morning wave of meetings)
  is expected.

<a id="reliability"></a>
## Reconnection, reliability, and the single-connection constraint

**There is no live failover.** Because only one client may hold the connection to a
conference, redundancy is **active-passive with a mandatory gap**, not active-active.
Google's troubleshooting guide is explicit about the gap: if your app crashes and a
replacement tries to reconnect immediately, expect `CONNECTIONS_EXHAUSTED` — *"wait
about 30 seconds for Meet to timeout the previous connection."* Build that ~30 s
floor into your supervisor's restart logic; retrying faster just burns quota on
guaranteed failures.

**Disconnection is reported once, with a graceful/ungraceful distinction.** The
reference client's `OnDisconnected` callback (C++ observer interface, official
reference) fires **exactly once** per session, either before or after `OnJoined`, and
no further callbacks follow it:

- **Graceful** — a `SessionControlChannelToClient` resource update carrying
  disconnected status, or your own `LeaveConference()` call mid-join. Reported with an
  OK status. Don't reconnect: this means the conference ended, you were removed, or
  you left on purpose.
- **Ungraceful** — PeerConnection closure, unreachable Meet servers, and similar.
  Reported with an error status. This is the case to back off and retry.

**There is no ICE-restart resume.** The Media API's signaling is a **single HTTP
offer/answer** (`spaces.connectActiveConference`), not a persistent signaling channel
— there's no trickle-ICE renegotiation path to fall back on mid-session the way a
long-lived signaling socket would give you. On an ungraceful disconnect, the correct
recovery is a **fresh `connectActiveConference` call with a new SDP offer**, not an
attempt to patch the existing `RTCPeerConnection`. Treat every reconnect as a full
rejoin, respecting the ~30 s reclaim window above.

```ts
// Sketch: backoff a worker's reconnect after an ungraceful OnDisconnected.
// Jitter matters at fleet scale — synchronized retries across many workers
// after a shared outage will collide against the 6000 req/min quota.
async function reconnectWithBackoff(spaceId: string, attempt = 0) {
  const floorMs = 30_000; // Meet's stated reclaim window for the prior connection
  const backoffMs = Math.min(floorMs * 2 ** attempt, 5 * 60_000);
  const jitterMs = Math.random() * 5_000;
  await sleep(Math.max(floorMs, backoffMs) + jitterMs);
  return connectActiveConference(spaceId); // fresh SDP offer, not a patched PC
}
```

**The `media-stats` heartbeat is a compliance channel, not just telemetry** (also
called out in `meet-media-api-webrtc.md`). One refinement worth knowing when you're
tuning reliability: the upload cadence isn't a hardcoded "every 10 seconds" — Meet
pushes a `MediaStatsConfiguration` resource on the channel specifying
`uploadIntervalSeconds`, and ~10 s is the typically observed value, not a documented
constant. Drive your heartbeat off the server-provided interval rather than
hardcoding one.

**How this compares to the alternatives' failure modes:**

- A **headless-browser bot's** "reconnect" means relaunching an entire browser process
  and re-running the DOM auto-join sequence from scratch (see the `meeting-bots`
  skill) — orders of magnitude heavier than re-POSTing an SDP offer.
- A **Teams application-hosted bot's** call is pinned to its VM; per Microsoft's own
  docs, stopping that VM **abruptly terminates** any in-flight calls with no
  migration path. Recovery means a healthy VM picking up a fresh call, not resuming
  the old one — operationally similar in shape to the Media API's "no resume, just
  reconnect" model, but with a much heavier unit (a whole VM) behind each connection.

<a id="cost"></a>
## Cost

- **Meet Media API itself has no published per-connection or per-minute price** in the
  current Developer Preview docs. Access is governed by Developer Preview enrollment
  and the 6000 requests/minute default quota (raise it via Workspace Developer
  Support), not a metered fee. Re-check pricing at GA — Google typically introduces
  billing alongside general availability for Workspace APIs that were free in preview,
  and the `v2beta` surface can change before then.
- **Path 1 (REST artifacts)** stays close to free at any scale you'd realistically
  hit: it's a handful of `conferenceRecords`/Drive/Docs calls per meeting, no
  standing compute, no WebRTC infrastructure. If a use case tolerates minutes-to-hours
  latency, it remains the cheapest option by a wide margin — worth restating here
  because "cost" is often the deciding factor between the two paths, not just latency.
- **Your actual bill for the Media API path is your own compute + bandwidth**, and the
  density argument above is precisely the cost argument: fewer cores per concurrent
  conference means a smaller node fleet for the same coverage. There's no way to
  quote this in dollars without your cloud's rates and your own benchmarked
  sessions-per-core number.
- **External market anchor** (third-party, not Google/Zoom/Microsoft pricing): Recall.ai's
  managed Meeting Bot API — which covers Zoom/Teams/Meet with the browser-automation
  model — charges **$0.50 per recording-hour** pay-as-you-go as of 2026 (down from
  $0.70), plus **$0.15/hour** for their built-in transcription, billed per-second, no
  platform fee. That's useful only as an order-of-magnitude "what does it cost to make
  this someone else's problem" reference point — it prices a fundamentally heavier
  architecture (a managed headless-browser fleet) and isn't comparable line-for-line to
  self-hosting Media API workers.

<a id="pitfalls"></a>
## Production pitfalls

- **Don't design for connection pooling.** One conference tolerates exactly one Media
  API client. Multi-consumer fan-out has to happen *downstream* of your worker (e.g.,
  publish decoded frames/transcripts to your own bus), never by opening a second
  `connectActiveConference` to the same space.
- **Don't retry inside the 30 s reclaim window.** A crash-and-immediate-reconnect loop
  will spin on `CONNECTIONS_EXHAUSTED` and burn API quota doing it.
- **Don't hardcode the media-stats interval.** Read `uploadIntervalSeconds` from the
  server's `MediaStatsConfiguration` push instead of assuming 10 s forever.
- **Don't let a fleet-wide reconnect storm exceed 6000 req/min.** Add jitter to your
  backoff; request a higher quota ahead of a known burst rather than discovering
  `RESOURCE_EXHAUSTED` during an incident.
- **Don't quote a sessions-per-core density number you didn't measure.** The bounded
  3+3 stream cap and lack of rendering strongly suggest better density than headless
  or native-application bots, but Google hasn't published the figure — benchmark your
  own decode pipeline before sizing hardware.
- **Don't assume GA pricing looks like preview access.** Budget for the possibility
  that billing appears when the Media API leaves Developer Preview.

<a id="docs"></a>
## Official docs

- Get started (bandwidth, rate limit) — https://developers.google.com/workspace/meet/media-api/guides/get-started
- Manage virtual media streams (3 audio / 1–3 video) — https://developers.google.com/workspace/meet/media-api/guides/virtual-streams
- Troubleshoot (`CONNECTIONS_EXHAUSTED` and other errors) — https://developers.google.com/workspace/meet/media-api/guides/troubleshoot
- Upload client metrics (`MediaStatsConfiguration`, `uploadIntervalSeconds`) — https://developers.google.com/workspace/meet/media-api/guides/metrics
- `MediaApiClientObserverInterface` (`OnDisconnected`, `OnJoined`) — https://developers.google.com/workspace/meet/media-api/reference/cpp/class/meet/media-api-client-observer-interface
- Meet Media API concepts — https://developers.google.com/workspace/meet/media-api/guides/concepts
- Microsoft Teams application-hosted media bot requirements/scaling — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots
- Microsoft Teams real-time media concepts — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts
- Recall.ai — how to build a Zoom bot (third-party, their own fleet's numbers) — https://www.recall.ai/blog/how-to-build-a-zoom-bot
- Recall.ai — infrastructure cost-optimization writeup (third-party) — https://www.recall.ai/blog/how-websockets-cost-us-1m-on-our-aws-bill
- Recall.ai — 2026 pricing (third-party, market anchor only) — https://www.recall.ai/blog/new-recall-ai-pricing-for-2026
