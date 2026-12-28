/**
 * Tech-stack and library detection — which languages, frameworks and databases a project uses,
 * and every dependency WITH its version (the substrate for the dashboard's per-library
 * cheatsheets).
 *
 * >>> WHY this file holds almost no names any more: what "Next.js" is, which package means it
 * and where its home page is are rows of `stacks/registry.json`. `lib/stacks.mjs` reads the
 * project against that table once; this module turns the answer into the two lists the index
 * stores. A stack added to the registry shows up in both with no change here. The few names left
 * below are tech that is not a stack (Docker, Express, the Rust crates `rust.mjs` reports).
 *
 * >>> RESTRICTION (what a "version" may be): a dependency spec can be a URL with a credential in
 * it — `"git+https://ghp_…@github.com/acme/lib.git#v1"` is a common way to pull a private
 * package. Only a version-shaped value is sent; any spec that names a LOCATION is reported by its
 * kind (`git`, `url`, `path`, `workspace`). The manifest readers do that (lib/index/manifests.mjs).
 * >>> RESTRICTION (links to a library's page): built from the package NAME and a fixed address
 * per ecosystem, never from anything else the manifest says. A name that is not shaped like a
 * package name of its ecosystem gets no link (`libraryUrl`), and neither does a dependency that
 * is fetched from somewhere other than the ecosystem's registry (`ELSEWHERE`).
 * >>> RESTRICTION (links on disk): a manifest is read by name only when it is a regular file in the
 * project folder, or a link to a file of the same kind that git tracks (lib/safeFiles.mjs), so
 * `requirements.txt -> ~/.env` and `requirements.txt -> .env` (git-ignored, in the checkout) send nothing.
 */
import { statSync } from "node:fs";
import path from "node:path";
import { printable } from "../log.mjs";
import { detectStacks } from "../stacks.mjs";
import { loadRegistry, matchDep } from "../stacksRegistry.mjs";
import { isBenchOrApp } from "./frappe.mjs";
import { cleanVer, depVersion } from "./manifests.mjs";

/** What the server keeps (`src/lib/projectIndex.ts` clamps to the same numbers), so more is never sent. */
export const MAX_LIBRARIES = 600;
export const MAX_TECH = 80;
const MAX_NAME = 160;     // characters of a library name
const MAX_SOURCE = 80;    // characters of the manifest path shown next to it
const MAX_URL = 300;

/** Tech that is not a row of the stack table. A name the registry also has is taken from the registry. */
const OTHER_TECH = {
  "Express": { url: "https://github.com/expressjs/express", kind: "framework" },
  "Docker": { url: "https://github.com/moby/moby", kind: "tool" },
  "SQLite": { url: "https://www.sqlite.org", kind: "database" },
  // Rust ecosystem — named from a workspace's Cargo dependencies (CRATE_TECH below).
  "Tokio": { url: "https://github.com/tokio-rs/tokio", kind: "framework" },
  "Axum": { url: "https://github.com/tokio-rs/axum", kind: "framework" },
  "Actix Web": { url: "https://github.com/actix/actix-web", kind: "framework" },
  "Rocket": { url: "https://github.com/rwf2/Rocket", kind: "framework" },
  "Bevy": { url: "https://github.com/bevyengine/bevy", kind: "framework" },
  "Leptos": { url: "https://github.com/leptos-rs/leptos", kind: "framework" },
  "Yew": { url: "https://github.com/yewstack/yew", kind: "framework" },
  "Tonic": { url: "https://github.com/hyperium/tonic", kind: "framework" },
};
/** A declared dependency (`ecosystem:name`, as lib/stacks.mjs keys it) → a tech from OTHER_TECH. */
const DEP_TECH = { "npm:express": "Express" };
/** Cargo dependency → the tech it implies. */
export const CRATE_TECH = {
  tokio: "Tokio", axum: "Axum", "actix-web": "Actix Web", rocket: "Rocket", tauri: "Tauri",
  bevy: "Bevy", leptos: "Leptos", yew: "Yew", tonic: "Tonic",
  "tokio-postgres": "PostgreSQL", postgres: "PostgreSQL", rusqlite: "SQLite", mongodb: "MongoDB",
};
/** npm packages that are a framework or a tool but not a stack of their own. */
const OTHER_FRAMEWORK_NPM = new Set(["solid-js", "preact", "@remix-run/react"]);
/**
 * The words a reader reports in place of a version when the dependency comes from a location.
 * >>> WHY these get no link: a private package pulled from git or a company server can share its
 * name with an unrelated public one. A link to the registry page of that name would show, and
 * vouch for, code the project does not use.
 */
const ELSEWHERE = new Set(["git", "url", "path", "workspace", "sdk"]);
const KNOWN_TOOL = new Set(["typescript", "eslint", "prettier", "vite", "webpack", "rollup", "esbuild", "jest", "vitest", "playwright", "tsx", "@types/node"]);

