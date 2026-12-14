/**
 * Dependency-graph builder.
 *
 * >>> WHY feature-level: parsing every import in a 300 GB repo yields millions of
 * file→file edges no one (and no token budget) can read. So we parse real imports,
 * resolve the INTERNAL ones to files, then AGGREGATE up to the feature↔dir map —
 * collapsing to a handful of feature nodes + weighted edges. That compact graph is
 * what makes a huge codebase graspable for a few tokens (the whole product thesis).
 * >>> WHY the cache: re-parsing every file each index is the slow part. The
 * mtime-keyed cache (kept in the agent's own cache dir, never in the repo) lets a
 * re-index skip unchanged files — the difference between minutes and seconds on a large repo.
 *
 * Ported from the dashboard's `depgraph.ts`; `.rs` files are new (lib/index/rustImports.mjs).
 */
import { readFile } from "node:fs/promises";
import { parseRustDeps } from "./rustImports.mjs";

const MAX_NODES = 300;    // the server's caps (src/lib/projectIndex.ts) — more would be cut there
const MAX_EDGES = 4000;
/*
  >>> The edge key joins two feature names. The server version joined them with a space and split
  on it again, which silently corrupted the edge of any feature whose folder has a space in its
  name. NUL cannot appear in a path segment, so it cannot collide.
*/
const SEP = "\u0000";

/**
 * Build the compact graph.
 * @param {object[]} sourceFiles from walkProject
 * @param {object[]} features    FeatureRef[]
 * @param {Record<string, { mtimeMs: number, deps: string[] }>} cache
 * @param {{ rust?: object | null, onProgress?: (scanned: number, total: number) => void }} [opts]
 */
export async function buildDepGraph(sourceFiles, features, cache = {}, { rust = null, onProgress } = {}) {
  const topDirs = new Set(sourceFiles.map((f) => f.rel.split("/")[0]));
  const nextCache = {};
  const edgeWeight = new Map();     // "F\0T" → count
  const featFiles = new Map();
  const featSize = new Map();

  let scanned = 0;
  for (const f of sourceFiles) {
    const feat = featureOf(f.rel, features);
    featFiles.set(feat, (featFiles.get(feat) || 0) + 1);
    featSize.set(feat, (featSize.get(feat) || 0) + f.size);

    // reuse cached resolved deps when the file hasn't changed
    let deps;
    const hit = cache[f.rel];
    if (hit && hit.mtimeMs === f.mtimeMs && Array.isArray(hit.deps)) {
      deps = hit.deps;
    } else {
      let content = "";
      try { content = await readFile(f.abs, "utf8"); } catch { content = ""; }
      if (f.lang === "rs") deps = parseRustDeps(content, f.rel, rust);
      else {
        deps = [];
        for (const spec of parseSpecifiers(content, f.lang)) {
          const target = resolveSpecifier(spec, f.rel, f.lang, topDirs);
          if (target) deps.push(target);
        }
      }
    }
    nextCache[f.rel] = { mtimeMs: f.mtimeMs, deps };

    // aggregate to feature-level edges (skip self-edges for a readable graph)
    for (const t of deps) {
      const tf = featureOf(t, features);
      if (tf && tf !== feat) {
        const key = feat + SEP + tf;
        edgeWeight.set(key, (edgeWeight.get(key) || 0) + 1);
      }
    }
    if (++scanned % 200 === 0) onProgress?.(scanned, sourceFiles.length);
  }
  onProgress?.(sourceFiles.length, sourceFiles.length);

  const nodeNames = new Set([...featFiles.keys()]);
  for (const key of edgeWeight.keys()) { const [a, b] = key.split(SEP); nodeNames.add(a); nodeNames.add(b); }
  const tagOf = new Map(features.map((f) => [f.name, f.tag]));
  const nodes = [...nodeNames].map((name) => ({
    feature: name, tag: tagOf.get(name) || name.toLowerCase(),
    files: featFiles.get(name) || 0, size: featSize.get(name) || 0,
  })).sort((a, b) => b.files - a.files).slice(0, MAX_NODES);
  const edges = [...edgeWeight.entries()].map(([key, weight]) => {
    const [from, to] = key.split(SEP); return { from, to, weight };
  }).sort((a, b) => b.weight - a.weight).slice(0, MAX_EDGES);

  return {
    graph: { nodes, edges, sourceFiles: sourceFiles.length, parsedAt: new Date().toISOString() },
    cache: nextCache,
  };
}

