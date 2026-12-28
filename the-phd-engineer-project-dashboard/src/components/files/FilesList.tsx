"use client";
import Link from "next/link";
import { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Ellipsis, File as FileIcon, FileText, FolderInput, Search, Trash2, X } from "lucide-react";
import type { DeleteResult } from "@/lib/files";
import { filterFiles, isUnused, MOST_FILES, sumOf, type FileInfoList, type FileKind, type ShownFile, type UsedIn } from "@/lib/fileList";
import { humanBytes, plural } from "@/lib/fmt";
import { refused } from "@/lib/liveConnection";
import { useLive } from "@/lib/useLive";
import { failure, send } from "@/components/board/api";
import { Dropdown } from "@/components/Dropdown";
import { toast } from "@/components/Toaster";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { MenuButton } from "@/components/ui/Menu";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Spinner } from "@/components/ui/Spinner";
import { Swatch } from "@/components/ui/Swatch";
import { SubTabs } from "@/components/ui/Tabs";
import { getJson } from "@/components/ui/useFetched";
import { filesFeed } from "./filesFeed";

/*
  Every uploaded file in one list (lib/files.ts): pasted into a prompt, a card, a note or Claude
  Code; a project's assets; the Drive. With `projectId` it is that project's files only. The page
  has the whole list and narrows it down itself; what it asks for, and when, is in filesFeed.ts.

  >>> RULE: where the files are used comes later than the names (#card1368). Until then `usedIn` is
  undefined, and nothing on this page may read like "unused": no count, no filter, no row.

  >>> RULE: deleting is asymmetric and the confirmation says so. A pasted file is deleted for
  good; an asset or a Drive file moves to the Bin. A pasted file that a card or a note still shows
  is named in the confirmation, with where — the person decides that knowingly (`force`, for the named
  files only), never finds a broken image later.
  >>> The server is asked again right before it deletes: if it finds a use this list did not know
  about, the file is skipped and the question comes back once, naming that place.

  >>> Selection is kept as keys and READ against the current list, so a file that another device
  deleted meanwhile simply stops being selected.
*/

type KindFilter = "all" | FileKind;
interface ProjectOption { id: string; name: string; brandColor: string | null }
/** The files as they were when the question was put, so that it names what the person read. `reasons`: what the server said is still used. */
interface Asking { files: ShownFile[]; reasons?: Record<string, string> }

const KINDS: readonly { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "attachment", label: "Pasted" },
  { id: "asset", label: "Assets" },
  { id: "drive", label: "Drive" },
];
/** In a project a tab of the name Assets stands above these. It is another list, with the button that adds a file. */
const IN_PROJECT = KINDS.filter((k) => k.id !== "drive").map((k) => (k.id === "asset" ? { ...k, label: "From Assets" } : k));
// The kinds of place that are not a project's own content name themselves in their label ("Drive: notes.md") — see UsedIn in lib/fileList.ts.
const USED_AS: Record<UsedIn["type"], string> = {
  card: "Card", note: "Note", doc: "Doc", memory: "Memory", sop: "", log: "Activity",
  roadmap: "", drive: "", product: "", setting: "", session: "", bin: "",
};
/** Rows drawn at once. The counts and the filters are about all of them. */
const DRAWN = 500;
/**
 * The search reads everything ever written: seconds, and longer when the server has just started. A line that hangs gives no error of its own.
 * It is the limit for a delete too: the server searches again before it deletes.
 */
const SEARCH_LIMIT_MS = 120_000;
const HOW: Record<string, string> = { paste: "Pasted", drop: "Dropped", pick: "Picked", api: "Uploaded through the API" };

const keyOf = (f: { kind: FileKind; id: string }) => `${f.kind}:${f.id}`;
const isImage = (f: ShownFile) => f.contentType.startsWith("image/");
const place = (u: UsedIn) => `${USED_AS[u.type]} ${u.label}`.trim();
/** Named in the question as still used. */
const isNamed = ({ reasons }: Asking, f: ShownFile) => (f.usedIn?.length ?? 0) > 0 || reasons?.[keyOf(f)] !== undefined;

function usedText(usedIn: UsedIn[]): string {
  if (usedIn.length === 0) return "Not used";
  return usedIn.length === 1 ? place(usedIn[0]) : `${place(usedIn[0])} and ${usedIn.length - 1} more`;
}
/** null while it is not known: a paste that is filed nowhere may belong to the project that uses it. */
function projectText(f: ShownFile): string | null {
  return f.projectName ?? (f.kind === "drive" ? "Drive" : f.usedIn || f.noProject ? "No project" : null);
}

