/**
 * `.phd/SOP.md` and the one line in `CLAUDE.md` that imports it — the third way the SOP reaches
 * Claude (after the SessionStart brief and the per-prompt digest), and the only one that works on
 * a machine where the hooks are not installed: Claude Code keeps CLAUDE.md, and what it imports,
 * in context for the whole session.
 *
 * >>> RULE: the dashboard is the source of truth. `.phd/SOP.md` is written VERBATIM from the
 * briefing's `sopMarkdown` whenever `sopHash` differs from the one stored for this checkout (or
 * the file is gone). Nobody edits it by hand — its first line says so.
 *
 * >>> RESTRICTION: in `CLAUDE.md` the agent owns exactly the block between its two markers.
 * Everything else in that file is the user's and is never rewritten, reordered or reformatted —
 * the block is appended once, replaced in place if it is stale, and removed alone by
 * `phd setup --remove` / `phd link --unlink`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectState, readState, updateState } from "./state.mjs";

export const SOP_REL = ".phd/SOP.md";
const BEGIN = "<!-- phd:begin — managed by phd (The PhD Engineer). This block is rewritten; edit the SOP in the dashboard. -->";
const END = "<!-- phd:end -->";
const BLOCK_RE = /<!-- phd:begin\b[^\n]*-->\n[\s\S]*?<!-- phd:end -->\n?/;

const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/** Write `.phd/SOP.md` if its content differs. → true when the file changed. */
export function writeSop(root, markdown) {
  const file = path.join(root, SOP_REL);
  const text = markdown.endsWith("\n") ? markdown : markdown + "\n";
  if (read(file) === text) return false;
  writeAtomic(file, text);
  return true;
}

/** Which memory file carries the import: an existing `CLAUDE.md`, else an existing `.claude/CLAUDE.md`, else a new `CLAUDE.md`. */
function memoryFile(root) {
  const top = path.join(root, "CLAUDE.md");
  const nested = path.join(root, ".claude", "CLAUDE.md");
  if (existsSync(top)) return { file: top, importLine: `@${SOP_REL}` };
  if (existsSync(nested)) return { file: nested, importLine: `@../${SOP_REL}` };   // imports resolve relative to the importing file
  return { file: top, importLine: `@${SOP_REL}` };
}

const block = (importLine) => `${BEGIN}\n${importLine}\n${END}\n`;

/**
 * Make sure the project's CLAUDE.md imports `.phd/SOP.md`.
 * → `{ file, changed }`. A hand-written import of the same file is respected (no block is added).
 */
export function ensureImport(root) {
  const { file, importLine } = memoryFile(root);
  const cur = read(file);
  if (cur === null) { writeAtomic(file, block(importLine)); return { file, changed: true }; }
  const want = block(importLine);
  const m = BLOCK_RE.exec(cur);
  if (m) {
    if (m[0].trimEnd() === want.trimEnd()) return { file, changed: false };
    writeAtomic(file, cur.slice(0, m.index) + want + cur.slice(m.index + m[0].length));
    return { file, changed: true };
  }
  if (cur.split(/\r?\n/).some((l) => l.trim() === importLine)) return { file, changed: false };
  const sep = cur.length === 0 ? "" : cur.endsWith("\n\n") ? "" : cur.endsWith("\n") ? "\n" : "\n\n";
  writeAtomic(file, cur + sep + want);
  return { file, changed: true };
}

/** Take the managed block out of the project's memory file(s); delete a CLAUDE.md that held nothing else. */
export function removeImport(root) {
  let removed = false;
  for (const file of [path.join(root, "CLAUDE.md"), path.join(root, ".claude", "CLAUDE.md")]) {
    const cur = read(file);
    const m = cur === null ? null : BLOCK_RE.exec(cur);
    if (!m) continue;
    const next = (cur.slice(0, m.index).replace(/\n+$/, "\n") + cur.slice(m.index + m[0].length)).replace(/^\n+$/, "");
    if (next.trim() === "") rmSync(file, { force: true }); else writeAtomic(file, next);
    removed = true;
  }
  return removed;
}

/**
 * Apply a briefing to a checkout: refresh `.phd/SOP.md` when the SOP changed, and keep the import.
 * Never throws — a read-only checkout must not break the hook that called this.
 * @returns {{ sopWritten: boolean, importAdded: boolean }}
 */
export function applySop(root, projectId, briefing, env = process.env) {
  const out = { sopWritten: false, importAdded: false };
  const markdown = briefing?.sopMarkdown;
  const hash = typeof briefing?.sopHash === "string" ? briefing.sopHash : "";
  if (typeof markdown !== "string" || !markdown.trim()) return out;
  try {
    const stored = readState(env).projects[projectId]?.sop?.[root];
    if (stored !== hash || !existsSync(path.join(root, SOP_REL))) {
      out.sopWritten = writeSop(root, markdown);
      updateState((s) => { (projectState(s, projectId).sop ??= {})[root] = hash; }, env);
    }
    out.importAdded = ensureImport(root).changed;
  } catch { /* read-only tree, odd permissions: the SessionStart brief still carried the SOP */ }
  return out;
}
