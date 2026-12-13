# REST API: transcripts & recordings (the no-bot path)

The Meet **REST API** (GA, `https://meet.googleapis.com/v2/`) never joins the call.
You read the artifacts Meet produced and stored in the **organizer's Drive**. This is
the path for notetakers, compliance archives, and post-hoc summarization.

## Contents
- [Data model: spaces vs conferenceRecords vs artifacts](#data-model)
- [The create → wait → fetch flow](#flow)
- [Fetching the transcript (Docs) and recording (Drive)](#fetch-artifacts)
- [Transcript entries: the structured lines](#entries)
- [Push, don't poll: Workspace Events + Pub/Sub](#events)
- [Permissions, expiry, and gotchas](#gotchas)
- [Official docs](#docs)

<a id="data-model"></a>
## Data model: spaces vs conferenceRecords vs artifacts

- **`spaces/{spaceId}`** — a *durable* meeting space (the thing behind a
  `meet.google.com/abc-defg-hij` link). Reusable; one space hosts many meetings.
- **`conferenceRecords/{recordId}`** — one *actual meeting instance* in a space. It
  materializes only **after** that meeting ends. Filter these by the parent space.
- **Artifacts** hang off a conference record:
  - `conferenceRecords/*/recordings/*` — the **MP4** (`driveDestination`).
  - `conferenceRecords/*/transcripts/*` — the **Google Doc** (`docsDestination`).
  - `conferenceRecords/*/transcripts/*/entries/*` — structured speaker lines.
  - `conferenceRecords/*/participants/*` (+ `.../participantSessions/*`) — who
    attended and when.

The key mental shift: **the Meet API returns *pointers* to Drive/Docs, not the file
bytes.** Downloading is a second call to the Drive or Docs API.

<a id="flow"></a>
## The create → wait → fetch flow

### 1. Get a conference to inspect

Create a space directly:

```bash
curl -s -X POST \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  https://meet.googleapis.com/v2/spaces \
  -d '{}'
# → { "name": "spaces/AbCdEfG", "meetingUri": "https://meet.google.com/abc-defg-hij",
#     "meetingCode": "abc-defg-hij", "config": { ... } }
```

Or generate the Meet link implicitly by creating a **Calendar event** with
`conferenceData` (`createRequest.conferenceSolutionKey.type = "hangoutsMeet"`), then
resolve the space from the event's `hangoutLink`/`entryPoints`. Calendar is the
low-friction way to schedule a meeting that *humans* will join while your backend only
watches for the artifacts afterward.

### 2. Wait, then find the record

A `conferenceRecord` exists only after the meeting ends. List records for the space,
newest first:

```bash
curl -s -G \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  https://meet.googleapis.com/v2/conferenceRecords \
  --data-urlencode 'filter=space.name="spaces/AbCdEfG"'
# → { "conferenceRecords": [ { "name": "conferenceRecords/xyz",
#       "startTime": "...", "endTime": "2026-07-17T18:03:11Z", "space": "spaces/AbCdEfG" } ] }
```

`endTime` present ⇒ the meeting is over and artifacts are being generated. Poll with
backoff, or (better) use Workspace Events (below).

### 3. List the artifacts

```bash
REC=conferenceRecords/xyz
# Recording → Drive MP4
curl -s -H "Authorization: Bearer $ACCESS_TOKEN" \
  https://meet.googleapis.com/v2/$REC/recordings
# → { "recordings": [ { "name": ".../recordings/1", "state": "FILE_GENERATED",
#       "driveDestination": { "file": "1AbCdEfDriveFileId", "exportUri": "https://drive.google.com/file/d/1AbCd.../view" },
#       "startTime": "...", "endTime": "..." } ] }

# Transcript → Google Doc
curl -s -H "Authorization: Bearer $ACCESS_TOKEN" \
  https://meet.googleapis.com/v2/$REC/transcripts
# → { "transcripts": [ { "name": ".../transcripts/1", "state": "FILE_GENERATED",
#       "docsDestination": { "document": "1XyZDocsId", "exportUri": "https://docs.google.com/document/d/1XyZ.../edit" } } ] }
```

`state` walks `STARTED → ENDED → FILE_GENERATED`. Only act on **`FILE_GENERATED`** —
before that the `driveDestination.file`/`docsDestination.document` id may be absent.

<a id="fetch-artifacts"></a>
## Fetching the transcript (Docs) and recording (Drive)

The ids above are **Drive file ids** and **Docs document ids**. Download with the
respective API using **`drive.readonly`** (or `drive.meet.readonly`).

```bash
# Recording MP4 bytes (Drive API, alt=media)
curl -s -L -o meeting.mp4 \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  "https://www.googleapis.com/drive/v3/files/1AbCdEfDriveFileId?alt=media"

# Transcript as plain text (Drive export of the Google Doc)
curl -s -o transcript.txt \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  "https://www.googleapis.com/drive/v3/files/1XyZDocsId/export?mimeType=text/plain"
```

Python, using the official client libraries (`google-api-python-client`):

```python
from googleapiclient.discovery import build

meet = build("meet", "v2", credentials=creds)          # meetings.space.readonly
drive = build("drive", "v3", credentials=creds)        # drive.readonly

record = "conferenceRecords/xyz"
tr = meet.conferenceRecords().transcripts().list(parent=record).execute()
doc_id = tr["transcripts"][0]["docsDestination"]["document"]

data = drive.files().export(fileId=doc_id, mimeType="text/plain").execute()
open("transcript.txt", "wb").write(data)
```

Prefer parsing structured **entries** (next section) over scraping the exported Doc —
the Doc is human-formatted and brittle to parse.

<a id="entries"></a>
## Transcript entries: the structured lines

`transcripts.entries` is the machine-readable transcript: one entry per contiguous
utterance, already speaker-attributed.

```bash
curl -s -H "Authorization: Bearer $ACCESS_TOKEN" \
  "https://meet.googleapis.com/v2/$REC/transcripts/1/entries?pageSize=100"
# → { "transcriptEntries": [ {
#       "name": ".../entries/1",
#       "participant": "conferenceRecords/xyz/participants/p1",
#       "text": "Let's start with the roadmap.",
#       "languageCode": "en-US",
#       "startTime": "2026-07-17T18:00:04Z", "endTime": "2026-07-17T18:00:07Z" } ],
#     "nextPageToken": "..." }
```

Join `participant` against `conferenceRecords/*/participants/*` (which carries
`signedinUser.displayName`, `anonymousUser`, or `phoneUser`) to turn ids into names.
This is what you feed an LLM for summaries/action items — it's already diarized.

<a id="events"></a>
## Push, don't poll: Workspace Events + Pub/Sub

Tight `conferenceRecords.list` loops waste quota and add latency. Subscribe with the
**Google Workspace Events API** (`workspaceevents.googleapis.com`, v1) and get a
**Cloud Pub/Sub** message the moment an artifact is ready.

Verified Meet event types (CloudEvents `google.workspace.meet.RESOURCE.VERSION.ACTION`):

| Resource | Event types |
|---|---|
| Conference | `google.workspace.meet.conference.v2.started`, `.ended` |
| Participant | `google.workspace.meet.participant.v2.joined`, `.left` |
| Recording | `google.workspace.meet.recording.v2.started`, `.ended`, `.fileGenerated` |
| Transcript | `google.workspace.meet.transcript.v2.started`, `.ended`, `.fileGenerated` |
| Smart notes | `google.workspace.meet.smartNote.v2.started`, `.ended`, `.fileGenerated` |

Wiring:

```bash
# 1. Create a Pub/Sub topic + subscription, grant Meet's service agent Publisher on it.
gcloud pubsub topics create meet-events
gcloud pubsub subscriptions create meet-events-sub --topic=meet-events
gcloud pubsub topics add-iam-policy-binding meet-events \
  --member="serviceAccount:meet-api-event-push@system.gserviceaccount.com" \
  --role="roles/pubsub.publisher"     # confirm the exact service agent in the console

# 2. Create the subscription (targetResource = a space; wildcards for a whole domain
#    need admin scopes). Body sketch:
cat > sub.json <<'JSON'
{
  "targetResource": "//meet.googleapis.com/spaces/AbCdEfG",
  "eventTypes": [
    "google.workspace.meet.transcript.v2.fileGenerated",
    "google.workspace.meet.recording.v2.fileGenerated",
    "google.workspace.meet.conference.v2.ended"
  ],
  "notificationEndpoint": { "pubsubTopic": "projects/PROJECT_ID/topics/meet-events" },
  "payloadOptions": { "includeResource": true }
}
JSON
curl -s -X POST \
  -H "Authorization: Bearer $ACCESS_TOKEN" -H "Content-Type: application/json" \
  https://workspaceevents.googleapis.com/v1/subscriptions -d @sub.json
```

Each delivered Pub/Sub message carries the CloudEvent; on
`transcript.v2.fileGenerated` read `data`/re-`get` the transcript and jump straight to
the download step. Subscriptions **expire** (reap/renew them) — treat renewal as a
cron job. The subscribing principal needs the same Meet scope that can read the target
resource (`meetings.space.readonly` for reading a space's records).

<a id="gotchas"></a>
## Permissions, expiry, and gotchas

- **Artifacts are opt-in.** Recording and transcription are **off by default**. Either
  a participant enables them in-call, or you pre-configure the space with
  `meetings.space.settings` auto-artifact configuration **before** the meeting. No
  toggle → no `conferenceRecords/*/transcripts` ever appears.
- **`transcripts.entries` are deleted 30 days** after the conference ends. Recordings
  live in Drive under the org's normal retention. Archive entries promptly.
- **Only owner/participants can read artifacts.** The token's user must be the space
  owner or a participant (or impersonate one via domain-wide delegation). A random
  service account sees nothing.
- **Meet scope returns ids, not bytes.** Always pair with **`drive.readonly`** to
  download; `drive.meet.readonly` is the narrower, review-friendlier alternative.
- **Latency is minutes, not seconds.** `FILE_GENERATED` can lag the meeting end by
  minutes for long recordings. If you need in-call data, that's the Media API, not
  this path.
- **Pagination everywhere.** `conferenceRecords`, `transcripts`, and `entries` all
  page — always follow `nextPageToken`.

<a id="docs"></a>
## Official docs

- REST overview — https://developers.google.com/workspace/meet/api/guides/overview
- Work with artifacts — https://developers.google.com/workspace/meet/api/guides/artifacts
- `conferenceRecords.transcripts` — https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts
- `conferenceRecords.transcripts.entries` — https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries
- `conferenceRecords.recordings` — https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.recordings
- Subscribe to Meet events — https://developers.google.com/workspace/meet/api/guides/events-overview
- Workspace Events (Meet) — https://developers.google.com/workspace/events/guides/events-meet
- Events tutorial (Python) — https://developers.google.com/workspace/meet/api/guides/tutorial-events-python
