# Raw media capture — privilege, callbacks, and the FFmpeg muxing pipeline

Getting raw PCM/I420 out of the SDK is three separate problems stacked on top of each
other: (1) proving you're *allowed* to record, (2) receiving frames through callbacks
that hand you borrowed memory on someone else's thread, and (3) reassembling
independent, unsynced per-participant streams into one coherent timeline. Get the
privilege step wrong and nothing fires; get the sync step wrong and you ship
lip-synced-looking output that silently drifts over a 40-minute call.

## Contents
- [The privilege dance — two paths](#privilege)
- [Local recording token vs. host-granted privilege](#recording-token)
- [Audio raw data](#audio)
- [Video raw data](#video)
- [The no-sync problem](#no-sync)
- [Padding and muxing with FFmpeg](#ffmpeg)
- [Writing to S3-compatible storage](#s3)
- [Gotchas](#gotchas)
- [Official docs](#docs)

<a id="privilege"></a>
## The privilege dance — two paths

Raw data does not start flowing the moment you join. You must first win recording
privilege, and there are two distinct routes depending on how the bot is authorized:

**Path A — already privileged** (host, co-host, or you passed a valid
`app_privilege_token`/local-recording token, or the account has "allow this app to
record" enabled): call `CanStartRawRecording()` and go straight to
`StartRawRecording()`. This is what both official samples actually do:

```cpp
// zoom/meetingsdk-headless-linux-sample — src/Zoom.cpp, Zoom::startRawRecording()
auto recCtl = m_meetingService->GetMeetingRecordingController();
auto err = recCtl->StartRawRecording();   // preceded by a CanStartRawRecording() check
if (hasError(err, "start raw recording")) return err;
```

```cpp
// zoom/meetingsdk-linux-raw-recording-sample — demo/meeting_sdk_demo.cpp
SDKError err2 = m_pMeetingService->GetMeetingRecordingController()->CanStartRawRecording();
if (err2 == SDKERR_SUCCESS) {
    SDKError err1 = m_pRecordController->StartRawRecording();
    // ... subscribe to raw helpers only after this succeeds
} else {
    // "Cannot start raw recording: no permissions yet, need host, co-host, or recording privilege"
}
```

**Path B — plain participant, no pre-granted privilege**: call
`IMeetingRecordingController::RequestLocalRecordingPrivilege()` **after** you're fully
`MEETING_STATUS_INMEETING** (calling earlier throws a wrong-usage error). This prompts
the **host** with a permission popup — it is never shown to non-host participants, and
never appears at all if local recording is disabled at the account level. Wire the
result through `IMeetingRecordingCtrlEvent`, the same listener interface both samples
register:

```cpp
// events/MeetingRecordingCtrlEvent.h (real interface, from the raw-recording sample)
class MeetingRecordingCtrlEventListener : public IMeetingRecordingCtrlEvent {
    void (*onIsGivenRecordingPermission_)();
public:
    virtual void onRecordPrivilegeChanged(bool bCanRec);                       // host granted/revoked
    virtual void onLocalRecordingPrivilegeRequestStatus(RequestLocalRecordingStatus status); // your request's outcome
    // ... onCloudRecordingStatus, onLocalRecordingPrivilegeRequested, etc.
};

void MeetingRecordingCtrlEventListener::onRecordPrivilegeChanged(bool bCanRec) {
    if (bCanRec && onIsGivenRecordingPermission_) onIsGivenRecordingPermission_();
    // -> call CheckAndStartRawRecording() here, which itself calls
    //    CanStartRawRecording() -> StartRawRecording() -> subscribe helpers
}
```

In short: **`RequestLocalRecordingPrivilege` gets you into Path A** — it doesn't
bypass `CanStartRawRecording`/`StartRawRecording`, it's what makes them start
succeeding for a bot that didn't already have privilege.

<a id="recording-token"></a>
## Local recording token vs. host-granted privilege

A fourth, separate token (don't confuse with ZAK/OBF — see `auth-obf-zak-oauth.md`)
can pre-grant recording privilege without any host interaction at join time:

- `app_privilege_token` (native `JoinParam4WithoutLogin.app_privilege_token`) / a
  "local recording token" / "join token for local recording" in community write-ups —
  a **meeting-scoped, short-lived** credential (community engineering references cite
  ~120 seconds) obtained via the Zoom API after the host has authorized your OAuth app
  for recording.
- Setting this at join time means `CanStartRawRecording()` succeeds immediately —
  Path A — with no popup shown to the host at all.
- This still requires the **account-level "allow this app to record"** (or equivalent
  local-recording) setting to be enabled — with it off, neither path works, and
  `StartRawRecording()` on a locked-down enterprise host simply never fires, with no
  loud error to point at. Treat a silently-stuck raw-recording start as an account
  policy problem first, a code problem second.
- Zoom announces/emails a recording notice to meeting participants regardless of which
  path grants privilege — that disclosure is platform policy, not something your bot
  can or should suppress.

<a id="audio"></a>
## Audio raw data

Subscribe only after `StartRawRecording()` succeeds and (if you need mixed
in-meeting audio semantics) after `JoinVoip()`:

```cpp
// Real delegate, zoom/meetingsdk-linux-raw-recording-sample — demo/ZoomSDKAudioRawData.h
class ZoomSDKAudioRawData : public IZoomSDKAudioRawDataDelegate {
public:
    virtual void onMixedAudioRawDataReceived(AudioRawData* data_);
    virtual void onOneWayAudioRawDataReceived(AudioRawData* data_, uint32_t node_id);
    virtual void onShareAudioRawDataReceived(AudioRawData* data_, uint32_t user_id);
    virtual void onOneWayInterpreterAudioRawDataReceived(AudioRawData* data_, const zchar_t* pLanguageName);
};
```

```cpp
// demo/ZoomSDKAudioRawData.cpp — the actual write-out pattern
void ZoomSDKAudioRawData::onMixedAudioRawDataReceived(AudioRawData* audioRawData) {
    std::ofstream pcmFile("audio.pcm", std::ios::out | std::ios::binary | std::ios::app);
    pcmFile.write((char*)audioRawData->GetBuffer(), audioRawData->GetBufferLen());
    pcmFile.close();
}
```

Subscribe from the meeting side with:

```cpp
audioHelper = GetAudioRawdataHelper();
audioHelper->subscribe(audio_source);   // audio_source implements IZoomSDKAudioRawDataDelegate
```

- **`onMixedAudioRawDataReceived`** — one combined stream, already mixed server-side.
  Use this if you just need "what a human in the room would hear."
- **`onOneWayAudioRawDataReceived(data, node_id)`** — per-participant, keyed by
  `node_id`. Use this if you need diarization or per-speaker processing; it is the
  stream type that creates the [no-sync problem](#no-sync) below.
- Format: **PCM, 16-bit little-endian**, mono. Sample rate is exposed at runtime via
  `AudioRawData::GetSampleRate()` — **do not hardcode a rate.** The SDK's raw audio is
  commonly 32 kHz in practice (distinct from RTMS's separate default — see
  `rtms-websocket-streaming.md`), but read `GetSampleRate()`/`GetBuffer()`/
  `GetBufferLen()` off the object every callback rather than assume, since Zoom has
  changed default rates across SDK versions and a hardcoded FFmpeg `-ar` that's wrong
  produces audio that "plays" but is pitch-shifted/time-warped.
- **Copy the buffer before returning from the callback.** `AudioRawData*` is owned by
  the SDK and reused/freed after the callback returns — write it out (or memcpy into
  your own ring buffer) synchronously; do not queue the pointer for later processing.

<a id="video"></a>
## Video raw data

```cpp
// demo/ZoomSDKRenderer.h — real interface
class ZoomSDKRenderer : public IZoomSDKRendererDelegate {
public:
    virtual void onRawDataFrameReceived(YUVRawDataI420* data);
    virtual void onRawDataStatusChanged(RawDataStatus status);
    virtual void onRendererBeDestroyed();
};
```

```cpp
// demo/ZoomSDKRenderer.cpp — real I420 plane extraction
void ZoomSDKRenderer::onRawDataFrameReceived(YUVRawDataI420* data) {
    size_t ySize  = data->GetStreamWidth() * data->GetStreamHeight();
    size_t uvSize = ySize / 4;

    outputFile.write(data->GetYBuffer(), ySize);
    outputFile.write(data->GetUBuffer(), uvSize);
    outputFile.write(data->GetVBuffer(), uvSize);
}
```

Subscribe per-participant, and set resolution **before** subscribing:

```cpp
createRenderer(&videoHelper, renderDelegate);
videoHelper->setRawDataResolution(ZoomSDKResolution_720P);
videoHelper->subscribe(participantUserId, RAW_DATA_TYPE_VIDEO);
```

- Format is **I420** (planar YUV 4:2:0) — one full-resolution Y (luma) plane followed
  by two quarter-resolution U/V (chroma) planes, exactly the layout FFmpeg calls
  `yuv420p`.
- `GetStreamWidth()`/`GetStreamHeight()` can change between callbacks (a participant
  resizing their tile, or a resolution renegotiation) — check them every frame rather
  than caching from the first one, or your FFmpeg `-s WxH` will desync from the actual
  byte layout mid-stream.

<a id="no-sync"></a>
## The no-sync problem

This is the trap the whole reference exists to prevent: **per-participant audio and
video streams start and stop independently as people join/leave/mute, and the SDK
gives you no shared wall-clock timestamp across them.** You cannot simply concatenate
buffers as they arrive — a participant who joined 90 seconds late produces a shorter
raw file that, naively concatenated, plays back **out of sync with everyone else from
the moment they joined onward.**

The fix is to timestamp on arrival against your own monotonic clock, then pad:

```cpp
// Pseudocode — do this in your delegate, not after the fact
void onOneWayAudioRawDataReceived(AudioRawData* data, uint32_t node_id) {
    auto now = std::chrono::steady_clock::now();
    if (!streamStart.count(node_id)) {
        streamStart[node_id] = now;   // first packet for this participant
        // write (now - sessionStart) worth of silence to this participant's
        // file BEFORE writing the first real buffer, so every participant's
        // file is aligned to the same t=0
    }
    writeToParticipantFile(node_id, data->GetBuffer(), data->GetBufferLen());
}
```

Apply the same principle to video: pad with black I420 frames (a zeroed Y plane, and
U/V planes filled with `0x80` — mid-gray in YUV, not `0x00`, which renders as
saturated green when interpreted as YUV) for any gap where a participant's video was
off, unsubscribed, or not yet joined.

<a id="ffmpeg"></a>
## Padding and muxing with FFmpeg

Once each participant's PCM and I420 files are wall-clock-aligned (padded to a common
`t=0`), muxing is a straight raw-format mux — no re-encoding logic needed for the
alignment step itself:

```bash
# Single mixed-audio file -> compressed output, sample rate read from GetSampleRate() at runtime
ffmpeg -f s16le -ar 32000 -ac 1 -i mixed_audio.pcm \
       -c:a aac -b:a 128k \
       meeting_audio.m4a

# Raw I420 video (dimensions must match what GetStreamWidth/Height reported) -> H.264
ffmpeg -f rawvideo -pix_fmt yuv420p -s 1280x720 -r 30 -i participant_1.yuv \
       -c:v libx264 -preset veryfast -crf 20 \
       participant_1.mp4

# Combine one participant's aligned audio + video into a single timeline
ffmpeg -i participant_1_audio.pcm -i participant_1.mp4 \
       -f s16le -ar 32000 -ac 1 \
       -c:v copy -c:a aac -shortest \
       participant_1_final.mp4
```

For a gallery-style composite of multiple padded per-participant video streams, use
`xstack`/`hstack`/`vstack` (or `overlay` for picture-in-picture) once every input is
the same padded duration — this only produces a correctly synced grid if the padding
step above was done correctly per stream:

```bash
ffmpeg -i p1_padded.yuv -i p2_padded.yuv -i p3_padded.yuv -i p4_padded.yuv \
  -filter_complex "[0:v][1:v][2:v][3:v]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[v]" \
  -map "[v]" -c:v libx264 -preset veryfast gallery.mp4
```

Prefer **muxing from files after the meeting ends** for a first implementation —
piping raw buffers into a long-lived `ffmpeg` process over a named pipe/stdin works for
true live output, but adds backpressure and process-lifecycle complexity (what happens
to the pipe when a participant's stream stops mid-meeting) that isn't worth taking on
until file-based muxing is solid.

<a id="s3"></a>
## Writing to S3-compatible storage

Upload the muxed output (not the raw PCM/YUV — those are large and worthless without
the SDK's own decode context) once FFmpeg exits cleanly:

```bash
# AWS CLI (works unmodified against any S3-compatible endpoint via --endpoint-url)
aws s3 cp meeting_final.mp4 "s3://your-bucket/meetings/${MEETING_UUID}/recording.mp4" \
  --endpoint-url "$S3_ENDPOINT" \
  --storage-class STANDARD
```

```python
# boto3, explicit endpoint for non-AWS S3-compatible backends (MinIO, R2, etc.)
import boto3

s3 = boto3.client("s3", endpoint_url=os.environ["S3_ENDPOINT"])
s3.upload_file("meeting_final.mp4", "your-bucket", f"meetings/{meeting_uuid}/recording.mp4")
```

Clean up local PCM/YUV/muxed files after a confirmed-successful upload — raw I420 at
720p30 runs well over 100 MB/minute per participant, and a crashed bot that never
cleans up will fill container-local disk within a single long meeting.

<a id="gotchas"></a>
## Gotchas

- **Buffer lifetime**: `AudioRawData*`/`YUVRawDataI420*` are borrowed pointers valid
  only for the duration of the callback — copy synchronously, never store the pointer.
- **Never assume sample rate/resolution** — read `GetSampleRate()`,
  `GetStreamWidth()`/`GetStreamHeight()` every callback.
- **Silent `StartRawRecording()` failure** on a locked-down enterprise host is an
  account-policy problem (local recording disabled, app not allow-listed), not a code
  bug — check `CanStartRawRecording()`'s return before assuming your subscribe logic
  is broken.
- **Black-frame padding must use `0x80` for U/V**, not `0x00` — zeroed chroma in YUV
  renders as bright green, not black.
- **Don't pipe raw buffers straight to a long-lived ffmpeg process** until file-based
  muxing works end to end — start simple.

<a id="docs"></a>
## Official docs

- Raw data overview (Linux) — https://developers.zoom.us/docs/meeting-sdk/linux/add-features/raw-data/
- Linux raw-recording sample — https://github.com/zoom/meetingsdk-linux-raw-recording-sample
- Headless Linux sample (raw_record delegates) — https://github.com/zoom/meetingsdk-headless-linux-sample
- FFmpeg raw video/audio muxing reference — https://ffmpeg.org/ffmpeg-formats.html#rawvideo
