/**
 * `phd skills push <folder>` — send a skill folder from this machine to the dashboard's library.
 *
 * The browser and agent both send large folders through a paged upload session.
 *   1. POST /api/skills/uploads { name, note?, files: [{ path, size, sha256 }] }
 *        → { unchanged: true } — the newest version already is exactly this folder; nothing is sent
 *        → { uploadId, partBytes, missing: [{ sha256, size, url?, headers? }] } — only the files the
 *          bucket does not hold yet. A second push of a 2 GB skill with one changed file sends one file.
 *   2. each missing file: straight to the bucket when the entry carries `url` (a signed address),
 *      otherwise through the app, whole or in `partBytes` parts (`?part=1…N`).
 *   3. POST …/commit → the dashboard hashes every file itself and creates the version.
 *
 * >>> RULE (what is sent): regular files reached through real folders. A symbolic link is never
 * followed — a link in a skill folder can point at anything on this disk — it is left out and
 * named. So are the things a folder on a real disk carries that are not the skill (`ingestSkip`:
 * `.git`, `node_modules`, `.env*`, system files, the install marker). A path the library would
 * refuse stops the push BEFORE anything is sent, with the path named: dropping it silently would
 * publish a skill that is not the folder the person pointed at.
 *
 * >>> RULE (what leaves the skill): a published file that is not in the folder is not in the new version, and the
 * person is told which. A large one is different: a small install leaves it in the cloud, so that it is not here says
 * nothing. The marker tells; without it the push stops and asks (`againstPublished`).
 *
 * >>> RESTRICTION (the bearer stays home): a signed address is another origin. It gets the file's
 * bytes and the headers the dashboard named for it (content type, `x-goog-*`) — never this
 * machine's token. It must be https, unless the dashboard itself is plain http (a local run).
 *
 * >>> A version pushed with a token WAITS for a person's look on the dashboard (one click there
 * publishes it). The command says which of the two happened; it never calls a waiting version live.
 */
