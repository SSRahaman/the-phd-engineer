/**
 * `phd link --all [--check] [--yes]`: a folder with several services, or a Frappe bench, linked in one go.
 *
 * lib/services.mjs finds the folders and works out the plan, `tieFolder` (link.mjs) has the steps for one folder. This file shows the
 * plan, asks once, and carries it out.
 *
 * >>> RULE: nothing changes before the answer, on this computer or in the dashboard. Up to there it reads files and sends GET.
 * Registering the computer (`withDevice`) is a write, so it waits as well.
 *
 * >>> RULE: a run can end at any moment, and the same command does the rest. So every step leaves something behind by which
 * the next run knows it (`.phd.json`, `posted`, the times in state.json, the group on the project), and nothing is made
 * under a second name. A new step here needs such a sign too, or a second run repeats it for ever.
 */
import { constants } from "node:os";
import path from "node:path";
import { explain, hopeless } from "../api.mjs";
import { cachedAt, LOST_AFTER, passing, syncDocs } from "../documentation.mjs";
import { leftOutAmong, remoteOf } from "../git.mjs";
import { benchContext, isBench } from "../index/frappe.mjs";
import { tryLock } from "../lock.mjs";
import { b, bad, dim, err, Fail, ok, printable, say, shownWidth, warn } from "../log.mjs";
import { leaveOut, makeRepository, notLeftOut, notSearched, passwordsInGit, sameFolder, takesTooMuch } from "../masterRepo.mjs";
import { lockDir } from "../paths.mjs";
import { liveLine, plural } from "../progress.mjs";
import { branchOf, knownLinks, onlyOnBranch } from "../project.mjs";
import { IGNORE } from "../index/walk.mjs";
import { pushGit, pushIndex } from "../push.mjs";
import { startReceiver } from "../receiver.mjs";
import { appLinks, elsewhereIn, few, findApps, findServices, hasNoBranch, holdsProgram, LEFT, listed, madeName, masterFolder, NAME_CUT, nameKey, otherRepository, ownLink, plainName, planFolders, planGroup, shortAddress, withBenches } from "../services.mjs";
import { noteLeftOut, projectState, readState, updateState } from "../state.mjs";
import { ask, interactive, signedIn, withDevice } from "./context.mjs";
import { createProject, notImported, pick, tieFolder } from "./link.mjs";

const AGAIN = "run phd link --all again. It goes on from here, and what is done stays as it is";
const DECIDE = "phd docs status in this folder says what to decide";
const GUIDE = "The Guide in the dashboard has the steps: Several services in one folder";

// names of folders and of projects come from somewhere else: printed only through printable()
const nameOf = (f) => (f.more ? plural(f.more, "more folder") : f.rel ? printable(f.rel) : "This folder");
const shown = (p) => `${plainName(p.name)} #${printable(p.ref)}`;

const namesOf = (rels) => listed(rels.map((rel) => printable(rel)));
const inText = (folders) => listed(folders.map((f) => (f.rel ? nameOf(f) : "this folder")));

export async function linkAll({ check, yes }, ctx) {
  const { cfg, api } = signedIn(ctx);
  const seen = await look(ctx, cfg, api), choices = new Map();
  let plan = planOf(seen, choices);
  const asks = !check && !yes && interactive();
  show(seen, plan, asks);
  const taken = plan.folders.some((f) => f.why === "takenOut" || f.apart);
  if (!plan.work && !(taken && asks)) {
    if (!check) noteOut(ctx.env, plan);
    const some = plan.folders.some((f) => f.does !== "out");
    return say(`  ${some ? `Everything ${leftOutOf(seen, plan).length ? "else " : ""}is linked already` : "None of these folders is linked to this dashboard"}. Nothing was changed.\n`);
  }
  if (check) return say("  This was only a look. Nothing was changed. To do it: phd link --all\n");
  if (!yes) {
    if (!asks) throw new Fail("Nothing was changed, because nobody can answer here", { fix: "phd link --all --yes     does what is shown above\n       To choose a name or a project, run phd link --all in a terminal" });
    for (;;) {
      const { work } = plan, answer = await ask(work ? "  Go on? y for yes, n for no, or a number to change one: " : "  A number, or Return to change nothing: ");
      if (work && /^y(es)?$/i.test(answer)) break;
      if (/^no?$/i.test(answer) || (!work && !answer)) { noteOut(ctx.env, plan, true); return say("\n  Nothing was changed.\n"); }
      const folder = /^\d+$/.test(answer) ? plan.folders[Number(answer)] : null;
      if (!folder) { say(`  Type ${work ? "y, n or one of the numbers in the list" : "one of the numbers in the list, or press Return"}.`); continue; }
      if (folder.why === "takenOut" || folder.apart) choices.set(folder.dir, { back: true });      // its number alone takes it back
      else if (!await change(folder, seen, plan, choices)) continue;
      plan = planOf(seen, choices);
      show(seen, plan, asks);
    }
  }
  for (const f of yes ? [] : plan.folders.filter((f) => f.askApp.length)) f.app = await chooseApp(f);
  await alone(ctx.env, async () => { try { await carryOut(seen, plan, ctx, cfg, api); } finally { noteOut(ctx.env, plan); } });
}

/**
 * What this run showed and left without a project: no session calls it new (#card1715). And which projects are connected now, or were until
 * somebody took them out in the dashboard (#card1716). `all`: nothing was carried out.
 * >>> RULE: only after an answer, or when there is nothing to ask. A look with --check is as often Claude's as a person's.
 */
