/**
 * What a Frappe app offers to everybody who builds on it (#card1670): each function with `@frappe.whitelist()` at the top level of
 * a module, also in an `if` or a `try` there, and its DocTypes with their fields. A phone app in front of the bench calls exactly these, and its Claude reads them
 * in the dashboard (`phd_app_api`) without the bench on that computer.
 *
 * >>> WHY the code map's pieces (`lib/codemap/extract`): strings and comments are masked there, and a decorator or a signature may
 * go over several lines. A second reader of Python would find other functions than the map does.
 * >>> RULE: a default is read from the mask in which the contents of every string are blank. A text there can be a key, so it never
 * gets as far as this list. The same for a field's `default` and `description` (`doctypeOf`).
 * >>> RESTRICTION: only files are read. No bench is started, no function called, no site and no database asked. What was made on a
 * site alone (a custom field, a server script) is not in a file, and not in this list.
 * >>> `lib/push.mjs` loads this file only where there is an app to read: the map's engine is not needed for any other project.
 */
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { listFiles, readBytes } from "../codemap/files.mjs";
import { cut, looksTokenShaped, scrubLiterals } from "../codemap/engine/index.mjs";
import { doctypeOf } from "../codemap/extract/doctype.mjs";
import { codeContext } from "../codemap/extract/regex.mjs";
import { docAbove, pyDocstring } from "../codemap/extract/sig.mjs";
import { runGit } from "../codemap/git.mjs";

