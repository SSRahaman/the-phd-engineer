/**
 * The stack registry — `stacks/registry.json`, the one table that says which stacks the PhD
 * Engineer knows, how to recognise each one, and which skills to read for it. The agent reads it at
 * run time; the dashboard GENERATES its TypeScript from it (`npm run sync-stacks`), so detection,
 * labels, the "Built on" list, SOP keys, skill routing and cautions can never disagree.
 * Adding a stack is one row in the JSON file (see `stacks/README.md`).
 *
 * Zero dependencies (node built-ins, plus log.mjs, paths.mjs and skillFormat.mjs, which use only
 * built-ins), so the dashboard's generator can import `validateRegistry` straight from the agent package.
 *
 * The shape (every key not listed is an error):
 *   { version: 1, checked: "YYYY-MM-DD", groups: [label…], stacks: [row…], skills: { name: entry },
 *     cautions: [caution…], $comment?: string }
 *   row = {
 *     id          /^[a-z][a-z0-9-]{1,39}$/ — stored as project.framework; NEVER renamed
 *     label       ≤ 40 printable chars (UI and brief)
 *     group       one of `groups`
 *     framework   true: offered under "Built on" and returned by detectFramework
 *     rank        0–100: among framework rows matched AT THE ROOT the highest wins; ties go to file order
 *     tags?       e.g. "client-app" (a caution's anyTag). A caution's anyTag is tested against the
 *                 FRAMEWORK row of the root or of a sub-project — a Next.js app also matches the
 *                 react row, but its framework is nextjs, which ships a server.
 *     tech?       { name, kind: language|framework|tool|database, url: https URL | null } | null
 *     detect      { files?: root-relative names or `*.ext` globs (a glob also matches a folder, for
 *                   `*.xcodeproj`), filesDepth?: 0–4 (match `files` that deep, not only at the root),
 *                   deps?: { ecosystem: [name | "*"] }, requires?: { deps } (the row matches only
 *                   if one of these is also present), special?: "frappe" (the bench / app check) }
 *     aliases?    lowercase tokens for the dashboard's tech / library name matching
 *     skills?     keys of `skills`, in reading order        nearest? read these when skills is empty
 *     skillsIf?   [{ apps: [Frappe app], skills: [key] }] — added after `skills` when the Frappe
 *                 facet lists one of the apps (erpnext-customisation for erpnext / hrms)
 *     sop?        keys into the dashboard's SOP seeds (DASH/src/lib/stacks/sops.ts)
 *     floors?     [{ dep: "eco:name", major | below: integer, min: version, checked, why }] — a
 *                 `major` floor fires when the declared major is equal and the version is below
 *                 `min`; a `below` floor fires when the major is lower (min = the line to move to)
 *     ownsDirs?   folder names this row's host framework owns (flutter: android, ios, …): matches
 *                 found only inside them add no row, skill or sub-project candidate
 *   }
 *   skills[name] = { label, family, group, purpose (≤ 140), aliases? }
 *   caution = { id, when: { all: [row id], anyTag?: [tag] }, text (≤ 300; `{labels}` is the only placeholder) }
 *
 * >>> RULE: a framework id of 2026-12-14 (`LEGACY_IDS`) can never be removed, relabelled or made a
 * non-framework row: projects store the id, and the dashboard shows its label forever.
 * >>> RESTRICTION: every string here reaches the session brief, generated code and the terminal.
 * The validator keeps them to fixed character sets (no control, zero-width or bidirectional
 * characters, no `<`/`>`, no placeholders but `{labels}`, no `.`/`..` path segments in names), so
 * a tampered pull request cannot smuggle markup, escapes or instructions through a row (design
 * T15, T17).
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Fail } from "./log.mjs";
import { PACKAGE_ROOT } from "./paths.mjs";
import { hasInvisible, isIsoDate, todayAnywhere } from "./skillFormat.mjs";

/** The 13 "Built on" values of 2026-12-14, with their labels. A stored project keeps both forever. */
const LEGACY = Object.freeze({
  nextjs: "Next.js", react: "React", "react-native": "React Native", nodejs: "Node.js", rust: "Rust",
  python: "Python", django: "Django", frappe: "Frappe", go: "Go", zig: "Zig", javascript: "JavaScript",
  vanilla: "HTML / CSS / JS", other: "Other",
});
export const LEGACY_IDS = Object.freeze(Object.keys(LEGACY));

