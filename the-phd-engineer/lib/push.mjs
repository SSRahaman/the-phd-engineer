/**
 * Compute something about this checkout and PUT it to the dashboard. One place for all callers: the commands
 * (`phd index`, `phd git`, `phd link --all`), the workers of the hooks (with lib/upkeep.mjs), and the local MCP tools.
 *
 * >>> RULE: the server never reads this machine (cloud-contract §10). Whatever the dashboard
 * shows about the code — tree, tech, crates, branch, changed files — was computed HERE and sent
 * with the device's id and name, so it can say "as of 3 min ago, from Work laptop".
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { agentVersion } from "./api.mjs";
import { sameDashboard } from "./config.mjs";
import { projectRepos, remoteOf } from "./git.mjs";
import { fewAtATime, reportedLogin } from "./gitAccount.mjs";
import { buildProjectIndex } from "./index/build.mjs";
import { benchContext, isAppName, isCoreApp, loneApp, scanBench } from "./index/frappe.mjs";
import { cacheDir } from "./paths.mjs";
import { Fail, printable } from "./log.mjs";
import { findLink, LINK_FILE, one, placeOf } from "./project.mjs";
import { partOf } from "./progress.mjs";
import { listed } from "./services.mjs";
import { projectState, readState, updateState } from "./state.mjs";

const who = (cfg) => ({ deviceId: cfg.deviceId, deviceName: cfg.deviceName });
const stamp = (env, projectId, key) => updateState((s) => { projectState(s, projectId)[key] = new Date().toISOString(); }, env);

/**
 * What the dashboard was told, for lib/upkeep.mjs to compare: `projects[id].told` = `{ root, bench, phd, own, app }`. `bench` is the mark of
 * the list that went up (`benchMark`), `phd` the version that sent the code index, `own` the apps of one's own and `app` the project app at
 * that time.
 * >>> RULE: it names the folder. A project can have two on one computer, and by turns each would send its own report.
 */
export function told(env, projectId, root, what) {
  updateState((s) => {
    const known = projectState(s, projectId);
    known.told = { ...(known.told?.root === root && known.told), root, ...what };
    delete known.refusedAt;
  }, env);
}
const markOf = (report) => createHash("sha256").update(JSON.stringify(report)).digest("hex").slice(0, 24);
/** Everything the report of a bench says, as one short word. */
export const benchMark = ({ apps, sites }) => markOf([apps, sites]);
export const ownApps = (facet) => facet.apps.filter((a) => !a.core).map((a) => a.name);
/** `phd link --all` compares this with the apps it finds: one that came later is not linked already. */
export const appsTold = (env, projectId, facet) => updateState((s) => { projectState(s, projectId).benchApps = facet.apps.map((a) => [a.name, a.remoteUrl]); }, env);

/** The project app of a bench, as this computer last heard of it. */
const projectApp = (env, projectId) => readState(env).projects[projectId]?.frappeApp ?? null;
/**
 * A person chooses the project app in the dashboard, and `phd` learns it from the answer to a report it sends anyway (#card1659).
 * >>> RULE: a dashboard from before that does not name it. Then the choice of the last `phd link` stays.
 */
function heardApp(env, projectId, answer) {
  if (answer && "frappeApp" in answer) updateState((s) => { projectState(s, projectId).frappeApp = answer.frappeApp ?? null; }, env);
}

/**
 * `PUT /api/projects/{id}/git/snapshot` — one repo, or one per app when `root` is a bench.
 * `kept`: why nothing changed there, for the person. `root` is one app of the bench that this project is (#card1657).
 * `leftOut`: the apps that the report had no room for, in a sentence, as in `pushIndex`.
 * `changedOnly` is for a bench that a session in the folder around it looks after: `same`, and no request, when the last report from here
 * said all of this. A report is one row on the server, and that folder has one of its own to send after every answer.
 */
