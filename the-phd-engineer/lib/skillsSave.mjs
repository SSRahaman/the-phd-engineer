/**
 * A skill Claude writes on this computer and sends to the library: the work behind the local MCP tool
 * `phd_save_skill`. Prints nothing (stdout is the protocol there); it returns the words of the answer.
 *
 * >>> RULE (all checks first): every argument, every path and the SKILL.md of the RESULT are checked
 * before one byte is written. One wrong file means that nothing is written.
 *
 * >>> RULE (nothing of the person's is replaced silently): each file that is replaced or removed is
 * copied to the phd config folder first, and the answer names that place. Files that were changed here
 * while the library moved on stop the call.
 *
 * >>> RESTRICTION (text, never something that runs by itself): `hooks/`, `.claude-plugin/`, `.mcp.json`
 * and a SKILL.md with `hooks`, `allowed-tools` or a load command (`` !`…` ``) make Claude Code run things, or
 * run them without asking. A model may have read the text it writes from a web page, so a person adds those by hand.
 */
import { chmodSync, copyFileSync, lstatSync, mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { ApiError, explain } from "./api.mjs";
import { clientFor } from "./client.mjs";
import { sameDashboard } from "./config.mjs";
import { printable } from "./log.mjs";
import { configDir } from "./paths.mjs";
import { parseSkillFrontMatter } from "./skillFormat.mjs";
import { checkManifest, checkSkillName, checkSkillPath, manifestDigest, SKILL_MARKER_FILE, skillPathKey } from "./skillPaths.mjs";
import { fetchManifest, hashFile, pruneEmpty, readMarker, Refused, skillsRoot, withSkillsLock } from "./skillsLibrary.mjs";
import { listFolder, PushRefused, skillMdProblems, skillText } from "./skillsPush.mjs";
import { lastSent, syncSkill } from "./skillsSync.mjs";

const FILE_BYTES = 2_000_000, CALL_BYTES = 8_000_000, NOTE_CHARS = 500;
const ARGUMENTS = new Set(["name", "files", "remove", "note"]);
const BUNDLED_MARK = ".phd-bundled";          // lib/install.mjs: a skill `phd setup` put here
const BY_HAND = "That can run things on this computer, so the person adds it by hand.";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const there = (file) => { try { return lstatSync(file); } catch (e) { if (e?.code === "ENOENT") return null; throw new Refused(`${path.basename(file)} cannot be read (${e?.code ?? "error"})`); } };
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const shown = (v) => JSON.stringify(printable(String(v)).slice(0, 200));

/** One path of the call, or a refusal. */
function safePath(input) {
  const p = checkSkillPath(input);
  if (skillPathKey(typeof input === "string" ? input : "").split("/").includes(SKILL_MARKER_FILE)) throw new Refused(`${SKILL_MARKER_FILE} is phd's own note about the folder. Leave it out`);
  if (!p.ok) throw new Refused(`${shown(input)}: ${p.message}`);
  const parts = p.pathKey.split("/");
  if (parts[0] === "hooks" || parts.includes(".claude-plugin") || parts.includes(".mcp.json")) throw new Refused(`${shown(p.path)} is not written by this tool. ${BY_HAND}`);
  return p.path;
}

/** The arguments, strict: a misspelled one must not be passed over, or Claude believes it was done. */
function readArguments(args) {
  if (!isObject(args)) throw new Refused("The arguments must be an object with name, files, remove and note");
  const unknown = Object.keys(args).filter((k) => !ARGUMENTS.has(k));
  if (unknown.length) throw new Refused(`Unknown argument ${shown(unknown[0])}. This tool takes name, files, remove and note`);
  const n = checkSkillName(args.name);
  if (!n.ok) throw new Refused(n.message);
  if (args.note !== undefined && (typeof args.note !== "string" || args.note.length > NOTE_CHARS)) throw new Refused(`note must be text of at most ${NOTE_CHARS} characters`);
  for (const k of ["files", "remove"]) if (args[k] !== undefined && !Array.isArray(args[k])) throw new Refused(`${k} must be a list`);
  const writes = new Map(), removes = new Map();
  let total = 0;
  for (const f of args.files ?? []) {
    if (!isObject(f) || Object.keys(f).some((k) => k !== "path" && k !== "content") || typeof f.content !== "string") throw new Refused("Each entry of files is { path, content }, both text");
    const p = safePath(f.path), key = skillPathKey(p), bytes = Buffer.from(f.content, "utf8");
    if (f.content.includes("\0") || bytes.toString("utf8") !== f.content) throw new Refused(`${shown(p)} is not plain text. This tool writes text files only`);
    if (bytes.length > FILE_BYTES) throw new Refused(`${shown(p)} is larger than 2 MB`);
    if ((total += bytes.length) > CALL_BYTES) throw new Refused("The files of one call are larger than 8 MB together. Send them in several calls");
    if (writes.has(key)) throw new Refused(`${shown(p)} is in files twice (capital letters do not make a different file)`);
    writes.set(key, { path: p, bytes, size: bytes.length, sha256: sha(bytes) });
  }
  for (const r of args.remove ?? []) {
    const p = safePath(r), key = skillPathKey(p);
    if (key === "skill.md") throw new Refused("SKILL.md cannot leave a skill: that file is what makes a folder one");
    if (writes.has(key)) throw new Refused(`${shown(p)} is in files and in remove`);
    removes.set(key, p);
  }
  if (!writes.size && !removes.size) throw new Refused("Give the files to write, or the paths to remove");
  const guide = writes.get("skill.md");
  if (guide) refuseIfItRuns(guide.bytes.toString("utf8"));
  return { name: n.name, note: args.note?.trim() || null, writes, removes };
}

/** >>> WHY by line and not by the parser: it drops a nested key such as `hooks:`, the very one looked for. */
function refuseIfItRuns(skillMd) {
  const head = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(skillMd)?.[1] ?? "";
  const key = /^[\s?"'{]*(allowed-tools|hooks)["']?\s*(?::|$)/im.exec(head)?.[1];
  if (key) throw new Refused(`SKILL.md has \`${key}\` in its front matter. ${BY_HAND}`);
  // the same two patterns as `hasLoadCommand` in the dashboard's skills/contract.ts: Claude Code runs these before the model sees the skill
  if (/(^|[\s(\[>])!`[^`\n]+`/m.test(skillMd) || /^[ \t]{0,3}(```+|~~~+)!/m.test(skillMd)) throw new Refused(`SKILL.md has a command that runs when the skill loads. ${BY_HAND}`);
  // `{ name: x, hooks: … }` on one line, or a key written with escapes, says the same in another way
  if (/^\s*\{/.test(head) || /^\s*"[^"\n]*\\/m.test(head)) throw new Refused("Write the front matter of SKILL.md as plain `key: value` lines");
}

/** Is this folder one the tool may write in? → its marker, or null. */
function checkFolder(dir, name, url) {
  const st = there(dir);
  if (!st) return null;
  if (st.isSymbolicLink()) throw new Refused("That skill folder is a symbolic link, and phd never writes through a link");
  if (!st.isDirectory()) throw new Refused("A file with that name is in the way");
  if (there(path.join(dir, BUNDLED_MARK))) throw new Refused("phd setup installed this skill and keeps it current. Choose another name");
  const marker = readMarker(dir);
  if (!marker && there(path.join(dir, SKILL_MARKER_FILE))) throw new Refused(`Its ${SKILL_MARKER_FILE} is damaged, so phd cannot tell where this folder came from. The person looks at it first`);
  if (marker && url && !sameDashboard(marker.library, url)) throw new Refused("This skill was installed from another dashboard");
  return marker?.name === name ? marker : null;
}

/** The place of a file in the folder. No level of it may be a link. → `now`: the hash there, null when there is no file. */
function target(dir, rel) {
  const parts = rel.split("/");
  for (let i = 0; i <= parts.length; i++) {
    const at = path.join(dir, ...parts.slice(0, i)), st = there(at);
    if (!st) return { file: path.join(dir, ...parts), now: null };
    if (st.isSymbolicLink()) throw new Refused(`${shown(rel)} goes through a symbolic link, and phd never writes through a link`);
    if (i < parts.length ? !st.isDirectory() : !st.isFile()) throw new Refused(`Something else is in the place of ${shown(rel)}`);
  }
  const file = path.join(dir, ...parts), now = hashFile(file);
  if (!now) throw new Refused(`${shown(rel)} cannot be read`);
  return { file, now };
}

/** What the folder will hold, checked as the library checks it. → what has to change on the disk. */
function plan(dir, name, { writes, removes }) {
  const here = new Map((there(dir) ? listFolder(dir).files : []).map((f) => [skillPathKey(f.path), f])), next = new Map(here), steps = [];
  for (const [key, p] of removes) {
    if (here.get(key)?.path !== p) throw new Refused(`${shown(p)} is not in this skill on this computer, so it cannot be removed`);
    steps.push({ path: p, bytes: null, ...target(dir, p) });
    next.delete(key);
  }
  for (const [key, f] of writes) {
    const old = here.get(key);
    if (old && old.path !== f.path) throw new Refused(`${shown(f.path)} is here as ${shown(old.path)}. Use that spelling`);
    const t = target(dir, f.path);
    if (t.now !== f.sha256) steps.push({ path: f.path, bytes: f.bytes, sha256: f.sha256, ...t });
    next.set(key, f);
  }
  const files = [...next.values()].map(({ path: p, size, sha256 }) => ({ path: p, size, sha256 }));
  const list = checkManifest(name, files);
  if (!list.ok) throw new Refused(next.get("skill.md")?.path === "SKILL.md" ? list.message : "The skill needs a SKILL.md at the top of its folder");
  const guide = next.get("skill.md"), skillMd = guide.bytes ? guide.bytes.toString("utf8") : skillText(guide);
  const reasons = skillMdProblems({ name, skillMd, size: guide.size });
  if (!reasons.length && guide.bytes) { const { error } = parseSkillFrontMatter(skillMd); if (error) reasons.push(`The front matter cannot be read: ${error}`); }
  if (reasons.length) throw new Refused(`SKILL.md would not be accepted. ${reasons.join(" ")}`);
  return steps;
}

/** Do the steps. Every new file is complete on the disk before the first one takes its place. */
function carryOut(dir, name, steps, env) {
  const backup = path.join(configDir(env), "skill-backups", `${name}-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`);
  const temps = [], done = [];
  let kept = false;
  try {
    for (const s of steps) {
      if (s.bytes === null) continue;
      mkdirSync(path.dirname(s.file), { recursive: true });
      s.tmp = path.join(path.dirname(s.file), `.phd-save-${randomBytes(6).toString("hex")}.tmp`);
      temps.push(s.tmp);
      writeFileSync(s.tmp, s.bytes, { flag: "wx" });
      if (s.now) chmodSync(s.tmp, lstatSync(s.file).mode & 0o777);     // a script stays one that can be run
    }
    for (const s of steps) {
      if (!s.now) continue;
      const copy = path.join(backup, ...s.path.split("/"));
      mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
      copyFileSync(s.file, copy);
      kept = true;
      if (hashFile(copy) !== s.now) throw new Refused(`${shown(s.path)} changed while this ran`);
    }
    for (const s of steps) {
      // >>> RULE: looked at again right before: an editor may have saved the file since the copy was made
      if (target(dir, s.path).now !== s.now) throw new Refused(`${shown(s.path)} changed while this ran`);
      if (s.bytes === null) unlinkSync(s.file); else renameSync(s.tmp, s.file);
      done.push(s.path);
    }
    pruneEmpty(dir, steps.filter((s) => s.bytes === null).map((s) => s.path));
  } catch (e) {
    const why = e instanceof Refused ? e.message : `A file could not be written (${e?.code ?? "error"})`;
    throw new Refused(`${why}. ${done.length ? `Already changed: ${done.join(", ")}` : "No file was changed"}${kept ? `. Copies of the old files: ${backup}` : ""}. Nothing was sent`);
  } finally { for (const t of temps) rmSync(t, { force: true }); }
  pruneEmpty(dir, steps.filter((s) => s.bytes === null).map((s) => s.path));
  return kept ? backup : null;
}

const conflict = (name, what) => new Refused(`${what} Nothing was written. The person runs \`phd skills sync ${name}\` in a terminal: it names the files of each side and the ways on`);

/**
 * Before writing: is the folder at the library's version? One that is behind and unchanged is brought
 * up to date, so that the new text is written on top of the newest files.
 * → `first`: what was done, in words, or null · `gone`: a removal sent from here still waits for the owner.
 */
async function bringUpToDate({ api, env, root, name, marker, writes, removes }) {
  const look = { api, env, root, name };
  const r = await syncSkill({ ...look, check: true });
  if (r.outcome === "nowhere") return { first: null, gone: false };
  if (r.outcome === "both") throw conflict(name, "This skill was changed here, and the library has a newer version.");
  if (r.outcome === "unknown") throw conflict(name, "The library has a skill with this name, and phd cannot tell which version the folder here came from.");
  if (r.outcome === "gone") throw conflict(name, "The library no longer has this skill published.");
  if (r.outcome === "waiting" || r.outcome === "unused") {
    // the folder holds a version that was sent; written on, it would meet a library that moved meanwhile
    const pub = await fetchManifest(api, name);
    if (!pub.gone && marker?.digest !== pub.digest) throw conflict(name, "This skill was changed here, and the library has a newer version.");
  }
  if (r.outcome === "refused" && !r.reasons) throw new Refused(`${r.why}${r.paths?.length ? `: ${r.paths.join(", ")}` : ""}`);
  // >>> RULE: a file that is missing here is not put back without a word, and `remove` of the sync takes out EVERY
  // missing file. When the version last sent from here left it out, the removal waits for the owner with that
  // version, and the next one leaves the file out too. Anything else is for the person to say.
  const lost = (r.outcome === "restored" ? r.paths : r.restored ?? r.missing ?? []).filter((p) => !removes.has(skillPathKey(p)) && !writes.has(skillPathKey(p)));
  if (lost.length) {
    const dir = path.join(root, name), sent = lastSent(env, dir, { library: api.url, name });
    // a note from before 0.3.6 has no `dropped`: then the folder must be exactly what was sent
    const waits = lost.every((p) => sent?.dropped?.includes(p)) || sent?.digest === manifestDigest(name, listFolder(dir).files);
    if (!waits || r.outcome === "updated") throw conflict(name, `Files of this skill are missing here: ${lost.join(", ")}.`);
    return { first: null, gone: true };
  }
  if (!["installed", "updated", "restored", "same"].includes(r.outcome)) return { first: null, gone: false };
  const did = await syncSkill(look);
  if (did.outcome === "refused") throw new Refused(did.why);
  if (did.outcome === "restored") return { first: `First, files that were missing here were put back: ${did.paths.join(", ")}.`, gone: false };
  return { gone: false, first: did.outcome === "same" ? null : `First, the library's version ${did.to ?? did.label ?? ""} was brought to this computer.`.replace("  ", " ") };
}

/** What became of the sending, in words. */
function sentWords(r, command, asked) {
  const later = `NOT sent to the library. \`${command}\` in a terminal sends it later`;
  if (r.outcome === "sent") {
    const also = [...(r.changed ?? []), ...(r.added ?? [])].filter((p) => !asked.has(skillPathKey(p)));
    return [`Sent to the library as ${r.label}. ${r.published ? "It is published." : "It waits for the owner, who publishes it on the Skills page of the dashboard."}`,
      ...(also.length ? [`Also sent, changed here before this call: ${also.join(", ")}`] : []),
      ...(r.stayed?.length ? [`Not sent, because the skill does not have them: ${r.stayed.join(", ")}. The person can send them with \`${command.replace(" --add", "")} --add\``] : []),
      ...(r.alsoWaiting?.length ? [`Another version waits there too: ${r.alsoWaiting.join(", ")}`] : [])];
  }
  if (r.outcome === "waiting") return [`These files were sent before as ${r.label}. That version waits for the owner on the Skills page.`];
  if (r.outcome === "same") return ["The library already has exactly these files, so nothing was sent."];
  if (r.outcome === "unused") return [`Not sent: the library has these files as ${r.label}, a version the owner did not choose.`];
  return [`${later}. Reason: ${r.why ?? `both sides changed (${r.outcome})`}`, ...(r.reasons ?? []).map((x) => `- ${x}`)];
}

/**
 * Write a skill in this computer's skills folder and send it to the library.
 * @param {{ env: NodeJS.ProcessEnv, cfg: { url?: string | null, token?: string | null }, args: unknown }} o
 * @returns {Promise<{ ok: boolean, text: string }>}   ok: written here and, when it could be, sent
 */
export async function saveSkill({ env, cfg, args }) {
  try {
    const call = readArguments(args), { name, note, writes, removes } = call;
    return await withSkillsLock(env, async () => {
      const seen = skillsRoot("user", { env });
      let marker = seen ? checkFolder(path.join(seen, name), name, cfg.url) : null;
      if (seen) for (const p of [...removes.values(), ...[...writes.values()].map((f) => f.path)]) target(path.join(seen, name), p);
      const api = cfg.url && cfg.token ? clientFor(cfg, env) : null;
      let offline = api ? null : "this computer is not signed in (phd login)", first = null, gone = false;
      if (api) {
        try { ({ first, gone } = await bringUpToDate({ api, env, root: seen ?? skillsRoot("user", { env, create: true }), name, marker, writes, removes })); }
        catch (e) { if (!(e instanceof ApiError)) throw e; offline = explain(e); }
      }
      // a plan that is refused leaves no empty folder behind
      const dir = path.join(seen ?? skillsRoot("user", { env, create: true }), name);
      marker = checkFolder(dir, name, cfg.url);
      const steps = plan(dir, name, call), backup = carryOut(dir, name, steps, env);
      const wrote = steps.filter((s) => s.bytes !== null).map((s) => s.path), removed = steps.filter((s) => s.bytes === null).map((s) => s.path);
      const out = [...(first ? [first] : []), wrote.length ? `Written in ${dir}: ${wrote.join(", ")}` : `No file had to be written in ${dir}`,
        ...(removed.length ? [`Removed: ${removed.join(", ")}`] : []), ...(backup ? [`Copies of the old files: ${backup}`] : [])];
      // the sync asks for a word before a new file joins an installed skill, or a missing one leaves it
      const command = `phd skills sync ${name}${marker && steps.some((s) => !s.now) ? " --add" : ""}${removed.length || gone ? " --delete" : ""}`;
      let ok = true;
      if (!offline) {
        try {
          // >>> RULE: only the files of this call may join an installed skill. A note the person keeps in that folder is theirs.
          const r = await syncSkill({ api, env, root: path.dirname(dir), name, note, add: new Set(writes.keys()), remove: removes.size > 0 || gone });
          ok = ["sent", "waiting", "same"].includes(r.outcome);
          out.push(...sentWords(r, command, new Set([...writes.keys(), ...removes.keys()])));
        } catch (e) { if (!(e instanceof ApiError)) throw e; offline = explain(e); }
      }
      if (offline) out.push(`NOT sent to the library: ${offline.replace(/\.$/, "")}. \`${command}\` in a terminal sends it later.`);
      out.push("Claude Code loads the skill in its next session.");
      return { ok, text: out.join("\n") };
    });
  } catch (e) {
    if (e instanceof Refused || e instanceof PushRefused) return { ok: false, text: `${e.message}${e.paths?.length ? `: ${e.paths.join(", ")}` : ""}` };
    throw e;
  }
}
