import { isTextPath, SKILL_LIMITS, type SkillTextRead } from "@/lib/skills/contract";

/*
  The file browser on a skill's page, without React: the folder tree, which row the arrow keys go
  to, the text of a file read in several answers, and a line-by-line "what changed".

  >>> WHY a file apart from skillView.ts: that file is WORDING (badges, sentences). This one is
  STRUCTURE (a tree, a diff). Both are plain TypeScript so every decision is unit-tested
  (test/skillsFileView.test.ts); FileBrowser.tsx only draws what these functions return.

  >>> RULE: a file of a skill is shown as TEXT, never as a page. A version nobody has approved yet
  is read here before it is published, so nothing in this module (or in FileBrowser.tsx) may turn a
  file's content into HTML, a link target, an image address or a style.
*/

export type FileChange = "added" | "changed" | "removed";
export interface TreeFile { path: string; size: number }
export interface FileChanges { added: readonly string[]; changed: readonly string[]; removed: readonly string[] }

export interface TreeNode {
  /** One folder name, or several joined with "/" when each folder held nothing but the next. */
  name: string;
  /** The whole path from the skill's top, without a trailing slash. */
  path: string;
  dir: boolean;
  /** A file: its size. A folder: the size of everything inside. */
  size: number;
  /** Files inside (a file counts itself). A removed file counts 0: it is not in this version. */
  files: number;
  /** A file: what happened to it. A folder: "changed" when anything inside was touched. */
  change: FileChange | null;
  children: TreeNode[];
}

/** One visible line of the tree. */
export interface TreeRow extends Omit<TreeNode, "children"> {
  depth: number;
  /** folders only */
  open: boolean;
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const byName = (a: TreeNode, b: TreeNode): number => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The files of one version as a tree: folders before files, each level by name ("v2" before
 * "v10"), SKILL.md first at the top because it is where a skill is read from.
 *
 * `changes` (against another version) marks added and changed files, and ADDS the removed ones —
 * they are not in `files`, and a reviewer must see that something went away.
 *
 * A chain of folders that each hold only the next one is shown as ONE row ("references/api"), so
 * a deep, narrow skill does not need a click per level.
 */
export function buildTree(files: readonly TreeFile[], changes?: FileChanges): TreeNode {
  const root: TreeNode = { name: "", path: "", dir: true, size: 0, files: 0, change: null, children: [] };
  // Folders and files are kept apart by kind, so a file and a folder of one name never merge.
  const dirs = new Map<string, TreeNode>([["", root]]);
  const seen = new Set<string>();
  const mark = new Map<string, FileChange>();
  for (const p of changes?.added ?? []) mark.set(p, "added");
  for (const p of changes?.changed ?? []) mark.set(p, "changed");

  const add = (path: string, size: number, change: FileChange | null): void => {
    const parts = path.split("/").filter(Boolean);
    if (!parts.length) return;
    const clean = parts.join("/");
    if (seen.has(clean)) return;
    seen.add(clean);
    let parent = root;
    let at = "";
    for (const part of parts.slice(0, -1)) {
      at = at ? `${at}/${part}` : part;
      let dir = dirs.get(at);
      if (!dir) {
        dir = { name: part, path: at, dir: true, size: 0, files: 0, change: null, children: [] };
        dirs.set(at, dir);
        parent.children.push(dir);
      }
      parent = dir;
    }
    parent.children.push({ name: parts[parts.length - 1], path: clean, dir: false, size, files: change === "removed" ? 0 : 1, change, children: [] });
  };
  for (const f of files) add(f.path, f.size, mark.get(f.path) ?? null);
  // After the real files: a path that is still in this version is never shown as removed.
  for (const p of changes?.removed ?? []) add(p, 0, "removed");

  const finish = (node: TreeNode, top: boolean): TreeNode => {
    if (!node.dir) return node;
    node.children = node.children.map((c) => finish(c, false));
    for (const c of node.children) {
      node.size += c.size;
      node.files += c.files;
      if (c.change) node.change = "changed";
    }
    node.children.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      if (top && !a.dir && (a.name === "SKILL.md") !== (b.name === "SKILL.md")) return a.name === "SKILL.md" ? -1 : 1;
      return byName(a, b);
    });
    // Folder holding only one folder → one row. Never the top: it has no row of its own.
    if (!top && node.children.length === 1 && node.children[0].dir) {
      const only = node.children[0];
      return { ...only, name: `${node.name}/${only.name}` };
    }
    return node;
  };
  return finish(root, true);
}

