/**
 * Rust awareness: read a project's Cargo manifests into (1) the `RustFacet` the dashboard's Rust
 * tab shows, (2) the crates-and-modules feature list, (3) the libraries (with versions) for the
 * index, and (4) the crate map the dependency graph resolves `use` paths with.
 *
 * What is understood (all from `Cargo.toml`, read with lib/index/toml.mjs — `cargo` is never run,
 * so this works on a machine without a Rust toolchain and never triggers a build or a download):
 *   · `[workspace]` members (globs) / exclude, plus path dependencies inside the workspace folder,
 *     which Cargo also treats as members; several independent manifests in one repo (a Tauri app's
 *     `src-tauri/`, a `fuzz/` crate) are each picked up as their own root;
 *   · per crate: name, version, edition, `rust-version`, kinds (bin / lib / proc-macro / cdylib …),
 *     `[features]`, binaries (`[[bin]]`, `src/main.rs`, `src/bin/*`), dependencies in every form
 *     (`"1.0"`, `{ version }`, `{ path }`, `{ git }`, `{ workspace = true }`, `package = "…"` renames,
 *     `[target.'cfg(…)'.dependencies]`);
 *   · `{ workspace = true }` inheritance for version / edition / rust-version / dependencies;
 *   · the toolchain channel from `rust-toolchain.toml` or the legacy one-line `rust-toolchain`.
 *
 * >>> RESTRICTION: only manifests the walk FOUND are considered, and the walk never enters
 * `target/` (lib/index/walk.mjs IGNORE) — otherwise every vendored crate under
 * `target/package/…` would be reported as part of the project.
 *
 * >>> RULE: a manifest that does not parse is skipped, never fatal. Half a facet from the crates
 * that DO parse is more useful to the dashboard than an index run that died.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { readOwnFile } from "../safeFiles.mjs";
import { tryParseToml } from "./toml.mjs";
import { CRATE_TECH, cleanVer } from "./tech.mjs";
import { tagOf } from "./features.mjs";

const isTable = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const posix = (p) => p.split(path.sep).join("/");
const ident = (name) => name.replace(/-/g, "_");
const KIND_ORDER = ["bin", "lib", "proc-macro", "cdylib", "staticlib", "rlib", "dylib"];
const FRAMEWORK_CRATES = new Set(["tokio", "axum", "actix-web", "rocket", "tauri", "bevy", "leptos", "yew", "tonic"]);
const MAX_CRATES = 300;

/** `crates/*`, `apps/**`, `tools/x?z`, `[ab]c` → a RegExp over workspace-relative folder paths. */
export function memberPattern(glob) {
  const g = String(glob).replace(/^\.\//, "").replace(/\/+$/, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      i++;
      if (g[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const end = g.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else { re += "[" + g.slice(i + 1, end).replace(/\\/g, "\\\\") + "]"; i = end; }
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
}

/** A value that may be written plainly or inherited with `{ workspace = true }`. */
function inherited(value, fromWorkspace) {
  if (isTable(value) && value.workspace === true) return str(fromWorkspace);
  return typeof value === "number" ? String(value) : str(value);
}

/** Every dependency table of a manifest, tagged normal / dev / build (target-specific ones included). */
function depTables(doc) {
  const out = [];
  const three = (t) => {
    if (!isTable(t)) return;
    out.push(["normal", t.dependencies], ["dev", t["dev-dependencies"] ?? t.dev_dependencies], ["build", t["build-dependencies"] ?? t.build_dependencies]);
  };
  three(doc);
  for (const t of Object.values(isTable(doc.target) ? doc.target : {})) three(t);
  return out.filter(([, t]) => isTable(t));
}

/**
 * One dependency entry → `{ key, name, version, pathAbs, git }`.
 * `key` is what the code calls it; `name` is the real package (`package = "…"` renames).
 */
function depSpec(key, raw, baseDirAbs, wsDeps, wsDirAbs) {
  let spec = raw, dir = baseDirAbs;
  if (isTable(raw) && raw.workspace === true) {
    // `{ workspace = true }` — the real spec is `[workspace.dependencies].<key>`, with paths relative to the workspace root.
    const base = wsDeps && Object.prototype.hasOwnProperty.call(wsDeps, key) ? wsDeps[key] : null;
    spec = typeof base === "string" ? { version: base } : isTable(base) ? base : {};
    dir = wsDirAbs ?? baseDirAbs;
  } else if (typeof raw === "string") spec = { version: raw };
  else if (!isTable(raw)) spec = {};
  const rel = str(spec.path);
  return {
    key,
    name: str(spec.package) ?? key,
    version: str(spec.version),
    pathAbs: rel ? path.resolve(dir, rel) : null,
    git: str(spec.git),
  };
}

function loadManifests(rootAbs, manifestRels) {
  const out = [];
  for (const rel of manifestRels) {
    let doc = null;
    try { doc = tryParseToml(readFileSync(path.join(rootAbs, rel), "utf8")); } catch { doc = null; }
    if (!doc) continue;
    const dir = posix(path.posix.dirname(posix(rel)));
    out.push({ rel, dir: dir === "." ? "" : dir, abs: path.join(rootAbs, path.dirname(rel)), doc });
  }
  // shallowest first, so an outer workspace claims its members before an inner manifest could
  return out.sort((a, b) => a.dir.split("/").filter(Boolean).length - b.dir.split("/").filter(Boolean).length || a.dir.localeCompare(b.dir));
}

/** Which manifests belong to which workspace root. Returns `[{ root, members: manifest[] }]`. */
function groupWorkspaces(manifests) {
  const byAbs = new Map(manifests.map((m) => [m.abs, m]));
  const claimed = new Set();
  const groups = [];
  const relTo = (ws, m) => posix(path.relative(ws.abs, m.abs));

  for (const ws of manifests) {
    if (!isTable(ws.doc.workspace) || claimed.has(ws)) continue;
    const w = ws.doc.workspace;
    const include = (Array.isArray(w.members) ? w.members : []).map(memberPattern);
    const exclude = (Array.isArray(w.exclude) ? w.exclude : []).map((e) => String(e).replace(/^\.\//, "").replace(/\/+$/, ""));
    const excluded = (rel) => exclude.some((e) => rel === e || rel.startsWith(e + "/"));
    const members = [];
    const take = (m) => { if (!claimed.has(m)) { claimed.add(m); members.push(m); } };

    if (isTable(ws.doc.package)) take(ws); else claimed.add(ws);
    for (const m of manifests) {
      if (m === ws || !isTable(m.doc.package)) continue;
      const rel = relTo(ws, m);
      if (rel.startsWith("..") || excluded(rel)) continue;
      if (include.some((re) => re.test(rel))) take(m);
    }
    // Cargo: "all path dependencies residing in the workspace directory automatically become members".
    for (let i = 0; i < members.length; i++) {
      for (const [, table] of depTables(members[i].doc)) {
        for (const [key, raw] of Object.entries(table)) {
          const dep = depSpec(key, raw, members[i].abs, w.dependencies, ws.abs);
          const m = dep.pathAbs ? byAbs.get(dep.pathAbs) : null;
          if (!m || !isTable(m.doc.package)) continue;
          const rel = relTo(ws, m);
          if (!rel.startsWith("..") && !excluded(rel)) take(m);
        }
      }
    }
    groups.push({ root: ws, members });
  }
  // What no workspace claimed stands alone (a single crate, a Tauri `src-tauri/`, an excluded member).
  for (const m of manifests) if (!claimed.has(m) && isTable(m.doc.package)) groups.push({ root: m, members: [m] });
  return groups;
}

function targetsOf(m) {
  const { doc, abs } = m;
  const pkg = doc.package;
  const lib = isTable(doc.lib) ? doc.lib : null;
  const has = (...p) => existsSync(path.join(abs, ...p));
  const kinds = new Set();
  const binaries = [];

  const explicitBins = Array.isArray(doc.bin) ? doc.bin.filter(isTable) : [];
  for (const b of explicitBins) { const n = str(b.name); if (n) binaries.push(n); }
  if (pkg.autobins !== false) {
    if (has("src", "main.rs") && !explicitBins.some((b) => str(b.path) === "src/main.rs")) binaries.push(str(pkg.name));
    try {
      for (const e of readdirSync(path.join(abs, "src", "bin"), { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith(".rs")) binaries.push(e.name.slice(0, -3));
        else if (e.isDirectory() && has("src", "bin", e.name, "main.rs")) binaries.push(e.name);
      }
    } catch { /* no src/bin */ }
  }
  const bins = [...new Set(binaries.filter(Boolean))].sort();
  if (bins.length) kinds.add("bin");

  if (lib || has("src", "lib.rs")) {
    const types = lib?.["crate-type"] ?? lib?.crate_type;
    if (lib?.["proc-macro"] === true || lib?.proc_macro === true) kinds.add("proc-macro");
    else if (Array.isArray(types) && types.length) for (const t of types) { if (str(t)) kinds.add(str(t)); }
    else kinds.add("lib");
  }
  const rank = (k) => { const at = KIND_ORDER.indexOf(k); return at < 0 ? KIND_ORDER.length : at; };
  const ordered = [...kinds].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return { kinds: ordered, binaries: bins, libIdent: ident(str(lib?.name) ?? str(pkg.name) ?? "") };
}

function toolchainOf(dirs) {
  for (const dir of dirs) {
    for (const name of ["rust-toolchain.toml", "rust-toolchain"]) {
      // >>> a link here (`rust-toolchain -> ~/.vault-token`) would hand a one-line secret to the "channel" below
      const text = readOwnFile(path.join(dir, name), dir);
      if (text === null) continue;
      const channel = str(tryParseToml(text)?.toolchain?.channel);
      if (channel) return channel;
      // the legacy file is just the channel on a line of its own
      const first = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#") && !l.startsWith("["));
      if (first && /^[A-Za-z0-9._-]+$/.test(first)) return first;
    }
  }
  return null;
}

const mostCommon = (values) => {
  const counts = new Map();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/**
 * @param {string} rootAbs         the folder that was walked
 * @param {string[]} manifestRels  every `Cargo.toml` the walk found (repo-relative)
 * @returns {null | { facet: object, crates: object[], libraries: object[], tech: string[], found: number }}  `found`: how many crates
 *   there are. `crates` holds MAX_CRATES of them
 */
export function scanRust(rootAbs, manifestRels) {
  const manifests = loadManifests(rootAbs, manifestRels ?? []);
  const groups = groupWorkspaces(manifests);
  if (!groups.length) return null;

  // 1. every crate, with what it inherits from its workspace
  const crates = [];
  let found = 0;
  for (const g of groups) {
    const ws = isTable(g.root.doc.workspace) ? g.root.doc.workspace : {};
    const wsPkg = isTable(ws.package) ? ws.package : {};
    for (const m of g.members) {
      const pkg = m.doc.package;
      const name = str(pkg.name);
      if (!name || ++found > MAX_CRATES) continue;
      const deps = [];
      for (const [kind, table] of depTables(m.doc)) {
        for (const [key, raw] of Object.entries(table)) deps.push({ kind, ...depSpec(key, raw, m.abs, ws.dependencies, g.root.abs) });
      }
      crates.push({
        name, dir: m.dir, abs: m.abs, wsAbs: g.root.abs,
        version: inherited(pkg.version, wsPkg.version),
        edition: inherited(pkg.edition, wsPkg.edition),
        msrv: inherited(pkg["rust-version"], wsPkg["rust-version"]),
        features: Object.keys(isTable(m.doc.features) ? m.doc.features : {}).sort(),
        deps,
        ...targetsOf(m),
      });
    }
  }
  if (!crates.length) return null;

  // 2. the internal graph: a dependency whose path IS another crate found here
  const byAbs = new Map(crates.map((c) => [c.abs, c]));
  const external = new Map();   // name → { version, dev, git, path }
  for (const c of crates) {
    const uses = new Set();
    for (const d of c.deps) {
      const target = d.pathAbs ? byAbs.get(d.pathAbs) : null;
      if (target) {
        // >>> dev-dependencies are left out of `uses`: a crate that only TESTS against a sibling does
        // not depend on it, and counting it draws cycles (a ↔ a-test-utils) that are not in the build.
        if (target !== c && d.kind !== "dev") uses.add(target.name);
        continue;
      }
      const prev = external.get(d.name);
      const dev = d.kind !== "normal";
      if (!prev) external.set(d.name, { version: d.version, dev, git: d.git, path: !!d.pathAbs, shipped: d.kind !== "dev" });
      else { prev.dev = prev.dev && dev; prev.version ??= d.version; prev.shipped = prev.shipped || d.kind !== "dev"; }
    }
    c.uses = [...uses].sort();
  }

  // 3. the facet (shape: dashboard `src/lib/deviceData.ts` → RustFacet)
  const top = groups.find((g) => isTable(g.root.doc.workspace)) ?? groups[0];
  const oneRoot = groups.length === 1 || crates.every((c) => c.abs === top.root.abs || c.abs.startsWith(top.root.abs + path.sep));
  const wsRootAbs = oneRoot ? top.root.abs : rootAbs;
  const wsPkg = isTable(top.root.doc.workspace?.package) ? top.root.doc.workspace.package : {};
  const rootPkg = isTable(top.root.doc.package) ? top.root.doc.package : {};
  const facet = {
    workspaceRoot: wsRootAbs,
    toolchain: toolchainOf([...new Set([top.root.abs, rootAbs])]),
    edition: str(wsPkg.edition) ?? inherited(rootPkg.edition, null) ?? mostCommon(crates.map((c) => c.edition)),
    msrv: str(wsPkg["rust-version"]) ?? inherited(rootPkg["rust-version"], null) ?? mostCommon(crates.map((c) => c.msrv)),
    crates: crates.map((c) => ({
      name: c.name, version: c.version, path: posix(path.relative(wsRootAbs, c.abs)) || ".",
      kinds: c.kinds.slice(0, 8), edition: c.edition, features: c.features.slice(0, 60), uses: c.uses, binaries: c.binaries.slice(0, 40),
    })),
    dependencies: [...external.entries()].filter(([, d]) => d.shipped).map(([name, d]) => ({ name, version: d.version })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400),
    profiles: Object.keys(isTable(top.root.doc.profile) ? top.root.doc.profile : {}).slice(0, 20),
  };

  // 4. libraries for the index (dev-only ones included, flagged)
  const libraries = [...external.entries()].map(([name, d]) => ({
    name,
    version: d.version ? cleanVer(d.version) : d.git ? "git" : d.path ? "path" : "",
    kind: FRAMEWORK_CRATES.has(name) ? "framework" : "library",
    // a git URL with userinfo is dropped; a query or fragment (`?token=…`) is cut off
    url: d.git ? (/^https?:\/\/[^@/?#]+\//.test(d.git) ? d.git.split(/[?#]/)[0] : null) : d.path ? null : `https://crates.io/crates/${name}`,
    source: "Cargo.toml",
    dev: d.dev,
  }));

  const tech = ["Rust", ...new Set([...external.keys()].map((n) => CRATE_TECH[n]).filter(Boolean))];
  return { facet, crates, libraries, tech, found };
}

/**
 * Crates and their top-level modules as features.
 *   · each crate → `{ name: <crate>, dirs: [<crate folder>] }` (a crate at the repo root owns
 *     `src/`, `tests/`, `benches/`, `examples/` — it cannot own "" or it would swallow everything);
 *   · each folder directly under a crate's `src/` that holds Rust files → `<crate>::<module>`
 *     (just `<module>` when the project is a single crate — the name the folder already had).
 * A module that is only a FILE (`src/util.rs`) stays part of its crate: a feature is a folder.
 * → `found`: how many there are, with those that the caps below leave out.
 */
export function rustFeatures(crates, sourceFiles) {
  if (!crates?.length) return { features: [], found: 0 };
  const single = crates.length === 1;
  const byDepth = [...crates].sort((a, b) => b.dir.length - a.dir.length);
  const crateOf = (rel) => byDepth.find((c) => !c.dir || rel === c.dir || rel.startsWith(c.dir + "/"));
  const modules = new Map(crates.map((c) => [c, new Map()]));
  const topDirs = new Map(crates.map((c) => [c, new Set()]));
  for (const f of sourceFiles) {
    if (f.lang !== "rs") continue;
    const c = crateOf(f.rel);
    if (!c) continue;
    const inner = (c.dir ? f.rel.slice(c.dir.length + 1) : f.rel).split("/");
    topDirs.get(c).add(inner[0]);
    if (inner[0] === "src" && inner.length > 2 && inner[1] !== "bin") modules.get(c).set(inner[1], (modules.get(c).get(inner[1]) ?? 0) + 1);
  }

  const out = [];
  const tags = new Set();
  const uniqueTag = (t) => { let tag = t, i = 2; while (tags.has(tag)) tag = `${t}-${i++}`; tags.add(tag); return tag; };
  for (const c of crates.slice(0, 80)) {
    const dirs = c.dir ? [c.dir] : ["src", "tests", "benches", "examples"].filter((d) => topDirs.get(c).has(d));
    out.push({ name: c.name, tag: uniqueTag(tagOf(c.name)), dirs: dirs.length ? dirs : ["src"] });
  }
  const mods = [];
  for (const c of crates.slice(0, 80)) {
    for (const [mod, files] of modules.get(c)) {
      const plain = single && mod !== c.name;
      mods.push({ files, feature: { name: plain ? mod : `${c.name}::${mod}`, tag: plain ? tagOf(mod) : tagOf(`${c.name}-${mod}`), dirs: [[c.dir, "src", mod].filter(Boolean).join("/")] } });
    }
  }
  // the biggest modules first, so a cap never drops a crate and keeps the modules that matter
  mods.sort((a, b) => b.files - a.files || a.feature.name.localeCompare(b.feature.name));
  for (const m of mods.slice(0, Math.max(0, 200 - out.length))) out.push({ ...m.feature, tag: uniqueTag(m.feature.tag) });
  return { features: out, found: crates.length + [...modules.values()].reduce((n, of) => n + of.size, 0) };
}

/** What the dependency graph needs to resolve `use` paths: each crate's folder and the names code calls it by. */
export function rustContext(crates) {
  if (!crates?.length) return null;
  const byIdent = new Map();
  for (const c of crates) {
    byIdent.set(ident(c.name), c);
    if (c.libIdent) byIdent.set(c.libIdent, c);
  }
  return { crates: [...crates].sort((a, b) => b.dir.length - a.dir.length), byIdent };
}