import { createHash } from "node:crypto";
import { closeSync, constants, createReadStream, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { ApiError } from "./api.mjs";
import { skillDescriptor } from "./claudeFiles.mjs";
import { sameDashboard } from "./config.mjs";
import { printable } from "./log.mjs";
import { parseSkillFrontMatter } from "./skillFormat.mjs";
import { checkSkillName, checkSkillPath, ingestSkip, isSha256, liteSkips, manifestDigest, SKILL_MARKER_FILE, skillPathKey } from "./skillPaths.mjs";
import { fetchManifest, readMarker } from "./skillsLibrary.mjs";
import { asKeys } from "./skillsNote.mjs";
import { isNeverRead } from "./codemap/engine/secrets.mjs";

const PART_BYTES = 8_000_000;
const NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
const UPLOAD_ID = /^[A-Za-z0-9_-]{8,80}$/;
/** The only headers a signed address may ask for. */
const SIGNED_HEADER = /^(content-type|x-goog-[a-z0-9-]{1,60})$/i;

/** A file `phd_save_skill` writes beside the real one, until every file of the call is complete (skillsSave.mjs). */
export const saveTemp = (id) => `.phd-save-${id}.tmp`;
const SAVE_TEMP = /^\.phd-save-[0-9a-f]+\.tmp$/;

/** What the dashboard's checks can say about a version (`SKILL_FLAGS` in its skills/contract.ts), as an addition to "the dashboard will point out". */
const FLAG_WORDS = {
  tools: "SKILL.md lets Claude use tools without asking", hooks: "SKILL.md sets hooks", commands: "SKILL.md runs a command when it loads",
  secret: "a file looks like it holds a key, token or password", scripts: "it holds script files", noindex: "it is large and has no index.md",
  links: "SKILL.md or index.md names a file that is not in the skill",
};
export const flagText = (flags) => flags.map((f) => (Object.hasOwn(FLAG_WORDS, f) ? `${FLAG_WORDS[f]} (${f})` : printable(f))).join("; ");

/** A push that cannot go ahead, in words for the person, and what to do about it (`way`). */
export class PushRefused extends Error {
  constructor(why, paths = [], way = null) { super(why); this.name = "PushRefused"; this.paths = paths; this.way = way; }
}

/** A file was written to while it was sent: seen here, or by the dashboard (`sha_mismatch`). */
export const MOVED = { why: "a file changed while it was being sent", way: "Run this again when nothing is writing to that folder" };

/** SHA-256 and size of one regular file, read through a descriptor that refuses a link. Null: not readable as one. */
function fingerprint(file) {
  let fd;
  try { fd = openSync(file, NOFOLLOW); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const hash = createHash("sha256"), buf = Buffer.allocUnsafe(1 << 20);
    let size = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      size += n;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
    return { size, sha256: hash.digest("hex") };
  } catch { return null; } finally { closeSync(fd); }
}

/**
 * The files of a skill folder: every one that would be sent, and everything left out with the reason
 * (but for phd's own files, which are nothing to tell a person about: its marker, and `temps`, which a save that was
 * killed left half written).
 * Nothing is sent from here.
 *
 * @param {string} folder
 * @returns {{ root: string, files: { path: string, size: number, sha256: string, abs: string }[], bytes: number, skipped: { path: string, why: string }[], temps: string[] }}
 */
export function listFolder(folder) {
  let root;
  try { root = realpathSync(folder); } catch { throw new PushRefused("that folder does not exist"); }
  if (!lstatSync(root).isDirectory()) throw new PushRefused("that is a file, not a folder — point at the folder that holds SKILL.md");
  const files = [], skipped = [], bad = [], temps = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { skipped.push({ path: rel || ".", why: "cannot be read" }); return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (skillPathKey(e.name) === SKILL_MARKER_FILE) continue;
      if (e.isFile() && SAVE_TEMP.test(e.name)) { temps.push(relPath); continue; }
      const why = ingestSkip(relPath);
      if (why) { skipped.push({ path: relPath, why }); continue; }               // a skipped folder is not walked at all
      if (e.isSymbolicLink()) { skipped.push({ path: relPath, why: "symbolic link (never followed)" }); continue; }
      if (e.isDirectory()) { walk(abs, relPath); continue; }
      if (!e.isFile()) { skipped.push({ path: relPath, why: "not a regular file" }); continue; }
      const p = checkSkillPath(relPath);
      if (!p.ok) { bad.push(relPath); continue; }
      const f = fingerprint(abs);
      if (!f) { skipped.push({ path: relPath, why: "cannot be read" }); continue; }
      files.push({ path: p.path, size: f.size, sha256: f.sha256, abs });
    }
  };
  walk(root, "");
  if (bad.length) throw new PushRefused("the library does not take these file names (rename them, or move them out of the folder)", bad);
  // >>> two names that differ only in capital letters are ONE file on macOS and Windows: the skill
  // would install differently there than here. A real disk on Linux can hold both, so it is checked.
  const keys = new Map();
  for (const f of files) {
    const key = skillPathKey(f.path);
    if (keys.has(key)) throw new PushRefused("two files differ only in capital letters — on macOS and Windows they would be one file", [keys.get(key), f.path], "Rename one of them, then run this again");
    keys.set(key, f.path);
  }
  for (const f of files) {
    const parts = skillPathKey(f.path).split("/");
    for (let i = 1; i < parts.length; i++) {
      const clash = keys.get(parts.slice(0, i).join("/"));
      if (clash) throw new PushRefused("one name is a file and, in other capital letters, a folder — on macOS and Windows that cannot exist", [clash, f.path], "Rename one of them, then run this again");
    }
  }
  return { root, files, bytes: files.reduce((n, f) => n + f.size, 0), skipped, temps };
}

/** The text of SKILL.md for the checks below. Null: far too large to be one, so nobody reads it. */
export function skillText(file) {
  if (file.size > 1_000_000) return null;
  const fd = openSync(file.abs, NOFOLLOW);
  try { const buf = Buffer.alloc(file.size); readSync(fd, buf, 0, file.size, 0); return buf.toString("utf8"); } finally { closeSync(fd); }
}

