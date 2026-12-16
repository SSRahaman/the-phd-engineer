/**
 * `skills.manifest.json` — which skill folders this package OWNS.
 *
 * The package carries skills of three kinds. MIRRORED families (`devops/`, `programming/`,
 * `databases/`) are copies of the author's `~/.claude/skills`, replaced by
 * `scripts/sync-skills.mjs`. A VENDORED family (`design/`) is a filtered copy of an upstream
 * repository. A REPO family (`stacks/`, `frappe/`) is written here, by hand, and exists nowhere
 * else. The manifest names the last two, so that every tool asks one file "is this folder ours?"
 * instead of keeping its own list.
 *
 * >>> WHY a file and not a constant: three programs need the answer and none imports the others:
 * the sync script (what it must never delete), `phd setup` (which skills to install as skills of
 * their own), and the stack registry's check (which families a registry skill may name). Design:
 * the dashboard's `docs/designs/deploy-ci-git.md` §6.2 and `docs/designs/stacks.md` §3.4.
 *
 * >>> RESTRICTION (what a manifest value may become): `dir`, `router`, `by` and every skill name
 * are joined into paths that are then copied from, written to or deleted. So each has one shape,
 * checked here: a single lowercase segment, or `references/<name>.md`, or `scripts/<name>.mjs`.
 * No value can carry `..`, a slash where none belongs, or an absolute path. A family can never be
 * one of the package's own code folders (`lib`, `bin`, `scripts`, …).
 * >>> RULE: a manifest that does not validate throws. A half-read manifest would let the sync
 * treat an authored family as a mirrored one and delete it.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Fail, printable } from "./log.mjs";
import { PACKAGE_ROOT } from "./paths.mjs";
import { isIsoDate } from "./skillFormat.mjs";
import { MIRRORED_FAMILIES } from "./stacksRegistry.mjs";

export const MANIFEST_FILE = "skills.manifest.json";
/** The empty file that marks a skill folder as written in this repository. */
export const AUTHORED_MARK = ".authored";