const noteOut = (env, { folders, group }, all = false) => noteLeftOut(env, folders[0].dir, folders.filter((f) => !f.own && (all || f.does === "out")).map((f) => f.rel),
  folders.filter((f) => f.apart || (f.project?.groupId && f.project.groupId === group?.id)).map((f) => f.project.id));

/**
 * >>> RULE: one run at a time on this computer. Two windows at once made half of the projects each, and a group each: the product stayed
 * divided, and the next run called that done. What a run leaves that was killed is taken over at once (lib/lock.mjs).
 */
async function alone(env, work, command = "phd link --all") {
  const lock = tryLock(path.join(lockDir(env), "link-all.lock"));
  if (!lock) throw new Fail("phd link --all or phd unlink is at work in another window already. Nothing was changed here", { fix: `wait until it is done, then run ${command} again. It does what is left` });
  const beat = setInterval(() => lock.touch(), 30_000);
  beat.unref();
  try { await work(); } finally { clearInterval(beat); lock.release(); }
}

/** Everything the plan needs. Only reads. */
async function look({ env, cwd }, cfg, api) {
  const line = liveLine();
  try {
    line.show("  Looking through this folder…");
    const master = await masterFolder(cwd, env), found = master.bench ? { services: [], left: [] } : await findServices(master);
    if (!master.bench) nothingToConnect(master, found);
    const services = withBenches(found, master.root);      // a bench without a repository gets it here, as in its own run
    line.show("  Asking the dashboard for its projects…");
    const [projects, groups] = await Promise.all([api.get("/api/projects"), api.get("/api/groups")]);
    const state = readState(env), links = knownLinks(state, cfg, env);
    const folders = [{ rel: "", dir: master.root, address: master.repository ? await remoteOf(master.root) : null, loose: master.repository && await hasNoBranch(master.root), none: !master.repository }, ...services];
    for (const f of folders) { f.own = ownLink(f.dir, cfg, env); f.bench = await benchIn(f, cfg, env); }
    // Where nothing is linked any more, the person begins anew.
    const { leftOut, connected } = (folders.some((f) => f.own) && state.links?.[master.root]) || {};
    for (const f of folders) f.takenOut = leftOut?.[f.rel];
    const left = [...found.left.filter((l) => l.why !== "bench"), ...folders.flatMap((f) => (f.bench?.links ?? []).map((l) => ({ ...l, rel: path.posix.join(f.rel, l.rel) })))];
    // Folders with a repository of their own are never a part of this one. A folder without one is, unless this repository is new or leaves it out.
    const without = left.filter((l) => l.why === "none"), out = master.repository ? await leftOutAmong(master.root, without.map((l) => l.rel)) : null;
    for (const l of without) l.part = master.repository && !out?.includes(l.rel);
    const inside = [...services, ...left.filter((l) => !l.part && !["link", "appLink", "unread"].includes(l.why))].map((s) => s.rel);      // to Git a link is no folder, and of a folder nobody can read it takes nothing
    return {
      env, cfg, master, left, projects, groups, state, inside, folders, connected: connected ?? [],
      open: master.repository && !master.bench ? await notLeftOut(master.root, inside) : [],
      hidden: master.repository && !master.bench ? await notSearched(master.root, services.map((s) => s.rel)) : [],
      elsewhere: elsewhereIn(state, links),
    };
  } finally { line.clear(); }
}

/** What a bench holds, and what its repository would take. Null for another folder. The same questions when the command runs in it and when it runs in the folder around it. */
async function benchIn({ rel, dir, none }, cfg, env) {
  if (!await isBench(dir)) return null;
  const found = {}, apps = await findApps(dir, cfg, env, found);
  return {
    apps, all: found.apps, links: await appLinks(dir),
    tooMuch: !none && await takesTooMuch(dir), hidden: none ? [] : await notSearched(dir, ["apps"]),
    passwords: none && !rel ? [] : await passwordsInGit(dir),      // without a repository of its own they can be in the one of this folder
  };
}

/** No service at all. One repository for everything is still a plan of one line; for the rest, say what to do first. */
function nothingToConnect(master, { services, left }) {
  const without = left.filter((l) => l.why === "none"), benches = left.filter((l) => l.why === "bench"), [bench] = benches;
  // A folder that somebody made for one bench alone is no product.
  if (services.length || benches.length > 1 || (bench && (without.length || master.repository))) return;
  const deep = left.find((l) => l.why === "deep"), unread = left.filter((l) => l.why === "unread"), closed = left.filter((l) => l.why === "closed");
  if (closed.length) throw new Fail(`Git does not open the ${closed.length > 1 ? "repositories" : "repository"} in this folder: ${listed(closed.map(nameOf))}`, { fix: `run git status in ${closed.length > 1 ? "one of them" : "it"}. It says why` });
  if (master.repository && without.length) return;
  if (bench) throw new Fail(`Only ${printable(bench.rel)} in this folder can be linked, and that is a Frappe bench`, { fix: `run phd link --all in ${printable(bench.rel)}` });
  if (without.length) throw new Fail(`No folder here has a Git repository of its own: ${listed(without.map(nameOf))}`, { fix: `make a repository in the folder of each service first (git init), then run phd link --all again. ${GUIDE}` });
  throw new Fail(`No service with a Git repository of its own is in this folder${unread.length ? `, as far as phd can see. It may not look into ${listed(unread.map(nameOf))}` : ""}`, { fix: `run phd link --all in the folder that holds all services of your product${deep ? `, such as ${printable(path.posix.dirname(deep.rel))}` : ""}. For this folder alone: phd link` });
}