/**
 * Read a folder that must be a skill (`listFolder`, and SKILL.md is there). `phd skills push --check`
 * prints exactly this.
 * @returns {ReturnType<typeof listFolder> & { skillMd: string | null }}
 */
export function readFolder(folder) {
  const list = listFolder(folder);
  const top = list.files.find((f) => f.path === "SKILL.md");
  if (!top) throw new PushRefused("there is no SKILL.md at the top of that folder — that file is what makes a folder a skill");
  return { ...list, skillMd: skillText(top) };
}

/** The name a push uses: `--name`, else the front matter's `name`, else the folder's own name. */
export function pushName({ given, skillMd, root }) {
  const fromFile = skillMd ? skillDescriptor(skillMd).name : null;
  const candidate = given ?? fromFile ?? path.basename(root);
  const c = checkSkillName(candidate);
  if (!c.ok) throw new PushRefused(`${given ? "--name" : fromFile ? "the name in SKILL.md" : "the folder's name"} is not a skill name. ${c.message}`);
  return c.name;
}

/**
 * A folder that becomes a version of `name`, held against the published one.
 * `kept`: large files a small install left in the cloud; they stay in the skill, and nothing travels for them.
 * `brought`, `dropped`: what this version changes or adds against the published one, and what it leaves out (`rememberSent`).
 *
 * >>> RULE (#card1560): a large file leaves the skill only when somebody said so. "Keep yours" from a small install took
 * out every file that was never downloaded.
 * >>> RULE (#card1580): a file that looks like a key goes only when somebody said so (`add`).
 * @param {{ api: ReturnType<import("./api.mjs").createApi>, name: string, root: string, files: { path: string, size: number, sha256: string }[], keep?: boolean, remove?: boolean, add?: boolean }} o
 */
export async function againstPublished({ api, name, root, files, keep = false, remove = false, add = false }) {
  const pub = await fetchManifest(api, name), published = new Map((pub.files ?? []).map((f) => [skillPathKey(f.path), f.sha256]));
  const keys = files.filter((f) => isNeverRead(f.path) && published.get(skillPathKey(f.path)) !== f.sha256).map((f) => f.path);
  if (keys.length && !add) throw new PushRefused("a key or password may be in these files, so nothing was sent", keys, "Move them out of that folder, or run this again with --add to send them too");
  if (pub.gone) return { kept: [], brought: true, dropped: [] };
  const here = asKeys(files.map((f) => f.path));
  const absent = pub.files.filter((f) => !here.has(skillPathKey(f.path))), large = absent.filter(liteSkips);
  const found = readMarker(root), marker = found?.name === name && sameDashboard(found.library, api.url) ? found : null;
  const had = asKeys(Object.keys(marker?.files ?? {})), inCloud = marker?.lite ? large.filter((f) => !had.has(skillPathKey(f.path))) : [];
  if (large.length && !marker && !keep && !remove) throw new PushRefused("these large files of the published skill are not in that folder. A small install leaves them in the cloud, and phd cannot tell whether this is one, because the folder has no install note. Nothing was sent", large.map((f) => f.path), "To keep them in the skill, add --keep. To take them out of it, add --delete");
  const kept = keep ? large : inCloud, stays = asKeys(kept.map((f) => f.path));
  return { kept, brought: files.filter((f) => published.get(skillPathKey(f.path)) !== f.sha256).map((f) => f.path), dropped: absent.filter((f) => !stays.has(skillPathKey(f.path))).map((f) => f.path) };
}

/** The dashboard's limits on SKILL.md (`src/lib/skills/contract.ts`, `SKILL_LIMITS`; 1 KB = 1,000 bytes). */
const SKILL_MD_BYTES = 128_000;
const DESCRIPTION_CHARS = 1_024;
/** What the dashboard calls a tag in a description (`content.ts`, `HAS_TAG`): `<this>`, `</this>`. */
const HAS_TAG = /<\/?[A-Za-z][^<>]*>/;

