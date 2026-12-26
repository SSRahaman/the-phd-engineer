"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ellipsis, File as FileIcon, FileText, FolderInput, Search, Trash2, X } from "lucide-react";
import type { DeleteResult, FileList } from "@/lib/files";
import type { FileKind, FileRow, UsedIn } from "@/lib/fileList";
import { humanBytes, plural } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { failure, send } from "@/components/board/api";
import { Dropdown } from "@/components/Dropdown";
import { toast } from "@/components/Toaster";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { MenuButton } from "@/components/ui/Menu";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Spinner } from "@/components/ui/Spinner";
import { Swatch } from "@/components/ui/Swatch";
import { SubTabs } from "@/components/ui/Tabs";

/*
  Every uploaded file in one list (lib/files.ts): pasted into a prompt, a card, a note or Claude
  Code; a project's assets; the Drive. With `projectId` it is that project's files only.

  >>> RULE: deleting is asymmetric and the confirmation says so. A pasted file is deleted for
  good; an asset or a Drive file moves to the Bin. A pasted file that a card or a note still shows
  is named in the confirmation, with where — the person decides that knowingly (`force`), never
  finds a broken image later.
  >>> The server is asked again right before it deletes: if it finds a use this list did not know
  about, the file is skipped and the question comes back once, naming that place.

  >>> Selection is kept as keys and READ against the current list, so a file that another device
  deleted meanwhile simply stops being selected.
*/

type KindFilter = "all" | FileKind;
interface ProjectOption { id: string; name: string; brandColor?: string | null }
interface Loaded extends FileList { query: string }
interface Asking { files: FileRow[]; force: boolean; reasons?: Record<string, string> }
interface Cleaning { count: number | null; bytes: number }

const KINDS: readonly { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "attachment", label: "Pasted" },
  { id: "asset", label: "Assets" },
  { id: "drive", label: "Drive" },
];
// The kinds of place that are not a project's own content name themselves in their label ("Drive: notes.md") — see UsedIn in lib/files.ts.
const USED_AS: Record<UsedIn["type"], string> = {
  card: "Card", note: "Note", doc: "Doc", memory: "Memory", sop: "", log: "Activity",
  roadmap: "", drive: "", product: "", setting: "", session: "", bin: "",
};
const HOW: Record<string, string> = { paste: "Pasted", drop: "Dropped", pick: "Picked", api: "Uploaded through the API" };

const keyOf = (f: { kind: FileKind; id: string }) => `${f.kind}:${f.id}`;
const isImage = (f: FileRow) => f.contentType.startsWith("image/");
const isUsed = (f: FileRow) => f.kind === "attachment" && f.usedIn.length > 0;
const place = (u: UsedIn) => `${USED_AS[u.type]} ${u.label}`.trim();

function usedText(f: FileRow): string {
  if (f.usedIn.length === 0) return "Not used";
  return f.usedIn.length === 1 ? place(f.usedIn[0]) : `${place(f.usedIn[0])} and ${f.usedIn.length - 1} more`;
}

/** Who added it and how. */
function origin(f: FileRow): string {
  // "unknown" is what a file found without a record is given (lib/attachments.ts) — it is not a name.
  const by = !f.uploadedBy || f.uploadedBy === "unknown" ? null : f.uploadedBy === "you" ? "you" : /^(ai|claude)$/i.test(f.uploadedBy) ? "Claude" : f.uploadedBy;
  if (f.kind === "asset") return f.source === "assets" ? "Project asset" : `Project asset in ${f.source}`;
  if (f.kind === "drive") return by ? `Added to the Drive by ${by}` : "Added to the Drive";
  if (f.source === "claude") return by ? `Pasted into Claude Code on ${by}` : "Pasted into Claude Code";
  const how = HOW[f.source] ?? "Added";
  return by ? `${how} by ${by}` : how;
}