/*
 * `cleanVer` and `depVersion` live with the other manifest readers now (lib/index/manifests.mjs),
 * so every ecosystem reports a version by one rule. They are re-exported here because this is
 * where their callers and tests have always imported them from.
 */
export { cleanVer, depVersion };

const own = (obj, key) => (Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

/* ---------- what the registry says, worked out once per loaded registry ---------- */

const derived = new WeakMap();
/**
 * → `{ tech, frameworkDeps }`: every row's tech by name (over OTHER_TECH), and per ecosystem the
 * dependency patterns of the rows that are a framework. The old hand-written `TECH`, `DEP_MAP` and
 * `KNOWN_FRAMEWORK` tables are these two, read from the table instead of typed twice.
 */
function fromRegistry(reg = loadRegistry()) {
  let d = derived.get(reg);
  if (d) return d;
  const tech = { ...OTHER_TECH };
  const frameworkDeps = new Map();
  for (const row of reg.stacks) {
    if (row.tech) tech[row.tech.name] = { url: row.tech.url ?? null, kind: row.tech.kind };
    if (!row.framework && row.tech?.kind !== "framework") continue;
    for (const [eco, patterns] of Object.entries(row.detect.deps)) {
      if (!frameworkDeps.has(eco)) frameworkDeps.set(eco, []);
      for (const p of patterns) if (p !== "*") frameworkDeps.get(eco).push(p);   // "any dependency at all" names no framework
    }
  }
  d = { tech, frameworkDeps };
  derived.set(reg, d);
  return d;
}

/**
 * One reading of the project for both lists. The index calls this once and hands the result to
 * `detectTech` and `detectLibraries`, so no manifest is read twice.
 * @param {string[]} [manifests] the walk's list (`walkProject(...).manifests`). Without one, only
 *   the project folder's own manifests and marker files are looked at, as these functions always did.
 */
export function readStacks(root, manifests) {
  return detectStacks(root, { manifests: Array.isArray(manifests) ? manifests : [], special: { frappe: isBenchOrApp } });
}

/**
 * @param {string[]} extra names detected elsewhere (e.g. "Rust" and "Tokio" for a Cargo workspace);
 *   a name neither the registry nor OTHER_TECH knows is dropped.
 * @param {string[]} [manifests] see `readStacks`
 * @param {object} [stacks] a `readStacks` result to reuse
 * @returns {Promise<{ name: string, url: string | null, kind: string }[]>} at most MAX_TECH
 */
export async function detectTech(root, extra = [], manifests = undefined, stacks = null) {
  const r = stacks ?? await readStacks(root, manifests);
  const { tech } = fromRegistry();
  const out = [];
  const push = (name, url, kind) => { if (out.length < MAX_TECH && !out.some((t) => t.name === name)) out.push({ name, url: url ?? null, kind }); };
  const add = (name) => { const t = typeof name === "string" ? own(tech, name) : undefined; if (t) push(name, t.url, t.kind); };
  for (const t of r.tech) push(t.name, t.url, t.kind);                       // the stacks found, the framework first
  for (const [dep, name] of Object.entries(DEP_TECH)) if (r.deps.has(dep)) add(name);
  if (isFile(path.join(root, "Dockerfile"))) add("Docker");
  for (const name of Array.isArray(extra) ? extra : []) add(name);
  return out;
}

/* ---------- libraries ---------- */

/** An https link with no user part, query or fragment and at most 300 characters, or null. The server clamps the same way. */
export function cleanUrl(v) {
  if (typeof v !== "string" || v.length > MAX_URL) return null;
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "") return null;
  const out = `${u.origin}${u.pathname}`;
  return out.length <= MAX_URL ? out : null;
}

/**
 * Where each ecosystem shows a package: a fixed address, and the shape a name must have to be put
 * into it. SwiftPM, vcpkg, Conan, CMake and Gradle plugins have no entry: no link. (The URL a
 * `Package.swift` names is never used — it can carry a token.)
 */
const LINKS = {
  npm: { before: "https://www.npmjs.com/package/", after: "", shape: /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*$/ },
  pypi: { before: "https://pypi.org/project/", after: "/", shape: /^[A-Za-z0-9][A-Za-z0-9._-]*$/ },
  go: { before: "https://pkg.go.dev/", after: "", shape: /^[A-Za-z0-9][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9._~-]+)*$/ },
  maven: { before: "https://central.sonatype.com/artifact/", after: "", shape: /^[A-Za-z0-9_][A-Za-z0-9._-]*:[A-Za-z0-9_][A-Za-z0-9._-]*$/ },
  nuget: { before: "https://www.nuget.org/packages/", after: "", shape: /^[A-Za-z0-9_][A-Za-z0-9._-]*$/ },
  composer: { before: "https://packagist.org/packages/", after: "", shape: /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/ },
  gem: { before: "https://rubygems.org/gems/", after: "", shape: /^[A-Za-z0-9][A-Za-z0-9._-]*$/ },
  pub: { before: "https://pub.dev/packages/", after: "", shape: /^[A-Za-z0-9_]+$/ },
};

