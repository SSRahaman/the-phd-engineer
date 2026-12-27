/**
 * Skills from the dashboard's library, on this machine: install, update, remove, and what is here.
 *
 * A skill lands in `~/.claude/skills/<name>/` (scope "user") or `<repo>/.claude/skills/<name>/`
 * (scope "project") — the two places Claude Code looks. Beside its files the agent writes
 * `.phd-skill.json`, the OWNERSHIP MARKER: `{ library, name, seq, label, digest, lite, files }`,
 * where `files` maps every path the agent wrote to the SHA-256 it wrote.
 *
 * >>> RULE (whose folder is it): a folder WITHOUT a marker belongs to the person.
 * Auto-sync may record a marker only when all published files already match. Extra local files stay private. A file the marker lists whose bytes
 * differ from the recorded SHA-256 is the person's edit: that skill is skipped and the paths are
 * named, unless `--force`. A file in the folder that the marker does not list is theirs too.
 *
 * >>> RESTRICTION (the dashboard is not trusted with this disk): every path is checked by this
 * package's own copy of the path rules (lib/skillPaths.mjs), the manifest's digest is recomputed
 * here, every file is hashed while it downloads and must match the manifest's size and SHA-256,
 * and nothing is ever written, replaced or deleted through a symbolic link — not at the skills
 * folder of a project, not at the skill folder, not at any folder or file inside it.
 * >>> The MARKER is not trusted either: in a project it is a file someone committed. Its paths go
 * through the same check, and a file is deleted only when it is a regular file whose bytes are the
 * ones the marker recorded.
 *
 * >>> RULE (all or nothing, as far as a file system allows): a version is downloaded and verified
 * into a staging folder first. Only when every file is there and every target has been checked is
 * anything in the skill folder changed; the marker is written last. A download that fails leaves
 * the installed version exactly as it was.
 *   · A NEW install is built whole inside the staging folder, marker included, and put in place
 *     with ONE rename of the folder — it is there complete or not at all.
 *   · An UPDATE moves files one by one, so a process killed between the first move and the marker
 *     (a closed laptop, the background worker's time limit) leaves new bytes under an old marker.
 *     That must not read as "you changed files": a file whose bytes already ARE the next version's
 *     is not an edit, it is skipped by the next update, which then finishes the job and writes
 *     the marker. Without this, one interrupted background update would block that skill forever.
 *
 * >>> RULE (names): two names that differ only in capital letters are ONE file (`skillPathKey`), on every computer.
 *   A version that turns Readme.md into README.md renames a file. Read as "one dropped, one added", a Mac wrote
 *   nothing and then deleted the one file it has for both names, and the next sync took it out of the skill (#card1560).
 *
 * >>> RULE (published only): whatever is installed here was read with `published=1`. A person who may
 * write can also see a version that is waiting for review; a computer must never install one. Two reads
 * go without it and bring no file: `everyVersion`, and a file list by its number, to compare with.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { ApiError, brokeOff } from "./api.mjs";
import { sameDashboard, writeJsonFile } from "./config.mjs";
import { waitLock } from "./lock.mjs";
import { printable } from "./log.mjs";
import { claudeDir, lockDir } from "./paths.mjs";
import { readRegular } from "./safeFiles.mjs";
import { checkManifest, checkSkillName, checkSkillPath, EMPTY_SHA256, ingestSkip, isSha256, liteSkips, SKILL_LIMITS, SKILL_MARKER_FILE, skillPathKey } from "./skillPaths.mjs";
import { asKeys, lastSent } from "./skillsNote.mjs";

/** One file may be this large (the dashboard's own limit); a body that runs past its stated size is cut off. */
const SEQ_MAX = 999_999;
const STAGING_PREFIX = ".phd-staging-";

/** A skill that cannot be touched, with the reason in words for the person, and what to do about it (`way`; `force`: --force goes past it). Never a crash. */
export class Refused extends Error {
  constructor(why, paths = [], way = null, { force = false } = {}) { super(why); this.name = "Refused"; this.paths = paths; this.way = way; this.force = force; }
}

/** What to do about a stop that several places know. */
export const WAY = {
  move: "Move it away, then run this again",
  again: "Run this again",
  read: "Look at the permissions of that folder, then run this again",
};

/** Another phd is changing skill folders on this machine. */
export class SkillsBusy extends Refused {
  constructor() { super("another phd is installing or updating skills right now", [], "Try again in a moment"); this.name = "SkillsBusy"; }
}

/**
 * Run `fn(lock)` while no other phd changes a skill folder here: an update a session start runs, one
 * typed by hand and a skill Claude saves must not write the same folder at once. Throws SkillsBusy.
 */
export async function withSkillsLock(env, fn) {
  const lock = await waitLock(path.join(lockDir(env), "skills.lock"), { staleMs: 15 * 60_000, waitMs: 30_000 });
  if (!lock) throw new SkillsBusy();
  const beat = setInterval(() => lock.touch(), 60_000);      // one large file can take longer than the lock's stale time
  try { return await fn(lock); } finally { clearInterval(beat); lock.release(); }
}

const lstatOrNull = (p) => { try { return lstatSync(p); } catch (e) { if (e?.code === "ENOENT") return null; throw new Refused(`cannot be read (${e?.code ?? "error"})`, [], WAY.read); } };

/**
 * Walk `segments` down from `base`. Every level that exists must be a real folder — never a link.
 * @returns {string | null} the folder, or null when a level is missing and `create` is off
 */
function walkDown(base, segments, { create = false } = {}) {
  let cur = base;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    const st = lstatOrNull(cur);
    if (!st) {
      if (!create) return null;
      mkdirSync(cur);
      continue;
    }
    if (st.isSymbolicLink()) throw new Refused("holds a folder that is a symbolic link (phd never writes through a link)", [], WAY.move);
    if (!st.isDirectory()) throw new Refused("holds a file where a folder is needed", [], WAY.move);
  }
  return cur;
}

