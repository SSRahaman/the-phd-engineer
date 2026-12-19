/**
 * A Frappe DocType definition (`<module>/doctype/<dt>/<dt>.json`, §4.2), read with a KEY WHITELIST:
 * `name`, `module`, `istable`, `issingle`, `is_submittable`, and `fields[].fieldname / fieldtype /
 * options` (at most 300 fields). No other value is read.
 *
 * It gives one `doctype` definition named by the DocType's name (`Sales Invoice` — names with
 * spaces pass `FW_NAME_RE`, up to 6 words), one `field` child per field named
 * `<DocType>.<fieldname>`, and pinned references to the DocTypes that `Link` and `Table` fields
 * point at. The record's provenance is `t: "json"`.
 * >>> RESTRICTION: the file is parsed as data only after the builder's size cap; a value that is
 * not the expected type is ignored, and no string other than the whitelisted ones reaches a name or
 * a signature (a DocType's `description`, `default` or `options` of a Select field never do).
 */
import { FLAG, validDefName, validRefName } from "../engine/index.mjs";

const MAX_FIELDS = 300;
const PLAIN = /^[\p{L}\p{N}_ .-]{1,140}$/u;

/**
 * @param {string} text
 * @returns {{ defs: object[], refs: Map<string, object> } | null} null when it is not a DocType
 */
export function readDoctype(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j) || j.doctype !== "DocType" && j.doctype !== undefined) return null;
  const name = typeof j.name === "string" ? j.name.trim() : "";
  if (!name || !validDefName(name, "doctype", true)) return null;
  const lines = text.split("\n");
  const lineOf = (needle) => { const i = lines.findIndex((l) => l.includes(needle)); return i < 0 ? 1 : i + 1; };
  const module = typeof j.module === "string" && PLAIN.test(j.module) ? j.module : null;
  const fields = Array.isArray(j.fields) ? j.fields.slice(0, MAX_FIELDS) : [];
  const parts = [`module ${module ?? "?"}`, `${fields.length} fields`];
  if (j.istable === 1 || j.istable === true) parts.push("child table");
  if (j.issingle === 1 || j.issingle === true) parts.push("single");
  if (j.is_submittable === 1 || j.is_submittable === true) parts.push("submittable");
  const defs = [{ name, kind: "doctype", line: lineOf(`"name": ${JSON.stringify(name)}`), end: lines.length, parent: -1, flags: FLAG.FRAMEWORK | FLAG.EXPORTED, doc: null, sig: `DocType "${name}" (${parts.join("; ")})`, framework: true }];
  const refs = new Map();
  const ref = (n, line) => {
    if (!validRefName(n) || n.split(" ").length > 6) return;
    const e = refs.get(n) || { bare: 0, member: 0, lines: [], pin: true };
    e.bare++;
    if (e.lines.length < 20 && !e.lines.includes(line)) e.lines.push(line);
    refs.set(n, e);
  };
  for (const f of fields) {
    if (!f || typeof f !== "object") continue;
    const fn = typeof f.fieldname === "string" ? f.fieldname : "";
    const ft = typeof f.fieldtype === "string" && /^[A-Za-z ]{1,40}$/.test(f.fieldtype) ? f.fieldtype : null;
    if (!/^[a-z_][a-z0-9_]{0,139}$/i.test(fn)) continue;
    const line = lineOf(`"fieldname": ${JSON.stringify(fn)}`);
    const full = `${name}.${fn}`;
    if (validDefName(full, "field", true)) {
      defs.push({ name: full, kind: "field", line, end: line, parent: 0, flags: FLAG.FRAMEWORK | FLAG.EXPORTED | FLAG.MEMBER, doc: null, sig: `${fn}${ft ? ` (${ft})` : ""}`, framework: true });
    }
    if ((ft === "Link" || ft === "Table" || ft === "Table MultiSelect") && typeof f.options === "string" && PLAIN.test(f.options.trim())) ref(f.options.trim(), line);
  }
  return { defs, refs };
}