/**
 * The page of a package on its ecosystem's own site, or null.
 * >>> RULE: the name must have the ecosystem's shape, and the finished address must come back from
 * the URL parser exactly as it was built. A name with `..`, `?`, `#`, `%`, `@host` or a space in
 * it would be read differently by a browser than it was written, so it gets no link at all.
 */
export function libraryUrl(ecosystem, name) {
  const link = typeof ecosystem === "string" ? own(LINKS, ecosystem) : undefined;
  if (!link || typeof name !== "string" || name.length === 0 || name.length > 200 || !link.shape.test(name)) return null;
  if (name.split(/[/:]/).some((seg) => seg === "." || seg === "..")) return null;
  const built = `${link.before}${ecosystem === "maven" ? name.replace(":", "/") : name}${link.after}`;
  return cleanUrl(built) === built ? built : null;
}

function kindOf(ecosystem, name, frameworkDeps) {
  if (ecosystem === "gradlePlugin") return "plugin";
  if ((frameworkDeps.get(ecosystem) ?? []).some((p) => matchDep(ecosystem, p, name))) return "framework";
  if (ecosystem === "npm") return OTHER_FRAMEWORK_NPM.has(name) ? "framework" : KNOWN_TOOL.has(name) ? "tool" : "library";
  return "library";
}

const depthOf = (source) => source.split("/").length - 1;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/**
 * A manifest's path as it is shown: whole when it fits, else `.../` and as many of its last
 * folders as fit, so two long paths that end differently still read differently.
 */
function shownSource(rel) {
  const clean = printable(rel);
  if (clean.length <= MAX_SOURCE) return clean;
  const parts = clean.split("/");
  let tail = parts.pop().slice(-(MAX_SOURCE - 4));
  while (parts.length && tail.length + 1 + parts[parts.length - 1].length <= MAX_SOURCE - 4) tail = `${parts.pop()}/${tail}`;
  return `.../${tail}`;
}

/**
 * @param {object[]} cargoLibs libraries already read from the Cargo workspace (lib/index/rust.mjs)
 * @param {string[]} [manifests] see `readStacks`
 * @param {object} [stacks] a `readStacks` result to reuse
 * @param {{ libraries?: number }} [found] gets how many there are, with those that have no room
 * @returns {Promise<{ name: string, version: string, kind: string, url: string | null, source: string, dev: boolean }[]>}
 *   at most MAX_LIBRARIES: the project folder's manifests first, then one folder down, and so on;
 *   within a depth what ships before what is only for development, then by name. `source` is the
 *   manifest's path in the project.
 */
export async function detectLibraries(root, cargoLibs = [], manifests = undefined, stacks = null, found = {}) {
  const r = stacks ?? await readStacks(root, manifests);
  const { frameworkDeps } = fromRegistry();
  const libs = [];
  const seen = new Set();
  /* one entry per name and manifest. The manifest is told by its real path: two long paths can be shown alike. */
  const push = (lib, realSource) => {
    const k = `${lib.name}|${realSource}`;
    if (lib.name && !seen.has(k)) { seen.add(k); libs.push({ lib, depth: depthOf(realSource) }); }
  };
  for (const d of r.declared) {
    /* >>> WHY Cargo is skipped: rust.mjs reads the whole workspace (inherited versions, path and git
       dependencies, every member crate) and hands its list in; a second, flatter reading would double it. */
    if (d.ecosystem === "cargo") continue;
    const name = printable(d.name).trim().slice(0, MAX_NAME);
    /* >>> RULE: the link is for the name that is shown. A name that had to be cleaned or cut gets none. */
    const url = name === d.name && !ELSEWHERE.has(d.version) ? libraryUrl(d.ecosystem, name) : null;
    push({ name, version: d.version, kind: kindOf(d.ecosystem, name, frameworkDeps), url, source: shownSource(d.source), dev: d.dev === true }, d.source);
  }
  for (const l of Array.isArray(cargoLibs) ? cargoLibs : []) push({ name: l.name, version: l.version, kind: l.kind, url: l.url, source: "Cargo.toml", dev: l.dev === true }, "Cargo.toml");
  found.libraries = libs.length;
  return libs
    .sort((a, b) => a.depth - b.depth || (a.lib.dev === b.lib.dev ? 0 : a.lib.dev ? 1 : -1) || byText(a.lib.name, b.lib.name) || byText(a.lib.source, b.lib.source))
    .slice(0, MAX_LIBRARIES)
    .map((e) => e.lib);
}