/**
 * The folder skills are installed into for a scope.
 * >>> The person's own `~/.claude/skills` may be a link they made (stow, chezmoi, another disk): a
 * repository cannot put anything there, so it is followed. A project's `.claude/skills` is checked
 * level by level: a committed `.claude -> ~/somewhere` must not become a place this machine writes.
 * @param {"user" | "project"} scope
 * @param {{ env?: NodeJS.ProcessEnv, projectRoot?: string | null, create?: boolean }} o
 * @returns {string | null} null when it does not exist (and `create` is off)
 */
export function skillsRoot(scope, { env = process.env, projectRoot = null, create = false } = {}) {
  if (scope === "user") {
    const dir = path.join(claudeDir(env), "skills");
    if (create) mkdirSync(dir, { recursive: true });
    try { return realpathSync(dir); } catch { return null; }
  }
  if (!projectRoot) throw new Refused("no project folder was given");
  let base;
  try { base = realpathSync(projectRoot); } catch { throw new Refused("the project folder does not exist"); }
  try { return walkDown(base, [".claude", "skills"], { create }); }
  catch (e) { throw e instanceof Refused ? new Refused(`this project's .claude/skills ${e.message}`, e.paths, e.way) : e; }
}

/** SHA-256 of a regular file, read in pieces. Null when it is not a regular file (a link, a folder, gone). */
export function hashFile(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    if (!fstatSync(fd).isFile()) return null;
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
    return hash.digest("hex");
  } catch { return null; } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
  }
}

/**
 * The ownership marker of a skill folder, or null (no marker, or one that is not well-formed —
 * either way the folder is treated as the person's own).
 * @returns {{ library: string, name: string, seq: number, label: string, digest: string, lite: boolean, files: Record<string, string>, kept: string[] } | null}
 */
export function readMarker(dir) {
  const text = readRegular(path.join(dir, SKILL_MARKER_FILE));
  if (text === null || text.length > 4_000_000) return null;
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  if (!checkSkillName(m.name).ok || !isSha256(m.digest) || typeof m.library !== "string") return null;
  if (!Number.isSafeInteger(m.seq) || m.seq < 1 || m.seq > SEQ_MAX) return null;
  if (!m.files || typeof m.files !== "object" || Array.isArray(m.files)) return null;
  const files = {};
  for (const [p, sha] of Object.entries(m.files)) {
    const c = checkSkillPath(p);
    if (!c.ok || c.path !== p || !isSha256(sha)) return null;
    files[p] = sha;
  }
  // `kept`: large files of a lite install the person fetched by name (`phd skills fetch`) — an
  // update keeps them here and current. An older marker has none; a bad entry is dropped, not fatal.
  const kept = Array.isArray(m.kept) ? m.kept.filter((p) => typeof p === "string" && p in files) : [];
  return { library: m.library, name: m.name, seq: m.seq, label: typeof m.label === "string" ? printable(m.label).slice(0, 40) : `v${m.seq}`, digest: m.digest, lite: m.lite === true, files, kept };
}

/**
 * The marker of a folder that holds `files` of one version of the library.
 * @param {{ library: string, name: string, version: { seq: number, label: string, digest: string }, files: { path: string, size: number, sha256: string }[], lite?: boolean }} o
 */
export function markerFor({ library, name, version, files, lite = false }) {
  const kept = lite ? files.filter((f) => liteSkips(f)).map((f) => f.path) : [];
  return { library, name, seq: version.seq, label: version.label, digest: version.digest, lite, files: Object.fromEntries(files.map((f) => [f.path, f.sha256])), ...(kept.length ? { kept } : {}) };
}

/** Write a folder's marker. Atomic, and never through a link: a rename replaces the link itself. */
export const writeMarker = (dir, marker) => writeJsonFile(path.join(dir, SKILL_MARKER_FILE), marker);

/**
 * Skills the agent installed under `root` (folders that carry a marker naming themselves).
 * @returns {{ name: string, dir: string, marker: NonNullable<ReturnType<typeof readMarker>> }[]}
 */
export function installedIn(root) {
  if (!root) return [];
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(STAGING_PREFIX)) continue;   // a link is not a directory entry here
    const dir = path.join(root, e.name);
    const marker = readMarker(dir);
    if (marker && marker.name === e.name) out.push({ name: e.name, dir, marker });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * How the files on disk differ from what the marker recorded.
 * `changed`: bytes differ · `missing`: not there any more · `now`: for each changed path, the
 * SHA-256 that IS there (null: not a regular file) — so an update can tell the person's edit from
 * a file that already holds the next version's bytes (an update that was cut short) · `files`: the
 * marker's list by the names on the disk. On Linux a person can turn guide.md into Guide.md, and it stays that
 * file (the rule about names at the top): called missing, it got a second one beside it, and every later sync stopped.
 */
export function localState(dir, marker) {
  const changed = [], missing = [], now = {}, files = {};
  const look = (p) => { try { return lstatSync(path.join(dir, ...p.split("/"))); } catch { return null; } };
  let names = null;                                       // read only when a file is not there under its own name
  for (const [listed, sha] of Object.entries(marker.files)) {
    let p = listed, st = look(p);
    if (!st) { names ??= spelledNames(dir); p = names.get(skillPathKey(p)) ?? p; st = look(p); }
    files[p] = sha;
    if (!st) { missing.push(p); continue; }
    const h = st.isFile() ? hashFile(path.join(dir, ...p.split("/"))) : null;
    if (h !== sha) { changed.push(p); now[p] = h; }
  }
  return { changed, missing, now, files };
}

/**
 * The files missing from a folder that a version sent from it leaves out (`skillPathKey`), while that version is newer
 * than the one the marker names. This is the note alone; what the owner made of that version says `removalNow`.
 */
export function leftOut(env, dir, marker) {
  const sent = lastSent(env, dir, { library: marker.library, name: marker.name });
  return sent?.seq > marker.seq ? asKeys(sent.dropped) : new Set();
}

/**
 * The version that leaves out files missing here (`leftOut`), while that is so: `waits` until the owner decides, and not when it is
 * published. Null: no file is missing for that reason, or the owner turned that version down.
 * >>> WHY the library is asked: the note does not learn what the owner decided. By it alone a file that was turned back into
 * the skill stayed away for ever, with "up to date" and "not decided yet" (#card1560). Asked only when a file is missing for that reason.
 */
