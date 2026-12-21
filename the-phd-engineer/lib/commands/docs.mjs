import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import path from "node:path";
import { signedIn, linked, withDevice, requireGit } from "./context.mjs";
import { configDir, CLI_PATH, lockDir } from "../paths.mjs";
import { readJsonFile, writeJsonFile } from "../config.mjs";
import { readState } from "../state.mjs";
import { knownLinks } from "../project.mjs";
import { tryLock } from "../lock.mjs";
import { cachedContext, syncDocs } from "../documentation.mjs";
import { Fail, say, printable } from "../log.mjs";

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
  const result = await syncDocs({api,cfg,env:ctx.env,root:l.root,projectId:l.project,mode,
    remove:flags.includes("--delete"),accept:flags.includes("--accept-cloud")});
  say(`${result.status} · ${result.count} files · ${result.uploaded} uploaded · ${result.downloaded} downloaded`);
  say(`Local ${result.localAt || "—"} · Cloud ${result.cloudAt || "—"} · ${printable(l.root)}`);
  if (result.contextAt) say("Context " + result.contextAt + " · " + printable(result.contextPath));
  if (result.backup) say("Previous copies saved in " + printable(result.backup));
  for (const issue of result.issues) say("  " + printable(issue));
  if (result.issues.length) throw new Fail("Review the affected files. To keep the cloud versions and back up your copies, run phd docs pull --accept-cloud.");
}
