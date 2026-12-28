import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readConfigFile, readJsonFile, writeJsonFile } from "./config.mjs";
import { documentationGit, isWorktreeOf, remoteOf } from "./git.mjs";
import { lockDir, configDir } from "./paths.mjs";
import { applySop } from "./sop.mjs";
import { branchOf, bringsLink, findLink, onlyOnBranch } from "./project.mjs";
import { readState } from "./state.mjs";
import { waitLock } from "./lock.mjs";
import { ApiError, notLinkedHere } from "./api.mjs";
import { placeOf } from "./project.mjs";
import { bytes as sized, Fail, printable } from "./log.mjs";

export const REMINDER = "Check developer and user documentation for this change. Update both in phd documentation, remove obsolete pages, refresh screen shots and run phd docs sync.";
const top = "phd documentation";
const folders = ["dev documentation", "user documentation", "user documentation/screen shots"];
const sha = data => createHash("sha256").update(data).digest("hex");
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const now = () => new Date().toISOString();
const sleep = ms => new Promise(done => setTimeout(done,ms));

/** >>> RULE: base64 makes a file a third larger, and the dashboard reads 8,000,000 bytes of JSON
 * (MAX_JSON_BODY in its lib/auth/policy.ts). A larger number here is refused there, on every run. */
export const FILE_LIMIT = 5.5 * 1024 * 1024;
/** What a run by hand does: wait out a bad connection, and move four files at a time. */
const BY_HAND = {tries:5, parallel:4, timeoutMs:120_000};
/** >>> WHY less in the background: Claude's hook stops its worker after a fixed time, and the next
 * turn carries on. One attempt leaves the most time for the other files. */
const UNATTENDED = {tries:1, parallel:1, timeoutMs:undefined};
/** The longest a run waits without one answer, all its tries and files together (#card1410: it was eleven minutes).
 * >>> WHY less than two minutes: Claude runs this too, and its shell ends a command then, before it can say how far it got. */
const SILENCE_MS = 100_000;
export const LOST_AFTER = 3; // files, or waiting sessions, in a row without an answer: it is the connection, not the file
const SAVE_GAP_MS = 1000;

function folder(dir, create) {
  if (!stat(dir) && create) {
    try { fs.mkdirSync(dir); } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  if (!stat(dir)?.isDirectory()) throw new Error("Missing or unsafe documentation folder. Check " + dir);
  return dir;
}

export function setupDocs(root, create = true) {
  const base = folder(path.join(root,top), create);
  for (const part of folders) folder(path.join(base,part), create);
  return base;
}

/**
 * Take away the folders that `setupDocs` made, as far as nothing is in them. Never through a link. → was there one?
 * `look`: only say so.
 */
export function removeEmptyDocs(root, {look = false} = {}) {
  const base = path.join(root,top), gone = new Set();
  if (!stat(base)?.isDirectory()) return false;
  for (const dir of [...[...folders].reverse().map(part => path.join(base,part)), base]) {
    if (!stat(path.dirname(dir))?.isDirectory() || !stat(dir)?.isDirectory()) continue;
    if (fs.readdirSync(dir).some(name => !gone.has(path.join(dir,name)))) continue;
    if (!look) fs.rmdirSync(dir);
    gone.add(dir);
  }
  return gone.size > 0;
}

const ODD = /[\\:<>"|?*\x00-\x1f\x7f]/u;
function allowed(p) {
  if (typeof p !== "string" || p.length > 512 || p !== p.normalize("NFC") || ODD.test(p)) return false;
  const parts = p.split("/");
  if (parts.length < 2 || parts.length > 16 || parts.some(s => !s || s.startsWith(".") || /[. ]$/.test(s) || s.toLowerCase() === "node_modules")) return false;
  if (parts[0] !== folders[0] && parts[0] !== folders[1]) return false;
  return p.startsWith(folders[2] + "/") ? /\.(png|jpe?g|gif|webp)$/i.test(p) : /\.md$/i.test(p);
}

/** Why `allowed` says no to a file of this folder, in words for the person whose file it is. */
function whyNotSent(p) {
  const parts = p.split("/"), odd = ODD.exec(p)?.[0];
  if (odd) return printable(odd) ? `a name cannot have ${odd}${odd === ":" ? " (Finder shows it as /)" : ""}` : "its name has a sign that is not shown";
  if (parts.some(s => /[. ]$/.test(s))) return "a name cannot end with a dot or a space";
  if (p.length > 512 || parts.length > 16) return "its path is longer than 512 characters or 16 folders";
  if (p.startsWith(folders[2] + "/")) return "only pictures are sent from screen shots: .png, .jpg, .gif or .webp";
  return /\.(png|jpe?g|gif|webp)$/i.test(p) ? `a picture belongs in ${folders[2]}` : "a page needs a name that ends in .md";
}

function target(base, relative, create = false) {
  if (!allowed(relative)) throw new Error("Unexpected documentation path");
  let dir = folder(base, false);
  const parts = relative.split("/");
  for (const s of parts.slice(0,-1)) dir = folder(path.join(dir,s),create);
  const file = path.join(dir,parts.at(-1));
  const st = stat(file);
  if (st && (!st.isFile() || st.nlink !== 1)) throw new Error("Unsafe file or link at " + relative);
  return file;
}

function read(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) throw new Error("Cannot sync linked files");
    if (info.size > FILE_LIMIT) throw new Error("Compress this file before syncing " + file);
    const bytes = fs.readFileSync(fd);
    return { bytes, hash: sha(bytes), size: info.size, mtime: info.mtime.toISOString() };
  } finally { fs.closeSync(fd); }
}

