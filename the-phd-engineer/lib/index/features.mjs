/**
 * Feature ↔ directory derivation: the handful of named areas a codebase is made of, each with the
 * folders it lives in. The dashboard hangs prose, cards and the dependency graph on these.
 *
 * >>> RULE (user directive): feature↔dir references are produced HERE by walking the tree, never
 * hand-edited by the AI. Re-running the index refreshes them; a repo's own `.phd-features.json`
 * (`[{ name, tag?, dirs: [...] }]`) wins over everything derived.
 *
 * Rust adds a second source: every crate of a Cargo workspace is a feature, and so is each of a
 * crate's top-level module folders (lib/index/rust.mjs → `rustFeatures`). A generic folder
 * feature is dropped when a crate already accounts for that folder, so nothing is listed twice.
 */
import path from "node:path";
import { readOwnFile } from "../safeFiles.mjs";

const MAX_GENERIC = 24;
const MAX_FEATURES = 200;   // the server keeps at most 300
export const tagOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "feature";

const within = (dir, parent) => dir === parent || dir.startsWith(parent + "/");

/**
 * @param {string} root        absolute project root
 * @param {object} tree        the FULL directory tree from walkProject
 * @param {object[]} rustFeats features derived from the Cargo workspace ([] when there is none)
 */
export async function deriveFeatures(root, tree, rustFeats = []) {
  try {
    const declFile = path.join(root, ".phd-features.json");
    const text = readOwnFile(declFile, root);   // null: absent, or a link out of the project / to a file git does not track
    if (text === null) throw new Error("no declaration");
    const decl = JSON.parse(text);
    if (Array.isArray(decl)) return decl.filter((f) => f?.name && Array.isArray(f?.dirs))
      .map((f) => ({ name: String(f.name), tag: String(f.tag || f.name).toLowerCase(), dirs: f.dirs.map(String) }));
  } catch { /* derive heuristically */ }

  // a tree that begins at the `apps` of a bench: each of its folders is an app, whatever its name (#card1659)
  const srcName = tree.path ? null : ["src", "app", "lib", "packages"].find((s) => tree.children.some((c) => c.name === s));
  const base = srcName ? tree.children.find((c) => c.name === srcName) : tree;
  let generic = base.children
    .filter((c) => c.files > 0)
    .sort((a, b) => b.size - a.size)
    .slice(0, MAX_GENERIC)
    .map((c) => ({ name: c.name, tag: tagOf(c.name), dirs: [c.path] }));

  if (rustFeats.length) {
    const claimed = rustFeats.flatMap((f) => f.dirs);
    // Drop a folder feature a crate already covers — whether it sits inside the crate or merely contains it.
    generic = generic.filter((g) => !claimed.some((d) => within(g.dirs[0], d) || within(d, g.dirs[0])));
    const names = new Set(rustFeats.map((f) => f.name));
    generic = generic.filter((g) => !names.has(g.name));
  }
  return [...rustFeats, ...generic].slice(0, MAX_FEATURES);
}
