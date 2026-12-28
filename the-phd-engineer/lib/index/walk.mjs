/**
 * The filesystem walk — one pass over the project that yields the directory tree, the source
 * files the dependency parser will read, the project's own docs, the Cargo manifests, and the
 * manifests and marker files stack detection reads (lib/stacks.mjs).
 *
 * Ported from the dashboard's old server-side `indexer.ts`. It runs HERE now because the server
 * is hosted and cannot see this disk (cloud-contract §10); the result is PUT to
 * `/api/projects/{id}/index`.
 *
 * >>> WHY the caps: a walk of a huge (300 GB) tree must stay bounded — skip build/vendor dirs,
 * cap file count + depth, prune the stored tree, and only collect parseable SOURCE files (capped
 * in count + size) for the dep graph. The numbers are the server's; its validator clamps to the
 * same shape (`src/lib/projectIndex.ts`), so sending more would only be thrown away.
 * >>> RULE (#card1797): a cap that takes something away counts it in `found`, and `build.mjs` says it to the person or to Claude who asked for
 * the index. Generated code reaches two of them in many projects, and a folder that is missing without a word looks like a fault.
 *
 * >>> RULE: symlinks are never followed (`Dirent.isDirectory()` is false for a link), so a link
 * cycle cannot trap the walk and nothing outside the project folder is ever read.
 */
import { realpathSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { gitDirs } from "./frappe.mjs";
import { countLanguage } from "./languages.mjs";
import { readerFor } from "./manifests.mjs";

export const IGNORE = new Set([
  "node_modules", ".git", ".next", ".turbo", ".parcel-cache", "dist", "build", "out",
  "coverage", ".cache", "vendor", ".venv", "venv", "__pycache__", ".idea", ".vscode",
  "target", ".gradle", ".pytest_cache", ".mypy_cache", "bower_components", ".svn",
  // build output and caches of the stacks in stacks/registry.json (Xcode, Flutter, Expo, SvelteKit,
  // Nuxt, Angular, .NET, SwiftPM, Kotlin, the Android NDK, CMake): generated, never a project's own code
  "Pods", "DerivedData", ".dart_tool", ".expo", ".svelte-kit", ".nuxt", ".output", ".angular",
  "obj", ".build", ".kotlin", ".cxx", "cmake-build-debug", "cmake-build-release",
]);
export const MAX_FILES = 200_000;
export const MAX_DEPTH = 12;
const STORE_DEPTH = 3;     // how deep the bubble tree is kept
export const MAX_CHILDREN = 60;   // per node in the stored tree
const MAX_PARSE_FILES = 30_000;    // cap on source files fed to the dep parser
const MAX_PARSE_SIZE = 1_500_000;  // skip huge generated source files
const MAX_DOC_FILES = 500;
const MAX_UNDOCUMENTED = 200;
const MAX_MANIFESTS = 400;         // Cargo.toml files, at any depth of the walk
/**
 * Manifests and marker files kept for stack detection (`package.json`, `pubspec.yaml`,
 * `App.xcodeproj`), and the deepest folder one may sit in (`a/b/c/d/package.json`).
 * >>> WHY a counter of its own: Cargo.toml keeps MAX_MANIFESTS to itself. A monorepo with hundreds
 * of `package.json` files must never use up the room the Rust workspace scan needs.
 */
export const MAX_STACK_MANIFESTS = 400;
export const MANIFEST_DEPTH = 4;
/** With no rule handed in, the walk keeps every file a manifest reader exists for. */
const anyManifest = (name, rel, isDir) => !isDir && readerFor(rel) !== null;

/** Which import grammar a file is read with. `rs` is the cloud edition's addition. */
export const LANG_EXT = {
  ".js": "js", ".jsx": "js", ".mjs": "js", ".cjs": "js", ".ts": "js", ".tsx": "js", ".mts": "js", ".cts": "js",
  ".py": "py", ".go": "go", ".rs": "rs",
};

/**
 * @param {string} rootAbs
 * @param {{ skipDirs?: string[], from?: string, isApart?: (abs: string, entries: import("node:fs").Dirent[]) => boolean, wantManifest?: (name: string, rel: string, isDir: boolean) => boolean, maxFiles?: number, maxParseFiles?: number }} [opts]
 *   `from`: walk this folder of the project only, such as `apps` of a bench. The tree begins there, and every path still
 *   begins at `rootAbs`.
 *   `isApart`: asked for each folder below, with what is in it. True: the folder belongs to another project, so nothing of it is
 *   here, and its path is in `apart`.
 *   `wantManifest` says which entries stack detection wants to hear about; the index hands in the
 *   registry's rule (`manifestWanted()` in lib/stacks.mjs), so a marker a new row asks for is kept
 *   with no change here.
 * @returns {Promise<{ dirTree: object, fullTree: object, sourceFiles: object[], docs: { files: string[], undocumentedDirs: string[] }, found: { documents: number, manifests: number, cargos: number, undocumented: number, sources: number, wide: { path: string, folders: number }[], deep: number, late: number, shut: number }, cargoManifests: string[], manifests: string[], apart: string[], sizeBytes: number, fileCount: number }>}
 *   `dirTree` is pruned for storage; `fullTree` is the complete one (feature derivation needs
 *   the real children, not the 60 biggest). Paths are repo-relative with forward slashes.
 *   `manifests` holds at most MAX_STACK_MANIFESTS paths, the shallowest first.
 *   `found` counts all there is, so a person hears what has no room: documents, folders without a README, source files, manifests
 *   down to MANIFEST_DEPTH, `Cargo.toml` files (`cargos`). `wide`:
 *   the folders with more than MAX_CHILDREN inside. Not read at all: folders too `deep`, those after `maxFiles` (`late`), and those
 *   that phd may not read (`shut`).
 */
export async function walkProject(rootAbs, { skipDirs = [], from = "", isApart = null, wantManifest = anyManifest, maxFiles = MAX_FILES, maxParseFiles = MAX_PARSE_FILES } = {}) {
  const ctx = {
    languages: new Map(), incomplete: false, maxFiles, maxParseFiles, sources: 0, deep: 0, late: 0, shut: 0,
    files: 0, documents: 0, manifests: 0, cargos: 0, src: [], docs: { files: [], undocumentedDirs: [] }, cargo: [], skip: new Set(skipDirs), from, isApart, apart: [],
    want: typeof wantManifest === "function" ? wantManifest : anyManifest,
    top: real(rootAbs), git: real((await gitDirs(rootAbs)).shared),
    /*
      >>> WHY one list per depth: the walk goes depth first, so a single list would be filled by
      whichever sub-tree happens to be read first, and a manifest in the next top-level folder
      would be dropped. Kept per depth and joined shallowest first, the folders nearest the
      project root always win the 400 places.
    */
    stack: Array.from({ length: MANIFEST_DEPTH + 1 }, () => []),
  };
  const root = await walk(path.join(rootAbs, from), path.basename(rootAbs) || rootAbs, from, 0, ctx);
  const found = { documents: ctx.documents, manifests: ctx.manifests, cargos: ctx.cargos, undocumented: ctx.docs.undocumentedDirs.length, sources: ctx.sources, wide: [], deep: ctx.deep, late: ctx.late, shut: ctx.shut };
  ctx.docs.files = ctx.docs.files.slice(0, MAX_DOC_FILES).sort();
  ctx.docs.undocumentedDirs = ctx.docs.undocumentedDirs.slice(0, MAX_UNDOCUMENTED);
  const manifests = ctx.stack.flat().slice(0, MAX_STACK_MANIFESTS);
  const dirTree = prune(root, 0, found.wide);
  dirTree.languages = [...ctx.languages.values()].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  if (ctx.incomplete) dirTree.languagesPartial = true;
  return { dirTree, fullTree: root, sourceFiles: ctx.src, docs: ctx.docs, found, cargoManifests: ctx.cargo, manifests, apart: ctx.apart, sizeBytes: root.size, fileCount: root.files };
}

const real = (dir) => { try { return realpathSync.native(dir); } catch { return dir; } };

/**
 * Is this folder a second working copy (git worktree) of what is in this project already? `claude --worktree` makes them in
 * `.claude/worktrees`.
 * >>> RULE (#card1674): what is in one belongs to a branch that nobody merged, and it is no part of this project's index. A worktree of a
 * repository somewhere else stays, as an app of a bench can be one: here it is the only copy. So does a submodule.
 */
async function isSecondCopy(abs, entries, ctx) {
  if (!entries.some((e) => e.name === ".git" && e.isFile())) return false;
  const { own, shared } = await gitDirs(abs), git = real(shared);
  return own !== shared && (git === ctx.git || git.startsWith(ctx.top + path.sep));
}

/** Keep `rel` for stack detection when the rule wants it and its depth still has room. */
function noteManifest(ctx, name, rel, isDir, depth) {
  if (depth > MANIFEST_DEPTH) return;
  const kept = ctx.stack[depth];
  let wanted = false;
  try { wanted = ctx.want(name, rel, isDir) === true; } catch { /* a rule that throws wants nothing */ }
  if (wanted) ctx.manifests++;
  if (wanted && kept.length < MAX_STACK_MANIFESTS) kept.push(rel);
}

async function walk(abs, name, rel, depth, ctx) {
  const node = { name, path: rel, size: 0, files: 0, children: [] };
  if (depth > MAX_DEPTH || ctx.files > ctx.maxFiles) { ctx.incomplete = true; ctx[depth > MAX_DEPTH ? "deep" : "late"]++; return node; }
  let entries;
  try { entries = await readdir(abs, { withFileTypes: true }); }
  catch (e) { ctx.incomplete = true; if (e.code === "EACCES" || e.code === "EPERM") ctx.shut++; return node; }
  if (rel !== ctx.from && ctx.isApart?.(abs, entries)) { ctx.apart.push(rel); return null; }      // first: `phd link --all` counts these
  if (rel !== ctx.from && await isSecondCopy(abs, entries, ctx)) return null;
  let hasReadme = false, hasCode = false;  // >>> flag dirs with code but no README
  for (const e of entries) {
    if (e.isDirectory()) {
      if (IGNORE.has(e.name)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (ctx.skip.has(childRel)) continue;
      noteManifest(ctx, e.name, childRel, true, depth);   // a folder can be a marker: `App.xcodeproj`
      const child = await walk(path.join(abs, e.name), e.name, childRel, depth + 1, ctx);
      if (!child) continue;
      node.size += child.size; node.files += child.files;
      node.children.push(child);
    } else if (e.isFile()) {
      ctx.files++; node.files++;
      const lower = e.name.toLowerCase();
      const fileRel = rel ? `${rel}/${e.name}` : e.name;
      if (lower === "readme.md") hasReadme = true;
      if (lower.endsWith(".md") && ++ctx.documents <= MAX_DOC_FILES) ctx.docs.files.push(fileRel);
      if (e.name === "Cargo.toml" && ++ctx.cargos <= MAX_MANIFESTS) ctx.cargo.push(fileRel);
      noteManifest(ctx, e.name, fileRel, false, depth);
      const fileAbs = path.join(abs, e.name);
      let sz = 0, mtimeMs = 0;
      try { const s = await stat(fileAbs); sz = s.size; mtimeMs = s.mtimeMs; } catch { ctx.incomplete = true; continue; }
      countLanguage(ctx.languages, fileRel, sz);
      node.size += sz;
      const lang = LANG_EXT[path.extname(e.name).toLowerCase()];
      if (lang) {
        hasCode = true; ctx.sources++;
        if (sz <= MAX_PARSE_SIZE && ctx.src.length < ctx.maxParseFiles) ctx.src.push({ rel: fileRel, abs: fileAbs, mtimeMs, size: sz, lang });
      }
    }
  }
  if (rel && hasCode && !hasReadme) ctx.docs.undocumentedDirs.push(rel);
  return node;
}

/** Prune the tree for storage: cap depth + children, keep the biggest. `wide` gets the folders that lose some that way. */
function prune(node, depth, wide) {
  const all = depth >= STORE_DEPTH ? [] : [...node.children].sort((a, b) => b.size - a.size);
  if (all.length > MAX_CHILDREN) wide.push({ path: node.path, folders: all.length });
  const children = all.slice(0, MAX_CHILDREN).map((c) => prune(c, depth + 1, wide));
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