/** Every file that syncs, and beside it what does not: `large` by name with its size, `leftOut` with the reason, `{path,why}`.
 * >>> WHY a large file is set aside and does not stop the scan: one picture must not keep every page here.
 * >>> RULE (#card1797): a file that is never sent is in `leftOut`. Its owner believes that it is in the dashboard. */
function scan(base, onFile = () => {}) {
  const files = new Map(), large = new Map(), names = new Set(), leftOut = [];
  function visit(rel) {
    const dir = folder(path.join(base,rel),false);
    for (const ent of fs.readdirSync(dir,{withFileTypes:true})) {
      if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
      const raw = rel + "/" + ent.name;
      if (ent.isSymbolicLink()) throw new Error("Remove the symbolic link at " + raw);
      if (ent.isDirectory()) { visit(raw); continue; }
      const p = raw.normalize("NFC");
      if (!allowed(p)) { leftOut.push({path:p,why:whyNotSent(p)}); continue; }
      if (names.has(p.toLowerCase()) || !ent.isFile() || (!stat(path.join(base,p)) && p !== raw))
        throw new Error("Check for duplicate or incompatible filenames at " + raw);
      const file = target(base,p), full = stat(file).size;
      names.add(p.toLowerCase());
      if (full > FILE_LIMIT) { large.set(p,full); continue; }
      const { hash, size, mtime } = read(file);
      files.set(p,{hash,size,mtime});
      onFile(files.size);
    }
  }
  visit(folders[0]); visit(folders[1]);
  // What lies beside the two folders is not looked into. A disk that takes "User documentation" for the same name has it once.
  const beside = fs.readdirSync(base,{withFileTypes:true}), there = new Set(beside.map(ent => ent.name));
  for (const ent of beside) {
    const same = ent.name.toLowerCase();
    if (ent.name.startsWith(".") || folders.includes(ent.name) || (folders.includes(same) && !there.has(same))) continue;
    leftOut.push({path:ent.name.normalize("NFC") + (ent.isDirectory() ? "/" : ""),why:`only ${folders[0]} and ${folders[1]} are sent`});
  }
  return { files, large, leftOut:leftOut.sort((a,b) => a.path < b.path ? -1 : 1) };
}

function cloudFiles(summary) {
  const map = new Map(), seen = new Set();
  if (!Array.isArray(summary?.files) || !/^[a-f0-9]{64}$/.test(summary.version)) throw new Error("Invalid cloud file list");
  for (const f of summary.files) {
    if (!allowed(f.path) || seen.has(f.path.toLowerCase()) || !/^[a-f0-9]{64}$/.test(f.hash) ||
        !/^[\w.-]{1,160}$/.test(f.id) || !Number.isFinite(Date.parse(f.updatedAt)))
      throw new Error("Check cloud documentation filenames");
    seen.add(f.path.toLowerCase()); map.set(f.path,f);
  }
  return map;
}

