/**
 * One product, several services: what a master folder or a bench holds, and what `phd link --all` makes of each folder.
 * `phd git account --all` finds its folders here too, so both commands speak of the same ones.
 *
 * >>> RULE: nothing here writes, on this computer or in the dashboard. A person sees the plan first and says yes to it
 * (lib/commands/linkAll.mjs).
 *
 * >>> RESTRICTION: a folder can come from a downloaded archive, with a `.git/config` that runs programs. So every question about a
 * repository goes through lib/git.mjs, and the walk follows no link.
 */
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { commonGitDir, documentationGit, holdsRepository, remoteOf, repoRoot, submodulesAmong } from "./git.mjs";
import { isBench, isCoreApp, scanBench } from "./index/frappe.mjs";
import { IGNORE } from "./index/walk.mjs";
import { Fail, printable, wholeLetters } from "./log.mjs";
import { sameFolder } from "./masterRepo.mjs";
import { home } from "./paths.mjs";
import { activeLink, knownLinks, onlyOnBranch } from "./project.mjs";
import { describeRemote } from "./remoteUrl.mjs";
import { readOwnFile } from "./safeFiles.mjs";
import { manifestWanted } from "./stacks.mjs";
import { readState } from "./state.mjs";

const DEPTH = 3;              // folders below the master folder. What lies deeper is no service, and is only named and kept out of the new repository
const MOST = 30;              // repositories: with more it is the folder of everything, not of one product
const MOST_FOLDERS = 4000;    // looked into, for the same reason
const AT_ONCE = 6;            // repositories that Git is asked about at the same time

const ONE_PRODUCT = "This is meant for the folder of one product";
const runThere = (command) => `open the folder that holds the services of one product, and run ${command} there`;
/** Why a folder is left out. What to do then is for the command to say. */
export const LEFT = {
  none: "it has no Git repository of its own", bench: "a Frappe bench with no app of your own", link: "a link to a folder somewhere else",
  deep: "more than three folders below this one", unread: "phd may not look into it. It belongs to another user of this computer, or it is locked",
};
const FEW = 6;
/** Of many folders with one reason, the first ones and a line for the others (`more`). Only for the eye: in `.gitignore` each has its line. */
export function few(left) {
  const nth = new Map(), kind = (l) => `${l.why} ${!!l.part}`, count = (l) => left.filter((x) => kind(x) === kind(l)).length;
  return left.flatMap((l) => {
    const n = (nth.get(kind(l)) ?? 0) + 1, all = count(l);
    nth.set(kind(l), n);
    return all <= FEW || n < FEW ? [l] : n === FEW ? [{ why: l.why, part: l.part, more: all - FEW + 1 }] : [];
  });
}

