import "server-only";
import { readdir, stat, readFile } from "node:fs/promises";
import path from "node:path";
import type { TechEntry, DirNode, FeatureRef, Library, ProjectDocsIndex } from "./store/types";

/**
 * Filesystem walk + tech/feature derivation — the first half of the indexer
 * automation (the dependency graph is `depgraph.ts`; the job that runs both with
 * progress + an incremental cache is `indexJob.ts`).
 *
 * >>> RULE (user directive): feature↔dir references are produced HERE by walking
 * the tree, never hand-edited by the AI. Re-running the index refreshes them; a
 * repo's own `.phd-features.json` wins.
 * >>> WHY the caps: a walk of a huge (300 GB) tree must stay bounded — skip
 * build/vendor dirs, cap file count + depth, prune the stored tree, and only
 * collect parseable SOURCE files (capped in count + size) for the dep graph.
 */

const IGNORE = new Set([
  "node_modules", ".git", ".next", ".turbo", ".parcel-cache", "dist", "build", "out",
  "coverage", ".cache", "vendor", ".venv", "venv", "__pycache__", ".idea", ".vscode",
  "target", ".gradle", ".pytest_cache", ".mypy_cache", "bower_components", ".svn",
]);
const MAX_FILES = 200_000;
const MAX_DEPTH = 12;
const STORE_DEPTH = 3;     // how deep the bubble tree is kept
const MAX_CHILDREN = 60;   // per node in the stored tree
const MAX_PARSE_FILES = 30_000;    // cap on source files fed to the dep parser
const MAX_PARSE_SIZE = 1_500_000;  // skip huge generated source files

export type Lang = "js" | "py" | "go";
export interface SourceFile { rel: string; abs: string; mtimeMs: number; size: number; lang: Lang }
const LANG_EXT: Record<string, Lang> = {
  ".js": "js", ".jsx": "js", ".mjs": "js", ".cjs": "js", ".ts": "js", ".tsx": "js", ".mts": "js", ".cts": "js",
  ".py": "py", ".go": "go",
};

export function resolveRoot(rootPath: string): string {
  return path.resolve(rootPath.replace(/^~(?=$|\/)/, process.env.HOME || "~"));
}

/** Walk the tree once: dir tree + source files (dep graph) + docs index (Pass 8). */
export async function walkProject(rootAbs: string): Promise<{ dirTree: DirNode; sourceFiles: SourceFile[]; docs: ProjectDocsIndex; sizeBytes: number; fileCount: number }> {
  const counter = { files: 0 };
  const sourceFiles: SourceFile[] = [];
  const docs: ProjectDocsIndex = { files: [], undocumentedDirs: [] };
  const root = await walk(rootAbs, path.basename(rootAbs) || rootAbs, "", 0, counter, sourceFiles, docs);
  docs.files = docs.files.slice(0, 500).sort();
  docs.undocumentedDirs = docs.undocumentedDirs.slice(0, 200);
  return { dirTree: prune(root, 0), sourceFiles, docs, sizeBytes: root.size, fileCount: root.files };
}

