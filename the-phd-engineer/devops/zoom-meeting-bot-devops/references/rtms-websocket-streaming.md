# RTMS — webhook, two-phase WebSocket handshake, and the full protocol enums

RTMS is a **two-phase WebSocket protocol**: a signaling socket (auth, control,
heartbeat) that hands you a URL for a second media socket (the actual audio/video/
transcript/chat bytes). No bot joins the meeting — Zoom's infrastructure pushes to
you. This reference is the wire-level detail behind `SKILL.md`'s RTMS section.

## Contents
- [Architecture: signaling socket, then media socket](#architecture)
- [Step 1: webhook subscription and URL validation](#webhook)
- [Step 2: signaling handshake](#signaling)
- [Step 3: media handshake](#media-handshake)
- [Step 4: keep-alive](#keepalive)
- [Step 5: ingest media](#ingest)
- [Full message type enum](#msg-types)
- [Media type bitmask](#media-bitmask)
- [Status codes](#status-codes)
- [Stop reasons](#stop-reasons)
- [Media parameter defaults](#media-params)
- [The `@zoom/rtms` SDK — Node and Python](#sdk)
- [Manual WebSocket implementation (no SDK)](#manual)
- [March 2026 protocol additions](#march-2026)
- [Gotchas](#gotchas)
- [Official docs](#docs)

<a id="architecture"></a>
## Architecture: signaling socket, then media socket

```
webhook (meeting.rtms_started) → signaling WS (msg_type 1→2) → media WS (msg_type 3→4)
   → CLIENT_READY_ACK (7) → media flows (14-18) → keep-alive (12→13) forever
```

Two independent sockets, two independent keep-alive loops, and — critically — **only
one active connection per `rtms_stream_id` at a time.** A second connection attempt
does not queue or get rejected; it silently **kicks out the first connection.** Track
active sessions by `rtms_stream_id` in your own process before calling `connect()`
again for a stream you might already be handling (a common cause: your webhook handler
double-fires because it responded too slowly — see [gotchas](#gotchas)).

<a id="webhook"></a>
## Step 1: webhook subscription and URL validation

Subscribe to the start/stop event pair for whichever product you're integrating:

| Product | Start / Stop events | Payload ID field | App type |
|---|---|---|---|
| Meetings | `meeting.rtms_started` / `meeting.rtms_stopped` | `meeting_uuid` | General App |
| Webinars | `webinar.rtms_started` / `webinar.rtms_stopped` | `meeting_uuid` (**not** `webinar_uuid`) | General App |
| Video SDK | `session.rtms_started` / `session.rtms_stopped` | `session_id` | Video SDK App (SDK Key/Secret, not OAuth) |

Real `meeting.rtms_started` payload:

```json
{
  "event": "meeting.rtms_started",
  "payload": {
    "account_id": "account_id",
    "object": {
      "meeting_id": "meeting_id",
      "meeting_uuid": "meeting_uuid",
      "host_id": "host_user_id",
      "rtms_stream_id": "stream_id",
      "server_urls": "wss://rtms-sjc1.zoom.us/...",
      "signature": "auth_signature"
    }
  }
}
```

Zoom Marketplace app setup (General App): **Features → Access → Enable Event
Subscription**, add `meeting.rtms_started`/`meeting.rtms_stopped` (+ webinar
equivalents if needed), then **Scopes** → add `meeting:read:meeting_audio`,
`meeting:read:meeting_video`, `meeting:read:meeting_transcript`,
`meeting:read:meeting_chat` (and the `webinar:read:webinar_*` equivalents for
webinars).

Before Zoom activates a webhook URL it sends a one-time validation challenge — respond
with an HMAC of the supplied `plainToken`, keyed by your webhook secret token:

```javascript
app.post("/webhook", (req, res) => {
  const { event, payload } = req.body;

  if (event === "endpoint.url_validation") {
    const hash = crypto
      .createHmac("sha256", process.env.ZOOM_SECRET_TOKEN)
      .update(payload.plainToken)
      .digest("hex");
    return res.json({ plainToken: payload.plainToken, encryptedToken: hash });
  }

  res.status(200).send();   // ACK immediately — see gotchas
  handleRtmsEvent(event, payload);
});
```

<a id="signaling"></a>
## Step 2: signaling handshake

```javascript
const idValue = payload.meeting_uuid || payload.session_id;  // session_id for Video SDK
const signature = crypto
  .createHmac("sha256", CLIENT_SECRET)
  .update(`${CLIENT_ID},${idValue},${payload.rtms_stream_id}`)
  .digest("hex");

const signalingWs = new WebSocket(payload.server_urls);

signalingWs.on("open", () => {
  signalingWs.send(JSON.stringify({
    msg_type: 1,              // SIGNALING_HAND_SHAKE_REQ
    protocol_version: 1,
    meeting_uuid: idValue,    // works for session_id too — same field name
    rtms_stream_id: payload.rtms_stream_id,
    signature,
    media_type: 9,            // AUDIO(1) | TRANSCRIPT(8), bitmask — see below
  }));
});
```

The signature is exact-match: `HMAC-SHA256(client_secret, "{client_id},{meeting_uuid|session_id},{rtms_stream_id}")`,
hex-encoded. A stray space, wrong field order, or using `session_id` in the string
when you meant `meeting_uuid` (or vice versa) produces `STATUS_INVALID_SIGNATURE`
(status code **3** — see [Status codes](#status-codes)) and the socket closes.
Webinars use `meeting_uuid` in this string, **not** `webinar_uuid`, even though the
webhook event name is `webinar.rtms_started`.

Response is `msg_type 2` (`SIGNALING_HAND_SHAKE_RESP`) carrying the media server
URL(s) to connect to next.

<a id="media-handshake"></a>
## Step 3: media handshake

Open a **second** WebSocket to the media server URL from the signaling response, and
send the same signature again with your desired `media_type`/`media_params`:

```javascript
mediaWs.send(JSON.stringify({
  msg_type: 3,               // DATA_HAND_SHAKE_REQ
  protocol_version: 1,
  meeting_uuid: idValue,
  rtms_stream_id: payload.rtms_stream_id,
  signature,
  media_type: 9,              // AUDIO | TRANSCRIPT
  media_params: {
    audio: { content_type: 2, codec: 1, sample_rate: 1, channel: 1, data_opt: 1 },
  },
}));
```

Response is `msg_type 4` (`DATA_HAND_SHAKE_RESP`). Once you've validated it, tell the
server you're ready to receive:

```javascript
mediaWs.send(JSON.stringify({ msg_type: 7 }));  // CLIENT_READY_ACK
```

<a id="keepalive"></a>
## Step 4: keep-alive

Both sockets run independent heartbeats. **Respond or the socket closes — RTMS does
not auto-reconnect for you.**

```javascript
ws.on("message", (raw) => {
  const msg = JSON.parse(raw);
  if (msg.msg_type === 12) {                       // KEEP_ALIVE_REQ
    ws.send(JSON.stringify({ msg_type: 13, timestamp: msg.timestamp }));  // KEEP_ALIVE_RESP
  }
});
```

| Socket | Tolerance |
|---|---|
| Signaling | ~60 seconds |
| Media | **65 seconds** (raised from 35s as part of the March 2026 protocol update) |

Three consecutively missed keep-alive requests closes the connection with
`STOP_BC_KEEP_ALIVE_TIMEOUT` (stop reason 24).

<a id="ingest"></a>
## Step 5: ingest media

Media arrives as `msg_type` 14 (audio), 15 (video), 16 (screen share — a **separate**
stream from video, subscribe to it explicitly), 17 (transcript), 18 (chat). Audio is
base64-encoded in the JSON message by default over the WebSocket transport.

<a id="msg-types"></a>
## Full message type enum

Verified against `developers.zoom.us/docs/rtms/data-types/` (cross-checked against the
same values independently documented in Zoom's own `zoom-plugin` skill reference):

| Value | Name | Direction |
|---|---|---|
| 0 | UNDEFINED | — |
| 1 | SIGNALING_HAND_SHAKE_REQ | Client → Server |
| 2 | SIGNALING_HAND_SHAKE_RESP | Server → Client |
| 3 | DATA_HAND_SHAKE_REQ | Client → Server |
| 4 | DATA_HAND_SHAKE_RESP | Server → Client |
| 5 | EVENT_SUBSCRIPTION | Client → Server |
| 6 | EVENT_UPDATE | Server → Client |
| 7 | CLIENT_READY_ACK | Client → Server |
| 8 | STREAM_STATE_UPDATE | Server → Client |
| 9 | SESSION_STATE_UPDATE | Server → Client |
| 10 | SESSION_STATE_REQ | Client → Server |
| 11 | SESSION_STATE_RESP | Server → Client |
| 12 | KEEP_ALIVE_REQ | Server → Client |
| 13 | KEEP_ALIVE_RESP | Client → Server |
| 14 | MEDIA_DATA_AUDIO | Server → Client |
| 15 | MEDIA_DATA_VIDEO | Server → Client |
| 16 | MEDIA_DATA_SHARE | Server → Client |
| 17 | MEDIA_DATA_TRANSCRIPT | Server → Client |
| 18 | MEDIA_DATA_CHAT | Server → Client |
| 19 | STREAM_STATE_REQ | Client → Server |
| 20 | STREAM_STATE_RESP | Server → Client |
| 21 | STREAM_CLOSE_REQ | Client → Server (graceful shutdown, March 2026) |
| 22 | STREAM_CLOSE_RESP | Server → Client |
| 23 | META_DATA_AUDIO | Server → Client |
| 24 | META_DATA_VIDEO | Server → Client |
| 25 | META_DATA_SHARE | Server → Client |
| 26 | META_DATA_TRANSCRIPT | Server → Client |
| 27 | META_DATA_CHAT | Server → Client |
| 28 | VIDEO_SUBSCRIPTION_REQ | Client → Server (single-participant video, March 2026) |
| 29 | VIDEO_SUBSCRIPTION_RESP | Server → Client |

<a id="media-bitmask"></a>
## Media type bitmask

Combine with bitwise OR when requesting media in the handshake's `media_type` field:

| Value | Type |
|---|---|
| 1 | Audio |
| 2 | Video |
| 4 | Screen share (deskshare) |
| 8 | Transcript |
| 16 | Chat |
| 32 | All |

Example: audio + transcript = `1 | 8 = 9` (the value used in the handshake examples
above).

<a id="status-codes"></a>
## Status codes

The subset that matters operationally (verified against `developers.zoom.us/docs/rtms/data-types/`,
which documents status codes through at least value 47 — this table covers the
common/actionable subset; treat it as non-exhaustive and check the live docs page for
anything beyond `STATUS_INVALID_MEDIA_TRANSCRIPT_SROUCE_LANGUAGE`):

| Value | Name |
|---|---|
| 0 | STATUS_OK |
| 1 | STATUS_INVALID_MESSAGE_TYPE |
| 2 | STATUS_INVALID_RTMS_STREAM_ID |
| **3** | **STATUS_INVALID_SIGNATURE** |
| 4 | STATUS_INVALID_PAYLOAD |
| 5 | STATUS_INVALID_EVENTS |
| 6 | STATUS_INVALID_EVENT_TYPE |
| 7 | STATUS_INVALID_MEDIA_TYPE |
| 8 | STATUS_DUPLICATE_SIGNAL_REQUEST |
| 9–13 | STATUS_MEDIA_TYPE_{AUDIO,VIDEO,DESKSHARE,TRANSCRIPT,CHAT}_NOT_SUPPORT |
| 14 | STATUS_MEDIA_TYPE_INVALID_VALUE |
| 15 | STATUS_MEDIA_DATA_ALL_CONNECTION_EXIST |
| 16 | STATUS_DUPLICATE_MEDIA_DATA_CONNECTION |
| 17–24 | STATUS_INVALID_MEDIA_{PARAMS,AUDIO_PARAMS,AUDIO_CONTENT_TYPE,AUDIO_SAMPLE_RATE,AUDIO_CHANNEL,AUDIO_CODEC,AUDIO_DATA_OPT,AUDIO_SEND_RATE} |
| 25–30 | STATUS_INVALID_MEDIA_VIDEO_{PARAMS,CONTENT_TYPE,CODEC,RESOLUTION,DATA_OPT,FPS} |
| 31–35 | STATUS_INVALID_MEDIA_DESKSHARE_{PARAMS,CONTENT_TYPE,CODEC,RESOLUTION,FPS} |
| 36–37 | STATUS_INVALID_MEDIA_TRANSCRIPT_{PARAMS,CONTENT_TYPE} |
| 38–39 | STATUS_INVALID_MEDIA_CHAT_{PARAMS,CONTENT_TYPE} |
| 40 | STATUS_INVALID_RTMS_SESSION_ID |
| 41 | STATUS_INVALID_CLIENT_READY_ACK |
| 42 | STATUS_INVALID_EVENT_SUBSCRIBE |
| 43 | STATUS_INVALID_MEDIA_TRANSCRIPT_SROUCE_LANGUAGE *(sic — typo is in Zoom's own enum)* |

**`STATUS_INVALID_SIGNATURE = 3`** is the one to memorize — it's the direct result of
a malformed HMAC string (see [Step 2](#signaling)) and the most common first-integration
failure.

<a id="stop-reasons"></a>
## Stop reasons

Delivered in the `meeting.rtms_stopped` webhook / session-state updates. Verified
against `developers.zoom.us/docs/rtms/data-types/`:

| Value | Name | Notes |
|---|---|---|
| 0 | UNDEFINED | |
| 1 | STOP_BC_HOST_TRIGGERED | Host stopped the stream |
| 2 | STOP_BC_USER_TRIGGERED | |
| 3 | STOP_BC_USER_LEFT | The subscribed user left |
| 4 | STOP_BC_USER_EJECTED | |
| 5 | STOP_BC_HOST_DISABLED_APP | |
| 6 | STOP_BC_MEETING_ENDED | |
| 7 | STOP_BC_STREAM_CANCELED | |
| 8 | STOP_BC_STREAM_REVOKED | **Delete any already-stored assets for this stream** |
| 9 | STOP_BC_ALL_APPS_DISABLED | |
| 10 | STOP_BC_INTERNAL_EXCEPTION | |
| 11 | STOP_BC_CONNECTION_TIMEOUT | |
| 12 | STOP_BC_INSTANCE_CONNECTION_INTERRUPTED | |
| 13 | STOP_BC_SIGNAL_CONNECTION_INTERRUPTED | |
| 14 | STOP_BC_DATA_CONNECTION_INTERRUPTED | |
| 15 | STOP_BC_SIGNAL_CONNECTION_CLOSED_ABNORMALLY | |
| 16 | STOP_BC_DATA_CONNECTION_CLOSED_ABNORMALLY | |
| 17 | STOP_BC_EXIT_SIGNAL | |
| 18 | STOP_BC_AUTHENTICATION_FAILURE | |
| 19 | STOP_BC_AWAIT_RECONNECTION_TIMEOUT | |
| 20 | STOP_BC_RECEIVER_REQUEST_CLOSE | Result of your own `STREAM_CLOSE_REQ` |
| 21–22 | STOP_BC_{CUSTOMER,AGENT}_DISCONNECTED | Contact Center Voice |
| 23 | STOP_BC_ADMIN_DISABLED_APP | |
| 24 | STOP_BC_KEEP_ALIVE_TIMEOUT | Three missed heartbeats |
| 25 | STOP_BC_MANUAL_API_TRIGGERED | Contact Center Voice |
| 26 | STOP_BC_STREAMING_NOT_SUPPORTED | |

**A published `@zoom/rtms` SDK build observed in the wild names value 5**
`STOP_BC_APP_DISABLED_BY_HOST` **instead of** `STOP_BC_HOST_DISABLED_APP` — the docs
page and this table use the docs' naming, but treat the *installed SDK's own exported
enum object* as the source of truth at runtime (`rtms.StopReason` in JS) rather than
hardcoding either string, since docs and shipped package can drift.

<a id="media-params"></a>
## Media parameter defaults

Two different "defaults" exist depending on which layer you're at — don't mix them up:

**Raw wire protocol** (what you get if you omit `media_params` entirely in the media
handshake): **L16 PCM, 16 kHz, mono**, delivered base64-encoded inside the JSON
message.

**`@zoom/rtms` SDK convenience layer** (`client.setAudioParams()` called with no
arguments, or omitted): a **different**, higher-fidelity opinionated default —
`RAW_AUDIO` content type, **Opus codec, 48 kHz, stereo**, `AUDIO_MULTI_STREAMS` (gives
you `userId` in the audio metadata), 20 ms frames / 960-sample frame size. Stereo is
**only** valid with the Opus codec — requesting stereo with L16/G.711/G.722 is invalid.

| Property | Wire-protocol default | Values |
|---|---|---|
| Sample rate | 16 kHz | 8 kHz (0), 16 kHz (1), 32 kHz (2), 48 kHz (3) |
| Codec | L16/PCM (1) | L16 (1), G.711 (2), G.722 (3), Opus (4) |
| Channels | Mono (1) | Mono (1), Stereo (2, Opus only) |
| Data option | Mixed (1) | Mixed (1), Multi-stream (2, adds per-user `userId`) |
| Video codec | — | JPG (5)/PNG (6) when fps ≤ 5, H.264 (7) when fps > 5 |
| Video resolution | — | SD (1), HD 720p (2), FHD 1080p (3), QHD (4) |

A live devforum thread (`audio-sample-rate-is-not-aligned-between-spec-and-real-life`)
reports the **enum ordinals for `AUDIO_SAMPLE_RATE` do not match the docs in
production for some accounts** — the reporter observed `0=16kHz, 1=32kHz, 2=48kHz`
with no `8kHz` option, versus the documented `0=8kHz, 1=16kHz, 2=32kHz, 3=48kHz`. Zoom
acknowledged and was investigating at time of writing with no public resolution yet.
**Do not hardcode the sample rate you requested — read whatever rate value the
handshake response / audio metadata actually reports back and resample defensively.**

<a id="sdk"></a>
## The `@zoom/rtms` SDK — Node and Python

```bash
npm install @zoom/rtms       # Node.js >= 22.0.0 (24 LTS recommended)
pip install rtms             # Python >= 3.10
```

Node.js (camelCase API):

```javascript
import rtms from "@zoom/rtms";

rtms.onWebhookEvent(({ event, payload }) => {
  if (event !== "meeting.rtms_started") return;

  const client = new rtms.Client();

  client.onAudioData((data, timestamp, metadata) => {
    console.log(`audio from ${metadata.userName}: ${data.length} bytes`);
  });

  client.onTranscriptData((data, timestamp, metadata) => {
    console.log(`${metadata.userName}: ${data.toString("utf8")}`);
  });

  client.onJoinConfirm((reason) => console.log("joined:", reason));

  client.join(payload);   // accepts meeting_uuid or session_id transparently
});
```

Python (**snake_case** decorators — verified against `zoom/rtms-quickstart-py`):

```python
import rtms
from dotenv import load_dotenv

load_dotenv()
clients = {}

@rtms.on_webhook_event
def handle_webhook(webhook):
    event = webhook.get("event")
    payload = webhook.get("payload", {})
    stream_id = payload.get("rtms_stream_id")

    if event == "meeting.rtms_stopped":
        client = clients.pop(stream_id, None)
        if client:
            client.leave()
        return
    if event != "meeting.rtms_started":
        return

    client = rtms.Client()
    clients[stream_id] = client

    @client.on_transcript_data
    def _(data, _size, timestamp, metadata):
        print(f'[transcript] ts={timestamp} {metadata.userName}: {data.decode()}')

    client.join(payload)

rtms.run()
```

Environment variables the SDK reads directly:

```bash
ZM_RTMS_CLIENT=your_client_id          # required
ZM_RTMS_SECRET=your_client_secret      # required
ZM_RTMS_PORT=8080                      # default 8080
ZM_RTMS_PATH=/webhook                  # default /
ZM_RTMS_LOG_LEVEL=info                 # error|warn|info|debug|trace
ZM_RTMS_LOG_FORMAT=progressive         # progressive|json
```

<a id="manual"></a>
## Manual WebSocket implementation (no SDK)

For non-Node/Python stacks, or full protocol control, implement the two-phase
handshake directly against `ws`/any WebSocket client — the [Step 1–5](#architecture)
sections above are the complete spec. Respond to `endpoint.url_validation` and every
`KEEP_ALIVE_REQ`; everything else is JSON message parsing keyed on `msg_type`.

<a id="march-2026"></a>
## March 2026 protocol additions

- **Zoom Contact Center Voice** support (product-specific event family,
  `STOP_BC_CUSTOMER_DISCONNECTED`/`STOP_BC_AGENT_DISCONNECTED`/`STOP_BC_MANUAL_API_TRIGGERED`
  stop reasons).
- **Transcript Language Identification control** — media handshake's transcript
  params gained `src_language` (fixed language ID) and `enable_lid` (boolean; default
  `true` = auto-switch languages, set `false` to lock to `src_language`).
- **Single individual video stream** — set video `data_opt` to
  `VIDEO_SINGLE_INDIVIDUAL_STREAM`, subscribe to the `PARTICIPANT_VIDEO_ON`/
  `PARTICIPANT_VIDEO_OFF` event types over `EVENT_SUBSCRIPTION` (msg_type 5), then send
  `VIDEO_SUBSCRIPTION_REQ` (28) with the chosen `user_id` — a new request replaces the
  previous selection, only one individual stream at a time.
- **Graceful client-initiated shutdown** — send `STREAM_CLOSE_REQ` (21) on the
  signaling socket, wait for `STREAM_CLOSE_RESP` (22), instead of just dropping the
  socket.
- **Media keep-alive tolerance raised to 65 seconds** (from 35s).

<a id="gotchas"></a>
## Gotchas

- **Respond to the webhook with HTTP 200 before processing, not after.** A slow
  handler makes Zoom retry, and the retry's `connectToRTMS()` call kicks out the
  connection your first handler already opened.
- **Only one connection per `rtms_stream_id`.** Guard against double-connect with an
  in-process map, not just webhook idempotency.
- **`STATUS_INVALID_SIGNATURE` (3) is almost always a string-format bug** — verify you
  used the right ID (`meeting_uuid` vs `session_id`) in the exact comma-joined order.
- **Screen share is msg_type 16, a separate stream from video (15)** — subscribing to
  video does not give you screen share; request the `4` bit in `media_type` too and
  handle it as its own callback.
- **Sample-rate enum ordinals may not match the docs** — read what's actually returned,
  don't trust the requested value blindly (see [Media parameter defaults](#media-params)).
- **RTMS costs credits per streamed meeting-minute** — gate which meetings you start
  RTMS on; it is not free at any volume.

<a id="docs"></a>
## Official docs

- RTMS overview — https://developers.zoom.us/docs/rtms/
- Data types (message types, status codes, stop reasons) — https://developers.zoom.us/docs/rtms/data-types/
- Media parameter definitions — https://developers.zoom.us/docs/rtms/media-parameter-definition/
- Event reference — https://developers.zoom.us/docs/rtms/event-reference/
- RTMS GA announcement — https://developers.zoom.us/changelog/rtms/june-25-2025/
- `@zoom/rtms` SDK — https://github.com/zoom/rtms · https://zoom.github.io/rtms/js/ · https://zoom.github.io/rtms/py/
- Mock server sample — https://github.com/zoom/rtms-mock-server-sample
- Transcribe VSDK sessions with RTMS — https://developers.zoom.us/blog/transcribe-vsdk-session-with-rtms/
- Native WebSockets blog walkthrough — https://developers.zoom.us/blog/realtime-mediastreams-websockets/
