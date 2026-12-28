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
import { printable } from "../log.mjs";
import { canRead, fileState, readOwnFile, whyNot } from "../safeFiles.mjs";
import { listed } from "../services.mjs";

const FILE = ".phd-features.json";
const MAX_GENERIC = 24;
const MAX_FEATURES = 200;   // the server keeps at most 300
export const tagOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "feature";

const within = (dir, parent) => dir === parent || dir.startsWith(parent + "/");

/** Where the first comma stands that has nothing after it before its list or object ends, or -1. One inside a text does not count. */
function commaTooMany(text) {
  let comma = -1, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === "\\") i++; else quoted = c !== '"'; }
    else if (c === ",") comma = i;
    else if (comma >= 0 && (c === "]" || c === "}")) return comma;
    else if (c.trim()) { comma = -1; quoted = c === '"'; }
  }
  return -1;
}

/** Why a text is no JSON, with the line. >>> WHY not the error alone: it names no place for a comma before a `]`, the most common slip. */
function slip(text, error) {
  if (!text.trim()) return "it is empty";
  const line = (i) => text.slice(0, i).split("\n").length, comma = commaTooMany(text);
  const at = Number(/position (\d+)/.exec(error.message)?.[1] ?? Infinity);
  if (comma >= 0 && (at === Infinity || (at > comma && !text.slice(comma + 1, at).trim()))) return `a comma too many in line ${line(comma)}`;
  return at === Infinity ? "it is not JSON" : `a mistake near line ${line(at)}`;
}

/**
 * The features that the project names itself, null without a file that can be used, and what of that file is not in the index.
 * >>> RULE (#card1797): that is said, with the entry or the line. One comma too many hid all features of a file, and nobody was told.
 */
function declared(root) {
  const file = path.join(root, FILE), text = readOwnFile(file, root)?.replace(/^\uFEFF/, "") ?? null, state = fileState(file, root);
  const none = (why) => ({ features: null, leftOut: [`${FILE} is not used: ${why}. Until that is corrected, the features are guessed from the folders`] });
  if (text === null) return state === "absent" ? { features: null, leftOut: [] } : none(canRead(state) ? "phd may not read it" : `it ${whyNot(file, root)}`);
  let entries;
  try { entries = JSON.parse(text); } catch (e) { return none(slip(text, e)); }
  if (!Array.isArray(entries)) return none('it must be a list, like [{ "name": "Checkout", "dirs": ["src/cart"] }]');
  const lacks = (f) => !f?.name ? "has no name" : !Array.isArray(f.dirs) ? 'has no list "dirs"' : null;
  const asText = (v) => typeof v === "object" ? JSON.stringify(v) : String(v);      // String() throws for an object with a `toString` of its own
  const wrong = entries.flatMap((f, i) => lacks(f) ? [`entry ${i + 1}${f?.name ? ` (${[...printable(asText(f.name))].slice(0, 60).join("")})` : ""} ${lacks(f)}`] : []);
  return {
    features: entries.filter((f) => !lacks(f)).map((f) => ({ name: asText(f.name), tag: asText(f.tag || f.name).toLowerCase(), dirs: f.dirs.map(asText) })),
    leftOut: wrong.length ? [`${FILE}: ${listed(wrong, 5)}, so ${wrong.length > 1 ? "they are" : "it is"} not in the index`] : [],
  };
}

/**
 * @param {string} root        absolute project root
 * @param {object} tree        the FULL directory tree from walkProject
 * @param {{ features: object[], found: number }} rust  what `rustFeatures` derived from the Cargo workspace
 * @returns {{ features: object[], found: number, leftOut: string[] }}  `found`: how many there are, with those that have no room.
 *   `leftOut`: sentences for the person or Claude who asked for the index
 */
export async function deriveFeatures(root, tree, rust = { features: [], found: 0 }) {
  const { features, leftOut } = declared(root);
  if (features) return { features, found: features.length, leftOut };

  // a tree that begins at the `apps` of a bench: each of its folders is an app, whatever its name (#card1659)
  const srcName = tree.path ? null : ["src", "app", "lib", "packages"].find((s) => tree.children.some((c) => c.name === s));
  const base = srcName ? tree.children.find((c) => c.name === srcName) : tree;
  const generic = base.children
    .filter((c) => c.files > 0)
    .sort((a, b) => b.size - a.size)
    .map((c) => ({ name: c.name, tag: tagOf(c.name), dirs: [c.path] }));

  // Drop a folder feature a crate already covers — whether it sits inside the crate or merely contains it.
  const claimed = rust.features.flatMap((f) => f.dirs), names = new Set(rust.features.map((f) => f.name));
  const free = (g) => !names.has(g.name) && !claimed.some((d) => within(g.dirs[0], d) || within(d, g.dirs[0]));
  return { features: [...rust.features, ...generic.slice(0, MAX_GENERIC).filter(free)].slice(0, MAX_FEATURES), found: rust.found + generic.filter(free).length, leftOut };
}