export async function pushGit({ api, cfg, env = process.env, root, projectId, fetch = false, changedOnly = false, timeoutMs }) {
  const ctx = await benchContext(root);
  const bench = ctx && ctx.app === null ? ctx.bench : null;
  const frappeApp = projectApp(env, projectId);
  const { repos, left } = await projectRepos({ root, bench, frappeApp, fetch, elsewhere: (dir) => onOtherDashboard(dir, cfg.url, env) });
  await fewAtATime(repos.filter((r) => r.isRepo && !r.elsewhere), async (r) => { r.account = await reportedLogin(r); });
  const at = new Date().toISOString();
  // `fetchError` is for the person at the terminal, not part of a GitRepoState
  const report = repos.map(({ fetchError: _e, ...r }) => r), mark = markOf([cfg.deviceId, report]);
  if (changedOnly && readState(env).projects[projectId]?.gitMark === mark) return { at, repos, kept: null, same: true };
  const answer = await api.put(`/api/projects/${encodeURIComponent(projectId)}/git/snapshot`, { ...who(cfg), at, repos: report }, { timeoutMs });
  heardApp(env, projectId, answer);
  // `phd link --all` compares this with the folder. The report of a bench names its apps, and its own repository can have an address too.
  const address = bench ? await remoteOf(bench) : repos[0].remoteUrl;
  updateState((s) => { Object.assign(projectState(s, projectId), { gitAddress: address, gitMark: mark }); }, env);
  // the list for the terminal begins with the project app of now; the dashboard finds each repository by its name
  const own = projectApp(env, projectId);
  if (bench && own) repos.sort((a, b) => Number(b.app === own) - Number(a.app === own));
  stamp(env, projectId, "gitPushedAt");
  const leftOut = left.length ? [`${repos.length} of ${repos.length + left.length} apps were sent, the most that the dashboard takes of one bench. Not sent: ${listed(left, 5)}`] : [];
  return { at, repos, leftOut, kept: answer?.kept ? `The dashboard keeps its report of the whole bench. Run phd git in ${ctx?.bench ?? "the folder of the bench"}` : null };
}

const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
/** An app that `bench get-app --soft-link` put into `apps/`: the walk follows no link. */
const linkedApp = (name) => `${name}: a link to a folder somewhere else, so it is not in the index. Move the folder itself into apps, then run phd index again`;

/**
 * Why the app that a person or Claude named cannot be indexed, or null.
 * >>> RULE (#card1797): a name that is no app is refused before anything is sent. "shpo" indexed the whole bench, and that took the
 * place of the index of the shop. Only a name that was given now: the project app that this computer remembers can be gone, and then
 * the index falls back (`indexTarget`), or the hooks would stop.
 */
async function notAnApp(app, root, facet) {
  const name = printable(app);
  if (!facet) return (await loneApp(root))?.name === app ? null : `${printable(root)} is not a Frappe bench, so it has no app "${name}". Nothing was sent. Leave the app out to index the whole folder`;
  if (facet.apps.some((a) => a.name === app)) return null;
  if (isAppName(app) && isLink(path.join(root, "apps", app))) return linkedApp(name);
  const names = [...ownApps(facet), ...facet.apps.filter((a) => a.core).map((a) => a.name)];
  return `There is no app "${name}" in this bench, so nothing was sent. ${names.length ? `Its apps are ${listed(names, 12)}` : "It has no app yet"}`;
}

