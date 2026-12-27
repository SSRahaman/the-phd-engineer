"use client";
import { MarkdownViewer } from "../MarkdownViewer";
import { Fragment, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Download, FileText } from "lucide-react";
import { humanBytes, plural } from "@/lib/fmt";
import type { SkillTextRead } from "@/lib/skills/contract";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Spinner } from "@/components/ui/Spinner";
import { SubTabs } from "@/components/ui/Tabs";
import { anyFailed, useFetched, type Failed } from "@/components/ui/useFetched";
import {
  buildTree, CHANGE_WORD, diffCount, firstFile, gutter, joinText, lineDiff, openAtStart, readsAsText, revealHidden,
  textHref, treeKey, treeRows, type DiffLine, type FileChange, type FileChanges, type TreeFile, type TreeNode,
} from "./fileView";
import { fileHref } from "./skillView";

/*
  The files of one version of a skill: a folder tree, the chosen file's text beside it, and — when
  the version is compared with the published one — what changed, line by line.

  >>> RULE: every decision is in fileView.ts (tested); this file only draws.
  >>> RULE: a file's content reaches the screen as a React text child and nowhere else — never
  `dangerouslySetInnerHTML`, never an `href`, `src` or `style`. This view is how a version nobody
  approved yet is read, so it must be safe to open whatever the file holds. Characters a screen
  does not draw are written out (`revealHidden`), so what is read here is what Claude would read.
  >>> RESTRICTION: only text files are read here (`readsAsText`, the server's own list). A picture
  or any other file is a download; the file route serves it as an attachment, never as a page.
*/

/** The version these files are compared with, and what differs. */
export interface Compare {
  from: number;
  fromLabel: string;
  changes: FileChanges;
  /** more paths changed than the list holds */
  truncated: boolean;
}

interface Picked { path: string; size: number; change: FileChange | null }

const MODES = [{ id: "changes", label: "Changes" }, { id: "file", label: "File" }] as const;
/** The most changed lines drawn for one file; past this the view says so and offers the download. */
const DIFF_LINES_SHOWN = 3_000;

function filesOf(root: TreeNode): Map<string, Picked> {
  const out = new Map<string, Picked>();
  const walk = (nodes: readonly TreeNode[]): void => {
    for (const n of nodes) {
      if (n.dir) walk(n.children);
      else out.set(n.path, { path: n.path, size: n.size, change: n.change });
    }
  };
  walk(root.children);
  return out;
}

