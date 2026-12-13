---
name: zoom-meeting-bot-devops
description: >-
  Build and operate Zoom meeting bots that capture live audio/video two ways: the
  headless C++ Meeting SDK for Linux that joins as a participant and receives raw
  PCM/I420 via onMixedAudioRawDataReceived / onOneWayAudioRawDataReceived, and RTMS
  (Realtime Media Streams), the server-side WebSocket pipeline that needs no bot in
  the call. Covers the mandatory OBF/ZAK OAuth lifecycle enforced from March 2 2026
  (user:read:token scope, GET /v2/users/{id}/token?type=onbehalf, param.onBehalfToken /
  param.userZAK), the multi-stage Ubuntu Dockerfile with PulseAudio null-sink, ALSA,
  and Xvfb, StartRawRecording + local-recording privilege, FFmpeg padding/muxing of
  unsynced per-participant streams, the RTMS handshake (SIGNALING_HAND_SHAKE_REQ /
  DATA_HAND_SHAKE_REQ, KEEP_ALIVE, HMAC-SHA256 signature, base64 L16 PCM), and join
  error codes (4011/4012/4017, MEETING_FAIL_AUTHORIZED_USER_NOT_INMEETING) with
  eviction and reliability rules. Use this whenever you build a Zoom recorder,
  note-taker, transcription, or AI meeting bot — even phrased as "record a Zoom call",
  "get Zoom audio", or "my Zoom bot won't join". Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

# Zoom meeting bots — headless Linux SDK, OBF/ZAK auth, and RTMS

There are exactly two supported ways to get real-time media out of a Zoom meeting, and
they trade off along one axis: **who holds the media**. The **headless Meeting SDK for
Linux** runs a full Zoom client in a container that *joins the meeting as a visible
participant* and hands you raw **PCM (audio)** and **I420 (video)** through C++
callbacks — heavy (a whole SDK + virtual A/V per meeting) but it sees exactly what a
human participant sees. **RTMS (Realtime Media Streams)** flips it: Zoom's cloud pushes
media to *your* WebSocket server, **no bot joins the call**, so it scales like a
webhook consumer and survives everyone-but-the-host leaving. From **March 2, 2026**
either path that joins a meeting outside your own account must present an **OBF** or
**ZAK** token minted from a real user's OAuth grant — and for OBF the bot's session is
*chained to that user's presence*: they leave, you're evicted. Get auth and presence
right first; capture is the easy part.

This SKILL.md is the map. Deep, copy-pasteable detail lives in `references/` — open the
one that matches the task rather than loading all five.

## Current snapshot (verified 2026-07-17 — refresh monthly)

- **OBF/ZAK enforcement date: March 2, 2026.** Any Meeting SDK app joining a meeting
  hosted by an *external* account must pass an On-Behalf-Of (OBF) or ZAK token. Source:
  Zoom OBF FAQ (`developers.zoom.us/docs/meeting-sdk/obf-faq/`).
- **Minimum Meeting SDK version for OBF: 5.17.5.** Use **6.6.10** (released Nov 8 2025) —
  it adds the explicit `MEETING_FAIL_AUTHORIZED_USER_NOT_INMEETING` failure code instead
  of a bare `MEETING_FAIL_UNKNOWN`. The official Linux samples pin **6.6.10**.
- **OBF scope: `user:read:token`. ZAK scope: `user:read:zak`.** OBF token is
  **short-lived and single-use** — mint it just-in-time via
  `GET https://api.zoom.us/v2/users/{userId}/token?type=onbehalf`.
- **RTMS is GA** since **June 25, 2025** ("available to all developers", Zoom developer
  changelog). It is a **paid** feature — requires credits / a Developer Pack on the
  account. Contact Zoom sales for volume.
- **Headless SDK base image:** the official sample uses **Ubuntu 24.04**, the
  raw-recording sample **Ubuntu 22.04**; both drive **PulseAudio** (null-sink virtual
  speaker) + **ALSA** and link X11/XCB/GL libs. Audio out is **PCM 16-bit LE**; video is
  **I420 (YUVRawDataI420)**.
- **RTMS media:** audio default **L16 PCM, 16 kHz, mono**, delivered **base64** over a
  media WebSocket; transcript, video (H.264/JPG/PNG) and chat are separate streams.

## The two architectures — pick before you build