/** For each app. The dashboard cuts at the same numbers (`src/lib/appApi.ts` there). */
export const API_LIMITS = Object.freeze({ functions: 300, docTypes: 200, fields: 80, args: 40, commits: 50 });
const MAX_TYPE = 120, MAX_DEFAULT = 60;
/** Another number when this file reads more or in another way: then every app is sent once more. */
const VERSION = 2;
/** Fields that hold no value. The answer of a site has none of them. */
const LAYOUT = new Set(["Section Break", "Column Break", "Tab Break", "HTML", "Button", "Image", "Fold", "Heading"]);
const VERBS = new Set(["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "QUERY"]);      // Frappe 16 knows QUERY: a GET with a body
/** What Frappe takes as the name of a DocType, and the signs that some older apps have in one. The dashboard has the same rule. */
const DOCTYPE_NAME = /^\p{L}[\p{L}\p{N}_ .&()/-]{0,139}$/u;

const shortHash = (s, length) => createHash("sha256").update(s).digest("hex").slice(0, length);
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const oneLine = (s) => s.replace(/\s+/g, " ").trim();

/** The parts between two brackets, by the commas that stand in no bracket of their own: `[from, to]` in the text. Those before the `:` of a `lambda` belong to it. */
function parts(code, open, close) {
  const out = [];
  let depth = 0, from = open + 1, lambdas = 0;
  for (let i = open + 1; i <= close; i++) {
    const c = code[i];
    if (!depth && c === "l" && /^lambda\b/.test(code.slice(i, i + 7)) && !/[\p{L}\p{N}_]/u.test(code[i - 1])) lambdas++;
    else if (!depth && c === ":" && lambdas) lambdas--;
    if (i === close || (c === "," && !depth && !lambdas)) { if (code.slice(from, i).trim()) out.push([from, i]); from = i + 1; }
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
  }
  return out;
}

/** Where `what` stands in this part, outside every bracket, or -1. A `=` that belongs to `==`, `<=` and the like is none. */
function at(code, [from, to], what) {
  let depth = 0;
  for (let i = from; i < to; i++) {
    const c = code[i];
    if (c === what && !depth && !(what === "=" && (code[i + 1] === "=" || "=!<>:".includes(code[i - 1])))) return i;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
  }
  return -1;
}

/** A default as the list shows it. `code` is the mask without the contents of strings, so an empty string is the only one it can tell. */
function defaultOf(code) {
  const s = oneLine(code.replace(/[rbuf]{0,2}("""|'''|"|')([ \n\r\t]*)\1/gi, (_, _quote, inside) => (inside ? '"…"' : '""')));
  return looksTokenShaped(s) ? "…" : cut(s, MAX_DEFAULT);
}

function argsOf({ code, nocom }, open, close) {
  const args = [];
  for (const [from, to] of parts(code, open, close)) {
    const colon = at(code, [from, to], ":"), equals = at(code, [from, to], "="), typed = colon >= 0 && (equals < 0 || colon < equals);
    const name = code.slice(from, typed ? colon : equals < 0 ? to : equals).trim();
    // `*` and `/` alone separate, and `*args` cannot be sent over HTTP. `**kwargs` can: it takes every other name.
    if (!/^(?:\*\*)?[\p{L}_][\p{L}\p{N}_]{0,99}$/u.test(name)) continue;
    const type = typed ? cut(scrubLiterals(oneLine(nocom.slice(colon + 1, equals < 0 ? to : equals)), "type", "python"), MAX_TYPE) : "";
    args.push({ name, ...(type && { type: looksTokenShaped(type) ? "…" : type }), ...(equals >= 0 && { default: defaultOf(code.slice(equals + 1, to)) }) });
  }
  return args.slice(0, API_LIMITS.args);
}

/** `whitelist(allow_guest=False, xss_safe=False, methods=None)`, given by name or in this order. */
function rulesOf({ code, nocom }, open, close) {
  const given = {};
  parts(code, open, close).forEach(([from, to], i) => {
    const equals = at(code, [from, to], "=");
    given[equals < 0 ? ["allow_guest", "xss_safe", "methods"][i] : code.slice(from, equals).trim()] = nocom.slice(equals < 0 ? from : equals + 1, to).trim();
  });
  const said = given.methods ?? "", verbs = [...said.matchAll(/["']([A-Za-z]{3,7})["']/g)].map((m) => m[1].toUpperCase()).filter((v) => VERBS.has(v));
  // A name instead of a list says at least where the answer stands. Nothing here means: each method Frappe takes.
  return { guest: ["True", "1"].includes(given.allow_guest), methods: verbs.length ? [...new Set(verbs)] : /^(?!None$)[A-Za-z_][\w.]{0,59}$/.test(said) ? [said] : [] };
}

/** The `def` that the decorator ending on this line belongs to. Other decorators and comments may stand between them. */
function nextDef({ code, codeLines, lineStarts, st }, from) {
  for (let i = from; i < codeLines.length; i++) {
    const line = codeLines[i];
    if (!line.trim() || st.parenAtLine[i] > 0 || line.trimStart()[0] === "@") continue;
    const m = /^[ \t]*(?:async[ \t]+)?def[ \t]+([\p{L}_][\p{L}\p{N}_]*)[ \t]*[[(]/u.exec(line), at = m && lineStarts[i] + m[0].length - 1;
    // `def first[T](rows: list[T])`: type parameters have brackets of their own
    return m && { name: m[1], line: i + 1, open: code[at] === "[" ? code.indexOf("(", st.parenClose.get(at) ?? code.length) : at };
  }
  return null;
}

const BLOCK = /^[ \t]*(?:(class|(?:async[ \t]+)?def)|if|elif|else|try|except|finally|(?:async[ \t]+)?(?:with|for)|while|match|case)\b/;
/**
 * Does Python run this line when it loads the module? An `if` at the top level holds such lines too. In a class it is a method, which is
 * called by its form and not by an address, and in a function nobody can call it.
 */
function runsAtTop({ codeLines, st, indentOf }, line) {
  let indent = indentOf(line);
  for (let i = line - 1; indent && i >= 0; i--) {
    // only the first line of a statement says something: not one in brackets, and not one after a line that ends with a backslash
    if (!codeLines[i].trim() || st.parenAtLine[i] || st.depthAtLine[i] || indentOf(i) >= indent || /\\$/.test(codeLines[i - 1] ?? "")) continue;
    const m = BLOCK.exec(codeLines[i]);
    if (m?.[1]) return false;
    if (m) indent = indentOf(i);
  }
  return !indent;
}

function functionsOf(text, file) {
  const module = file.replace(/\.py$/, "").replace(/\/__init__$/, "").split("/");
  if (!module.every((s) => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(s))) return [];      // Python cannot import it, so nobody can call it
  const ctx = codeContext(text, { lang: "python", rel: file }), found = new Map();
  for (const m of ctx.code.matchAll(/^[ \t]*@(?:frappe\.)?whitelist[ \t]*\(/gm)) {
    if (!runsAtTop(ctx, ctx.lineOf(m.index))) continue;
    const open = m.index + m[0].length - 1, close = ctx.st.parenClose.get(open);
    const def = close === undefined ? null : nextDef(ctx, ctx.lineOf(close) + 1), end = def && ctx.st.parenClose.get(def.open);
    if (!end) continue;
    const about = pyDocstring(ctx.lines, ctx.lineOf(end)) ?? docAbove(ctx.lines, def.line - 1, "py");
    found.set(def.name, { name: [...module, def.name].join("."), args: argsOf(ctx, def.open, end), ...rulesOf(ctx, open, close), about, file, line: def.line });
  }
  return [...found.values()];
}

function docTypeOf(text) {
  const dt = doctypeOf(text);
  if (!dt || !DOCTYPE_NAME.test(dt.name)) return null;
  const fields = dt.fields.filter((f) => !LAYOUT.has(f.type));
  return {
    name: dt.name, module: dt.module, single: dt.single, table: dt.table,
    fields: fields.slice(0, API_LIMITS.fields).map((f) => ({ name: f.name, type: f.type ?? "", ...(f.to && { to: f.to }), ...(f.choices.length && { choices: f.choices }), ...(f.required && { required: true }) })),
    more: Math.max(0, fields.length - API_LIMITS.fields),
  };
}

/**
 * `commits`: the last commits of this folder, the newest first, and when that one was made. By them the dashboard knows whether
 * this computer has pulled the work of another one, or only does not have it (`saveAppApi` there).
 * `--full-history`: without it Git follows one side of a merge alone when the folder is the same there.
 */
async function lastCommits(dir) {
  const { ok, out } = await runGit(dir, ["log", `-${API_LIMITS.commits}`, "--full-history", "--format=%H %cI", "--", "."]);
  const rows = ok ? out.trim().split("\n").map((l) => l.split(" ")).filter((r) => r.length === 2) : [], at = Date.parse(rows[0]?.[1]);
  return { commits: rows.map(([hash]) => hash.slice(0, 12)), commitAt: at ? new Date(at).toISOString() : null };
}

/**
 * Read the app `name` in `dir`, whose branch is `branch`. Both lists are in the order of the names: the dashboard compares two of them.
 * `mark` stands for the files as they are now (their names, sizes and times) and for the last commit. Null when it is the one in
 * `seen`: then no file was opened, and that is all that an answer of Claude costs where nobody touched the app.
 * >>> WHY the commit: it changes no file. The dashboard would go on thinking that another computer has the newer code.
 * `folder` stands for this copy of the app, without its path: the dashboard tells two copies on one computer apart by it.
 */
export async function readFrappeApi(dir, name, { branch = null, seen = null } = {}) {
  const [{ files }, { commits, commitAt }] = await Promise.all([listFiles(dir), lastCommits(dir)]), functions = [], docTypes = new Map();
  const read = files.filter((f) => f.rel.startsWith(`${name}/`) && (f.lang === "python" || f.lang === "json"));
  const mark = shortHash(JSON.stringify([VERSION, branch, commits[0] ?? null, read.map((f) => [f.rel, f.size, f.mtimeMs])]), 24);
  if (mark === seen) return null;
  for (const f of read) {
    const bytes = readBytes(f.abs);
    if (!bytes || (f.lang === "python" && !bytes.includes("whitelist"))) continue;      // most files of an app: read, and never taken apart
    if (f.lang === "python") functions.push(...functionsOf(bytes.toString("utf8"), f.rel));
    else { const dt = docTypeOf(bytes.toString("utf8")); if (dt) docTypes.set(dt.name, dt); }
  }
  const all = { functions: functions.sort(byName), docTypes: [...docTypes.values()].sort(byName) };
  return {
    mark, branch, commitAt, commits, folder: shortHash(await realpath(dir), 12), functions: all.functions.slice(0, API_LIMITS.functions), docTypes: all.docTypes.slice(0, API_LIMITS.docTypes),
    left: { functions: Math.max(0, all.functions.length - API_LIMITS.functions), docTypes: Math.max(0, all.docTypes.length - API_LIMITS.docTypes) },
  };
}