/** Who added it and how. */
function origin(f: ShownFile): string {
  // "unknown" is what a file found without a record is given (lib/attachments.ts) — it is not a name.
  const by = !f.uploadedBy || f.uploadedBy === "unknown" ? null : f.uploadedBy === "you" ? "you" : /^(ai|claude)$/i.test(f.uploadedBy) ? "Claude" : f.uploadedBy;
  if (f.kind === "asset") return f.source === "assets" ? "Project asset" : `Project asset in ${f.source}`;
  if (f.kind === "drive") return by ? `Added to the Drive by ${by}` : "Added to the Drive";
  if (f.source === "claude") return by ? `Pasted into Claude Code on ${by}` : "Pasted into Claude Code";
  const how = HOW[f.source] ?? "Added";
  return by ? `${how} by ${by}` : how;
}

async function answer<T>(url: string, limit: number): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(limit) });
    if (res.status === 401) refused();
    return res.ok ? ((await res.json()) as T) : null;
  } catch { return null; }
}

function useFiles(projectId?: string) {
  const feed = useMemo(() => filesFeed({
    list: () => getJson<FileInfoList>(`/api/files?list=1${projectId ? `&project=${encodeURIComponent(projectId)}` : ""}`, "no-store").then((r) => r.data),
    places: (pasted) => answer(`/api/files/places${pasted ? "" : "?pasted=0"}`, SEARCH_LIMIT_MS),
  }), [projectId]);
  useEffect(() => feed.open(), [feed]);
  // Look up anew after a "create" as well: Claude Code sends one when a conversation that shows pictures is stored, and they can be in the list already.
  useLive({ areas: ["attachments", "assets", "drive", "trash", "projects"], projectId }, (ev) => void (ev.action === "resync" ? feed.back() : feed.read(ev.area === "attachments" && ev.action === "create")));
  return { feed, ...useSyncExternalStore(feed.watch, feed.state, feed.state) };
}

