/**
 * A Frappe DocType definition (`<module>/doctype/<dt>/<dt>.json`, §4.2), read with a KEY WHITELIST:
 * `name`, `module`, `istable`, `issingle`, `is_submittable`, and `fields[].fieldname / fieldtype /
 * options / reqd` (at most 300 fields). No other value is read. `doctypeOf` is that reader, for the map
 * and for the list of what an app offers (`lib/index/frappeApi.mjs`, #card1670).
 *
 * `readDoctype` gives one `doctype` definition named by the DocType's name (`Sales Invoice` — names with
 * spaces pass `FW_NAME_RE`, up to 6 words), one `field` child per field named
 * `<DocType>.<fieldname>`, and pinned references to the DocTypes that `Link` and `Table` fields
 * point at. The record's provenance is `t: "json"`.
 * >>> RESTRICTION: the file is parsed as data only after the builder's size cap; a value that is
 * not the expected type is ignored, and no string other than the whitelisted ones reaches a name or
 * a signature (a DocType's `description`, `default` or `options` of a Select field never do).
 * >>> RESTRICTION: `doctypeOf` never answers a `description` or a `default` either: a key can stand there. `options` it answers
 * where they name something: the choices of a Select field, and what a link or a table points to. In any other type they are
 * HTML or code.
 */
import { cut, FLAG, looksSecret, looksTokenShaped, validDefName, validRefName } from "../engine/index.mjs";

const MAX_FIELDS = 300;
const PLAIN = /^[\p{L}\p{N}_ .-]{1,140}$/u;

const POINTS_TO = new Set(["Link", "Table", "Table MultiSelect", "Dynamic Link"]);
const MAX_CHOICES = 40, MAX_CHOICE = 60;

/**
 * @param {string} text
 * @returns {{ name: string, module: string | null, table: boolean, single: boolean, submittable: boolean, count: number,
 *   fields: Array<{ name: string, type: string | null, to: string | null, choices: string[], required: boolean }> } | null}
 *   null when it is not a DocType. `count`: all entries, also those whose name is none. The last of `choices` is "…" when there are more.
 *   Which names it takes is up to the caller: the map has room for six words, and the list of what an app offers for every name
 */
export function doctypeOf(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j) || j.doctype !== "DocType" && j.doctype !== undefined) return null;
  const name = typeof j.name === "string" ? j.name.trim() : "";
  if (!name || looksTokenShaped(name)) return null;
  const yes = (v) => v === 1 || v === true;
  const listed = Array.isArray(j.fields) ? j.fields.slice(0, MAX_FIELDS) : [], fields = [];
  for (const f of listed) {
    if (!f || typeof f !== "object") continue;
    const fn = typeof f.fieldname === "string" ? f.fieldname : "";
    if (!/^[a-z_][a-z0-9_]{0,139}$/i.test(fn)) continue;
    const type = typeof f.fieldtype === "string" && /^[A-Za-z ]{1,40}$/.test(f.fieldtype) ? f.fieldtype : null;
    const options = typeof f.options === "string" ? f.options.trim() : "";
    const all = type === "Select" ? options.split("\n").map((c) => c.trim()).filter(Boolean) : [];
    const choices = all.slice(0, MAX_CHOICES).map((c) => (looksSecret(c) ? "…" : cut(c, MAX_CHOICE)));
    if (all.length > MAX_CHOICES) choices.push("…");
    fields.push({ name: fn, type, to: POINTS_TO.has(type) && PLAIN.test(options) ? options : null, choices, required: yes(f.reqd) });
  }
  return {
    name, module: typeof j.module === "string" && PLAIN.test(j.module) ? j.module : null,
    table: yes(j.istable), single: yes(j.issingle), submittable: yes(j.is_submittable), count: listed.length, fields,
  };
}

/**
 * @param {string} text
 * @returns {{ defs: object[], refs: Map<string, object> } | null} null when it is not a DocType
 */
export function readDoctype(text) {
  const dt = doctypeOf(text);
  if (!dt || !validDefName(dt.name, "doctype", true)) return null;
  const { name } = dt;
  const lines = text.split("\n");
  const lineOf = (needle) => { const i = lines.findIndex((l) => l.includes(needle)); return i < 0 ? 1 : i + 1; };
  const parts = [`module ${dt.module ?? "?"}`, `${dt.count} fields`];
  if (dt.table) parts.push("child table");
  if (dt.single) parts.push("single");
  if (dt.submittable) parts.push("submittable");
  const defs = [{ name, kind: "doctype", line: lineOf(`"name": ${JSON.stringify(name)}`), end: lines.length, parent: -1, flags: FLAG.FRAMEWORK | FLAG.EXPORTED, doc: null, sig: `DocType "${name}" (${parts.join("; ")})`, framework: true }];
  const refs = new Map();
  const ref = (n, line) => {
    if (!validRefName(n) || n.split(" ").length > 6) return;
    const e = refs.get(n) || { bare: 0, member: 0, lines: [], pin: true };
    e.bare++;
    if (e.lines.length < 20 && !e.lines.includes(line)) e.lines.push(line);
    refs.set(n, e);
  };
  for (const { name: fn, type: ft, to } of dt.fields) {
    const line = lineOf(`"fieldname": ${JSON.stringify(fn)}`);
    const full = `${name}.${fn}`;
    if (validDefName(full, "field", true)) {
      defs.push({ name: full, kind: "field", line, end: line, parent: 0, flags: FLAG.FRAMEWORK | FLAG.EXPORTED | FLAG.MEMBER, doc: null, sig: `${fn}${ft ? ` (${ft})` : ""}`, framework: true });
    }
    if (to && ft !== "Dynamic Link") ref(to, line);      // a dynamic link names the field that holds the DocType
  }
  return { defs, refs };
}