| | Headless Meeting SDK (Linux) | RTMS |
|---|---|---|
| Bot in participant list? | **Yes** (visible participant) | **No** |
| Where media lives | Your container pulls it | Zoom pushes to your WS server |
| Media formats | PCM 16LE, I420 | L16/G711/G722/Opus PCM, H264/JPG/PNG, transcript, chat |
| Weight | Heavy: full SDK + Xvfb + Pulse per meeting | Light: one WS consumer, no A/V stack |
| Survives lone-host / all-leave | No (evicted with authorizing user) | Yes (stream independent of presence) |
| Cost model | SDK is free; you pay compute | Paid RTMS credits |
| Best for | "must look like a participant", interop parity, sending media in | Scale-out transcription/recording, AI pipelines |

If you only need audio/transcript at scale, **RTMS wins** on cost-per-meeting and
reliability. Reach for the fat client when you must appear in the roster, capture
exactly the rendered gallery, or *send* media (avatar/audio) back in. → decision detail
in `references/rtms-websocket-streaming.md`.

## Auth is the gate — OBF vs ZAK

- **ZAK = a person.** Use it when the bot **starts** a meeting or joins **as** an
  authenticated user of your own account (host/alt-host control). Scope `user:read:zak`;
  `GET /v2/users/me/token?type=zak&ttl=7200`; passed as `param.userZAK`.
- **OBF = the app acting on a user's authority.** Use it when the bot joins an
  *external* meeting as an automated participant (the note-taker case). Scope
  `user:read:token`; mint per-join; passed as `param.onBehalfToken`. The authorizing
  user **must be present** — the SDK session lives and dies with them.
- **Never ship credentials in the client.** The OAuth exchange, token storage, refresh,
  and OBF minting all happen server-side; the bot receives only a freshly-minted,
  single-use OBF/ZAK string at launch.

→ full OAuth lifecycle, refresh orchestration, minting, and the presence trap in
`references/auth-obf-zak-oauth.md`.

## Headless capture — the container

The bot is a **C++ Zoom client compiled with CMake**, run under **tini** as PID 1 in a
Docker image that fakes a desktop:

- **PulseAudio** loads a `module-null-sink` named `SpeakerOutput`; the default source is
  `SpeakerOutput.monitor` so the SDK renders audio into a sink you can read. A
  `~/.config/zoomus.conf` with `system.audio.type=default` is required or the SDK won't
  pick the virtual device.
- **ALSA** packages (`libasound2t64`, `alsa-utils`) back Pulse.
- **Xvfb / X11:** the official samples link X11/XCB/GL and run **without** spawning an
  X server for the raw-data path; add **`Xvfb :99` + `export DISPLAY=:99`** if your SDK
  build refuses to initialize headless or you need the video/GL context. Treat Xvfb as
  a defensive default for video-capturing bots.
- Auth is a **Meeting SDK JWT** (HS256, claims `appKey`/`tokenExp`) → `SDKAuth`, then
  `IMeetingService::Join(JoinParam)` with `SDK_UT_WITHOUT_LOGIN`.

→ multi-stage Dockerfile, exact apt list, `entry.sh`, CMake/vcpkg, resource footprint
in `references/headless-linux-docker.md`.

## Raw media — callbacks, the sync problem, FFmpeg

Once **in-meeting**, request the **local-recording privilege**
(`CanStartRawRecording` → `RequestLocalRecordingPrivilege`), and on
`onRecordPrivilegeChanged(true)` call **`StartRawRecording`**. Then subscribe:

- **Audio:** `GetAudioRawdataHelper()->subscribe(delegate)` after `JoinVoip()`. Your
  `IZoomSDKAudioRawDataDelegate` receives **`onMixedAudioRawDataReceived(AudioRawData*)`**
  (one combined stream) or **`onOneWayAudioRawDataReceived(AudioRawData*, node_id)`**
  (per-participant). `AudioRawData` exposes `GetBuffer()`, `GetBufferLen()`,
  `GetSampleRate()`.
- **Video:** `createRenderer(&helper, delegate)` →
  `helper->subscribe(user_id, RAW_DATA_TYPE_VIDEO)`; your `IZoomSDKRendererDelegate`
  gets **`onRawDataFrameReceived(YUVRawDataI420*)`**.

The trap: **per-participant streams start/stop independently and carry no global sync
clock.** You cannot just concatenate them. Timestamp each buffer on arrival, pad gaps
with **black I420 frames / PCM silence**, then let **FFmpeg** mux to a single timeline
before writing to S3-compatible storage.

→ delegate code, the padding/mixing FFmpeg pipeline, and S3 upload in
`references/raw-media-capture-ffmpeg.md`.

## RTMS — the WebSocket path