async function walk(abs: string, name: string, rel: string, depth: number, counter: { files: number }, src: SourceFile[], docs: ProjectDocsIndex): Promise<DirNode> {
  const node: DirNode = { name, path: rel, size: 0, files: 0, children: [] };
  if (depth > MAX_DEPTH || counter.files > MAX_FILES) return node;
  let entries;
  try { entries = await readdir(abs, { withFileTypes: true }); }
  catch { return node; }
  let hasReadme = false, hasCode = false;  // >>> Pass 8: flag dirs with code but no README
  for (const e of entries) {
    if (e.isDirectory()) {
      if (IGNORE.has(e.name)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const child = await walk(path.join(abs, e.name), e.name, childRel, depth + 1, counter, src, docs);
      node.size += child.size; node.files += child.files;
      node.children.push(child);
    } else if (e.isFile()) {
      counter.files++; node.files++;
      const lower = e.name.toLowerCase();
      const fileRel = rel ? `${rel}/${e.name}` : e.name;
      if (lower === "readme.md") hasReadme = true;
      if (lower.endsWith(".md") && docs.files.length < 500) docs.files.push(fileRel);
      const fileAbs = path.join(abs, e.name);
      let sz = 0, mtimeMs = 0;
      try { const s = await stat(fileAbs); sz = s.size; mtimeMs = s.mtimeMs; } catch { continue; }
      node.size += sz;
      const lang = LANG_EXT[path.extname(e.name).toLowerCase()];
      if (lang) {
        hasCode = true;
        if (sz <= MAX_PARSE_SIZE && src.length < MAX_PARSE_FILES) src.push({ rel: fileRel, abs: fileAbs, mtimeMs, size: sz, lang });
      }
    }
  }
  if (rel && hasCode && !hasReadme) docs.undocumentedDirs.push(rel);
  return node;
}

/** Prune the tree for storage: cap depth + children, keep the biggest. */
function prune(node: DirNode, depth: number): DirNode {
  const children = depth >= STORE_DEPTH ? [] :
    [...node.children].sort((a, b) => b.size - a.size).slice(0, MAX_CHILDREN).map((c) => prune(c, depth + 1));
  return { name: node.name, path: node.path, size: node.size, files: node.files, children };
}

// ── tech-stack detection ───────────────────────────────────────────────────
const TECH: Record<string, Omit<TechEntry, "name">> = {
  "React": { url: "https://github.com/facebook/react", kind: "framework" },
  "Next.js": { url: "https://github.com/vercel/next.js", kind: "framework" },
  "Vue": { url: "https://github.com/vuejs/core", kind: "framework" },
  "Svelte": { url: "https://github.com/sveltejs/svelte", kind: "framework" },
  "Angular": { url: "https://github.com/angular/angular", kind: "framework" },
  "Express": { url: "https://github.com/expressjs/express", kind: "framework" },
  "Tailwind CSS": { url: "https://github.com/tailwindlabs/tailwindcss", kind: "framework" },
  "TypeScript": { url: "https://github.com/microsoft/TypeScript", kind: "language" },
  "Node.js": { url: "https://github.com/nodejs/node", kind: "language" },
  "Python": { url: "https://github.com/python/cpython", kind: "language" },
  "Rust": { url: "https://github.com/rust-lang/rust", kind: "language" },
  "Go": { url: "https://github.com/golang/go", kind: "language" },
  "Zig": { url: "https://github.com/ziglang/zig", kind: "language" },
  "Java": { url: "https://github.com/openjdk/jdk", kind: "language" },
  "Ruby": { url: "https://github.com/ruby/ruby", kind: "language" },
  "PHP": { url: "https://github.com/php/php-src", kind: "language" },
  "Docker": { url: "https://github.com/moby/moby", kind: "tool" },
  "PostgreSQL": { url: "https://github.com/postgres/postgres", kind: "database" },
  "SQLite": { url: "https://www.sqlite.org", kind: "database" },
  "MongoDB": { url: "https://github.com/mongodb/mongo", kind: "database" },
};
const DEP_MAP: Record<string, string> = {
  react: "React", next: "Next.js", vue: "Vue", svelte: "Svelte", "@angular/core": "Angular",
  express: "Express", tailwindcss: "Tailwind CSS", typescript: "TypeScript",
  pg: "PostgreSQL", mongodb: "MongoDB", mongoose: "MongoDB",
};
const has = async (p: string) => { try { await stat(p); return true; } catch { return false; } };

export async function detectTech(root: string): Promise<TechEntry[]> {
  const found = new Set<string>();
  const add = (n: string) => { if (TECH[n]) found.add(n); };
  if (await has(path.join(root, "package.json"))) {
    add("Node.js");
    try {
      const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const d of Object.keys(deps)) if (DEP_MAP[d]) add(DEP_MAP[d]);
    } catch { /* Node.js already added */ }
  }
  const markers: [string, string][] = [
    ["tsconfig.json", "TypeScript"], ["Cargo.toml", "Rust"], ["go.mod", "Go"],
    ["requirements.txt", "Python"], ["pyproject.toml", "Python"], ["setup.py", "Python"],
    ["pom.xml", "Java"], ["build.gradle", "Java"], ["Gemfile", "Ruby"], ["composer.json", "PHP"],
    ["Dockerfile", "Docker"], ["build.zig", "Zig"],
  ];
  for (const [file, tech] of markers) if (await has(path.join(root, file))) add(tech);
  return [...found].map((name) => ({ name, ...TECH[name] }));
}

