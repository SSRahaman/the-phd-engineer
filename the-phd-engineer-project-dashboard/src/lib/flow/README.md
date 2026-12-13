# `src/lib/flow/` — the mind-map scene model

- **`scene.ts`** — `validateScene(raw)` + `SCENE_SPEC`. The scene is one opaque JSON
  document (`{version, els:[]}`), the substrate for the **file-path mind-map**: a
  node carries `path` (the file/module it stands for) and `tag` (a feature tag),
  and arrows (`from`/`to`) are the dependencies between them.

## Why it's whitelist-copied (security)

The model (Claude) gets FULL freedom to draw, but **every scene is validated +
whitelist-copied before it is stored or rendered**: known kinds only, finite
numbers, safe colour strings (`COLOR_RE` forbids `url()`/quotes so nothing smuggles
markup into an SVG attribute), size caps, and `from`/`to` must reference a real
element id. Unknown fields are dropped. Pure + server-safe.

**`>>> RULE`:** keep `scene.ts` in lock-step with the inline copy in the skill's
`mcp/dashboard.mjs` `SCENE_SPEC` — the MCP path can't import TS, so the two format
specs must stay identical when kinds/fields change.

Rendered by `components/FlowCanvas.tsx` (see its `.md`). Ported from kflow's
dependency-free canvas and extended with `path` + `tag`.
- **`iconKeys.ts`** — the diagram ICON catalog (architecture primitives + GCP products), strings-only so the server validator can whitelist `builtin` codes.
- **`icons.tsx`** — code-name → lucide glyph (GCP codes tinted blue); the client render map. Both derive codes from `iconKeys.ts` (one catalog).