export async function removalNow(api, env, dir, marker) {
  const left = leftOut(env, dir, marker);
  if (!Object.keys(marker.files).some((p) => left.has(skillPathKey(p)) && !lstatOrNull(path.join(dir, ...p.split("/"))))) return null;
  const sent = lastSent(env, dir, { library: marker.library, name: marker.name }), v = (await everyVersion(api, marker.name)).find((x) => x.digest === sent.digest);
  return v?.state === "pending" || v?.state === "published" ? { ...sent, waits: v.state === "pending" } : null;
}

/** What a device reports to `POST /api/skills/sync`: one entry per installed skill and scope. */
export function installedReport(roots) {
  const out = [];
  for (const [scope, root] of Object.entries(roots)) {
    for (const s of installedIn(root)) out.push({ name: s.name, digest: s.marker.digest, seq: s.marker.seq, scope, lite: s.marker.lite });
  }
  return out;
}

const said = (e) => (e instanceof ApiError && typeof e.body?.error === "string" ? printable(e.body.error).slice(0, 200) : null);

/** `GET /api/skills?published=1` — the library as a device may see it. */
export async function fetchLibrary(api) {
  const r = await api.get("/api/skills", { query: { published: 1 } });
  const skills = Array.isArray(r?.skills) ? r.skills.filter((s) => s && checkSkillName(s.name).ok && s.published && isSha256(s.published.digest)) : [];
  return { skills };
}

/**
 * The published file list of a skill, checked. `known`: the digest this machine holds — the
 * dashboard answers 304 when that is still the published one. `seq`: the list of that version instead, to compare
 * names and bytes with. >>> RULE: never to install from: a version that is not published is nobody's yet.
 * @returns {Promise<{ notModified: true } | { gone: true, why: string } | { seq: number, label: string, digest: string, files: { path: string, size: number, sha256: string }[], bytes: number }>}
 */
export async function fetchManifest(api, name, { known = null, seq = null } = {}) {
  const res = await api.request("GET", `/api/skills/${name}/manifest`, { query: seq ? { seq } : { published: 1 }, raw: "text", timeoutMs: 30_000, headers: known ? { "if-none-match": `"${known}"` } : {} });
  if (res.status === 304 && known) return { notModified: true };
  let data = null;
  try { data = res.body ? JSON.parse(res.body) : null; } catch { data = null; }
  if (res.status === 404) return { gone: true, why: (typeof data?.error === "string" && printable(data.error).slice(0, 200)) || "it is not in the library" };
  if (!res.ok) throw new ApiError(`GET /api/skills/${name}/manifest → ${res.status}${typeof data?.error === "string" ? `: ${printable(data.error).slice(0, 300)}` : ""}`, { status: res.status, body: data, code: typeof data?.code === "string" ? data.code : "http" });
  if (!data || data.name !== name) throw new Refused("the dashboard answered for another skill");
  if (!Number.isSafeInteger(data.seq) || data.seq < 1 || data.seq > SEQ_MAX) throw new Refused("the dashboard sent no valid version number");
  const m = checkManifest(name, data.manifest?.files);
  if (!m.ok) throw new Refused(m.message);
  // >>> RESTRICTION: the digest is what the marker records and what `sync` reports. It is computed
  // HERE from the file list; a digest that does not match is a list that was changed on the way.
  if (m.digest !== data.digest) throw new Refused("the file list the dashboard sent does not match its own digest");
  return { seq: data.seq, label: typeof data.label === "string" && data.label ? printable(data.label).slice(0, 40) : `v${data.seq}`, digest: m.digest, files: m.files, bytes: m.bytes };
}

/**
 * Every version of the skill, newest first, with its state — to recognise a folder, never to install.
 * >>> WHY without `published=1`, against the rule at the top: that rule is about what is installed. This
 * reads names and digests only, and has to know what waits: "you already sent this" is the most
 * common answer of a sync. A caller who may only read is shown the published version alone.
 */
export async function everyVersion(api, name) {
  let r;
  try { r = await api.get(`/api/skills/${name}`); }
  catch (e) { if (e instanceof ApiError && e.status === 404) return []; throw e; }
  return (Array.isArray(r?.versions) ? r.versions : [])
    .filter((v) => Number.isSafeInteger(v?.seq) && v.seq > 0 && isSha256(v.digest))
    .map((v) => ({ seq: v.seq, digest: v.digest, state: v.state, wasPublished: typeof v.publishedAt === "string", label: typeof v.label === "string" && v.label ? printable(v.label).slice(0, 40) : `v${v.seq}` }))
    .sort((a, b) => b.seq - a.seq);
}

/** Several downloads told as one movement: files done, bytes arrived. A 500 MB file must not look like a stopped program. */
function tally(files, onProgress) {
  const ofBytes = files.reduce((sum, f) => sum + f.size, 0);
  let done = 0, got = 0;
  const tell = () => onProgress?.({ step: "download", done, of: files.length, bytes: got, ofBytes });
  if (files.length) tell();
  return { chunk(n) { got += n; tell(); }, file() { done++; tell(); } };
}

/** Download one file into `dest` (a new file), hashing as it arrives. Throws unless size and SHA-256 match. */
async function download(api, name, seq, file, dest, count) {
  const fd = openSync(dest, "wx", 0o644), endpoint = `/api/skills/${name}/file`;
  let got = 0;
  const receive = async () => {
    // the signed address a large file redirects to is another origin: fetch drops the bearer there
    const res = await api.request("GET", endpoint, { query: { path: file.path, seq, published: 1 }, raw: true, timeoutMs: 900_000, headers: { accept: "application/octet-stream" } });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new Refused(`a file could not be downloaded (the dashboard answered ${res.status})`, [], WAY.again);
    }
    const hash = createHash("sha256"), reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read().catch((e) => { throw brokeOff(e, `GET ${endpoint}`); });
      if (done) break;
      if (got + value.length > file.size) { await reader.cancel().catch(() => {}); throw new Refused("a file arrived larger than the dashboard said it is", [], WAY.again); }
      hash.update(value);
      writeSync(fd, value, 0, value.length, got);
      got += value.length;
      count.chunk(value.length);
    }
    if (got !== file.size) throw new Refused("a file arrived shorter than the dashboard said it is", [], WAY.again);
    if (hash.digest("hex") !== file.sha256) throw new Refused("a file arrived with different bytes than its SHA-256 says", [], WAY.again);
  };
  try {
    if (file.size !== 0 || file.sha256 !== EMPTY_SHA256) {
      try { await receive(); }
      catch (e) {
        // once more, like every read (lib/api.mjs): one cut must not throw away a skill of a thousand files
        if (e.code !== "network" || !got) throw e;
        count.chunk(-got); got = 0;
        await receive();
      }
    }
    count.file();
  } finally {
    closeSync(fd);
  }
}

