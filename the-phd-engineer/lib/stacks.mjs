/**
 * Which stacks is a project built on? One answer, read from `stacks/registry.json`.
 *
 * `detectStacks(root)` looks at two kinds of evidence — marker files (`next.config.ts`, `artisan`,
 * `App.xcodeproj`) and the dependencies a project DECLARES in its manifests (`lib/index/manifests.mjs`)
 * — and matches them against the registry's rows. It returns the framework ("Built on"), every stack
 * found with where and why, the skills that apply, the stacks that have no skill yet, and the
 * cautions the registry attaches (an advisory floor, an API key about to ship in a client app).
 *
 * >>> WHY one table drives this: before, `detectFramework` (project.mjs), `TECH` / `DEP_MAP`
 * (index/tech.mjs) and the dashboard's lists each held their own copy of "what is Next.js". A row
 * added to `stacks/registry.json` is now detected here with no code change.
 *
 * >>> RULE: this module never runs a project's code and never asks the network. It reads names with
 * `readdir`, and file text only through `readOwnFile` (safeFiles.mjs): a regular file inside the
 * project, or a link to a file the repository tracks. A link out of the project is not read.
 *
 * >>> RULE: every string that comes from the project (a path, a package name, a version) passes
 * `printable()` and a length cap before it is put in `evidence` or `cautions`, so a hostile name
 * cannot carry terminal escape codes into `phd skills which` or the brief.
 *
 * >>> RESTRICTION: bounded work. At most MAX_STACK_MANIFESTS files are looked at, none deeper than
 * MANIFEST_DEPTH folders, none larger than 512 KB (checked with `stat` BEFORE the read), and the
 * scan this module does for itself opens at most MAX_SCAN_DIRS folders.
 */
import { existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { MAX_MANIFEST_BYTES, readerFor, readManifest, resolveCatalog } from "./index/manifests.mjs";
import { IGNORE, MANIFEST_DEPTH, MAX_STACK_MANIFESTS } from "./index/walk.mjs";
import { printable } from "./log.mjs";
import { claudeDir, PACKAGE_ROOT } from "./paths.mjs";
import { readOwnFile } from "./safeFiles.mjs";
import { loadRegistry, matchDep, normaliseDep } from "./stacksRegistry.mjs";

/*
 * MAX_STACK_MANIFESTS: manifests and marker files looked at in one detection. MANIFEST_DEPTH: the
 * deepest folder one handed in by the index walk may sit in. Both belong to the walk, which
 * collects that list (lib/index/walk.mjs); they are passed on here for this module's callers.
 */
export { MANIFEST_DEPTH, MAX_STACK_MANIFESTS };
/** How deep the scan goes when no walk was handed in (`phd link`, `phd skills which`). */
export const SCAN_DEPTH = 2;
const MAX_SCAN_DIRS = 2000;
const MAX_EVIDENCE = 6;        // lines kept per stack
const MAX_WHERE = 12;          // folders kept per stack
const MAX_CAUTIONS = 20;
const MAX_TECH = 80;
const MAX_DEPS_TOTAL = 6000;   // entries in the returned `deps` map
const MAX_REL = 400;           // characters in a relative path
const MAX_TEXT = 200;          // characters in one evidence string
const MAX_ROUNDS = 4;          // passes of the `ownsDirs` rule

const own = (obj, key) => (obj && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);
const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const dirOf = (rel) => { const i = rel.lastIndexOf("/"); return i === -1 ? "" : rel.slice(0, i); };
const baseOf = (rel) => rel.slice(rel.lastIndexOf("/") + 1);
const depthOf = (dir) => (dir === "" ? 0 : dir.split("/").length);
const under = (dir, rel) => dir === "" || rel.startsWith(dir + "/");
const shown = (s) => printable(s).slice(0, MAX_TEXT);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A relative path the caller handed in, as this module uses it (forward slashes), or null: empty,
 * too long, absolute, climbing (`..`), deeper than MANIFEST_DEPTH, or inside a folder the index
 * ignores (`node_modules`, `target`, `Pods`, ...).
 */
function cleanRel(rel) {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > MAX_REL) return null;
  const p = rel.split("\\").join("/");
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return null;
  const parts = p.split("/");
  if (parts.some((s) => s === "" || s === "." || s === "..")) return null;
  if (parts.length - 1 > MANIFEST_DEPTH) return null;
  if (parts.slice(0, -1).some((s) => IGNORE.has(s))) return null;
  return p;
}