async function fetchList(query: string): Promise<FileList | null> {
  const res = await fetch(`/api/files?${query}`, { cache: "no-store" }).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as FileList | null) : null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [late, setLate] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setLate(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return late;
}

export function FilesList({ projectId }: { projectId?: string }) {
  const [project, setProject] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [unused, setUnused] = useState(false);
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 250);

  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<FileRow | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [cleaning, setCleaning] = useState<Cleaning | null>(null);
  const [moving, setMoving] = useState<FileRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const selectAll = useRef<HTMLInputElement>(null);

  const scope = projectId ?? project;
  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (scope) p.set("project", scope);
    if (kind !== "all") p.set("kind", kind);
    if (unused) p.set("unused", "1");
    if (q) p.set("q", q);
    return p.toString();
  }, [scope, kind, unused, q]);

  // The list is read again whenever the filters change or `tick` moves (a live event, a change made here).
  const load = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let current = true;
    void fetchList(query).then((body) => {
      if (!current) return;
      setFailed(!body);
      if (body) setData({ ...body, query });
    });
    return () => { current = false; };
  }, [query, tick]);
  useLive({ areas: ["attachments", "assets", "drive", "trash", "projects"], projectId }, load);

  useEffect(() => {
    fetch("/api/projects").then((r) => (r.ok ? r.json() : [])).then((list: ProjectOption[]) => setProjects(Array.isArray(list) ? list : [])).catch(() => {});
  }, []);

  const files = useMemo(() => data?.files ?? [], [data]);
  const selected = useMemo(() => files.filter((f) => picked.has(keyOf(f))), [files, picked]);
  const allSelected = files.length > 0 && selected.length === files.length;
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selected.length > 0 && !allSelected;
  }, [selected.length, allSelected]);

  const loading = data?.query !== query && !failed;
  const filtered = Boolean(project || kind !== "all" || unused || q);
  const scopeName = projectId ? null : project === "_none" ? "files with no project" : projects.find((p) => p.id === project)?.name ?? null;

  function toggle(f: FileRow) {
    setPicked((old) => {
      const next = new Set(old);
      const k = keyOf(f);
      if (!next.delete(k)) next.add(k);
      return next;
    });
  }
  function clearFilters() {
    setProject(""); setKind("all"); setUnused(false); setText("");
  }

  async function remove(ask: Asking) {
    setBusy(true);
    const reply = await send<DeleteResult>("DELETE", "/api/files", { ids: ask.files.map((f) => ({ kind: f.kind, id: f.id })), force: ask.force });
    setBusy(false);
    if (!reply.ok || !reply.data) { toast(failure("The files were not deleted.", reply), "error"); return; }
    const { deleted, skipped } = reply.data;
    const held = new Map(skipped.map((s) => [`${s.kind}:${s.id}`, s.reason]));
    setPicked((old) => new Set([...old].filter((k) => held.has(k))));
    setPreview(null);
    if (deleted > 0) toast(`Deleted ${plural(deleted, "file")}.`, "success");
    // A use this list did not know about: ask once more, naming it.
    const stillUsed = ask.force ? [] : ask.files.filter((f) => held.get(keyOf(f))?.startsWith("still shown"));
    setAsking(stillUsed.length > 0 ? { files: stillUsed, force: true, reasons: Object.fromEntries(stillUsed.map((f) => [keyOf(f), held.get(keyOf(f)) ?? ""])) } : null);
    const other = skipped.length - stillUsed.length;
    if (other > 0) toast(`${plural(other, "file")} could not be deleted: ${skipped.find((s) => !s.reason.startsWith("still shown"))?.reason ?? "unknown reason"}.`, "warning");
    load();
  }

  async function openClean() {
    setCleaning({ count: null, bytes: 0 });
    const p = new URLSearchParams({ kind: "attachment", unused: "1", limit: "1" });
    if (scope) p.set("project", scope);
    const body = await fetchList(p.toString());
    if (!body) { setCleaning(null); toast("The unused files could not be counted. Check the connection and try again.", "error"); return; }
    setCleaning((c) => (c ? { count: body.totals.count, bytes: body.totals.bytes } : c));
  }
  async function clean() {
    setBusy(true);
    const reply = await send<{ deleted: number; bytes: number }>("POST", "/api/files/clean", { olderThanDays: 0, ...(scope ? { project: scope } : {}) });
    setBusy(false);
    if (!reply.ok || !reply.data) { toast(failure("The unused files were not deleted.", reply), "error"); return; }
    setCleaning(null);
    toast(reply.data.deleted > 0 ? `Deleted ${plural(reply.data.deleted, "unused file")} (${humanBytes(reply.data.bytes)}).` : "There were no unused files to delete.", "success");
    load();
  }

  async function move(f: FileRow, to: string | null) {
    setBusy(true);
    const reply = await send("PATCH", `/api/attachments/${f.id}`, { projectId: to });
    setBusy(false);
    if (!reply.ok) { toast(failure("The file was not moved.", reply), "error"); return; }
    setMoving(null);
    toast(to ? `${f.name} moved to ${projects.find((p) => p.id === to)?.name ?? "the project"}.` : `${f.name} is filed under no project.`, "success");
    load();
  }

  const projectOptions = [
    { value: "", label: "All projects" },
    { value: "_none", label: "No project" },
    ...projects.map((p) => ({ value: p.id, label: p.name })),
  ];
  const totals = data?.totals;
  const askUsed = asking?.files.filter((f) => isUsed(f) || asking.reasons?.[keyOf(f)]) ?? [];
  const askPasted = asking?.files.filter((f) => f.kind === "attachment").length ?? 0;
  const askBinned = (asking?.files.length ?? 0) - askPasted;

  return (
    <div>
      <div className="filter-bar">
        {!projectId && (
          <span className="filter-select">
            <Dropdown value={project} options={projectOptions} onChange={setProject} ariaLabel="Project" />
          </span>
        )}
        {/* The Drive belongs to no project, so a project's list has no Drive filter. */}
        <SubTabs tabs={projectId ? KINDS.filter((k) => k.id !== "drive") : KINDS} value={kind} onChange={(id) => setKind(id as KindFilter)} label="Kind of file" />
        <label className="check-label">
          <input type="checkbox" className="check" checked={unused} onChange={(e) => setUnused(e.target.checked)} />
          Unused only
        </label>
        {loading && data && <Spinner label="Updating the list" />}
        <div className="input-icon filter-search">
          <Search size={14} aria-hidden />
          <input className="input" type="search" placeholder="Search files" aria-label="Search files" value={text}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && text) { e.stopPropagation(); setText(""); } }} />
          {text && <button type="button" className="icon-btn icon-btn-sm" aria-label="Clear search" onClick={() => setText("")}><X size={14} /></button>}
        </div>
      </div>

      {totals && (
        <div className="summary">
          <span>
            {plural(totals.count, "file")} · {humanBytes(totals.bytes)} · {totals.unused} unused{totals.unused > 0 ? ` (${humanBytes(totals.unusedBytes)})` : ""}
            {files.length < totals.count && ` · showing the newest ${files.length}`}
            {/* On the Files page the header carries this line; inside a project it is said here. */}
            {projectId && data.retentionDays > 0 && <> · Unused pasted files are removed after {plural(data.retentionDays, "day")} (<Link href="/settings?tab=files">change</Link>)</>}
          </span>
          {totals.unused > 0 && <button type="button" className="btn btn-sm" onClick={() => void openClean()}>Clean up unused</button>}
        </div>
      )}

      {!data ? (
        failed ? (
          <div className="panel">
            <EmptyState title="The files could not be loaded." body="Check the connection and try again."
              action={<button type="button" className="btn" onClick={() => { setFailed(false); load(); }}>Try again</button>} />
          </div>
        ) : (
          <ul className="list card" aria-busy="true" aria-label="Loading files">
            {[0, 1, 2].map((i) => (
              <li key={i} className="row">
                <span className="pic" aria-hidden />
                <span className="row-main"><span className="skeleton">Loading</span></span>
              </li>
            ))}
          </ul>
        )
      ) : files.length === 0 ? (
        <div className="panel">
          {filtered
            ? <EmptyState title="No files match these filters." action={<button type="button" className="btn" onClick={clearFilters}>Clear filters</button>} />
            : <EmptyState title="No files yet." body="Images pasted into a card, a note or Claude Code are listed here, with project assets and Drive files." />}
        </div>
      ) : (
        <div className="card">
          <div className="list-head">
            <label className="row-check">
              <input ref={selectAll} type="checkbox" className="check" aria-label="Select all files" checked={allSelected}
                onChange={() => setPicked(allSelected ? new Set() : new Set(files.map(keyOf)))} />
            </label>
            {selected.length === 0 ? <span>Select all</span> : (
              <>
                <span className="grow">{selected.length} selected</span>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => setAsking({ files: selected, force: selected.some(isUsed) })}>
                  Delete {plural(selected.length, "file")}
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPicked(new Set())}>Clear</button>
              </>
            )}
          </div>
          <ul className="list">
            {files.map((f) => {
              const on = picked.has(keyOf(f));
              return (
                <li key={keyOf(f)} className={`row${on ? " is-selected" : ""}`}>
                  <label className="row-check">
                    <input type="checkbox" className="check" aria-label={`Select ${f.name}`} checked={on} onChange={() => toggle(f)} />
                  </label>
                  <span className="pic" aria-hidden>
                    {/* >>> WHY a plain <img>: these are the person's own uploads behind the app's sign-in; the image optimiser cannot fetch them. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {isImage(f) ? <img src={f.url} alt="" loading="lazy" decoding="async" /> : f.contentType.startsWith("text/") || f.contentType === "application/pdf" ? <FileText size={16} /> : <FileIcon size={16} />}
                  </span>
                  <span className="row-main">
                    {isImage(f)
                      ? <button type="button" className="plain-btn row-title row-link truncate" onClick={() => setPreview(f)}>{f.name}</button>
                      : <a className="row-title row-link truncate" href={f.url} target="_blank" rel="noreferrer">{f.name}</a>}
                    <span className="row-meta">
                      {!projectId && <span>{f.projectName ?? (f.kind === "drive" ? "Drive" : "No project")}</span>}
                      {f.kind === "attachment" && <span>{usedText(f)}</span>}
                      <span>{origin(f)}</span>
                    </span>
                  </span>
                  <span className="row-end row-facts">
                    <span>{humanBytes(f.size)}</span>
                    <RelativeTime iso={f.createdAt} />
                  </span>
                  <span className="row-end is-inline">
                    <MenuButton label={`Options for ${f.name}`} items={[
                      ...(f.kind === "attachment" ? [{ id: "move", label: "Move to a project", icon: <FolderInput size={14} aria-hidden />, onSelect: () => setMoving(f) }] : []),
                      { id: "delete", label: "Delete", icon: <Trash2 size={14} aria-hidden />, danger: true, onSelect: () => setAsking({ files: [f], force: isUsed(f) }) },
                    ]}>
                      <Ellipsis size={16} aria-hidden />
                    </MenuButton>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <Dialog open={preview !== null} onClose={() => setPreview(null)} title={preview?.name ?? ""} wide
        footer={preview && <>
          <a className="btn" href={preview.url} target="_blank" rel="noreferrer">Open original</a>
          <button type="button" className="btn btn-danger" onClick={() => setAsking({ files: [preview], force: isUsed(preview) })}>Delete</button>
        </>}>
        {preview && (
          <div className="stack">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <div className="preview"><img src={preview.url} alt={preview.name} /></div>
            <dl className="facts">
              <dt>Project</dt><dd>{preview.projectName ?? (preview.kind === "drive" ? "Drive" : "No project")}</dd>
              {preview.kind === "attachment" && <>
                <dt>Used in</dt>
                <dd>{preview.usedIn.length === 0 ? "Not used" : preview.usedIn.map(place).join(" · ")}</dd>
              </>}
              <dt>Added</dt><dd>{origin(preview)} · <RelativeTime iso={preview.createdAt} /></dd>
              {preview.sessionId && <><dt>Session</dt><dd><Link className="link" href={`/sessions/${preview.sessionId}`}>{preview.sessionTitle || "Open the session"}</Link></dd></>}
              <dt>Size</dt><dd>{humanBytes(preview.size)}</dd>
            </dl>
          </div>
        )}
      </Dialog>

      <Dialog open={asking !== null} onClose={() => setAsking(null)} title={asking ? `Delete ${plural(asking.files.length, "file")}?` : ""}
        footer={asking && <>
          <button type="button" className="btn btn-danger-solid" disabled={busy} onClick={() => void remove(asking)}>Delete {plural(asking.files.length, "file")}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsking(null)}>Cancel</button>
        </>}>
        {asking && (
          <div className="stack">
            <p>
              {askPasted > 0 && (askBinned > 0 ? "Pasted files are deleted for good. " : asking.files.length === 1 ? "This pasted file is deleted for good." : "Pasted files are deleted for good.")}
              {askBinned > 0 && (askPasted > 0 ? "Assets and Drive files move to the Bin." : asking.files.length === 1 ? "It moves to the Bin, where it can be restored." : "They move to the Bin, where they can be restored.")}
            </p>
            {askUsed.length > 0 && (
              <div className="stack-sm">
                <p>{askUsed.length === 1 ? "One is still used and will show as a broken image there:" : `${askUsed.length} are still used and will show as broken images there:`}</p>
                <ul className="bullets">
                  {askUsed.map((f) => (
                    <li key={keyOf(f)}>
                      <span className="mono">{f.name}</span> — {f.usedIn.length > 0 ? f.usedIn.map(place).join(", ") : asking.reasons?.[keyOf(f)]}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Dialog>

      <Dialog open={cleaning !== null} onClose={() => setCleaning(null)} title="Clean up unused files"
        footer={cleaning && (cleaning.count ? <>
          <button type="button" className="btn btn-danger-solid" disabled={busy} onClick={() => void clean()}>Delete {plural(cleaning.count, "unused file")}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setCleaning(null)}>Cancel</button>
        </> : <button type="button" className="btn" data-autofocus onClick={() => setCleaning(null)}>Close</button>)}>
        {cleaning && (cleaning.count === null ? <Spinner label="Counting unused files" />
          : cleaning.count === 0 ? <p>No pasted file is unused{scopeName ? ` in ${scopeName}` : ""}.</p>
          : <p>{plural(cleaning.count, "pasted file")} that no card, note or doc shows ({humanBytes(cleaning.bytes)}){scopeName ? ` in ${scopeName}` : ""} will be deleted for good.</p>)}
      </Dialog>

      <Dialog open={moving !== null} onClose={() => setMoving(null)} title="Move to a project">
        {moving && (
          <ul className="list">
            {[{ id: "", name: "No project", brandColor: null } as ProjectOption, ...projects].map((p) => {
              const current = (moving.projectId ?? "") === p.id;
              return (
                <li key={p.id || "_none"}>
                  <button type="button" className="row list-row" disabled={busy || current} aria-current={current || undefined} onClick={() => void move(moving, p.id || null)}>
                    {p.id ? <Swatch color={p.brandColor} /> : null}
                    <span className="row-main"><span className={p.id ? "row-title truncate" : "muted"}>{p.name}</span></span>
                    {current && <span className="meta">Current</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Dialog>
    </div>
  );
}