export function FilesList({ projectId }: { projectId?: string }) {
  const [project, setProject] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [unused, setUnused] = useState(false);
  const [text, setText] = useState("");
  const q = useDeferredValue(text.trim());

  const { feed, files: all, projects, retentionDays, listFailed, looking, lookFailed } = useFiles(projectId);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [previewed, setPreviewed] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [cleaning, setCleaning] = useState<{ count: number; bytes: number } | null>(null);
  const [moving, setMoving] = useState<ShownFile | null>(null);
  const [busy, setBusy] = useState(false);
  const selectAll = useRef<HTMLInputElement>(null);

  const scope = projectId ?? project;
  const inScope = scope === "_none" ? null : scope || undefined;
  const { files, totals, unusedTotals, mayGrow } = useMemo(() => {
    const rows = all ?? [];
    const matching = filterFiles(rows, { project: inScope, kind: kind === "all" ? null : kind, q });
    const known = matching.every((f) => f.usedIn);
    const view = unused ? matching.filter(isUnused) : matching;
    return {
      files: view.slice(0, DRAWN),
      totals: unused && !known ? null : sumOf(view),
      unusedTotals: known ? sumOf(view.filter(isUnused)) : null,
      // A file whose places are not known yet may still turn up in this view.
      mayGrow: rows.some((f) => !f.usedIn && (kind === "all" || f.kind === kind)),
    };
  }, [all, inScope, kind, unused, q]);
  const preview = (previewed && all?.find((f) => keyOf(f) === previewed)) || null;
  const selected = useMemo(() => files.filter((f) => picked.has(keyOf(f))), [files, picked]);
  const allSelected = files.length > 0 && selected.length === files.length;
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selected.length > 0 && !allSelected;
  }, [selected.length, allSelected]);

  const filtered = Boolean(project || kind !== "all" || unused || q);
  const scopeName = projectId ? null : project === "_none" ? "files with no project" : projects.find((p) => p.id === project)?.name ?? null;

  function toggle(f: ShownFile) {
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
    const named = ask.files.filter((f) => isNamed(ask, f)), others = ask.files.filter((f) => !isNamed(ask, f));
    const skipped: DeleteResult["skipped"] = [];
    let deleted = 0;
    setBusy(true);
    // >>> RULE: `force` only for what the question named as used. The server looks at all others once more.
    const parts = ([[others, false], [named, true]] as const).flatMap(([files, force]) =>
      Array.from({ length: Math.ceil(files.length / MOST_FILES) }, (_, i) => ({ group: files.slice(i * MOST_FILES, (i + 1) * MOST_FILES), force })));
    for (const [i, { group, force }] of parts.entries()) {
      const reply = await send<DeleteResult>("DELETE", "/api/files", { ids: group.map((f) => ({ kind: f.kind, id: f.id })), force }, SEARCH_LIMIT_MS);
      if (!reply.ok || !reply.data) {
        setBusy(false);
        toast(failure(deleted > 0 ? "Some of the files were not deleted." : "The files were not deleted.", reply), "error");
        if (deleted > 0) { setAsking({ ...ask, files: parts.slice(i).flatMap((part) => part.group) }); void feed.read(); }
        return;
      }
      deleted += reply.data.deleted;
      skipped.push(...reply.data.skipped);
    }
    setBusy(false);
    const held = new Map(skipped.map((s) => [`${s.kind}:${s.id}`, s.reason]));
    setPicked((old) => new Set([...old].filter((k) => held.has(k))));
    setPreviewed(null);
    if (deleted > 0) toast(`Deleted ${plural(deleted, "file")}.`, "success");
    // A use this list did not know about: ask once more, naming it.
    const stillUsed = others.filter((f) => held.get(keyOf(f))?.startsWith("still shown"));
    setAsking(stillUsed.length > 0 ? { files: stillUsed, reasons: Object.fromEntries(stillUsed.map((f) => [keyOf(f), held.get(keyOf(f)) ?? ""])) } : null);
    // One that somebody else deleted before is gone, as this person wanted.
    const kept = skipped.filter((s) => !s.reason.startsWith("still shown") && s.reason !== "already gone");
    if (kept.length > 0) toast(`${plural(kept.length, "file")} could not be deleted: ${kept[0].reason}.`, "warning");
    // Looking up again reads everything: only when this page is out of date. It said "Not used" of a file that is used, or a Drive file is gone that may have shown pictures.
    void feed.read(stillUsed.some((f) => f.usedIn) || ask.files.some((f) => f.kind === "drive"));
  }

  async function clean(expected: number) {
    setBusy(true);
    const reply = await send<{ deleted: number; bytes: number }>("POST", "/api/files/clean", { olderThanDays: 0, ...(scope ? { project: scope } : {}) }, SEARCH_LIMIT_MS);
    setBusy(false);
    if (!reply.ok || !reply.data) { toast(failure("The unused files were not deleted.", reply), "error"); return; }
    setCleaning(null);
    toast(reply.data.deleted > 0 ? `Deleted ${plural(reply.data.deleted, "unused file")} (${humanBytes(reply.data.bytes)}).` : "There were no unused files to delete.", "success");
    void feed.read(reply.data.deleted !== expected);   // another number: what this page says about unused files is out of date
  }

  async function move(f: ShownFile, to: string | null) {
    setBusy(true);
    const reply = await send("PATCH", `/api/attachments/${f.id}`, { projectId: to });
    setBusy(false);
    if (!reply.ok) { toast(failure("The file was not moved.", reply), "error"); return; }
    setMoving(null);
    toast(to ? `${f.name} moved to ${projects.find((p) => p.id === to)?.name ?? "the project"}.` : `${f.name} is filed under no project.`, "success");
    void feed.read();
  }

  const notKnown = looking ? "Still being looked up" : "Could not be looked up";
  const projectOptions = [
    { value: "", label: "All projects" },
    { value: "_none", label: "No project" },
    ...projects.map((p) => ({ value: p.id, label: p.name })),
  ];
  const askUsed = asking?.files.filter((f) => isNamed(asking, f)) ?? [];
  const askUnknown = asking?.files.some((f) => !f.usedIn && !isNamed(asking, f)) ?? false;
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
        <SubTabs tabs={projectId ? IN_PROJECT : KINDS} value={kind} onChange={(id) => setKind(id as KindFilter)} label="Kind of file" />
        <label className="check-label">
          <input type="checkbox" className="check" checked={unused} onChange={(e) => setUnused(e.target.checked)} />
          Unused only
        </label>
        <div className="input-icon filter-search">
          <Search size={14} aria-hidden />
          <input className="input" type="search" placeholder="Search files" aria-label="Search files" value={text}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && text) { e.stopPropagation(); setText(""); } }} />
          {text && <button type="button" className="icon-btn icon-btn-sm" aria-label="Clear search" onClick={() => setText("")}><X size={14} /></button>}
        </div>
      </div>

      {all && (
        <div className="stack-sm">
          {lookFailed && (
            <div className="notice notice-action" role="status">
              <span>Where the files are used could not be looked up. Check the connection and try again.</span>
              <button type="button" className="btn btn-sm" onClick={() => void feed.retry()}>Try again</button>
            </div>
          )}
          <div className="summary">
            <span>
              {totals && <>
                {plural(totals.count, "file")} · {humanBytes(totals.bytes)}
                {unusedTotals && ` · ${unusedTotals.count} unused${unusedTotals.count > 0 ? ` (${humanBytes(unusedTotals.bytes)})` : ""}`}
                {files.length < totals.count && ` · showing the newest ${files.length}`}
              </>}
              {/* On the Files page the header carries this line; inside a project it is said here. */}
              {projectId && retentionDays > 0 && <>{totals && " · "}Unused pasted files are removed after {plural(retentionDays, "day")} (<Link href="/settings?tab=files">change</Link>)</>}
            </span>
            {looking && <span className="cluster"><Spinner label="Looking up where each file is used" /> Looking up where each file is used</span>}
            {unusedTotals && unusedTotals.count > 0 && (
              <button type="button" className="btn btn-sm" onClick={() => setCleaning(sumOf(filterFiles(all, { project: inScope, unused: true })))}>Clean up unused</button>
            )}
          </div>
        </div>
      )}

      {listFailed && all && <LoadFailed what="The files" stale status={0} busy={false} onRetry={() => void feed.read()} />}
      {!all ? (
        listFailed ? (
          <div className="panel">
            <EmptyState title="The files could not be loaded." body="Check the connection and try again."
              action={<button type="button" className="btn" onClick={() => void feed.read()}>Try again</button>} />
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
          <EmptyState
            title={mayGrow ? (unused ? "It is not known yet which files are unused." : "No files found so far.") : filtered ? "No files match these filters." : "No files yet."}
            body={looking && mayGrow ? "Where each file is used is still being looked up."
              : mayGrow || filtered ? undefined : `Images pasted into a card, a note or Claude Code are listed here, with ${projectId ? "the project’s assets" : "project assets and Drive files"}.`}
            action={filtered ? <button type="button" className="btn" onClick={clearFilters}>Clear filters</button> : undefined} />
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
                <button type="button" className="btn btn-sm btn-danger" onClick={() => setAsking({ files: selected })}>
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
                      ? <button type="button" className="plain-btn row-title row-link truncate" onClick={() => setPreviewed(keyOf(f))}>{f.name}</button>
                      : <a className="row-title row-link truncate" href={f.url} target="_blank" rel="noreferrer">{f.name}</a>}
                    <span className="row-meta">
                      {!projectId && projectText(f) && <span>{projectText(f)}</span>}
                      {f.kind === "attachment" && f.usedIn && <span>{usedText(f.usedIn)}</span>}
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
                      { id: "delete", label: "Delete", icon: <Trash2 size={14} aria-hidden />, danger: true, onSelect: () => setAsking({ files: [f] }) },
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

      <Dialog open={preview !== null} onClose={() => setPreviewed(null)} title={preview?.name ?? ""} wide
        footer={preview && <>
          <a className="btn" href={preview.url} target="_blank" rel="noreferrer">Open original</a>
          <button type="button" className="btn btn-danger" onClick={() => setAsking({ files: [preview] })}>Delete</button>
        </>}>
        {preview && (
          <div className="stack">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <div className="preview"><img src={preview.url} alt={preview.name} /></div>
            <dl className="facts">
              <dt>Project</dt><dd>{projectText(preview) ?? notKnown}</dd>
              {preview.kind === "attachment" && <>
                <dt>Used in</dt>
                <dd>{!preview.usedIn ? notKnown : preview.usedIn.length === 0 ? "Not used" : preview.usedIn.map(place).join(" · ")}</dd>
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
          <button type="button" className="btn btn-danger-solid" disabled={busy} onClick={() => void remove(asking)}>{busy ? "Deleting" : `Delete ${plural(asking.files.length, "file")}`}</button>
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
                      <span className="mono">{f.name}</span> — {f.usedIn?.length ? f.usedIn.map(place).join(", ") : asking.reasons?.[keyOf(f)]}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {askUnknown && <p>{asking.files.length === 1 ? "It is not known yet whether it is still used. If it is, it stays, and you are asked again." : "It is not known yet which of them are still used. A used one stays, and you are asked again."}</p>}
          </div>
        )}
      </Dialog>

      <Dialog open={cleaning !== null} onClose={() => setCleaning(null)} title="Clean up unused files"
        footer={cleaning && <>
          <button type="button" className="btn btn-danger-solid" disabled={busy} onClick={() => void clean(cleaning.count)}>{busy ? "Deleting" : `Delete ${plural(cleaning.count, "unused file")}`}</button>
          <button type="button" className="btn" data-autofocus onClick={() => setCleaning(null)}>Cancel</button>
        </>}>
        {cleaning && <p>{plural(cleaning.count, "pasted file")} that no card, note or doc shows ({humanBytes(cleaning.bytes)}){scopeName ? ` in ${scopeName}` : ""} will be deleted for good. Every file is looked up once more first, so the number can change.</p>}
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
