# Meet Media API: the WebRTC client

The Meet Media API (**Developer Preview**, `https://meet.googleapis.com/v2beta/`)
turns your process into a **WebRTC peer** that connects to Google's **Selective
Forwarding Unit (SFU)** and receives live **SRTP** audio/video with **sub-second**
latency. This reference is the client architecture; the wire-level SDP lives in
`sdp-signaling-and-codecs.md`.

## Contents
- [Architecture: you are a receive-only SFU peer](#architecture)
- [The connection handshake](#handshake)
- [Virtual streams and the 3+3 cap](#virtual-streams)
- [The five data channels](#data-channels)
- [Roster + CSRC: turning packets into people](#roster)
- [Video assignment: canvases](#video-assignment)
- [Reference clients (C++ and TypeScript)](#clients)
- [Failure modes](#failures)
- [Official docs](#docs)

<a id="architecture"></a>
## Architecture: you are a receive-only SFU peer

An SFU **receives every participant's stream and selectively forwards** a small,
fixed set of "most relevant" streams to each consumer — it does **not** re-encode or
composite a single mixed frame (that's an MCU). Consequences that shape your client:

- You receive at most **3 audio + 1–3 video** *virtual* streams, **regardless** of
  whether the meeting has 4 people or 400. The SFU already did speaker selection.
- You do **receive-only** ingestion (`a=recvonly`): you consume media without
  publishing anything. (Use `sendrecv` only if you intend to inject media.)
- Because you never composite tiles or run a browser, per-meeting CPU is **bounded
  and flat** — the density argument in `deployment-density-and-ops.md`.

<a id="handshake"></a>
## The connection handshake

Signaling is a **single HTTP offer/answer**, not a long-lived signaling socket:

1. Create an `RTCPeerConnection`. Add **receive-only transceivers**: exactly **3**
   audio, **1–3** video. Create the required **data channels** (below).
2. `createOffer()` → you get local SDP. `setLocalDescription(offer)`.
3. `POST` the offer to **`spaces.connectActiveConference`**:

   ```
   POST https://meet.googleapis.com/v2beta/{name=spaces/*}:connectActiveConference
   Authorization: Bearer <token with meetings.conference.media.readonly + meetings.space.readonly>
   Content-Type: application/json

   { "offer": "v=0\r\no=- ... (full SDP offer, RFC 8866/8829) ..." }
   ```

   Response:

   ```json
   { "answer": "v=0\r\no=- ... (SFU SDP answer) ...", "traceId": "abc123" }
   ```

4. `setRemoteDescription(answer)`. **DTLS** + **ICE** bring up the encrypted **SRTP**
   flows and the data channels. Keep the `traceId` — it's what Google support needs.

The client is the **offerer** and the **DTLS client** (`a=setup:actpass`→`active`);
Google's SFU answers and takes the passive DTLS role. No trickle-ICE round-trips — the
candidates you gathered go in the single offer.

<a id="virtual-streams"></a>
## Virtual streams and the 3+3 cap

The SFU multiplexes participant streams onto a **fixed set of outgoing virtual
streams**. You **must** offer:

- **exactly 3** receive-only **audio** media descriptions (3 audio transceivers), and
- **1 to 3** receive-only **video** media descriptions.

You cannot request per-participant streams or exceed the cap — those media
descriptions are *slots* the SFU fills with whoever is currently relevant. Which
participant occupies which slot changes over time and is announced over the data
channels (roster + video-assignment), not fixed at negotiation.

<a id="data-channels"></a>
## The five data channels

Control and metadata travel over **WebRTC data channels**, negotiated in the same SDP.
**All data channels must be `ordered`.** The verified channels:

| Channel | Direction | Purpose |
|---|---|---|
| `session-control` | both | Session lifecycle. You must observe a resource update with **`STATE_JOINED`** before treating the session as live; also carries leave/disconnect signals. **Keep open.** |
| `media-stats` | both | The SFU tells you *what* stats to collect; you push periodic **`getStats()`** results (~every **10 s**) back. This heartbeat is a **compliance requirement** — stalling it risks disconnection. **Keep open.** |
| `participants` | server→client | The **roster** — `ParticipantsChannelToClient` resource updates: who is in the meeting, joins/leaves, display names, participant ids. |
| `media-entries` | server→client | `MediaEntriesChannelToClient` — the relational glue mapping a **participant ↔ media (audio/video) ↔ the stream/SSRC** currently carrying them. This is how you know *whose* audio is in virtual audio slot 2 right now. |
| `video-assignment` | client→server (+ updates) | You send a **`setvideoassignmentrequest`** describing **canvases**; Meet replies with the **SSRC→canvas mapping**. See [video assignment](#video-assignment). |

At minimum `session-control` and `media-stats` are always open; open `participants`
and `media-entries` to make sense of the media, and `video-assignment` if you consume
video.

<a id="roster"></a>
## Roster + CSRC: turning packets into people

The RTP packets carry **CSRC** (Contributing Source) values that identify the **true
source** of the media inside a virtual stream. Meet assigns **each participant a unique
CSRC on join, constant until they leave**. So the loop is:

1. `participants` channel → roster: participant id ↔ display name.
2. `media-entries` channel → which participant (and CSRC/SSRC) currently occupies each
   audio/video slot.
3. Read the CSRC on incoming RTP → map back to the participant → attribute the audio to
   a name (e.g., for live diarized captions).

Do **not** assume slot 0 is always the same person — relevance-based selection means
the occupant of a slot changes as people speak. Re-read `media-entries` updates.

<a id="video-assignment"></a>
## Video assignment: canvases

You don't pick *which participant* to see — you declare **canvases** (how you want to
*consume* video) and Meet fills them by relevance.

- A **canvas** = a target **resolution** (e.g., `1280×720`), **FPS**, and an assignment
  protocol.
- Send `setvideoassignmentrequest` over `video-assignment` defining one canvas per
  negotiated video stream (so 1–3 canvases).
- Meet maps the **"most relevant"** participants (speaking / presenting / screen-share)
  onto the available video **SSRCs** and streams, matching your canvas params **as
  closely as possible** (exact resolution isn't guaranteed).
- Meet returns an **SSRC→canvas mapping** resource update so you know the actual
  resolution/FPS arriving on each SSRC and which participant it is (via `media-entries`).

Key limit, verbatim from the docs: *"Meet decides the association between SSRC and
canvas. The client does not specify this in the request."* Build your renderer around
*slots that change occupants*, not fixed per-person streams.

<a id="clients"></a>
## Reference clients (C++ and TypeScript)

Repo: **`github.com/googleworkspace/meet-media-api-samples`**. Build from these — do
not hand-roll WebRTC.

- **C++** (`/cpp`): built on Google's **WebRTC (libwebrtc)** native stack using **GN
  (Generate Ninja)** + **depot_tools**; build via `sh ./build.sh`. Samples take
  `--meeting_space_id` and `--oauth_token` and write received media/metadata to files.
  This is the path for a headless Linux media worker.
- **TypeScript** (`/web`): a browser/Node client. Key surface:
  `MeetMediaApiClient` (config in, subscribables out), and the interfaces
  `Participant`, `MediaEntry`, `MediaLayout` / `MediaLayoutRequest` (video assignment),
  `MeetSessionStatus`, and `Subscribable<T>` (observe roster/stream changes). Good for
  prototyping and browser-side consumption.

The docs mandate the **codecs** (Opus, VP8/VP9/AV1) but do **not** name the underlying
decode libraries. In the WebRTC native tree those codecs are served by **libvpx**
(VP8/VP9) and **dav1d** (AV1 decode); treat that as the stack default your C++ build
inherits, not a documented API contract.

<a id="failures"></a>
## Failure modes

- **Not everyone is enrolled.** If any participant (or the project/principal) isn't in
  the Developer Preview, the connection is refused. This is the #1 reason a working
  demo fails on a real call.
- **Wrong transceiver count.** Offering ≠3 audio or >3 video descriptions →
  `connectActiveConference` rejects the offer. See `sdp-signaling-and-codecs.md`.
- **Missing header extensions.** Omitting **Absolute Send Time** or **Transport-Wide
  Congestion Control** breaks congestion control / negotiation.
- **`media-stats` silence.** Skipping the ~10 s `getStats()` heartbeat can get the
  session torn down.
- **Treating slots as people.** Rendering a fixed participant per video stream produces
  wrong labels once relevance shifts — always follow `media-entries`.
- **Expecting reconnect for free.** There's no magic resume; on ICE/DTLS failure you
  re-`connectActiveConference` with a fresh offer. Backoff patterns in
  `deployment-density-and-ops.md`.

<a id="docs"></a>
## Official docs

- Media API overview — https://developers.google.com/workspace/meet/media-api/guides/overview
- Concepts — https://developers.google.com/workspace/meet/media-api/guides/concepts
- Manage virtual media streams — https://developers.google.com/workspace/meet/media-api/guides/virtual-streams
- Manage video assignment — https://developers.google.com/workspace/meet/media-api/guides/video-assignment
- Data channels reference — https://developers.google.com/workspace/meet/media-api/reference/dc/media_api
- `spaces.connectActiveConference` — https://developers.google.com/workspace/meet/media-api/reference/rest/connectActiveConference
- C++ quickstart — https://developers.google.com/workspace/meet/media-api/guides/cpp
- TypeScript quickstart — https://developers.google.com/workspace/meet/media-api/guides/ts
- Samples repo — https://github.com/googleworkspace/meet-media-api-samples
