import { setTimeout as wait } from "node:timers/promises";
import { constants } from "node:os";
import { signedIn, linked, withDevice, requireGit } from "./context.mjs";
import { clientFor } from "../client.mjs";
import { loadConfig } from "../config.mjs";
import { registerDevice } from "../device.mjs";
import { readState } from "../state.mjs";
import { forgetLink, knownLinks, placeOf } from "../project.mjs";
import { tryLock } from "../lock.mjs";
import { isPaused } from "../api.mjs";
import { cachedAt, cachedContext, syncDocs } from "../documentation.mjs";
import { readableCopy } from "../offlineBrief.mjs";
import { ago, b, dim, err, Fail, say, printable, warn } from "../log.mjs";
import { plural, syncProgress } from "../progress.mjs";
import { backgroundSync, chooseBackgroundSync, receiverLock, RECEIVER_STALE_MS, startReceiver } from "../receiver.mjs";

export async function receiveAll(ctx) {
  const {env} = ctx;
  const {api,cfg} = signedIn(ctx);
  const state = readState(env);
  let checked = 0;
  for (const {root,projectId} of knownLinks(state,cfg,env)) {
    const remembered = state.links[root];
    if (remembered.projectId !== projectId || remembered.url !== cfg.url || !remembered.posted) continue;
    // Up to 0.3.7 a session in a worktree made it one of these folders. Each minute asked for it, and pages came into it that nobody wrote there (#card1717)
    if (await placeOf({cfg,env,root,projectId}) !== root) { forgetLink(env,root); continue; }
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

/** Between two checks. A test sets it short, to watch many of these minutes in a second. */
const everyMs = env => Number(env.PHD_DOCS_WATCH_MS) >= 100 ? Number(env.PHD_DOCS_WATCH_MS) : 60_000;

/** Look for changes until background sync is switched off. In a terminal it is the person's own run: until Ctrl+C. */
async function watch(ctx) {
  const here = process.stdout.isTTY === true, goesOn = () => here || backgroundSync(ctx.env);
  if (!goesOn()) return say("Background sync is off on this computer. phd context start switches it on.");
  const lock = tryLock(receiverLock(ctx.env),{staleMs:RECEIVER_STALE_MS});
  if (!lock) return say("Another phd on this computer looks for changes already.");
  if (here) say("Looking for changes every minute. Ctrl+C ends it.");
  const beat = setInterval(()=>lock.touch(),30000);
  try {
    let nextSkills = 0;
    while (goesOn()) {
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
      // the switch is looked at in between, so that `phd context stop` is heard within 5 seconds
      for (const next = Date.now() + everyMs(ctx.env); goesOn() && Date.now() < next;) await wait(Math.min(5000,next - Date.now()));
    }
  } finally { clearInterval(beat); lock.release(); }
}

const SIGNALS = ["SIGINT","SIGTERM","SIGHUP"];
/** A sync that a person started: each step is shown, and Ctrl+C and a lost connection say where it stopped.
 * >>> WHY exit at once and wait for nothing: Node runs this between two steps, never inside one, so no
 * file is half written, and syncDocs saves its journal on the way out (see there). */
export async function syncByHand(options) {
  const shown = syncProgress();
  const stop = signal => {
    shown.end();
    const at = shown.reached();
    err(`\n  ${warn("○")} Stopped${at ? ` after ${at.done} of ${plural(at.of,"change")}` : ""}. Both copies are whole. Run the same command again to go on from there.\n`);
    process.exit(128 + constants.signals[signal]);
  };
  for (const s of SIGNALS) process.once(s,stop);
  try {
    return await syncDocs({...options,onProgress:shown.onProgress});
  } catch (e) {
    shown.end();
    if (e.issues) sayIssues(e.issues);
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
  ["open","Not done","The next run goes on from here."],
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

const FEW = 5;
/** The files that no sync ever sends. >>> WHY only a few, for a script too: nobody has to decide about them, and an exported site is thousands. */
function sayLeftOut(files) {
  if (!files.length) return;
  say(`\n  ${b("Not sent to the dashboard")} (${files.length})`);
  for (const {path,why} of files.slice(0,FEW)) say(`    ${printable(path)} — ${why}`);
  if (files.length > FEW) say(dim(`    and ${files.length - FEW} more`));
  say("    Rename or move a file to send it.");
}

/** Devices in the dashboard says whether background sync is on. Without an answer the next session tells it. → why it was refused */
async function tellDevices(ctx) {
  const cfg = loadConfig(ctx);
  if (!cfg.url || !cfg.token) return;
  try { await registerDevice(clientFor(cfg,ctx.env,{timeoutMs:4000}),ctx.env); } catch (e) { return e; }
}

export async function docs(argv,ctx) {
  const [mode="sync", ...flags] = argv;
  if (flags.some(f => !(mode==="sync" && f==="--delete") && !(mode==="pull" && f==="--accept-cloud") && !(mode==="show" && f==="--json")))
    throw new Fail("Use phd docs sync [--delete], phd docs pull [--accept-cloud] or phd context show [--json]");
  if (mode === "stop") {
    chooseBackgroundSync(ctx.env,false);
    say("Background sync is off on this computer. Rules and pages still arrive while you work in Claude Code.");
    return tellDevices(ctx);
  }
  if (mode === "watch") return watch(ctx);
  const {cfg:initial,api} = signedIn(ctx);
  if (mode === "show") {
    const l = linked(ctx,initial);
    await requireGit(l.root);
    // a second working copy (git worktree) is never synced, so it shows the copy of the repository's own folder
    const at = await placeOf({cfg:initial,env:ctx.env,root:l.root,projectId:l.project}), there = at === l.root ? "" : ` in ${printable(at)}`;
    const saved = cachedContext(initial,l.project,at,ctx.env);
    if (!saved) throw new Fail(`Run phd context sync${there || " in this checkout"} first.`);
    const asOf = cachedAt(initial,l.project,at,ctx.env);
    // a script and Claude get the data, a person at a terminal gets a text they can read
    say(process.stdout.isTTY && !flags.includes("--json") ? readableCopy(saved) : JSON.stringify({asOf,...saved},null,2));
    return err(`  ${warn("○")} This is the copy on this computer, from ${ago(asOf)}. To bring it up to date: phd context sync${there}`);
  }
  if (mode === "start") {
    if (!initial.skillsAuto && !knownLinks(readState(ctx.env),initial,ctx.env).length) throw new Fail("Link a Git project with phd link first.");
    chooseBackgroundSync(ctx.env,true);
    startReceiver(ctx.env,initial,true);
    say("Background sync is on. This computer looks for changes in linked projects every minute, and for marked skills every five, also while nobody works. phd context stop switches it off.");
    if (isPaused(await tellDevices(ctx))) err(`  ${warn("!")} This computer is marked offline, so nothing is synced until you choose Resume device on ${initial.url}/devices`);
    return;
  }
  if (!["sync","status","pull"].includes(mode)) throw new Fail("Use phd docs sync, status, pull, start, watch or stop.");
  const l = linked(ctx,initial);
  const cfg = await withDevice(ctx,initial,api);
  const result = await syncByHand({api,cfg,env:ctx.env,root:l.root,projectId:l.project,mode,
    remove:flags.includes("--delete"),accept:flags.includes("--accept-cloud")});
  say(`${result.status} · ${plural(result.count,"file")} · ${result.uploaded} uploaded · ${result.downloaded} downloaded${result.removed ? ` · ${result.removed} removed from the dashboard` : ""}`);
  say(`Local ${result.localAt || "—"} · Cloud ${result.cloudAt || "—"} · ${printable(l.root)}`);
  if (result.contextAt) say("Context " + result.contextAt + " · " + printable(result.contextPath));
  if (result.backup) say("Previous copies saved in " + printable(result.backup));
  const {send,take} = result.waiting;
  if (send || take) say([send && `${plural(send,"file")} to send`, take && `${plural(take,"change")} to download`].filter(Boolean).join(" · ") + " · run phd context sync");
  sayLeftOut(result.leftOut);
  sayIssues(result.issues);
  if (result.issues.length) throw new Fail(`${plural(result.issues.length,"file")} ${result.issues.length === 1 ? "needs" : "need"} a decision. The lines above say what to do. Everything else is done.`);
}
