import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import path from "node:path";
import { constants } from "node:os";
import { signedIn, linked, withDevice, requireGit } from "./context.mjs";
import { configDir, CLI_PATH, lockDir } from "../paths.mjs";
import { readJsonFile, writeJsonFile } from "../config.mjs";
import { readState } from "../state.mjs";
import { knownLinks } from "../project.mjs";
import { tryLock } from "../lock.mjs";
import { cachedContext, syncDocs } from "../documentation.mjs";
import { b, dim, err, Fail, say, printable, warn } from "../log.mjs";
import { plural, syncProgress } from "../progress.mjs";

const control = env => path.join(configDir(env),"docs-watch.json");
const enabled = env => env.PHD_DOCS_WATCH !== "0" && readJsonFile(control(env))?.enabled !== false;

export function startReceiver(env,cfg,manual=false) {
  if (manual) writeJsonFile(control(env),{enabled:true},0o600);
  if (!enabled(env) || (!manual && cfg.sources.token !== "config")) return false;
  // No credentials on the command line. A single receiver handles all verified links.
  const child = spawn(process.execPath,[CLI_PATH,"docs","watch"],{
    detached:true,stdio:"ignore",cwd:configDir(env),env,windowsHide:true
  });
  child.on("error",()=>{});
  child.unref();
  return true;
}

export async function receiveAll(ctx) {
  const {env} = ctx;
  const {api,cfg} = signedIn(ctx);
  const state = readState(env);
  let checked = 0;
  for (const {root,projectId} of knownLinks(state,cfg)) {
    const remembered = state.links[root];
    if (remembered.projectId !== projectId || remembered.url !== cfg.url || !remembered.posted) continue;
    checked++;
    try {
      await syncDocs({api,cfg,env,root,projectId,mode:"receive",auto:true});
    } catch (e) {
      // Offline devices retry without re-registering, so a dashboard pause persists.
      if (e.status === 401) break;
    }
  }
  return checked;
}

async function watch(ctx) {
  const lock = tryLock(path.join(lockDir(ctx.env),"docs-watch"),{staleMs:180000});
  if (!lock) return;
  const beat = setInterval(()=>lock.touch(),30000);
  try {
    let nextSkills = 0;
    while (enabled(ctx.env)) {
      const { cfg } = signedIn(ctx);
      const auto = cfg.skillsAuto && cfg.deviceId && cfg.sources.token === "config";
      const projects = await receiveAll(ctx);
      if (!projects && !auto) break;
      if (auto && Date.now() >= nextSkills) {
        try {
          const { syncSelected } = await import("./skills.mjs");
          await syncSelected(ctx, { background: true });
        } catch { /* Retry even if another install held the lock or the device is offline. */ }
        nextSkills = Date.now() + 300_000;
      }
      for (let i=0; i<12 && enabled(ctx.env); i++) await wait(5000);
    }
  } finally { clearInterval(beat); lock.release(); }
}

const SIGNALS = ["SIGINT","SIGTERM","SIGHUP"];
/** A sync that a person started: each step is shown, and Ctrl+C says where it stopped.
 * >>> WHY exit at once and wait for nothing: Node runs this between two steps, never inside one, so no
 * file is half written, and syncDocs saves its journal on the way out (see there). */
export async function syncByHand(options) {
  const shown = syncProgress();
  const stop = signal => {
    shown.end();
    const at = shown.reached();
    err(`\n  ${warn("○")} Stopped${at ? ` after ${at.done} of ${at.of} changes` : ""}. Both copies are whole. Run the same command again to go on from there.\n`);
    process.exit(128 + constants.signals[signal]);
  };
  for (const s of SIGNALS) process.once(s,stop);
  try {
    return await syncDocs({...options,onProgress:shown.onProgress});
  } catch (e) {
    // syncDocs explains itself in plain Errors. Any other kind is a bug, and keeps its stack.
    throw e?.constructor === Error ? new Fail(e.message) : e;
  } finally {
    for (const s of SIGNALS) process.off(s,stop);
    shown.end();
  }
}