/**
 * What is left to do for one folder: "link" (the steps of `tieFolder`, which can be taken again), "git" and "index". An empty list: nothing.
 * Each sign is written when its step is done: the dashboard was told, the pages came, the rules are in the folder, the state of Git went up.
 * Without a branch no pages come (`syncDocs`), so there they are not waited for.
 *
 * >>> WHY a linked folder can have something left: a service often gets its address on GitHub after it was linked, and an app of a bench is
 * made, gets its address or is removed long after. Until that is sent, the table in the dashboard shows the old state, and a new app is
 * missing in the menu of a card. The state of Git has the address of a service. The apps of a bench go up with the index as well.
 */
function leftFor(f, { cfg, env, state }) {
  if (f.does === "out") return [];
  if (f.does !== "linked") return ["link", "index"];
  const { id } = f.project, at = state.links?.[f.dir], known = state.projects[id] ?? {}, apps = f.bench?.apps;
  // on a branch from before its link nothing is written there, and the next session tells the dashboard what it does not know of the folder
  const linked = onlyOnBranch(f.own) || at?.posted && at.projectId === id && at.url === cfg.url && (f.loose || cachedAt(cfg, id, f.dir, env)) && ruled(state, f) && known.gitPushedAt;
  const told = apps ? JSON.stringify(known.benchApps) === JSON.stringify(apps.map((a) => [a.name, a.address])) : (known.gitAddress ?? null) === f.address;
  return [linked ? !told && "git" : "link", (!known.indexedAt || (apps && !told)) && "index"].filter(Boolean);
}
/** Were the rules of the project written into this folder (`applySop`)? */
const ruled = (state, f) => state.projects[f.project.id]?.sop?.[f.dir] !== undefined;

function planOf(seen, choices) {
  const { product, folders } = planFolders({ ...seen, choices }), [master] = folders, here = master.does !== "out";
  // Connected after the last run, and now in no group: a person disconnected it in the dashboard, so it stays by itself (#card1716).
  for (const f of folders) f.apart = f.does === "linked" && !f.project.groupId && seen.connected.includes(f.project.id) && !choices.has(f.dir);
  const group = master.bench ? null : planGroup({ product, folders, groups: seen.groups });
  const astray = here ? folders.filter((f) => f.astray && f.does !== "out") : [];      // what the dashboard has for the master folder is about them
  const todo = new Map(folders.map((f) => [f, f === master && astray.length ? ["link", "index"] : leftFor(f, seen)]));
  // The code of a service that has a project of its own by now is still in the index that went up for the folder around it.
  // >>> RULE: count as `isApart` does (lib/push.mjs), or the index goes up at every run: a clone whose link names this folder's
  // own project is a part of it, a worktree is left out without a word, and below a folder that was left out nothing was looked at.
  if (here && !master.bench && !todo.get(master).includes("index")) {
    const { id } = master.project, without = seen.state.projects[id]?.apart ?? [];
    const own = folders.filter((f) => f !== master && (f.does !== "out" || (f.own && f.own.project !== id)) && !f.rel.split("/").some((name) => IGNORE.has(name)));
    if (own.some((f) => !without.some((at) => `${f.rel.normalize("NFC")}/`.startsWith(`${at}/`)))) todo.get(master).push("index");
  }
  for (const f of folders) {
    const going = f.does !== "out" && !onlyOnBranch(f.own), bench = going && f.bench, mine = going && f === master && !bench;
    f.repository = !!(bench || mine) && f.none;
    f.shut = !!bench && bench.tooMuch;
    f.lines = mine ? seen.open : [];
    f.search = bench && !f.shut ? bench.hidden : mine ? seen.hidden.filter((rel) => folders.some((x) => x.rel === rel && x.does !== "out")) : [];      // with `shut` it is written anyway
    // An app that somebody gave a project of its own is that project's, not the bench's. A link to the project of the bench itself gives it none (#card1657).
    const leftover = (a) => !!a.project && a.project === f.project?.id;
    const own = bench && !f.project?.frappeApp ? bench.apps.filter((a) => !a.core && (!a.project || leftover(a))).map((a) => a.name) : [];
    f.leftover = (f.bench?.apps ?? []).filter(leftover).map((a) => a.name);
    f.app = own.length === 1 ? own[0] : null;
    f.askApp = own.length > 1 && todo.get(f).length ? own : [];
  }
  const work = !!group?.joins.length || folders.some((f) => f.repository || f.shut || f.lines.length || f.search.length || f.app || todo.get(f).length);
  return { product, folders, group, todo, astray, work };
}

const day = (at) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const WHY = {
  takenOut: (f) => `you took it out on ${day(f.takenOut)}`,
  chosen: () => "as you chose, for this time",
  copy: (f) => `another copy of ${f.of ? printable(f.of) : "this folder"}`,
  elsewhere: (f) => `${shown(f.project)} is linked to ${printable(f.at)} on this computer`,
  gone: (f) => `${itsFile(f)} names a project that is not in this dashboard`,
  dashboard: (f) => (f.own.branch === null ? "Git did not say in time what its link names. Run phd link --all again" : `${itsFile(f)} names another dashboard`),
  none: () => LEFT.none,
  closed: () => "Git does not open its repository. git status in that folder says why",
  link: () => `${LEFT.link}. Run phd link in that folder`,
  // Never `phd link` there: it asks for a project, and the one of this bench is not the app's.
  appLink: () => `${LEFT.link}. Move the folder itself into apps, then run phd link --all here again`,
  deep: (f) => `${LEFT.deep}. Run phd link${f.bench ? " --all" : ""} in that folder`,
  unread: () => LEFT.unread,
};
/** On a branch from before the link the folder does not have the file (`onlyOnBranch`), so the line says where it is. */
const itsFile = ({ own }) => `its .phd.json${onlyOnBranch(own) ? ` on ${branchOf(own)}` : ""}`;
const leftOut = (f) => (f.more ? "left out for the same reason" : `left out: ${WHY[f.why](f)}`);
const leftOutOf = (seen, plan) => [...plan.folders.filter((f) => f.does === "out"), ...few(seen.left.filter((l) => !l.part))];
const BY = { address: ", by its Git address", path: ", which was made for this folder", name: ", which has this name already", choice: ", as you chose" };

