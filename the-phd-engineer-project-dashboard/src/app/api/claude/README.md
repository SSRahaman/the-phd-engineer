# /api/claude — Claude Code sessions, synced from devices

Claude Code keeps each conversation as a JSONL transcript on the machine it runs on. The device
agent (`phd`, and the hooks it installs) uploads that file as it grows, so the same session can
be read on any device.

| route | who calls it |
|---|---|
| `POST sync` | the agent — the next piece of a transcript (`offset` + whole lines) |
| `PUT files` | the agent — the machine's `.claude` memory files and skill list |
| `GET sessions` | the Sessions page, `phd_list_sessions`, and `phd sessions` with `ids=` (only these, for their names and stars). `starred=1` reads the starred ones by their ids, so an old one is found too |
| `GET sessions/{id}` | one session + its latest turns |
| `GET sessions/{id}/turns?after=` | a live reader, paging forward |
| `GET sessions/{id}/raw` | the transcript as sent (download) |
| `PATCH sessions/{id}` | name / star it · `DELETE` drops the synced copy (its owner or a workspace owner only) |

The logic lives in `src/lib/claude/` (`transcript.ts` parses, `sync.ts` stores, `sessions.ts`
reads). The upload is idempotent and resumable: a piece that does not start where the stored copy
ends gets `409 { expectedOffset }` and the agent continues from there.

Who may write a session (`sync.ts`, `continueAs`):

- A session belongs to the person whose device first sent it (`userId`). Only that person's
  devices may continue it; anyone else gets `403` with a sentence saying why.
- A session sent before sign-in was switched on (`userId` null) is ADOPTED by the person who now
  owns one of the devices that sent it, or by a workspace owner — so switching sign-in on never
  strands a session.
- "One of the devices that sent it" means the same registration: the row records when each
  device id first sent the session (`deviceSince`), and a device registered after that — an id
  removed and registered again, by anyone — does not count. (Not the session's last upload: that
  moves with every sync from another machine.)
- A session whose sending devices are all gone (removed, or re-registered since) can be taken on
  only by a workspace owner when sign-in is on. That holds whether its owner is unknown (an older
  row) or nobody (sent before sign-in).
- `DELETE` leaves a hold on the id for 30 days (`claudeClaims`): the owner's devices may upload it
  again, nobody else's. A `DELETE` of an id that has no row yet is a `404` that deletes nothing —
  its first piece may be on its way in.
- `POST /api/agent/prompt` holds a new session id the same way for the person who asked, before
  the id appears in the project log. Asked with a key that has no person (made before sign-in),
  the id is held for such machines and workspace owners while sign-in is on. If the hold cannot
  be written, the log entry is written without the id.
- `startedAt` / `lastActivityAt` are never later than the server's clock: a later time is
  clamped to now (a machine whose clock runs a little ahead still moves its session forward). The
  list puts an older row that still carries a future time last.

Known limits:

- An API key stays labelled with the first device it registered. Removing that device on the
  Devices page revokes the key on every machine that uses it (the safe choice when a laptop is
  lost); make a new key for the machines that remain.
- A session id written only through `POST /api/projects/{id}/log` (not the prompt hook) is not
  held before its first sync.
- A hold left by a removal under an older version of the dashboard has no `deviceSince`; for it
  the time of the session's last upload is used, which is fixed on a hold. Such holds expire
  within 30 days.