/** Remove now-empty folders from the deepest up, never the folder `stop` itself unless `andStop`. */
export function pruneEmpty(dir, relPaths, { andStop = false } = {}) {
  const folders = new Set();
  for (const p of relPaths) {
    const parts = p.split("/");
    for (let i = parts.length - 1; i >= 1; i--) folders.add(parts.slice(0, i).join("/"));
  }
  for (const rel of [...folders].sort((a, b) => b.length - a.length)) {
    try { rmdirSync(path.join(dir, ...rel.split("/"))); } catch { /* not empty, or not there: leave it */ }
  }
  if (andStop) { try { rmdirSync(dir); return true; } catch { return false; } }
  return false;
}

/** Delete `rel` inside `dir` when it is a regular file reached through real folders only. → was it deleted? */
function removeFile(dir, rel) {
  const parts = rel.split("/");
  let parent;
  try { parent = walkDown(dir, parts.slice(0, -1)); } catch { return false; }
  if (!parent) return false;
  const file = path.join(parent, parts.at(-1));
  try { if (!lstatSync(file).isFile()) return false; unlinkSync(file); return true; } catch { return false; }
}

/**
 * What an update does to the files phd wrote before, by their names alone: `rename` those the new version spells
 * in other capital letters, `remove` those it does not have. The rule about names at the top.
 * @param {string[]} had      the paths the marker lists
 * @param {string[]} wanted   the paths of the new version
 */
export function namesPlan(had, wanted) {
  const was = new Map(had.map((p) => [skillPathKey(p), p])), stays = asKeys(wanted);
  return {
    rename: wanted.map((to) => ({ from: was.get(skillPathKey(to)), to })).filter(({ from, to }) => from !== undefined && from !== to),
    remove: had.filter((p) => !stays.has(skillPathKey(p))),
  };
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

/**
 * Every name in a folder as the disk spells it, by its key. Asked for notes.md, a Mac finds the person's Notes.md by itself, and Linux does not.
 * >>> RULE: real folders only, one at a time. Node's own `recursive` goes through links: one that leads round in a circle
 * held an update up for ever, and one can lead to the whole disk (#card1560).
 */
function spelledNames(dir, rel = "", found = new Map()) {
  let entries = [];
  try { entries = readdirSync(path.join(dir, ...rel.split("/")), { withFileTypes: true }); } catch { /* a private folder without permission: its files are still asked for by their own names */ }
  for (const e of entries) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    found.set(skillPathKey(p), p);
    if (e.isDirectory() && !ingestSkip(e.name)) spelledNames(dir, p, found);
  }
  return found;
}

/** Give the folders on the way to `rel` the names the library uses. Only a disk that ignores capital letters needs it: elsewhere they are there already. */
function respell(dir, rel) {
  let at = dir;
  for (const part of rel.split("/").slice(0, -1)) {
    const names = readdirSync(at), other = names.includes(part) ? undefined : names.find((n) => skillPathKey(n) === skillPathKey(part));
    if (other !== undefined) renameSync(path.join(at, other), path.join(at, part));
    at = path.join(at, part);
  }
}

/**
 * Bring one skill in `root` to the library's published version (install it when it is not there).
 *
 * @param {object} o
 * @param {ReturnType<import("./api.mjs").createApi>} o.api
 * @param {string} o.root        the skills folder (`skillsRoot`), existing
 * @param {string} o.name
 * @param {"lite" | "full" | null} [o.mode]   null: keep what the install uses; a new install is full up to 50 MB
 * @param {boolean} [o.force]    replace files the person changed
 * @param {boolean} [o.check]    say what would happen; change nothing
 * @param {boolean} [o.matchExisting]  allow registration of matching global files
 * @param {boolean} [o.install]  false: only update a skill that is already installed
 * @param {ReturnType<typeof readMarker>} [o.as]  the marker to go by instead of the one on disk (`skillsSync.mjs` works one out)
 * @param {object | null} [o.manifest]  the published file list, when the caller fetched it a moment ago
 * @param {NodeJS.ProcessEnv | null} [o.env]   when given, files that a version sent from here leaves out are not put back while it waits for the owner (`removalNow`)
 * @param {{ seq: number, dropped?: string[] } | null} [o.leave]  that version, when the caller knows it. It counts while it is newer than the published one
 * @param {(e: { step: "download", done: number, of: number, bytes: number, ofBytes: number }) => void} [o.onProgress]
 * @returns {Promise<{ name: string, outcome: "installed" | "updated" | "current" | "skipped" | "gone" | "absent", from?: string, to?: string, why?: string, paths?: string[], way?: string | null, written?: number, renamed?: number, removed?: number, restored?: string[], cloud?: number, bytes?: number, lite?: boolean, pending?: boolean }>}
 *   `restored`: those of the written files that were missing here
 */