/** Names in a sentence: "a, b and c", and of more than `most` the first ones and "3 more". */
export function listed(names, most = 4) {
  const some = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} more`] : names;
  return some.length < 2 ? some.join("") : `${some.slice(0, -1).join(", ")} and ${some.at(-1)}`;
}

const isDir = (p) => { try { return lstatSync(p).isDirectory(); } catch { return false; } };
/** Is `dir` the folder `inner`, or one above it? By their names, and where these do not say it, compared on the disk. */
export function holds(dir, inner) {
  const within = (outer, p) => p === outer || p.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);
  if (within(dir, inner)) return true;
  for (let cur = inner; ; cur = path.dirname(cur)) {
    if (sameFolder(dir, cur)) return true;
    if (within(cur, dir) || path.dirname(cur) === cur) return false;      // above `dir` there is nothing in it. On a disk in the network each question costs time
  }
}
async function benchAround(dir) {
  for (let cur = dir; ; cur = path.dirname(cur)) {
    if (await isBench(cur)) return cur;
    if (path.dirname(cur) === cur) return null;
  }
}

/** What to call a folder that holds all a person has: the home folder, or one around it. Null for every other one. */
export function wholeHome(dir, env) {
  let house = home(env);
  try { house = realpathSync(house); } catch { /* no such folder: nothing holds it */ }
  return !holds(dir, house) ? null : sameFolder(dir, house) ? "your home folder" : "a folder around your home folder";
}

/** The folder that `command` is about: the bench around `cwd`, or `cwd` itself. → `{ root, bench, repository, command }` */
export async function masterFolder(cwd, env, command = "phd link --all") {
  const here = path.resolve(cwd), tooWide = (dir) => wholeHome(dir, env);
  const bench = await benchAround(here);
  if (bench && !tooWide(bench)) return { root: bench, bench: true, repository: await isRepository(bench) || notClosed(bench), command };
  if (tooWide(here)) throw new Fail(`${ONE_PRODUCT}, and this is ${tooWide(here)}`, { fix: runThere(command) });
  const top = await repoRoot(here);
  // A home folder kept in Git (its settings files) is around everything, and says nothing about this folder.
  if (!top || tooWide(top)) return { root: here, bench: false, repository: notClosed(here), command };
  if (!sameFolder(top, here)) throw new Fail(`This folder is a part of the repository ${printable(top)}`, { fix: `run ${command} in that folder, or in the one around it that holds all services` });
  return { root: top, bench: false, repository: true, command };
}
/** Stops at a repository that is there and that Git does not open. Taken for "none", it would be made a second time. → false: no repository */
function notClosed(dir) {
  if (!holdsRepository(dir)) return false;
  throw new Fail("Git does not open the repository of this folder", { fix: "run git status here. It says why" });
}
async function isRepository(dir) {
  const top = await repoRoot(dir);
  return !!top && sameFolder(top, dir);
}

const program = manifestWanted();
/** A page alone is a document as often as a website, so `index.html` is no sign of a program here. */
const isProgram = (e, rel) => e.name !== "index.html" && program(e.name, rel ? `${rel}/${e.name}` : e.name, e.isDirectory());

/** Is no branch checked out? So stands a submodule after every clone. The pages of a project belong to a branch, so they wait (`syncDocs`). */
export const hasNoBranch = async (dir) => !(await documentationGit(dir))?.branch;

/**
 * The folders below, nearest first. Not into a repository, a hidden folder, or what the index leaves out (`IGNORE`). `links`: links to a
 * repository, which are only named. `most`: how deep it goes. No service lies below the third folder, and what does is for the plan to name.
 */
async function walk(root, command, most = Infinity) {
  const repositories = [], programs = [], benches = [], links = [], deep = [], deepBenches = [], unread = [];
  const queue = [{ dir: root, rel: "", depth: 0, inProgram: false }];
  for (let opened = 0; queue.length; opened++) {
    const { dir, rel, depth, inProgram } = queue.shift(), far = depth > DEPTH;
    if (opened > MOST_FOLDERS && far) break;
    if (opened > MOST_FOLDERS) throw new Fail(`More than ${MOST_FOLDERS.toLocaleString("en-US")} folders are in this one. ${ONE_PRODUCT}`, { fix: runThere(command) });
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch (e) {      // not ours to read. Of the folder itself, "no service is in it" would be false
      if (!depth) throw e;
      if (!far) unread.push(rel);
      continue;
    }
    let here = inProgram;
    if (depth) {
      if (entries.some((e) => e.name === ".git")) {
        if (far) { deep.push(rel); continue; }
        repositories.push(rel);
        if (repositories.length > MOST) throw new Fail(`More than ${MOST} repositories are in this folder. ${ONE_PRODUCT}`, { fix: runThere(command) });
        continue;
      }
      // every bench has `apps`. Asked about each of a thousand folders with pictures, the disk made every session start wait (#card1715)
      if (entries.some((e) => e.name === "apps") && await isBench(dir)) { (far ? deepBenches : benches).push(rel); continue; }
      if (!far && !here && entries.some((e) => isProgram(e, rel))) { programs.push(rel); here = true; }
    }
    // `vendor` or `build` is not looked through. With a repository of its own it is no output of a program, but a service that is called so.
    const relOf = (name) => (rel ? `${rel}/${name}` : name), isOne = (name) => existsSync(path.join(dir, name, ".git"));
    const wanted = entries.filter((e) => !e.name.startsWith(".") && (!IGNORE.has(e.name) || (e.isDirectory() && isOne(e.name)))).sort((a, b) => a.name.localeCompare(b.name));
    if (depth < most) for (const { name } of wanted.filter((e) => e.isDirectory())) queue.push({ dir: path.join(dir, name), rel: relOf(name), depth: depth + 1, inProgram: here });
    if (depth < DEPTH) links.push(...wanted.filter((e) => e.isSymbolicLink() && isOne(e.name)).map((e) => relOf(e.name)));
  }
  return { repositories, programs, benches, links, deep, deepBenches, unread };
}

/**
 * The services of a master folder. `loose`: no branch is checked out. A submodule below the third folder is a library that this repository
 * keeps on purpose, so it is not named.
 * → `{ services: [{ rel, dir, address, loose }], left: [{ rel, why, of? }] }`; `why` is "none" (no repository of its own), "copy" (another
 *   working copy of the repository in `of`), "bench", "link" (a link to a repository somewhere else), "deep" (a repository, or with
 *   `bench` a bench, below the third folder), "unread" (a folder that phd may not read) or "closed" (Git does not open it).
 */
export async function findServices({ root, repository, command }, walked = null) {
  const { repositories, programs, benches, links, deep, deepBenches, unread } = walked ?? await walk(root, command);
  const looked = [];
  for (let i = 0; i < repositories.length; i += AT_ONCE) {
    looked.push(...await Promise.all(repositories.slice(i, i + AT_ONCE).map(async (rel) => {
      const dir = await repoRoot(path.join(root, rel));
      if (!dir || !sameFolder(dir, path.join(root, rel))) return { rel };
      return { rel, dir, shared: await commonGitDir(dir), address: await remoteOf(dir), loose: await hasNoBranch(dir), copy: !isDir(path.join(dir, ".git")) };
    })));
  }
  const services = [], left = [], owner = new Map();
  if (repository) owner.set(await commonGitDir(root), "");
  // the first copy keeps the repository itself, and the others only point to it
  for (const s of [...looked].sort((a, b) => (a.copy ? 1 : 0) - (b.copy ? 1 : 0))) {
    if (!s.dir) left.push({ rel: s.rel, why: "closed" });
    else if (owner.has(s.shared)) left.push({ rel: s.rel, why: "copy", of: owner.get(s.shared) });
    else { owner.set(s.shared, s.rel); services.push({ rel: s.rel, dir: s.dir, address: s.address, loose: s.loose }); }
  }
  services.sort((a, b) => repositories.indexOf(a.rel) - repositories.indexOf(b.rel));
  const kept = repository ? await submodulesAmong(root, deep) : [];
  return { services, left: [...left, ...benches.map((rel) => ({ rel, why: "bench" })), ...links.map((rel) => ({ rel, why: "link" })), ...deep.filter((rel) => !kept.includes(rel)).map((rel) => ({ rel, why: "deep" })), ...deepBenches.map((rel) => ({ rel, why: "deep", bench: true })), ...unread.map((rel) => ({ rel, why: "unread" })), ...programs.map((rel) => ({ rel, why: "none" }))] };
}

/** The services of `findServices`, nearest first, with the benches that have no repository yet (`none`): `phd link --all` makes one for each (#card1669). */
export function withBenches({ services, left }, root) {
  const none = left.filter((l) => l.why === "bench").map(({ rel }) => ({ rel, dir: path.join(root, rel), address: null, loose: false, none: true }));
  const depth = (s) => s.rel.split("/").length;
  return [...services, ...none].sort((x, y) => depth(x) - depth(y) || x.rel.localeCompare(y.rel));
}

/**
 * The folders in the linked folder `root` that `phd link --all` would link and that nobody has seen there yet (#card1715). The same finding
 * and the same plan as there, with the projects that this computer knows: the dashboard is asked nothing. Nor is Git, as long as each
 * repository has its project. What was left out in the last run (`noteLeftOut`) is not named again.
 * >>> WHY only where a service is linked, or where that command ran: a repository inside any other project is a library as often.
 * `links`: what `knownLinks` said, when somebody asked already. `forCwd`: only a new folder around this one counts, so for the others Git is not asked.
 * → the ways to them, such as `["admin panel"]`. Throws where that command stops too, as in a folder that nobody may read.
 */
export async function newServices(root, { cfg, env, links = knownLinks(readState(env), cfg, env), forCwd = null }) {
  const state = readState(env), leftOut = state.links?.[root]?.leftOut;
  if (!leftOut && !links.some((l) => holds(root, l.root) && !sameFolder(l.root, root))) return [];
  if (await isBench(root) || wholeHome(root, env)) return [];
  const command = "phd link --all", isNew = (rel) => leftOut?.[rel] === undefined && !ownLink(path.join(root, rel), cfg, env);
  const near = await walk(root, command, DEPTH);
  const linked = new Set(links.map((l) => l.root)), unseen = [...near.repositories, ...near.benches].filter((rel) => !linked.has(path.join(root, rel)) && isNew(rel));
  if (!unseen.some((rel) => !forCwd || holds(path.join(root, rel), forCwd))) return [];
  const services = withBenches(await findServices({ root, repository: holdsRepository(root), command }, near), root);
  const folders = [{ rel: "", dir: root, address: await remoteOf(root) }, ...services].map((f) => ({ ...f, own: ownLink(f.dir, cfg, env) }));
  const ids = new Set([...Object.keys(state.projects), ...folders.flatMap((f) => f.own?.project ?? [])]);
  const projects = [...ids].map((id) => ({ id, name: state.projects[id]?.name ?? id, repoUrl: state.projects[id]?.gitAddress }));
  return planFolders({ folders, projects, elsewhere: elsewhereIn(state, links) }).folders.filter((f) => f.rel && f.does !== "out" && isNew(f.rel)).map((f) => f.rel);
}

/**
 * For `planFolders`: which other folder on this computer has the project? A folder inside `dir` that took its project is no other one:
 * `leftover` and `astray` put that right.
 */
export const elsewhereIn = (state, links) => (project, dir) => {
  const at = state.links?.[dir];
  if (at?.posted && at.projectId === project) return null;
  return links.find((l) => l.projectId === project && !holds(dir, l.root))?.root ?? null;
};

/**
 * The apps of a bench: the team's own and the ones of Frappe (`core`), each with the project that its own `.phd.json` names.
 * `skipped`: it has an address, and `bench update` still leaves it out. bench writes an app without an address into this file, and it
 * stays there after the address came. `found` counts them all (`scanBench`): the list ends at 80.
 */
export async function findApps(bench, cfg, env, found) {
  const skipped = (readOwnFile(path.join(bench, "sites", "excluded_apps.txt"), bench) ?? "").split(/\r?\n/).map((l) => l.trim());
  return (await scanBench(bench, found)).apps.map((a) => ({
    name: a.name, core: a.core, address: a.remoteUrl, project: ownLink(path.join(bench, "apps", a.name), cfg, env)?.project ?? null,
    skipped: !!a.remoteUrl && skipped.includes(a.name),
  }));
}

/** Apps of one's own that are links to a repository somewhere else. The report of a bench follows no link, so they are only named. */
export async function appLinks(bench) {
  const entries = await readdir(path.join(bench, "apps"), { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isSymbolicLink() && !isCoreApp(e.name) && existsSync(path.join(bench, "apps", e.name, ".git"))).map((e) => ({ rel: `apps/${e.name}`, why: "appLink" }));
}

/**
 * The bench around an app, when the bench itself is linked: `{ root, project }`, else null.
 * >>> RULE (#card1657): such an app belongs to the project of its bench. A link to that same project in the app takes the place of
 * the bench in Devices, in the report of Git and in the code index.
 */
export async function linkedBench(app, cfg, env) {
  const apps = path.dirname(app), bench = path.dirname(apps);
  if (path.basename(apps) !== "apps" || !await isBench(bench)) return null;
  const project = ownLink(bench, cfg, env)?.project;
  return project ? { root: bench, project } : null;
}

/** Does this folder itself hold a program, beside the ones in the folders below? */
export async function holdsProgram(dir) {
  try { return (await readdir(dir, { withFileTypes: true })).some((e) => isProgram(e, "")); } catch { return false; }
}

/**
 * Does this folder hold services, or is it a bench or an app in one? Never throws.
 * >>> RULE: a bench counts, also without a repository. Told that nothing is here, a person makes a repository around it, with the passwords
 * of its databases (#card1669).
 */
export async function holdsServices(cwd, env) {
  try {
    const master = await masterFolder(cwd, env);
    return master.bench || (await servicesIn(master)).length > 0;
  } catch { return false; }
}
const servicesIn = async (master) => withBenches(await findServices(master), master.root);

/**
 * Where to run `phd link --all` for a bench inside the linked folder `around`: there, because that connects the bench with the others as well.
 * In the bench itself when that folder does not reach it, as below the third folder.
 */
export async function whereToLink(around, bench, env) {
  try { return (await servicesIn(await masterFolder(around, env))).some((s) => sameFolder(path.join(around, s.rel), bench)) ? around : bench; } catch { return bench; }
}

/** The link of this very folder. → `{ project }`, `{ other: true }` (another dashboard, or nobody can say which) or null. With `branch` when only another branch has it (`findLink`) */
export function ownLink(dir, cfg, env) {
  const { link, found } = activeLink(dir, cfg, env), at = link ?? found;
  if (!at || !sameFolder(at.root, dir)) return null;
  return { ...(link ? { project: link.project } : { other: true }), ...(onlyOnBranch(at) && { branch: at.branch }) };
}

/** Two names that differ only in capital letters and signs are one name to the dashboard (`slugify` in its projects route). */
export const nameKey = (name) => name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || name.toLowerCase();
/** A folder's name as a person reads it: no signs that a terminal would act on, one space between words. */
export const plainName = (name) => printable(name.normalize("NFC").replace(/\s+/g, " ")).trim();
/** The dashboard takes 200 characters as the name of a project or a group and as a role (its src/lib/projectTexts.ts). A folder's name can have 255. */
const MOST_NAME = 200;
/**
 * A name that phd makes from the names of folders: the product, then the service (`role`), then a number when somebody has that name.
 *
 * >>> RULE: never longer than the dashboard takes. Nobody typed it, so a refusal would leave the folder without a project, on every run
 * (#card1797). `first` gives way, because the end tells two services apart. What a person types is not cut: the dashboard answers it.
 */
export function madeName(first, role = "", no = "") {
  const end = plainName(`${wholeLetters(plainName(role), MOST_NAME - 10)} ${no}`);
  return plainName(`${wholeLetters(plainName(first), MOST_NAME - (end ? end.length + 1 : 0))} ${end}`);
}
/** How a person reads that a name was cut. What is cut comes after it. */
export const NAME_CUT = `${MOST_NAME} characters is the most for a name, so`;
/** `github.com/demo-work/backend`: how two spellings of one address are known as one, here and in the dashboard (`repoSlug`). */
export const shortAddress = (url) => describeRemote(url).webUrl?.replace(/^https:\/\//, "") ?? null;
const addressKey = (url) => shortAddress(url)?.toLowerCase() ?? null;
const addressesOf = (p) => [p.repoUrl, p.githubUrl, p.gitlabUrl].map(addressKey).filter(Boolean);
/** The repository that the dashboard has for this project, when it is another one than `address`. The dashboard keeps its own (`connectRemote`). */
export const otherRepository = (p, address) => (addressKey(address) && addressesOf(p).length && !addressesOf(p).includes(addressKey(address)) ? shortAddress(p.repoUrl) ?? addressesOf(p)[0] : null);

/** What a service is called beside the others: the name of its folder, or the way to it when two folders have one name. */
function rolesOf(services) {
  const last = (rel) => plainName(path.posix.basename(rel)) || "service", count = new Map();
  for (const s of services) count.set(nameKey(last(s.rel)), (count.get(nameKey(last(s.rel))) ?? 0) + 1);
  return new Map(services.map((s) => [s, count.get(nameKey(last(s.rel))) > 1 ? plainName(s.rel.replaceAll("/", " ")) : last(s.rel)]));
}

/**
 * What becomes of each folder.
 *
 * >>> RULE: one project belongs to one folder. The dashboard keeps one folder of a computer for each project, so a second one would take it
 * from the first. And what is sure comes first: what the person chose, then `.phd.json`, the Git address, the path, and the
 * name last.
 *
 * >>> WHY it does not ask `/api/agent/resolve` for each folder: that answers with the project of the folder AROUND when it
 * knows nothing better. As soon as the master folder is linked, every new service in it would belong to the master's project.
 *
 * @param {object} o
 * @param {{ dir: string, rel: string, address: string | null, own: object | null, takenOut?: string }[]} o.folders   the master folder first (`rel` is "")
 * @param {object[]} o.projects       what `GET /api/projects` serves
 *   `takenOut`: when a person took it out of the product
 * @param {Map<string, object>} o.choices   dir → `{ out }`, `{ project }` (an id), `{ name }` or `{ back }`: what the person typed
 * @param {(project: string, dir: string) => string | null} o.elsewhere   the other folder on this computer that has the project
 * @returns {{ product: string, folders: object[] }}   each folder with `role`, `does` ("linked", "join", "new" or "out"), and with it
 *   `project` and `by`, `name` (`cut`: it is shorter than the names of the folders), or `why` with `of` (the folder that has it) or `at`
 *   (its path). `astray`: its own `.phd.json` names the project of the master folder
 */
export function planFolders({ folders, projects, choices = new Map(), elsewhere = () => null }) {
  const [master, ...services] = folders, roles = rolesOf(services);
  const plan = folders.map((f) => ({ ...f, role: f === master ? "master folder" : roles.get(f) }));
  const usedBy = new Map(), open = () => plan.filter((f) => !f.does);
  const give = (f, project, does, by) => {
    const other = usedBy.get(project.id), at = other ? null : elsewhere(project.id, f.dir);
    if (other) return Object.assign(f, { does: "out", why: "copy", of: other.rel, project });
    if (at) return Object.assign(f, { does: "out", why: "elsewhere", at, project });
    usedBy.set(project.id, f);
    return Object.assign(f, { does, by, project });
  };

  for (const f of plan) {
    const c = choices.get(f.dir);
    if (f.takenOut && !f.own && !c) Object.assign(f, { does: "out", why: "takenOut" });
    else if (c?.out) Object.assign(f, { does: "out", why: "chosen" });
    else if (c?.project) give(f, projects.find((p) => p.id === c.project), "join", "choice");
    else if (c?.name) Object.assign(f, { does: "new", name: c.name });
  }
  /**
   * Does this service name the project of the master folder, and is no copy of its repository? Then the link is not a person's choice:
   * until agent 0.3.6 `phd link` in a new service took the project of the folder around it (#card1610). So it does not count.
   */
  const astray = (f) => f !== plan[0] && !!f.own.project && f.own.project === master.own?.project && !(f.address && addressKey(f.address) === addressKey(master.address));
  for (const f of open()) {
    if (!f.own) continue;
    const project = projects.find((p) => p.id === f.own.project);
    if (project && astray(f)) f.astray = true;
    else if (project) give(f, project, "linked", "link");
    else Object.assign(f, { does: "out", why: f.own.other ? "dashboard" : "gone" });
  }
  const seen = new Map(plan.filter((f) => f.does && f.does !== "out" && f.address).map((f) => [addressKey(f.address), f]));
  for (const f of open()) {
    const key = addressKey(f.address);
    if (!key) continue;
    if (seen.has(key)) { Object.assign(f, { does: "out", why: "copy", of: seen.get(key).rel }); continue; }
    seen.set(key, f);
    const all = projects.filter((p) => addressesOf(p).includes(key)), project = all.find((p) => !usedBy.has(p.id)) ?? null;
    if (project) give(f, project, "join", "address");
  }
  /** A project that has another Git address is about another repository, whatever its path or name says. */
  const fits = (f, p) => !usedBy.has(p.id) && !(f.address && addressesOf(p).length);
  for (const f of open()) {
    const project = projects.find((p) => p.rootPath && p.rootPath.replace(/\/+$/, "") === f.dir && fits(f, p));
    if (project) give(f, project, "join", "path");
  }

  const planned = new Set(plan.filter((f) => f.does === "new").map((f) => nameKey(f.name)));
  /** `parts(0)` is what `madeName` makes the wanted name of, `parts(1)` and higher the next one while somebody has it. */
  const settle = (f, parts) => {
    let i = 0, name = madeName(...parts(0));
    const same = projects.find((p) => nameKey(p.name) === nameKey(name));
    if (same && !planned.has(nameKey(name)) && fits(f, same) && !elsewhere(same.id, f.dir)) return give(f, same, "join", "name");
    const taken = () => planned.has(nameKey(name)) || projects.some((p) => nameKey(p.name) === nameKey(name));
    while (taken()) name = madeName(...parts(++i));
    planned.add(nameKey(name));
    return Object.assign(f, { does: "new", name, cut: name !== plainName(parts(i).join(" ")) });
  };
  const folder = plainName(path.basename(master.dir)) || "My product", first = plan[0];
  if (!first.does) settle(first, (i) => [folder, i ? "master folder" : "", i > 1 ? i : ""]);
  const product = first.does === "new" ? first.name : first.project && first.does !== "out" ? plainName(first.project.name) : folder;
  for (const f of open()) {
    // "shop-backend" in the folder "shop" has the name of the product already
    const twice = nameKey(f.role).startsWith(`${nameKey(product)}-`);
    settle(f, (i) => [twice ? "" : product, f.role, i ? i + 1 : ""]);
  }
  return { product: madeName(product), folders: plan };
}

/**
 * The group that connects them: the one of the master folder, else the one most services are in, else an empty one with the name of the
 * product (a run that was cut off left it), else a new one.
 * → null when there is nothing to connect, or `{ id, name, joins: [folder], stays: [{ folder, group }] }`; `id` null is a new group
 */
export function planGroup({ product, folders, groups }) {
  const members = folders.filter((f) => f.does !== "out");
  if (members.length < 2) return null;
  const count = new Map();
  for (const f of members) if (f.project?.groupId) count.set(f.project.groupId, (count.get(f.project.groupId) ?? 0) + 1);
  const mine = folders[0].does === "out" ? null : folders[0].project?.groupId, most = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  const known = (id) => groups.find((g) => g.id === id) ?? (id ? { id, name: product } : null);
  const group = known(mine) ?? known(most) ?? groups.find((g) => !g.members?.length && nameKey(g.name) === nameKey(product)) ?? { id: null, name: product };
  return {
    id: group.id, name: plainName(group.name),
    joins: members.filter((f) => !f.project?.groupId && !f.apart),
    stays: members.filter((f) => f.project?.groupId && f.project.groupId !== group.id).map((f) => ({ folder: f, group: plainName(known(f.project.groupId).name) })),
  };
}
