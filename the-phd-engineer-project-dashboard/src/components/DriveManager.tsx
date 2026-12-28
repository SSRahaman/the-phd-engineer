"use client";
import { ShareAccess } from "./ShareAccess";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Download, File as FileIcon, FileImage, FileText, Folder, FolderPlus, LayoutGrid, List, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { clearDrafts } from "@/lib/drafts";
import { driveFileName } from "@/lib/fileName";
import { humanBytes, plural } from "@/lib/fmt";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { MarkdownEditor } from "./MarkdownEditor";
import { MultiSelect } from "./MultiSelect";
import { PromptButton } from "./PromptButton";
import { toast } from "./Toaster";
import { OtherText, Unsaved } from "./Unsaved";
import { failure, LONG_MS, refusal, send as request, type Reply } from "./board/api";
import { actorName } from "./board/model";
import { Dialog } from "./ui/Dialog";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
import { PageHeader } from "./ui/PageHeader";
import { RelativeTime } from "./ui/RelativeTime";
import { useFileDrop } from "./ui/useFileDrop";
import { getJson, useFetched } from "./ui/useFetched";
import { useFocusBack } from "./ui/useFocusBack";
import { useHydrated } from "./ui/useHydrated";
import { useDraftOwner, useEdit } from "./useDraft";
import { useUpload } from "./useUpload";

/*
  Drive — the workspace's own files and folders, kept in object storage. Markdown opens in a
  viewer and editor, images are shown, anything else downloads.

  >>> Search covers the WHOLE drive; browsing is one folder. While a search is typed the list is
  the search result, and opening a folder from it ends the search.
*/

interface Node { id: string; parentId: string | null; kind: "folder" | "file"; name: string; contentType: string | null; size: number; color: string | null; addedBy: string; person?: string | null; createdAt: string; updatedAt: string }
interface Listing { nodes: Node[]; path: Node[] }

const ext = (n: Node) => (n.name.includes(".") ? n.name.split(".").pop()!.toLowerCase() : "");
const isSvg = (n: Node) => n.contentType === "image/svg+xml" || ext(n) === "svg";
const isImg = (n: Node) => (n.contentType || "").startsWith("image/");
const isMd = (n: Node) => n.contentType === "text/markdown" || ext(n) === "md" || ext(n) === "markdown";
const isText = (n: Node) => isMd(n) || (n.contentType || "").startsWith("text/");

const TYPES: { value: string; label: string; match: (n: Node) => boolean }[] = [
  { value: "folder", label: "Folders", match: (n) => n.kind === "folder" },
  { value: "image", label: "Images", match: (n) => isImg(n) && !isSvg(n) },
  { value: "svg", label: "SVG", match: isSvg },
  { value: "pdf", label: "PDF", match: (n) => ext(n) === "pdf" },
  { value: "md", label: "Markdown", match: isMd },
  { value: "js", label: "JavaScript and TypeScript", match: (n) => ["js", "jsx", "ts", "tsx", "mjs", "cjs"].includes(ext(n)) },
  { value: "css", label: "CSS", match: (n) => ["css", "scss", "sass", "less"].includes(ext(n)) },
  { value: "json", label: "JSON", match: (n) => ext(n) === "json" },
  { value: "sheet", label: "Spreadsheets", match: (n) => ["xlsx", "xls", "csv"].includes(ext(n)) },
];
const SORTS = [{ value: "name", label: "Name" }, { value: "added", label: "Added" }, { value: "modified", label: "Modified" }, { value: "size", label: "Size" }];
const VIEW_KEY = "phd-drive-view";

function sortNodes(list: Node[], by: string, dir: 1 | -1): Node[] {
  const cmp = (a: Node, b: Node) =>
    by === "size" ? a.size - b.size
      : by === "added" ? a.createdAt.localeCompare(b.createdAt)
      : by === "modified" ? a.updatedAt.localeCompare(b.updatedAt)
      : a.name.localeCompare(b.name);
  // Folders always come first, then the chosen order.
  return [...list].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "folder" ? -1 : 1) || cmp(a, b) * dir);
}
function NodeIcon({ n, size }: { n: Node; size: number }) {
  if (n.kind === "folder") return <Folder size={size} aria-hidden />;
  if (isImg(n)) return <FileImage size={size} aria-hidden />;
  if (isText(n)) return <FileText size={size} aria-hidden />;
  return <FileIcon size={size} aria-hidden />;
}
/** The longest name in the Drive, with its ending: the same for a new folder, a new file and another name. One that is there can be longer (Keep both). */
const NAME = 160;
/** Its time is in the address: the browser keeps a file for a while, and gave the older one after a new version. */
const address = (n: Node) => `/api/drive/${n.id}/raw?v=${encodeURIComponent(n.updatedAt)}`;