function becomes(f, plan) {
  const stays = plan.group?.stays.find((s) => s.folder === f);
  const text = f.does === "out" ? leftOut(f)
    : f.does === "new" ? `a new project "${f.name}"`
      : f.does === "linked" ? `is linked to ${shown(f.project)}${onlyOnBranch(f.own) ? `, by ${branchOf(f.own)}` : ""}` : `goes to ${shown(f.project)}${BY[f.by]}`;
  return stays ? `${text}. It stays in the group ${stays.group}` : f.apart ? `${text}. Somebody disconnected it in the dashboard, and it stays so` : text;
}

const terminalWidth = () => (process.stdout.isTTY ? process.stdout.columns || 80 : Infinity);

/** Lines in columns: the number, the folder, what becomes of it, its address. On a narrow terminal the address goes below. */
function table(rows) {
  const width = terminalWidth();
  const pad = (s, to) => s + " ".repeat(Math.max(0, to - shownWidth(s)));
  const name = Math.max(...rows.map((r) => shownWidth(r.name))), text = Math.max(0, ...rows.filter((r) => r.where).map((r) => shownWidth(r.text)));
  const indent = 10 + name;
  const fits = rows.every((r) => !r.where || indent + text + 3 + shownWidth(r.where) <= width);
  for (const r of rows) {
    if (r.gap) say("");
    const words = [...wrapped(fits && r.where ? `${pad(r.text, text)}   ${r.where}` : r.text, fits && r.where ? Infinity : width - indent - 1), ...(r.where && !fits ? [r.where] : [])];
    const head = `${String(r.no ?? "").padStart(5)}  ${pad(r.name, name)}   `;
    const paint = r.no === undefined ? dim : (s) => s;
    say(paint(head + words[0]));
    for (const w of words.slice(1)) say(paint(" ".repeat(indent) + w));
  }
}
function wrapped(text, width) {
  if (width < 20 || shownWidth(text) <= width) return [text];
  const lines = [""];
  for (const word of text.split(" ")) {
    if (lines.at(-1) && shownWidth(lines.at(-1)) + 1 + shownWidth(word) > width) lines.push(word);
    else lines.push([lines.pop(), word].filter(Boolean).join(" "));
  }
  return lines;
}

const ownOf = (f) => (f.bench?.apps ?? []).filter((a) => !a.core);
/** The list of a bench has room for 80 apps (`scanBench`). Whoever reads the plan is told, as with `phd index` (#card1797). */
const cutShort = (f) => f.bench.all > f.bench.apps.length;
/** What a folder is and gets, after what becomes of it. */
function gets(f) {
  if (f.does === "out") return [];
  const own = ownOf(f).map((a) => printable(a.name));
  return [
    f.rel && f.bench && `It is a Frappe bench with ${own.length ? listed(own, 6) : "no app of your own"}`,
    f.repository ? `It gets a Git repository that leaves out ${f.bench ? "everything except the files of PhD Engineer" : "the services"}`
      : f.shut ? "Its .gitignore gets lines that let in only the files of PhD Engineer"
        : f.lines.length && `Its .gitignore gets a line for ${namesOf(f.lines)}`,
    f.search.length && `Its .ignore gets a line for ${namesOf(f.search)}, so that a search from ${f.rel ? "there" : "here"} finds ${f.bench || f.search.length > 1 ? "them" : "it"}`,
  ].filter(Boolean);
}