/** The lines the tree shows now: everything at the top, and the inside of each open folder. */
export function treeRows(root: TreeNode, open: ReadonlySet<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (nodes: readonly TreeNode[], depth: number): void => {
    for (const n of nodes) {
      const isOpen = n.dir && open.has(n.path);
      out.push({ name: n.name, path: n.path, dir: n.dir, size: n.size, files: n.files, change: n.change, depth, open: isOpen });
      if (isOpen) walk(n.children, depth + 1);
    }
  };
  walk(root.children, 0);
  return out;
}

/** The most folders opened for a reader without being asked. A skill may hold 5,000 files. */
export const OPEN_AT_START_MAX = 40;

/**
 * The folders open when the page loads: those on the way to a file that changed, so a reviewer
 * sees every change without hunting for it. With nothing changed, only the top level shows.
 */
export function openAtStart(root: TreeNode): Set<string> {
  const open = new Set<string>();
  const walk = (nodes: readonly TreeNode[]): void => {
    for (const n of nodes) {
      if (!n.dir || !n.change || open.size >= OPEN_AT_START_MAX) continue;
      open.add(n.path);
      walk(n.children);
    }
  };
  walk(root.children);
  return open;
}

/**
 * The file opened first. SKILL.md when it changed or nothing did — it is what Claude reads first.
 * Otherwise the first file in view that was added or changed and can be read here; a file that
 * was only REMOVED is opened first only when nothing else changed.
 */
export function firstFile(rows: readonly TreeRow[]): string | null {
  const readable = rows.filter((r) => !r.dir && isTextPath(r.path));
  const skillMd = readable.find((r) => r.path === "SKILL.md");
  if (skillMd?.change) return skillMd.path;
  const touched = readable.find((r) => r.change === "added" || r.change === "changed") ?? readable.find((r) => r.change === "removed");
  return (touched ?? skillMd ?? null)?.path ?? null;
}

/**
 * Where an arrow key goes in the tree (the standard tree pattern): Up / Down / Home / End move;
 * Right opens a closed folder, or steps into an open one; Left closes an open folder, or goes to
 * the folder a row sits in. Enter and Space are the button's own click, so they are not here.
 */
export function treeKey(rows: readonly TreeRow[], index: number, key: string): { focus?: number; toggle?: string } | null {
  const row = rows[index];
  if (!row) return null;
  switch (key) {
    case "ArrowDown": return index < rows.length - 1 ? { focus: index + 1 } : {};
    case "ArrowUp": return index > 0 ? { focus: index - 1 } : {};
    case "Home": return { focus: 0 };
    case "End": return { focus: rows.length - 1 };
    case "ArrowRight":
      if (!row.dir) return {};
      if (!row.open) return { toggle: row.path };
      return rows[index + 1] && rows[index + 1].depth > row.depth ? { focus: index + 1 } : {};
    case "ArrowLeft": {
      if (row.dir && row.open) return { toggle: row.path };
      for (let i = index - 1; i >= 0; i--) if (rows[i].depth < row.depth) return { focus: i };
      return {};
    }
    default: return null;
  }
}

/** "added" → what a row says next to a file's name. Letters alone would need a legend. */
export const CHANGE_WORD: Record<FileChange, string> = { added: "Added", changed: "Changed", removed: "Removed" };

/** Can this file be read on the page? Anything else is a download. */
export const readsAsText = (path: string): boolean => isTextPath(path);

