# Roadmap — the-phd-engineer-project-dashboard

What exists, what was taken out, and what is not done. "Built" means it has tests or was run
end to end; anything only written is listed under **Not verified**.

## Built

**Hosting**
- Next.js on Cloud Run; Firestore for data, Cloud Storage for files; nothing kept on the instance.
- One idempotent deploy command: APIs, database, indexes and expiry rules, bucket and folders,
  service account, secrets, service, nightly job, self-check (`deploy/deploy.sh`).
- A self-check and repair inside the app (Settings → Cloud, `/api/cloud/*`).
- One-time import of an old local SQLite workspace (`npm run import-sqlite`).

**Access**
- Owner claim with a one-time setup code; invitations; password, Google and GitHub sign-in.
- API tokens, device tokens, OAuth 2.1 for MCP clients (dynamic registration, PKCE, device flow).
- The Access portal: tokens, devices, connected apps, browser sessions, people, password, audit.

**Claude**
- `/api/mcp`: the dashboard's own MCP endpoint (29 read + 30 write tools); read-only tokens see
  only read tools.
- The standing brief: SOP in full at session start, on resume and after compaction; a digest
  with every prompt; `.phd/SOP.md` imported by `CLAUDE.md`; card feedback delivered once.
- Session sync from every computer, live; read on any device; name, star, search; continue on
  another computer with `phd pull`.
- `phd`, the device agent (`../the-phd-engineer`): login, setup, link, index, git, sync, pull,
  hooks, stdio MCP proxy.

**Work**
- Boards where cards are the only unit of work, tagged task or bug; lanes To do → Working on it
  → Testing → UAT → Done; history on every card; feedback, rework and accept in UAT.
- Per project: SOP, work prompt, memory, log, roadmap, notes and documents, cheatsheets, assets
  and palette, connections between projects.
- Code facts pushed by the agent: features, stack, directory, dependency graph, git per device,
  Rust workspace, Frappe bench. Pull requests through the forge API.
- Rust as a project type: Rust steps in the default SOP, Cargo workspace facet.

**Files**
- One Files list over pasted images, images pasted into Claude Code, assets and Drive files —
  per project, with where each is used, single and bulk delete.
- Unused pasted files expire after a retention period; the Bin restores almost anything else.

**Interface**
- One design system (`docs/ui-spec.md`, `src/components/ui/`); desktop sidebar, tablet rail,
  phone drawer; installable to a phone's home screen; light and dark.

## Removed

| What | Why |
|------|-----|
| Mind-map canvas, project Structure tab | a drawing tool, not tracking (ADR-006) |
| Tasks & Issues section and its tools | cards carry a task/bug tag instead (ADR-011) |
| SQLite and every SQL backend, the storage wizard, relocate-to-SSD, backup/restore of a data folder | hosted on Firestore; backups are Google Cloud's (ADR-007) |
| Server-side git commands, file reading, dev-server and port tools, bench commands | the server never reads or runs anything on a machine (ADR-008) |
| The `.claude` folder browser | replaced by synced Sessions and the per-device files report |
| Double-click `.command` launchers, `phd.config.json` | configuration is environment variables only |
| The per-project `tpe-api-key.json` file | devices sign in with `phd login`; no key is written into a repository |

## Not verified

- A deploy into a real Google Cloud project. The script was run against a stand-in `gcloud` and
  every command and flag was checked against the installed SDK; the app was run against the
  Firestore emulator and a Cloud Storage emulator.
- The Cloud Shell and Cloud Run buttons, and the Cloud Shell tutorial.
- Google and GitHub sign-in (no provider was configured in testing).
- The agent's hooks inside a live Claude Code session, and `claude --resume` after `phd pull`.
  The hook input and output follow the documented format and were run by hand.
- Windows, for the agent.

## Not done

- A project token that can only see one project (tokens are workspace-wide, with a scope).
- Disabling a person from the Access page (the route exists; there is no button).
- Publishing the agent to npm — it installs from a clone.
- Search across everything (each list has its own search).