function replaceFile(base, p, bytes, local, backup) {
  const dest = target(base,p,true);
  const old = stat(dest) ? read(dest) : null;
  if (old?.hash !== local?.hash) throw new Error("Changed while downloading");
  if (old) {
    const copy = path.join(backup,p);
    fs.mkdirSync(path.dirname(copy), {recursive:true,mode:0o700});
    fs.writeFileSync(copy,old.bytes,{flag:"wx",mode:0o600});
  }
  if (!bytes) { if (old) fs.unlinkSync(dest); return; }
  const tmp = path.join(path.dirname(dest),".phd-" + randomUUID());
  try {
    fs.writeFileSync(tmp,bytes,{flag:"wx", mode:0o644});
    if (old) {
      if (read(dest).hash !== old.hash) throw new Error("Edited while syncing");
      fs.renameSync(tmp,dest);
    } else fs.linkSync(tmp,dest); // exclusive create, never replace a concurrent new file
  } finally { if (stat(tmp)) fs.unlinkSync(tmp); }
}

const checkoutKey = (cfg, projectId, root) => sha(JSON.stringify([cfg.url,cfg.deviceId,projectId,root]));
const copiesDir = env => path.join(configDir(env),"documentation");
const copyFile = (cfg, projectId, root, env) => path.join(copiesDir(env),checkoutKey(cfg,projectId,root),"context.json");
/** The project as the dashboard last gave it to this checkout, or null. */
export const cachedContext = (cfg, projectId, root, env) => readJsonFile(copyFile(cfg,projectId,root,env));
/** When that copy was last the same as the dashboard's: the time of the file. */
export const cachedAt = (cfg, projectId, root, env) => stat(copyFile(cfg,projectId,root,env))?.mtime.toISOString() ?? null;
/** Delete the copy of every project (lib/client.mjs says when). → what could not be deleted: files of another user, as after `sudo phd`
 * >>> RULE: never versions.json or backups/ beside it. Without the first every page is a question to the
 * person, and the second are the person's own files.
 * >>> RULE: it does not throw. It runs in the middle of a sign-in, and of a request whose refusal the person has to read. */
export function forgetContexts(env) {
  const dir = copiesDir(env), left = [];
  const attempt = (at,run) => { try { return run(); } catch (e) { if (e.code !== "ENOENT") left.push(at); return []; } };
  for (const ent of attempt(dir,() => fs.readdirSync(dir,{withFileTypes:true}))) {
    const copy = path.join(dir,ent.name,"context.json");
    if (ent.isDirectory()) attempt(copy,() => fs.rmSync(copy,{force:true}));     // Finder leaves a file there
  }
  return left;
}

/**
 * How many pages of the project does this folder not have, or not in the same words? Only reads, here and there.
 * `counted`: how many pages the dashboard counts. Its list for the sync leaves out those about one app of a bench, and no folder has them.
 * >>> RULE: a folder that cannot be read has none of them. `phd unlink` keeps the project then, and no page is lost (#card1716).
 * >>> WHY the request does not name this computer: the dashboard refuses one that has no folder for the project. That is so after a run
 * that was cut off, and in a clone whose link came with Git.
 */
export async function pagesOnlyThere({api,root,projectId},counted = 0) {
  const there = [...cloudFiles(await api.get("/api/projects/" + encodeURIComponent(projectId) + "/docs/sync",{query:{manifest:1}}))];
  let here = new Map();
  try { here = scan(setupDocs(root,false)).files; } catch { /* no folder, or something in it that phd does not sync */ }
  const listed = there.filter(([p]) => /\.md$/i.test(p)).length;      // the dashboard counts no picture
  return there.filter(([p,f]) => here.get(p)?.hash !== f.hash).length + Math.max(0,counted - listed);
}

/** The copy of one folder that is not linked any more. For versions.json and backups/ the RULE above holds: linked again, it goes on from there. */
export const forgetContext = (cfg, projectId, root, env) => fs.rmSync(copyFile(cfg,projectId,root,env),{force:true});

/** Do `work` while no sync of this folder runs. A session that ended a moment ago can still be bringing its pages and rules. */
export async function betweenSyncs({cfg,env,root,projectId}, work) {
  const lock = await waitLock(path.join(lockDir(env),"docs-" + checkoutKey(cfg,projectId,root)),{waitMs:8000,staleMs:120000});
  try { return await work(); } finally { lock?.release(); }
}