/** The list and what goes with it. `asks`: a question follows, so a number can be typed right here. */
function show(seen, plan, asks) {
  const [master, ...services] = plan.folders, { left } = seen, benches = plan.folders.filter((f) => f.bench), own = master.bench && ownOf(master);
  const title = b(plainName(seen.master.root.split(/[\\/]/).at(-1)));
  const without = left.filter((l) => l.why === "none"), oneForAll = seen.master.repository && !services.length && !master.bench;
  say(`\n  ${title} ${own ? `is a Frappe bench with ${cutShort(master) ? `${master.bench.all} apps` : `${own.length ? plural(own.length, "app") : "no app"} of your own`}`
    : oneForAll ? "is one Git repository for everything" : `holds ${plural(services.length + without.length, "service")}`}\n`);

  const where = (address) => shortAddress(address) ?? "no address on GitHub yet", projectOf = (a) => seen.projects.find((p) => p.id === a.project);
  const withOwn = (f, a) => a.project && !f.leftover.includes(a.name);      // an app with a project of its own
  const rows = services.map((f, i) => ({ no: i + 1, name: nameOf(f), text: [becomes(f, plan), ...gets(f)].join(". "), where: f.bench && !f.address ? null : where(f.address) }));
  for (const l of few(left)) rows.push({ name: nameOf(l), text: !l.part ? leftOut(l) : l.more ? "a part of this folder too" : `a part of this folder: ${LEFT.none}` });
  for (const a of own || []) {
    rows.push({ name: printable(a.name), text: withOwn(master, a) ? (projectOf(a) ? `has a project of its own, ${shown(projectOf(a))}` : WHY.gone(a)) : "a part of this bench's project", where: where(a.address) });
  }
  rows.push({ no: 0, name: "This folder", text: [becomes(master, plan), ...gets(master)].join(". "), where: master.address ? where(master.address) : null, gap: rows.length > 0 });
  table(rows);

  const more = [];
  const inIt = (f) => (f.rel ? `${nameOf(f)}: ` : "");
  for (const f of benches) if (f.shut) more.push(`${inIt(f)}Git would keep more than that today. A site that you remove goes to the folder archived, with its password and a copy of its database.`);
  const stock = [...new Set(benches.filter((f) => f === master || f.does !== "out").flatMap((f) => f.bench.apps.filter((a) => a.core).map((a) => printable(a.name))))];
  if (stock.length) more.push(`${listed(stock, 6)} ${stock.length === 1 ? "comes" : "come"} from Frappe and ${stock.length === 1 ? "stays as it is" : "stay as they are"}.`);
  for (const f of benches) if (cutShort(f) && f.does !== "out") more.push(`${inIt(f)}${f.bench.apps.length} of ${f.bench.all} apps are named, the most that PhD Engineer keeps of one bench.`);
  for (const f of benches) if (f !== master && f.does !== "out") for (const a of ownOf(f)) if (withOwn(f, a)) more.push(`${inIt(f)}${printable(a.name)} ${projectOf(a) ? `has a project of its own, ${shown(projectOf(a))}` : `is left out: ${WHY.gone(a)}`}.`);
  for (const f of benches) if (f.app) more.push(`${inIt(f)}${printable(f.app)} becomes the project app: the pull requests and the code index are its own.`);
  const cut = plan.folders.flatMap((f, i) => (f.cut ? [i] : [])), many = cut.length > 1;      // the numbers in the list above
  if (cut.length) more.push(`${NAME_CUT} the new ${many ? "names in lines" : "name in line"} ${listed(cut, 9)} ${many ? "are" : "is"} cut. To give ${many ? "one of them" : "it"} another name, type its number${asks ? "" : " in phd link --all"}.`);
  const joins = plan.group?.joins ?? [], group = plan.group?.id ? ` the group ${plan.group.name}` : "";
  if (joins.length) more.push(`${group && joins.every((f) => f.does === "linked") ? `${listed(joins.map(nameOf))} ${joins.length > 1 ? "join" : "joins"}${group}` : `The projects are connected${group && ` in${group}`}`}, so Claude knows that they belong together.`);
  const going = plan.folders.filter((f) => f.does !== "out"), sent = going.filter((f) => /link|index/.test(plan.todo.get(f))), told = going.filter((f) => String(plan.todo.get(f)) === "git");
  if (sent.length) more.push(`The code index and the state of Git of ${sent.length === going.length ? "each folder" : inText(sent)} are sent to the dashboard.`);
  if (told.length) more.push(`The state of Git of ${inText(told)} is sent to the dashboard${told.some((f) => f.address) ? ", with the address" : ""}.`);
  for (const f of plan.folders) if (f.loose && f.does !== "out") more.push(`${nameOf(f)}: no branch is checked out there, as Git leaves a submodule. Its pages come when you check one out, such as git switch main, and run this command again.`);
  for (const f of plan.folders) {
    const kept = f.does !== "out" && f.project && otherRepository(f.project, f.address);      // a bench can have the address of its project app
    if (kept && !ownOf(f).some((a) => shortAddress(a.address)?.toLowerCase() === kept.toLowerCase())) more.push(`${nameOf(f)}: the dashboard has another repository for ${plainName(f.project.name)}, ${printable(kept)}, and keeps it. To change it, open that project and press Edit.`);
  }
  const other = plan.folders.filter((f) => f.why === "dashboard" && !onlyOnBranch(f.own)).map(nameOf);
  if (other.length) more.push(`${listed(other)}: to link ${other.length > 1 ? "them" : "it"} to this dashboard instead, run phd link in ${other.length > 1 ? "each of them" : "it"}.`);
  for (const f of plan.folders) if (f.why === "elsewhere") more.push(`${nameOf(f)}: to use this folder instead of the other one, run phd link in it.`);
  for (const f of plan.folders) if (f.why === "gone") more.push(`${nameOf(f)}: take its project back from the Bin in the dashboard. For a new one, run phd link --create "<name>" ${f.rel ? "in that folder" : "here"}. If the link was a mistake, run phd unlink ${f.rel ? `"${printable(f.rel)}"` : "."} here.`);
  for (const [folders, again] of [[plan.folders.filter((f) => f.why === "takenOut"), "link"], [plan.folders.filter((f) => f.apart), "connect"]]) {
    if (folders.length) more.push(`${listed(folders.map(nameOf))}: to ${again} ${folders.length > 1 ? "one of them" : "it"} again, type its number${asks ? "" : " in phd link --all"}.`);
  }
  // Only the day is kept of what was taken out, not the project. When it went to the Bin, nothing here can name it (#card1716).
  for (const f of plan.folders) if (f.takenOut && !f.own && f.does === "new") more.push(`${nameOf(f)}: is its earlier project in the Bin? Then answer n, open Bin in the dashboard and press Restore. After that, run phd link --all again.`);
  if (more.length) say(`\n  ${more.join("\n  ")}`);
  for (const f of plan.astray) say(warn(`\n  ! ${nameOf(f)}: its .phd.json names the project of this folder, and takes its place in the dashboard. This puts both right.`));
  for (const f of benches) {
    const app = (name) => printable(path.posix.join(f.rel, "apps", name));
    for (const name of f.leftover) say(warn(`\n  ! ${inIt(f)}${printable(name)}: its own .phd.json is left over from an older phd. Nothing needs it, and such a file can stop bench update.\n    Run phd link --unlink in the folder ${app(name)}, then phd link --all here again.`));
    for (const a of ownOf(f)) if (a.skipped) say(warn(`\n  ! ${inIt(f)}bench update skips ${printable(a.name)}. It is in sites/excluded_apps.txt, where bench puts an app that has no address.\n    To update it again, run bench include-app ${printable(a.name)}${f.rel ? " in that folder" : ""}`));
    const { passwords } = f.bench, around = f.rel && f.none;      // in the repository of the folder around, when the bench has none
    if (passwords.length) say(warn(`\n  ! ${inIt(f)}${around ? "passwords of this bench are in the Git repository of this folder" : "Passwords of this bench are in its Git repository"} already, such as ${printable(passwords[0].file)}.\n    Run git rm -r --cached ${passwords.map((x) => (around ? printable(path.posix.join(f.rel, x.folder)) : x.folder)).join(" ")} ${f.rel && !around ? "in that folder " : ""}and commit. The files stay on this computer.\n    Older versions in Git still hold them: if you sent this repository to GitHub, change those passwords.`));
  }
  say("");
}

