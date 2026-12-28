/**
 * The texts the map prints (§7, §11.3), and the budgets that bound them (§7.1).
 *
 * >>> RULE: every string here that the design calls exact is copied character for character
 * (`test/codemap-render.test.mjs` compares them whole on the five-file fixture). A budget covers
 * the WHOLE emitted string: header, rows, the truncation line and any note. Truncation is always
 * disclosed in the last line.
 * >>> RULE: hook text carries only names, kinds, paths, numbers and `short` signatures — never a
 * doc line or a full signature (§15.3); those appear only in tool answers.
 * >>> RESTRICTION: pure; the dashboard runs a copy. No clock: `now` comes from the caller.
 */
import { BUDGETS } from "./contract.mjs";
import { printableText } from "./names.mjs";

export const READ_RULE = "Read with offset=<first line> and limit=<last − first + 1>.";

/** "12s", "5 min", "3 h", "2 d" — the age words of §7.7 and §11.3. */
export function formatAge(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

/** "1 file", "3 files". Many: with an "s", or as given. */
export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The first 8 hex of a commit; a map built outside git has none. */
export const sha8 = (commit) => (commit ? String(commit).slice(0, 8) : "no-git");

/** §7.7: the snapshot predates the last HEAD change. */
export const staleNote = (ageMs) => `(map ${formatAge(ageMs)} old; refreshing)`;
/** §7.7: the hosted map and the checkout asking differ. */
export const checkoutNote = (mapCommit, headCommit) => `(map @${sha8(mapCommit)}, this checkout @${sha8(headCommit)} — lines may have moved; confirm with Read)`;
/** §7.7: no map for this project (or app) yet. */
export const noMapText = (project, app) => `No code map for ${printableText(project)}${app ? ` app ${printableText(app)}` : ""} yet. On a machine with the code linked, run: phd map`;

/** `{ · app {app}}{ · {part}/} @ {sha8}{ +{n} uncommitted}` — shared by the tool header and §7.3. */
function where(h) {
  return `${h.app ? ` · app ${printableText(h.app)}` : ""}${h.part ? ` · ${printableText(h.part)}/` : ""} @ ${sha8(h.commit)}${h.dirty > 0 ? ` +${h.dirty} uncommitted` : ""}`;
}

/** §11.3 header of every tool answer. */
export function headerText(h, now = Date.parse(h.builtAt)) {
  const age = formatAge(now - Date.parse(h.builtAt));
  const source = h.source === "local" ? "local working tree" : `uploaded ${age} ago${h.device ? ` from ${printableText(h.device)}` : ""}`;
  return `Code map ${printableText(h.project)}${where(h)} · ${source}${h.note ? ` ${h.note}` : ""}`;
}

/** `{line}-{end}`, or `{line}` when the definition is one line (hook form, §7.2). */
export const hookRange = (line, end) => (end === line ? `${line}` : `${line}-${end}`);
export const hookRow = (d) => `  ${hookRange(d.line, d.end)} ${d.kind} ${d.short}`;
export const fileHeader = (path, doc) => `${path}${doc ? ` — doc ${doc}` : ""}`;
/** Tool form (§7.2): `{path}:{line}-{end} {kind} {qualified} — {sig}`. */
export const toolRow = (h) => `${h.path}:${h.line}-${h.end} ${h.kind} ${h.qualified} — ${h.sig}`;

/**
 * Greedy fill (§7.1): items in score order, each costing its row plus its file's header the first
 * time that file appears; filling stops after 20 consecutive items that do not fit. Returns the
 * chosen files in the order of their best row, each with its rows in line order.
 * @param {Array<{ path: string, doc: string | null, line: number, end: number, kind: string, short: string }>} items
 */
export function packRows(items, budget) {
  const files = new Map();
  let used = 0;
  let misses = 0;
  for (const it of items) {
    const known = files.has(it.path);
    const cost = hookRow(it).length + 1 + (known ? 0 : fileHeader(it.path, it.doc).length + 1);
    if (used + cost > budget) {
      if (++misses >= BUDGETS.MISSES_BEFORE_STOP) break;
      continue;
    }
    misses = 0;
    used += cost;
    if (!known) files.set(it.path, { path: it.path, doc: it.doc, rows: [] });
    files.get(it.path).rows.push(it);
  }
  const out = [...files.values()];
  for (const f of out) f.rows.sort((a, b) => a.line - b.line || a.end - b.end);
  return { files: out, used };
}

export const hookLines = (files) => files.flatMap((f) => [fileHeader(f.path, f.doc), ...f.rows.map(hookRow)]);

/**
 * Cap a tool answer at `cap` chars (the whole string). Lines are dropped from the end and one line
 * says so; the design names no text for this, so it says what to do (README.md, "Choices").
 */
export function capText(lines, cap = BUDGETS.TOOL_CHARS) {
  const whole = lines.join("\n");
  if (whole.length <= cap) return whole;
  const kept = [...lines];
  const tail = (n) => `… ${n} more lines cut at ${cap} characters — pass a smaller max or a path`;
  const room = cap - 1 - tail(lines.length).length;
  while (kept.length > 1 && kept.join("\n").length > room) kept.pop();
  return [...kept, tail(lines.length - kept.length)].join("\n").slice(0, cap);
}