/** GET …/text for one file of one version; `more` carries on where the previous answer stopped. */
export function textHref(name: string, path: string, seq: number, more?: { offset: number; startLine: number }): string {
  const q = new URLSearchParams({ path, seq: String(seq), lines: String(SKILL_LIMITS.readLinesMax) });
  if (more) { q.set("offset", String(more.offset)); q.set("startLine", String(more.startLine)); }
  return `/api/skills/${encodeURIComponent(name)}/text?${q.toString()}`;
}

export interface JoinedText {
  text: string;
  /** number of the last line held; 0 for an empty file */
  endLine: number;
  /** where the next answer starts, or null when the file was read to its end */
  nextOffset: number | null;
  /** known only at the end of the file */
  totalLines: number | null;
}

/** Several answers of the text route, in order, as one text. */
export function joinText(parts: readonly SkillTextRead[]): JoinedText {
  const held = parts.filter((p) => p.endLine >= p.startLine);
  const last = parts[parts.length - 1];
  return {
    text: held.map((p) => p.text).join("\n"),
    endLine: held.length ? held[held.length - 1].endLine : 0,
    nextOffset: last ? last.nextOffset : null,
    totalLines: last ? last.totalLines : null,
  };
}

/** "1\n2\n3" — the numbers beside a text, one per line, as ONE string (two DOM nodes for any size). */
export function gutter(lines: number): string {
  let out = "";
  for (let i = 1; i <= lines; i++) out += i === 1 ? "1" : `\n${i}`;
  return out;
}

/*
  Characters a screen does not draw, or that change the direction text is read in.

  >>> WHY this matters here: a skill is text Claude READS. A file can hold an instruction no person
  sees on screen (zero-width or "tag" characters), or show a line in another order than it is
  stored in (direction overrides). A reviewer who publishes what they SAW would then publish
  something else. So the page writes each such character out, like <U+202E>.

  >>> RESTRICTION: the joiners U+200C / U+200D and the direction MARKS U+200E / U+200F / U+061C
  are NOT in this list. They are part of ordinary writing in Hindi, Bengali, Persian and Arabic and
  of many emoji; writing them out would garble honest text. They cannot hide a run of text or
  reorder one the way the characters below can.

  Kept as numbers, never typed as characters: an invisible character in THIS file would be the
  very problem it describes.
*/
const HIDDEN_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f],   // control characters (tab and line feed are layout, not hidden)
  [0xad, 0xad],                                 // soft hyphen
  [0x200b, 0x200b],                             // zero width space
  [0x2028, 0x202e],                             // line and paragraph separators, direction embeddings and overrides
  [0x2060, 0x2064],                             // word joiner, invisible operators
  [0x2066, 0x2069],                             // direction isolates
  [0xfeff, 0xfeff],                             // zero width no-break space
  [0xe0000, 0xe007f],                           // tag characters: letters no screen draws
];
const escapeOf = (n: number): string => "\\" + "u{" + n.toString(16) + "}";
const HIDDEN_RE = new RegExp(`[${HIDDEN_RANGES.map(([a, b]) => (a === b ? escapeOf(a) : `${escapeOf(a)}-${escapeOf(b)}`)).join("")}]`, "gu");

/** Is this code point one the page writes out? */
export const isHiddenChar = (code: number): boolean => HIDDEN_RANGES.some(([a, b]) => code >= a && code <= b);

/**
 * A text with every hidden character written out as `<U+XXXX>`, and how many there were.
 * Line feeds are untouched, so the lines (and their numbers) stay the lines of the file.
 */
export function revealHidden(text: string): { text: string; hidden: number } {
  let hidden = 0;
  const shown = text.replace(HIDDEN_RE, (ch) => {
    hidden++;
    return `<U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`;
  });
  return { text: shown, hidden };
}

/** A text as lines. A final line break ends the last line; it does not start an empty one. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  /** line number before / after; null on the side the line is not on */
  a: number | null;
  b: number | null;
  text: string;
}
export interface LineDiff {
  /** Runs of changed lines with a few unchanged lines around each. Empty: every line is the same. */
  hunks: DiffLine[][];
  added: number;
  removed: number;
  /** The changed part was too large to line up, so it reads as "all of this out, all of that in". */
  coarse: boolean;
}

