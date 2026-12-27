/**
 * `phd link [--project <ref|id|name>] [--create "<name>"] [--framework <f>] [--unlink]`
 *
 * Ties this folder to a dashboard project: writes `.phd.json` at the repo root (commit it), tells
 * the dashboard where the project lives on THIS device, and drops the SOP into `.phd/SOP.md`.
 */
import { statSync } from "node:fs";
import path from "node:path";
import { ApiError } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { pushGit } from "../push.mjs";
import { setupDocs } from "../documentation.mjs";
import { startReceiver } from "../receiver.mjs";
import { syncByHand } from "./docs.mjs";
import { repoRoot, remoteOf } from "../git.mjs";
import { benchContext } from "../index/frappe.mjs";
import { b, dim, Fail, ok, printable, say, warn } from "../log.mjs";
import { activeLink, detectFramework, detectRoot, findLink, forgetLink, LINK_FILE, rememberLink, removeLink, writeLink } from "../project.mjs";
import { applySop, removeImport, SOP_REL } from "../sop.mjs";
import { missingMemory } from "../benchMemory.mjs";
import { projectState, readState, updateState } from "../state.mjs";
import { ask, interactive, signedIn, withDevice } from "./context.mjs";

// project names and refs come from the dashboard: printed only through printable()
const label = (p) => `${b(printable(p.name))} ${dim(`#${printable(p.ref)}`)}`;