export async function applySkill({ api, root, name, mode = null, force = false, check = false, install = true, matchExisting = false, as = null, manifest = null, env = null, leave = null, onProgress }) {
  const n = checkSkillName(name);
  if (!n.ok) return { name: printable(String(name)).slice(0, 64), outcome: "skipped", why: n.message };
  try {
    const dir = path.join(root, name);
    const st = lstatOrNull(dir);
    let marker = null;
    if (st) {
      if (st.isSymbolicLink()) throw new Refused("that folder is a symbolic link (phd never writes through a link)", [], WAY.move);
      if (!st.isDirectory()) throw new Refused("a file with that name is in the way", [], WAY.move);
      marker = as ?? readMarker(dir);
      if (marker ? marker.name !== name : !matchExisting || lstatOrNull(path.join(dir, SKILL_MARKER_FILE))) throw new Refused(`that folder is your own (it has no ${SKILL_MARKER_FILE}): phd leaves it alone`);
      if (marker && !sameDashboard(marker.library, api.url)) throw new Refused("it was installed from another dashboard", [], "To have it from this one, move the folder away, then install it again");
    } else if (!install) return { name, outcome: "absent" };

    const local = marker ? localState(dir, marker) : { changed: [], missing: [], now: {} };
    if (marker) marker = { ...marker, files: local.files };                        // from here on by the names on this disk
    const wantLite = mode ? mode === "lite" : marker ? marker.lite : null;
    // a 304 is only an answer when nothing here needs repair and the lite choice stays as it is
    const canSkip = marker && !local.changed.length && !local.missing.length && (wantLite === null || wantLite === marker.lite);
    const m = manifest ?? await fetchManifest(api, name, { known: canSkip ? marker.digest : null });
    if (m.notModified) return { name, outcome: "current", to: marker.label, lite: marker.lite };
    if (m.gone) return { name, outcome: "gone", why: m.why, from: marker?.label };
    const removal = env && marker && !force ? await removalNow(api, env, dir, marker) : null;     // --force takes the library's files, all of them
    if (removal?.waits) leave = removal;

    const checkFolder = () => {
      if (!st) return;
      const current = lstatOrNull(dir);
      if (!current?.isDirectory() || current.dev !== st.dev || current.ino !== st.ino ||
          (!marker && lstatOrNull(path.join(dir, SKILL_MARKER_FILE)))) throw new Refused("the skill folder changed during sync", [], WAY.again);
    };
    checkFolder();
    const lite = wantLite ?? m.bytes > SKILL_LIMITS.liteAboveBytes;
    // a large file the person fetched by name stays wanted on a lite install: it is kept current, not removed
    const keep = asKeys(marker?.kept);
    const wanted = m.files.filter((f) => !(lite && liteSkips(f)) || (lite && keep.has(skillPathKey(f.path))));
    const cloud = m.files.length - wanted.length;
    const target = new Map(m.files.map((f) => [skillPathKey(f.path), f.sha256]));

    // The person's edits — NOT a file that already holds this version's bytes (an update cut short).
    const edits = local.changed.filter((p) => !local.now[p] || local.now[p] !== target.get(skillPathKey(p)));
    if (edits.length && !force) throw new Refused("you changed files in it", edits, null, { force: true });

    // what must be fetched: anything that is not already here with these bytes, under its old name or the new one
    const missing = new Set(local.missing), changed = new Set(local.changed);
    const names = namesPlan(marker ? Object.keys(marker.files) : [], wanted.map((f) => f.path)), toRemove = names.remove;
    const renames = names.rename.filter(({ from }) => !missing.has(from)), oldName = new Map(renames.map(({ from, to }) => [to, from]));
    const nameHere = (f) => oldName.get(f.path) ?? f.path;
    const here = (f) => { const p = nameHere(f); return changed.has(p) ? local.now[p] === f.sha256 : !missing.has(p) && marker?.files[p] === f.sha256; };
    const listed = asKeys(marker && Object.keys(marker.files)), onDisk = st ? spelledNames(dir) : new Map();
    const left = leave?.seq > m.seq ? asKeys(leave.dropped) : new Set(), gone = asKeys(local.missing);
    const leftAway = (key) => left.has(key) && (gone.has(key) || (!listed.has(key) && !onDisk.has(key)));
    let toWrite = wanted.filter((f) => !here(f) && !leftAway(skillPathKey(f.path)));

    // >>> PREFLIGHT — every target is looked at before one byte moves: a folder on the way that is
    // a link, or a file of the person's own where a library file would land, refuses the skill whole.
    const own = [], inPlace = new Set();
    /** Is a file of the person's own at the new name? Only a disk that knows capital letters can hold both. */
    const taken = ({ from, to }) => {
      const parent = walkDown(dir, to.split("/").slice(0, -1)), there = parent && lstatOrNull(path.join(parent, to.split("/").at(-1)));
      return !!there && !sameFile(there, lstatSync(path.join(dir, ...from.split("/"))));
    };
    for (const r of renames) if (taken(r)) own.push(r.to);
    for (const f of toWrite) {
      const key = skillPathKey(f.path), mine = listed.has(key) ? undefined : onDisk.get(key);
      if (mine !== undefined && mine !== f.path) {
        if (hashFile(path.join(dir, ...mine.split("/"))) === f.sha256) { inPlace.add(f.path); renames.push({ from: mine, to: f.path }); } else own.push(mine);
        continue;
      }
      const at = nameHere(f), parts = at.split("/");                       // where it is now: a rename comes later
      const parent = st ? walkDown(dir, parts.slice(0, -1)) : null;
      if (!parent) continue;
      const file = path.join(parent, parts.at(-1));
      const t = lstatOrNull(file);
      if (!t) continue;
      if (t.isSymbolicLink()) throw new Refused("it holds a file that is a symbolic link (phd never writes through a link)", [at], WAY.move);
      if (!t.isFile()) throw new Refused("it holds a folder where a file is needed", [at], WAY.move);
      if (marker && at in marker.files) continue;
      // a file there that the marker does not list: this version's own bytes (moved in by an update
      // that was cut short) need nothing; anything else is the person's file
      if (hashFile(file) === f.sha256) inPlace.add(f.path); else own.push(f.path);
    }
    if (own.length && !force) throw new Refused("it holds files of your own where library files would go", own, "Rename them or move them out of the folder, then run this again", { force: true });
    toWrite = toWrite.filter((f) => !inPlace.has(f.path));

    if (st && !marker && toWrite.length) throw new Refused("your existing folder does not match the published files");
    const upToDate = marker && marker.digest === m.digest && !toWrite.length && !toRemove.length && !renames.length && marker.lite === lite;
    if (upToDate) return { name, outcome: "current", to: marker.label, lite };
    const outcome = marker ? "updated" : "installed";
    const bytes = toWrite.reduce((sum, f) => sum + f.size, 0);
    const restored = toWrite.map((f) => f.path).filter((p) => gone.has(skillPathKey(p))), back = restored.length ? { restored } : {};
    // a file that is gone from the disk already is not one that the update removes
    if (check) return { name, outcome, pending: true, from: marker?.label, to: m.label, written: toWrite.length, renamed: renames.length, removed: toRemove.filter((p) => !missing.has(p)).length, ...back, cloud, bytes, lite };

    const record = markerFor({ library: api.url, name, version: m, files: wanted, lite });

    // 1 · download and verify everything into a staging folder beside the skills
    const staging = path.join(root, STAGING_PREFIX + randomBytes(6).toString("hex"));
    mkdirSync(staging, { mode: 0o700 });
    try {
      const count = tally(toWrite, onProgress);
      for (let i = 0; i < toWrite.length; i++) await download(api, name, m.seq, toWrite[i], path.join(staging, String(i)), count);

      if (!st) {
        // 2a · a NEW install: the whole folder is built here (ours alone, made a moment ago under a
        // random name), marker included, and appears under its name with one rename.
        const tree = path.join(staging, "skill");
        mkdirSync(tree, { mode: 0o755 });
        for (let i = 0; i < toWrite.length; i++) {
          const parts = toWrite[i].path.split("/");
          const parent = walkDown(tree, parts.slice(0, -1), { create: true });
          renameSync(path.join(staging, String(i)), path.join(parent, parts.at(-1)));
        }
        writeMarker(tree, record);
        try { renameSync(tree, dir); }
        catch (e) {
          // something took the name while the files were downloading: it is not ours to replace
          if (["ENOTEMPTY", "EEXIST", "ENOTDIR", "EISDIR", "EPERM", "EACCES"].includes(e?.code)) throw new Refused("a folder or file with that name appeared while it was downloading", [], WAY.again);
          throw e;
        }
        return { name, outcome, to: m.label, written: toWrite.length, removed: 0, cloud, bytes, lite };
      }

      checkFolder();
      if (!force) {
        for (const f of toWrite) {
          const p = nameHere(f), parts = p.split("/");
          const parent = walkDown(dir, parts.slice(0, -1));
          const file = parent && path.join(parent, parts.at(-1));
          const expected = !missing.has(p) && marker?.files[p];
          const present = file && lstatOrNull(file);
          if (present ? !expected || hashFile(file) !== expected : expected)
            throw new Refused("a local file changed during download", [f.path], WAY.again);
        }
        for (const r of renames) if (taken(r)) throw new Refused("a local file changed during download", [r.to], WAY.again);
      }
      // 2b · an UPDATE: files the new version dropped, then the new names, then the new files, then the marker
      let removed = 0;
      for (const p of toRemove) {
        const file = path.join(dir, ...p.split("/"));
        // a dropped file the person edited stays where it is — it is theirs now, and the marker forgets it
        if (force || hashFile(file) === marker.files[p]) removed += removeFile(dir, p) ? 1 : 0;
      }
      for (const { from, to } of renames) {
        if (!lstatOrNull(path.join(dir, ...from.split("/")))) continue;       // deleted meanwhile: the next update puts it back
        renameSync(path.join(dir, ...from.split("/")), path.join(walkDown(dir, to.split("/").slice(0, -1), { create: true }), to.split("/").at(-1)));
        respell(dir, to);
      }
      for (let i = 0; i < toWrite.length; i++) {
        const parts = toWrite[i].path.split("/");
        const parent = walkDown(dir, parts.slice(0, -1), { create: true });
        const file = path.join(parent, parts.at(-1));
        const t = lstatOrNull(file);
        if (t && !t.isFile()) throw new Refused("it holds something that is not a regular file where a file is needed", [toWrite[i].path], WAY.move);
        renameSync(path.join(staging, String(i)), file);
      }
      pruneEmpty(dir, [...toRemove, ...renames.map((r) => r.from)]);
      writeMarker(dir, record);
      return { name, outcome, from: marker?.label, to: m.label, written: toWrite.length, renamed: renames.length, removed, ...back, cloud, bytes, lite };
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } catch (e) {
    if (e instanceof Refused) return { name, outcome: "skipped", why: e.message, paths: e.paths, way: e.way, force: e.force };
    if (e instanceof ApiError && (e.code === "network" || e.code === "timeout" || e.status === 401 || e.status === 403)) throw e;   // the same for every skill: say it once
    if (e instanceof ApiError) return { name, outcome: "skipped", why: said(e) ?? e.message };
    throw e;
  }
}

/**
 * `phd skills fetch`: bring files a lite install left in the cloud onto this machine — and keep them.
 * With no path it only says which files are in the cloud.
 *
 * >>> RULE: a file belongs to a version. Files are added only to a copy that IS the published
 * version; when the library has moved on, the answer is "update first", never a folder that mixes
 * two versions.
 * >>> The same care as an install: verified in a staging folder first, never through a link, and a
 * file of the person's own (or their edit) in that place is left alone unless `force`.
 *
 * @returns {Promise<{ name: string, outcome: "fetched" | "listed" | "absent" | "gone" | "skipped", why?: string, label?: string, cloud?: { path: string, size: number }[], files?: { path: string, outcome: "fetched" | "here" | "skipped", size?: number, why?: string }[] }>}
 */
export async function fetchFiles({ api, root, name, paths = [], force = false, onProgress }) {
  const n = checkSkillName(name);
  if (!n.ok) return { name: printable(String(name)).slice(0, 64), outcome: "skipped", why: n.message };
  try {
    const dir = path.join(root, name);
    const st = lstatOrNull(dir);
    if (!st) return { name, outcome: "absent" };
    if (st.isSymbolicLink()) throw new Refused("that folder is a symbolic link (phd never writes through a link)", [], WAY.move);
    if (!st.isDirectory()) throw new Refused("a file with that name is in the way", [], WAY.move);
    const marker = readMarker(dir);
    if (!marker || marker.name !== name) throw new Refused(`that folder is your own (it has no ${SKILL_MARKER_FILE}): phd leaves it alone`);
    if (!sameDashboard(marker.library, api.url)) throw new Refused("it was installed from another dashboard", [], "To have it from this one, move the folder away, then install it again");
    const m = await fetchManifest(api, name);
    if (m.gone) return { name, outcome: "gone", why: m.why };
    if (m.digest !== marker.digest) throw new Refused(`the library now publishes ${m.label} and this machine holds ${marker.label} — run \`phd skills update\` first`);
    const cloud = m.files.filter((f) => !(f.path in marker.files)).map((f) => ({ path: f.path, size: f.size }));
    if (!paths.length) return { name, outcome: "listed", label: marker.label, cloud };

    const byPath = new Map(m.files.map((f) => [f.path, f]));
    const files = [], todo = [], here = [], seen = new Map();
    const skip = (p, why) => files.push({ path: p, outcome: "skipped", why });
    /** The place a file goes, looked at without creating anything. Throws Refused for a link on the way. */
    const place = (f, create = false) => {
      const parts = f.path.split("/");
      const parent = walkDown(dir, parts.slice(0, -1), { create });
      return parent ? path.join(parent, parts.at(-1)) : null;
    };
    for (const raw of [...new Set(paths)]) {
      const c = checkSkillPath(raw);
      const f = c.ok ? byPath.get(c.path) : undefined;
      if (!f) { skip(printable(String(raw)).slice(0, 200), "is not a file of this skill"); continue; }
      let file;
      try { file = place(f); } catch (e) { if (!(e instanceof Refused)) throw e; skip(f.path, e.message); continue; }
      const t = file ? lstatOrNull(file) : null;
      if (t?.isSymbolicLink()) { skip(f.path, "a symbolic link is in its place (phd never writes through a link)"); continue; }
      if (t && !t.isFile()) { skip(f.path, "a folder is in its place"); continue; }
      seen.set(f, t ? hashFile(file) : null);
      if (seen.get(f) === f.sha256) { here.push(f); files.push({ path: f.path, outcome: "here", size: f.size }); continue; }
      if (t && !force) { skip(f.path, f.path in marker.files ? "you changed it (--force takes the library's file)" : "a file of your own is in its place (--force replaces it)"); continue; }
      todo.push(f);
    }

    const got = [];
    /** The marker must list every file phd wrote — also when a later file failed. Written only when something is new. */
    const record = () => {
      const landed = [...got, ...here];
      const isNew = (f) => marker.files[f.path] !== f.sha256 || (marker.lite && liteSkips(f) && !marker.kept.includes(f.path));
      if (!landed.some(isNew)) return;
      const now = { ...marker.files };
      for (const f of landed) now[f.path] = f.sha256;
      const kept = marker.lite ? [...new Set([...marker.kept, ...landed.filter((f) => liteSkips(f)).map((f) => f.path)])] : [];
      writeMarker(dir, { library: marker.library, name, seq: marker.seq, label: marker.label, digest: marker.digest, lite: marker.lite, files: now, ...(kept.length ? { kept } : {}) });
    };
    if (!todo.length) record();
    else {
      const staging = path.join(root, STAGING_PREFIX + randomBytes(6).toString("hex"));
      mkdirSync(staging, { mode: 0o700 });
      const count = tally(todo, onProgress);
      try {
        for (let i = 0; i < todo.length; i++) {
          const f = todo[i];
          try {
            await download(api, name, m.seq, f, path.join(staging, String(i)), count);
            const file = place(f, true);
            const t = lstatOrNull(file);
            if (t && !t.isFile()) throw new Refused("something that is not a regular file is in its place");
            // >>> RULE: looked at again right before: a person may have written the file by hand while the download ran (#card1560)
            const now = t ? hashFile(file) : null;
            if (now !== seen.get(f) && now !== f.sha256) throw new Refused("it was written here while the download ran, and yours stays");
            renameSync(path.join(staging, String(i)), file);
            got.push(f);
            files.push({ path: f.path, outcome: "fetched", size: f.size });
          } catch (e) {
            if (e instanceof Refused) { skip(f.path, e.message); continue; }
            if (e instanceof ApiError && !(e.code === "network" || e.code === "timeout" || e.status === 401 || e.status === 403)) { skip(f.path, said(e) ?? e.message); continue; }
            throw e;
          }
        }
      } finally {
        record();
        rmSync(staging, { recursive: true, force: true });
      }
    }
    return { name, outcome: "fetched", label: marker.label, files };
  } catch (e) {
    if (e instanceof Refused) return { name, outcome: "skipped", why: e.message, paths: e.paths, way: e.way };
    if (e instanceof ApiError && (e.code === "network" || e.code === "timeout" || e.status === 401 || e.status === 403)) throw e;
    if (e instanceof ApiError) return { name, outcome: "skipped", why: said(e) ?? e.message };
    throw e;
  }
}

/**
 * Take an installed skill off this machine: the files the marker lists (only those whose bytes are
 * still the ones phd wrote, unless `force`), then the marker, then folders left empty.
 * @returns {{ name: string, outcome: "removed" | "skipped" | "absent", why?: string, kept?: string[], removed?: number, folderGone?: boolean }}
 */
export function removeSkill({ root, name, force = false }) {
  const n = checkSkillName(name);
  if (!n.ok) return { name: printable(String(name)).slice(0, 64), outcome: "skipped", why: n.message };
  try {
    const dir = path.join(root, name);
    const st = lstatOrNull(dir);
    if (!st) return { name, outcome: "absent" };
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Refused("that is not a folder phd installed (a link, or a file)");
    const marker = readMarker(dir);
    if (!marker || marker.name !== name) throw new Refused(`that folder is your own (it has no ${SKILL_MARKER_FILE}): phd leaves it alone`);
    const { changed, files } = localState(dir, marker);
    const keep = new Set(force ? [] : changed);
    let removed = 0;
    for (const p of Object.keys(files)) if (!keep.has(p)) removed += removeFile(dir, p) ? 1 : 0;
    try { unlinkSync(path.join(dir, SKILL_MARKER_FILE)); } catch { /* gone already */ }
    const folderGone = pruneEmpty(dir, Object.keys(files), { andStop: true });
    return { name, outcome: "removed", removed, kept: [...keep], folderGone };
  } catch (e) {
    if (e instanceof Refused) return { name, outcome: "skipped", why: e.message };
    throw e;
  }
}

/** Fold staging folders a killed run left behind (older than an hour) out of a skills folder. */
export function sweepStaging(root, { olderThanMs = 3_600_000 } = {}) {
  if (!root) return 0;
  let n = 0;
  try {
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || !e.name.startsWith(STAGING_PREFIX)) continue;
      const dir = path.join(root, e.name);
      try { if (Date.now() - lstatSync(dir).mtimeMs > olderThanMs) { rmSync(dir, { recursive: true, force: true }); n++; } } catch { /* in use */ }
    }
  } catch { /* no folder */ }
  return n;
}

