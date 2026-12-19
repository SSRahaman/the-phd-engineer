/**
 * Import statements as written (§2.5), per language, for `resolve.mjs` to turn into files once the
 * whole file list is known. Each is `{ s, kind, names, ns, line }`:
 * - `s`: the specifier exactly as written (never stored: §2.5 keeps only resolved paths in `imp`
 *   and package names in `ext`);
 * - `kind`: `import` | `reexport` | `reexportAll` | `require` | `dynamic` | `side` | `from` (Python)
 *   | `module` (Python `import a.b`) | `go` | `use` (Rust text) | `java` | `using` | `dart` | `php`
 *   | `include` | `require_relative` | `swift`;
 * - `names`: `[imported, local]` pairs (`import {A as B}` gives `["A", "B"]`, §2.5 rule 6);
 * - `ns`: the local name of a namespace import (`import * as ns`, Python `import a.b as m`), so
 *   `ns.x` can count as a reference to `x` in that module (§2.5 rule 5).
 * The import statements' text ranges are returned too: the identifier scan skips them (a name in
 * an import clause is a binding, not a use).
 */

const JS_LIKE = new Set(["typescript", "tsx", "javascript"]);

/** `{ a, b as c, type d, default as e }` → [["a","a"],["b","c"],["d","d"],["default","e"]] */
function namedList(body) {
  const out = [];
  for (let part of body.split(",")) {
    part = part.trim().replace(/^type\s+/, "");
    if (!part) continue;
    const m = /^([A-Za-z_$][\w$]*|"[^"]*"|'[^']*')(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
    if (m) out.push([m[1].replace(/^["']|["']$/g, ""), m[2] || m[1]]);
  }
  return out;
}

/**
 * @param {{ lang: string, nocom: string, code: string, lineOf: (off: number) => number }} ctx
 * @returns {{ imports: object[], spans: Array<[number, number]> }}
 */
export function importsOf(ctx) {
  const { lang, nocom, lineOf } = ctx;
  const imports = [];
  const spans = [];
  const add = (m, imp) => { imports.push({ ...imp, line: lineOf(m.index) + 1 }); spans.push([m.index, m.index + m[0].length]); };

  if (JS_LIKE.has(lang)) {
    for (const m of nocom.matchAll(/^[ \t]*import\s+(?:type\s+)?([\w$*{}\s,]+?)\s+from\s*(["'])([^"'\n]+)\2/gm)) {
      const clause = m[1].trim();
      const names = [];
      let ns = null;
      let def = null;
      const brace = /\{([^}]*)\}/.exec(clause);
      if (brace) names.push(...namedList(brace[1]));
      const star = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause);
      if (star) ns = star[1];
      const d = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause);
      if (d) def = d[1];
      if (def) names.push(["default", def]);
      add(m, { s: m[3], kind: "import", names, ns });
    }
    for (const m of nocom.matchAll(/^[ \t]*import\s*(["'])([^"'\n]+)\1/gm)) add(m, { s: m[2], kind: "side", names: [], ns: null });
    for (const m of nocom.matchAll(/^[ \t]*export\s+(?:type\s+)?\*\s*(?:as\s+([A-Za-z_$][\w$]*)\s*)?from\s*(["'])([^"'\n]+)\2/gm)) add(m, { s: m[3], kind: m[1] ? "reexport" : "reexportAll", names: m[1] ? [["*", m[1]]] : [], ns: m[1] || null });
    for (const m of nocom.matchAll(/^[ \t]*export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*(["'])([^"'\n]+)\2/gm)) add(m, { s: m[3], kind: "reexport", names: namedList(m[1]), ns: null });
    for (const m of nocom.matchAll(/\b(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*require\(\s*(["'])([^"'\n]+)\2\s*\)/g)) {
      const b = m[1].startsWith("{") ? namedList(m[1].slice(1, -1).replace(/:\s*/g, " as ")) : [];
      add(m, { s: m[3], kind: "require", names: b, ns: m[1].startsWith("{") ? null : m[1] });
    }
    for (const m of nocom.matchAll(/\brequire\(\s*(["'])([^"'\n]+)\1\s*\)/g)) if (!imports.some((i) => i.s === m[2] && i.kind === "require")) imports.push({ s: m[2], kind: "side", names: [], ns: null, line: lineOf(m.index) + 1 });
    for (const m of nocom.matchAll(/\bimport\(\s*(["'])([^"'\n]+)\1\s*\)/g)) imports.push({ s: m[2], kind: "dynamic", names: [], ns: null, line: lineOf(m.index) + 1 });
  } else if (lang === "python") {
    for (const m of nocom.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)/gm)) {
      const body = m[2].replace(/[()\\\n]/g, " ");
      add(m, { s: m[1], kind: "from", names: namedList(body.replace(/\s+as\s+/g, " as ")).filter(([a]) => a !== "*"), ns: null, star: /(^|,)\s*\*\s*(,|$)/.test(body) });
    }
    for (const m of nocom.matchAll(/^[ \t]*import[ \t]+([\w., \t]+(?:[ \t]+as[ \t]+\w+)?)/gm)) {
      for (const part of m[1].split(",")) {
        const p = /^\s*([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(part);
        if (p) imports.push({ s: p[1], kind: "module", names: [], ns: p[2] || p[1].split(".")[0], line: lineOf(m.index) + 1 });
      }
      spans.push([m.index, m.index + m[0].length]);
    }
  } else if (lang === "go") {
    for (const m of nocom.matchAll(/^import[ \t]+(?:([\w.]+)[ \t]+)?"([^"\n]+)"/gm)) add(m, { s: m[2], kind: "go", names: [], ns: m[1] || null });
    for (const m of nocom.matchAll(/^import[ \t]*\(([^)]*)\)/gm)) {
      for (const q of m[1].matchAll(/(?:([\w.]+)[ \t]+)?"([^"\n]+)"/g)) imports.push({ s: q[2], kind: "go", names: [], ns: q[1] || null, line: lineOf(m.index) + 1 });
      spans.push([m.index, m.index + m[0].length]);
    }
  } else if (lang === "rust") {
    // the statements `lib/index/rustImports.mjs` reads, kept as text and resolved with the crate list
    const parts = [];
    for (const m of nocom.matchAll(/\b(?:pub(?:\s*\([^)]*\))?\s+)?use\s+[^;]+;|\bextern\s+crate\s+\w+|^[ \t]*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+\w+\s*;/gm)) { parts.push(m[0].trim()); spans.push([m.index, m.index + m[0].length]); }
    for (const m of ctx.code.matchAll(/(?<![\w:])(?:crate|super|self|[a-z_]\w*)::[A-Za-z_]\w*/g)) parts.push(m[0]);
    if (parts.length) imports.push({ s: parts.join("\n"), kind: "use", names: [], ns: null, line: 1 });
  } else if (lang === "java" || lang === "kotlin") {
    for (const m of nocom.matchAll(/^[ \t]*package[ \t]+([\w.]+)/gm)) add(m, { s: m[1], kind: "package", names: [], ns: null });
    for (const m of nocom.matchAll(/^[ \t]*import[ \t]+(?:static[ \t]+)?([\w.]+(?:\.\*)?)(?:[ \t]+as[ \t]+(\w+))?/gm)) add(m, { s: m[1], kind: "java", names: m[2] ? [[m[1].split(".").pop(), m[2]]] : [], ns: null });
  } else if (lang === "c_sharp") {
    for (const m of nocom.matchAll(/^[ \t]*(?:global[ \t]+)?using[ \t]+(?:static[ \t]+)?([\w.]+)[ \t]*;/gm)) add(m, { s: m[1], kind: "using", names: [], ns: null });
  } else if (lang === "dart") {
    for (const m of nocom.matchAll(/^[ \t]*(?:import|export)[ \t]+(["'])([^"'\n]+)\1(?:[ \t]+as[ \t]+(\w+))?/gm)) add(m, { s: m[2], kind: "dart", names: [], ns: m[3] || null });
  } else if (lang === "php") {
    for (const m of nocom.matchAll(/^[ \t]*use[ \t]+(?:function[ \t]+|const[ \t]+)?([\w\\]+)(?:[ \t]+as[ \t]+(\w+))?[ \t]*;/gm)) add(m, { s: m[1], kind: "php", names: [[m[1].split("\\").pop(), m[2] || m[1].split("\\").pop()]], ns: null });
    for (const m of nocom.matchAll(/^[ \t]*use[ \t]+([\w\\]+)\\\{([^}]*)\}[ \t]*;/gm)) {
      for (const n of m[2].split(",").map((x) => x.trim()).filter(Boolean)) imports.push({ s: `${m[1]}\\${n.split(/\s+as\s+/)[0]}`, kind: "php", names: [], ns: null, line: lineOf(m.index) + 1 });
      spans.push([m.index, m.index + m[0].length]);
    }
    for (const m of nocom.matchAll(/\b(?:require|include)(?:_once)?\s*\(?\s*(?:__DIR__\s*\.\s*)?(["'])([^"'\n]+\.php)\1/g)) imports.push({ s: m[2], kind: "include", names: [], ns: null, line: lineOf(m.index) + 1 });
  } else if (lang === "ruby") {
    for (const m of nocom.matchAll(/^[ \t]*require_relative[ \t(]+(["'])([^"'\n]+)\1/gm)) add(m, { s: m[2], kind: "require_relative", names: [], ns: null });
    for (const m of nocom.matchAll(/^[ \t]*require[ \t(]+(["'])([^"'\n]+)\1/gm)) add(m, { s: m[2], kind: "require", names: [], ns: null });
  } else if (lang === "c" || lang === "cpp") {
    for (const m of nocom.matchAll(/^[ \t]*#[ \t]*include[ \t]*"([^"\n]+)"/gm)) add(m, { s: m[1], kind: "include", names: [], ns: null });
    for (const m of nocom.matchAll(/^[ \t]*#[ \t]*include[ \t]*<([^>\n]+)>/gm)) add(m, { s: m[1], kind: "system", names: [], ns: null });
  } else if (lang === "swift") {
    for (const m of nocom.matchAll(/^[ \t]*(?:@testable[ \t]+)?import[ \t]+(?:(?:struct|class|enum|protocol|func|var|let|typealias)[ \t]+)?([\w.]+)/gm)) add(m, { s: m[1], kind: "swift", names: [], ns: null });
  }
  spans.sort((a, b) => a[0] - b[0]);
  return { imports, spans };
}