const indexes = new WeakMap();
/**
 * The file names the registry's rows look for, worked out once per registry.
 * `exact`: last path segments (`package.json`, and `rails` for `bin/rails`); `globs`: the endings of
 * `*.ext` markers; `deep`: names a row looks for below its folder too (`filesDepth`), with how deep.
 */
function markerIndex(reg) {
  let idx = indexes.get(reg);
  if (idx) return idx;
  const exact = new Set(), plain = new Set(), globs = new Set(), deep = new Map();
  for (const row of reg.stacks) for (const f of row.detect.files) {
    const last = baseOf(f);
    if (last.startsWith("*.")) { globs.add(last.slice(1)); continue; }
    exact.add(last);
    if (row.detect.filesDepth > 0 && !f.includes("/")) deep.set(last, Math.max(deep.get(last) ?? 0, row.detect.filesDepth));
    else plain.add(last);
  }
  idx = { exact, plain, globs: [...globs], deep, maxDeep: Math.max(0, ...deep.values()) };
  indexes.set(reg, idx);
  return idx;
}
const globbed = (idx, name) => idx.globs.some((g) => name.length > g.length && name.endsWith(g));
/** Is this entry one a row could ask for? A `*.ext` marker may be a folder (`App.xcodeproj`); every other one is a file. */
const wanted = (idx, name, rel, isDir) => globbed(idx, name) || (!isDir && (idx.exact.has(name) || readerFor(rel) !== null));

/**
 * The rule the index walk keeps manifests by (`walkProject(root, { wantManifest })`): the same
 * names this module's own scan looks for, so `phd index` and `phd link` see one set of markers.
 * @returns {(name: string, rel: string, isDir: boolean) => boolean}
 */
export function manifestWanted(registry = loadRegistry()) {
  const idx = markerIndex(registry);
  return (name, rel, isDir) => typeof name === "string" && typeof rel === "string" && rel.length <= MAX_REL && wanted(idx, name, rel, isDir === true);
}

/**
 * The scan this module does for itself: folders to SCAN_DEPTH, breadth first, links never followed
 * (`Dirent.isDirectory()` is false for a link), ignored folders skipped. Below SCAN_DEPTH it only
 * looks for the few names a row asks for deeper (`AndroidManifest.xml`).
 * → relative paths, shallowest first.
 */
