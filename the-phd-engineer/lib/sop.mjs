/**
 * `.phd/SOP.md` and the one line in `CLAUDE.md` that imports it — the third way the SOP reaches
 * Claude (after the SessionStart brief and the per-prompt digest), and the only one that works on
 * a machine where the hooks are not installed: Claude Code keeps CLAUDE.md, and what it imports,
 * in context for the whole session.
 *
 * >>> RULE: the dashboard is the source of truth. `.phd/SOP.md` is written VERBATIM from the
 * briefing's `sopMarkdown` whenever `sopHash` differs from the one stored for this checkout (or
 * the file is gone). Nobody edits it by hand — its first line says so. When Git brings another text
 * meanwhile, as in a branch, the file stays as Git has it, and the brief says which rules count
 * (`otherSop`). Written again at every start, a file that nobody changed would stop the next
 * `git switch` or `git merge` (#card1717).
 *
 * >>> RESTRICTION: in `CLAUDE.md` the agent owns exactly the block between its two markers.
 * Everything else in that file is the user's and is never rewritten, reordered or reformatted —
 * the block is appended once, replaced in place if it is stale, and removed alone by
 * `phd setup --remove` / `phd link --unlink`.
 *
 * >>> RESTRICTION: a `CLAUDE.md`, `.claude/CLAUDE.md` or `.phd/SOP.md` that is a symbolic link, or
 * that sits in a linked folder (`.phd -> docs`, `.claude -> notes`), is NEVER rewritten or
 * deleted, and one that really lives outside the project (or is not a regular file) is not even
 * read (lib/safeFiles.mjs). A repository could otherwise commit
 * `CLAUDE.md -> ~/.ssh/id_ed25519` and have the key copied into the working tree, or have a
 * rewrite replace a file elsewhere. A link that stays inside the checkout to a `.md` file git
 * tracks (`CLAUDE.md -> AGENTS.md`) IS read, so a line the person added by hand is seen; a link to
 * anything else in the checkout (`CLAUDE.md -> .env`) is not even read. `ensureImport` reports a memory
 * file it may not change, and that does not import the SOP yet, as `skipped`; the caller tells the
 * person to add the import line by hand.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { findLink, onlyOnBranch } from "./project.mjs";
import { canRead, fileState, readOwnFile, whyNot } from "./safeFiles.mjs";
import { projectState, readState, updateState } from "./state.mjs";

export const SOP_REL = ".phd/SOP.md";
const BEGIN = "<!-- phd:begin — managed by phd (The PhD Engineer). This block is rewritten; edit the SOP in the dashboard. -->";
const END = "<!-- phd:end -->";
const BLOCK_RE = /<!-- phd:begin\b[^\n]*-->\n[\s\S]*?<!-- phd:end -->\n?/;
/** Also with the line ends that Git writes on Windows. Only for taking it out: with this, `ensureImport` would mix both kinds in one file. */
const ANY_BLOCK_RE = /<!-- phd:begin\b[^\n]*-->\r?\n[\s\S]*?<!-- phd:end -->(\r?\n)?/;

const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  // >>> "wx": a temp name committed to the repository as a link must not be written through.
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { flag: "wx" });
  renameSync(tmp, file);
}

const asFile = (markdown) => (markdown.endsWith("\n") ? markdown : markdown + "\n");

/** Write `.phd/SOP.md` if its content differs. → true when the file changed. */
export function writeSop(root, markdown) {
  const file = path.join(root, SOP_REL);
  const state = fileState(file, root);
  if (state !== "file" && state !== "absent") return false;   // a linked `.phd` or SOP.md: leave it alone
  const text = asFile(markdown);
  if (read(file) === text) return false;
  writeAtomic(file, text);
  return true;
}

/** Is `.phd/SOP.md` here the one that phd wrote? Not a link, and not a text that somebody put in its place: the first line tells. */
export const hasSop = (root) => fileState(path.join(root, SOP_REL), root) === "file" && /^<!-- Managed by the PhD Engineer dashboard\b/.test(read(path.join(root, SOP_REL)) ?? "");

/** Does `.phd/SOP.md` here hold other rules than the briefing? Git on Windows may end its lines in another way: that is no other rule. */
export function otherSop(root, { sopMarkdown } = {}) {
  const text = typeof sopMarkdown === "string" && sopMarkdown.trim() ? readOwnFile(path.join(root, SOP_REL), root) : null;
  return text !== null && text.replace(/\r\n/g, "\n") !== asFile(sopMarkdown);
}

/** Take the file away again, and `.phd` when nothing else is in it: for a folder that is unlinked, and for an app that got the rules of its bench by mistake (#card1657). */
export function removeSop(root) {
  const file = path.join(root, SOP_REL);
  if (!hasSop(root)) return;
  rmSync(file, { force: true });
  try { rmdirSync(path.dirname(file)); } catch { /* something of the person's is in it */ }
}

const hasImport = (text, importLine) => text.split(/\r?\n/).some((l) => l.trim() === importLine);

/**
 * Which memory file carries the import: an existing `CLAUDE.md`, else an existing `.claude/CLAUDE.md`,
 * else a new `CLAUDE.md`. `state` is its `fileState`: only "file" and "absent" may be written; a
 * top-level `CLAUDE.md` that is anything else is not replaced.
 */