/** Which folder `phd index` walks: the project folder, or — in a bench (`facet`) — the app that IS the project. */
async function indexTarget(root, { facet, app, frappeApp, isOther }) {
  if (!facet) return { target: root, bench: null, skipDirs: [] };
  const own = facet.apps.filter((a) => !a.core).map((a) => a.name);
  // An app with a project of its own is not the bench's, also when it is the project app or the only one. Asked for by name it is.
  const other = (n) => isOther(path.join(root, "apps", n)), mine = own.filter((n) => !other(n));
  const pick = [app, frappeApp && !other(frappeApp) ? frappeApp : null].find((n) => n && facet.apps.some((a) => a.name === n)) ?? (mine.length === 1 ? mine[0] : null);
  if (pick) return { target: path.join(root, "apps", pick), bench: root, app: pick, skipDirs: [] };
  // >>> RULE (#card1659): a bench with several of the team's apps and none chosen is the sum of those apps. Never the
  // framework's own (read-only to the AI, and hundreds of thousands of files), and nothing beside `apps/`: `archived`
  // holds every app and site that was ever removed, and tools leave folders such as `flow-server`.
  const inApps = await readdir(path.join(root, "apps"), { withFileTypes: true }).catch(() => []);
  return {
    target: root, bench: root, app: null, from: "apps", skipDirs: inApps.filter((d) => d.isDirectory() && !own.includes(d.name)).map((d) => `apps/${d.name}`),
    // The walk follows no link, so a person hears which app of theirs is missing (`bench get-app --soft-link`).
    linked: inApps.filter((d) => d.isSymbolicLink() && isAppName(d.name) && !isCoreApp(d.name) && existsSync(path.join(root, "apps", d.name, ".git"))).map((d) => d.name),
  };
}

/**
 * The apps and sites of a bench, as `scanBench` read them.
 * >>> RULE (#card1797): an app that is linked to another dashboard stands there with its name, version, branch and address. The folders in it stay
 * here, like its commits and changed files (`repoState` in lib/git.mjs).
 */
export async function pushBench({ api, cfg, env = process.env, root, projectId, facet, timeoutMs = 120_000 }) {
  const apps = facet.apps.map((a) => (onOtherDashboard(path.join(root, "apps", a.name), cfg.url, env) ? { ...a, modules: [] } : a));
  heardApp(env, projectId, await api.put(`/api/projects/${encodeURIComponent(projectId)}/facets/frappe`, { ...who(cfg), data: { ...facet, apps } }, { timeoutMs }));
  told(env, projectId, root, { bench: benchMark(facet) });
}

/** The import cache of a project and the folder that was walked: in the agent's own cache dir, never inside the repo. */
export const importCache = (env, projectId, target) => path.join(cacheDir(env), `imports-${createHash("sha256").update(`${projectId}\0${target}`).digest("hex").slice(0, 24)}.json`);

/**
 * Has the folder `dir` a project of its own: another one, or one on another dashboard?
 * >>> RULE (#card1610): then its code is in that project's index, and what its app offers in that project's list. A master folder
 * would otherwise hold the code of all its services a second time. A folder without a link of its own stays in the one around it.
 * The disk says which they are: what this computer remembers knows nothing of a fresh clone or of another dashboard, and the code
 * of a client's service went to this one with the index of the folder around it.
 */
function hasOwnProject(dir, projectId, url, env) {
  const link = findLink(dir, env);
  return link?.root === path.resolve(dir) && (link.project !== projectId || onOtherDashboard(dir, url, env));
}
/** Does the folder `dir` itself name another dashboard than `url`? One of which nobody can say what it names counts as well (`findLink`). */
function onOtherDashboard(dir, url, env) {
  const link = findLink(dir, env);
  return link?.root === path.resolve(dir) && (!link.project || (!!link.url && !sameDashboard(link.url, url)));
}

/**
 * What the own apps in `root` offer (lib/index/frappeApi.mjs): `PUT /api/projects/{id}/app-api`, one list for each app, of a bench or
 * linked without one (#card1670). → `{ app, functions, docTypes, left, kept, from }` for each list that was sent, and
 * `{ app, failed, refused }` for one that did not get through: it is an extra, and the index beside it counts all the same.
 * `changedOnly` is for the hooks: an app whose files are the ones of last time is not opened, and nothing is sent.
 * An app of a bench with a project of its own is not among them. When it was before, the dashboard hears once that it left (`apart`).
 * >>> RULE: a dashboard from before that has no such address answers 404 without a sentence. Nobody is told, and the files count as
 * sent: a request after every answer of Claude would help nobody. The same for a list that the dashboard refuses. `phd index` sends
 * the list whatever was sent before.
 */