// ── feature ↔ dir derivation ────────────────────────────────────────────────
export async function deriveFeatures(root: string, tree: DirNode): Promise<FeatureRef[]> {
  try {
    const decl = JSON.parse(await readFile(path.join(root, ".phd-features.json"), "utf8"));
    if (Array.isArray(decl)) return decl.filter((f) => f?.name && Array.isArray(f?.dirs))
      .map((f) => ({ name: String(f.name), tag: String(f.tag || f.name).toLowerCase(), dirs: f.dirs.map(String) }));
  } catch { /* derive heuristically */ }
  const srcName = ["src", "app", "lib", "packages"].find((s) => tree.children.some((c) => c.name === s));
  const base = srcName ? tree.children.find((c) => c.name === srcName)! : tree;
  return base.children
    .filter((c) => c.files > 0)
    .sort((a, b) => b.size - a.size)
    .slice(0, 24)
    .map((c) => ({ name: c.name, tag: c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), dirs: [c.path] }));
}

// ── library detection (WITH versions) — the substrate for cheatsheets ────────
const KNOWN_FRAMEWORK = new Set(["react", "next", "vue", "svelte", "@angular/core", "express", "fastify", "koa", "@nestjs/core", "tailwindcss", "astro", "solid-js", "preact", "@remix-run/react"]);
const KNOWN_TOOL = new Set(["typescript", "eslint", "prettier", "vite", "webpack", "rollup", "esbuild", "jest", "vitest", "playwright", "tsx", "@types/node"]);
const cleanVer = (v: unknown) => String(v).replace(/^[\^~>=<\s]+/, "").split(" ")[0].trim();
const libKind = (name: string): Library["kind"] => KNOWN_FRAMEWORK.has(name) ? "framework" : KNOWN_TOOL.has(name) ? "tool" : "library";

export async function detectLibraries(root: string): Promise<Library[]> {
  const libs: Library[] = [];
  const seen = new Set<string>();
  const push = (name: string, version: string, kind: Library["kind"], url: string | null, source: string, dev: boolean) => {
    const k = name + "|" + source; if (name && !seen.has(k)) { seen.add(k); libs.push({ name, version, kind, url, source, dev }); }
  };
  const read = async (f: string) => { try { return await readFile(path.join(root, f), "utf8"); } catch { return null; } };

  const pkgRaw = await read("package.json");
  if (pkgRaw) try {
    const pkg = JSON.parse(pkgRaw);
    for (const [scope, dev] of [["dependencies", false], ["devDependencies", true]] as const)
      for (const [name, ver] of Object.entries(pkg[scope] || {}))
        push(name, cleanVer(ver), libKind(name), `https://www.npmjs.com/package/${name}`, "package.json", dev);
  } catch { /* malformed package.json */ }

  const cargo = await read("Cargo.toml");
  if (cargo) { const dep = /\[dependencies\]([\s\S]*?)(\n\[|$)/.exec(cargo); if (dep) for (const line of dep[1].split("\n")) { const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*"?([\d][\d.^~*]*)/.exec(line); if (m) push(m[1], m[2], "library", `https://crates.io/crates/${m[1]}`, "Cargo.toml", false); } }

  const req = await read("requirements.txt");
  if (req) for (const line of req.split("\n")) { const m = /^\s*([A-Za-z0-9_.-]+)\s*[=><~!]+\s*([\d][\d.]*)/.exec(line); if (m) push(m[1], m[2], "library", `https://pypi.org/project/${m[1]}`, "requirements.txt", false); }

  const gomod = await read("go.mod");
  if (gomod) for (const m of gomod.matchAll(/^\s*([\w./-]+)\s+v([\d][\d.]*\S*)/gm)) { const short = m[1].split("/").pop() || m[1]; push(short, m[2], "library", `https://pkg.go.dev/${m[1]}`, "go.mod", false); }

  return libs.sort((a, b) => (a.dev === b.dev ? 0 : a.dev ? 1 : -1) || a.name.localeCompare(b.name));
}