/** One folder, as the person wants it. → was anything changed? */
async function change(f, seen, plan, choices) {
  say(`\n  ${wrapped(`${nameOf(f)}: a new name, the short name of a project such as #proj7, or - to leave this folder out. Return goes back.`, terminalWidth() - 3).join("\n  ")}`);
  const answer = await ask("  Type it here: ");
  if (!answer || /^(y|n|yes|no)$/i.test(answer)) { say(`  Nothing was changed for ${inText([f])}.`); return false; }      // y and n belong to the question before
  if (answer === "-") { choices.set(f.dir, { out: true }); return true; }
  if (onlyOnBranch(f.own)) { say(`  The link of ${inText([f])} is on ${branchOf(f.own)}, not on the one that is checked out. To change it, go to that branch first.`); return false; }
  const name = plainName(answer), others = plan.folders.filter((x) => x !== f && x.does !== "out");
  const project = pick(seen.projects, answer) ?? pick(seen.projects, `proj${answer}`) ?? seen.projects.find((p) => nameKey(p.name) === nameKey(name));
  const taken = others.find((x) => (project ? x.project?.id === project.id : x.name && nameKey(x.name) === nameKey(name)));
  if (taken) { say(`  ${project ? shown(project) : name} is planned for ${nameOf(taken)} already. Change that one first.`); return false; }
  if (project) {
    const at = seen.elsewhere(project.id, f.dir);
    if (at) { say(`  ${shown(project)} is linked to ${printable(at)} on this computer. A project has one folder on each computer.`); return false; }
    if (f.own?.project === project.id) choices.delete(f.dir); else choices.set(f.dir, { project: project.id });
    return true;
  }
  if (!name || answer.startsWith("#")) { say(`  No project has the short name ${name}.`); return false; }
  choices.set(f.dir, { name });
  return true;
}

async function chooseApp(f) {
  const names = f.askApp;
  say(`\n  Which app ${f.rel ? `of ${nameOf(f)} ` : ""}do you work on most? The project shows its pull requests and its code index.`);
  names.forEach((name, i) => say(`    ${i + 1}  ${printable(name)}`));
  for (;;) {
    const answer = await ask("  A number, or Return to leave it open: ");
    if (!answer) return null;
    const app = names[Number(answer) - 1] ?? names.find((n) => n === answer);
    if (app) return app;
    say("  Type one of the numbers, or press Return.");
  }
}

const said = (e) => (e instanceof Fail ? `${e.message}${e.fix ? `. ${e.fix[0].toUpperCase()}${e.fix.slice(1)}` : ""}` : printable(explain(e)));

async function carryOut(seen, plan, ctx, cfg0, api) {
  const { env } = ctx, line = liveLine(), cfg = await withDevice(ctx, cfg0, api);
  const going = plan.folders.filter((f) => f.does !== "out");
  const order = [...going.filter((f) => f.rel), ...going.filter((f) => !f.rel)];      // this folder last: its code index leaves out what has a project of its own by then
  const wide = Math.max(...order.map((f) => shownWidth(nameOf(f)))), column = (f) => nameOf(f) + " ".repeat(wide - shownWidth(nameOf(f)));
  const troubles = [], done = [];
  let ended = null, silent = 0;

  const stop = () => {
    line.clear();
    err(`\n  ${warn("○")} Stopped after ${done.length} of ${plural(order.length, "folder")}. Run phd link --all again to go on from there.\n`);
    process.exit(128 + constants.signals.SIGINT);
  };
  process.once("SIGINT", stop);
  // The master folder has its turn last. Forgotten here, a run that is cut off before that still gives it its place back the next time.
  const [{ dir, project }] = plan.folders;
  if (plan.astray.length && project) updateState((s) => { if (s.links?.[dir]) s.links[dir].posted = false; for (const sent of ["gitPushedAt", "indexedAt", "told"]) delete projectState(s, project.id)[sent]; }, env);
  say("");
  try {
    for (const f of order) {
      const before = troubles.length, notes = [], left = [];
      const trouble = (what, e) => { troubles.push({ name: nameOf(f), text: what ? `${what}: ${said(e)}` : said(e) }); if (hopeless(e)) ended ??= e; };
      const now = (text) => line.show(`  ${nameOf(f)}: ${text}…`);
      try { await oneFolder(f, { now, trouble, notes, left }); silent = 0; }
      catch (e) {
        trouble("", e);
        if (passing(e) && ++silent >= LOST_AFTER) ended ??= e;
      }
      line.clear();
      const whole = troubles.length === before;
      if (whole) done.push(f);
      if (f.linked) say(`  ${whole ? ok("✓") : warn("○")} ${column(f)}   ${shown(f.project)}${notes.length ? dim(` · ${notes.join(" · ")}`) : ""}`);
      else say(`  ${bad("✗")} ${column(f)}   ${troubles.at(-1).text}`);
      // one line, or thirty services fill the window. The apps of a bench come first, so the rest is always of the index
      if (left.length) say(warn(`    ${left[0]}${left.length > 1 ? ` · ${left.length - 1} more: phd index in this folder names ${left.length > 2 ? "them" : "it"}` : ""}`));
      if (ended) break;
    }
    if (!ended) await connect();
  } finally { line.clear(); process.off("SIGINT", stop); }

  /** From the project to the code index. Throws when the folder could not be linked; what fails after that goes to `trouble`, and what a report leaves out to `left`. */
  async function oneFolder(f, { now, trouble, notes, left }) {
    const todo = plan.todo.get(f), choosing = !!f.app;      // the state of Git names the project app first, so it waits for the choice
    // >>> RULE: first of all what its repository leaves out. For a bench that is what keeps its passwords here (lib/masterRepo.mjs).
    if (f.repository || f.shut || f.lines.length || f.search.length) {
      now(f.repository ? "making a Git repository" : "adding to .gitignore and .ignore");
      await leaveOut(f.dir, { bench: !!f.bench, repository: !f.none, folders: f.rel ? [] : seen.inside, search: f.search });
      if (f.repository) { f.dir = await makeRepository(f.dir); notes.push("new Git repository"); }
      else if (f.shut) notes.push(".gitignore lets in only the files of PhD Engineer");
      else if (f.lines.length) notes.push(`.gitignore leaves out ${namesOf(f.lines)} too`);
      if (f.search.length) notes.push(`a search from ${f.rel ? "there" : "here"} finds ${namesOf(f.search)}`);
    }
    if (!f.project) { now("making the project"); f.project = await newProject(f); notes.unshift("new project"); }
    const where = { api, cfg, env, root: f.dir, projectId: f.project.id };
    const getDocs = (o) => syncDocs({ ...o, onProgress: (e) => { if (e.step === "retry") now(`no answer, trying again in ${plural(e.seconds, "second")}`); } });
    if (todo.includes("link")) {
      now("linking the folder");
      await tieFolder({ api, cfg, env, root: f.dir, project: f.project, remoteUrl: f.address, git: !choosing, receive: getDocs }, (step, x) => {
        if (step === "linked") {
          f.linked = true;
          if (x.before && sameFolder(x.before.root, f.dir) && x.before.project !== f.project.id) notes.push("it had another project before");
          now("sending the state of Git, getting the rules and pages");
        } else if (step === "git") left.push(...x.leftOut);
        else if (step === "docs") { if (x.status === "Review needed") notes.push(DECIDE); }
        else if (step === "rules") { if (x.importSkipped) notes.push(notImported(f.dir, x.importSkipped)); }
        else if (x.what === "git") trouble("the state of Git was not sent", x.error);
        else if (x.what === "docs" && x.error?.code === "branch") notes.push(f.loose ? "its pages wait for a branch" : DECIDE);
        else if (x.what === "docs") trouble("the pages did not arrive", x.error);
        else if (!ruled(readState(env), f)) trouble("the rules did not arrive", x.error);      // they come with the pages as well
      });
    } else f.linked = true;
    if (choosing) await setApp(f, trouble);
    if (ended) return;
    if (choosing || todo.includes("git")) {
      now("sending the state of Git");
      try { left.push(...(await pushGit(where)).leftOut); }
      catch (e) { trouble("the state of Git was not sent", e); if (todo.includes("git")) return; }      // on a bench the index leaves the sign for both
    }
    if (todo.includes("index")) {
      now("sending the code index");
      try { left.push(...(await pushIndex(where)).leftOut); } catch (e) { trouble("the code index was not sent", e); }
    }
  }

  async function newProject(f) {
    // The folder around the services is built on nothing itself, whatever is in the folders below.
    const framework = !f.rel && !f.bench && plan.folders.length > 1 && !await holdsProgram(f.dir) ? "other" : undefined;
    try { return await createProject(api, { name: f.name, root: f.dir, bench: await benchContext(f.dir), remoteUrl: f.address, framework }); }
    catch (e) {
      if (e?.status !== 409) throw e;
      const now = await api.get("/api/projects");
      if (now.some((p) => nameKey(p.name) === nameKey(f.name))) throw new Fail(`a project "${f.name}" was made in the meantime`, { fix: "the next run shows it" });
      throw new Fail(`the dashboard does not take the name "${f.name}"`, { fix: "run phd link --all again, type the number of this folder and give it another name" });
    }
  }

  /** The project app, and the one that the group names. A bench can be in the group from a run in which this did not get through. */
  async function setApp(f, trouble) {
    const { project, app } = f, grouped = project.groupId && !project.groupAppRef;
    try {
      await api.patch(`/api/projects/${encodeURIComponent(project.id)}`, { frappeApp: app, ...(grouped && { groupAppRef: app }), was: { frappeApp: "" } });
      project.frappeApp = app;
      updateState((s) => { projectState(s, project.id).frappeApp = app; }, env);
    } catch (e) {
      if (e?.code !== "changed") return trouble(`${printable(app)} is not the project app yet`, e);
      project.frappeApp = e.body?.now?.frappeApp || null;      // somebody chose one meanwhile
    }
  }

  /** One group for the ones that have none. A role that a person wrote stays, and so does a group. */
  async function connect() {
    if (!plan.group?.joins.some((f) => f.linked) || going.filter((f) => f.linked).length < 2) return;
    line.show("  Connecting the projects…");
    try {
      const group = plan.group.id ? plan.group : await groupNow();
      group.id ??= (await api.post("/api/groups", { name: group.name })).id;
      for (const f of group.joins.filter((f) => f.linked)) {
        // The others then hear of the folder of that app, not of the bench (`endPath` in the dashboard's src/lib/connections.ts).
        const app = f.bench && !f.project.groupAppRef && f.project.frappeApp;
        try {
          await api.patch(`/api/projects/${encodeURIComponent(f.project.id)}`, { groupId: group.id, ...(f.project.groupRole ? {} : { groupRole: madeName(f.role) }), ...(app && { groupAppRef: app }), was: { groupId: "" } });
          f.project.groupId = plan.group.id = group.id;      // for `noteOut`
        }
        catch (e) { if (e?.code !== "changed") throw e; }      // somebody connected it meanwhile: that stays
      }
      line.clear();
      say(`  ${ok("✓")} Connected as ${group.name}`);
    } catch (e) { line.clear(); troubles.push({ name: "Connecting", text: said(e) }); if (hopeless(e)) ended ??= e; }
  }

  /** There was no group when the plan was made. Another computer can have made it since, and a second one would divide the product. */
  async function groupNow() {
    const [projects, groups] = await Promise.all([api.get("/api/projects"), api.get("/api/groups")]);
    for (const f of going) f.project = projects.find((p) => p.id === f.project?.id) ?? f.project;
    return planGroup({ product: plan.product, folders: plan.folders, groups });
  }

  finish(seen, plan, { order, done, troubles, ended, cfg, env });
}

function finish(seen, plan, { order, done, troubles, ended, cfg, env }) {
  const [master] = plan.folders;
  const out = leftOutOf(seen, plan);
  if (out.length) {
    say(`\n  ${b("Left out")}`);
    for (const f of out) say(`    ${nameOf(f)}: ${f.more ? "for the same reason" : WHY[f.why](f)}${f.why === "none" && !f.more ? `. ${GUIDE}` : ""}`);
  }
  if (startReceiver(env, cfg)) say("\n  Background sync is on, so this computer looks for changes in these folders every minute too. phd context stop switches it off");
  if (troubles.length) {
    const open = order.filter((f) => !done.includes(f) && !troubles.some((t) => t.name === nameOf(f)));
    say(`\n  ${b("Not done")} (${troubles.length + open.length})`);
    for (const t of troubles) say(`    ${t.name}: ${t.text}`);
    if (open.length) say(`    ${listed(open.map(nameOf))}: not begun`);
    throw new Fail(`${done.length} of ${plural(order.length, "folder")} ${done.length === 1 ? "is" : "are"} done`, { fix: ended?.status === 401 ? "sign in with phd login, then run phd link --all again" : AGAIN });
  }
  const pageOf = (f) => f.project && `${cfg.url}/projects/${encodeURIComponent(f.project.id)}`, page = pageOf(master);
  const one = !master.bench && plan.folders.filter((f) => f.does !== "out").length === 1;      // one repository for everything is one project
  const benches = plan.folders.filter((f) => f.rel && f.bench && f.does !== "out"), closed = benches.filter((f) => !f.address);
  const next = master.bench
    ? [["All apps in one table", `${page}  under Code, Frappe`], ["The GitHub account of an app", "choose it in that table"], ["Start Claude Code", "in the folder of the app you work on, or here for the whole bench"]]
    : [page && plan.group && ["All services in one table", page], ...benches.map((f) => [`The apps of ${nameOf(f)}`, `${pageOf(f)}  under Code, Frappe`]),
      [`The GitHub account of ${one ? "the project" : "a service"}`, page && plan.group ? "choose it in that table" : `choose it on ${one ? "its page" : "the page of its project"}, under Code, Git`],
      ["Start Claude Code", one ? "in this folder" : `here to work on several services, or in the folder of one service${benches.length ? " or of one app" : ""}`]];
  // The repository of a bench is made for `.phd.json` alone. Without an address no other computer gets it, and beginners are kept away from `git add` there.
  if (!master.bench || master.address) next.push(["Commit", `the new files ${master.bench ? "here, such as .gitignore and .phd.json" : one ? "here, such as .phd.json and CLAUDE.md" : `in each folder${closed.length ? ` but ${listed(closed.map(nameOf))}` : ""}, such as .phd.json and CLAUDE.md`}, for your other computers`]);
  const wide = Math.max(...next.filter(Boolean).map(([what]) => what.length));
  say(`\n  ${b("Next")}`);
  for (const [what, how] of next.filter(Boolean)) say(`    ${what.padEnd(wide)}   ${how}`);
  say("");
}

// `phd unlink` shows the same list, with the same words (lib/commands/unlink.mjs).
export { alone, nameOf, said, shown, table, terminalWidth, wrapped };
