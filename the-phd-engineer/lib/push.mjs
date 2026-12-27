/**
 * Compute something about this checkout and PUT it to the dashboard. One place, three callers:
 * the commands (`phd index`, `phd git`), the Stop hook's worker, and the local MCP tools.
 *
 * >>> RULE: the server never reads this machine (cloud-contract §10). Whatever the dashboard
 * shows about the code — tree, tech, crates, branch, changed files — was computed HERE and sent
 * with the device's id and name, so it can say "as of 3 min ago, from Work laptop".
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { projectRepos } from "./git.mjs";
import { buildProjectIndex } from "./index/build.mjs";
import { benchContext, scanBench } from "./index/frappe.mjs";
import { cacheDir } from "./paths.mjs";
import { knownLinks } from "./project.mjs";
import { projectState, readState, updateState } from "./state.mjs";

const who = (cfg) => ({ deviceId: cfg.deviceId, deviceName: cfg.deviceName });
const stamp = (env, projectId, key) => updateState((s) => { projectState(s, projectId)[key] = new Date().toISOString(); }, env);

/** `PUT /api/projects/{id}/git/snapshot` — one repo, or one per app when `root` is a bench. */
export async function pushGit({ api, cfg, env = process.env, root, projectId, fetch = false, timeoutMs }) {
  const ctx = await benchContext(root);
  const bench = ctx && ctx.app === null ? ctx.bench : null;
  const frappeApp = readState(env).projects[projectId]?.frappeApp ?? null;
  const repos = await projectRepos({ root, bench, frappeApp, fetch });
  const at = new Date().toISOString();
  // `fetchError` is for the person at the terminal, not part of a GitRepoState
  await api.put(`/api/projects/${encodeURIComponent(projectId)}/git/snapshot`, { ...who(cfg), at, repos: repos.map(({ fetchError: _e, ...r }) => r) }, { timeoutMs });
  // `phd link --all` compares this with the folder. A bench has an address for each app, and none of its own.
  if (!bench) updateState((s) => { projectState(s, projectId).gitAddress = repos[0].remoteUrl; }, env);
  stamp(env, projectId, "gitPushedAt");
  return { at, repos };
}

/** Which folder `phd index` walks: the project folder, or — in a bench — the app that IS the project. */
async function indexTarget(root, { app, frappeApp }) {
  const ctx = await benchContext(root);
  if (!ctx || ctx.app !== null) return { target: root, bench: null, skipDirs: [] };
  const facet = await scanBench(root);
  const own = facet.apps.filter((a) => !a.core).map((a) => a.name);
  const pick = [app, frappeApp].find((n) => n && facet.apps.some((a) => a.name === n)) ?? (own.length === 1 ? own[0] : null);
  if (pick) return { target: path.join(root, "apps", pick), bench: root, facet, app: pick, skipDirs: [] };
  // >>> a bench with several of the team's apps and none chosen: index the bench, but never the
  // framework's own apps (read-only to the AI, and hundreds of thousands of files) or runtime folders.
  return { target: root, bench: root, facet, app: null, skipDirs: [...facet.apps.filter((a) => a.core).map((a) => `apps/${a.name}`), "sites", "env", "logs", "config"] };
}

/**
 * Walk the project and `PUT /api/projects/{id}/index`; then the facets that apply
 * (`facets/rust` when there are Cargo manifests, `facets/frappe` when `root` is a bench).
 */
export async function pushIndex({ api, cfg, env = process.env, root, projectId, app = null, onPhase = () => {}, timeoutMs = 120_000 }) {
  const state = readState(env), frappeApp = state.projects[projectId]?.frappeApp ?? null;
  const t = await indexTarget(root, { app, frappeApp });
  // >>> RULE (#card1610): a folder inside with a project of its own is in that project's index. A master folder would
  // otherwise hold the code of all its services a second time. A folder without a link of its own stays in this one.
  for (const link of knownLinks(state, cfg)) {
    const rel = path.relative(t.target, link.root).split(path.sep).join("/");
    if (link.projectId === projectId || !rel || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) continue;
    t.skipDirs.push(rel, rel.normalize("NFC"), rel.normalize("NFD"));      // Git and the disk of a Mac can write one name in two ways
  }

  // the import cache: per project + folder, in the agent's own cache dir — never inside the repo
  const cacheFile = path.join(cacheDir(env), `imports-${createHash("sha256").update(`${projectId}\0${t.target}`).digest("hex").slice(0, 24)}.json`);
  let cache = {};
  try { cache = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { /* first run */ }
  const built = await buildProjectIndex(t.target, { cache, skipDirs: t.skipDirs, onPhase });
  try { mkdirSync(path.dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify(built.cache)); } catch { /* a cache is optional */ }

  onPhase("sending");
  const id = encodeURIComponent(projectId);
  let index = built.index;
  // The server takes JSON bodies up to 8 MB. An index that big is all tree: keep two levels.
  if (Buffer.byteLength(JSON.stringify(index)) > 7_000_000) {
    const shallow = (n, d) => ({ ...n, children: d >= 2 ? [] : n.children.map((c) => shallow(c, d + 1)) });
    index = { ...index, dirTree: shallow(index.dirTree, 0), docs: { files: index.docs.files.slice(0, 500), undocumentedDirs: index.docs.undocumentedDirs.slice(0, 200) } };
  }
  await api.put(`/api/projects/${id}/index`, { index, ...who(cfg), root: t.target }, { timeoutMs });
  const sent = ["index"];
  if (built.rust) { await api.put(`/api/projects/${id}/facets/rust`, { ...who(cfg), data: built.rust }, { timeoutMs }); sent.push("facets/rust"); }
  if (t.facet) { await api.put(`/api/projects/${id}/facets/frappe`, { ...who(cfg), data: t.facet }, { timeoutMs }); sent.push("facets/frappe"); }
  stamp(env, projectId, "indexedAt");
  return { target: t.target, app: t.app ?? null, sent, index, rust: built.rust, frappe: t.facet ?? null, stats: built.stats };
}
