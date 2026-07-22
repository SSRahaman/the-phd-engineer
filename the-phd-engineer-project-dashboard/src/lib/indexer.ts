import "server-only";
import { readdir, stat, readFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectIndex, TechEntry, DirNode, FeatureRef } from "./store/types";

/**
 * The codebase indexer — the AUTOMATION behind a project's dir bubble, tech stack,
 * size, and feature↔dir map.
 *
 * >>> RULE (user directive): feature↔dir references are produced HERE by walking
 * the tree, never hand-edited by the AI. Re-running the index is how they stay
 * current. A repo may declare its own map in `.phd-features.json` — that wins.
 * >>> WHY the caps: a walk of a huge (300 GB) tree must stay bounded, so we skip
 * build/vendor dirs, cap file count + depth, and prune the stored tree. Deeper /
 * streaming indexing is a later pass; this gives an honest first map fast.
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

export async function indexProject(rootPath: string): Promise<ProjectIndex> {
  const abs = path.resolve(rootPath.replace(/^~(?=$|\/)/, process.env.HOME || "~"));
  const counter = { files: 0 };
  const root = await walk(abs, path.basename(abs) || abs, "", 0, counter);
  const techStack = await detectTech(abs);
  const features = await deriveFeatures(abs, root);
  return { sizeBytes: root.size, fileCount: root.files, techStack, dirTree: prune(root, 0), features };
}

/** Recursively aggregate a directory's size + file count into a DirNode. */
async function walk(abs: string, name: string, rel: string, depth: number, counter: { files: number }): Promise<DirNode> {
  const node: DirNode = { name, path: rel, size: 0, files: 0, children: [] };
  if (depth > MAX_DEPTH || counter.files > MAX_FILES) return node;
  let entries;
  try { entries = await readdir(abs, { withFileTypes: true }); }
  catch { return node; } // unreadable dir → contributes nothing, never throws the whole index
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".github") { /* skip dotfiles from size, keep them cheap */ }
    if (e.isDirectory()) {
      if (IGNORE.has(e.name)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const child = await walk(path.join(abs, e.name), e.name, childRel, depth + 1, counter);
      node.size += child.size; node.files += child.files;
      node.children.push(child);
    } else if (e.isFile()) {
      counter.files++;
      node.files++;
      try { node.size += (await stat(path.join(abs, e.name))).size; } catch { /* vanished — ignore */ }
    }
  }
  return node;
}

/** Prune the tree for storage: cap depth + children, keep the biggest. */
function prune(node: DirNode, depth: number): DirNode {
  const children = depth >= STORE_DEPTH ? [] :
    [...node.children].sort((a, b) => b.size - a.size).slice(0, MAX_CHILDREN).map((c) => prune(c, depth + 1));
  return { name: node.name, path: node.path, size: node.size, files: node.files, children };
}

// ── tech-stack detection ───────────────────────────────────────────────────
/** Known technologies → their repo/site + kind. Used to link each detected tech. */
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

async function detectTech(root: string): Promise<TechEntry[]> {
  const found = new Set<string>();
  const add = (n: string) => { if (TECH[n]) found.add(n); };

  if (await has(path.join(root, "package.json"))) {
    add("Node.js");
    try {
      const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const d of Object.keys(deps)) if (DEP_MAP[d]) add(DEP_MAP[d]);
    } catch { /* unreadable package.json — Node.js already added */ }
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
async function deriveFeatures(root: string, tree: DirNode): Promise<FeatureRef[]> {
  // 1) An in-repo declaration wins (the repo owns its own feature map).
  try {
    const decl = JSON.parse(await readFile(path.join(root, ".phd-features.json"), "utf8"));
    if (Array.isArray(decl)) return decl.filter((f) => f?.name && Array.isArray(f?.dirs))
      .map((f) => ({ name: String(f.name), tag: String(f.tag || f.name).toLowerCase(), dirs: f.dirs.map(String) }));
  } catch { /* none — derive heuristically below */ }

  // 2) Otherwise: the directories under the source root become features.
  const srcName = ["src", "app", "lib", "packages"].find((s) => tree.children.some((c) => c.name === s));
  const base = srcName ? tree.children.find((c) => c.name === srcName)! : tree;
  return base.children
    .filter((c) => c.files > 0)
    .sort((a, b) => b.size - a.size)
    .slice(0, 24)
    .map((c) => ({ name: c.name, tag: c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), dirs: [c.path] }));
}
