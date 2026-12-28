/**
 * `phd link [--project <ref|id|name>] [--create "<name>"] [--framework <f>] [--unlink]`
 *
 * Ties this folder to a dashboard project: writes `.phd.json` at the repo root (commit it), tells
 * the dashboard where the project lives on THIS device, and drops the SOP into `.phd/SOP.md`.
 *
 * `phd link --all [--check] [--yes]` does it for a folder with several services, or for a bench: lib/commands/linkAll.mjs.
 */
import { statSync } from "node:fs";
import path from "node:path";
import { ApiError, explain, GONE } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { pushGit } from "../push.mjs";
import { setupDocs } from "../documentation.mjs";
import { startReceiver } from "../receiver.mjs";
import { syncByHand } from "./docs.mjs";
import { isWorktreeOf, repoRoot, remoteOf } from "../git.mjs";
import { benchContext, isBench } from "../index/frappe.mjs";
import { b, dim, Fail, ok, printable, say, warn } from "../log.mjs";
import { activeLink, branchOf, bringsLink, detectFramework, detectRoot, findLink, LINK_FILE, onlyOnBranch, rememberLink, writeLink } from "../project.mjs";
import { applySop, SOP_REL } from "../sop.mjs";
import { missingMemory } from "../benchMemory.mjs";
import { noteTakenOut, projectState, readState, updateState } from "../state.mjs";
import { holds, holdsServices, linkedBench, listed, madeName, NAME_CUT, ownLink, plainName, whereToLink } from "../services.mjs";
import { clearFolder, heirOf, leaveDevices, whyLocked, written } from "../unlink.mjs";
import { ask, interactive, signedIn, withDevice } from "./context.mjs";

const HELP = `
  ${b("phd link")}: tie a folder to a project of the dashboard. It writes .phd.json, which you commit

    phd link                          this folder. It finds the project by the Git address, or asks for it
    phd link --create "<name>"        a new project for this folder
    phd link --project <ref>          a project that exists, such as #proj7
    phd link --framework <f>          with --create: what the project is built on
    phd link --unlink                 take the link away on this computer. phd unlink asks what happens with the project too

  ${b("A folder with several services, or a Frappe bench")}

    phd link --all                    a project for the folder and for each service in it, connected with each other.
                                      A bench stays one project for all its apps. It shows the plan and asks first
    phd link --all --check            show the plan, and change nothing
    phd link --all --yes              do it without the question
`;

// project names and refs come from the dashboard: printed only through printable()
const label = (p) => `${b(printable(p.name))} ${dim(`#${printable(p.ref)}`)}`;