/** Did the request fail in a way that can pass by itself: no answer, a busy or restarting server? */
export const passing = e => e instanceof ApiError && (["network","timeout"].includes(e.code) || [408,429,500,502,503,504].includes(e.status));

/** Run a request again while its failure can pass: after 2, 4, 8 and 16 seconds, or when the server says. */
async function persist(run, {tries, retryMs, onProgress, left, stopped = () => false}) {
  for (let n = 1; ; n++) {
    try { return await run(); }
    catch (e) {
      const wait = Math.max(retryMs * 2 ** n, Math.min(e.retryAfter,60) * 1000);
      if (n >= tries || !passing(e) || stopped() || wait >= left()) throw e;
      onProgress({step:"retry",seconds:Math.ceil(wait / 1000)});
      await sleep(wait);
    }
  }
}

/** Give each job to one of `width` workers. After a failure no job is started, and the ones under way
 * are waited for: nothing may still be writing when the lock is let go. */
async function eachOf(jobs, width, work) {
  let next = 0, failure = null;
  await Promise.all(Array.from({length:Math.min(width,jobs.length)}, async () => {
    while (!failure && next < jobs.length) {
      try { await work(jobs[next++],() => !!failure); } catch (e) { failure ??= e; }
    }
  }));
  if (failure) throw failure;
}

/** The end of a run that got no more answers: what it did until then, and as `issues` what it did not. */
function lost(e, {of, open, uploaded, downloaded, removed}) {
  const done = [uploaded && uploaded + " uploaded", downloaded && downloaded + " downloaded", removed && removed + " removed from the dashboard"].filter(Boolean);
  const where = open.size ? " after " + (of - open.size) + " of " + of + " files" : " before the last check";
  const said = of === null ? "did not answer (" + e.message + "). Nothing was changed, here or there"
    : "stopped answering" + where + (done.length ? ". Done: " + done.join(", ") : "");
  return Object.assign(new Fail("The dashboard " + said,{fix:"check your connection, then run the same command again. Finished files are not sent twice"}),
    {issues:[...open].map(path => ({kind:"open",path,text:path}))});
}

/** Three-way comparison against the last common version. Changes nothing on either side.
 * `take` brings the cloud's side here, `send` the other way. An issue is for the person to decide. */
function compare({local, large, remote, known, remove, accept}) {
  const same = [], take = [], send = [], issues = [];
  const issue = (kind,path,text) => issues.push({kind,path,text:path + text});
  for (const p of new Set([...local.keys(),...large.keys(),...remote.keys(),...Object.keys(known)])) {
    if (large.has(p)) { issue("large",p," is " + sized(large.get(p)) + ". The limit is " + sized(FILE_LIMIT)); continue; }
    const here = local.get(p), there = remote.get(p), last = known[p];
    if (here?.hash === there?.hash) { same.push({p,there}); continue; }
    const cloudChanged = there?.id !== last?.id || there?.updatedAt !== last?.updatedAt || there?.hash !== last?.hash;
    const localChanged = here?.hash !== last?.hash;
    if ((cloudChanged && !localChanged) || (accept && (there || last))) take.push({p,here,there,last,take:true});
    else if (cloudChanged) issue("both",p," changed on both sides");
    else if (here && there && here.mtime <= (there.sourceTime || there.updatedAt)) issue("older",p," is older than the cloud copy");
    else if (here || (remove && last && there)) send.push({p,here,there,last});
    else issue("removed",p," removed locally. Confirm with phd docs sync --delete");
  }
  return {same,take,send,issues};
}

/**
 * The dashboard keeps one folder of each computer for a project. Up to agent 0.3.7 the first session in a second working copy (`git worktree`)
 * took that place (now `placeOf` in lib/project.mjs prevents it), and the pages of the project stayed behind until somebody ran `phd link` (#card1665).
 * So the folder of the repository itself takes it back, and any folder does once the other one is gone. Between two clones a person decides.
 * >>> RULE: a folder in which a person ran `phd link` (`byHand`) keeps the place, also when it is a worktree: some work in one for good.
 */
