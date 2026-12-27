# /api/agent — what the device agent and its hooks call

Small, purpose-built endpoints for the `phd` CLI and the Claude Code hooks it installs. They exist
so a hook can do its whole job in ONE fast request (a hook has a few seconds and must never block
Claude Code).

| route | called by | does |
|---|---|---|
| `POST resolve` | every hook, `phd link` | which project is this folder? (linked path → git remote → stored path) |
| `POST link` | `phd link` | records where a project is checked out on this device |
| `GET briefing` | SessionStart hook (start, resume, after compaction) | the standing brief: SOP in full, feedback, open cards, memory |
| `GET accounts?project=ID` | `phd git account` | which account works on which repository: `{project: {repository, account}, apps: {"<app>": {repository, account}}}`. `account` is a login name, or null when none is chosen. Never an id or a name of the vault. The brief has the same two facts for the folder of the session, as `project.gitAccount` and `project.gitRepository` |
| `POST prompt` | UserPromptSubmit hook | logs what the person asked (and holds the Claude Code session id for them, 30 days, before it appears in the log — if the hold cannot be written, the entry is logged without the id); returns the short SOP digest to re-inject |

The brief and its size budgets live in `src/lib/agentBriefing.ts`; resolution in `src/lib/devices.ts`.
Everything else the agent sends goes to the ordinary API (`/api/projects/{id}/index`,
`/git/snapshot`, `/facets/*`, `/api/claude/sync`, `/api/devices`).