/**
 * Why the dashboard would refuse this SKILL.md for `name`, as its own sentences. Empty: send it.
 *
 * >>> WHY this runs before anything is sent: the dashboard reads SKILL.md only at the COMMIT, after
 * every file of the push has arrived. A description one character too long cost the whole upload
 * (found on 20 Dec 2026: 18 skills pushed whole, then refused, each for its description).
 * >>> RULE: this refuses only what the dashboard's `checkSkillMd` refuses, with the same words. The
 * agent's `descriptionProblems` is stricter (any `<` or `>`, for claude.ai's upload) and is NOT used:
 * the library takes `a > b`, so the push must too.
 * >>> RULE: when this reader cannot read the front matter, it refuses nothing. The dashboard's reader
 * keeps a nested key such as `hooks:` that this one does not, so the dashboard decides.
 *
 * @param {{ name: string, skillMd: string | null, size: number }} o   `size`: SKILL.md's bytes
 * @returns {string[]}
 */
export function skillMdProblems({ name, skillMd, size }) {
  if (size > SKILL_MD_BYTES) return [`SKILL.md is ${Math.ceil(size / 1_000)} KB; it can be at most ${SKILL_MD_BYTES / 1_000} KB. Move detail into other files of the skill.`];
  if (typeof skillMd !== "string") return [];
  const fm = parseSkillFrontMatter(skillMd);
  if (fm.error) return [];
  const out = [];
  if (typeof fm.name !== "string" || fm.name === "") out.push("The front matter needs a `name:`.");
  else if (fm.name !== name) out.push(`The front matter says \`name: ${fm.name.slice(0, 80)}\`, but this skill is "${name}". They must be the same.`);
  const description = typeof fm.description === "string" ? fm.description.trim() : "";
  if (!description) out.push("The front matter needs a `description:` that says what the skill does and when to use it.");
  else {
    const n = [...description].length;
    if (n > DESCRIPTION_CHARS) out.push(`The description is ${n.toLocaleString("en-US")} characters; it can be at most ${DESCRIPTION_CHARS.toLocaleString("en-US")}.`);
    if (HAS_TAG.test(description)) out.push("The description cannot contain XML or HTML tags (anything like <this>).");
  }
  return out;
}

/** Read `length` bytes at `position` of a regular file. Throws when the file is shorter now than it was. */
function slice(file, position, length) {
  const fd = openSync(file, NOFOLLOW);
  try {
    const buf = Buffer.allocUnsafe(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, position + got);
      if (!n) throw new PushRefused(MOVED.why, [], MOVED.way);
      got += n;
    }
    return buf;
  } finally { closeSync(fd); }
}

const transient = (e) => e instanceof ApiError && (e.code === "network" || e.code === "timeout" || [502, 503, 504].includes(e.status));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** One file through the app: whole when it fits one part, else part 1…N. A hiccup is tried once more. */
async function sendThroughApp(api, uploadId, file, partBytes, moved = () => {}) {
  const parts = Math.max(1, Math.ceil(file.size / partBytes));
  for (let part = 1; part <= parts; part++) {
    const at = (part - 1) * partBytes;
    const bytes = slice(file.abs, at, Math.min(partBytes, file.size - at));
    const put = () => api.request("PUT", `/api/skills/uploads/${uploadId}/blobs/${file.sha256}`, { query: parts > 1 ? { part } : undefined, bytes, timeoutMs: 300_000 });
    let r;
    try { r = await put(); } catch (e) { if (!transient(e)) throw e; await pause(800); r = await put(); }
    if (r?.already) return;                 // the bucket has it after all (another upload finished meanwhile)
    moved(bytes.length);
  }
}

/**
 * One file straight to a signed address, streamed with its exact length.
 * >>> No bearer, no cookie, no header the dashboard did not name — see the RESTRICTION above.
 */