/**
 * Every skill phd installed on this machine, for the report: the person's own folder, plus the
 * `.claude/skills` of each project folder given.
 * >>> The dashboard keeps ONE row per skill and scope for a device, so a skill installed in two
 * projects is reported once — as the OLDER of the two, so "behind" stays true until both are current.
 * @param {{ env?: NodeJS.ProcessEnv, projectRoots?: string[] }} o
 */
export function everyInstall({ env = process.env, projectRoots = [] } = {}) {
  const out = new Map();
  const add = (scope, root) => {
    for (const s of installedIn(root)) {
      // A damaged global installation needs a repair even when its saved version matches. A file that a version sent from here leaves out is no damage.
      if (scope === "user") {
        const lost = Object.keys(s.marker.files).filter((p) => !lstatOrNull(path.join(s.dir, ...p.split("/"))));
        const left = lost.length ? leftOut(env, s.dir, s.marker) : null;
        if (lost.some((p) => !left.has(skillPathKey(p)))) continue;
      }
      const key = `${s.name}.${scope}`, prev = out.get(key);
      if (!prev || s.marker.seq < prev.seq) out.set(key, { name: s.name, digest: s.marker.digest, seq: s.marker.seq, scope, lite: s.marker.lite });
    }
  };
  add("user", skillsRoot("user", { env }));
  for (const projectRoot of new Set(projectRoots)) {
    try { add("project", skillsRoot("project", { projectRoot })); } catch { /* a linked .claude: nothing of ours is in it */ }
  }
  return [...out.values()].slice(0, 500);
}