async function takesBack(root,other,env) {
  if (!fs.existsSync(other)) return true;
  if (readState(env).links?.[other]?.byHand) return false;
  return isWorktreeOf(other,root);
}
/** Why the pages do not come from this folder, and what to do. */
const notTheFolder = async (root,other) => await isWorktreeOf(root,other)
  ? `This is a second working copy (git worktree) of ${printable(other)}, and the pages of the project come from there. Merge this branch, then run phd docs sync there.`
  : "Another folder is linked on this device. Check Devices before relinking.";
/** The dashboard has no folder of this computer for the project. `phd link` has nothing to do in a worktree or in an app of a bench, so the folder where it helps is named. */
async function noFolderYet(e,{cfg,env,root,projectId}) {
  const place = await placeOf({cfg,env,root,projectId});
  return place === root ? Object.assign(e,{folder:root}) : new Error(await notTheFolder(root,place));
}

/** Three-way comparison against the last common version, keyed by device AND checkout.
 * receive only downloads unambiguous changes. A pull with --accept-cloud explicitly
 * resolves conflicts, retaining copies of every replaced file outside the repository.
 *
 * `onProgress` hears each step ({step:"ask"|"read"|"plan"|"move"|"retry"|"check"}); lib/progress.mjs says it.
 *
 * >>> WHY it can be stopped at any moment and run again: a file is replaced in one step that no signal can
 * interrupt, the dashboard checks each page's hash before it keeps it, and the next run finds what is
 * already the same by comparing hashes. The journal only saves it from asking about the rest.
 */