/**
 * Ecosystems a row's `detect.deps` may name.
 * >>> WHY `cmake` beyond the design's list: the `qt` row is recognised by `find_package(Qt6)` in a
 * `CMakeLists.txt` (§3.2), and the manifest reader records those names; without an ecosystem for
 * them the row could not say so.
 */
export const DEP_ECOSYSTEMS = Object.freeze(["npm", "pypi", "cargo", "go", "maven", "gradlePlugin", "nuget", "composer", "gem", "pub", "spm", "vcpkg", "conan", "cmake"]);
/** Families mirrored from `~/.claude/skills` by scripts/sync-skills.mjs. */
export const MIRRORED_FAMILIES = Object.freeze(["devops", "programming", "databases"]);
/** Owned families when there is no `skills.manifest.json` yet (its `ownedFamilies[].id` win when it exists). */
export const DEFAULT_OWNED_FAMILIES = Object.freeze(["design", "stacks", "frappe"]);
export const TECH_KINDS = Object.freeze(["language", "framework", "tool", "database"]);
/**
 * Claude Code's built-in (bundled) skills and the names it reserves, as listed on
 * https://code.claude.com/docs/en/skills (checked 2026-12-14), plus the built-ins this session's
 * Claude Code offered that day. A skill this package writes must not take one of these names
 * (design §6.1); a `builtin` entry in the registry must name one. Add new built-ins here.
 */
export const BUILTIN_SKILL_NAMES = Object.freeze([
  "anthropic-skills", "batch", "checkup", "claude-api", "code-review", "dataviz", "debug", "doctor", "fewer-permission-prompts",
  "init", "keybindings-help", "loop", "plugin-authoring", "review", "run", "run-skill-generator", "security-review",
  "session-start-hook", "ship", "ship-local", "simplify", "skill-doctor", "steward", "synced", "update-config", "verify",
  "workflow-authoring",
]);

