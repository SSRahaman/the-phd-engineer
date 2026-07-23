# `src/` — application source

The whole app. Read the sub-folder READMEs for detail; this is the map.

| Folder | What | Doc |
|--------|------|-----|
| `app/` | App Router — pages + the REST API | [app/README.md](app/README.md) · [app/api/README.md](app/api/README.md) |
| `components/` | Client components (the interactive leaves) | [components/README.md](components/README.md) |
| `lib/` | Server-only core: config, storage seam, indexer, auth, markdown | [lib/README.md](lib/README.md) |
| `types/` | Ambient type declarations | [types/README.md](types/README.md) |

## Conventions (enforced)
- `lib/*` is server-only (`import "server-only"`); one-way data flow; `'use client'` at the leaves.
- **Inject each section's purpose** as a `>>> WHY/RESTRICTION/RULE` comment while writing (the `the-phd-engineer` skill's rule).
- **Every folder carries a `README.md`.** API route folders are documented collectively in `app/api/README.md` rather than one README per route.
- Change code → update its folder/component `.md` **and** the skill's `…endpoints.md` in the same change.
