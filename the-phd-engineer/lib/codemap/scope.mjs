/**
 * What gets mapped from a folder (§1, §9.2, §9.3): the linked checkout as one `repo` scope, or, in
 * a Frappe bench, one `app.<name>` scope per app (each app is its own git repository).
 *
 * >>> RULE (§9.2): core apps (`scanBench().core`: a FRAPPE_CORE name OR a github.com/frappe remote;
 * the decision `lib/push.mjs` uses) are mapped locally, definitions only, never ranked and never
 * uploaded unless `--include-core on` (CM3). They exist so a custom app's `frappe.get_doc` can be
 * answered as "[frappe] frappe/model/document.py:…" in local answers.
 * >>> RULE (§9.3): parts are a tag on files (`pt`), not scopes: ranking runs over the whole repo
 * so cross-part edges count.
 */
import path from "node:path";
import { benchContext, scanBench } from "../index/frappe.mjs";
import { SCOPE_RE, PART_RE } from "./engine/index.mjs";

/**
 * @typedef {{ scope: string, root: string, label: string, core: boolean, upload: boolean, bench: string | null, app: string | null }} Scope
 */

const appScope = (bench, a) => ({
  scope: `app.${a.name}`, root: path.join(bench, "apps", a.name), label: a.name,
  core: !!a.core, upload: !a.core, bench, app: a.name,
});

/**
 * The scopes `phd map` builds for `root`, and the core apps whose definitions they borrow.
 * @param {string} root an absolute folder (the linked checkout, a bench, or an app inside one)
 * @param {{ app?: string | null, allApps?: boolean, frappeApp?: string | null }} [o]
 *   `app` / `frappeApp` pick an app of a bench (`--app`, the project's linked app); `allApps` maps
 *   every non-core app (`--all-apps`)
 * @returns {Promise<{ scopes: Scope[], core: Scope[], bench: string | null, note: string | null }>}
 */
export async function scopesFor(root, { app = null, allApps = false, frappeApp = null } = {}) {
  const abs = path.resolve(root);
  const ctx = await benchContext(abs);
  if (!ctx) return { scopes: [{ scope: "repo", root: abs, label: "repo", core: false, upload: true, bench: null, app: null }], core: [], bench: null, note: null };
  const facet = await scanBench(ctx.bench);
  const apps = (facet?.apps || []).filter((a) => SCOPE_RE.test(`app.${a.name}`));
  const core = apps.filter((a) => a.core).map((a) => appScope(ctx.bench, a));
  if (ctx.app) {
    const here = apps.find((a) => a.name === ctx.app);
    if (!here) return { scopes: [], core, bench: ctx.bench, note: `apps/${ctx.app} is not an app name the map accepts (lowercase letters, digits, underscore)` };
    return { scopes: [appScope(ctx.bench, here)], core: core.filter((c) => c.app !== here.name), bench: ctx.bench, note: null };
  }
  const own = apps.filter((a) => !a.core);
  let picked;
  if (allApps) picked = own;
  else {
    const name = [app, frappeApp].find((n) => n && own.some((a) => a.name === n)) ?? (own.length === 1 ? own[0].name : null);
    picked = name ? own.filter((a) => a.name === name) : [];
  }
  const note = picked.length ? null
    : own.length ? `this bench has ${own.length} apps of your own; choose one with --app <name>, or map them all with --all-apps`
      : "this bench has no app of your own to map (core apps are mapped only as definitions for your apps)";
  return { scopes: picked.map((a) => appScope(ctx.bench, a)), core, bench: ctx.bench, note };
}

/**
 * A file's part key (§9.3): the part whose folder holds it, the longest folder winning; null
 * outside every part. `parts` is `[{ key, path }]` as clouddocs records them (path relative to the
 * scope root, "" or "." for the root).
 */
export function partOf(parts, rel) {
  let best = null;
  for (const p of parts || []) {
    if (!p || typeof p.key !== "string" || !PART_RE.test(p.key)) continue;
    const dir = String(p.path ?? "").replace(/^\.\/?/, "").replace(/\/+$/, "");
    if (dir && rel !== dir && !rel.startsWith(dir + "/")) continue;
    if (!best || dir.length > best.len) best = { key: p.key, len: dir.length };
  }
  return best ? best.key : null;
}