const CAPS = { stacks: 200, skills: 300, cautions: 20, groups: 20, depsPerEcosystem: 30, files: 20, aliases: 20, rowSkills: 12, sop: 6, floors: 10, ownsDirs: 10, tags: 10, skillsIf: 5 };
const ID = /^[a-z][a-z0-9-]{1,39}$/;
const SKILL_NAME = /^[a-z][a-z0-9-]{1,63}$/;
const ALIAS = /^[a-z0-9][a-z0-9 .+#/-]{0,39}$/;
const KEY = /^[a-z][a-z0-9-]{0,30}$/;                       // tags and SOP keys
const OWNS_DIR = /^[a-z][a-z0-9._-]{0,30}$/;
const APP = /^[a-z][a-z0-9_]{0,39}$/;
const TECH_NAME = /^[A-Za-z0-9.#+][A-Za-z0-9 .+#/-]{0,39}$/;
const DEP_NAME = /^[A-Za-z0-9@_][A-Za-z0-9@._/:+-]{0,213}$/;
const VERSION = /^\d{1,6}(?:\.\d{1,9}){0,3}(?:-[0-9A-Za-z.-]{1,40})?$/;
const SEGMENT = /^[A-Za-z0-9._-]{1,64}$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * A dependency name in its matching form (§3.1): PyPI per PEP 503, NuGet and Composer lowercased,
 * SwiftPM reduced to the package identity (last URL path segment, no `.git`, lowercase), the rest
 * exactly as written. → string, or null for an unknown ecosystem or an empty name.
 */
export function normaliseDep(ecosystem, name) {
  if (typeof name !== "string" || !DEP_ECOSYSTEMS.includes(ecosystem)) return null;
  const n = name.trim();
  if (!n) return null;
  if (n === "*") return n;
  switch (ecosystem) {
    case "pypi": return n.toLowerCase().replace(/[-_.]+/g, "-");
    case "nuget": case "composer": return n.toLowerCase();
    case "spm": {
      // >>> WHY a loop, not `replace(/\/+$/)`: that pattern is quadratic on a long run of "/" that does not end the string
      let url = n.replace(/[?#].*$/, "");
      let end = url.length;
      while (end > 0 && url[end - 1] === "/") end--;
      url = url.slice(0, end);
      const last = url.split(/[/:]/).pop() ?? "";
      return last.replace(/\.git$/i, "").toLowerCase() || null;
    }
    default: return n;
  }
}

/**
 * Does `name` (as found in a manifest) match `pattern` (as written in a row)? The one matching rule
 * the agent and the dashboard both follow: `*` matches any name of the ecosystem; Go matches a
 * module path and anything under it on a `/` boundary; Maven `group:*` matches any artifact of
 * exactly that group; everything else is equality after `normaliseDep`.
 */
export function matchDep(ecosystem, pattern, name) {
  const p = normaliseDep(ecosystem, pattern);
  const n = normaliseDep(ecosystem, name);
  if (p === null || n === null || n === "*") return false;
  if (p === "*") return true;
  if (ecosystem === "go") return n === p || n.startsWith(p + "/");
  if (ecosystem === "maven" && p.endsWith(":*")) {
    const group = p.slice(0, -1);                                    // "org.springframework.boot:"
    return n.startsWith(group) && n.length > group.length && !n.slice(group.length).includes(":");
  }
  return n === p;
}

/**
 * A plain label: 1–max printable characters, no markup, no surrounding spaces, and no control,
 * zero-width, bidirectional-override or private-use character (those can reorder or hide text in a
 * terminal, the brief or generated code).
 */
const textOk = (v, max) => typeof v === "string" && v.length >= 1 && v.length <= max && v.trim() === v && !/[<>]/.test(v) && !hasInvisible(v);

function depNameOk(ecosystem, name) {
  if (typeof name !== "string") return false;
  if (name === "*") return true;
  if (ecosystem === "maven") return /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}:(?:\*|[A-Za-z0-9_][A-Za-z0-9._-]{0,99})$/.test(name) && !name.includes("..");   // group:artifact or group:*
  if (!DEP_NAME.test(name) || normaliseDep(ecosystem, name) === null) return false;
  if (name.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return false;   // no path tricks in a package name
  return !name.includes(":");
}

function fileOk(f) {
  if (typeof f !== "string") return false;
  const parts = f.split("/");
  if (parts.length > 4) return false;
  const last = parts.pop();
  if (parts.some((s) => !SEGMENT.test(s) || s === "." || s === "..")) return false;
  if (/^\*\.[A-Za-z0-9]{1,20}$/.test(last)) return true;
  return SEGMENT.test(last) && last !== "." && last !== ".." && !last.includes("*");
}

/**
 * Check a parsed registry against every rule above.
 * @param {any} json the parsed `stacks/registry.json`
 * @param {{ families?: string[], today?: string }} [opts] `families`: the OWNED family ids (from
 *   `skills.manifest.json`); `builtin` and the mirrored families are always allowed. `today`: `YYYY-MM-DD`.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateRegistry(json, opts = {}) {
  const families = Array.isArray(opts?.families) ? opts.families : DEFAULT_OWNED_FAMILIES;
  const today = opts?.today ?? todayAnywhere();
  const errors = [];
  const err = (where, msg) => { if (errors.length < 200) errors.push(`${where}: ${msg}`); };
  if (!isObj(json)) return { ok: false, errors: ["registry: must be a JSON object"] };
  const allowedFamilies = new Set(["builtin", ...MIRRORED_FAMILIES, ...families]);
  const ownedFamilies = new Set(families);

  const unknownKeys = (obj, allowed, where) => {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) err(where, `unknown key ${JSON.stringify(k)}`);
  };
  const list = (v, where, max, each) => {
    if (!Array.isArray(v)) { err(where, "must be a list"); return []; }
    if (v.length > max) err(where, `has ${v.length} entries (at most ${max})`);
    const seen = new Set();
    for (const x of v) {
      if (typeof x === "string" && seen.has(x)) err(where, `${JSON.stringify(x)} is listed twice`);
      seen.add(x);
      each?.(x);
    }
    return v;
  };
  const dateOk = (v, where) => {
    if (!isIsoDate(v)) err(where, "must be a date written YYYY-MM-DD");
    else if (v > today) err(where, `${v} is in the future`);
  };

  unknownKeys(json, ["$comment", "version", "checked", "groups", "stacks", "skills", "cautions"], "registry");
  if (json.$comment !== undefined && !textOk(json.$comment, 1000)) err("$comment", "must be 1–1,000 printable characters");
  if (json.version !== 1) err("version", "must be 1");
  dateOk(json.checked, "checked");

  const groups = new Set(list(json.groups, "groups", CAPS.groups, (g) => { if (!textOk(g, 40)) err("groups", `${JSON.stringify(g)} is not a label of 1–40 printable characters`); }));

  // ---- skills ----
  const skills = isObj(json.skills) ? json.skills : (err("skills", "must be an object of name → entry"), {});
  const skillNames = Object.keys(skills);
  if (skillNames.length > CAPS.skills) err("skills", `has ${skillNames.length} entries (at most ${CAPS.skills})`);
  for (const name of skillNames) {
    const s = skills[name];
    const where = `skills.${name}`;
    if (!SKILL_NAME.test(name)) err(where, "a skill name is lowercase letters, digits and hyphens, 2–64 characters, starting with a letter");
    if (!isObj(s)) { err(where, "must be an object"); continue; }
    unknownKeys(s, ["label", "family", "group", "purpose", "aliases"], where);
    if (!textOk(s.label, 40)) err(where, "label must be 1–40 printable characters");
    if (!textOk(s.group, 40)) err(where, "group must be 1–40 printable characters");
    if (!textOk(s.purpose, 140)) err(where, "purpose must be 1–140 printable characters");
    if (!allowedFamilies.has(s.family)) err(where, `family ${JSON.stringify(s.family)} is not builtin, a mirrored family (${MIRRORED_FAMILIES.join(", ")}) or an owned family in skills.manifest.json (${[...families].join(", ")})`);
    if (ownedFamilies.has(s.family)) {
      // the Agent Skills naming rules for a skill this package writes (design §6.1)
      if (/-(?:devops|rust-lang|zig-lang)$/.test(name)) err(where, "an owned skill name must not end in -devops, -rust-lang or -zig-lang (those suffixes belong to mirrored families)");
      if (/claude|anthropic/.test(name)) err(where, "an owned skill name must not contain the reserved words \"claude\" or \"anthropic\"");
      if (BUILTIN_SKILL_NAMES.includes(name)) err(where, `an owned skill name must not equal Claude Code's built-in skill /${name}`);
    }
    if (s.family === "builtin" && !BUILTIN_SKILL_NAMES.includes(name)) err(where, `family "builtin" names a Claude Code built-in skill, and /${name} is not one (BUILTIN_SKILL_NAMES lists them)`);
    if (s.aliases !== undefined) list(s.aliases, `${where}.aliases`, CAPS.aliases, (a) => { if (typeof a !== "string" || !ALIAS.test(a)) err(`${where}.aliases`, `${JSON.stringify(a)} is not a lowercase alias`); });
  }
  const skillRef = (where) => (n) => { if (!Object.hasOwn(skills, n)) err(where, `${JSON.stringify(n)} is not a key of skills`); };

  // ---- stacks ----
  const rows = list(json.stacks, "stacks", CAPS.stacks);
  const ids = new Set();
  rows.forEach((r, i) => {
    const where = `stacks[${i}]${isObj(r) && typeof r.id === "string" ? ` (${r.id})` : ""}`;
    if (!isObj(r)) { err(where, "must be an object"); return; }
    unknownKeys(r, ["id", "label", "group", "framework", "rank", "tags", "tech", "detect", "aliases", "skills", "nearest", "skillsIf", "sop", "floors", "ownsDirs"], where);
    if (typeof r.id !== "string" || !ID.test(r.id)) err(where, "id must match /^[a-z][a-z0-9-]{1,39}$/");
    else if (ids.has(r.id)) err(where, "id is used twice");
    else ids.add(r.id);
    if (!textOk(r.label, 40)) err(where, "label must be 1–40 printable characters");
    if (!groups.has(r.group)) err(where, `group ${JSON.stringify(r.group)} is not one of groups`);
    if (typeof r.framework !== "boolean") err(where, "framework must be true or false");
    if (!Number.isInteger(r.rank) || r.rank < 0 || r.rank > 100) err(where, "rank must be a whole number from 0 to 100");
    if (r.tags !== undefined) list(r.tags, `${where}.tags`, CAPS.tags, (t) => { if (typeof t !== "string" || !KEY.test(t)) err(`${where}.tags`, `${JSON.stringify(t)} is not a tag`); });
    if (r.tech !== undefined && r.tech !== null) {
      if (!isObj(r.tech)) err(`${where}.tech`, "must be an object or null");
      else {
        unknownKeys(r.tech, ["name", "kind", "url"], `${where}.tech`);
        if (typeof r.tech.name !== "string" || !TECH_NAME.test(r.tech.name)) err(`${where}.tech`, "name must be 1–40 characters of letters, digits, space and . + # / -");
        if (!TECH_KINDS.includes(r.tech.kind)) err(`${where}.tech`, `kind must be one of ${TECH_KINDS.join(", ")}`);
        if (r.tech.url !== null && !(typeof r.tech.url === "string" && r.tech.url.length <= 200 && /^https:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9._~/#-]*)?$/.test(r.tech.url))) err(`${where}.tech`, "url must be an https:// URL of at most 200 characters, or null");
      }
    }
    // detect
    const d = r.detect;
    if (!isObj(d)) err(`${where}.detect`, "must be an object (use {} for a row that is only chosen by hand)");
    else {
      unknownKeys(d, ["files", "filesDepth", "deps", "requires", "special"], `${where}.detect`);
      if (d.files !== undefined) list(d.files, `${where}.detect.files`, CAPS.files, (f) => { if (!fileOk(f)) err(`${where}.detect.files`, `${JSON.stringify(f)} is not a root-relative name (up to 3 folders) or a *.ext glob`); });
      if (d.filesDepth !== undefined && !(Number.isInteger(d.filesDepth) && d.filesDepth >= 0 && d.filesDepth <= 4)) err(`${where}.detect.filesDepth`, "must be a whole number from 0 to 4");
      const depsOk = (deps, w) => {
        if (!isObj(deps)) { err(w, "must be an object of ecosystem → names"); return; }
        for (const [eco, names] of Object.entries(deps)) {
          if (!DEP_ECOSYSTEMS.includes(eco)) { err(w, `unknown ecosystem ${JSON.stringify(eco)} (allowed: ${DEP_ECOSYSTEMS.join(", ")})`); continue; }
          list(names, `${w}.${eco}`, CAPS.depsPerEcosystem, (n) => { if (!depNameOk(eco, n)) err(`${w}.${eco}`, `${JSON.stringify(n)} is not a ${eco} name`); });
          if (Array.isArray(names) && names.includes("*") && names.length > 1) err(`${w}.${eco}`, "\"*\" (any name) stands alone");
        }
      };
      if (d.deps !== undefined) depsOk(d.deps, `${where}.detect.deps`);
      if (d.requires !== undefined && d.requires !== null) {
        if (!isObj(d.requires)) err(`${where}.detect.requires`, "must be { deps } or null");
        else { unknownKeys(d.requires, ["deps"], `${where}.detect.requires`); depsOk(d.requires.deps, `${where}.detect.requires.deps`); }
      }
      if (d.special !== undefined && d.special !== null && d.special !== "frappe") err(`${where}.detect.special`, "must be \"frappe\" or null");
    }
    if (r.aliases !== undefined) list(r.aliases, `${where}.aliases`, CAPS.aliases, (a) => { if (typeof a !== "string" || !ALIAS.test(a)) err(`${where}.aliases`, `${JSON.stringify(a)} is not a lowercase alias (letters, digits, space and . + # / -, at most 40)`); });
    if (r.skills !== undefined) list(r.skills, `${where}.skills`, CAPS.rowSkills, skillRef(`${where}.skills`));
    if (r.nearest !== undefined) list(r.nearest, `${where}.nearest`, CAPS.rowSkills, skillRef(`${where}.nearest`));
    if (r.skillsIf !== undefined) list(r.skillsIf, `${where}.skillsIf`, CAPS.skillsIf, (c) => {
      if (!isObj(c)) { err(`${where}.skillsIf`, "each entry is { apps, skills }"); return; }
      unknownKeys(c, ["apps", "skills"], `${where}.skillsIf`);
      if (!Array.isArray(c.apps) || !c.apps.length) err(`${where}.skillsIf`, "apps must name at least one Frappe app");
      list(c.apps ?? [], `${where}.skillsIf.apps`, 10, (a) => { if (typeof a !== "string" || !APP.test(a)) err(`${where}.skillsIf.apps`, `${JSON.stringify(a)} is not a Frappe app name`); });
      if (!Array.isArray(c.skills) || !c.skills.length) err(`${where}.skillsIf`, "skills must name at least one skill");
      list(c.skills ?? [], `${where}.skillsIf.skills`, 6, skillRef(`${where}.skillsIf.skills`));
    });
    if (r.sop !== undefined) list(r.sop, `${where}.sop`, CAPS.sop, (k) => { if (typeof k !== "string" || !KEY.test(k)) err(`${where}.sop`, `${JSON.stringify(k)} is not an SOP key`); });
    if (r.floors !== undefined) list(r.floors, `${where}.floors`, CAPS.floors, (f) => {
      const w = `${where}.floors`;
      if (!isObj(f)) { err(w, "each floor is an object"); return; }
      unknownKeys(f, ["dep", "major", "below", "min", "checked", "why"], w);
      const colon = typeof f.dep === "string" ? f.dep.indexOf(":") : -1;
      const eco = colon > 0 ? f.dep.slice(0, colon) : "";
      if (!DEP_ECOSYSTEMS.includes(eco) || !depNameOk(eco, f.dep.slice(colon + 1)) || f.dep.endsWith("*")) err(w, `dep ${JSON.stringify(f.dep)} must be "<ecosystem>:<name>" (one package, no "*")`);
      const hasMajor = f.major !== undefined, hasBelow = f.below !== undefined;
      if (hasMajor === hasBelow) err(w, "a floor has exactly one of major or below");
      for (const k of ["major", "below"]) if (f[k] !== undefined && !(Number.isInteger(f[k]) && f[k] >= 0 && f[k] <= 9999)) err(w, `${k} must be a whole number`);
      if (typeof f.min !== "string" || !VERSION.test(f.min)) err(w, `min ${JSON.stringify(f.min)} is not a version`);
      else if (hasMajor && Number.isInteger(f.major) && Number(f.min.split(".")[0]) !== f.major) err(w, `min ${f.min} is not on major ${f.major}`);
      else if (hasBelow && Number.isInteger(f.below) && Number(f.min.split(".")[0]) < f.below) err(w, `min ${f.min} must be on a major of at least ${f.below} (the line to move to)`);
      dateOk(f.checked, `${w}.checked`);
      if (!textOk(f.why, 300)) err(w, "why must be 1–300 printable characters");
    });
    if (r.ownsDirs !== undefined) list(r.ownsDirs, `${where}.ownsDirs`, CAPS.ownsDirs, (o) => {
      if (typeof o !== "string" || !OWNS_DIR.test(o) || o.includes("..")) err(`${where}.ownsDirs`, `${JSON.stringify(o)} is not a plain folder name`);
    });
  });

  // ---- legacy ids ----
  for (const id of LEGACY_IDS) {
    const row = rows.find((r) => isObj(r) && r.id === id);
    if (!row) err("stacks", `the framework value "${id}" can never be removed (projects store it)`);
    else {
      if (row.framework !== true) err(`stacks (${id})`, "a framework value of 2026-12-14 must stay framework: true");
      if (row.label !== LEGACY[id]) err(`stacks (${id})`, `the label of a framework value of 2026-12-14 stays ${JSON.stringify(LEGACY[id])}`);
    }
  }

  // ---- cautions ----
  const tags = new Set(rows.flatMap((r) => (isObj(r) && Array.isArray(r.tags) ? r.tags : [])));
  const cautionIds = new Set();
  list(json.cautions, "cautions", CAPS.cautions, (c) => {
    const where = `cautions${isObj(c) && typeof c.id === "string" ? ` (${c.id})` : ""}`;
    if (!isObj(c)) { err(where, "each caution is an object"); return; }
    unknownKeys(c, ["id", "when", "text"], where);
    if (typeof c.id !== "string" || !ID.test(c.id)) err(where, "id must match /^[a-z][a-z0-9-]{1,39}$/");
    else if (cautionIds.has(c.id)) err(where, "id is used twice");
    else cautionIds.add(c.id);
    if (!isObj(c.when)) err(where, "when must be { all, anyTag? }");
    else {
      unknownKeys(c.when, ["all", "anyTag"], `${where}.when`);
      if (!Array.isArray(c.when.all) || !c.when.all.length) err(`${where}.when`, "all must name at least one stack id");
      list(c.when.all ?? [], `${where}.when.all`, 5, (id) => { if (!ids.has(id)) err(`${where}.when.all`, `${JSON.stringify(id)} is not a stack id`); });
      if (c.when.anyTag !== undefined) list(c.when.anyTag, `${where}.when.anyTag`, CAPS.tags, (t) => { if (!tags.has(t)) err(`${where}.when.anyTag`, `${JSON.stringify(t)} is not a tag any row carries`); });
    }
    if (!textOk(c.text, 300)) err(where, "text must be 1–300 printable characters");
    else if (/[{}]/.test(c.text.replaceAll("{labels}", ""))) err(where, "text may use no placeholder but {labels}");
  });

  return { ok: errors.length === 0, errors };
}

/** Owned family ids from `<root>/skills.manifest.json` (deploy.md §6.2), or the defaults when it is absent. */
function ownedFamilies(root) {
  let text;
  try { text = readFileSync(path.join(root, "skills.manifest.json"), "utf8"); } catch { return [...DEFAULT_OWNED_FAMILIES]; }
  let m;
  try { m = JSON.parse(text); } catch { throw new Fail("skills.manifest.json is not valid JSON.", { fix: "Fix the file; the stack registry reads its ownedFamilies." }); }
  // `builtin` and the mirrored families are never owned: listing one would put the owned-name rules on skills nobody here writes
  const ids = Array.isArray(m?.ownedFamilies)
    ? m.ownedFamilies.map((f) => f?.id).filter((id) => typeof id === "string" && /^[a-z][a-z0-9-]{0,30}$/.test(id) && id !== "builtin" && !MIRRORED_FAMILIES.includes(id))
    : [];
  return ids.length ? ids : [...DEFAULT_OWNED_FAMILIES];
}

const deepFreeze = (v) => {
  if (v && typeof v === "object" && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); }
  return v;
};

/** Every optional row field filled in, so callers never write `?? []`. */
function withDefaults(json) {
  return {
    ...json,
    stacks: json.stacks.map((r) => ({
      tags: [], tech: null, aliases: [], skills: [], nearest: [], skillsIf: [], sop: [], floors: [], ownsDirs: [],
      ...r,
      detect: { files: [], filesDepth: 0, deps: {}, requires: null, special: null, ...r.detect },
    })),
    skills: Object.fromEntries(Object.entries(json.skills).map(([k, s]) => [k, { aliases: [], ...s }])),
  };
}

const cache = new Map();
const MAX_REGISTRY_BYTES = 1024 * 1024;

/**
 * Read `<root>/stacks/registry.json` once per root, validate it, fill in the optional fields and
 * return it deep-frozen. Throws `Fail` listing the problems when it does not validate.
 * >>> WHY throw instead of returning a partial table: a half-read registry would quietly route
 * Claude to the wrong skill or drop a security caution. A broken registry is a build error.
 */
export function loadRegistry(root = PACKAGE_ROOT) {
  const key = path.resolve(root);
  if (cache.has(key)) return cache.get(key);
  const file = path.join(key, "stacks", "registry.json");
  let text;
  try {
    const st = statSync(file);
    // a device or FIFO reports size 0 and never ends: only a regular file is read
    if (!st.isFile()) throw new Fail(`${file} is not a regular file.`, { fix: "Restore stacks/registry.json from git." });
    if (st.size > MAX_REGISTRY_BYTES) throw new Fail(`${file} is larger than 1 MB.`, { fix: "The registry is a table of rows; something is wrong with this file." });
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (e instanceof Fail) throw e;
    throw new Fail(`No stack registry at ${file}.`, { fix: "Reinstall the-phd-engineer, or restore stacks/registry.json from git." });
  }
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Fail(`${file} is not valid JSON: ${e.message}`, { fix: "Fix the JSON; `node --test test/stacks-registry.test.mjs` checks it." }); }
  const { ok, errors } = validateRegistry(json, { families: ownedFamilies(key) });
  if (!ok) {
    const shown = errors.slice(0, 20).map((e) => `  - ${e}`).join("\n");
    throw new Fail(`${file} does not validate (${errors.length} problem${errors.length === 1 ? "" : "s"}):\n${shown}`, { fix: "Fix the rows named above; `node --test test/stacks-registry.test.mjs` lists every rule." });
  }
  const reg = deepFreeze(withDefaults(json));
  cache.set(key, reg);
  return reg;
}