/** Which feature a repo-relative path belongs to (longest matching feature dir; else its top segment). */
export function featureOf(rel, features) {
  let best = null;
  for (const f of features) for (const d of f.dirs) {
    if ((rel === d || rel.startsWith(d + "/")) && (!best || d.length > best.len)) best = { name: f.name, len: d.length };
  }
  if (best) return best.name;
  // root-level files (no directory) are bucketed as "root" rather than each
  // becoming its own noisy one-file feature.
  return rel.includes("/") ? rel.split("/")[0] : "root";
}

// ── import parsing (per language) ───────────────────────────────────────────
const JS_RES = [
  /\bimport\b[^'"();]*?['"]([^'"]+)['"]/g,   // import x from 'a' | import 'a'
  /\bexport\b[^'"();]*?\bfrom\b\s*['"]([^'"]+)['"]/g, // export ... from 'a'
  /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,    // require('a')
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,     // dynamic import('a')
];
function parseSpecifiers(content, lang) {
  const out = [];
  if (lang === "js") {
    for (const re of JS_RES) { let m; re.lastIndex = 0; while ((m = re.exec(content))) out.push(m[1]); }
  } else if (lang === "py") {
    let m;
    const imp = /^\s*import\s+([\w.]+)/gm; while ((m = imp.exec(content))) out.push(m[1]);
    const frm = /^\s*from\s+(\.*[\w.]*)\s+import\b/gm; while ((m = frm.exec(content))) out.push(m[1]);
  } else if (lang === "go") {
    let m;
    const single = /^\s*import\s+"([^"]+)"/gm; while ((m = single.exec(content))) out.push(m[1]);
    const block = /import\s*\(([\s\S]*?)\)/g;
    while ((m = block.exec(content))) { const inner = m[1]; let q; const qr = /"([^"]+)"/g; while ((q = qr.exec(inner))) out.push(q[1]); }
  }
  return out;
}

/** Resolve a specifier to an INTERNAL repo-relative path, or null if external/unresolvable. */
function resolveSpecifier(spec, importerRel, lang, topDirs) {
  const dir = importerRel.includes("/") ? importerRel.slice(0, importerRel.lastIndexOf("/")) : "";
  if (lang === "js") {
    if (spec.startsWith(".")) return norm(dir + "/" + spec);
    if (spec.startsWith("@/")) return norm("src/" + spec.slice(2));   // common tsconfig alias @/* → src/*
    return null;                                                       // bare → node_modules (external)
  }
  if (lang === "py") {
    if (spec.startsWith(".")) {
      const dots = spec.match(/^\.+/)[0].length;
      const rest = spec.slice(dots).replace(/\./g, "/");
      let base = dir; for (let i = 1; i < dots; i++) base = base.includes("/") ? base.slice(0, base.lastIndexOf("/")) : "";
      return norm(base + "/" + rest);
    }
    const p = spec.replace(/\./g, "/");
    return topDirs.has(p.split("/")[0]) ? norm(p) : null;             // internal package vs stdlib/pip
  }
  // go: only treat as internal when the first segment matches a repo dir (best-effort)
  const seg = spec.split("/");
  const hit = seg.findIndex((s) => topDirs.has(s));
  return hit >= 0 ? norm(seg.slice(hit).join("/")) : null;
}

/** Normalise a forward-slash rel path: collapse ./ and ../, strip leading slashes. */
function norm(p) {
  const parts = [];
  for (const seg of p.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/").replace(/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go)$/, "");
}