async function scan(rootAbs, idx) {
  const found = [];
  const limit = Math.max(SCAN_DEPTH, idx.maxDeep);
  const queue = [{ abs: rootAbs, rel: "", depth: 0 }];
  for (let opened = 0; queue.length > 0 && opened < MAX_SCAN_DIRS && found.length < MAX_STACK_MANIFESTS; opened++) {
    const at = queue.shift();
    let entries;
    try { entries = await readdir(at.abs, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => byText(a.name, b.name));
    for (const e of entries) {
      const rel = join(at.rel, e.name);
      if (rel.length > MAX_REL) continue;
      const isDir = e.isDirectory();
      const keep = at.depth > SCAN_DEPTH ? !isDir && idx.deep.has(e.name) : wanted(idx, e.name, rel, isDir);
      if (keep && found.length < MAX_STACK_MANIFESTS) found.push(rel);
      if (isDir && at.depth < limit && !IGNORE.has(e.name)) queue.push({ abs: path.join(at.abs, e.name), rel, depth: at.depth + 1 });
    }
  }
  return found;
}

/** The root folder's own names that a row could ask for — one `readdir`, nothing opened. */
async function rootNames(rootAbs, idx) {
  let entries;
  try { entries = await readdir(rootAbs, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => e.name.length <= MAX_REL && wanted(idx, e.name, e.name, e.isDirectory()))
    .map((e) => e.name)
    .sort(byText);
}

/** The folder a manifest speaks for: its own, except a version catalog and a `requirements/` file. */
function folderOf(rel, kind) {
  const dir = dirOf(rel);
  if (kind === "catalog" || (kind === "requirements" && baseOf(dir) === "requirements")) return dirOf(dir);
  return dir;
}

/**
 * Read every candidate that has a reader. → `[{ rel, folder, kind, deps }]`, plus counts.
 * >>> RESTRICTION: size is checked with `stat` before the read; a file over 512 KB, a FIFO, a device
 * or a folder is counted as skipped and never opened.
 */
function readManifests(rootAbs, cands, read) {
  const parsed = [];
  let skipped = 0;
  for (const rel of cands) {
    if (readerFor(rel) === null) continue;
    const abs = path.join(rootAbs, ...rel.split("/"));
    let st = null;
    try { st = statSync(abs); } catch { /* gone, or a link to nothing */ }
    if (!st || !st.isFile() || st.size > MAX_MANIFEST_BYTES) { skipped++; continue; }
    const text = read(abs, rootAbs);
    if (typeof text !== "string") { skipped++; continue; }
    const got = readManifest(rel, text);
    if (!got) { skipped++; continue; }
    parsed.push({ rel, folder: folderOf(rel, got.kind), kind: got.kind, deps: got.deps.map((d) => ({ ...d, source: rel })), extra: got.extra ?? null });
  }
  /* a Gradle script names plugins and libraries through the catalog of the nearest folder above it */
  const catalogs = new Map(parsed.filter((m) => m.kind === "catalog").map((m) => [m.folder, m]));
  if (catalogs.size > 0) for (const m of parsed) {
    if (m.kind !== "gradle") continue;
    for (let dir = m.folder; ; dir = dirOf(dir)) {
      const cat = catalogs.get(dir);
      if (cat) { for (const d of resolveCatalog(m, cat)) m.deps.push({ ...d, source: m.rel }); break; }
      if (dir === "") break;
    }
  }
  return { parsed, skipped };
}

/** Everything one matching pass looks at, with the paths under an owned folder taken out. */
function view(cands, parsed, idx, owned) {
  const isOwned = (rel) => owned.some((p) => rel.startsWith(p));
  const paths = new Set(), names = new Map(), deepPaths = new Map(), deps = new Map(), folders = new Set([""]);
  for (const rel of cands) {
    if (isOwned(rel)) continue;
    paths.add(rel);
    const dir = dirOf(rel), name = baseOf(rel);
    if (!names.has(dir)) names.set(dir, []);
    names.get(dir).push(name);
    if (idx.deep.has(name)) { if (!deepPaths.has(name)) deepPaths.set(name, []); deepPaths.get(name).push(rel); }
    /* a name wanted ONLY as a deep marker does not make its folder a place a stack can live in */
    if (idx.plain.has(name) || globbed(idx, name) || !idx.deep.has(name)) folders.add(dir);
  }
  for (const m of parsed) {
    if (isOwned(m.rel)) continue;
    folders.add(m.folder);
    if (!deps.has(m.folder)) deps.set(m.folder, new Map());
    const eco = deps.get(m.folder);
    for (const d of m.deps) {
      const key = normaliseDep(d.ecosystem, d.name);
      if (key === null || key === "*") continue;
      if (!eco.has(d.ecosystem)) eco.set(d.ecosystem, new Map());
      if (!eco.get(d.ecosystem).has(key)) eco.get(d.ecosystem).set(key, d);
    }
  }
  return { paths, names, deepPaths, deps, folders };
}

/** The first dependency of `folder` that one of `wanted` (`{ ecosystem: [patterns] }`) names, or null. */
function depHit(v, folder, wanted) {
  const ecos = v.deps.get(folder);
  if (!ecos || !wanted) return null;
  for (const eco of Object.keys(wanted)) {
    const have = ecos.get(eco);
    if (!have || have.size === 0) continue;
    for (const pattern of wanted[eco]) {
      if (pattern === "*") return have.values().next().value;
      const key = normaliseDep(eco, pattern);
      if (key !== null && have.has(key)) return have.get(key);
      if (eco === "go" || (eco === "maven" && pattern.endsWith(":*"))) {
        for (const [name, d] of have) if (matchDep(eco, pattern, name)) return d;
      }
    }
  }
  return null;
}

/** The first marker file of `row` present in `folder` (or, for a deep marker, below it), or null. */
function fileHit(v, folder, row) {
  for (const marker of row.detect.files) {
    const dir = marker.includes("/") ? join(folder, dirOf(marker)) : folder;
    const last = baseOf(marker);
    if (last.startsWith("*.")) {
      const end = last.slice(1);
      const hit = (v.names.get(dir) ?? []).find((n) => n.length > end.length && n.endsWith(end));
      if (hit) return join(dir, hit);
      continue;
    }
    if (v.paths.has(join(dir, last))) return join(dir, last);
    if (row.detect.filesDepth > 0 && !marker.includes("/")) {
      const hit = (v.deepPaths.get(last) ?? []).find((rel) => under(folder, rel) && depthOf(dirOf(rel)) - depthOf(folder) <= row.detect.filesDepth);
      if (hit) return hit;
    }
  }
  return null;
}

/** One pass: which rows match in which folders, and on what evidence. → Map id → { row, at: Map folder → string[] } */
function matchRows(reg, v, frappeAtRoot) {
  const found = new Map();
  const folders = [...v.folders].sort((a, b) => depthOf(a) - depthOf(b) || byText(a, b));
  for (const row of reg.stacks) {
    const det = row.detect;
    if (det.files.length === 0 && Object.keys(det.deps).length === 0 && !det.special) continue;   // `other`, `javascript`: never detected
    for (const folder of folders) {
      const why = [];
      const file = fileHit(v, folder, row);
      if (file) why.push(shown(file));
      const dep = depHit(v, folder, det.deps);
      if (dep) why.push(shown(`${dep.source}: ${dep.name}${dep.version ? ` ${dep.version}` : ""}`));
      if (det.special === "frappe" && folder === "" && frappeAtRoot) why.push("a bench, or a Frappe app folder");
      if (why.length === 0) continue;
      if (det.requires?.deps && !depHit(v, folder, det.requires.deps)) continue;
      if (!found.has(row.id)) found.set(row.id, { row, at: new Map() });
      found.get(row.id).at.set(folder, why);
    }
  }
  return found;
}

/** `16.2.0` → [16, 2, 0]; a kind word (`git`, `workspace`) or anything not version-shaped → null. */
function versionOf(v) {
  const m = /^(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?/.exec(typeof v === "string" ? v : "");
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}
const older = (a, b) => (a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2]);

/**
 * @param {string} rootAbs  the project folder
 * @param {{
 *   manifests?: string[],                                    relative paths the index walk found (markers and manifests); omitted → this module scans to SCAN_DEPTH itself
 *   special?: { frappe?: (dir: string) => Promise<boolean> },  injected by lib/project.mjs, so there is no import cycle
 *   apps?: string[],                                         Frappe app names, for a row's `skillsIf`
 *   registry?: object,                                       a loaded registry (tests); default `loadRegistry()`
 *   read?: (abs: string, root: string) => string | null,     the file reader (tests); default `readOwnFile`
 * }} [opts]
 * @returns {Promise<{ framework: string, stacks: { id: string, label: string, where: string[], evidence: string[] }[],
 *   tech: { name: string, kind: string, url: string }[], skills: string[],
 *   unsupported: { id: string, label: string, nearest: string[] }[], cautions: string[],
 *   deps: Map<string, { version: string, source: string, dev: boolean }>,
 *   declared: { ecosystem: string, name: string, version: string, dev: boolean, source: string }[],
 *   scanned: { files: number, read: number, skipped: number } }>}
 *   `where` holds folders relative to the project, "." for the project folder itself.
 *   `deps` is keyed `ecosystem:name` with the name in its matching form, one entry per package (the
 *   project folder's manifests win). `declared` is every dependency as its manifest spells it, one
 *   entry per manifest that names it, the project folder's manifests first (lib/index/tech.mjs lists
 *   these as the project's libraries). Names in `declared` are the project's own text: a caller
 *   that prints one passes it through `printable()`.
 */
export async function detectStacks(rootAbs, opts = {}) {
  const reg = opts.registry ?? loadRegistry();
  const idx = markerIndex(reg);
  const read = typeof opts.read === "function" ? opts.read : readOwnFile;

  /* 1. evidence */
  let cands;
  if (Array.isArray(opts.manifests)) {
    const seen = new Set(await rootNames(rootAbs, idx));
    for (const rel of opts.manifests) { const p = cleanRel(rel); if (p !== null) seen.add(p); }
    cands = [...seen].sort((a, b) => depthOf(dirOf(a)) - depthOf(dirOf(b)) || byText(a, b)).slice(0, MAX_STACK_MANIFESTS);
  } else {
    cands = await scan(rootAbs, idx);
  }
  const { parsed, skipped } = readManifests(rootAbs, cands, read);
  let frappeAtRoot = false;
  if (typeof opts.special?.frappe === "function") { try { frappeAtRoot = (await opts.special.frappe(rootAbs)) === true; } catch { /* not a bench */ } }

  /* 2. match, then let a host framework keep its platform folders (`ownsDirs`) to itself */
  let owned = [];
  let found = matchRows(reg, view(cands, parsed, idx, owned), frappeAtRoot);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const next = [];
    for (const { row, at } of found.values()) for (const folder of at.keys()) for (const d of row.ownsDirs) next.push(join(folder, d) + "/");
    next.sort(byText);
    if (next.length === owned.length && next.every((p, i) => p === owned[i])) break;
    owned = next;
    found = matchRows(reg, view(cands, parsed, idx, owned), frappeAtRoot);
  }

  /* 3. the framework: the highest-ranked framework row matched in the project folder itself */
  const top = (folder) => {
    let best = null;
    for (const { row, at } of found.values()) if (row.framework && at.has(folder) && (best === null || row.rank > best.rank)) best = row;
    return best;
  };
  /* `vanilla` (a bare index.html) is a row like any other, rank 10; with no framework row at all it is `other` */
  const rootTop = top("");
  const framework = rootTop ? rootTop.id : "other";

  /* rows in the order they are reported: the framework, the rest of the root, then sub-folders */
  const ordered = [...found.values()].sort((a, b) =>
    (b.row === rootTop) - (a.row === rootTop) || b.at.has("") - a.at.has("") || reg.stacks.indexOf(a.row) - reg.stacks.indexOf(b.row));

  const stacks = [], skills = [], tech = [], unsupported = [];
  const addSkill = (name) => { if (!skills.includes(name)) skills.push(name); };
  const apps = Array.isArray(opts.apps) ? opts.apps : [];
  for (const { row, at } of ordered) {
    const where = [...at.keys()].sort((a, b) => depthOf(a) - depthOf(b) || byText(a, b));
    const evidence = [];
    for (const folder of where) for (const line of at.get(folder)) if (!evidence.includes(line) && evidence.length < MAX_EVIDENCE) evidence.push(line);
    for (const d of row.ownsDirs) {
      const kept = where.map((f) => join(f, d) + "/").find((p) => cands.some((rel) => rel.startsWith(p)));
      if (kept && evidence.length < MAX_EVIDENCE) evidence.push(shown(`${kept} is this ${row.label} app's own platform folder`));
    }
    stacks.push({ id: row.id, label: row.label, where: where.slice(0, MAX_WHERE).map((f) => shown(f === "" ? "." : f)), evidence });
    /* 4. skills */
    for (const s of row.skills) addSkill(s);
    for (const cond of row.skillsIf) if (cond.apps.some((a) => apps.includes(a))) for (const s of cond.skills) addSkill(s);
    if (row.skills.length === 0) unsupported.push({ id: row.id, label: row.label, nearest: [...row.nearest] });
    if (row.tech && tech.length < MAX_TECH && !tech.some((t) => t.name === row.tech.name)) tech.push({ ...row.tech });
  }

  /* 5. cautions */
  const cautions = [];
  const caution = (text) => { if (!cautions.includes(text) && cautions.length < MAX_CAUTIONS) cautions.push(text); };
  const v = view(cands, parsed, idx, owned);
  for (const { row, at } of ordered) for (const floor of row.floors) {
    const cut = floor.dep.indexOf(":");
    const wanted = { [floor.dep.slice(0, cut)]: [floor.dep.slice(cut + 1)] };
    for (const folder of at.keys()) {
      const dep = depHit(v, folder, wanted);
      const have = dep ? versionOf(dep.version) : null;
      const min = versionOf(floor.min);
      if (!have || !min) continue;                                   // a kind word (`workspace`, `git`) raises nothing
      const fires = Number.isInteger(floor.major) ? have[0] === floor.major && older(have, min) : Number.isInteger(floor.below) && have[0] < floor.below;
      if (fires) caution(`${row.label} ${shown(dep.version)} is declared in ${shown(dep.source)}. That is older than ${floor.min}. ${floor.why} Move to ${floor.min} or later. (Checked ${floor.checked}.)`);
    }
  }
  for (const c of reg.cautions ?? []) {
    const all = c.when?.all ?? [], tags = c.when?.anyTag ?? [];
    const labels = [];
    for (const folder of v.folders) {
      if (all.length === 0 || !all.every((id) => found.get(id)?.at.has(folder))) continue;
      if (tags.length === 0) { for (const id of all) { const l = found.get(id).row.label; if (!labels.includes(l)) labels.push(l); } continue; }
      /* >>> WHY only the folder's own framework: a Next.js app also depends on `react`, and the React
         row is tagged client-app. The stack the folder is BUILT ON decides whether it has a server side. */
      const best = top(folder);
      const tagged = [...found.values()].filter(({ row, at }) => at.has(folder) && (row === best || !row.framework) && row.tags.some((t) => tags.includes(t)));
      for (const { row } of tagged) if (!labels.includes(row.label)) labels.push(row.label);
    }
    if (labels.length > 0) caution(c.text.split("{labels}").join(labels.join(", ")));
  }

  /* what the project declares, the project folder's manifests first */
  const deps = new Map(), declared = [];
  for (const m of [...parsed].sort((a, b) => depthOf(a.folder) - depthOf(b.folder) || byText(a.rel, b.rel))) for (const d of m.deps) {
    const name = normaliseDep(d.ecosystem, d.name);
    if (name === null) continue;
    if (declared.length < MAX_DEPS_TOTAL) declared.push({ ecosystem: d.ecosystem, name: d.name, version: typeof d.version === "string" ? d.version : "", dev: d.dev === true, source: m.rel });
    if (deps.size >= MAX_DEPS_TOTAL) continue;
    const key = `${d.ecosystem}:${name}`;
    if (!deps.has(key)) deps.set(key, { version: d.version, source: m.rel, dev: d.dev === true });
  }

  return { framework, stacks, tech, skills, unsupported, cautions, deps, declared, scanned: { files: cands.length, read: parsed.length, skipped } };
}

/** The value for a project's "Built on": a registry id, `vanilla` or `other`. */
export function frameworkOf(result) {
  return typeof result?.framework === "string" && result.framework ? result.framework : "other";
}

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const isFile = (file) => { try { return existsSync(file) && statSync(file).isFile(); } catch { return false; } };

/**
 * Where each skill's `SKILL.md` is on this machine. → Map name → absolute path, or null when the
 * skill is built into Claude Code (`claude-api`), is not in the registry, or its file is not there
 * yet. A design skill is looked for where `phd setup` installs it (`~/.claude/skills/<name>`) first.
 * @param {string[]} skills
 * @param {string} [skillDir] the installed package (default: this package)
 * @param {{ env?: NodeJS.ProcessEnv, registry?: object }} [o]
 */
export function skillPaths(skills, skillDir = PACKAGE_ROOT, { env = process.env, registry } = {}) {
  const reg = registry ?? loadRegistry();
  const out = new Map();
  for (const name of Array.isArray(skills) ? skills : []) {
    if (typeof name !== "string") continue;
    const entry = own(reg.skills, name);
    let file = null;
    if (entry && entry.family !== "builtin" && SKILL_NAME.test(name) && SKILL_NAME.test(entry.family)) {
      const tries = entry.family === "design"
        ? [path.join(claudeDir(env), "skills", name, "SKILL.md"), path.join(skillDir, "design", name, "SKILL.md")]
        : [path.join(skillDir, entry.family, name, "SKILL.md")];
      file = tries.find(isFile) ?? null;
    }
    out.set(name, file);
  }
  return out;
}