/**
 * `POST /api/skills/sync` — tell the dashboard what is installed here; it answers what is behind,
 * what is marked "on every device" and not here, and what was deleted from the library.
 * @returns {Promise<{ updates: object[], autoInstall: object[], removed: string[] }>}
 */
export async function reportInstalls(api, { deviceId, installed, timeoutMs = 20_000 }) {
  const r = await api.post("/api/skills/sync", { deviceId, installed }, { timeoutMs, repeat: true });
  const items = (list) => (Array.isArray(list) ? list.filter((s) => s && checkSkillName(s.name).ok) : []);
  return { updates: items(r?.updates), autoInstall: items(r?.autoInstall), removed: Array.isArray(r?.removed) ? r.removed.filter((n) => checkSkillName(n).ok) : [] };
}

/**
 * Download only owner-selected global skills. Projects are reported for inventory only.
 * An older server may list unselected skills under updates, so require explicit opt-in.
 *
 * >>> RULE: nobody is watching this run, so it does strictly LESS than the command typed by hand:
 *   · never `--force`: a skill with the person's edits, a folder of their own under that name or a
 *     link in the way is skipped, every time, until they deal with it (`phd skills status` says why);
 *   · nothing is ever removed — not even a skill the library deleted;
 *   · a skill the person removed by hand (`declined`) is not installed again behind their back.
 * >>> A network failure stops the run where it is (every later skill would fail the same way) and
 * is reported in `error`; whatever was finished before it stays finished and is still reported.
 *
 * @param {object} o
 * @param {ReturnType<import("./api.mjs").createApi>} o.api
 * @param {NodeJS.ProcessEnv} [o.env]
 * @param {string} o.deviceId
 * @param {string[]} [o.projectRoots]  the linked project folders of this machine
 * @param {string[]} [o.declined]      skills the person removed here by hand
 * @returns {Promise<{ updated: string[], installed: string[], skipped: { name: string, why: string }[], error: string | null }>}
 */
