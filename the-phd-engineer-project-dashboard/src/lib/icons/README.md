# `src/lib/icons/` — the icon catalog

The icons a person can drop into a note, a markdown doc or a card, and the artwork
behind the cloud **Resources** screen. Two catalogs live here, both addressed by a
stable **code** — never by a filename.

| File | Role | Used by |
|------|------|---------|
| `gcpIcons.ts` | **Generated** by `scripts/import-gcp-icons.mjs`. Google's official product artwork — every icon as a sanitized inline SVG body + product name + `gcp:` code. Exports `GCP_ICONS`, `GCP_ICON_BY_CODE`, `GCP_ICON_CODES`. | `IconPicker`, `GcpGlyph`, `lib/resources.ts`, `/api/gcp-icons/[code]`, `/api/gcp-icons/overrides`, `/api/resources/[code]` |
| `GcpGlyph.tsx` | Client component: draw ONE product icon by code — the owner's replacement artwork if one was uploaded, else the shipped SVG. `invalidateGcpIconOverrides()` makes open views re-resolve after an upload. | `IconPicker`, `ResourcesTab` |
| `iconKeys.ts` | The vendor-neutral **architecture primitives** (server, database, queue…) as plain strings — `PRIMITIVE_ICONS`, `PRIMITIVE_ICON_CODES`. No React, so the server can import it. | `IconPicker`, `icons.tsx`, `/api/icon-catalog/primitive/[code]` |
| `icons.tsx` | Client: primitive code → its lucide component (`primitiveIcon`). | `IconPicker` |
| `primitiveSvg.ts` | **Generated** by `scripts/gen-primitive-svg.mjs`. The same primitives as raw SVG markup, read out of lucide's own icon data, so an inserted icon can be served as an image. | `/api/icon-catalog/primitive/[code]` |

## How an icon reaches a document

`IconPicker` inserts markup that carries a **URL**, not the artwork:

- a product → `/api/gcp-icons/{code}` (e.g. `gcp:cloud_run`)
- a primitive → `/api/icon-catalog/primitive/{code}` (e.g. `server`)

Both routes answer with a sandboxed SVG (`content-security-policy: sandbox` + `nosniff`),
so the picture is always an image and never markup running in the page.

## Invariants (don't break)

- **`>>> RULE` — a code is forever.** Saved notes, docs and the cloud-resources notes
  name `gcp:cloud_run` or `server` literally. Artwork may be replaced (Settings →
  Resources uploads an override per code); a code is never renamed or reused.
- **`>>> RULE` — never hand-edit a generated file.** Change the script, re-run it, commit
  both. `import-gcp-icons.mjs` also rewrites the skill's `references/gcp-icons.md`, so the
  catalogue Claude reads can never disagree with the one the app ships.
- **`PRIM` in `icons.tsx` and `MAP` in `scripts/gen-primitive-svg.mjs` move together.**
  One is what the picker shows, the other is what the inserted image renders — if they
  drift, a person picks one glyph and their note shows another.
- **`/api/flow/icon/{code}` must keep redirecting** (`next.config.ts`). That was the
  primitive route's address before this folder was split out of the mind-map code, and
  documents written then still carry it.

## Why the folder exists

These files used to sit in `src/lib/flow/`, beside the mind-map's scene model, because the
canvas was their first consumer. The mind-map was removed (see `ARCHITECTURE.md`,
ADR-006); the catalog outlived it — the editors and the Resources screen depend on it —
so it moved here under a name that says what it is.