export function DriveManager() {
  const [parentId, setParentId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");   // the query, once typing has paused
  const [types, setTypes] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState("name");
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  const [chosenView, setChosenView] = useState<"grid" | "list" | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string; busy?: boolean } | null>(null);
  const [field, pencil, leaving] = useFocusBack<HTMLInputElement>();
  const [preview, setPreview] = useState<OpenFile | null>(null);
  const owner = useDraftOwner();
  const picker = useRef<HTMLInputElement>(null);
  const [receipt, setReceipt] = useState("");
  const { upload: sendFiles, question, busy } = useUpload();

  const hydrated = useHydrated();
  const view = chosenView ?? (hydrated && localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid");
  const pickView = (v: "grid" | "list") => { setChosenView(v); localStorage.setItem(VIEW_KEY, v); };

  useEffect(() => {
    const t = setTimeout(() => setAsked(query.trim()), 200);
    return () => clearTimeout(t);
  }, [query]);

  const folder = useFetched<Listing>(`/api/drive${parentId ? `?parent=${encodeURIComponent(parentId)}` : ""}`);
  const search = useFetched<{ nodes: Node[] }>(asked ? `/api/drive/search?q=${encodeURIComponent(asked)}` : null);
  const searching = asked.length > 0;
  const list = searching ? search : folder;
  const path = folder.data?.path ?? [];
  // The name comes with the folder. Until it is here nothing may say that this is "All files": an upload goes into the open folder.
  const here = path.at(-1)?.name ?? (parentId ? "this folder" : "All files");
  const active = TYPES.filter((t) => types.includes(t.value));
  const shown = sortNodes(
    (list.data?.nodes ?? []).filter((n) => active.length === 0 || active.some((t) => t.match(n))),
    sortBy, sortDir,
  );

  function destination(element: EventTarget | null) {
    const id = element && element instanceof Element ? element.closest<HTMLElement>("[data-drive-folder]")?.dataset.driveFolder : null;
    return id ? shown.find(n => n.id === id && n.kind === "folder") : undefined;
  }
  // Resolve the actual drop independently of hover. A quick release can precede the next render.
  const { over, overTarget, handlers } = useFileDrop({ files: (files, element) => void upload(files, destination(element)) });
  const hovered = destination(overTarget);
  const targetName = hovered?.name ?? here;
  const folderProps = (n: Node) => n.kind === "folder"
    ? { "data-drive-folder": n.id, "data-drop-active": hovered?.id === n.id || undefined } : {};

  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => setReceipt(""), 4000);
    return () => clearTimeout(timer);
  }, [receipt]);

  function reload() { folder.reload(); if (searching) search.reload(); }
  function go(id: string | null) { setQuery(""); setAsked(""); setRenaming(null); setReceipt(""); setParentId(id); }

  async function send<T = unknown>(url: string, body: unknown, method: "POST" | "PATCH" = "POST"): Promise<Reply<T>> {
    const reply = await request<T>(method, url, body);
    if (!reply.ok) toast(refusal("That was not saved.", reply), "error");
    return reply;
  }
  async function upload(files: File[], into?: Node) {
    const parent = into?.id ?? parentId;
    const inFolder = `parent=${encodeURIComponent(parent ?? "")}`;
    setReceipt("");
    const done = await sendFiles(files, {
      label: into?.name ?? here, nameOf: driveFileName, list: `/api/drive?${inFolder}`, to: (name) => `/api/drive/upload?${inFolder}&name=${encodeURIComponent(name)}`,
      namesIn: (answer) => (answer as Listing).nodes.filter((n) => n.kind === "file").map((n) => n.name),
    });
    if (done) setReceipt(done);
    reload();
  }
  async function addFolder(name: string) {
    const { ok } = await send("/api/drive/folder", { parentId, name });
    if (ok) reload();
    return ok;
  }
  async function addDoc(name: string) {
    const file = /\.md$/i.test(name) ? name : `${name}.md`;
    const { data } = await send<Node>("/api/drive/doc", { parentId, name: file, content: `# ${file.replace(/\.md$/i, "")}\n`, was: "" });
    if (!data) return false;
    reload();
    void open(data);
    return true;
  }
  async function open(n: Node) {
    if (n.kind === "folder") { go(n.id); return; }
    if (!isText(n)) { setPreview({ node: n }); return; }
    const { data: d, status } = await getJson<OpenFile>(`/api/drive/${n.id}`);
    if (!d) { toast(failure("The file could not be opened.", { ok: false, status: status ?? 0, data: null, error: null }), "error"); return; }
    setPreview({ ...d, content: d.content ?? "" });
  }
  /** The pencil of the row has the keyboard again. >>> WHY only from its field: leaving it saves too, and whoever has gone on is not called back (#card1795). */
  const handBack = (from: HTMLInputElement | null) => { if (document.activeElement === from) leaving(); };
  /** Enter and leaving the field both save. >>> RULE: the field stays with the name until the server has it (#card1796). */
  async function rename(n: Node) {
    const r = renaming, name = r?.name.trim(), from = field.current;
    if (!r || r.busy) return;
    if (!name || name === n.name) { handBack(from); setRenaming(null); return; }
    setRenaming({ ...r, busy: true });
    const { ok } = await send(`/api/drive/${r.id}`, { name }, "PATCH");
    if (ok) handBack(from);
    setRenaming((now) => (now?.id !== r.id ? now : ok ? null : r));
    if (ok) reload();
  }
  async function remove(n: Node) {
    const reply = await request("DELETE", `/api/drive/${n.id}`, undefined, LONG_MS);
    // 404: somebody else deleted it before, or the answer to the first press was lost. It is gone, as this person wanted.
    if (!reply.ok && reply.status !== 404) { toast(failure(`${n.name} was not deleted.`, reply), "error"); return; }
    if (preview?.node.id === n.id) setPreview(null);
    clearDrafts(owner, `drive/${n.id}`);
    reload();
  }

  const nameOf = (n: Node) => renaming?.id === n.id ? (
    <input ref={field} autoFocus className="input input-sm" aria-label={`New name for ${n.name}`} value={renaming.name} maxLength={Math.max(NAME, n.name.length)} readOnly={renaming.busy}
      onChange={(e) => setRenaming({ id: n.id, name: e.target.value })} onBlur={() => void rename(n)}
      // >>> WHY preventDefault: the pencil has the keyboard before the key is up, and the same press of Enter would open the field again.
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void rename(n); } if (e.key === "Escape") { handBack(e.currentTarget); setRenaming(null); } }} />
  ) : null;
  const actions = (n: Node) => (
    <span className="cluster">
      {/* >>> WHY the `ref` goes and comes back with the field: the pencil stays on the page, and React calls a `ref` only when it is new. */}
      <button ref={renaming?.id === n.id ? undefined : pencil} type="button" className="icon-btn icon-btn-sm" aria-label={`Rename ${n.name}`} onClick={() => setRenaming({ id: n.id, name: n.name })}><Pencil size={13} /></button>
      {n.kind === "file" && <a className="icon-btn icon-btn-sm" href={`${address(n)}&download=1`} aria-label={`Download ${n.name}`}><Download size={13} /></a>}
      <ConfirmButton className="icon-btn icon-btn-sm" aria-label={`Delete ${n.name}`} question={n.kind === "folder" ? `Delete ${n.name} and everything in it?` : `Delete ${n.name}?`} confirmLabel="Delete" onConfirm={() => void remove(n)}><Trash2 size={13} /></ConfirmButton>
    </span>
  );

  return (
    <div className={`page drive-workspace${over ? " is-over" : ""}`} {...handlers}>
      <PageHeader title="Drive"
        meta={
          <nav className="crumbs" aria-label="Folder path">
            {parentId === null ? <span aria-current="page">All files</span> : <button type="button" className="link" onClick={() => go(null)}>All files</button>}
            {path.map((f, i) => (
              <span key={f.id} className="cluster">
                <ChevronRight size={13} aria-hidden />
                {i === path.length - 1 ? <span aria-current="page">{f.name}</span> : <button type="button" className="link" onClick={() => go(f.id)}>{f.name}</button>}
              </span>
            ))}
          </nav>
        }
        actions={
          <>
            {parentId && !searching && <ShareAccess type="folder" targetId={parentId} />}
            <PromptButton className="btn" label="Folder name" placeholder="Folder name" maxLength={NAME} submitLabel="Create" onSubmit={addFolder}><FolderPlus size={14} aria-hidden /> New folder</PromptButton>
            <PromptButton className="btn" label="File name" placeholder="File name" defaultValue="Untitled.md" maxLength={NAME} submitLabel="Create" onSubmit={addDoc}><Plus size={14} aria-hidden /> New markdown file</PromptButton>
            <button type="button" className="btn btn-primary" onClick={() => picker.current?.click()}><Upload size={14} aria-hidden /> Upload</button>
            <input ref={picker} type="file" hidden multiple onChange={(e) => { const files = Array.from(e.target.files ?? []); if (files.length) void upload(files); e.target.value = ""; }} />
          </>
        } />

      <div className="stack">
        <div className="toolbar">
          <input className="input w-search" type="search" aria-label="Search the whole drive" placeholder="Search the whole drive" value={query} onChange={(e) => setQuery(e.target.value)} />
          <MultiSelect values={types} onChange={setTypes} options={TYPES.map((t) => ({ value: t.value, label: t.label }))} placeholder="All types" ariaLabel="File types" noun="types" size="sm" width={180} />
          <span className="cluster push-end">
            <Dropdown size="sm" width={120} ariaLabel="Sort by" value={sortBy} onChange={setSortBy} options={SORTS} />
            <button type="button" className="icon-btn" aria-label={sortDir === 1 ? "Ascending. Switch to descending" : "Descending. Switch to ascending"} onClick={() => setSortDir((d) => (d === 1 ? -1 : 1))}>
              {sortDir === 1 ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
            </button>
            <button type="button" className="icon-btn" aria-pressed={view === "grid"} aria-label="Show as a grid" onClick={() => pickView("grid")}><LayoutGrid size={14} /></button>
            <button type="button" className="icon-btn" aria-pressed={view === "list"} aria-label="Show as a list" onClick={() => pickView("list")}><List size={14} /></button>
          </span>
        </div>
        {searching && search.data && <p className="meta">{plural(shown.length, "result")} in the whole drive</p>}

        <div className={`dropzone dropzone-inline${over ? " is-over" : ""}`}>
          <Upload size={15} aria-hidden />
          <span role="status">{over ? `Drop files into ${targetName}` : receipt || (busy ? "Uploading files" :
            `Drop files here to upload to ${targetName}${shown.some(n => n.kind === "folder") ? ", or drop them on a folder" : ""}.`)}</span>
        </div>
        <div className="drop-area">
          {list.failed && <LoadFailed what={searching ? "The search results" : "This folder"} {...list.failed} />}
          {!list.data ? null : shown.length === 0 ? (
            <EmptyState title={searching ? "No file matches the search." : types.length > 0 ? "Nothing of these types here." : "This folder is empty."} />
          ) : view === "grid" ? (
            <ul className="thumb-grid">
              {shown.map((n) => (
                <li key={n.id} className="thumb" {...folderProps(n)}>
                  <button type="button" className="thumb-open" onClick={() => void open(n)} aria-label={`Open ${n.name}`}>
                    <span className="thumb-img">{isImg(n) ? <img src={address(n)} alt="" loading="lazy" /> : <NodeIcon n={n} size={26} />}</span>
                    {renaming?.id !== n.id && <span className="thumb-name truncate" title={n.name}>{n.name}</span>}
                  </button>
                  {nameOf(n)}
                  <span className="meta">{n.kind === "folder" ? "Folder" : humanBytes(n.size)}, <RelativeTime iso={n.updatedAt} /></span>
                  {actions(n)}
                </li>
              ))}
            </ul>
          ) : (
            <table className="table">
              <thead><tr><th>Name</th><th>Added by</th><th>Added</th><th>Modified</th><th>Size</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {shown.map((n) => (
                  <tr key={n.id} {...folderProps(n)}>
                    <td data-label="Name">
                      {nameOf(n) ?? <button type="button" className="link title-line" onClick={() => void open(n)}><NodeIcon n={n} size={14} /> <span className="truncate">{n.name}</span></button>}
                    </td>
                    <td data-label="Added by">{actorName(n.addedBy, n.person)}</td>
                    <td data-label="Added"><RelativeTime iso={n.createdAt} /></td>
                    <td data-label="Modified"><RelativeTime iso={n.updatedAt} /></td>
                    <td data-label="Size">{n.kind === "folder" ? "" : humanBytes(n.size)}</td>
                    <td data-label="Actions">{actions(n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {question}
      {preview && (
        <FileDialog key={preview.node.id} file={preview} onClose={() => setPreview(null)} onStale={() => void open(preview.node)}
          onSaved={(node, content) => { setPreview((now) => (now?.node.id === preview.node.id ? { node, content } : now)); reload(); }} />
      )}
    </div>
  );
}

/** `cut`: the file is longer than the server sends and takes, and `content` is its beginning. */
interface OpenFile { node: Node; content?: string; cut?: boolean }

/** An open file. A markdown file can be edited, and what is typed stays in this browser until the server has it (docs/drafts.md). */
function FileDialog({ file: { node, content, cut }, onClose, onSaved, onStale }: {
  file: OpenFile; onClose: () => void;
  /** The file as the server has it now: somebody may have renamed or moved it meanwhile. */
  onSaved: (node: Node, content: string) => void;
  /** The server has another text than the one these words began from. */
  onStale: () => void;
}) {
  const edit = useEdit(`drive/${node.id}`, content ?? "", content !== undefined);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const editing = isMd(node) && (opened || !!edit.now);        // unsaved words open the editor by themselves
  const [, editButton, closing] = useFocusBack();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  function closeEditor() { closing(); edit.discard(); setOpened(false); }
  async function save() {
    const sent = edit.read();
    if (!sent) { closeEditor(); return; }
    setBusy(true);
    const reply = await request<Node>("POST", "/api/drive/doc", { id: node.id, parentId: node.parentId, name: node.name, content: sent.value, was: sent.was });
    setBusy(false);
    if (reply.data) { onSaved(reply.data, sent.value); if (edit.saved(sent, sent.value)) { closing(); setOpened(false); } else edit.wait(); return; }
    edit.wait();
    // Not when the file was closed meanwhile: that would open it again, in place of the one that is open now.
    if (reply.status === 409 && alive.current) onStale();
    toast(failure("The file was not saved.", reply), "error");
  }

  return (
    <Dialog open onClose={onClose} title={node.name} wide
      footer={editing ? (
        <>
          {!edit.changed && <Unsaved waiting={edit.waiting} kept={edit.kept} />}
          <button type="button" className="btn" disabled={busy} onClick={closeEditor}>{edit.waiting ? "Discard" : "Cancel"}</button>
          <button type="button" className="btn btn-primary" disabled={busy || edit.changed} onClick={() => void save()}>Save</button>
        </>
      ) : (
        <>
          <a className="btn" href={`${address(node)}&download=1`}><Download size={14} aria-hidden /> Download</a>
          {isMd(node) && !cut && <button ref={editButton} type="button" className="btn btn-primary" onClick={() => setOpened(true)}><Pencil size={14} aria-hidden /> Edit</button>}
        </>
      )}>
      <div className="stack">
        {cut && <p className="notice">This file is too long to show or edit here. You see its beginning. Download it to read or change all of it.</p>}
        {edit.changed && <OtherText what="the file" onKeep={edit.keep} onUse={closeEditor}><MarkdownViewer value={content ?? ""} /></OtherText>}
        {editing ? <MarkdownEditor value={edit.value} onChange={(text) => { setOpened(true); edit.type(text); }} rows={18} />
          : isImg(node) ? <img className="preview-img" src={address(node)} alt={node.name} />
          : isMd(node) ? <MarkdownViewer value={content ?? ""} />
          : content !== undefined ? <pre className="pre">{content}</pre>
          : <p className="muted">This kind of file has no preview. It is {humanBytes(node.size)}.</p>}
        <p className="meta">Added <RelativeTime iso={node.createdAt} /> by {actorName(node.addedBy, node.person, "a person")}, modified <RelativeTime iso={node.updatedAt} /></p>
      </div>
    </Dialog>
  );
}