export async function autoUpdate({ api, env = process.env, deviceId, projectRoots = [], declined = [] }) {
  const out = { updated: [], installed: [], skipped: [], error: null };
  const report = () => reportInstalls(api, { deviceId, installed: everyInstall({ env, projectRoots }) });
  const ask = await report();
  const no = new Set(declined);
  const selected = new Set([...ask.updates, ...ask.autoInstall]
    .filter(item => item.autoSync === true && !no.has(item.name)).map(item => item.name));
  if (!selected.size) return out;

  const take = (r) => {
    if (r.outcome === "updated") out.updated.push(r.name);
    else if (r.outcome === "installed") out.installed.push(r.name);
    else if (r.outcome === "skipped") out.skipped.push({ name: r.name, why: String(r.why ?? "").slice(0, 160) });
  };
  try {
    if (lstatOrNull(path.join(claudeDir(env), "skills"))?.isSymbolicLink())
      throw new Refused("auto-sync will not write through a linked skills folder");
    const root = skillsRoot("user", { env, create: true });
    sweepStaging(root);
    const existing = new Set(installedIn(root).map(s => s.name));
    for (const name of selected) {
      take(await applySkill({ api, root, name, mode: existing.has(name) ? null : "full", matchExisting: true, env }));
    }
  } catch (e) {
    out.error = String(e?.message ?? e).slice(0, 200);
  }
  if (out.updated.length || out.installed.length) { try { await report(); } catch { /* the next session start says it again */ } }
  return out;
}
