/**
 * Imports to real files (§2.5), and Frappe dotted paths to the module that defines them (§4.2).
 *
 * The extractor records import statements as written (`extract/imports.mjs`). Here, with the whole
 * file list known, each becomes either a scope-relative file in the record's `imp` (sorted, ≤ 500)
 * or a package name in `ext` (≤ 200). Everything else is counted as dropped and never stored.
 *
 * >>> WHY its own resolver: `lib/index/depgraph.mjs`'s `norm()` strips extensions, right for its
 * feature graph and wrong here, where an import must name a file. Rust goes through
 * `lib/index/rustImports.mjs` (the existing reader of `use`, `mod`, `crate::`, `super::`).
 * >>> RULE (§2.5, §15.1): a specifier that is relative, absolute, a URL, or holds a space or a
 * character outside `[A-Za-z0-9@._/+-]` is NEVER stored in `ext`: it can carry a home-folder path
 * or a token in a query string. Only the package part of a bare specifier is kept.
 * >>> CHOICE: C# `using` and Swift `import` name namespaces and modules, which §2.5 links at weight
 * 0.5; the ladder has no 0.5 import rung, so those stay out of `imp` (their names resolve by
 * folder, uniqueness and name instead) and their package part goes to `ext`.
 */
import path from "node:path";
import { parseRustDeps } from "../index/rustImports.mjs";
import { LIMITS, looksTokenShaped } from "./engine/index.mjs";

const JS_EXT = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".d.ts"];
const PLATFORMS = ["ios", "android", "native", "web"];
const SAFE_SPEC = /^[A-Za-z0-9@._/+-]+$/;
const MAX_HOPS = 3;

const posix = path.posix;
const dirOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
/** `a/./b/../c` → `a/c`; null when it climbs out of the scope. */
function normal(p) {
  const out = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (!out.length) return null; out.pop(); } else out.push(seg);
  }
  return out.join("/");
}