function memoryFile(root) {
  const top = path.join(root, "CLAUDE.md");
  const nested = path.join(root, ".claude", "CLAUDE.md");
  const topState = fileState(top, root);
  if (topState !== "absent") return { file: top, importLine: `@${SOP_REL}`, state: topState };
  // imports resolve relative to the importing file. A nested file that is a link is used only when it
  // already imports the SOP; otherwise a new, plain top-level CLAUDE.md carries the import.
  const nestedLine = `@../${SOP_REL}`;
  const nestedState = fileState(nested, root);
  if (nestedState === "file") return { file: nested, importLine: nestedLine, state: nestedState };
  if (nestedState === "link" && hasImport(readOwnFile(nested, root) ?? "", nestedLine)) return { file: nested, importLine: nestedLine, state: nestedState };
  return { file: top, importLine: `@${SOP_REL}`, state: "absent" };
}

/**
 * Does the project's memory file import the SOP, and can phd keep it that way? — what `phd doctor`
 * shows. → `{ file, importLine, present, writable, readable, why }`: `present` is read through a
 * link that stays inside the checkout too; `readable` false means phd does not even read the file
 * (a link to `.env`, a folder); `why` says what the file is when phd may not change it.
 */
export function importState(root) {
  const { file, importLine, state } = memoryFile(root);
  const text = canRead(state) ? readOwnFile(file, root) : null;
  return { file, importLine, present: text !== null && hasImport(text, importLine), writable: state === "file" || state === "absent", readable: canRead(state) || state === "absent", why: state === "file" || state === "absent" ? null : whyNot(file, root) };
}

const block = (importLine) => `${BEGIN}\n${importLine}\n${END}\n`;

/**
 * Make sure the project's CLAUDE.md imports `.phd/SOP.md`.
 * → `{ file, changed, skipped? }`. A hand-written import of the same file is respected (no block is
 * added). `skipped` (with `importLine`) means the memory file is one phd may not change (a link,
 * a folder, a file outside the project) and does not import the SOP yet: nothing was written, and
 * the person has to add the line themselves. Once they have (through a link that stays inside the
 * checkout), it is no longer `skipped`.
 */
export function ensureImport(root) {
  const { file, importLine, state } = memoryFile(root);
  if (state !== "file" && state !== "absent") {
    // >>> read-only: a link inside the checkout is read (the person may have added the line by hand); nothing is ever written through it
    const text = state === "link" ? readOwnFile(file, root) : null;
    if (text !== null && hasImport(text, importLine)) return { file, changed: false };
    const didRead = state === "link" ? "did not change it" : "did not read or change it";
    return { file, changed: false, skipped: `${path.relative(root, file)} ${whyNot(file, root)}, so phd ${didRead}`, importLine, readable: state === "link" };
  }
  const cur = read(file);
  if (cur === null) { writeAtomic(file, block(importLine)); return { file, changed: true }; }
  const want = block(importLine);
  const m = BLOCK_RE.exec(cur);
  if (m) {
    if (m[0].trimEnd() === want.trimEnd()) return { file, changed: false };
    writeAtomic(file, cur.slice(0, m.index) + want + cur.slice(m.index + m[0].length));
    return { file, changed: true };
  }
  if (hasImport(cur, importLine)) return { file, changed: false };
  const sep = cur.length === 0 ? "" : cur.endsWith("\n\n") ? "" : cur.endsWith("\n") ? "\n" : "\n\n";
  writeAtomic(file, cur + sep + want);
  return { file, changed: true };
}

/** The memory files with the managed block, and `rest`: what is left of each without it. "" when phd made the file alone. */
export function importedIn(root) {
  const found = [];
  for (const rel of ["CLAUDE.md", path.join(".claude", "CLAUDE.md")]) {
    const file = path.join(root, rel);
    if (fileState(file, root) !== "file") continue;     // never rewrite or delete through a link
    const cur = read(file);
    const m = cur === null ? null : ANY_BLOCK_RE.exec(cur);
    if (!m) continue;
    // The empty line above the block came with it (`ensureImport`). It stays where a text of the person follows at once, or two paragraphs become one
    const above = cur.slice(0, m.index), below = cur.slice(m.index + m[0].length);
    const rest = (/^(\r?\n|$)/.test(below) ? above.replace(/(\r?\n)+$/, "$1") : above) + below;
    found.push({ file, rel, rest: rest.trim() === "" ? "" : rest });
  }
  return found;
}

/** Take the managed block out of the project's memory file(s); delete a CLAUDE.md that held nothing else. */
export function removeImport(root) {
  const found = importedIn(root);
  for (const { file, rest } of found) if (rest) writeAtomic(file, rest); else rmSync(file, { force: true });
  return found.length > 0;
}

/**
 * Apply a briefing to a checkout: refresh `.phd/SOP.md` when the SOP changed, and keep the import.
 * Never throws — a read-only checkout must not break the hook that called this.
 * @returns {{ sopWritten: boolean, importAdded: boolean, importSkipped: null | { file: string, reason: string, importLine: string, readable: boolean } }}
 */
export function applySop(root, projectId, briefing, env = process.env) {
  const out = { sopWritten: false, importAdded: false, importSkipped: null };
  const markdown = briefing?.sopMarkdown;
  const hash = typeof briefing?.sopHash === "string" ? briefing.sopHash : "";
  if (typeof markdown !== "string" || !markdown.trim()) return out;
  if (onlyOnBranch(findLink(root, env))) return out;      // the rules reach Claude in the brief there
  try {
    const stored = readState(env).projects[projectId]?.sop?.[root];
    if (stored !== hash || !existsSync(path.join(root, SOP_REL))) {
      out.sopWritten = writeSop(root, markdown);
      updateState((s) => { (projectState(s, projectId).sop ??= {})[root] = hash; }, env);
    }
    const imp = ensureImport(root);
    out.importAdded = imp.changed;
    if (imp.skipped) out.importSkipped = { file: imp.file, reason: imp.skipped, importLine: imp.importLine, readable: imp.readable };
  } catch { /* read-only tree, odd permissions: the SessionStart brief still carried the SOP */ }
  return out;
}