function pick(projects, wanted) {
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
function keepLink(env, { inside, root, prior, wanted = null }) {
  if (!inside || prior?.root !== root || prior.project === wanted) return;
  const known = readState(env).projects[prior.project];
  throw new Fail(`${printable(inside)} has no Git repository of its own, and ${printable(root)} is linked to ${known?.name ? label(known) : "another project"}. Nothing was changed`, {
    fix: `make this folder a repository first (git init), then it can have a project of its own. The Guide in the dashboard has the steps: Several services in one folder\n       to move all of the repository to another project, run the same command in ${printable(root)}`,
  });
}

export async function link(argv, ctx) {
  const args = parseArgs(argv, { string: ["project", "create", "framework"], boolean: ["unlink"] });
  const { env, cwd } = ctx;
  const { cfg: cfg0, api } = signedIn(ctx);
  const root = await detectRoot(cwd);

  if (args.unlink) {
    const cur = findLink(root);
    if (!cur || cur.root !== root) throw new Fail(`${root} has no ${LINK_FILE}`);
    try { await api.post("/api/agent/link", { deviceId: cfg0.deviceId, projectId: cur.project, path: null, root }); } catch { /* the local unlink still stands */ }
    removeLink(root); removeImport(root); forgetLink(env, root);
    say(`  ${ok("✓")} Unlinked ${root} ${dim(`(${SOP_REL} is left in place — delete it if you no longer want it)`)}`);
    return;
  }

  if (!await repoRoot(root)) throw new Fail("Git is required to link this project.", {fix:"Open a Git checkout or initialise this project with git init, then run phd link."});
  const cfg = await withDevice(ctx, cfg0, api);
  const remoteUrl = await remoteOf(root);
  const bench = await benchContext(root);
  let project = null, via = null;

  const prior = activeLink(root,cfg).link, inside = insideOf(root, cwd);
  if (!args.project && args.create === undefined && prior?.root === root) {
    project = (await api.get("/api/projects")).find(p=>p.id === prior.project);
    if (!project) throw new Fail("This checkout references an unavailable project. Choose the correct one with phd link --project <ref>.");
    via = "link";
  } else if (args.project) {
    const projects = await api.get("/api/projects");
    project = pick(projects, args.project);
    if (!project) throw new Fail(`no project matches "${args.project}"`, { fix: `phd link --project <ref>     one of: ${printable(projects.map((p) => `#${p.ref} ${p.name}`).join(", ")) || "(none yet)"}\n       phd link --create "<name>"` });
    keepLink(env, { inside, root, prior, wanted: project.id });
    via = "chosen";
  } else if (args.create !== undefined) {
    keepLink(env, { inside, root, prior });
    project = await create(api, args.create, { root, bench, remoteUrl, framework: args.framework });
    via = "created";
  } else {
    const r = await api.post("/api/agent/resolve", { cwd: root, deviceId: cfg.deviceId, remoteUrl: remoteUrl ?? undefined }, { repeat: true });
    if (r?.project) { project = r.project; via = r.via; }
    else {
      const projects = await api.get("/api/projects");
      const suggestion = path.basename(root);
      if (!interactive()) {
        throw new Fail("the dashboard does not know this folder yet", { fix: `phd link --project <ref>     one of: ${printable(projects.map((p) => `#${p.ref} ${p.name}`).join(", ")) || "(none yet)"}\n       phd link --create "${suggestion}"` });
      }
      say(`\n  Which project is ${b(root)}?\n`);
      projects.forEach((p, i) => say(`    ${String(i + 1).padStart(2)}. ${label(p)}${p.framework ? dim(`  ${printable(p.framework)}`) : ""}`));
      say(`     n. create a new project\n`);
      const answer = await ask("  Number, #ref, or n: ");
      if (/^n$/i.test(answer)) {
        project = await create(api, (await ask(`  Name [${suggestion}]: `)) || suggestion, { root, bench, remoteUrl, framework: args.framework });
        via = "created";
      } else {
        project = /^\d+$/.test(answer) ? projects[Number(answer) - 1] : pick(projects, answer);
        if (!project) throw new Fail("no such project", { fix: "phd link" });
        via = "chosen";
      }
    }
  }

  const before = findLink(root);
  const { file, written } = writeLink(root, { project: project.id, url: cfg.url });
  const binding = await api.post("/api/agent/link", { deviceId: cfg.deviceId, projectId: project.id, path: root, remoteUrl });
  if (binding?.repository) say("  " + printable(binding.repository));
  rememberLink(env, { root, projectId: project.id, url: cfg.url });
  updateState((s) => {
    if (s.links?.[root]) s.links[root].posted = true;
    Object.assign(projectState(s, project.id), { name: project.name, ref: project.ref, frappeApp: project.frappeApp ?? null });
  }, env);

  say(`\n  ${ok("✓")} ${root}\n    → ${label(project)}  ${dim(`(${via === "link" ? "already linked on this device" : via === "remote" ? "matched by its git remote" : via === "path" ? "matched by its path" : via})`)}`);
  if (inside && prior?.root !== root) say(`    The whole repository is linked: ${printable(inside)} has no Git repository of its own`);
  if (before && before.root === root && before.project !== project.id) say(warn(`    (it was linked to project ${before.project} before)`));
  if (written) say(`  ${ok("✓")} wrote ${path.relative(cwd, file) || LINK_FILE}  ${dim("— no secrets in it; commit it so every clone knows its project")}`);
  else say(`  ${ok("✓")} ${path.relative(cwd, file) || LINK_FILE} already names this project  ${dim("(it is a link inside this checkout; phd never writes through a link)")}`);

  setupDocs(root);
  if (remoteUrl) await pushGit({api,cfg,env,root,projectId:project.id}).catch(e=>say(warn(printable(e.message))));
  try {
    const docs = await syncByHand({api,cfg,env,root,projectId:project.id,mode:"receive"});
    say("  Project context and documentation · " + docs.status + " · phd docs sync to publish local changes");
    if (startReceiver(env,cfg)) say("  Background sync is on, so this computer looks for changes here every minute too · phd context stop switches it off");
  } catch (e) { say(warn("  Check documentation with phd docs status • " + printable(e.message))); }

  try {
    const brief = await api.get("/api/agent/briefing", { query: { project: project.id, event: "start" } });
    const r = applySop(root, project.id, brief, env);
    if (r.importSkipped) {
      const rel = path.relative(root, r.importSkipped.file);
      say(warn(`  ! ${r.importSkipped.reason}.\n    To keep the SOP in Claude's context, ${r.importSkipped.readable ? `add this line to ${rel} by hand` : `make ${rel} a plain file (or a link to a .md file the repository tracks) holding this line`}: ${r.importSkipped.importLine}`));
    }
    else if (r.sopWritten || r.importAdded) say(`  ${ok("✓")} ${SOP_REL} written, and CLAUDE.md imports it  ${dim("— the SOP is in Claude's context on every machine")}`);
    const missing = await missingMemory(root, brief.project?.frappeApp ?? null);
    if (missing.length) say(`  Claude memory is missing: ${missing.join(", ")}\n    ${dim("Claude creates it in the next session you open here")}`);
  } catch (e) { say(dim(`    (the SOP file will be written by the first session: ${e instanceof ApiError ? e.message : e})`)); }
  say(`\n  Next:  ${b("phd index")}  send the code index      ${b("phd git")}  send the git state      ${b("phd sync")}  upload Claude Code sessions\n`);
}

async function create(api, nameArg, { root, bench, remoteUrl, framework }) {
  const name = String(nameArg || "").trim() || path.basename(root);
  const fw = framework || await detectFramework(root);
  const body = { name, framework: fw, rootPath: root, repoUrl: remoteUrl ?? undefined };
  // a bench root is the bench; an app inside one is the project's code, with the bench beside it
  if (fw === "frappe" && bench) { body.benchPath = bench.bench; if (bench.app) body.frappeApp = bench.app; }
  try { return await api.post("/api/projects", body); }
  catch (e) {
    if (e instanceof ApiError && e.status === 409) throw new Fail(`a project named "${name}" already exists`, { fix: `phd link --project "${name}"` });
    throw e;
  }
}
