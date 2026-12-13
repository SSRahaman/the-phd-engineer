# SDP signaling, DTLS-SRTP, and codecs

The Meet Media API accepts a **single SDP offer** and returns an **SDP answer** via
`spaces.connectActiveConference`. The offer must be exactly what the SFU expects or the
call is rejected. This reference is the wire detail behind the client architecture in
`meet-media-api-webrtc.md`.

## Contents
- [The offer/answer contract](#contract)
- [Media descriptions: exactly 3 audio, 1–3 video](#m-lines)
- [Directionality: recvonly vs sendrecv](#direction)
- [DTLS setup roles (a=setup)](#dtls)
- [Codecs: Opus + VP8/VP9/AV1](#codecs)
- [Required RTP header extensions](#extensions)
- [Data channels in SDP](#datachannels)
- [Annotated offer skeleton](#skeleton)
- [Debugging rejected offers](#debug)
- [Official docs](#docs)

<a id="contract"></a>
## The offer/answer contract

- Transport for signaling is **HTTPS**, not a WebSocket. You `POST` `{"offer": <SDP>}`
  and synchronously receive `{"answer": <SDP>, "traceId": <string>}`.
- SDP follows **RFC 8866** (SDP) and **RFC 8829** (JSEP). Generate it with a real
  WebRTC stack (`RTCPeerConnection.createOffer()`), then adjust — do not string-build
  SDP by hand for production.
- You are the **offerer** and the **DTLS client**. Google's SFU is the answerer and
  DTLS server.
- Media is **SRTP** (RFC 3711), keyed by the **DTLS** handshake (DTLS-SRTP). Connectivity
  is established with **ICE** (the SFU returns its candidates in the answer; you put
  yours in the offer — no separate trickle exchange).

<a id="m-lines"></a>
## Media descriptions: exactly 3 audio, 1–3 video

The **cap is a hard contract**, not a suggestion:

- **Audio:** offer **exactly 3** receive-only audio `m=` sections (3 audio
  transceivers). Not 1, not 4 — three.
- **Video:** offer **1 to 3** receive-only video `m=` sections.

Each `m=` line is a *virtual stream slot* the SFU fills with the currently relevant
participant. Getting the count wrong is the most common rejection.

<a id="direction"></a>
## Directionality: recvonly vs sendrecv

Set direction per media section:

- **`a=recvonly`** — ingest media without publishing. This is the norm for a
  transcription/analytics client: you appear in the SFU's forwarding graph as a
  consumer only.
- **`a=sendrecv`** — only if you also intend to *inject* audio/video (e.g., an agent
  that speaks). Then you must actually produce conformant encoded media.
- Avoid `a=sendonly`/`a=inactive` for these slots — you're here to receive.

A receive-only client that accidentally emits `sendrecv` with no track can negotiate a
sending direction it never fills, confusing bandwidth estimation. Match direction to
intent.

<a id="dtls"></a>
## DTLS setup roles (a=setup)

The **`a=setup`** attribute decides who drives the DTLS handshake:

- In your **offer**, use **`a=setup:actpass`** (the JSEP-mandated value for an initial
  offer — "I can be active or passive"). Some hand-tuned clients force
  **`a=setup:active`** to assert the client role outright.
- The SFU's **answer** resolves this to **`a=setup:passive`** — the server is the DTLS
  server. Net result: **your client is the DTLS client and initiates** the handshake.
- Also present: **`a=fingerprint:sha-256 …`** (your certificate fingerprint, binding
  DTLS to SDP) and ICE `a=ice-ufrag`/`a=ice-pwd`. A mismatched or missing fingerprint
  fails the handshake silently — the connection just never comes up.

```
a=setup:actpass        # offer (you) — resolves to 'active' after the answer
a=fingerprint:sha-256 AB:CD:EF:...:99
a=ice-ufrag:8hhY
a=ice-pwd:asd88fgpdd777uzjYhag...
```

<a id="codecs"></a>
## Codecs: Opus + VP8/VP9/AV1

Your **decoder must support all** of these — the SFU may forward any of them:

| Media | Codec(s) | Notes |
|---|---|---|
| Audio | **Opus** | The sole audio codec. Advertise it in every audio `m=` line. |
| Video | **VP8** (Profile 0), **VP9** (Profile 0), **AV1** (Main profile) | All three are required in the offer; the SFU picks per stream. |

Verified video **decode requirements** (your decoder must handle the full range):

- **Resolution:** from **≤128×128** up to **≥2880×1800**.
- **Frame rate:** from **≤1 FPS** up to **≥30 FPS**.
- Must handle **temporal scalability, spatial scalability, or both** (SVC layers).
- Must handle **odd resolutions** (width/height not a multiple of 2).

In the WebRTC native stack these decoders are **libvpx** (VP8/VP9) and **dav1d** (AV1).
The docs mandate the *codecs*, not the *libraries* — so if you build a non-reference
client, you own providing conformant VP8/VP9/AV1 + Opus decoders; the libvpx/dav1d
mapping is just what the reference C++ client inherits from libwebrtc.

<a id="extensions"></a>
## Required RTP header extensions

The offer must advertise the header extensions Meet's congestion control relies on
(verified from the get-started guide):

- **Absolute Send Time** — `http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time`
- **Transport-Wide Congestion Control** —
  `http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01`

```
a=extmap:2 http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time
a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01
```

Omitting these degrades or breaks bandwidth estimation and can cause the SFU to reject
or throttle the session. (Re-verify the exact extension list against the current
get-started page — preview surfaces change.)

<a id="datachannels"></a>
## Data channels in SDP

The control/metadata data channels (`session-control`, `media-stats`, `participants`,
`media-entries`, `video-assignment`) are negotiated as an **SCTP-over-DTLS**
application media section. **All channels must be `ordered`.**

```
m=application 9 UDP/DTLS/SCTP webrtc-datachannel
c=IN IP4 0.0.0.0
a=sctp-port:5000
a=max-message-size:262144
a=setup:actpass
a=mid:data
```

Your WebRTC stack creates the channels (`pc.createDataChannel("session-control",
{ordered:true})`, etc.) before `createOffer()` so they appear in the SDP.

<a id="skeleton"></a>
## Annotated offer skeleton

Illustrative (elided) shape of a receive-only offer — 3 audio + 1 video + data:

```
v=0
o=- 469... 2 IN IP4 127.0.0.1
s=-
t=0 0
a=group:BUNDLE audio0 audio1 audio2 video0 data
a=msid-semantic: WMS
# --- audio slot 0 (repeat identically for audio1, audio2) ---
m=audio 9 UDP/TLS/RTP/SAVPF 111
c=IN IP4 0.0.0.0
a=rtcp-mux
a=recvonly
a=mid:audio0
a=rtpmap:111 opus/48000/2
a=fmtp:111 minptime=10;useinbandfec=1
a=setup:actpass
a=fingerprint:sha-256 AB:CD:...:99
a=ice-ufrag:8hhY
a=ice-pwd:asd88fgpdd777uzjYhag
a=extmap:2 http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time
a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01
# --- video slot 0 (up to 3 total) ---
m=video 9 UDP/TLS/RTP/SAVPF 96 98 100
c=IN IP4 0.0.0.0
a=rtcp-mux
a=recvonly
a=mid:video0
a=rtpmap:96 VP8/90000
a=rtpmap:98 VP9/90000
a=fmtp:98 profile-id=0
a=rtpmap:100 AV1/90000
a=setup:actpass
a=fingerprint:sha-256 AB:CD:...:99
# --- data channels (SCTP/DTLS) ---
m=application 9 UDP/DTLS/SCTP webrtc-datachannel
a=sctp-port:5000
a=setup:actpass
a=mid:data
```

Payload-type numbers (96/98/100/111) are examples — let your WebRTC stack assign them;
what matters is that **Opus + VP8 + VP9 + AV1** are all present, direction is
**`recvonly`**, there are **exactly 3 audio** and **1–3 video** sections, and the
header extensions + fingerprint are set.

<a id="debug"></a>
## Debugging rejected offers

- **HTTP 400 from `connectActiveConference`** → almost always malformed SDP or wrong
  `m=` counts. Re-check exactly-3-audio / 1–3-video and that every codec is present.
- **DTLS never completes** → fingerprint mismatch or an `a=setup` role conflict. Confirm
  offer is `actpass`/`active` and the answer came back `passive`.
- **403 / connection refused** → an OAuth scope or **Developer Preview enrollment**
  problem (project, principal, or a participant not enrolled), not SDP. See
  `oauth-scopes-and-enrollment.md`.
- **Media negotiates but no frames** → check `media-stats` heartbeat and that you opened
  `video-assignment` and sent canvases (`meet-media-api-webrtc.md`).
- Save the **`traceId`** from every answer/response — it's the handle Google support
  keys on.

<a id="docs"></a>
## Official docs

- Concepts (SDP, DTLS-SRTP, ICE) — https://developers.google.com/workspace/meet/media-api/guides/concepts
- Virtual streams (m-line counts) — https://developers.google.com/workspace/meet/media-api/guides/virtual-streams
- Video codec requirements — https://developers.google.com/workspace/meet/media-api/guides/codecs
- Get started (scopes, rate limit, header extensions) — https://developers.google.com/workspace/meet/media-api/guides/get-started
- `spaces.connectActiveConference` — https://developers.google.com/workspace/meet/media-api/reference/rest/connectActiveConference
- Troubleshoot — https://developers.google.com/workspace/meet/media-api/guides/troubleshoot
- RFC 8866 (SDP), RFC 8829 (JSEP), RFC 3711 (SRTP) — https://www.rfc-editor.org/rfc/rfc8866 · https://www.rfc-editor.org/rfc/rfc8829 · https://www.rfc-editor.org/rfc/rfc3711
