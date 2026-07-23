# the-phd-engineer-project-dashboard

The engineer's big-brain dashboard — a **mind-map of your codebase's connected file
paths (tagged by feature)** plus planning boards, so Claude understands a large
project for fewer tokens. Half of a pair: the **`the-phd-engineer`** Claude skill
connects to it over REST + MCP.

## Run it

- **Layman / no terminal:** double-click `setup.command`, then `start.command`.
  Full guide: **[START-HERE.md](START-HERE.md)**.
- **Developers:** `npm install` → `npm run dev` (or `npm run build && npm start`).
  Serves on `http://127.0.0.1:4319`.

Then open **API keys**, create a key, and connect the skill:
`npm install -g the-phd-engineer` (it asks for the URL + key).

### Try it with dummy data

With the server running, `npm run seed` populates **every feature** with a demo
project (philosophies, palette, indexed code, SOP, session-stamped log, memory,
tasks/issues, roadmap, cheatsheet, structure map, docs, a mind-map, a full board
lifecycle incl. UAT feedback + rework, Drive files, assets, abbreviations) so you
can click around. Re-runnable (`node scripts/seed.mjs [url]`).

## What's inside

| Doc | |
|-----|--|
| [START-HERE.md](START-HERE.md) | Plain-language setup, hosting, SSD, backup |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Design + ADRs |
| [ROADMAP.md](ROADMAP.md) | Built vs pending (the full vision) |
| `../the-phd-engineer/the-phd-engineer-project-dashboard endpoints.md` | The API contract |

Every folder under `src/` carries its own `README.md`.

## Stack

Next.js 16 (App Router, React 19, TypeScript) · Tailwind 4 · `node:sqlite` (portable
default; Postgres/MySQL/MariaDB/MongoDB + MinIO/GCS via the later setup wizard) ·
local-FS object store. Data lives under `./data` (relocatable to an SSD; backup =
copy the folder).

## Conventions

- Server-only `lib/*` (`import "server-only"`); one-way data flow; `'use client'`
  at the leaves.
- No Unicode emoji in UI chrome (lucide icons); borderless inputs that lift on focus.
- Change code → update its folder/component `.md` and the endpoints doc in the same
  change. See the `the-phd-engineer` skill's Working Protocol.