/** JSON with comments and trailing commas (tsconfig.json, jsconfig.json). */
export function looseJson(text) {
  try { return JSON.parse(text); } catch { /* try the loose form */ }
  let out = "", i = 0, q = null;
  while (i < text.length) {
    const c = text[i];
    if (q) { out += c; if (c === "\\") { out += text[i + 1] ?? ""; i += 2; continue; } if (c === q) q = null; i++; continue; }
    if (c === '"') { q = c; out += c; i++; continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { const e = text.indexOf("*/", i + 2); i = e < 0 ? text.length : e + 2; continue; }
    out += c; i++;
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")); } catch { return null; }
}

/** The package part of a bare specifier (`@scope/name`, `name`, a dotted name's first segment), or null. */
export function packagePart(spec, lang) {
  const s = String(spec ?? "");
  if (!s || !SAFE_SPEC.test(s) || /^(?:\.|\/|[A-Za-z]:|[a-z][\w+.-]*:)/.test(s) || s.startsWith("//") || looksTokenShaped(s)) return null;
  let p;
  if (lang === "go") p = s.split("/").pop();
  else if (s.startsWith("@")) p = s.split("/").slice(0, 2).join("/");
  else if (/[/]/.test(s)) p = s.split("/")[0];
  else p = s.split(/[.:]/)[0];
  return /^(?:@[A-Za-z0-9._+-]+\/)?[A-Za-z0-9_+-][A-Za-z0-9._+-]*$/.test(p) ? p : null;
}

/**
 * What every file's resolution needs to know about the scope.
 * @param {{ files: Set<string>, entries: Map<string, { rec: object, x: object }>, context: Map<string, string> }} o
 *   `context`: scope-relative path → text of the manifests `files.mjs` listed (tsconfig.json,
 *   go.mod, composer.json, pubspec.yaml, Cargo.toml read elsewhere)
 * @param {{ rust?: object | null }} [extra] `rust` is `rustContext()` from `lib/index/rust.mjs`
 */
export function resolverFor({ files, entries, context }, { rust = null } = {}) {
  const has = (p) => p !== null && files.has(p);
  const tsconfigs = new Map();
  const tsconfigOf = (rel) => {
    for (let d = dirOf(rel); ; d = dirOf(d)) {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const p = d ? `${d}/${name}` : name;
        if (context.has(p)) {
          if (!tsconfigs.has(p)) tsconfigs.set(p, readTsconfig(p, context));
          return tsconfigs.get(p);
        }
      }
      if (!d) return null;
    }
  };
  // Python roots: the scope root, `src/`, and every folder whose child package has an __init__.py
  const pyRoots = new Set(["", "src"]);
  for (const f of files) if (f.endsWith("/__init__.py")) { const pkg = dirOf(f); const parent = dirOf(pkg); if (!files.has(parent ? `${parent}/__init__.py` : "__init__.py")) pyRoots.add(parent); }
  const goMod = [...context.entries()].filter(([p]) => p.endsWith("go.mod")).map(([p, t]) => ({ dir: dirOf(p), module: /^module\s+(\S+)/m.exec(t)?.[1] ?? null })).filter((m) => m.module);
  const psr4 = [];
  for (const [p, t] of context) if (p.endsWith("composer.json")) {
    const j = looseJson(t);
    for (const [prefix, dirs] of Object.entries(j?.autoload?.["psr-4"] || {})) for (const d of [].concat(dirs)) if (typeof d === "string") psr4.push({ prefix: prefix.replace(/\\+$/, ""), dir: normal(posix.join(dirOf(p), d)) ?? "" });
  }
  const pubspec = [...context.entries()].filter(([p]) => p.endsWith("pubspec.yaml")).map(([p, t]) => ({ dir: dirOf(p), name: /^name:\s*([\w]+)/m.exec(t)?.[1] ?? null })).filter((x) => x.name);
  const byBase = new Map();
  for (const f of files) { const b = f.slice(f.lastIndexOf("/") + 1); if (!byBase.has(b)) byBase.set(b, []); byBase.get(b).push(f); }
  const byDir = new Map();
  for (const f of files) { const d = dirOf(f); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(f); }
  const filesIn = (dir) => byDir.get(dir) || [];
  const hasSrc = [...byDir.keys()].some((d) => d === "src" || d.startsWith("src/"));

  const jsFile = (base) => {
    if (has(base) && !/\/$/.test(base)) return [base];
    const stem = base.replace(/\.(js|jsx|mjs|cjs)$/, "");
    for (const ext of JS_EXT) if (has(stem + ext)) return [stem + ext, ...PLATFORMS.map((pf) => `${stem}.${pf}${ext}`).filter(has)];
    for (const pf of PLATFORMS) { const hit = JS_EXT.map((ext) => `${stem}.${pf}${ext}`).filter(has); if (hit.length) return PLATFORMS.flatMap((q) => JS_EXT.map((ext) => `${stem}.${q}${ext}`)).filter(has); }
    for (const ext of JS_EXT) if (has(`${base}/index${ext}`)) return [`${base}/index${ext}`];
    return [];
  };
  const pyModule = (dotted, fromDir = null) => {
    const rels = fromDir !== null ? [fromDir] : [...pyRoots];
    for (const root of rels) {
      const p = normal(posix.join(root, dotted.split(".").join("/")));
      if (p === null) continue;
      if (has(`${p}.py`)) return `${p}.py`;
      if (has(`${p}/__init__.py`)) return `${p}/__init__.py`;
      if (has(`${p}.pyi`)) return `${p}.pyi`;
    }
    return null;
  };

  /** One import statement of `rel` → `{ files: string[], ext: string | null }`. */
  function one(rel, lang, imp) {
    const s = imp.s;
    const dir = dirOf(rel);
    if (["typescript", "tsx", "javascript", "vue", "svelte", "astro"].includes(lang)) {
      if (s.startsWith(".")) { const p = normal(posix.join(dir, s)); return { files: p === null ? [] : jsFile(p), ext: null }; }
      const ts = tsconfigOf(rel);
      for (const target of ts ? ts(s) : []) { const hit = jsFile(target); if (hit.length) return { files: hit, ext: null }; }
      if (s.startsWith("@/") && hasSrc) { const hit = jsFile(`src/${s.slice(2)}`); if (hit.length) return { files: hit, ext: null }; }
      return { files: [], ext: packagePart(s, lang) };
    }
    if (lang === "python") {
      if (imp.kind === "from" && s.startsWith(".")) {
        const dots = /^\.+/.exec(s)[0].length;
        let base = dir;
        for (let i = 1; i < dots; i++) base = dirOf(base);
        const rest = s.slice(dots);
        const mod = rest ? pyModule(rest, base) : (has(base ? `${base}/__init__.py` : "__init__.py") ? (base ? `${base}/__init__.py` : "__init__.py") : null);
        const subs = imp.names.map(([n]) => pyModule(rest ? `${rest}.${n}` : n, base)).filter(Boolean);
        return { files: [mod, ...subs].filter(Boolean), ext: null };
      }
      const mod = pyModule(s);
      const subs = imp.kind === "from" ? imp.names.map(([n]) => pyModule(`${s}.${n}`)).filter(Boolean) : [];
      return mod || subs.length ? { files: [mod, ...subs].filter(Boolean), ext: null } : { files: [], ext: packagePart(s, lang) };
    }
    if (lang === "go") {
      for (const m of goMod) {
        if (s === m.module || s.startsWith(m.module + "/")) {
          const folder = normal(posix.join(m.dir, s.slice(m.module.length + 1)));
          return { files: folder === null ? [] : filesIn(folder).filter((f) => f.endsWith(".go") && !f.endsWith("_test.go")), ext: null };
        }
      }
      return { files: [], ext: packagePart(s, lang) };
    }
    if (lang === "rust") {
      const out = new Set();
      for (const t of rust ? parseRustDeps(s, rel, rust) : []) {
        let p = t;
        for (let k = 0; k < 3 && p; k++) {
          const hit = [`${p}.rs`, `${p}/mod.rs`, `${p}/lib.rs`, `${p}/main.rs`].find(has);
          if (hit) { out.add(hit); break; }
          p = dirOf(p);
        }
      }
      const ext = [...new Set([...s.matchAll(/\buse\s+([a-z_]\w*)::/g)].map((m) => m[1]).filter((n) => !["crate", "self", "super", "std", "core", "alloc"].includes(n) && !(rust?.byIdent?.has(n))))];
      return { files: [...out], ext: null, exts: ext };
    }
    if (lang === "java" || lang === "kotlin") {
      if (imp.kind === "package") return { files: [], ext: null };
      const parts = s.split(".");
      if (parts[parts.length - 1] === "*") {
        const suffix = parts.slice(0, -1).join("/");
        const hit = [...byDir].filter(([d]) => d === suffix || d.endsWith("/" + suffix)).flatMap(([, fs]) => fs).filter((f) => /\.(java|kt)$/.test(f));
        return hit.length ? { files: hit, ext: null } : { files: [], ext: packagePart(s, lang) };
      }
      for (let k = parts.length; k >= 2; k--) {
        const suffix = parts.slice(0, k).join("/");
        const hit = ["java", "kt"].flatMap((e) => byBase.get(`${parts[k - 1]}.${e}`) || []).filter((f) => f === `${suffix}.java` || f === `${suffix}.kt` || f.endsWith(`/${suffix}.java`) || f.endsWith(`/${suffix}.kt`));
        if (hit.length) return { files: hit, ext: null };
      }
      return { files: [], ext: packagePart(s, lang) };
    }
    if (lang === "dart") {
      const pk = /^package:(\w+)\/(.+)$/.exec(s);
      if (pk) {
        const own = pubspec.find((x) => x.name === pk[1]);
        if (own) { const p = normal(posix.join(own.dir, "lib", pk[2])); return { files: has(p) ? [p] : [], ext: null }; }
        return { files: [], ext: packagePart(pk[1], lang) };
      }
      if (/^dart:/.test(s)) return { files: [], ext: null };
      const p = normal(posix.join(dir, s));
      return { files: has(p) ? [p] : [], ext: null };
    }
    if (lang === "php") {
      if (imp.kind === "include") { const p = normal(posix.join(dir, s.replace(/^\//, ""))); return { files: has(p) ? [p] : [], ext: null }; }
      for (const m of psr4) {
        if (s === m.prefix || s.startsWith(m.prefix + "\\")) { const p = normal(posix.join(m.dir, ...s.slice(m.prefix.length + 1).split("\\"))); if (p !== null && has(`${p}.php`)) return { files: [`${p}.php`], ext: null }; }
      }
      return { files: [], ext: packagePart(s.split("\\")[0], lang) };
    }
    if (lang === "ruby") {
      if (imp.kind === "require_relative") { const p = normal(posix.join(dir, s.endsWith(".rb") ? s : `${s}.rb`)); return { files: has(p) ? [p] : [], ext: null }; }
      const lib = normal(posix.join("lib", s.endsWith(".rb") ? s : `${s}.rb`));
      return has(lib) ? { files: [lib], ext: null } : { files: [], ext: packagePart(s, lang) };
    }
    if (lang === "c" || lang === "cpp") {
      if (imp.kind === "system") return { files: [], ext: null };
      const p = normal(posix.join(dir, s));
      if (has(p)) return { files: [p], ext: null };
      const base = s.slice(s.lastIndexOf("/") + 1);
      const hit = (byBase.get(base) || []).filter((f) => f === s || f.endsWith("/" + s));
      return { files: hit.length === 1 ? hit : [], ext: null };
    }
    if (lang === "c_sharp" || lang === "swift") return { files: [], ext: packagePart(s, lang) };
    return { files: [], ext: null };
  }

  /** Where `name` is really defined, following re-exports from `file` up to 3 hops (§2.5 rule 4). */
  function definer(file, name, hops = 0, seen = new Set()) {
    if (hops > MAX_HOPS || seen.has(file)) return [];
    seen.add(file);
    const e = entries.get(file);
    if (!e) return [];
    if (e.rec.d.some((d) => d[0] === name && d[6] === -1)) return [file];
    const out = [];
    for (const imp of e.x?.imports || []) {
      const next = (n) => { for (const f of one(file, e.rec.l, imp).files) out.push(...definer(f, n, hops + 1, seen)); };
      if (imp.kind === "reexportAll") next(name);
      else if (imp.kind === "reexport") for (const [imported, local] of imp.names) { if (local === name && imported !== "*") next(imported); }
      else if (e.rec.l === "python" && /(^|\/)__init__\.py$/.test(file) && imp.kind === "from") for (const [imported, local] of imp.names) { if (local === name) next(imported); }
    }
    return out;
  }

  /**
   * Resolve one record's imports. → `{ imp, ext, dropped }`
   * @param {string} rel
   * @param {{ rec: object, x: object }} entry
   */
  function resolveImports(rel, entry) {
    const lang = entry.rec.l;
    const imp = new Set();
    const ext = new Set();
    let dropped = 0;
    for (const i of entry.x?.imports || []) {
      const r = one(rel, lang, i);
      for (const f of r.files) if (f !== rel) imp.add(f);
      for (const p of r.exts || []) ext.add(p);
      if (r.ext) ext.add(r.ext);
      if (!r.files.length && !r.ext && !(r.exts || []).length && i.kind !== "package" && i.kind !== "system" && !/^dart:/.test(i.s)) dropped++;
      // barrels: a named import also links to the file that really defines it
      for (const f of r.files) for (const [imported] of i.names || []) if (imported !== "default" && imported !== "*") for (const d of definer(f, imported)) if (d !== rel) imp.add(d);
    }
    return { imp: [...imp].sort().slice(0, LIMITS.MAX_IMPORTS), ext: [...ext].sort().slice(0, LIMITS.MAX_EXT), dropped };
  }

  /**
   * A Frappe dotted path → `{ name, member, to }`: the attribute and the module file it is in, or
   * the whole dotted name (which a whitelisted method's `api` definition carries) when no module
   * file matches.
   */
  function resolveDotted(dotted) {
    const segs = dotted.split(".");
    for (let k = segs.length - 1; k >= 1; k--) {
      const mod = pyModule(segs.slice(0, k).join("."));
      if (!mod) continue;
      const attr = segs.slice(k);
      if (attr.length === 1) return { name: attr[0], member: false, to: [mod] };
      if (attr.length === 2) return { name: attr[1], member: true, to: [mod] };
      break;
    }
    return { name: dotted, member: false, to: null };
  }

  return { resolveImports, resolveDotted, one };
}

/** tsconfig `paths` + `baseUrl`, following `extends` up to 3 levels. → (spec) => candidate paths */
function readTsconfig(p, context, depth = 0) {
  const j = looseJson(context.get(p) || "");
  const dir = dirOf(p);
  let paths = {}, baseUrl = null;
  if (j && typeof j.extends === "string" && j.extends.startsWith(".") && depth < 3) {
    const parent = normal(posix.join(dir, j.extends.endsWith(".json") ? j.extends : `${j.extends}.json`));
    if (parent !== null && context.has(parent)) {
      const inherited = readTsconfig(parent, context, depth + 1);
      paths = inherited.paths; baseUrl = inherited.baseUrl;
    }
  }
  const co = j?.compilerOptions || {};
  if (typeof co.baseUrl === "string") baseUrl = normal(posix.join(dir, co.baseUrl)) ?? "";
  if (co.paths && typeof co.paths === "object") paths = { ...co.paths, __base: baseUrl ?? dir };
  const base = paths.__base ?? baseUrl ?? dir;
  const rules = Object.entries(paths).filter(([k, v]) => k !== "__base" && Array.isArray(v));
  const map = (spec) => {
    const out = [];
    for (const [pattern, targets] of rules) {
      const star = pattern.indexOf("*");
      let rest = null;
      if (star < 0) { if (spec === pattern) rest = ""; } else if (spec.startsWith(pattern.slice(0, star)) && spec.endsWith(pattern.slice(star + 1))) rest = spec.slice(star, spec.length - (pattern.length - star - 1));
      if (rest === null) continue;
      for (const t of targets) if (typeof t === "string") { const q = normal(posix.join(base, t.replace("*", rest))); if (q !== null) out.push(q); }
    }
    if (baseUrl !== null && !spec.startsWith(".")) { const q = normal(posix.join(baseUrl, spec)); if (q !== null) out.push(q); }
    return out;
  };
  map.paths = paths; map.baseUrl = baseUrl;
  return map;
}