const MAX_BYTES = 256 * 1024;
const MAX_FAMILIES = 20;
const MAX_ENTRIES = 100;          // per list
const MAX_CHILDREN = 500;         // skill folders looked at in one family
const FAMILY = /^[a-z][a-z0-9-]{1,31}$/;
const SKILL = /^[a-z0-9][a-z0-9-]{1,63}$/;
const ROUTER = /^references\/[a-z0-9][a-z0-9-]{0,62}\.md$/;
const SCRIPT = /^scripts\/[a-z0-9][a-z0-9-]{0,62}\.mjs$/;
const SOURCES = ["vendor", "repo"];
/** Folders of the package that hold its code, tests and books: never a skill family. */
const PACKAGE_FOLDERS = new Set(["bin", "books", "hooks", "lib", "mcp", "node_modules", "references", "scripts", "test"]);
const KEYS = ["$comment", "version", "ownedFamilies", "authoredInMirrored", "transferred", "installTopLevel", "installOnRequest"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
/** One line of plain text: nothing `printable()` would remove, no line break, not empty, not too long. */
const plainLine = (v, max) => isStr(v) && v.trim() !== "" && v.length <= max && printable(v) === v;

/**
 * Check a parsed manifest against every rule above.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateManifest(json) {
  const errors = [];
  const err = (where, msg) => { if (errors.length < 100) errors.push(`${where}: ${msg}`); };
  if (!isObj(json)) return { ok: false, errors: ["manifest: must be a JSON object"] };
  for (const k of Object.keys(json)) if (!KEYS.includes(k)) err("manifest", `unknown key ${JSON.stringify(k)}`);
  if (json.version !== 1) err("version", "must be 1");

  const keysOf = (obj, allowed, where) => { for (const k of Object.keys(obj)) if (!allowed.includes(k)) err(where, `unknown key ${JSON.stringify(k)}`); };
  const listOf = (key, max, required) => {
    const v = json[key];
    if (v === undefined && !required) return [];
    if (!Array.isArray(v)) { err(key, "must be a list"); return []; }
    if (v.length > max) { err(key, `has ${v.length} entries (at most ${max})`); return []; }
    return v;
  };

  // the families this package owns
  const owned = new Map();          // id → family
  const dirs = new Set(), routers = new Set();
  const families = listOf("ownedFamilies", MAX_FAMILIES, true);
  if (Array.isArray(json.ownedFamilies) && families.length === 0) err("ownedFamilies", "names no family");
  families.forEach((f, i) => {
    const where = `ownedFamilies[${i}]`;
    if (!isObj(f)) return err(where, "must be an object");
    keysOf(f, ["id", "dir", "router", "source", "by", "title"], where);
    if (!isStr(f.id) || !FAMILY.test(f.id)) return err(where, "id must be 2 to 32 lowercase letters, digits or hyphens, starting with a letter");
    if (f.id === "builtin" || MIRRORED_FAMILIES.includes(f.id)) return err(where, `${JSON.stringify(f.id)} is never an owned family: it is Claude's own or a mirrored one`);
    if (owned.has(f.id)) return err(where, `id ${JSON.stringify(f.id)} is listed twice`);
    if (!isStr(f.dir) || !FAMILY.test(f.dir)) err(where, "dir must be one folder name: lowercase letters, digits or hyphens");
    else if (PACKAGE_FOLDERS.has(f.dir) || MIRRORED_FAMILIES.includes(f.dir)) err(where, `dir ${JSON.stringify(f.dir)} is a folder of the package itself or a mirrored family`);
    else if (dirs.has(f.dir)) err(where, `dir ${JSON.stringify(f.dir)} is used twice`);
    else dirs.add(f.dir);
    if (!isStr(f.router) || !ROUTER.test(f.router)) err(where, "router must be references/<name>.md");
    else if (routers.has(f.router)) err(where, `router ${JSON.stringify(f.router)} is used twice`);
    else routers.add(f.router);
    if (!SOURCES.includes(f.source)) err(where, `source must be one of ${SOURCES.join(", ")}`);
    if (f.source === "vendor" && (!isStr(f.by) || !SCRIPT.test(f.by))) err(where, "a vendored family names the script that copies it: by must be scripts/<name>.mjs");
    if (f.source === "repo" && f.by !== undefined) err(where, "by is only for a vendored family");
    if (f.title !== undefined && !plainLine(f.title, 120)) err(where, "title must be one line of at most 120 characters");
    owned.set(f.id, f);
  });

  const pair = (e, where, familyOk, familyWhat) => {
    if (!isObj(e)) { err(where, "must be an object"); return null; }
    keysOf(e, ["family", "name"], where);
    if (!isStr(e.name) || !SKILL.test(e.name)) { err(where, "name must be 2 to 64 lowercase letters, digits or hyphens"); return null; }
    if (!isStr(e.family) || !familyOk(e.family)) { err(where, `family must be ${familyWhat}`); return null; }
    return e;
  };

  // skills setup installs as skills of their own: one top-level folder each, so one name each
  const topNames = new Set();
  listOf("installTopLevel", MAX_ENTRIES, false).forEach((e, i) => {
    const ok = pair(e, `installTopLevel[${i}]`, (f) => owned.has(f), "an owned family");
    if (!ok) return;
    if (topNames.has(ok.name)) err(`installTopLevel[${i}]`, `${JSON.stringify(ok.name)} is listed twice`);
    topNames.add(ok.name);
  });

  // a skill written here that has to sit inside a mirrored family's folder
  const authored = new Set();
  listOf("authoredInMirrored", MAX_ENTRIES, false).forEach((e, i) => {
    const ok = pair(e, `authoredInMirrored[${i}]`, (f) => MIRRORED_FAMILIES.includes(f), `a mirrored family (${MIRRORED_FAMILIES.join(", ")})`);
    if (!ok) return;
    const k = `${ok.family}/${ok.name}`;
    if (authored.has(k)) err(`authoredInMirrored[${i}]`, `${k} is listed twice`);
    authored.add(k);
  });

  // a name taken over from a mirrored family: it is never mirrored again
  const moved = new Set();
  listOf("transferred", MAX_ENTRIES, false).forEach((t, i) => {
    const where = `transferred[${i}]`;
    if (!isObj(t)) return err(where, "must be an object");
    keysOf(t, ["name", "from", "to", "on", "why"], where);
    if (!isStr(t.name) || !SKILL.test(t.name)) return err(where, "name must be 2 to 64 lowercase letters, digits or hyphens");
    if (!MIRRORED_FAMILIES.includes(t.from)) err(where, `from must be a mirrored family (${MIRRORED_FAMILIES.join(", ")})`);
    if (!isStr(t.to) || !owned.has(t.to)) err(where, "to must be an owned family");
    if (!isIsoDate(t.on)) err(where, "on must be a date, YYYY-MM-DD");
    if (!plainLine(t.why, 300)) err(where, "why must be one line of at most 300 characters");
    if (moved.has(t.name)) err(where, `${JSON.stringify(t.name)} is listed twice`);
    if (authored.has(`${t.from}/${t.name}`)) err(where, `${t.from}/${t.name} cannot be both transferred away and authored in place`);
    moved.add(t.name);
  });

  const onRequest = new Set();
  listOf("installOnRequest", MAX_FAMILIES, false).forEach((id, i) => {
    if (!isStr(id) || !owned.has(id)) return err(`installOnRequest[${i}]`, "must be an owned family");
    if (onRequest.has(id)) err(`installOnRequest[${i}]`, `${JSON.stringify(id)} is listed twice`);
    onRequest.add(id);
  });

  return { ok: errors.length === 0, errors };
}

const deepFreeze = (v) => {
  if (v && typeof v === "object" && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); }
  return v;
};
const cache = new Map();

/**
 * Read `<root>/skills.manifest.json` once per root, validate it, fill in the optional lists and
 * return it deep-frozen. Throws `Fail` naming the problems when it is missing or does not validate.
 */
export function loadManifest(root = PACKAGE_ROOT) {
  const key = path.resolve(root);
  if (cache.has(key)) return cache.get(key);
  const file = path.join(key, MANIFEST_FILE);
  const fix = `Restore ${MANIFEST_FILE} from git; \`node --test test/skills-manifest.test.mjs\` lists every rule.`;
  let text;
  try {
    const st = lstatSync(file);
    // a link could point anywhere, and a device or FIFO never ends: only a regular file is read
    if (!st.isFile()) throw new Fail(`${file} is not a regular file.`, { fix });
    if (st.size > MAX_BYTES) throw new Fail(`${file} is larger than 256 KB.`, { fix });
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (e instanceof Fail) throw e;
    throw new Fail(`No skills manifest at ${file}.`, { fix: `Reinstall the-phd-engineer, or restore ${MANIFEST_FILE} from git.` });
  }
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Fail(`${file} is not valid JSON: ${e.message}`, { fix }); }
  const { ok, errors } = validateManifest(json);
  if (!ok) throw new Fail(`${file} does not validate (${errors.length} problem${errors.length === 1 ? "" : "s"}):\n${errors.slice(0, 20).map((e) => `  - ${e}`).join("\n")}`, { fix });
  const manifest = deepFreeze({ authoredInMirrored: [], transferred: [], installTopLevel: [], installOnRequest: [], ...json });
  cache.set(key, manifest);
  return manifest;
}