function sendToBucket(url, headers, file, moved = () => {}) {
  return new Promise((resolve, reject) => {
    const h = { "content-length": String(file.size) };
    for (const [k, v] of Object.entries(headers ?? {})) if (SIGNED_HEADER.test(k) && typeof v === "string" && !/[\r\n]/.test(v)) h[k.toLowerCase()] = v;
    // exactly the bytes that were hashed: a file that grew meanwhile is cut at its old length (the
    // dashboard's own hash check at commit then refuses it), one that shrank ends the request.
    const body = createReadStream(file.abs, { flags: NOFOLLOW, start: 0, end: file.size - 1 });
    const settle = (fn, v) => { body.destroy(); fn(v); };
    const req = (url.protocol === "https:" ? https : http).request(url, { method: "PUT", headers: h }, (res) => {
      res.resume();
      res.on("end", () => (res.statusCode >= 200 && res.statusCode < 300 ? settle(resolve) : settle(reject, new Error(`the storage answered ${res.statusCode}`))));
    });
    req.setTimeout(120_000, () => req.destroy(new Error("the storage stopped answering")));
    req.on("error", (e) => settle(reject, e));
    body.on("error", (e) => req.destroy(e));
    body.on("data", (chunk) => moved(chunk.length));
    body.pipe(req);
  });
}

/** A signed address the dashboard gave, as a URL this machine is willing to send a file to — or null. */
function signedTarget(api, raw) {
  if (typeof raw !== "string" || raw.length > 4000) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url;
  return url.protocol === "http:" && api.url.startsWith("http://") ? url : null;
}

/**
 * Send these files as a new version of `name`.
 *
 * A file may come without `abs` when the library holds its bytes already and this machine does not (a
 * large file a lite install left in the cloud): it belongs to the version and is never read here.
 *
 * `state` is what the owner made of the version that now holds these files. "published": Claude and
 * the devices get it. "pending": it waits for the owner. "unused": the library had these files before,
 * and the owner rejected that version or chose another one since.
 *
 * @param {object} o
 * @param {ReturnType<import("./api.mjs").createApi>} o.api
 * @param {string} o.name
 * @param {string | null} [o.note]
 * @param {{ path: string, size: number, sha256: string, abs?: string }[]} o.files
 * @param {(e: { sent: number, of: number, bytes: number, ofBytes: number }) => void} [o.onProgress]
 * @returns {Promise<{ unchanged: boolean, state: "published" | "pending" | "unused", label: string | null, seq: number | null, digest: string, flags: string[], sent: number, sentBytes: number, reused: number }>}
 */
