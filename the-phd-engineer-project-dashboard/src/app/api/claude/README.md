# /api/claude — Claude Code sessions, synced from devices

Claude Code keeps each conversation as a JSONL transcript on the machine it runs on. The device
agent (`phd`, and the hooks it installs) uploads that file as it grows, so the same session can
be read on any device.

| route | who calls it |
|---|---|
| `POST sync` | the agent — the next piece of a transcript (`offset` + whole lines) |
| `PUT files` | the agent — the machine's `.claude` memory files and skill list |
| `GET sessions` | the Sessions page, `phd_list_sessions` |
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
  owns one of the devices that sent it — so switching sign-in on never strands a session.
- An older session whose sending devices are all gone (removed, or re-registered since) can be
  taken on only by a workspace owner when sign-in is on.
- `DELETE` leaves a hold on the id for 30 days (`claudeClaims`): the owner's devices may upload it
  again, nobody else's. `POST /api/agent/prompt` holds a new session id the same way for the
  person who asked, before the id appears in the project log.
- `startedAt` / `lastActivityAt` are never later than the server's clock; the list puts an older
  row that still carries a future time last.