export async function syncDocs({api,cfg,env,root,projectId,mode="sync",remove=false,accept=false,auto=false,onProgress=()=>{},retryMs=1000,silenceMs=SILENCE_MS}) {
  const key = checkoutKey(cfg,projectId,root);
  const lock = await waitLock(path.join(lockDir(env),"docs-" + key),{waitMs:auto && mode === "receive" ? 0 : 8000, staleMs:120000});
  if (!lock) {
    if (auto) return;
    throw new Error("Another documentation sync is in progress. Try again shortly.");
  }
  const beat = setInterval(() => lock.touch(),30000);     // one slow file can take longer than the lock's stale time
  beat.unref();
  const {tries,parallel,timeoutMs} = auto ? UNATTENDED : BY_HAND;
  let heard = 0;               // when the dashboard last answered, or this computer was last busy itself
  const left = () => heard + silenceMs - Date.now();
  const retry = {tries,retryMs,onProgress,left};
  /** >>> RULE: every request goes through here. That makes the limit one for the whole run, and not one for each file. */
  const ask = (request,how = retry) => persist(async () => {
    try { const answer = await request({timeoutMs,deadline:heard + silenceMs}); heard = Date.now(); return answer; }
    catch (e) { if (!passing(e)) heard = Date.now(); throw e; }
  },how);
  const location = path.join(copiesDir(env),key);
  const journal = path.join(location,"versions.json");
  const backup = path.join(location,"backups",randomUUID());
  const url = "/api/projects/" + encodeURIComponent(projectId) + "/docs/sync";
  const deviceId = cfg.deviceId;
  const previous = readJsonFile(journal);
  const state = previous || {files:{}};
  const report = {deviceId,root,git:false,status:"Review needed",count:0,localAt:state.localAt || null};
  let issues = [], uploaded = 0, downloaded = 0, removed = 0, savedAt = 0;
  let of = null, open = new Set();        // how many files this run has to move, and which are not done yet
  // >>> WHY not after every file: the journal lists every page, so writing it each time costs the square
  // of their number. What a stop loses is found again by hash (above).
  const save = () => { writeJsonFile(journal,state,0o600); savedAt = Date.now(); };
  const saveSoon = () => { if (Date.now() - savedAt >= SAVE_GAP_MS) save(); };
  try {
    const link = findLink(root,env);
    if (auto && (link?.project !== projectId || onlyOnBranch(link))) return;      // `phd unlink` had the lock (`betweenSyncs`), and what it took out stays out (#card1716)
    const git = await documentationGit(root,state);
    if (!git) throw new Error("Git required. Open the linked Git checkout.");
    Object.assign(report,{git:true,branch:git.branch,commit:git.head});
    // The code is for a caller that says it in its own words: a submodule stands on no branch after every clone, and that is no fault (#card1610).
    const stop = message => { throw Object.assign(new Error(message),{code:"branch"}); };
    if (onlyOnBranch(link)) stop(`The link of this folder is on ${branchOf(link)}, not on this one, so its pages wait until you are on that branch. To bring it here, ${bringsLink(link)}. Then run phd docs sync.`);
    if (!git.branch) stop("No branch is checked out in this folder, so its pages wait. Check one out, such as git switch main, and run phd docs sync.");
    if (!git.safe && !accept) stop("Git branch or history changed. Return to the linked branch or review and run phd docs pull --accept-cloud.");
    const contextPath = path.join(location,"context.json");
    const savedContext = readJsonFile(contextPath);
    const priorVersion = savedContext && sha(JSON.stringify(savedContext)) === state.contextVersion ? state.contextVersion : "new";
    const getManifest = () => ask(o => api.get(url,{query:{manifest:1,deviceId,context:priorVersion},...o}));
    onProgress({step:"ask"});
    heard = Date.now();
    let summary = await getManifest().catch(async e => { throw notLinkedHere(e) ? await noFolderYet(e,{cfg,env,root,projectId}) : e; });
    if (summary.registeredRoot && summary.registeredRoot !== root) {
      if (!await takesBack(root,summary.registeredRoot,env)) throw new Error(await notTheFolder(root,summary.registeredRoot));
      const remoteUrl = await remoteOf(root);
      await ask(o => api.post("/api/agent/link",{deviceId,projectId,path:root,remoteUrl},o));
    }
    let remote = cloudFiles(summary);
    const base = setupDocs(root, !previous || mode === "pull");
    const readFolder = () => {
      const found = scan(base,files => { if (files % 25 === 0) { lock.touch(); onProgress({step:"read",files}); } });
      heard = Date.now();
      return found;
    };
    let {files:local,large,leftOut} = readFolder();
    const oldFingerprint = state.fingerprint;

    const found = compare({local,large,remote,known:state.files,remove,accept});
    for (const {p,there} of found.same) {
      if (there) state.files[p] = there;
      else delete state.files[p];
    }
    // A page removed here is a question only for a run that could remove it there.
    issues = found.issues.filter(i => i.kind !== "removed" || mode === "sync");
    const take = mode === "status" ? [] : found.take, send = mode === "sync" ? found.send : [];
    const jobs = [...take,...send], ofBytes = send.reduce((n,j) => n + (j.here?.size ?? 0),0);
    of = jobs.length;
    open = new Set(jobs.map(j => j.p));
    onProgress({step:"plan",files:local.size + large.size,others:leftOut.length,same:found.same.filter(f => f.there).length,
      send:send.filter(j => j.here).length,sendBytes:ofBytes,take:take.length,remove:send.filter(j => !j.here).length});

    const download = async (there,o) => {
      const r = await api.get(url,{query:{file:there.id,version:there.updatedAt,deviceId},raw:"bytes",...o});
      if (!r.ok) throw new ApiError("Download changed or unavailable",{status:r.status,retryAfter:Number(r.headers.get("retry-after")) || 0});
      if (sha(r.body) !== there.hash) throw new Error("Download verification failed");
      return r.body;
    };
    const receive = async ({p,here,there},again) => {
      replaceFile(base,p,there ? await ask(o => download(there,o),again) : null,here,backup);
      if (there) state.files[p] = there;
      else delete state.files[p];
      downloaded++;
    };
    const publish = async ({p,here,last},again) => {
      const file = here ? target(base,p) : path.join(base,p);
      if (!here && stat(file)) throw new Error("File reappeared");
      const current = here && read(file);
      if (here && current.hash !== here.hash) throw new Error("Edited while syncing");
      const result = await ask(o => api.put(url,{deviceId,root,git:true,path:p,base:last?.updatedAt ?? null,id:last?.id ?? null,
        mtime:here?.mtime || now(),remove:!here,hash:here?.hash,data:current?.bytes.toString("base64")},o),again);
      if (here) { state.files[p] = result; uploaded++; }
      else { delete state.files[p]; removed++; }
    };
    let done = 0, sentBytes = 0, silent = 0;
    const unsure = new Set();     // sent, but the answer never came: the page may have arrived
    if (jobs.length) process.once("exit",save);
    try {
      await eachOf(jobs,parallel,async (job,stopped) => {
        const again = {...retry,stopped,onProgress:e => { if (!job.take) unsure.add(job.p); onProgress(e); }};
        try {
          await (job.take ? receive(job,again) : publish(job,again));
          open.delete(job.p);
          silent = 0;
        } catch (e) {
          if (e.status === 401 || e.status === 403) throw e;
          if (passing(e)) {
            if (!job.take) unsure.add(job.p);
            if (++silent >= LOST_AFTER || left() <= 2 * retryMs) throw e;       // no time for one more try
          } else silent = 0;
          issues.push({kind:"failed",path:job.p,text:job.p + " — " + printable(e.body?.error ?? e.message)});
        }
        saveSoon();
        if (!job.take) sentBytes += job.here?.size ?? 0;
        onProgress({step:"move",done:++done,of:jobs.length,bytes:sentBytes,ofBytes,path:job.p});
      });
    } finally {
      process.off("exit",save);
      if (jobs.length) save();
    }

    onProgress({step:"check"});
    if (uploaded || downloaded || removed || unsure.size) { summary = await getManifest(); remote = cloudFiles(summary); }
    ({files:local} = readFolder());
    // >>> WHY: an upload whose answer was lost is refused the second time, as a page that changed meanwhile.
    // When both sides now hold the same bytes it did arrive, and there is nothing to decide.
    issues = issues.filter(i => {
      if (i.kind !== "failed" || !unsure.has(i.path) || local.get(i.path)?.hash !== remote.get(i.path)?.hash) return true;
      if (remote.has(i.path)) { state.files[i.path] = remote.get(i.path); uploaded++; }
      else { delete state.files[i.path]; removed++; }
      return false;
    });
    const equal = local.size === remote.size && [...local].every(([p,f]) => remote.get(p)?.hash === f.hash);
    const fingerprint = sha(JSON.stringify([...local].map(([p,f]) => [p,f.hash]).sort()));
    const newest = [...local.values()].map(f => f.mtime).sort().at(-1) || null;
    const localAt = oldFingerprint && oldFingerprint !== fingerprint && (!newest || newest <= state.localAt)
      ? now() : [newest,state.localAt].filter(Boolean).sort().at(-1) || null;
    const context = summary.context || savedContext;
    if (summary.contextVersion) {
      if (context?.project?.id !== projectId || sha(JSON.stringify(context)) !== summary.contextVersion)
        throw new Error("Project context verification failed");
      if (summary.context || priorVersion === "new") {
        writeJsonFile(contextPath,context,0o600);
        // Somebody signed out while this ran, and `phd logout` was done with the copies before this one was there.
        if (cfg.sources?.token === "config" && readConfigFile(env).token !== cfg.token) fs.rmSync(contextPath,{force:true});
        state.contextAt = now();
      } else {
        try { fs.utimesSync(contextPath,new Date(),new Date()); }                // the same as ever, and that is known again now
        catch (e) { if (e.code !== "ENOENT") throw e; }                          // it went with its sign-in while this ran
      }
      state.contextVersion = summary.contextVersion;
      applySop(root,projectId,context,env);
      Object.assign(report,{contextVersion:state.contextVersion,contextAt:state.contextAt});
    }
    Object.assign(state,{branch:git.branch,head:git.head,fingerprint,localAt});
    save();
    Object.assign(report,{localAt,count:local.size,version:summary.version,
      status:issues.length ? "Review needed" : equal ? "Synced" : "Pending",
      detail:issues.map(i => i.text).join(" · ").slice(0,500)});
    await ask(o => api.post(url,report,o));
    return {...report,contextPath,cloudAt:summary.latest,uploaded,downloaded,removed,issues,leftOut,backup:stat(backup) ? backup : null,
      waiting:{send:found.send.length - send.length,take:found.take.length - take.length}};
  } catch (e) {
    if (passing(e)) throw lost(e,{of,open,uploaded,downloaded,removed});      // nobody is there to be told
    if (![401,403,404].includes(e.status)) await api.post(url,{...report,status:"Review needed",detail:e.message}).catch(()=>{});
    throw e;
  } finally { clearInterval(beat); lock.release(); }
}
