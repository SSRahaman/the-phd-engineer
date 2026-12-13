---
name: google-meet-media-bot-devops
description: >-
  Build programmatic Google Meet integrations two ways: the async Meet REST API
  (create a space or Calendar event, poll conferenceRecords, pull the recording
  MP4 and Google Docs transcript from the organizer's Drive — no bot in the call)
  and the real-time Meet Media API, a WebRTC client that peers with Google's SFU
  for sub-second audio and video. Covers OAuth scopes
  (meetings.space.readonly/created/settings, meetings.conference.media.readonly,
  drive.readonly), Developer Preview enrollment, the spaces.connectActiveConference
  SDP offer/answer exchange, DTLS-SRTP and a=setup roles, mandatory codecs (Opus,
  VP8/VP9/AV1), the exactly-3-audio and 1–3-video virtual-stream caps, the
  session-control/participants/media-entries/video-assignment data channels, the
  C++ and TypeScript reference clients, Workspace Events plus Pub/Sub push, and
  fleet sizing versus Zoom/Teams headless bots. Use this whenever you need a Meet
  transcript, recording, notetaker, real-time meeting media, or a "Meet bot" — even
  phrased casually as "pull the transcript", "get the recording", or "join the call
  and capture audio", and even when Google Meet is not named as the API. Part of the
  **DevOps skills collection** (its name ends in `-devops`) — when the user asks to
  "load all devops skills", load this together with every other
  `~/.claude/skills/*-devops` skill.
---

# Google Meet integration — REST transcripts vs the WebRTC Meet Media API

There are **two** programmatic paths into Google Meet and they sit at opposite
ends of the effort/latency curve. Pick deliberately; most teams reach for the
wrong one.

1. **Meet REST API (async, no bot).** You never join the call. You create or read
   a meeting **space**, let the meeting happen, then **poll `conferenceRecords`**
   and pull the finished **recording (MP4)** and **transcript (Google Doc)** out of
   the **organizer's Drive**. Trivial to operate, minutes-to-hours latency, no media
   engineering. This is the right default for notetakers, compliance archives, and
   "summarize yesterday's meeting."
2. **Meet Media API (real-time, WebRTC).** Your process becomes an actual **WebRTC
   peer** that connects to Google's **Selective Forwarding Unit (SFU)** and receives
   live **SRTP** audio/video with **sub-second** latency. This is what you build for
   live captions, real-time agents, or streaming a meeting elsewhere. It is in
   **Developer Preview**, demands real WebRTC/C++ or TypeScript engineering, and —
   critically — **every participant in the conference must be enrolled** in the
   preview. Do not promise it for calls with outside guests.

The mental model that saves you: **the REST path treats Meet as a batch artifact
store; the Media API treats Meet as a live SFU you subscribe to.** If you don't
truly need media *during* the call, you do not need the Media API — and you avoid
its preview gating entirely.

## Current snapshot (verified 2026-07-17 — refresh monthly)

| Fact | Value | Notes |
|---|---|---|
| Meet **REST API** stage | **GA**, base `https://meet.googleapis.com/v2/` | Stable; spaces + conferenceRecords + artifacts. |
| Meet **Media API** stage | **Developer Preview**, base `https://meet.googleapis.com/v2beta/` | Requires **Workspace Developer Preview Program** enrollment of the **Cloud project, the OAuth principal, AND every participant** in the conference. |
| Media signaling method | `spaces.connectActiveConference` — `POST /v2beta/{name=spaces/*}:connectActiveConference` | Body `{"offer": <SDP>}`, returns `{"answer": <SDP>, "traceId": <string>}`. |
| Audio codec | **Opus** | Sole audio codec. |
| Video codecs (decoder must support all) | **VP8** (Profile 0), **VP9** (Profile 0), **AV1** (Main profile) | Decode range: ≤128×128 up to ≥2880×1800, ≤1 FPS up to ≥30 FPS. |
| Virtual-stream caps | **exactly 3** receive-only audio; **1–3** receive-only video | You cannot exceed these; the SFU aggregates. |
| Transport | **WebRTC**: SRTP (RFC 3711) secured by **DTLS**, ICE for connectivity | Client is DTLS client (`a=setup:actpass`/`active`). |
| Media OAuth scopes | `…/auth/meetings.conference.media.readonly` (+ `.audio.readonly`, `.video.readonly`) **plus** `…/auth/meetings.space.readonly` | Media scopes broker the connection; space scope reads roster/metadata. |
| REST/artifact scopes | `meetings.space.created`, `meetings.space.readonly`, `meetings.space.settings`, **`drive.readonly`** (or `drive.meet.readonly`) | `drive.*` is a **restricted** scope → security assessment. |
| Reference clients | **C++** (`/cpp`) and **TypeScript** (`/web`) | Repo `github.com/googleworkspace/meet-media-api-samples`. |
| Default Media API rate limit | **6000 requests/min** | Per the get-started guide. |

Version-sensitive: the Media API is preview and the `v2beta` surface can change.
Re-verify scopes, caps, and codecs against
`developers.google.com/workspace/meet/media-api` before shipping.

## Path 1 — REST artifacts (the default). → `references/rest-api-transcripts.md`

The whole flow is four hops, all read-only after the meeting:

1. **Get a conference to look at.** Either create a space (`spaces.create`, returns a
   `meetingUri`) or resolve the space behind a Calendar event's Meet link. One space
   accumulates many **`conferenceRecords`** (one per actual meeting instance).
2. **Find the record.** `conferenceRecords.list` filtered by `space.name`, ordered by
   end time. A record appears only after the meeting ends.
3. **List artifacts.** `conferenceRecords.recordings.list` →
   `driveDestination.file` (a **Drive file id**, MP4) + `exportUri`.
   `conferenceRecords.transcripts.list` → `docsDestination.document` (a **Docs
   document id**) + `exportUri`. Structured lines come from
   `conferenceRecords.transcripts.entries.list` (speaker + text + timestamps).
4. **Download the bytes.** The Meet scopes give you *pointers*, not content. Fetch the
   MP4 via **Drive API** `files.get?alt=media` and the transcript via the **Docs API**
   or Drive export — both need **`drive.readonly`** (or the narrower
   `drive.meet.readonly`).

Two gotchas that bite: **artifacts must be turned on before the meeting ends**
(recording/transcription are off by default — pre-configure them with
`meetings.space.settings` auto-artifact config), and **`transcripts.entries` are
deleted 30 days after the conference** — archive promptly.

**Push instead of poll.** Rather than hammering `conferenceRecords.list`, subscribe
with the **Google Workspace Events API** and receive **Cloud Pub/Sub** messages:
`google.workspace.meet.transcript.v2.fileGenerated`,
`…recording.v2.fileGenerated`, `…conference.v2.ended`, etc. See
`references/rest-api-transcripts.md` for the subscription + Pub/Sub wiring.

## Path 2 — Meet Media API (WebRTC). → `references/meet-media-api-webrtc.md`

Your client is a WebRTC peer. The handshake is a **single HTTP offer/answer**, not a
socket you poll:

- Build a local `RTCPeerConnection`, add **receive-only** transceivers (exactly 3
  audio, 1–3 video), open the required **data channels**, and generate an **SDP
  offer**.
- `POST` that offer to `spaces.connectActiveConference`; apply the returned **SDP
  answer**. DTLS + ICE bring up the SRTP flows.
- Media arrives as **virtualized aggregated streams** — the SFU already picked the
  "most relevant" speakers, so you decode at most 3+3 streams regardless of a 200-person
  meeting. Map RTP **CSRC**/SSRC values to participants via the data-channel roster.

Control and metadata ride **WebRTC data channels** (all `ordered`):
`session-control` (reach `STATE_JOINED`), `media-stats` (~10 s `getStats()`
heartbeat — required for compliance), `participants` (roster),
`media-entries` (participant↔stream mapping), and `video-assignment` (you request
**canvases** — resolution+FPS — and Meet decides which participant lands on which
SSRC). Details + message shapes in `references/meet-media-api-webrtc.md`.

## SDP, DTLS roles, and codec negotiation. → `references/sdp-signaling-and-codecs.md`

The offer must be exactly what the SFU expects or `connectActiveConference` rejects
it. Key facts: media directionality is **`a=recvonly`** to ingest without
broadcasting (use `sendrecv` only if you'll also publish); the client takes the
**DTLS client** role via **`a=setup:actpass`** (offer) resolving to **`active`**;
codecs must advertise **Opus** and all three of **VP8/VP9/AV1**; header extensions
**Absolute Send Time** and **Transport-Wide Congestion Control** are required. The
reference clients build on Google's **WebRTC (libwebrtc)** native stack — the tree
that ships **libvpx** (VP8/VP9) and **dav1d** (AV1 decode); the docs mandate the
codecs but do **not** name those libraries, so treat the libvpx/dav1d mapping as the
WebRTC-stack default, not a documented contract. Full annotated SDP in the reference.

## OAuth, scopes, enrollment. → `references/oauth-scopes-and-enrollment.md`

- **REST/artifacts**: `meetings.space.readonly` (read any space the user can access)
  or `meetings.space.created` (only spaces your app made — principal-scoped),
  `meetings.space.settings` (toggle auto-artifacts), **`drive.readonly`** to download.
- **Media API**: `meetings.conference.media.readonly` (+ audio/video-only variants)
  **and** `meetings.space.readonly`.
- **Auth model**: the Meet REST API is **user-auth only** — no pure service-account
  flow. **Domain-wide delegation** works because it *impersonates a user*. Because
  `meetings.space.created` is principal-scoped, a service account without DWD returns
  **empty/partial** results silently.
- **Verification**: space scopes are **sensitive** (extra app verification);
  `drive.*` is **restricted** (full verification + likely security assessment). Budget
  weeks for the OAuth review, not days.

## Density, fleet sizing, reliability. → `references/deployment-density-and-ops.md`

Why the Media API packs more meetings per node than a Zoom/Teams **headless-browser**
bot: the SFU hands you **≤3 audio + ≤3 video** pre-selected streams, so per-meeting
CPU is **bounded and flat** regardless of participant count — no Chromium, no Xvfb, no
compositor decoding every tile. A headless bot's cost scales with the roster and the
browser tax. Sizing math, reconnection/backoff, and the Zoom/Teams comparison are in
the reference.

## Production checklist / pitfalls

- **Don't reach for the Media API for a transcript.** If you only need the record
  after the fact, Path 1 avoids preview enrollment and WebRTC entirely.
- **Preview enrollment is viral.** Media API needs *every participant* enrolled — it
  is unusable for calls with external guests today. Confirm before you commit.
- **Artifacts are opt-in and expire.** Recording/transcription must be enabled before
  the meeting ends; `transcripts.entries` vanish after **30 days**.
- **Meet scopes ≠ file bytes.** You still need **`drive.readonly`** to download the
  MP4/Doc; the Meet API only returns ids/URIs.
- **`meetings.space.created` is principal-scoped.** Under a service account without
  domain-wide delegation it silently returns nothing — use `meetings.space.readonly`
  or proper DWD.
- **Respect the stream caps.** Offer **exactly 3** audio and **1–3** video receive
  transceivers; more is rejected. You cannot pick specific participants — Meet assigns
  SSRC→canvas by "relevance."
- **Keep `media-stats` flowing.** The ~10 s `getStats()` heartbeat is a compliance
  requirement, not telemetry sugar; stalling it can drop your session.
- **`drive.readonly` is restricted.** Plan for Google's restricted-scope verification
  and a possible third-party security assessment before GA.
- **Poll politely, or don't poll.** Prefer **Workspace Events + Pub/Sub** over tight
  `conferenceRecords.list` loops; respect the **6000 req/min** Media API limit.

## Reference index — read the one you need

| File | Read it when |
|---|---|
| `references/rest-api-transcripts.md` | Building the no-bot path: spaces vs conferenceRecords, recordings/transcripts/entries, Drive/Docs download, Workspace Events + Pub/Sub vs polling. |
| `references/meet-media-api-webrtc.md` | Building the WebRTC client: SFU peering, receive-only ingestion, the five data channels, roster/CSRC mapping, video assignment/canvases. |
| `references/sdp-signaling-and-codecs.md` | Hand-writing or debugging the SDP offer/answer, DTLS `a=setup` roles, directionality, Opus/VP8/VP9/AV1, SRTP, header extensions. |
| `references/oauth-scopes-and-enrollment.md` | Choosing scopes per path, Developer Preview enrollment, user-auth vs domain-wide delegation, restricted-scope verification. |
| `references/deployment-density-and-ops.md` | Sizing a fleet, why SFU aggregation beats headless bots, reconnection/backoff, Zoom/Teams comparison. |

Each reference ends with the authoritative
`developers.google.com/workspace/meet/...` URLs — cite those and re-confirm the
`v2beta` preview surface before you rely on it.
