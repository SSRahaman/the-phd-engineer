/**
 * Flow scene validation + format spec. Ported from kflow's dependency-free canvas
 * and EXTENDED for the file-path mind-map: a node may carry `path` (the file/
 * module it stands for) and `tag` (a feature tag), and arrows (`from`/`to`) are
 * the dependencies between them. That is exactly "visualize all connected file
 * paths with feature tags" — one compact JSON doc Claude can read to grasp a huge
 * codebase for few tokens.
 *
 * >>> RESTRICTION (security): the model gets FULL freedom to draw, but every scene
 * is validated + WHITELIST-COPIED before it is stored or rendered: known kinds
 * only, finite numbers, safe colour strings (COLOR_RE forbids url()/quotes so
 * nothing can smuggle markup into an SVG attribute), size caps, and from/to must
 * reference a real element id. Unknown fields are dropped. Pure + server-safe.
 * >>> RULE: keep this in lock-step with the inline copy in mcp/server.mjs — the
 * MCP path can't import TS, so the two validators must stay identical.
 */

import { FLOW_ICON_CODES } from "./iconKeys";
import { GCP_ICON_CODES } from "./gcpIcons";

const FLOW_KINDS = new Set(["rect", "ellipse", "diamond", "hexagon", "cylinder", "sticky", "text", "arrow", "line", "icon", "table", "comment", "badge", "triangle", "oval", "parallelogram", "trapezoid", "document", "star", "cloud", "actor", "note"]);
const FLOW_BADGES = new Set(["warning", "danger", "pass", "done", "question", "press", "brain", "calc", "server", "chip", "computer"]);
// The icon `builtin` catalog now lives in iconKeys.ts (architecture primitives + GCP products).
const FLOW_ICONS = FLOW_ICON_CODES;
const COLOR_RE = /^(none|#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

type El = Record<string, unknown>;
export interface Scene { version: number; els: El[] }

/** The format spec — passed to the model in tool descriptions so it can draw. */
export const SCENE_SPEC = `Scene format: {"els":[...]}. Each element: {id, kind, x, y, w, h, text?, stroke?, fill?, path?, tag?}.
Shape kinds (code-name → shape): rect, ellipse/oval, diamond(decision), hexagon, cylinder(database), triangle, parallelogram(i/o), trapezoid, document(folded), star, cloud, actor(person), sticky/note(fill #fef3c7), text(no border), comment(speech bubble).
ARCHITECTURE ICON nodes — two catalogs:
 · vendor-neutral primitives: {kind:"icon", builtin:"server", text:"Label", w:64, h:64} — server, container, kubernetes, function, database, nosql, cache, bucket, queue, loadbalancer, cdn, gateway, dns, firewall, secret, monitoring, ai, user, browser, …
 · GOOGLE CLOUD products (Google's REAL product artwork): {kind:"icon", gcp:"gcp:cloud_run", text:"Checkout API", w:72, h:88} — e.g. gcp:cloud_run, gcp:gke, gcp:cloud_sql, gcp:firestore, gcp:cloud_storage, gcp:bigquery, gcp:pubsub, gcp:cloud_load_balancing, gcp:vertex_ai, gcp:cloud_functions, gcp:compute_engine, gcp:cloud_spanner, gcp:apigee, gcp:looker.
Use a gcp: icon whenever the diagram is a GCP architecture (it is far clearer than a generic glyph). Call phd_flow_icons for the FULL catalog of both (225 GCP products) — the codes are identical on every install.
MIND-MAP use: make each node a file/module — text = short label, path = repo-relative file path, tag = feature tag. Draw a dependency with an arrow whose from & to are two node ids (auto-routed; anim:true = flowing dashes).
table: cols:["Name","Type"] + rows:[["id","INT"]]; fill = heading colour.  badge (status marker w=h=84): variant = warning|danger|pass|done|question|press|brain|calc|server|chip|computer.
Layout: y grows downward; boxes ~160-220 wide, ~90 tall; 100-160px gaps. Colours: hex (#2563eb) or "none".
Example (a GCP architecture, real product icons): {"els":[{"id":"lb","kind":"icon","gcp":"gcp:cloud_load_balancing","x":0,"y":0,"w":72,"h":88,"text":"HTTPS LB"},{"id":"run","kind":"icon","gcp":"gcp:cloud_run","x":220,"y":0,"w":72,"h":88,"text":"Checkout API","path":"src/app/api","tag":"api"},{"id":"db","kind":"icon","gcp":"gcp:cloud_sql","x":220,"y":220,"w":72,"h":88,"text":"Orders DB","tag":"data"},{"id":"e1","kind":"arrow","from":"lb","to":"run","anim":true},{"id":"e2","kind":"arrow","from":"run","to":"db","anim":true}]}`;

/** Validate + whitelist-copy a scene (JSON object or string). Throws on bad input. */
export function validateScene(raw: unknown): Scene {
  let scene: unknown = raw;
  if (typeof raw === "string") { try { scene = JSON.parse(raw); } catch { throw new Error("scene must be valid JSON"); } }
  const els = (scene as { els?: unknown })?.els;
  if (!Array.isArray(els) || els.length === 0) throw new Error("scene.els must be a non-empty array of elements");
  if (els.length > 2000) throw new Error("too many elements (max 2000)");
  const ids = new Set<string>();
  const out: El[] = [];
  for (const e of els as El[]) {
    if (!e || typeof e !== "object") throw new Error("each element must be an object");
    if (!FLOW_KINDS.has(e.kind as string)) throw new Error(`unknown kind "${e.kind}" — allowed: ${[...FLOW_KINDS].join(", ")}`);
    const elId = String(e.id ?? `el${out.length + 1}`).slice(0, 60);
    if (ids.has(elId)) throw new Error(`duplicate element id: ${elId}`);
    ids.add(elId);
    const v: El = { id: elId, kind: e.kind, x: 0, y: 0, w: 160, h: 90, stroke: "#0f172a", fill: "none", sw: 2 };
    for (const k of ["x", "y", "w", "h"]) if (isNum(e[k])) v[k] = e[k];
    if (isNum(e.sw)) v.sw = Math.min(12, Math.max(1, e.sw));
    if (typeof e.stroke === "string" && COLOR_RE.test(e.stroke)) v.stroke = e.stroke;
    if (typeof e.fill === "string" && COLOR_RE.test(e.fill)) v.fill = e.fill;
    if (typeof e.text === "string") v.text = e.text.slice(0, 4000);
    // mind-map extensions: file path + feature tag (plain strings, capped)
    if (typeof e.path === "string") v.path = e.path.slice(0, 400);
    if (typeof e.tag === "string") v.tag = e.tag.slice(0, 60);
    if (isNum(e.fs)) v.fs = Math.min(72, Math.max(8, e.fs));
    if (Array.isArray(e.points) && e.points.length >= 4 && e.points.length <= 400 && e.points.every(isNum)) v.points = e.points;
    if (typeof e.from === "string") v.from = e.from.slice(0, 60);
    if (typeof e.to === "string") v.to = e.to.slice(0, 60);
    if (e.anim === true) v.anim = true;
    // arrow/line: a user-dragged middle channel that reshapes the auto-route.
    const mid = e.mid as { axis?: unknown; v?: unknown } | undefined;
    if (mid && typeof mid === "object" && (mid.axis === "x" || mid.axis === "y") && isNum(mid.v)) v.mid = { axis: mid.axis, v: mid.v };
    if (FLOW_BADGES.has(e.variant as string)) v.variant = e.variant;
    if (FLOW_ICONS.has(e.builtin as string)) v.builtin = e.builtin;
    // Google Cloud PRODUCT icon by its stable catalog code ("gcp:cloud_run").
    // Whitelisted against the generated catalog, so a scene can only name a real icon.
    if (GCP_ICON_CODES.has(e.gcp as string)) v.gcp = e.gcp;
    // icon nodes may reference an UPLOADED asset (a user's own SVG/PNG icon) by its
    // auto-generated asset id — served sandboxed at /api/assets/{id}. Id-safe chars
    // only so nothing can smuggle a path/URL into the image href.
    if (typeof e.asset === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(e.asset)) v.asset = e.asset;
    if (Array.isArray(e.cols) && e.cols.length >= 1 && e.cols.length <= 20 && e.cols.every((s) => typeof s === "string")) v.cols = (e.cols as string[]).map((s) => s.slice(0, 80));
    if (Array.isArray(e.rows) && e.rows.length <= 100 && e.rows.every((r) => Array.isArray(r) && r.every((s) => typeof s === "string"))) v.rows = (e.rows as string[][]).map((r) => r.slice(0, 20).map((s) => s.slice(0, 200)));
    if ((v.kind === "arrow" || v.kind === "line") && !v.points) v.points = [v.x, v.y, (v.x as number) + 10, (v.y as number) + 10];
    if (v.kind === "table" && !v.cols) v.cols = ["Column 1", "Column 2"];
    out.push(v);
  }
  for (const e of out) {
    for (const key of ["from", "to"]) {
      if (e[key] && !ids.has(e[key] as string)) throw new Error(`arrow "${e.id}": ${key}="${e[key]}" does not match any element id`);
    }
  }
  return { version: 1, els: out };
}
