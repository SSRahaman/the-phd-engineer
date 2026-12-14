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
 *
 * >>> RESTRICTION: a `CLAUDE.md`, `.claude/CLAUDE.md` or `.phd/SOP.md` that is a symbolic link,
 * or that really lives outside the project, is never read, rewritten or deleted
 * (lib/safeFiles.mjs). A repository could otherwise commit `CLAUDE.md -> ~/.ssh/id_ed25519` and
 * have the key copied into the working tree. `ensureImport` reports it as `skipped`, and the
 * caller tells the person to add the import line by hand.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileState } from "./safeFiles.mjs";
import { projectState, readState, updateState } from "./state.mjs";

export const SOP_REL = ".phd/SOP.md";
const BEGIN = "<!-- phd:begin — managed by phd (The PhD Engineer). This block is rewritten; edit the SOP in the dashboard. -->";
const END = "<!-- phd:end -->";
const BLOCK_RE = /<!-- phd:begin\b[^\n]*-->\n[\s\S]*?<!-- phd:end -->\n?/;

const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  // >>> "wx": a temp name committed to the repository as a link must not be written through.
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { flag: "wx" });
  renameSync(tmp, file);
}

/** Write `.phd/SOP.md` if its content differs. → true when the file changed. */
export function writeSop(root, markdown) {
  const file = path.join(root, SOP_REL);
  if (fileState(file, root) === "elsewhere") return false;   // a linked `.phd` or SOP.md: leave it alone
  const text = markdown.endsWith("\n") ? markdown : markdown + "\n";
  if (read(file) === text) return false;
  writeAtomic(file, text);
  return true;
}

/**
 * Which memory file carries the import: an existing `CLAUDE.md`, else an existing `.claude/CLAUDE.md`,
 * else a new `CLAUDE.md`. A top-level `CLAUDE.md` that is a link is `elsewhere`: it is not replaced.
 */
function memoryFile(root) {
  const top = path.join(root, "CLAUDE.md");
  const nested = path.join(root, ".claude", "CLAUDE.md");
  const topState = fileState(top, root);
  if (topState !== "absent") return { file: top, importLine: `@${SOP_REL}`, elsewhere: topState === "elsewhere" };
  if (fileState(nested, root) === "file") return { file: nested, importLine: `@../${SOP_REL}` };   // imports resolve relative to the importing file
  return { file: top, importLine: `@${SOP_REL}` };
}

const block = (importLine) => `${BEGIN}\n${importLine}\n${END}\n`;

/**
 * Make sure the project's CLAUDE.md imports `.phd/SOP.md`.
 * → `{ file, changed, skipped? }`. A hand-written import of the same file is respected (no block is
 * added). `skipped` (with `importLine`) means the memory file is a link or lives outside the
 * project: nothing was read or written, and the person has to add the line themselves.
 */
export function ensureImport(root) {
  const { file, importLine, elsewhere } = memoryFile(root);
  if (elsewhere) return { file, changed: false, skipped: `${path.relative(root, file)} is a symbolic link or points outside the project, so phd did not read or change it`, importLine };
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
    if (fileState(file, root) !== "file") continue;     // never rewrite or delete through a link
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
 * @returns {{ sopWritten: boolean, importAdded: boolean, importSkipped: null | { file: string, reason: string, importLine: string } }}
 */
export function applySop(root, projectId, briefing, env = process.env) {
  const out = { sopWritten: false, importAdded: false, importSkipped: null };
  const markdown = briefing?.sopMarkdown;
  const hash = typeof briefing?.sopHash === "string" ? briefing.sopHash : "";
  if (typeof markdown !== "string" || !markdown.trim()) return out;
  try {
    const stored = readState(env).projects[projectId]?.sop?.[root];
    if (stored !== hash || !existsSync(path.join(root, SOP_REL))) {
      out.sopWritten = writeSop(root, markdown);
      updateState((s) => { (projectState(s, projectId).sop ??= {})[root] = hash; }, env);
    }
    const imp = ensureImport(root);
    out.importAdded = imp.changed;
    if (imp.skipped) out.importSkipped = { file: imp.file, reason: imp.skipped, importLine: imp.importLine };
  } catch { /* read-only tree, odd permissions: the SessionStart brief still carried the SOP */ }
  return out;
}