export async function pushAppApis({ api, cfg, env = process.env, root, projectId, facet, changedOnly = false, timeoutMs = 120_000 }) {
  const bench = facet === undefined ? await scanBench(root) : facet;
  const apps = bench ? bench.apps.filter((a) => !a.core).map((a) => ({ name: a.name, dir: path.join(root, "apps", a.name), branch: a.branch })) : [await loneApp(root)].filter(Boolean);
  if (!apps.length) return [];
  const { readFrappeApi } = await import("./index/frappeApi.mjs"), sent = [];      // the engine of the code map: only where there is an app to read
  for (const { name, dir, branch } of apps) {
    const known = readState(env).projects[projectId]?.appApis?.[name] ?? null, apart = !!bench && hasOwnProject(dir, projectId, cfg.url, env);
    const list = apart ? known && { apart } : await readFrappeApi(dir, name, { branch, seen: changedOnly ? known : null });
    if (!list) continue;
    const { mark, ...data } = list;
    let answer = null;
    try { answer = await api.put(`/api/projects/${encodeURIComponent(projectId)}/app-api`, { ...who(cfg), data: { app: name, ...data } }, { timeoutMs }); }
    catch (e) {
      const older = e.status === 404 && !e.body?.error, refused = e.status === 400 || e.status === 413;
      if (!older && !apart) sent.push({ app: name, failed: e.body?.error ?? e.message, refused });
      if (!older && !refused) break;      // no mark, so the next answer of Claude sends it
    }
    updateState((s) => { (projectState(s, projectId).appApis ??= {})[name] = mark; }, env);      // `apart` has none: it goes out of the file
    if (answer && !apart) sent.push({ app: name, functions: data.functions.length, docTypes: data.docTypes.length, left: data.left, kept: !!answer.kept, from: answer.from ?? null });
  }
  return sent;
}

/**
 * The index as the dashboard can take it, and what that cost, in a sentence. Its JSON bodies may have 8 MB, and an index that big is all
 * tree: the sizes of the folders below the second level are in those above.
 */
function fitting(index) {
  if (Buffer.byteLength(JSON.stringify(index)) <= 7_000_000) return { index, tooLarge: [] };
  const shallow = (n, d) => ({ ...n, children: d >= 2 ? [] : n.children.map((c) => shallow(c, d + 1)) });
  return { index: { ...index, dirTree: shallow(index.dirTree, 0) }, tooLarge: ["The index is larger than 7 MB, so it shows the first two levels of folders. Their sizes count everything inside"] };
}

/** What the list of a bench has no room for, in a sentence like that of `lib/index/build.mjs`. `found`: see `scanBench`. */
function benchCapped(facet, found) {
  const lists = [
    ...partOf(facet.apps.length, found.apps, "app"),
    ...facet.apps.flatMap((a) => partOf(a.modules.length, found.modules[a.name], "folder").map((part) => `${part} of ${a.name}`)),
    ...partOf(facet.sites.length, found.sites, "site"),
  ];
  return lists.length ? [`The list of this bench names ${listed(lists, 5)}`] : [];
}

/**
 * Walk the project and `PUT /api/projects/{id}/index`, with the facets that apply
 * (`facets/frappe` when `root` is a bench, `facets/rust` when there are Cargo manifests), and what its Frappe apps offer.
 * `changedOnly` is about that last part alone, as in `pushAppApis`: the worker after an answer has sent it a moment ago (#card1717).
 * → `leftOut`: what is not in the index and why, a sentence each. A computer's own report is never refused, so whoever asked for it is told
 * (#card1797). The hooks say nothing.
 */
