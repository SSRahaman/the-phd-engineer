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
| `PATCH sessions/{id}` | name / star it · `DELETE` drops the synced copy |

The logic lives in `src/lib/claude/` (`transcript.ts` parses, `sync.ts` stores, `sessions.ts`
reads). The upload is idempotent and resumable: a piece that does not start where the stored copy
ends gets `409 { expectedOffset }` and the agent continues from there.