export function pick(projects, wanted) {
  const w = wanted.trim().replace(/^#/, "").toLowerCase();
  return projects.find((p) => p.id === wanted) ?? projects.find((p) => String(p.ref).toLowerCase() === w) ?? projects.find((p) => String(p.name).toLowerCase() === w) ?? null;
}

/** The name of this folder when it lies inside the repository, "" in its top folder. Compared on the disk: a Mac opens one folder under names that differ in capital letters. */
function insideOf(root, cwd) {
  const [top, here] = [root, cwd].map((dir) => statSync(dir));
  return top.dev === here.dev && top.ino === here.ino ? "" : path.basename(path.resolve(cwd));
}

/**
 * >>> RESTRICTION (#card1578): a repository has one link, at its top. A person with a backend and a website in one
 * repository runs `phd link --create` in each folder, and every run moved the whole of it, with its work and its
 * documents, to the newest project. So from a folder inside, a link that is there is never moved. In the top folder
 * the same command still moves it: there a person names all of it.
 */
async function keepLink(env, { cwd, inside, root, prior, wanted = null }) {
  if (!inside || prior?.root !== root || prior.project === wanted) return;
  const known = readState(env).projects[prior.project], app = (await benchContext(cwd))?.app;
  // "git init" only in the folder of an app, never elsewhere in a bench: the folder sites holds the passwords of its databases (#card1656)
  if (await isBench(root)) throw new Fail(`${printable(inside)} is a part of the bench ${printable(root)}, which is linked to ${known?.name ? label(known) : "another project"}. Nothing was changed`, {
    fix: app ? `make apps/${printable(app)} a repository first (git init in that folder). Then run the same command there`
      : 'only an app can have a project of its own. Run the same command in the folder of the app, such as apps/sales_app',
  });
  throw new Fail(`${printable(inside)} has no Git repository of its own, and ${printable(root)} is linked to ${known?.name ? label(known) : "another project"}. Nothing was changed`, {
    fix: `make this folder a repository first (git init), then it can have a project of its own. The Guide in the dashboard has the steps: Several services in one folder\n       to move all of the repository to another project, run the same command in ${printable(root)}`,
  });
}

/**
 * `phd link` in an app of a bench that is linked (#card1657): there is nothing to link. In a dashboard from before release 4 it takes the
 * place of the bench in Devices, in the report of Git and in the code index. The files it writes into the app stop `bench update`.
 */
function belongs(env, root, { project, root: bench }, leftover) {
  const known = readState(env).projects[project], app = path.basename(root);
  say(`\n  This app belongs to the bench ${known?.name ? label(known) : b(printable(path.basename(bench)))}, which is linked. ${leftover ? "Its own .phd.json is left over from an older phd, and nothing needs it." : "There is nothing to do here."}`);
  if (leftover) say("  To take it away:               phd link --unlink");
  say(`  For a project of its own:      phd link --create "${printable(app.charAt(0).toUpperCase() + app.slice(1).replace(/[_-]+/g, " "))}"\n`);
}

/** `phd link` on a branch from before the link (`onlyOnBranch`): there is nothing to link. Whoever wants another project (`linked` false) writes that on the branch that has the file. */
function byBranch(env, link, linked) {
  if (!linked) throw new Fail(`The link of this folder is on ${branchOf(link)}, not on this one. Nothing was changed`, { fix: "run this command on that branch" });
  const known = readState(env).projects[link.project];
  say(`\n  This folder is linked${known?.name ? ` to ${label(known)}` : ""} already, by ${branchOf(link)}. There is nothing to do here.\n  To have the file ${LINK_FILE} on this branch too, ${bringsLink(link)}.\n`);
}

/**
 * >>> RULE (#card1610): a project has one folder on each computer, so a repository inside a linked folder never takes the project of
 * that folder. It would take its place in Devices, in the report of Git and in the code index.
 */
async function keepAround(env, around, project) {
  if (project.id !== around?.project) return;
  throw new Fail(`${label(project)} is linked to ${printable(around.root)}, the folder around this one. A project has one folder on each computer. Nothing was changed`, {
    fix: [await allThere(env, around), 'phd link --create "<name>"     a project of its own for this folder', `phd unlink in ${printable(around.root)}     if the link of that folder is the wrong one`].filter(Boolean).join("\n       "),
  });
}
const nameAround = (env, { root, project }) => { const known = readState(env).projects[project]; return known?.name ? label(known) : b(printable(path.basename(root))); };
/** For a repository inside a linked folder that `phd link --all` is for. An app of a bench has its own answer (`belongs`). */
async function allThere(env, around) {
  if (!around || await isBench(around.root) || !await holdsServices(around.root, env)) return null;
  return `phd link --all in ${printable(around.root)}     this folder is in ${nameAround(env, around)}. That links every new folder in it, and connects them`;
}

/** A word that is not heard links the folder one stands in by mistake: `phd link all`, `phd link backend`. "." is this folder. */
function notHeard(cwd, words) {
  const word = words.find((w) => path.resolve(cwd, w) !== path.resolve(cwd));
  if (word === undefined) return;
  const shown = printable(word), isFolder = statSync(path.resolve(cwd, word), { throwIfNoEntry: false })?.isDirectory();
  throw new Fail(`phd link does not know "${shown}"`, { fix: /^-*all$/i.test(word) ? "phd link --all     a folder with several services, or a bench"
    : word.startsWith("-") ? "phd link --help"
      : isFolder ? `open that folder in the terminal (cd "${shown}"), then run phd link there` : `phd link --project "${shown}"     a project that exists` });
}

export async function link(argv, ctx) {
  const args = parseArgs(argv, { string: ["project", "create", "framework"], boolean: ["unlink", "all", "check", "yes", "help"] });
  const { env, cwd } = ctx;
  if (args.help) return say(HELP);
  notHeard(cwd, args._);
  if (args.all) {
    const alone = ["project", "create", "framework", "unlink"].find((name) => args[name] !== undefined);
    if (alone) throw new Fail(`--${alone} is for one folder, and --all is for all of them`, { fix: "phd link --help" });
    if (args.check && args.yes) throw new Fail("--check changes nothing, and --yes does everything. Use one of them");
    return (await import("./linkAll.mjs")).linkAll(args, ctx);
  }
  if (args.check || args.yes) throw new Fail(`--${args.check ? "check" : "yes"} goes with --all`, { fix: "phd link --help" });
  const { cfg: cfg0, api } = signedIn(ctx);
  const root = await detectRoot(cwd);

  if (args.unlink) {
    const cur = findLink(root, env);
    if (!cur || cur.root !== root) throw new Fail(`${root} has no ${LINK_FILE}`);
    const locked = whyLocked(root, env);
    if (locked) throw new Fail(`${locked}. ${root} is still linked`);
    const above = activeLink(path.dirname(root), cfg0, env).link, home = above?.project === cur.project ? above.root : null;      // who took the place of the folder around gives it back
    const where = { cfg: cfg0, api, env, root, projectId: cur.project }, goes = written(root), here = !!activeLink(root, cfg0, env).link, heir = here ? await heirOf(where) : null;
    let unheard = null;
    if (here) try { await leaveDevices({ ...where, heir }); } catch (e) { unheard = explain(e); }      // the local unlink still stands
    if (above && !home) noteTakenOut(env, above.root, path.relative(above.root, root).split(path.sep).join("/"), cur.project);
    await clearFolder({ ...where, heir });
    if (home) {
      const [there, around, report] = await isBench(home) ? ["app", "bench", "the report of the whole bench"] : ["folder", "folder around it", "the state of Git and the code index"];
      return say(`  ${ok("✓")} Unlinked ${root}. What phd wrote into this ${there} is gone, and the ${around} has its place back\n  Now run phd link --all in ${printable(home)}. It sends ${report} again`);
    }
    say(`  ${ok("✓")} Unlinked ${root}. Your files stay as they are. phd took out ${listed(goes, 9)}\n  ${heir ? `The folder of this project on this computer is ${printable(heir)}` : "Its project stays in the dashboard as it is"}`);
    if (unheard) say(warn(`  ! The page Devices still shows this folder: ${unheard}`));
    return;
  }

  if (!await repoRoot(root)) throw new Fail("Git is required to link this project.", {fix: await holdsServices(cwd, env)
    ? "phd link --all     links this folder and what is in it. It shows the plan and asks first"
    : "Open a Git checkout or initialise this project with git init, then run phd link."});
  const there = findLink(root, env);
  if (there?.root === root && onlyOnBranch(there)) return byBranch(env, there, args.project === undefined && args.create === undefined && activeLink(root, cfg0, env).link);
  const around = await linkedBench(root, cfg0, env), own = around && ownLink(root, cfg0, env)?.project;
  if (around && !args.project && args.create === undefined && (!own || own === around.project)) return belongs(env, root, around, !!own);
  const cfg = await withDevice(ctx, cfg0, api);
  const remoteUrl = await remoteOf(root);
  const bench = await benchContext(root);
  let project = null, via = null;

  const prior = activeLink(root,cfg,env).link, inside = insideOf(root, cwd), above = activeLink(path.dirname(root),cfg,env).link;
  if (!args.project && args.create === undefined && prior?.root === root) {
    project = (await api.get("/api/projects")).find(p=>p.id === prior.project);
    if (!project) throw new Fail(GONE.what, { fix: GONE.way });
    via = "link";
  } else if (args.project) {
    const projects = await api.get("/api/projects");
    project = pick(projects, args.project);
    if (!project) throw new Fail(`no project matches "${args.project}"`, { fix: `phd link --project <ref>     one of: ${printable(projects.map((p) => `#${p.ref} ${p.name}`).join(", ")) || "(none yet)"}\n       phd link --create "<name>"` });
    await keepLink(env, { cwd, inside, root, prior, wanted: project.id });
    if (project.id === around?.project) return belongs(env, root, around, own === project.id);
    via = "chosen";
  } else if (args.create !== undefined) {
    await keepLink(env, { cwd, inside, root, prior });
    project = await create(api, args.create, { root, bench, remoteUrl, framework: args.framework });
    via = "created";
  } else {
    const resolve = (where) => api.post("/api/agent/resolve", { ...where, deviceId: cfg.deviceId, remoteUrl: remoteUrl ?? undefined }, { repeat: true });
    let r = await resolve({ cwd: root });
    if (r?.via === "link" && r.project?.id === above?.project) r = await resolve({});      // the project of the folder around: only the address counts here
    if (r?.project) { project = r.project; via = r.via; }
    else {
      const projects = (await api.get("/api/projects")).filter((p) => p.id !== above?.project);
      // a bench that is not linked yet, inside a linked folder, or an app of it: the bench gets the project, and not the app
      const apart = above && bench && bench.bench !== above.root && holds(above.root, bench.bench) ? bench.bench : null, itself = !bench?.app, there = apart && await whereToLink(above.root, apart, env);
      const own = ownName(root), wider = apart ? `phd link --all in ${printable(there)}     this folder is ${itself ? "a Frappe bench. It makes one project for it" : `an app of the bench ${printable(path.basename(apart))}. It makes one project for the bench`} with all its apps` : await allThere(env, above);
      if (!interactive()) {
        throw new Fail("the dashboard does not know this folder yet", { fix: `${wider ? `${wider}\n       ` : ""}phd link --project <ref>     one of: ${printable(projects.map((p) => `#${p.ref} ${p.name}`).join(", ")) || "(none yet)"}\n       phd link --create "${own.name}"${own.cut ? `     ${own.cut}` : ""}` });
      }
      say(`\n  Which project is ${b(root)}?`);
      if (apart) say(`  It is ${itself ? "a Frappe bench. To make one project for it" : `an app of the bench ${b(printable(path.basename(apart)))}. To make one project for the bench`} with all its apps, press Ctrl+C and run phd link --all in ${printable(there)}`);
      else if (wider) say(`  It is in ${nameAround(env, above)}. To link every new folder in it at once, and connect them, press Ctrl+C and run phd link --all in ${printable(above.root)}`);
      say("");
      projects.forEach((p, i) => say(`    ${String(i + 1).padStart(2)}. ${label(p)}${p.framework ? dim(`  ${printable(p.framework)}`) : ""}`));
      say(`     n. create a new project\n`);
      const answer = await ask("  Number, #ref, or n: ");
      if (/^n$/i.test(answer)) {
        if (own.cut) say(`  ${own.cut}`);
        project = await create(api, await ask(`  Name [${own.name}]: `) || own.name, { root, bench, remoteUrl, framework: args.framework });
        via = "created";
      } else {
        project = /^\d+$/.test(answer) ? projects[Number(answer) - 1] : pick(projects, answer);
        if (!project) throw new Fail("no such project", { fix: "phd link" });
        via = "chosen";
      }
    }
  }

  // Claude Code makes its worktrees in the folder itself. With a project of its own, the next merge would take the whole repository there
  if (project.id === above?.project && await isWorktreeOf(root, above.root)) return say(`\n  This folder is a second working copy (git worktree) of ${printable(above.root)}, which is linked to ${label(project)}. There is nothing to do here.\n`);
  await keepAround(env, above, project);
  await tieFolder({ api, cfg, env, root, project, remoteUrl }, (step, x) => {
    if (step === "linked") {
      if (x.repository) say("  " + printable(x.repository));
      say(`\n  ${ok("✓")} ${root}\n    → ${label(project)}  ${dim(`(${via === "link" ? "already linked on this device" : via === "remote" ? "matched by its git remote" : via === "path" ? "matched by its path" : via})`)}`);
      if (inside && prior?.root !== root) say(`    The whole repository is linked: ${printable(inside)} has no Git repository of its own`);
      if (x.before && x.before.root === root && x.before.project !== project.id) say(warn(`    (it was linked to project ${x.before.project} before)`));
      if (x.written) say(`  ${ok("✓")} wrote ${path.relative(cwd, x.file) || LINK_FILE}  ${dim("— no secrets in it; commit it so every clone knows its project")}`);
      else say(`  ${ok("✓")} ${path.relative(cwd, x.file) || LINK_FILE} already names this project  ${dim("(it is a link inside this checkout; phd never writes through a link)")}`);
    } else if (step === "git") for (const line of x.leftOut) say(warn(`    ${line}`));
    else if (step === "docs") {
      say("  Project context and documentation · " + x.status + " · phd docs sync to publish local changes");
      if (startReceiver(env,cfg)) say("  Background sync is on, so this computer looks for changes here every minute too · phd context stop switches it off");
    } else if (step === "rules") {
      if (x.importSkipped) say(warn(`  ! ${notImported(root, x.importSkipped)}`));
      else if (x.sopWritten || x.importAdded) say(`  ${ok("✓")} ${SOP_REL} written, and CLAUDE.md imports it  ${dim("— the SOP is in Claude's context on every machine")}`);
      if (x.missing.length) say(`  Claude memory is missing: ${x.missing.join(", ")}\n    ${dim("Claude creates it in the next session you open here")}`);
    } else if (x.what === "git") say(warn(printable(x.error.message)));
    else if (x.what === "docs") say(warn("  Check documentation with phd docs status • " + printable(x.error.message)));
    else say(dim(`    (the SOP file will be written by the first session: ${x.error instanceof ApiError ? x.error.message : x.error})`));
  });
  say(`\n  Next:  ${b("phd index")}  send the code index      ${b("phd git")}  send the git state      ${b("phd sync")}  upload Claude Code sessions\n`);
}

/** Why the rules are not in Claude's context, and the line a person adds by hand. */
export function notImported(root, { reason, file, readable, importLine }) {
  const rel = path.relative(root, file);
  return `${reason}.\n    To keep the SOP in Claude's context, ${readable ? `add this line to ${rel} by hand` : `make ${rel} a plain file (or a link to a .md file the repository tracks) holding this line`}: ${importLine}`;
}

/**
 * The steps that tie one folder to one project, for `phd link` and `phd link --all`.
 *
 * >>> RULE: `.phd.json` comes first, then the dashboard is told, and what this computer remembers (`posted`) comes after its
 * answer. A run that is cut off anywhere is finished by the same command: it finds the project by the file, and sees that
 * nobody was told yet.
 *
 * `tell(step, what)` hears each step when it is done: "linked", "git", "docs", "rules", or "failed" with `{ what, error }`. What comes
 * after the link can fail and is tried again by the hooks, so only the link itself throws.
 * `git`: send the state of Git. `phd link` does that only for a repository with an address.
 */
export async function tieFolder({ api, cfg, env, root, project, remoteUrl, git = !!remoteUrl, receive = syncByHand }, tell) {
  const before = findLink(root);
  const { file, written } = writeLink(root, { project: project.id, url: cfg.url });
  const binding = await api.post("/api/agent/link", { deviceId: cfg.deviceId, projectId: project.id, path: root, remoteUrl });
  rememberLink(env, { root, projectId: project.id, url: cfg.url });
  updateState((s) => {
    // `byHand`: a worktree in which a person ran this has the place (`placeOf` in lib/project.mjs), and the repository's own folder does not take it
    // back. It holds nothing against another clone. The first session there takes the place, until a person runs this in the right one again.
    if (s.links?.[root]) Object.assign(s.links[root], { posted: true, byHand: true });
    for (const [at, l] of Object.entries(s.links ?? {})) if (at !== root && l.projectId === project.id) delete l.byHand;      // the last word of the person counts
    Object.assign(projectState(s, project.id), { name: project.name, ref: project.ref, frappeApp: project.frappeApp ?? null });
  }, env);
  tell("linked", { before, file, written, repository: binding?.repository });

  setupDocs(root);
  if (git) await pushGit({api,cfg,env,root,projectId:project.id}).then(r=>tell("git",r),error=>tell("failed",{what:"git",error}));
  try { tell("docs", await receive({api,cfg,env,root,projectId:project.id,mode:"receive"})); }
  catch (error) { tell("failed", { what: "docs", error }); }
  try {
    const brief = await api.get("/api/agent/briefing", { query: { project: project.id, event: "start" } });
    tell("rules", { ...applySop(root, project.id, brief, env), missing: await missingMemory(root, brief.project?.frappeApp ?? null) });
  } catch (error) { tell("failed", { what: "rules", error }); }
}

/** The name of this folder as the name of a project. `cut`: what to say when its end had to go. */
function ownName(root) {
  const whole = plainName(path.basename(root)), name = madeName(whole);
  return { name, cut: name === whole ? null : `${NAME_CUT} the end of this folder's name is left out` };
}

async function create(api, nameArg, { root, bench, remoteUrl, framework }) {
  const own = ownName(root), typed = String(nameArg || "").trim(), name = typed || own.name;
  if (!typed && own.cut) say(`  ${own.cut}`);
  try { return await createProject(api, { name, root, bench, remoteUrl, framework }); }
  catch (e) {
    if (e instanceof ApiError && e.status === 409) throw new Fail(`a project named "${name}" already exists`, { fix: `phd link --project "${name}"` });
    throw e;
  }
}

export async function createProject(api, { name, root, bench, remoteUrl, framework }) {
  const fw = framework || await detectFramework(root);
  const body = { name, framework: fw, rootPath: root, repoUrl: remoteUrl ?? undefined };
  // a bench root is the bench; an app inside one is the project's code, with the bench beside it
  if (fw === "frappe" && bench) { body.benchPath = bench.bench; if (bench.app) body.frappeApp = bench.app; }
  return api.post("/api/projects", body);
}