export function FileBrowser({ name, seq, label, files, compare }: {
  name: string; seq: number; label: string; files: TreeFile[]; compare: Compare | null;
}) {
  const root = useMemo(() => buildTree(files, compare?.changes), [files, compare]);
  const byPath = useMemo(() => filesOf(root), [root]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => openAtStart(root));
  const rows = useMemo(() => treeRows(root, open), [root, open]);
  const [picked, setPicked] = useState<string | null>(() => firstFile(treeRows(root, openAtStart(root))));
  const [focus, setFocus] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const file = picked === null ? undefined : byPath.get(picked);
  const at = Math.min(focus, Math.max(0, rows.length - 1));

  const toggle = (path: string): void => setOpen((prev) => {
    const next = new Set(prev);
    if (!next.delete(path)) next.add(path);
    return next;
  });

  function onKey(e: KeyboardEvent<HTMLDivElement>): void {
    const move = treeKey(rows, at, e.key);
    if (!move) return;
    e.preventDefault();
    if (move.toggle !== undefined) toggle(move.toggle);
    if (move.focus !== undefined) { setFocus(move.focus); buttons.current[move.focus]?.focus(); }
  }

  if (!rows.length) return <p className="muted">This version holds no file.</p>;

  return (
    <div className="files">
      <div className="files-side">
      <div className="files-tree" role="tree" aria-label={`Files of ${label}`} onKeyDown={onKey}>
        {rows.map((row, i) => {
          const selected = !row.dir && row.path === picked;
          return (
            <button key={`${row.dir ? "d" : "f"}:${row.path}`} ref={(el) => { buttons.current[i] = el; }} type="button" role="treeitem"
              aria-level={row.depth + 1} aria-expanded={row.dir ? row.open : undefined} aria-selected={row.dir ? undefined : selected}
              tabIndex={i === at ? 0 : -1} style={{ "--depth": row.depth } as CSSProperties}
              className={`tree-row${selected ? " is-selected" : ""}${row.change === "removed" ? " is-removed" : ""}`}
              onClick={() => { setFocus(i); if (row.dir) toggle(row.path); else setPicked(row.path); }}>
              <span className="tree-icon" aria-hidden>
                {row.dir ? (row.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : <FileText size={14} />}
              </span>
              <span className="tree-name">{row.name}</span>
              {row.change && (row.dir
                ? <span className="tree-dot"><span className="sr-only">has changes inside</span></span>
                : <span className={`tree-change tree-${row.change}`}>{CHANGE_WORD[row.change]}</span>)}
              {row.dir ? row.files > 0 && <span className="tree-size">{plural(row.files, "file")}</span>
                : row.change !== "removed" && <span className="tree-size">{humanBytes(row.size)}</span>}
            </button>
          );
        })}
      </div>
        {compare?.truncated && <p className="meta">More files changed than are marked here. The .zip of each version holds everything.</p>}
      </div>
      <div className="files-view">
        {file
          ? <FileView key={`${seq}:${file.path}:${file.change ?? ""}`} name={name} seq={seq} label={label} file={file} compare={compare} />
          : <p className="muted">Choose a file to read it here.</p>}
      </div>
    </div>
  );
}

function FileView({ name, seq, label, file, compare }: { name: string; seq: number; label: string; file: Picked; compare: Compare | null }) {
  const text = readsAsText(file.path);
  const removed = file.change === "removed" && compare !== null;
  const canCompare = text && file.change === "changed" && compare !== null;
  const [mode, setMode] = useState<string>(canCompare ? "changes" : "file");
  // A removed file is read from the version that still holds it.
  const from = removed ? compare.from : seq;

  return (
    <>
      <div className="file-head">
        <span className="file-path">{file.path}</span>
        {!removed && <span className="meta">{humanBytes(file.size)}</span>}
        {canCompare && <SubTabs tabs={MODES} value={mode} onChange={setMode} label="What to show of this file" />}
        <a className="btn btn-sm" href={fileHref(name, file.path, from)}><Download size={14} aria-hidden /> Download</a>
      </div>
      {removed && <p className="notice">This file is not in {label}. Below is the file as it is in {compare.fromLabel}.</p>}
      {!text
        ? <p className="notice">This is not a text file, so it is not shown here. Download it to look at it.</p>
        : canCompare && mode === "changes"
          ? <ChangesBody name={name} path={file.path} from={compare.from} fromLabel={compare.fromLabel} to={seq} label={label} />
          : <TextBody name={name} path={file.path} seq={from} />}
    </>
  );
}

function HiddenNote({ count }: { count: number }) {
  if (!count) return null;
  return (
    <p className="notice note-warn">
      {plural(count, "character")} in this file {count === 1 ? "does" : "do"} not show on a screen, or {count === 1 ? "changes" : "change"} the
      direction text is read in. Each is written out, like <span className="mono">&lt;U+200B&gt;</span>, so you read what Claude would read.
    </p>
  );
}

/** Nobody answered, or the server had an error: trying again may help. Any other answer is about the file itself. */
const passing = (f: Failed) => f.status === 0 || f.status >= 500;

function TextBody({ name, path, seq }: { name: string; path: string; seq: number }) {
  const first = useFetched<SkillTextRead>(textHref(name, path, seq));
  const [more, setMore] = useState<SkillTextRead[]>([]);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const joined = useMemo(() => (first.data ? joinText([first.data, ...more]) : null), [first.data, more]);
  const shown = useMemo(() => (joined ? revealHidden(joined.text) : null), [joined]);

  if (first.data === undefined) return <p className="meta cluster"><Spinner label="Reading the file" /> Reading the file</p>;
  if (first.failed && !first.data && passing(first.failed)) return <LoadFailed what="This file" line {...first.failed} />;
  if (!joined || !shown) return <p className="notice">This file could not be read here. Download it instead.</p>;
  if (joined.endLine === 0) return <p className="notice">This file is empty.</p>;

  async function readOn(next: { offset: number; startLine: number }): Promise<void> {
    setState("busy");
    try {
      const r = await fetch(textHref(name, path, seq, next));
      if (!r.ok) throw new Error("not read");
      const part = (await r.json()) as SkillTextRead;
      setMore((prev) => [...prev, part]);
      setState("idle");
    } catch {
      setState("failed");
    }
  }

  return (
    <>
      <HiddenNote count={shown.hidden} />
      {/\.(md|markdown)$/i.test(path) && <MarkdownViewer value={shown.text} title={path} restricted="file" previewOnly />}
      <div className="code-view" role="region" aria-label={`Text of ${path}`} tabIndex={0}>
        <pre className="code-gutter" aria-hidden>{gutter(joined.endLine)}</pre>
        <pre className="code-text">{shown.text}</pre>
      </div>
      {joined.nextOffset !== null && (
        <p className="cluster meta">
          <span>The first {joined.endLine.toLocaleString("en")} lines are shown.</span>
          <button type="button" className="btn btn-sm" disabled={state === "busy"}
            onClick={() => { if (joined.nextOffset !== null) void readOn({ offset: joined.nextOffset, startLine: joined.endLine + 1 }); }}>
            {state === "busy" ? "Reading" : "Show more"}
          </button>
          {state === "failed" && <span role="status">The next part could not be read. Try again.</span>}
        </p>
      )}
    </>
  );
}

const SIGN: Record<DiffLine["kind"], string> = { same: " ", add: "+", del: "−" };
const SAID: Record<DiffLine["kind"], string> = { same: "", add: "added: ", del: "removed: " };

function ChangesBody({ name, path, from, fromLabel, to, label }: { name: string; path: string; from: number; fromLabel: string; to: number; label: string }) {
  const before = useFetched<SkillTextRead>(textHref(name, path, from));
  const after = useFetched<SkillTextRead>(textHref(name, path, to));
  const diff = useMemo(() => {
    if (!before.data || !after.data) return null;
    const a = revealHidden(before.data.text);
    const b = revealHidden(after.data.text);
    return { ...lineDiff(a.text, b.text), hidden: b.hidden };
  }, [before.data, after.data]);

  if (before.data === undefined || after.data === undefined) return <p className="meta cluster"><Spinner label="Comparing the two versions" /> Comparing {fromLabel} and {label}</p>;
  const failed = anyFailed(before, after);
  if (failed && !diff && passing(failed)) return <LoadFailed what="The two versions" line {...failed} />;
  if (!before.data || !after.data || !diff) return <p className="notice">The two versions of this file could not be read here. Download each to compare them.</p>;
  // Compared only when BOTH were read to their end: half a file compared would hide a change.
  if (before.data.nextOffset !== null || after.data.nextOffset !== null) {
    return <p className="notice">This file is too long to compare here. Choose File to read it, or download it from each version.</p>;
  }
  if (!diff.hunks.length) {
    return <p className="notice">Every line reads the same in {fromLabel} and {label}. Only line endings, or the line break at the very end, differ.</p>;
  }

  let drawn = 0;
  const hunks: DiffLine[][] = [];
  for (const h of diff.hunks) {
    if (drawn >= DIFF_LINES_SHOWN) break;
    hunks.push(h.slice(0, DIFF_LINES_SHOWN - drawn));
    drawn += h.length;
  }
  const cut = drawn > DIFF_LINES_SHOWN || hunks.length < diff.hunks.length;

  return (
    <>
      <HiddenNote count={diff.hidden} />
      <p className="meta">{fromLabel} → {label}: <span className="mono">{diffCount(diff)}</span> {plural(diff.added + diff.removed, "line")}
        {diff.coarse ? ". The change is too large to line up, so the old lines are shown first, then the new ones." : ""}</p>
      <div className="diff" role="region" aria-label={`Changes to ${path}`} tabIndex={0}>
        <div className="diff-body">
          {hunks.map((h, i) => (
            <Fragment key={i}>
              {i > 0 && <div className="diff-gap" aria-hidden>⋯</div>}
              {h.map((l, k) => (
                <div key={k} className={`diff-line diff-${l.kind}`}>
                  <span className="diff-n" aria-hidden>{l.a ?? ""}</span>
                  <span className="diff-n" aria-hidden>{l.b ?? ""}</span>
                  <span className="diff-sign" aria-hidden>{SIGN[l.kind]}</span>
                  <span className="diff-text">{SAID[l.kind] && <span className="sr-only">{SAID[l.kind]}</span>}{l.text}</span>
                </div>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
      {cut && <p className="meta">Only the first {DIFF_LINES_SHOWN.toLocaleString("en")} lines of the change are shown. Download the file from each version for the rest.</p>}
    </>
  );
}