/** Unchanged lines kept around a change. */
export const DIFF_CONTEXT = 3;
/**
 * The largest table the line-up may fill (changed lines before × changed lines after).
 * >>> WHY a limit: the table is memory in the reader's browser — 2 bytes a cell, so 8 MB at this
 * size. The text route answers at most 2,000 lines, so two whole answers always fit; the limit is
 * for a caller that joins more.
 */
export const DIFF_CELLS_MAX = 4_100_000;

/**
 * What changed between two texts, line by line.
 *
 * The same lines at the start and at the end are set aside first (most edits touch a small part),
 * then the rest is lined up by its longest common run of lines. Removed lines come before the
 * added ones that replace them.
 */
export function lineDiff(before: string, after: string, context = DIFF_CONTEXT): LineDiff {
  const a = splitLines(before);
  const b = splitLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;

  const ops: DiffLine[] = [];
  for (let i = 0; i < head; i++) ops.push({ kind: "same", a: i + 1, b: i + 1, text: a[i] });
  const del = (i: number) => ops.push({ kind: "del", a: head + i + 1, b: null, text: a[head + i] });
  const add = (j: number) => ops.push({ kind: "add", a: null, b: head + j + 1, text: b[head + j] });
  let coarse = false;

  if (n > 0 && m > 0 && n * m > DIFF_CELLS_MAX) {
    coarse = true;
    for (let i = 0; i < n; i++) del(i);
    for (let j = 0; j < m; j++) add(j);
  } else if (n > 0 && m > 0) {
    // Lines as small numbers, so the table compares integers, not long strings.
    const ids = new Map<string, number>();
    const idOf = (s: string): number => { let id = ids.get(s); if (id === undefined) { id = ids.size; ids.set(s, id); } return id; };
    const x = new Int32Array(n);
    const y = new Int32Array(m);
    for (let i = 0; i < n; i++) x[i] = idOf(a[head + i]);
    for (let j = 0; j < m; j++) y[j] = idOf(b[head + j]);
    // run[i][j] = the longest common run of lines of x[i..] and y[j..]; never above min(n, m) ≤ 2,049.
    const w = m + 1;
    const run = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        run[i * w + j] = x[i] === y[j] ? run[(i + 1) * w + j + 1] + 1 : Math.max(run[(i + 1) * w + j], run[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) { ops.push({ kind: "same", a: head + i + 1, b: head + j + 1, text: a[head + i] }); i++; j++; }
      else if (run[(i + 1) * w + j] >= run[i * w + j + 1]) del(i++);
      else add(j++);
    }
    while (i < n) del(i++);
    while (j < m) add(j++);
  } else {
    for (let i = 0; i < n; i++) del(i);
    for (let j = 0; j < m; j++) add(j);
  }
  for (let k = 0; k < tail; k++) ops.push({ kind: "same", a: a.length - tail + k + 1, b: b.length - tail + k + 1, text: a[a.length - tail + k] });

  let added = 0;
  let removed = 0;
  const keep = new Uint8Array(ops.length);
  const around = Math.max(0, Math.floor(context));
  for (let k = 0; k < ops.length; k++) {
    if (ops[k].kind === "same") continue;
    if (ops[k].kind === "add") added++; else removed++;
    for (let t = Math.max(0, k - around); t <= Math.min(ops.length - 1, k + around); t++) keep[t] = 1;
  }
  const hunks: DiffLine[][] = [];
  let cur: DiffLine[] | null = null;
  for (let k = 0; k < ops.length; k++) {
    if (!keep[k]) { cur = null; continue; }
    if (!cur) { cur = []; hunks.push(cur); }
    cur.push(ops[k]);
  }
  return { hunks, added, removed, coarse };
}

/** "+12 −3" for a file's change; "" when no line differs. */
export function diffCount(d: Pick<LineDiff, "added" | "removed">): string {
  return [d.added ? `+${d.added}` : "", d.removed ? `−${d.removed}` : ""].filter(Boolean).join(" ");
}