const TAKE = "phd docs pull --accept-cloud";
const KEPT = "It replaces every file that differs from the dashboard, and saves your copies first.";
/** What a person can do about each kind of issue (`compare` in lib/documentation.mjs). */
const DECIDE = [
  ["both","Changed here and in the dashboard",`To use the dashboard's version, run ${TAKE}. ${KEPT}`],
  ["older","Older here than in the dashboard",`To send your version, save the file again and sync. To use the dashboard's version, run ${TAKE}. ${KEPT}`],
  ["removed","Removed here, still in the dashboard","To remove all of these there too, run phd docs sync --delete. They go to the Bin."],
  ["large","Too large to sync","Make the picture smaller or split the page, then sync again."],
  ["failed","Could not be synced","Run the command again. If a file fails again, its line says why."],
];
const SHOWN = 10;
function sayIssues(issues) {
  for (const [kind,title,step] of DECIDE) {
    const some = issues.filter(i => i.kind === kind);
    if (!some.length) continue;
    say(`\n  ${b(title)} (${some.length})`);
    // a script or Claude gets every name; a person at a terminal gets a list they can read
    const list = process.stdout.isTTY ? some.slice(0,SHOWN) : some;
    for (const i of list) say("    " + printable(["large","failed"].includes(kind) ? i.text : i.path));
    if (list.length < some.length) say(dim(`    and ${some.length - list.length} more. Add | cat to the command to list them all`));
    say("    " + step);
  }
}

export async function docs(argv,ctx) {
  const [mode="sync", ...flags] = argv;
  if (flags.some(f => !(mode==="sync" && f==="--delete") && !(mode==="pull" && f==="--accept-cloud")))
    throw new Fail("Use phd docs sync [--delete] or phd docs pull [--accept-cloud]");
  if (mode === "stop") {
    writeJsonFile(control(ctx.env),{enabled:false},0o600);
    return say("Background downloads stopped. Claude can still sync after a turn.");
  }
  if (mode === "watch") return watch(ctx);
  const {cfg:initial,api} = signedIn(ctx);
  if (mode === "show") {
    const l = linked(ctx,initial);
    await requireGit(l.root);
    const saved = cachedContext(initial,l.project,l.root,ctx.env);
    if (!saved) throw new Fail("Run phd context sync in this checkout first.");
    return say(JSON.stringify(saved,null,2));
  }
  if (mode === "start") {
    if (!initial.skillsAuto && !knownLinks(readState(ctx.env),initial).length) throw new Fail("Link a Git project with phd link first.");
    startReceiver(ctx.env,initial,true);
    return say("Background downloads enabled for linked projects and auto-sync skills. Check Knowledge → Docs for the last report.");
  }
  if (!["sync","status","pull"].includes(mode)) throw new Fail("Use phd docs sync, status, pull, start, watch or stop.");
  const l = linked(ctx,initial);
  const cfg = await withDevice(ctx,initial,api);
  const result = await syncByHand({api,cfg,env:ctx.env,root:l.root,projectId:l.project,mode,
    remove:flags.includes("--delete"),accept:flags.includes("--accept-cloud")});
  say(`${result.status} · ${result.count} files · ${result.uploaded} uploaded · ${result.downloaded} downloaded${result.removed ? ` · ${result.removed} removed from the dashboard` : ""}`);
  say(`Local ${result.localAt || "—"} · Cloud ${result.cloudAt || "—"} · ${printable(l.root)}`);
  if (result.contextAt) say("Context " + result.contextAt + " · " + printable(result.contextPath));
  if (result.backup) say("Previous copies saved in " + printable(result.backup));
  const {send,take} = result.waiting;
  if (send || take) say([send && `${plural(send,"file")} to send`, take && `${plural(take,"change")} to download`].filter(Boolean).join(" · ") + " · run phd context sync");
  sayIssues(result.issues);
  if (result.issues.length) throw new Fail(`${plural(result.issues.length,"file")} ${result.issues.length === 1 ? "needs" : "need"} a decision. The lines above say what to do. Everything else is done.`);
}
