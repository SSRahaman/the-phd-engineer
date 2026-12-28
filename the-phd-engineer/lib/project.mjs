/**
 * Which dashboard project is this folder? — the `.phd.json` link file and what surrounds it.
 *
 * `.phd.json` lives at the repo root (for a Frappe bench: the bench root, or an app's own repo
 * root) and is meant to be COMMITTED: `{ "project": "<id>", "url": "<dashboard url>" }`. Clone
 * the repo on a second machine, sign in there, and every hook already knows the project.
 *
 * >>> RESTRICTION: `.phd.json` is written by whoever committed it, so it is treated as a CLAIM,
 * not as configuration. It holds no secret, and its `url` can never redirect a credential: when
 * it names a different dashboard than the one this machine signed in to, the folder is treated as
 * NOT LINKED (`activeLink` → reason "other-dashboard"). Otherwise a cloned repository could point
 * the agent at someone else's server and be handed the device token by the first hook.
 * A `.phd.json` that is a symbolic link out of the checkout is "not linked" too; one that points
 * to a `.json` file inside the checkout that git tracks is read. Neither is ever written through
 * (lib/safeFiles.mjs): `phd link` would otherwise overwrite whatever file the link points to. When
 * a linked `.phd.json` already names the project and dashboard, `phd link` has nothing to write.
 */
import { lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sameDashboard } from "./config.mjs";
import { onBranches, ownFolder, repoRoot } from "./git.mjs";
import { appOf, benchContext, isBenchOrApp } from "./index/frappe.mjs";
import { detectStacks, frameworkOf } from "./stacks.mjs";
import { Fail, printable, spoken } from "./log.mjs";
import { sameFolder } from "./masterRepo.mjs";
import { fileState, readOwnFile, whyNot } from "./safeFiles.mjs";
import { readState, updateState } from "./state.mjs";

export const LINK_FILE = ".phd.json";
const PROJECT_ID = /^[A-Za-z0-9._-]{1,200}$/;
const there = (file) => { try { lstatSync(file); return true; } catch { return false; } };
/** >>> WHY without the mark: some editors on Windows put one before the first letter. The folder counted as not linked then, and nothing said why (#card1797). */
const parseJson = (text) => { try { return JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return null; } };

/** What a `.phd.json` says: `{ project, url }`, or null when phd can use nothing in it. */
function claimIn(text) {
  const j = text === null ? null : parseJson(text);
  return j && typeof j.project === "string" && PROJECT_ID.test(j.project) ? { project: j.project, url: typeof j.url === "string" ? j.url : "" } : null;
}
/** Do two links name the same project? The same id at another dashboard is another project. */
export const sameLink = (a, b) => a?.project === b?.project && (!a?.url || !b?.url || sameDashboard(a.url, b.url));

/**
 * The link of the nearest folder at or above `startDir` that has one. → `{ root, file, project, url }` or null.
 *
 * >>> RULE (#card1798): the link belongs to the repository, not to the branch that is checked out. A branch from before it does not have the file, and
 * what was done there went to the project of the folder around, also from a client's folder that is linked to another dashboard. So with `env`
 * the link of another branch counts, and has `branch`: its name, or null when Git did not say which one (`onlyOnBranch`).
 * `project` is null when nobody can say more than that this folder has a link of its own. It is never the folder around it.
 */