export async function pushSkill({ api, name, note = null, files, onProgress }) {
  onProgress ??= () => {};
  const list = files.map(({ path: p, size, sha256 }) => ({ path: p, size, sha256 }));
  const digest = manifestDigest(name, list);
  // Same paging protocol as the dashboard picker. Only the final response
  // opens a blob upload, after the combined list has been validated.
  const pageSize = 1000;
  let manifestId, start;
  try {
    for (let page = 0; ; page++) {
      const more = (page + 1) * pageSize < list.length;
      const body = { name, ...(note ? { note } : {}), files: list.slice(page * pageSize, (page + 1) * pageSize),
        ...(more || page ? { page, manifestId, more } : {}) };
      start = await api.post("/api/skills/uploads", body, { timeoutMs: 3_600_000 });
      if (!more) break;
      if (typeof start?.manifestId !== "string" || !UPLOAD_ID.test(start.manifestId) || (page && start.manifestId !== manifestId)) {
        throw new PushRefused("the dashboard could not accept the file list");
      }
      manifestId = start.manifestId;
    }
  } catch (e) {
    if (manifestId) await api.del("/api/skills/uploads/" + manifestId, { timeoutMs: 10_000 }).catch(() => {});
    throw e;
  }
  const labelOf = (v) => (typeof v?.label === "string" ? v.label.slice(0, 40) : null);
  const seqOf = (v) => (Number.isSafeInteger(v?.seq) ? v.seq : null);
  if (start?.unchanged) {
    // >>> WHY by digest: a skill can have a published version AND one that waits. "Some version is
    // published" said "already published" to the person whose change was still waiting.
    const { published, pending } = start.skill ?? {};
    const held = [pending, published].find((v) => v?.digest === digest);
    return { unchanged: true, state: !held ? "unused" : held === pending ? "pending" : "published", label: labelOf(held), seq: seqOf(held), digest, flags: [], sent: 0, sentBytes: 0, reused: files.length };
  }

  const uploadId = start?.uploadId;
  if (typeof uploadId !== "string" || !UPLOAD_ID.test(uploadId)) throw new PushRefused("the dashboard's answer could not be understood (no upload id) — is it up to date?");
  const partBytes = Number.isInteger(start.partBytes) && start.partBytes >= 1_000_000 && start.partBytes <= 64_000_000 ? start.partBytes : PART_BYTES;
  const byHash = new Map(files.map((f) => [f.sha256, f]));
  for (const f of files) if (f.abs) byHash.set(f.sha256, f);      // the same bytes under two names: read the copy that is here
  // only files of THIS push are ever sent, whatever the answer lists
  const wanted = (entries) => (Array.isArray(entries) ? entries : []).filter((m) => isSha256(m?.sha256) && byHash.has(m.sha256));
  const missing = wanted(start.missing);
  const ofBytes = missing.reduce((n, m) => n + byHash.get(m.sha256).size, 0);
  let sent = 0, sentBytes = 0;

  const here = (m) => {
    const file = byHash.get(m.sha256);
    if (!file.abs) throw new PushRefused("the library asks for a file that is not on this machine", [file.path], "Bring it here first, with `phd skills fetch`");
    return file;
  };
  const sendOne = async (m) => {
    const file = here(m);
    const direct = file.size > partBytes ? signedTarget(api, m.url) : null;
    let viaApp = !direct, part = 0;
    const tell = () => onProgress({ sent, of: missing.length, bytes: sentBytes + part, ofBytes });
    const moved = (n) => { part = Math.min(part + n, file.size); tell(); };
    if (direct) { try { await sendToBucket(direct, m.headers, file, moved); } catch { viaApp = true; part = 0; } }   // the app takes it in parts instead
    if (viaApp) await sendThroughApp(api, uploadId, file, partBytes, moved);
    sent++; sentBytes += file.size; part = 0;
    tell();
  };
  const commit = () => api.post(`/api/skills/uploads/${uploadId}/commit`, undefined, { timeoutMs: 600_000 });

  try {
    for (const m of missing) await sendOne(m);
    let done;
    try { done = await commit(); }
    catch (e) {
      // 409 incomplete: a file did not (all) arrive. Send exactly those once more, then commit again.
      const again = e instanceof ApiError && e.status === 409 ? wanted(e.body?.missing) : [];
      if (!again.length) throw e;
      for (const m of again) await sendThroughApp(api, uploadId, here(m), partBytes);
      done = await commit();
    }
    // "already in the library": files WITH bytes that did not have to travel (an empty file is neither)
    const asked = new Set(missing.map((m) => m.sha256));
    const reused = files.filter((f) => f.size > 0 && !asked.has(f.sha256)).length;
    // >>> RULE: sent is what the dashboard confirms, by the digest of the new version. An empty answer was once called "Sent" (#card1561)
    if (done?.version?.digest !== digest) throw new PushRefused("the dashboard did not confirm the new version, so it may not have arrived", [], "Send it again: what has arrived is not sent twice");
    const unused = ["rejected", "superseded"].includes(done?.version?.state);
    return { unchanged: !!done?.unchanged, state: done?.published ? "published" : unused ? "unused" : "pending", label: labelOf(done?.version), seq: seqOf(done?.version), digest, flags: Array.isArray(done?.flags) ? done.flags.filter((f) => typeof f === "string").slice(0, 12) : [], sent, sentBytes, reused };
  } catch (e) {
    await api.del(`/api/skills/uploads/${uploadId}`, { timeoutMs: 10_000 }).catch(() => {});      // leave nothing staged behind
    throw e;
  }
}