/** The owned family with this id, or null. */
export const familyOf = (manifest, id) => manifest.ownedFamilies.find((f) => f.id === id) ?? null;

/**
 * The skills setup installs as skills of their own, in manifest order: `[{ family, dir, name }]`.
 * @param {string[]} [families] only these owned families; all of them when left out
 */
export function topLevelEntries(manifest, families = null) {
  const want = Array.isArray(families) ? new Set(families) : null;
  return manifest.installTopLevel
    .filter((e) => !want || want.has(e.family))
    .map((e) => ({ family: e.family, dir: familyOf(manifest, e.family).dir, name: e.name }));
}
export const topLevelNames = (manifest, families = null) => topLevelEntries(manifest, families).map((e) => e.name);

/** Is this folder of the package an owned family's? The sync asks before it replaces a folder. */
export const isOwnedDir = (manifest, dir) => manifest.ownedFamilies.some((f) => f.dir === dir);
/** Is this name to be taken over from that mirrored family? */
export const isTransferred = (manifest, family, name) => manifest.transferred.some((t) => t.from === family && t.name === name);
/**
 * Has the take-over happened: is the name transferred AND its replacement written?
 * >>> RULE: a transferred name stops being mirrored only once `<to dir>/<name>/SKILL.md` exists.
 * Listing a transfer before the guide is written must not make the next sync drop the only copy.
 */