export function findLink(startDir, env) {
  let state = null;
  return nearest(path.resolve(startDir || "."), env && (() => (state ??= readState(env))));
}
function nearest(dir, notes) {
  for (let i = 0; i < 40; i++) {
    const link = linkIn(dir, notes), up = path.dirname(dir);
    if (link !== undefined) return link;   // an unreadable link file is "not linked" (null), not "keep looking in the parent repo"
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/**
 * The link of this very folder. Undefined: it has none. Null: it has one that says nothing.
 * >>> RULE (#card1715): Git is asked only about a folder that had a link, as the notes of this computer say. An app of a bench and a service
 * without a project of its own have none either, and there no hook waits for Git before its request.
 */
function linkIn(dir, notes) {
  const file = path.join(dir, LINK_FILE);
  if (there(file)) {
    const claim = claimIn(readOwnFile(file, dir));    // null for a link out of this folder: "not linked", like an unreadable file
    return claim && { root: dir, file, ...claim };
  }
  const noted = notes && there(path.join(dir, ".git")) ? noteOf(notes(), dir) ?? noteOf(notes(), homeOf(dir)) : null;
  if (!noted) return undefined;
  const found = onBranches(dir, LINK_FILE);
  if (!found) return { root: dir, file, ...noted, branch: null };
  if (!found.length) return undefined;
  const claims = found.map((b) => ({ ...b, ...claimIn(b.text) })).filter((c) => c.project), link = claims.find((c) => sameLink(c, noted)) ?? claims[0];
  if (!link) return null;
  // one that names the project of the folder around it is no link of its own: a worktree, or an app of a bench that an older phd linked (#card1657)
  const up = path.dirname(dir);
  if (up !== dir && sameLink(link, nearest(up, notes))) return undefined;
  const { branch } = claims.find((c) => c.usual && sameLink(c, link)) ?? link;
  return { root: dir, file, project: link.project, url: link.url, branch };
}

/** One text for one folder: the disk of a Mac can write "é" as two signs. */
export const one = (dir) => dir.normalize("NFC");
/** What this computer noted about the link of this very folder, or null. `project` is null when only the code index of the folder around it says that there was one. */
function noteOf({ links, projects }, dir) {
  if (!dir) return null;
  const [, own] = Object.entries(links ?? {}).find(([at, l]) => l.projectId && one(at) === one(dir)) ?? [];
  if (own) return { project: own.projectId, url: own.url ?? "" };
  return Object.values(projects).some((p) => foldersApart(p).some((at) => one(at) === one(dir))) ? { project: null, url: "" } : null;
}
/** The folders that the last code index of a project left out, because they had a link of their own (`pushIndex` in lib/push.mjs). */
export const foldersApart = ({ told, apart } = {}) => (told?.root && apart ? apart.map((rel) => path.join(told.root, rel)) : []);
/**
 * The notes name the repository's own folder. In a second working copy (`git worktree`) `.git` is a file that says where that one is. Null in any
 * other folder, and in a copy inside that very folder, where Claude Code makes them: the folder around it is the next one, and Git need not be asked.
 */
function homeOf(dir) {
  try {
    const at = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+\s*$/.exec(readFileSync(path.join(dir, ".git"), "utf8"))?.[1], home = at && path.resolve(dir, at);
    return home && !one(dir).startsWith(one(home) + path.sep) ? home : null;
  } catch { return null; }
}

/**
 * Is the file of this link on another branch only?
 * >>> RULE (#card1798): then phd writes nothing into the folder: no `.phd.json`, no `.phd/SOP.md`, no line in `CLAUDE.md` and no page. The other branch has
 * these files, and `git switch` stops at each one that Git does not know here, also when it says the very same.
 */
export const onlyOnBranch = (link) => link?.branch !== undefined;
/** For a sentence: where that link is, and what a person does to have its file here. >>> RULE: it says that everything comes along. Into an old release branch nobody wants that by surprise. */
export const branchOf = ({ branch }) => (branch ? `the branch ${printable(branch)}` : "another branch");
export const bringsLink = ({ branch }) => `${branch ? `run git merge ${spoken(printable(branch))}` : "merge that branch"}. That brings all other work of that branch here too`;

/**
 * The link this machine will ACT on.
 * @returns {{ link: object | null, reason: null | "not-linked" | "other-dashboard", found?: object }}   `found`: the link that it does not act on. Without a `url` nobody can say what it names
 */
export function activeLink(dir, cfg, env) {
  const link = findLink(dir, env);
  if (!link?.project) return { link: null, reason: "not-linked", ...(link && { found: link }) };
  if (link.url && cfg.url && !sameDashboard(link.url, cfg.url)) return { link: null, reason: "other-dashboard", found: link };
  return { link, reason: null };
}

/**
 * Write `.phd.json`, keeping any extra keys a person added to it. Never through a link.
 * → `{ file, written }`: `written` false when a linked `.phd.json` already says exactly this.
 */
export function writeLink(root, { project, url }) {
  const file = path.join(root, LINK_FILE);
  const state = fileState(file, root);
  if (state === "link") {
    const cur = parseJson(readOwnFile(file, root) ?? "");
    if (cur?.project === project && typeof cur.url === "string" && sameDashboard(cur.url, url)) return { file, written: false };
  }
  if (state !== "file" && state !== "absent") {
    throw new Fail(`${file} ${whyNot(file, root)}, so phd will not write to it — that would change ${state === "link" ? "the file it points to" : "something that is not this project's link file"}`, { fix: `delete ${file}, then run: phd link` });
  }
  const text = readOwnFile(file, root);
  const prev = text === null ? null : parseJson(text);
  const next = { ...(prev && typeof prev === "object" && !Array.isArray(prev) ? prev : {}), project, url };
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  return { file, written: true };
}

/** What a person added to `.phd.json` beside the two keys of phd. Null: nothing. */
export function ownKeys(root) {
  const { project: _p, url: _u, ...rest } = parseJson(readOwnFile(path.join(root, LINK_FILE), root) ?? "") ?? {};
  return Object.keys(rest).length ? rest : null;
}

/** Take the link away. Keys that a person added stay, in a file that links nothing. Never through a link: `whyLocked` (lib/unlink.mjs) says that first. */
export function removeLink(root) {
  const file = path.join(root, LINK_FILE), rest = ownKeys(root);
  if (fileState(file, root) !== "file") return;
  if (rest) writeFileSync(file, JSON.stringify(rest, null, 2) + "\n"); else unlinkSync(file);
}

/**
 * Where `.phd.json` belongs for a working directory: the bench root when `cwd` IS a bench (a
 * bench is not a git repository — its apps are), otherwise the git repository root, otherwise
 * `cwd` itself.
 */
export async function detectRoot(cwd) {
  const dir = path.resolve(cwd);
  const bench = await benchContext(dir);
  if (bench && bench.app === null) return dir;
  return (await repoRoot(dir)) ?? dir;
}

/**
 * Best guess at the framework, for `phd link --create` (values: the rows of `stacks/registry.json`
 * marked `framework`, which the dashboard's `src/lib/frameworks.ts` lists; `other` when none fits).
 *
 * >>> WHY it only asks lib/stacks.mjs: this function used to hold its own list of signals, and it
 * disagreed with the index and the dashboard about what a project is. Now the registry's rank
 * decides: the most specific stack wins (Django over a `package.json` next to it, a bench over
 * anything inside it), and a row added to the registry is recognised here with no code change.
 */
export async function detectFramework(root) {
  return frameworkOf(await detectProjectStacks(root));
}

/**
 * Everything lib/stacks.mjs can say about a folder: its stacks, the skills to read, the cautions.
 * One place hands it the Frappe check, so `phd link --create` and `phd skills which` can never
 * disagree about what a folder is.
 */
export async function detectProjectStacks(root) {
  return detectStacks(root, { special: { frappe: isBenchOrApp } });
}

/**
 * For a linked folder: is it (inside) a bench, and which app is the session standing in?
 * `app` is only reported when the project is the BENCH's — an app that is linked as its own project
 * is the whole project, there is nothing to narrow. `folder` names the app in both cases.
 * >>> WHY not the name of the folder: in a second working copy beside its app (`apps/hr_fix`) Claude heard none of the app's rules and
 * cards, and what it wrote down for an app `hr_fix` stood on no page (#card1717).
 */
export async function benchScope(linkRoot, cwd, env) {
  const ctx = await benchContext(cwd);
  if (!ctx) return { bench: null, app: null, folder: null };
  const root = path.resolve(linkRoot), whole = findLink(ctx.bench, env);
  // `phd link` up to 0.3.6 wrote the project of the bench into the folder of an app too: that is still one app of it (#card1658)
  const part = root === ctx.bench || (whole?.root === ctx.bench && whole.project === findLink(root, env)?.project);
  const name = ctx.app && await appOf(ctx.bench, ctx.app);
  return { bench: ctx.bench, app: part ? name : null, folder: name };
}

/**
 * Which folder of this computer stands for the project of `root`: in Devices, for its pages, for the state of Git? `root` itself, but in a
 * second working copy (`git worktree`) the repository's own folder. What is made in a worktree belongs to the project after the merge, and
 * Claude Code makes one by itself (#card1674).
 * >>> RULE: a person who ran `phd link` in the worktree has decided (`byHand`): it stands for itself. So does one whose repository has no
 * folder of its own, or one that is not linked to this project. `leaving`: that person now unlinks it.
 */
export async function placeOf({ cfg, env, root, projectId, leaving = false }) {
  const links = readState(env).links ?? {}, names = (dir) => Object.keys(links).filter((at) => links[at].projectId === projectId && sameFolder(at, dir));
  if (!leaving && names(root).some((at) => links[at].byHand)) return root;      // also over a symbolic link: what a person decided is about the folder, not about its name
  const own = await ownFolder(root);
  if (!own) return root;
  const { link } = activeLink(own, cfg, env), linked = link?.project === projectId;
  const { bench, app } = linked ? await benchScope(link.root, own, env) : {};
  if (app) return bench;      // an app with the `.phd.json` of its bench: the bench has the place
  // As this computer calls that folder already: another way to it is another folder for the dashboard. And the branch there can be older than its `.phd.json`
  return names(own)[0] ?? (linked ? link.root : root);
}

/**
 * Remember (machine-locally) that `root` is a linked checkout. `phd sync --all` and the `.claude`
 * files report walk this list — it is how they know every project on this machine without
 * scanning the disk. A cache like everything else in state.json: hooks re-add the folder that stands for the project (`placeOf`).
 */
export function rememberLink(env, { root, projectId, url }) {
  updateState((s) => {
    s.links ??= {};
    const prev = s.links[root];
    if (prev?.projectId === projectId && prev?.url === url) return;
    const { leftOut, connected } = prev ?? {};      // what a person decided in this folder outlives the link (`noteTakenOut` in lib/state.mjs)
    s.links[root] = { projectId, url, at: new Date().toISOString(), leftOut, connected };
  }, env);
}

export function forgetLink(env, root) {
  updateState((s) => { if (s.links) delete s.links[root]; }, env);
}

/**
 * Roots in state that are STILL linked to this dashboard: on the disk, and with `env` also on another branch (`branch`, as in `findLink`). → [{ root, projectId }]
 * `near(root)` false: this is one of the other folders on this computer, and only the file on the disk counts for it, as without `env`. Git is not asked.
 * >>> RULE: never its note instead. That one outlives a link that somebody took out by hand, and nothing may go out from such a folder.
 */
export function knownLinks(state, cfg, env, near = () => true) {
  const out = [];
  for (const root of Object.keys(state.links ?? {})) {
    const link = linkIn(root, env && near(root) && (() => state));
    if (!link?.project || (link.url && cfg.url && !sameDashboard(link.url, cfg.url))) continue;
    out.push({ root, projectId: link.project, ...(onlyOnBranch(link) && { branch: link.branch }) });
  }
  return out;
}