1. Subscribe to the **`meeting.rtms_started`** webhook (validate with the
   `endpoint.url_validation` `plainToken`→`encryptedToken` HMAC handshake). Payload
   carries **`meeting_uuid`**, **`rtms_stream_id`**, **`server_urls`**.
2. Open the **signaling** WebSocket; send **`SIGNALING_HAND_SHAKE_REQ` (msg_type 1)**
   with a **signature = `HMAC-SHA256(client_secret, "{client_id},{meeting_uuid},{rtms_stream_id}")`**
   (hex). Response `msg_type 2` returns the **media server URLs**.
3. Open the **media** WebSocket; send **`DATA_HAND_SHAKE_REQ` (msg_type 3)** with the
   same signature and a `media_type`. Ack readiness with `CLIENT_READY_ACK (7)`.
4. Answer every **`KEEP_ALIVE_REQ` (12)** with **`KEEP_ALIVE_RESP` (13)** echoing the
   timestamp — miss it and Zoom drops you (~60–65 s tolerance).
5. Ingest media: **`MEDIA_DATA_AUDIO` (14)** base64 L16 PCM, `MEDIA_DATA_TRANSCRIPT`
   (17), `MEDIA_DATA_VIDEO` (15). `meeting.rtms_stopped` carries a `stop_reason`.

→ full msg_type/stop-reason/status enums, signature code, keep-alive loop, and the
Node/Python `@zoom/rtms` SDK in `references/rtms-websocket-streaming.md`.

## Production checklist / the mistakes that bite

- **OBF presence retry storms.** Before the authorizing user joins, `Join` fails
  repeatedly. **Minting a new OBF token per retry emails the host every time** — reuse
  the token within its short life and back off (1–5 s, capped). See
  `references/error-codes-and-reliability.md`.
- **Publish the app or you can't cross-join.** Joining an external account's meeting
  needs a **published** Marketplace app → web error **4011 `NOT_ALLOW_CROSS_JOIN`**.
- **Raw data needs the recording privilege**, which needs host/co-host rights **or** a
  **local recording token**, **or** account setting "allow this app to record". On
  locked-down enterprise hosts `StartRawRecording` silently never fires. Zoom also
  **emails/announces** a recording notice — that is policy, not a bug.
- **One meeting per container.** The SDK is a single-meeting stateful client; run
  **one job per worker**, isolate crashes in a child process, and drain gracefully.
  Fleet orchestration is out of scope here → `meeting-bot-orchestration-devops`.
- **Never trust participant-stream ordering.** No global timestamps ⇒ pad, don't
  concatenate, or audio drifts out of lipsync within minutes.
- **RTMS keep-alive is mandatory and the signature is exact.** A stray space in the
  `{client_id},{meeting_uuid},{rtms_stream_id}` string → `STATUS_INVALID_SIGNATURE`
  (3) and a closed socket.
- **RTMS costs credits.** Every streamed meeting-minute is billable; gate which
  meetings start RTMS.
- **Secrets stay server-side.** Client ID/secret sign the JWT and the RTMS signature;
  leaking them lets anyone impersonate your app.

## Reference map — read the one you need

| File | Read it when |
|---|---|
| `references/auth-obf-zak-oauth.md` | Wiring the OAuth flow, storing/refreshing user tokens, minting OBF vs ZAK, choosing which, and handling the presence/eviction coupling. |
| `references/headless-linux-docker.md` | Building the container: multi-stage Dockerfile, apt deps, CMake/vcpkg, PulseAudio null-sink, ALSA, Xvfb, `entry.sh`, JWT auth, join flow, footprint. |
| `references/raw-media-capture-ffmpeg.md` | Implementing the audio/video raw-data delegates, the local-recording privilege dance, the per-participant no-sync problem, FFmpeg padding/mux, S3 upload. |
| `references/rtms-websocket-streaming.md` | Building the RTMS server: webhook + URL validation, signaling & media handshakes, signature, keep-alive, the full msg_type/media_type/stop-reason enums, `@zoom/rtms`. |
| `references/error-codes-and-reliability.md` | Diagnosing join failures (native `MeetingFailCode` vs web 4011/4012/4017), waiting-room/host-ended cases, eviction, single-job isolation, retry/backoff. |

Anchored to the official repos `zoom/meetingsdk-headless-linux-sample`,
`zoom/meetingsdk-linux-raw-recording-sample`, `zoom/rtms`, and
`zoom/rtms-mock-server-sample`, plus `developers.zoom.us` docs. Confirm version-sensitive
facts (enforcement date, SDK version, RTMS status) against current docs each month.