export async function pushIndex({ api, cfg, env = process.env, root, projectId, app = null, changedOnly = false, onPhase = () => {}, timeoutMs = 120_000 }) {
  // >>> RULE (#card1674): the code of a branch that nobody merged is not that of the project. `SKILL.md` tells Claude to run `phd index` after
  // new folders, so it is refused here for the command and for Claude's tool, as `phd docs sync` is.
  const place = await placeOf({ cfg, env, root, projectId });
  if (place !== root) throw new Fail(`This is a second working copy (git worktree) of ${printable(place)}, and the code index of the project comes from there. Merge this branch, then run phd index there.`);
  const id = encodeURIComponent(projectId), sent = [];
  const found = {}, facet = await scanBench(root, found);
  const wrong = app ? await notAnApp(app, root, facet) : null;
  if (wrong) throw new Fail(wrong);
  if (facet) {
    // The bench goes first: the answer names the project app of now, and that app is what is walked.
    await pushBench({ api, cfg, env, root, projectId, facet, timeoutMs });
    sent.push("facets/frappe");
  }
  const frappeApp = projectApp(env, projectId);
  const isOther = (dir) => hasOwnProject(dir, projectId, cfg.url, env);
  const t = await indexTarget(root, { facet, app, frappeApp, isOther });
  // on a branch from before its link a repository has no file that names its project (`findLink`)
  const isApart = (dir, entries) => entries.some((e) => e.name === LINK_FILE || e.name === ".git") && isOther(dir);

  const cacheFile = importCache(env, projectId, t.target);
  let cache = {};
  try { cache = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { /* first run */ }
  const built = await buildProjectIndex(t.target, { cache, skipDirs: t.skipDirs, from: t.from, isApart, onPhase });
  try { mkdirSync(path.dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify(built.cache)); } catch { /* a cache is optional */ }

  onPhase("sending");
  const { index, tooLarge } = fitting(built.index);
  // `bench`: asked for in the bench, so an app in `root` is what the person wants to see. Without it the dashboard keeps what it has.
  // `leftOut`: only what the limits took away. Which app belongs to another project is for the person in front of this computer (`linkedApp`).
  const capped = [...built.leftOut, ...tooLarge];
  await api.put(`/api/projects/${id}/index`, { index, ...who(cfg), root: t.target, ...(t.bench && { bench: t.bench }), ...(capped.length && { leftOut: capped }) }, { timeoutMs });
  sent.push("index");
  if (built.rust) { await api.put(`/api/projects/${id}/facets/rust`, { ...who(cfg), data: built.rust }, { timeoutMs }); sent.push("facets/rust"); }
  if (facet) appsTold(env, projectId, facet);
  told(env, projectId, root, { phd: agentVersion(), ...(facet && { own: ownApps(facet), app: frappeApp }) });
  updateState((s) => { delete projectState(s, projectId).indexTriedAt; }, env);      // it got through, so the next one waits for nothing (lib/upkeep.mjs)
  // and this with the services: one that got a project of its own since then is still in the index that went up.
  // >>> WHY one that is gone stays in the list: its sessions are not this project's, and nothing else says so (`hadOwnProject` in lib/sessions.mjs)
  // >>> WHY the apps of a bench too, which nobody walked beside its project app: on a branch from before the link of a client's app, only this list
  // knows that it has one (`findLink` in lib/project.mjs)
  const apps = (facet?.apps ?? []).filter((a) => !a.core).map((a) => `apps/${a.name}`).filter((rel) => isOther(path.join(root, rel)));
  const apart = [...built.apart.map((rel) => (t.app ? `apps/${t.app}/${rel}` : rel)), ...apps].map(one);
  updateState((s) => {
    const known = projectState(s, projectId), gone = (known.apart ?? []).filter((rel) => !existsSync(path.join(root, rel)));
    known.apart = [...new Set([...apart, ...gone])];
  }, env);
  stamp(env, projectId, "indexedAt");
  const apis = await pushAppApis({ api, cfg, env, root, projectId, facet, changedOnly, timeoutMs });
  if (apis.some((a) => !a.failed)) sent.push("app-api");
  const linked = t.linked ?? [], leftOut = [...capped, ...(facet ? benchCapped(facet, found) : []), ...linked.map(linkedApp)];
  return { target: t.target, app: t.app ?? null, linked, apart: built.apart, leftOut, sent, index, rust: built.rust, frappe: facet, apis, stats: built.stats };
}
