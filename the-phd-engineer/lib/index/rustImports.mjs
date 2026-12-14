/**
 * Rust import parsing for the dependency graph: which module, or which other workspace crate, a
 * `.rs` file reaches into.
 *
 * Three things produce an edge:
 *   · `use crate::a::b::C;`  (also grouped: `use crate::{a::X, b::{Y, Z}};`, and `self::` / `super::`)
 *   · `mod foo;`             (a file module declared by its parent — not an inline `mod foo { … }`)
 *   · `use other_crate::…;`  / `extern crate other_crate;` where `other_crate` is a workspace crate
 * A fully qualified path used inline (`crate::db::connect()`, `other_crate::Config`) counts too,
 * once per file — it is the same dependency written without a `use`.
 *
 * >>> WHY targets are FOLDER PATHS and not module names: the graph is aggregated to features by
 * path prefix (lib/index/depgraph.mjs → `featureOf`), the same way JS and Python imports are. So
 * `crate::db::Pool` becomes `<crate dir>/src/db/Pool`, which falls inside the `db` module's
 * folder feature — or, when `db` is a single file, inside the crate's own.
 *
 * >>> RESTRICTION: this is a reader of well-formed source, not a Rust parser. Comments are
 * stripped first (doc comments are full of example `use` lines that are not imports); macros that
 * generate paths are not expanded. A missed edge is acceptable; an invented one is not.
 */

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");

/** `a::{b, c::{d, e as f}}` → ["a::b", "a::c::d", "a::c::e"] */
export function expandUseTree(tree) {
  const out = [];
  const walk = (prefix, t) => {
    t = t.trim();
    const open = t.indexOf("{");
    if (open < 0) {
      const p = (prefix + t).replace(/\s+as\s+\w+\s*$/, "").replace(/\s+/g, "");
      // `a::{self, b}` names the module `a` itself
      if (p) out.push(p.replace(/^::/, "").replace(/::self$/, "").replace(/::$/, ""));
      return;
    }
    let depth = 0, close = -1;
    for (let i = open; i < t.length; i++) {
      if (t[i] === "{") depth++;
      else if (t[i] === "}" && --depth === 0) { close = i; break; }
    }
    if (close < 0) return;   // unbalanced — not a use tree we can read
    const head = prefix + t.slice(0, open);
    let part = "", level = 0;
    for (const ch of t.slice(open + 1, close)) {
      if (ch === "{") level++;
      if (ch === "}") level--;
      if (ch === "," && level === 0) { walk(head, part); part = ""; } else part += ch;
    }
    if (part.trim()) walk(head, part);
  };
  walk("", tree);
  return out;
}

/** The module path a file IS, inside its crate: src/a/b.rs → [a, b]; src/a/mod.rs → [a]; src/lib.rs → []. */
function modulePath(crate, rel) {
  const inner = crate.dir ? rel.slice(crate.dir.length + 1) : rel;
  if (!inner.startsWith("src/")) return null;            // tests/, benches/, examples/, build.rs: their own crate roots
  let parts = inner.slice(4).replace(/\.rs$/, "").split("/");
  if (parts[0] === "bin") return [];                      // every src/bin target is a crate root of its own
  const last = parts[parts.length - 1];
  if (last === "mod" || (parts.length === 1 && (last === "lib" || last === "main"))) parts = parts.slice(0, -1);
  return parts;
}

const inCrate = (crate, segs) => [crate.dir, "src", ...segs].filter(Boolean).join("/");

function resolve(segs, crate, modPath, ctx) {
  const head = segs[0];
  if (head === "crate") return modPath !== null && segs.length > 1 ? inCrate(crate, segs.slice(1)) : null;
  if (head === "self" || head === "super") {
    if (modPath === null) return null;
    const base = [...modPath];
    let k = 0;
    for (; segs[k] === "self" || segs[k] === "super"; k++) {
      if (segs[k] === "super") { if (!base.length) return null; base.pop(); }
    }
    const full = [...base, ...segs.slice(k)];
    return full.length ? inCrate(crate, full) : null;
  }
  const other = ctx.byIdent.get(head);
  return other ? inCrate(other, segs.slice(1)) : null;
}

/**
 * @param {string} content  a `.rs` file
 * @param {string} rel      its repo-relative path
 * @param {{ crates: object[], byIdent: Map<string, object> }} ctx   from `rustContext()`
 * @returns {string[]} repo-relative folder paths this file depends on
 */
export function parseRustDeps(content, rel, ctx) {
  if (!ctx) return [];
  const crate = ctx.crates.find((c) => !c.dir || rel === c.dir || rel.startsWith(c.dir + "/"));
  if (!crate) return [];
  const modPath = modulePath(crate, rel);
  const src = stripComments(content);
  const deps = [];
  const add = (segs) => { const t = resolve(segs, crate, modPath, ctx); if (t) deps.push(t); };

  let rest = src.replace(/\b(?:pub(?:\s*\([^)]*\))?\s+)?use\s+([^;]+);/g, (_m, tree) => {
    for (const p of expandUseTree(tree)) add(p.split("::"));
    return " ";
  });
  rest = rest.replace(/\bextern\s+crate\s+([A-Za-z_]\w*)/g, (_m, name) => { add([name]); return " "; });

  if (modPath !== null) {
    for (const m of rest.matchAll(/^[ \t]*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/gm)) deps.push(inCrate(crate, [...modPath, m[1]]));
  }

  // inline qualified paths — once per file per target
  const inline = new Set();
  ctx.inlineRe ??= new RegExp(`(?<![\\w:])(${["crate", ...ctx.byIdent.keys()].map((n) => n.replace(/[^\w]/g, "")).filter(Boolean).join("|")})::([A-Za-z_]\\w*)`, "g");
  for (const m of rest.matchAll(ctx.inlineRe)) {
    const t = resolve([m[1], m[2]], crate, modPath, ctx);
    if (t) inline.add(t);
  }
  return [...deps, ...inline];
}
