"use client";
import { useRef, useState } from "react";
import { FileText, FolderInput, FolderPlus, Plus, Star, Trash2, Upload, X } from "lucide-react";
import { assetFolder } from "@/lib/assetKey";
import { assetFileName } from "@/lib/fileName";
import { humanBytes } from "@/lib/fmt";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { PromptButton } from "./PromptButton";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { MenuButton } from "./ui/Menu";
import { RelativeTime } from "./ui/RelativeTime";
import { Swatch } from "./ui/Swatch";
import { useFileDrop } from "./ui/useFileDrop";
import { anyFailed, useFetched } from "./ui/useFetched";
import { useUpload } from "./useUpload";

/*
  Assets — the project's own files (logo, icons, images), its colour palette, and which icon
  stands for which option or module.

  >>> WHY uploads keep their id: a file that replaces the one with its name in the folder is a new version
  of it, so everything that points at the logo shows the new one. The older one goes to the Bin.
  >>> A bench (Frappe) project keeps assets per app; the picker scopes the list and the upload.
*/

interface Asset { id: string; folder: string; name: string; contentType: string; size: number; tags: string[]; createdAt: string; updatedAt: string }
interface FolderRow { id: string; path: string }
interface IconRow { id: string; scope: string; key: string; assetId: string }
interface PaletteColor { name: string; color: string }

const OPTION_KEYS = ["back", "post", "like", "save", "edit", "delete", "add", "close", "menu", "search"];
const JSON_HEADERS = { "content-type": "application/json" };
const ACCEPT = "image/svg+xml,image/png,image/jpeg,image/gif,image/webp,.ico,.pdf";
const isImage = (a: Asset) => a.contentType.startsWith("image/");

