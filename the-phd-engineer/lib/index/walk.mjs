/**
 * The filesystem walk — one pass over the project that yields the directory tree, the source
 * files the dependency parser will read, the project's own docs, and the Cargo manifests.
 *
 * Ported from the dashboard's old server-side `indexer.ts`. It runs HERE now because the server
 * is hosted and cannot see this disk (cloud-contract §10); the result is PUT to
 * `/api/projects/{id}/index`.
 *
 * >>> WHY the caps: a walk of a huge (300 GB) tree must stay bounded — skip build/vendor dirs,
 * cap file count + depth, prune the stored tree, and only collect parseable SOURCE files (capped
 * in count + size) for the dep graph. The numbers are the server's; its validator clamps to the
 * same shape (`src/lib/projectIndex.ts`), so sending more would only be thrown away.
 *
 * >>> RULE: symlinks are never followed (`Dirent.isDirectory()` is false for a link), so a link
 * cycle cannot trap the walk and nothing outside the project folder is ever read.
 */
import { readdir, stat } from "node:fs/promises";
import path from "node:path";

export const IGNORE = new Set([
  "node_modules", ".git", ".next", ".turbo", ".parcel-cache", "dist", "build", "out",
  "coverage", ".cache", "vendor", ".venv", "venv", "__pycache__", ".idea", ".vscode",
  "target", ".gradle", ".pytest_cache", ".mypy_cache", "bower_components", ".svn",
  // build output and caches of the stacks in stacks/registry.json (Xcode, Flutter, Expo, SvelteKit,
  // Nuxt, Angular, .NET, SwiftPM, Kotlin, the Android NDK, CMake): generated, never a project's own code
  "Pods", "DerivedData", ".dart_tool", ".expo", ".svelte-kit", ".nuxt", ".output", ".angular",
  "obj", ".build", ".kotlin", ".cxx", "cmake-build-debug", "cmake-build-release",
]);
const MAX_FILES = 200_000;
const MAX_DEPTH = 12;
const STORE_DEPTH = 3;     // how deep the bubble tree is kept
const MAX_CHILDREN = 60;   // per node in the stored tree
const MAX_PARSE_FILES = 30_000;    // cap on source files fed to the dep parser
const MAX_PARSE_SIZE = 1_500_000;  // skip huge generated source files
const MAX_DOC_FILES = 500;
const MAX_UNDOCUMENTED = 200;
const MAX_MANIFESTS = 400;

/** Which import grammar a file is read with. `rs` is the cloud edition's addition. */
export const LANG_EXT = {
  ".js": "js", ".jsx": "js", ".mjs": "js", ".cjs": "js", ".ts": "js", ".tsx": "js", ".mts": "js", ".cts": "js",
  ".py": "py", ".go": "go", ".rs": "rs",
};

/**
 * @returns {Promise<{ dirTree: object, fullTree: object, sourceFiles: object[], docs: { files: string[], undocumentedDirs: string[] }, cargoManifests: string[], sizeBytes: number, fileCount: number }>}
 *   `dirTree` is pruned for storage; `fullTree` is the complete one (feature derivation needs
 *   the real children, not the 60 biggest). Paths are repo-relative with forward slashes.
 */
export async function walkProject(rootAbs, { skipDirs = [] } = {}) {
  const ctx = { files: 0, src: [], docs: { files: [], undocumentedDirs: [] }, cargo: [], skip: new Set(skipDirs) };
  const root = await walk(rootAbs, path.basename(rootAbs) || rootAbs, "", 0, ctx);
  ctx.docs.files = ctx.docs.files.slice(0, MAX_DOC_FILES).sort();
  ctx.docs.undocumentedDirs = ctx.docs.undocumentedDirs.slice(0, MAX_UNDOCUMENTED);
  return { dirTree: prune(root, 0), fullTree: root, sourceFiles: ctx.src, docs: ctx.docs, cargoManifests: ctx.cargo, sizeBytes: root.size, fileCount: root.files };
}

async function walk(abs, name, rel, depth, ctx) {
  const node = { name, path: rel, size: 0, files: 0, children: [] };
  if (depth > MAX_DEPTH || ctx.files > MAX_FILES) return node;
  let entries;
  try { entries = await readdir(abs, { withFileTypes: true }); }
  catch { return node; }
  let hasReadme = false, hasCode = false;  // >>> flag dirs with code but no README
  for (const e of entries) {
    if (e.isDirectory()) {
      if (IGNORE.has(e.name)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (ctx.skip.has(childRel)) continue;
      const child = await walk(path.join(abs, e.name), e.name, childRel, depth + 1, ctx);
      node.size += child.size; node.files += child.files;
      node.children.push(child);
    } else if (e.isFile()) {
      ctx.files++; node.files++;
      const lower = e.name.toLowerCase();
      const fileRel = rel ? `${rel}/${e.name}` : e.name;
      if (lower === "readme.md") hasReadme = true;
      if (lower.endsWith(".md") && ctx.docs.files.length < MAX_DOC_FILES) ctx.docs.files.push(fileRel);
      if (e.name === "Cargo.toml" && ctx.cargo.length < MAX_MANIFESTS) ctx.cargo.push(fileRel);
      const fileAbs = path.join(abs, e.name);
      let sz = 0, mtimeMs = 0;
      try { const s = await stat(fileAbs); sz = s.size; mtimeMs = s.mtimeMs; } catch { continue; }
      node.size += sz;
      const lang = LANG_EXT[path.extname(e.name).toLowerCase()];
      if (lang) {
        hasCode = true;
        if (sz <= MAX_PARSE_SIZE && ctx.src.length < MAX_PARSE_FILES) ctx.src.push({ rel: fileRel, abs: fileAbs, mtimeMs, size: sz, lang });
      }
    }
  }
  if (rel && hasCode && !hasReadme) ctx.docs.undocumentedDirs.push(rel);
  return node;
}

/** Prune the tree for storage: cap depth + children, keep the biggest. */
function prune(node, depth) {
  const children = depth >= STORE_DEPTH ? [] :
    [...node.children].sort((a, b) => b.size - a.size).slice(0, MAX_CHILDREN).map((c) => prune(c, depth + 1));
  return { name: node.name, path: node.path, size: node.size, files: node.files, children };
}

/** Find a node of the full tree by its repo-relative path ("" = the root). */
export function nodeAt(tree, rel) {
  if (!rel) return tree;
  let cur = tree;
  for (const seg of rel.split("/")) {
    cur = cur.children.find((c) => c.name === seg);
    if (!cur) return null;
  }
  return cur;
}
