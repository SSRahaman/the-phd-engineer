import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readJsonFile, writeJsonFile } from "./config.mjs";
import { documentationGit } from "./git.mjs";
import { lockDir, configDir } from "./paths.mjs";
import { applySop } from "./sop.mjs";
import { waitLock } from "./lock.mjs";

export const REMINDER = "Check developer and user documentation for this change. Update both in phd documentation, remove obsolete pages, refresh screen shots and run phd docs sync.";
const top = "phd documentation";
const folders = ["dev documentation", "user documentation", "user documentation/screen shots"];
const sha = data => createHash("sha256").update(data).digest("hex");
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const now = () => new Date().toISOString();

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

function allowed(p) {
  if (typeof p !== "string" || p.length > 512 || p !== p.normalize("NFC") || /[\\:<>"|?*\x00-\x1f\x7f]/u.test(p)) return false;
  const parts = p.split("/");
  if (parts.length < 2 || parts.length > 16 || parts.some(s => !s || s.startsWith(".") || /[. ]$/.test(s) || s.toLowerCase() === "node_modules")) return false;
  if (parts[0] !== folders[0] && parts[0] !== folders[1]) return false;
  return p.startsWith(folders[2] + "/") ? /\.(png|jpe?g|gif|webp)$/i.test(p) : /\.md$/i.test(p);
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
    if (info.size > 6 * 1024 * 1024) throw new Error("Compress this file before syncing " + file);
    const bytes = fs.readFileSync(fd);
    return { bytes, hash: sha(bytes), mtime: info.mtime.toISOString() };
  } finally { fs.closeSync(fd); }
}

function scan(base) {
  const files = new Map(), names = new Set();
  function visit(rel) {
    const dir = folder(path.join(base,rel),false);
    for (const ent of fs.readdirSync(dir,{withFileTypes:true})) {
      if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
      const raw = rel + "/" + ent.name;
      if (ent.isSymbolicLink()) throw new Error("Remove the symbolic link at " + raw);
      if (ent.isDirectory()) { visit(raw); continue; }
      const p = raw.normalize("NFC");
      if (!allowed(p)) continue;
      if (names.has(p.toLowerCase()) || !ent.isFile() || (!stat(path.join(base,p)) && p !== raw))
        throw new Error("Check for duplicate or incompatible filenames at " + raw);
      const { hash, mtime } = read(target(base,p));
      names.add(p.toLowerCase());
      files.set(p,{hash,mtime});
    }
  }
  visit(folders[0]); visit(folders[1]);
  return files;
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
export function cachedContext(cfg, projectId, root, env) {
  return readJsonFile(path.join(configDir(env),"documentation",checkoutKey(cfg,projectId,root),"context.json"));
}

/** Three-way comparison against the last common version, keyed by device AND checkout.
 * receive only downloads unambiguous changes. A pull with --accept-cloud explicitly
 * resolves conflicts, retaining copies of every replaced file outside the repository.
 */
export async function syncDocs({api,cfg,env,root,projectId,mode="sync",remove=false,accept=false,auto=false}) {
  const key = checkoutKey(cfg,projectId,root);
  const lock = await waitLock(path.join(lockDir(env),"docs-" + key),{waitMs:auto && mode === "receive" ? 0 : 8000, staleMs:120000});
  if (!lock) {
    if (auto) return;
    throw new Error("Another documentation sync is in progress. Try again shortly.");
  }
  const location = path.join(configDir(env),"documentation",key);
  const journal = path.join(location,"versions.json");
  const backup = path.join(location,"backups",randomUUID());
  const url = "/api/projects/" + encodeURIComponent(projectId) + "/docs/sync";
  const deviceId = cfg.deviceId;
  const previous = readJsonFile(journal);
  const state = previous || {files:{}};
  const report = {deviceId,root,git:false,status:"Review needed",count:0,localAt:state.localAt || null};
  const issues = [];
  let uploaded = 0, downloaded = 0;
  try {
    const git = await documentationGit(root,state);
    if (!git) throw new Error("Git required. Open the linked Git checkout.");
    Object.assign(report,{git:true,branch:git.branch,commit:git.head});
    if (!git.safe && !(accept && git.branch)) throw new Error("Git branch or history changed. Return to the linked branch or review and run phd docs pull --accept-cloud.");
    const contextPath = path.join(location,"context.json");
    const savedContext = readJsonFile(contextPath);
    const priorVersion = savedContext && sha(JSON.stringify(savedContext)) === state.contextVersion ? state.contextVersion : "new";
    const getManifest = () => api.get(url,{query:{manifest:1,deviceId,context:priorVersion}});
    let summary = await getManifest();
    if (summary.registeredRoot && summary.registeredRoot !== root) throw new Error("Another folder is linked on this device. Check Devices before relinking.");
    let remote = cloudFiles(summary);
    const base = setupDocs(root, !previous || mode === "pull");
    let local = scan(base);
    const paths = new Set([...local.keys(),...remote.keys(),...Object.keys(state.files)]);
    const canPush = mode === "sync";
    const canPull = mode !== "status";
    const save = () => writeJsonFile(journal,state,0o600);
    const oldFingerprint = state.fingerprint;
    for (const p of paths) {
      lock.touch();
      const here = local.get(p), there = remote.get(p), last = state.files[p];
      if (here?.hash === there?.hash) {
        if (there) state.files[p] = there;
        else delete state.files[p];
        continue;
      }
      const cloudChanged = there?.id !== last?.id || there?.updatedAt !== last?.updatedAt || there?.hash !== last?.hash;
      const localChanged = here?.hash !== last?.hash;
      try {
        if ((cloudChanged && !localChanged) || (accept && (there || last))) {
          if (!canPull) continue;
          let bytes = null;
          if (there) {
            const r = await api.get(url,{query:{file:there.id,version:there.updatedAt,deviceId},raw:true});
            if (!r.ok) throw new Error("Download changed or unavailable");
            bytes = Buffer.from(await r.arrayBuffer());
            if (sha(bytes) !== there.hash) throw new Error("Download verification failed");
          }
          replaceFile(base,p,bytes,here,backup);
          if (there) state.files[p] = there;
          else delete state.files[p];
          save(); downloaded++;
        } else if (cloudChanged) {
          issues.push(p + " changed on both sides");
        } else if (here && there && here.mtime <= (there.sourceTime || there.updatedAt)) {
          issues.push(p + " is older than the cloud copy");
        } else if (canPush && (here || (remove && last && there))) {
          const file = here ? target(base,p) : path.join(base,p);
          if (!here && stat(file)) throw new Error("File reappeared");
          const current = here && read(file);
          if (here && current.hash !== here.hash) throw new Error("Edited while syncing");
          const result = await api.put(url,{deviceId,root,git:true,path:p,base:last?.updatedAt ?? null,id:last?.id ?? null,
            mtime:here?.mtime || now(),remove:!here,hash:here?.hash,data:current?.bytes.toString("base64")});
          if (here) state.files[p] = result;
          else delete state.files[p];
          save(); uploaded++;
        } else if (canPush && !here) issues.push(p + " removed locally. Confirm with phd docs sync --delete");
      } catch (e) {
        if (e.status === 401 || e.status === 403) throw e;
        issues.push(p + " — " + e.message);
      }
    }
    if (uploaded || downloaded) { summary = await getManifest(); remote = cloudFiles(summary); }
    local = scan(base);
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
        state.contextAt = now();
      }
      state.contextVersion = summary.contextVersion;
      applySop(root,projectId,context,env);
      Object.assign(report,{contextVersion:state.contextVersion,contextAt:state.contextAt});
    }
    Object.assign(state,{branch:git.branch,head:git.head,fingerprint,localAt});
    save();
    Object.assign(report,{localAt,count:local.size,version:summary.version,
      status:issues.length ? "Review needed" : equal ? "Synced" : "Pending",
      detail:issues.join(" · ").slice(0,500)});
    await api.post(url,report);
    return {...report,contextPath,cloudAt:summary.latest,uploaded,downloaded,issues,backup:stat(backup) ? backup : null};
  } catch (e) {
    if (![401,403,404].includes(e.status)) await api.post(url,{...report,status:"Review needed",detail:e.message}).catch(()=>{});
    throw e;
  } finally { lock.release(); }
}