export function AssetsTab({ projectId, logoAssetId, features, palette, defaultApp, onChanged }: {
  projectId: string; logoAssetId: string | null; features: { name: string }[]; palette: PaletteColor[];
  defaultApp?: string | null;
  /** The logo or the palette changed: the page should read the project again. */
  onChanged: () => void;
}) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const base = `/api/projects/${projectId}`;
  const folders = useFetched<FolderRow[]>(`${base}/folders`);
  const assets = useFetched<Asset[]>(`${base}/assets${app ? `?app=${encodeURIComponent(app)}` : ""}`);
  const icons = useFetched<IconRow[]>(`${base}/icons`);
  const [folder, setFolder] = useState("assets");
  const [query, setQuery] = useState("");
  const { over, handlers } = useFileDrop({ files: upload });
  const picker = useRef<HTMLInputElement>(null);
  const { upload: sendFiles, question, busy } = useUpload();

  async function send(url: string, method: string, body?: unknown): Promise<boolean> {
    const res = await fetch(url, { method, headers: body ? JSON_HEADERS : undefined, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    if (res?.ok) return true;
    const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
    toast(why || "That was not saved. Check the connection and try again.", "error");
    return false;
  }
  async function upload(files: File[]) {
    const place = `${base}/assets?folder=${encodeURIComponent(folder)}${app ? `&app=${encodeURIComponent(app)}` : ""}`;
    const done = await sendFiles(files, {
      label: folder, nameOf: assetFileName, list: place, to: (name) => `${place}&name=${encodeURIComponent(name)}`,
      namesIn: (answer) => (answer as Asset[]).map((a) => a.name),
    });
    if (done) toast(done, "success");
    assets.reload();
  }
  async function patch(a: Asset, body: Record<string, unknown>) { if (await send(`/api/assets/${a.id}`, "PATCH", body)) assets.reload(); }
  async function remove(a: Asset) {
    if (!(await send(`/api/assets/${a.id}`, "DELETE"))) return;
    assets.reload();
    if (a.id === logoAssetId) onChanged();
  }
  async function setLogo(id: string | null) { if (await send(`${base}/logo`, "POST", { assetId: id })) onChanged(); }
  // The name that the server gives it ("My pictures" is "Mypictures"): under the typed one the folder looked empty, and an upload asked nothing.
  async function addFolder(path: string) { if (await send(`${base}/folders`, "POST", { path })) { folders.reload(); setFolder(assetFolder(path.slice(0, 120))); } }
  async function assign(scope: string, key: string, assetId: string) {
    if (assetId && await send(`${base}/icons`, "POST", { scope, key, assetId })) icons.reload();
  }
  function addTag(a: Asset, raw: string) {
    const tag = raw.trim().toLowerCase();
    if (tag && !a.tags.includes(tag)) void patch(a, { tags: [...a.tags, tag] });
  }

  const failed = anyFailed(folders, assets);
  const folderList = folders.data ?? [];
  const all = assets.data ?? [];
  const q = query.trim().toLowerCase();
  const shown = all.filter((a) => a.folder === folder && (!q || a.name.toLowerCase().includes(q) || a.tags.some((t) => t.includes(q))));
  const iconAssets = all.filter((a) => a.folder === "icons" && isImage(a));
  const iconFor = (scope: string, key: string) => icons.data?.find((i) => i.scope === scope && i.key === key)?.assetId ?? "";

  return (
    <div className="stack-lg">
      {question}
      <section className="stack" aria-label="Files">
        <div className="toolbar">
          <AppScopePicker apps={apps} value={app} onChange={setApp} noun="assets" />
          <Dropdown size="sm" width={180} ariaLabel="Folder" value={folder} onChange={setFolder}
            options={folderList.length > 0 ? folderList.map((f) => ({ value: f.path, label: f.path })) : [{ value: "assets", label: "assets" }]} />
          <PromptButton className="btn btn-sm" label="Folder name" placeholder="Folder name" submitLabel="Create" onSubmit={(v) => void addFolder(v)}><FolderPlus size={14} aria-hidden /> New folder</PromptButton>
          <input className="input input-sm w-search push-end" type="search" aria-label="Filter by name or tag" placeholder="Filter by name or tag" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>

        <div className={`dropzone${over ? " is-over" : ""}`}
          {...handlers}>
          <span role="status">{busy ? "Uploading files." : <>Drop files here to add them to <span className="mono">{folder}</span>.</>} SVG, PNG, JPG, GIF, WEBP, ICO or PDF, up to 10 MB each.</span>
          <button type="button" className="btn btn-sm" onClick={() => picker.current?.click()}><Upload size={14} aria-hidden /> Choose files</button>
          <input ref={picker} type="file" hidden multiple accept={ACCEPT}
            onChange={(e) => { const files = Array.from(e.target.files ?? []); if (files.length) void upload(files); e.target.value = ""; }} />
        </div>

        {failed && <LoadFailed what="The files" {...failed} />}
        {assets.data && shown.length === 0 && <p className="muted">{q ? "No file matches the filter." : "No files in this folder."}</p>}
        {shown.length > 0 && (
          <ul className="thumb-grid">
            {shown.map((a) => (
              <li key={a.id} className="thumb">
                <span className="thumb-img">{isImage(a) ? <img src={`/api/assets/${a.id}?v=${encodeURIComponent(a.updatedAt)}`} alt="" loading="lazy" /> : <FileText size={22} aria-hidden />}</span>
                <span className="thumb-name truncate" title={a.name}>{a.name}</span>
                <span className="meta">{humanBytes(a.size)}, <RelativeTime iso={a.updatedAt} /></span>
                {a.id === logoAssetId && <span><Badge tone="accent">Logo</Badge></span>}
                <span className="cluster">
                  {a.tags.map((t) => (
                    <span key={t} className="tag">{t}<button type="button" aria-label={`Remove tag ${t} from ${a.name}`} onClick={() => void patch(a, { tags: a.tags.filter((x) => x !== t) })}><X size={10} /></button></span>
                  ))}
                  <input className="tag-input" aria-label={`Add a tag to ${a.name}`} placeholder="Add tag"
                    onKeyDown={(e) => { if (e.key === "Enter") { addTag(a, e.currentTarget.value); e.currentTarget.value = ""; } }} />
                </span>
                <span className="cluster">
                  {isImage(a) && (
                    <button type="button" className="icon-btn icon-btn-sm" aria-pressed={a.id === logoAssetId} aria-label={a.id === logoAssetId ? `Stop using ${a.name} as the logo` : `Use ${a.name} as the logo`}
                      onClick={() => void setLogo(a.id === logoAssetId ? null : a.id)}><Star size={14} /></button>
                  )}
                  {folderList.length > 1 && (
                    <MenuButton className="icon-btn icon-btn-sm" label={`Move ${a.name} to another folder`}
                      items={folderList.map((f) => ({ id: f.id, label: f.path, checked: f.path === a.folder, onSelect: () => { if (f.path !== a.folder) void patch(a, { folder: f.path }); } }))}>
                      <FolderInput size={14} />
                    </MenuButton>
                  )}
                  <ConfirmButton className="icon-btn icon-btn-sm push-end" aria-label={`Delete ${a.name}`} question={`Delete ${a.name}?`} confirmLabel="Delete" onConfirm={() => void remove(a)}><Trash2 size={14} /></ConfirmButton>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <PaletteEditor key={palette.map((c) => c.color + c.name).join("|")} projectId={projectId} palette={palette} onSaved={onChanged} />

      <section className="panel" aria-labelledby="assets-icons">
        <header className="panel-header"><h2 id="assets-icons" className="section-title">Icons</h2></header>
        {icons.failed && <LoadFailed what="The icons" line {...icons.failed} />}
        {!assets.data || !icons.data ? null : iconAssets.length === 0 ? <p className="muted">Upload images to the <span className="mono">icons</span> folder, then assign them here.</p> : (
          <div className="stack">
            <IconGroup title="Options" scope="option" keys={OPTION_KEYS} iconAssets={iconAssets} iconFor={iconFor} assign={assign} />
            {features.length > 0 && <IconGroup title="Modules" scope="module" keys={features.map((f) => f.name)} iconAssets={iconAssets} iconFor={iconFor} assign={assign} />}
          </div>
        )}
      </section>
    </div>
  );
}

function PaletteEditor({ projectId, palette, onSaved }: { projectId: string; palette: PaletteColor[]; onSaved: () => void }) {
  const [name, setName] = useState("");
  // >>> The starting value of the browser's colour well; the user picks the real one.
  const [color, setColor] = useState("#808080");
  async function save(next: PaletteColor[]) {
    const res = await fetch(`/api/projects/${projectId}/palette`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ palette: next }) }).catch(() => null);
    if (!res?.ok) { toast("The palette was not saved. Check the connection and try again.", "error"); return; }
    setName("");
    onSaved();
  }
  return (
    <section className="panel" aria-labelledby="assets-palette">
      <header className="panel-header"><h2 id="assets-palette" className="section-title">Colour palette</h2></header>
      <div className="stack">
        {palette.length === 0 ? <p className="muted">No colours yet.</p> : (
          <ul className="cluster">
            {palette.map((c, i) => (
              <li key={`${c.color}-${i}`} className="tag">
                <Swatch color={c.color} />
                {c.name || "Unnamed"} <span className="mono">{c.color}</span>
                <button type="button" aria-label={`Remove ${c.name || c.color}`} onClick={() => void save(palette.filter((_, j) => j !== i))}><X size={11} /></button>
              </li>
            ))}
          </ul>
        )}
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); void save([...palette, { name: name.trim(), color }]); }}>
          <input type="color" className="color-input" aria-label="Colour" value={color} onChange={(e) => setColor(e.target.value)} />
          <input className="input w-short" aria-label="Colour name" placeholder="Name, such as Primary" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn"><Plus size={14} aria-hidden /> Add colour</button>
        </form>
      </div>
    </section>
  );
}

function IconGroup({ title, scope, keys, iconAssets, iconFor, assign }: {
  title: string; scope: string; keys: string[]; iconAssets: Asset[];
  iconFor: (scope: string, key: string) => string; assign: (scope: string, key: string, assetId: string) => void;
}) {
  const options = [{ value: "", label: "None" }, ...iconAssets.map((a) => ({ value: a.id, label: a.name }))];
  return (
    <div className="stack-sm">
      <h3 className="label">{title}</h3>
      <div className="field-grid">
        {keys.map((k) => (
          <Field key={k} label={k}>
            <Dropdown size="sm" width="100%" ariaLabel={`Icon for ${k}`} value={iconFor(scope, k)} onChange={(v) => assign(scope, k, v)} options={options} />
          </Field>
        ))}
      </div>
    </div>
  );
}