export function transferTaken(root, manifest, family, name) {
  const t = manifest.transferred.find((x) => x.from === family && x.name === name);
  return Boolean(t) && kindOf(path.join(root, familyOf(manifest, t.to).dir, name, "SKILL.md")) === "file";
}
/** Is this skill inside a mirrored family's folder written here? */
export const isAuthoredInMirrored = (manifest, family, name) => manifest.authoredInMirrored.some((e) => e.family === family && e.name === name);

const kindOf = (p) => { try { const st = lstatSync(p); return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other"; } catch { return null; } };

/**
 * The skill folders that exist in one family's folder: `[{ name, authored, skillMd }]`, by name.
 * A folder is looked at, never entered through a link; names that start with a dot are not skills.
 */
export function skillFolders(root, dir) {
  let entries;
  try { entries = readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .slice(0, MAX_CHILDREN)
    .map((e) => ({
      name: e.name,
      authored: kindOf(path.join(root, dir, e.name, AUTHORED_MARK)) === "file",
      skillMd: kindOf(path.join(root, dir, e.name, "SKILL.md")) === "file",
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Does the manifest agree with the folders? → a list of problems, empty when it does.
 * A repo family with no skill yet may have no folder and no router: its skills are still to be written.
 */
export function manifestProblems(root = PACKAGE_ROOT, manifest = loadManifest(root)) {
  const problems = [];
  const p = (msg) => { if (problems.length < 200) problems.push(msg); };
  for (const f of manifest.ownedFamilies) {
    const skills = skillFolders(root, f.dir);
    if (f.source === "vendor") {
      if (kindOf(path.join(root, f.dir)) !== "dir") p(`${f.dir}/ is missing: the vendored family ${f.id} has no folder`);
      if (kindOf(path.join(root, f.by)) !== "file") p(`${f.by} is missing: it is the script that copies ${f.dir}/`);
    } else {
      for (const s of skills) {
        if (!SKILL.test(s.name)) p(`${f.dir}/${s.name}: not a skill name (2 to 64 lowercase letters, digits or hyphens)`);
        if (!s.skillMd) p(`${f.dir}/${s.name}: no SKILL.md`);
        if (!s.authored) p(`${f.dir}/${s.name}: no ${AUTHORED_MARK} file. Every skill written in this repository carries one, so the sync leaves it alone`);
      }
    }
    if (skills.some((s) => s.skillMd) && kindOf(path.join(root, f.router)) !== "file") p(`${f.router} is missing: ${f.dir}/ has skills and no router`);
  }
  for (const e of topLevelEntries(manifest)) {
    if (kindOf(path.join(root, e.dir, e.name, "SKILL.md")) !== "file") p(`installTopLevel: ${e.dir}/${e.name}/SKILL.md is missing`);
  }
  for (const fam of MIRRORED_FAMILIES) {
    const listed = new Set(manifest.authoredInMirrored.filter((e) => e.family === fam).map((e) => e.name));
    for (const s of skillFolders(root, fam)) {
      if (s.authored && !listed.has(s.name)) p(`${fam}/${s.name} carries ${AUTHORED_MARK} and is not in authoredInMirrored`);
      if (s.authored) listed.delete(s.name);
    }
    for (const name of listed) p(`authoredInMirrored: ${fam}/${name} is missing, or has no ${AUTHORED_MARK} file`);
    for (const t of manifest.transferred) {
      if (t.from === fam && kindOf(path.join(root, fam, t.name)) !== null && kindOf(path.join(root, familyOf(manifest, t.to).dir, t.name)) !== null) p(`${t.name} was transferred to ${t.to} and is still in ${fam}/ as well: remove ${fam}/${t.name}`);
    }
  }
  return problems;
}
