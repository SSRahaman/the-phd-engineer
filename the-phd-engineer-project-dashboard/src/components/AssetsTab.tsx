"use client";
import { useRef, useState } from "react";
import { FileText, FolderInput, FolderPlus, Plus, Star, Trash2, Upload, X } from "lucide-react";
import { asSeen, assetFileName, lookedFor } from "@/lib/fileName";
import { humanBytes } from "@/lib/fmt";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { refusal, send as request } from "./board/api";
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
import { TagField } from "./ui/TagField";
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

  async function send(url: string, method: Parameters<typeof request>[0], body?: unknown): Promise<boolean> {
    const reply = await request(method, url, body), gone = method === "DELETE" && reply.status === 404;      // deleted before: as this person wanted
    if (!reply.ok && !gone) toast(refusal("That was not saved.", reply), "error");
    return reply.ok || gone;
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
  /** The list has the answer at once: the next tag goes along with the ones before it. */
  async function patch(a: Asset, body: Record<string, unknown>): Promise<Asset | null> {
    const { data, ...reply } = await request<Asset>("PATCH", `/api/assets/${a.id}`, body);
    if (data) assets.setData((all) => (all ?? []).map((x) => (x.id === data.id ? data : x)));
    else toast(refusal("That was not saved.", { ...reply, data }), "error");
    if (reply.status === 409) assets.reload();     // brings what is there now, for the person to compare
    return data;
  }
  /*
    >>> WHY: a change sends all tags of the file. So it says which ones it began with, and it waits for the change before it. From a page that
    was open for long, one new tag took away what Claude had added since, and of two tags taken off quickly the first came back (#card1801).
  */
  const tagging = useRef<Record<string, Promise<Asset | null>>>({});
  function setTags(a: Asset, change: (tags: string[]) => string[]): Promise<Asset | null> {
    return tagging.current[a.id] = (tagging.current[a.id] ?? Promise.resolve(null)).then((last) => {
      const { tags } = last && last.updatedAt > a.updatedAt ? last : a;
      return patch(a, { tags: change(tags), tagsWas: tags });
    });
  }
  async function remove(a: Asset) {
    if (!(await send(`/api/assets/${a.id}`, "DELETE"))) return;
    assets.reload();
    if (a.id === logoAssetId) onChanged();
  }
  async function setLogo(id: string | null) { if (await send(`${base}/logo`, "POST", { assetId: id })) onChanged(); }
  // The name that the server gives it ("My pictures" is "Mypictures"): under the typed one the folder looked empty, and an upload asked nothing.
  async function addFolder(path: string): Promise<boolean> {
    const reply = await request<FolderRow>("POST", `${base}/folders`, { path });
    if (!reply.data) { toast(refusal("The folder was not created.", reply), "error"); return false; }
    const name = reply.data.path;
    if (asSeen(path) !== name) toast(`The folder is here called ${name}. The name of a folder has no spaces and no signs such as &.`);
    folders.reload();
    setFolder(name);
    return true;
  }
  async function assign(scope: string, key: string, assetId: string) {
    if (assetId && await send(`${base}/icons`, "POST", { scope, key, assetId })) icons.reload();
  }
  async function addTag(a: Asset, typed: string): Promise<boolean> {
    const tag = typed.toLowerCase();
    return a.tags.includes(tag) || !!(await setTags(a, (tags) => [...tags, tag]));
  }

  const failed = anyFailed(folders, assets);
  const folderList = folders.data ?? [];
  const all = assets.data ?? [];
  const q = lookedFor(query.trim());
  const shown = all.filter((a) => a.folder === folder && (!q || [a.name, ...a.tags].some((t) => lookedFor(t).includes(q))));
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
          <PromptButton className="btn btn-sm" label="Folder name" placeholder="Folder name" submitLabel="Create" onSubmit={addFolder}><FolderPlus size={14} aria-hidden /> New folder</PromptButton>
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
                    <span key={t} className="tag">{t}<button type="button" aria-label={`Remove tag ${t} from ${a.name}`} onClick={() => void setTags(a, (tags) => tags.filter((x) => x !== t))}><X size={10} /></button></span>
                  ))}
                  <TagField label={`Add a tag to ${a.name}`} onAdd={(tag) => addTag(a, tag)} />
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

      <PaletteEditor projectId={projectId} palette={palette} onSaved={onChanged} />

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
  const [busy, setBusy] = useState(false);
  /*
    >>> WHY: a change sends the whole palette, so it starts from what the server answered last, until the page was read again.
    Two colours that were removed one after the other brought the first one back (#card1795). It says what it started from, because
    Claude can have added a colour since the page was opened (#card1801).
  */
  const [saved, setSaved] = useState<{ over: PaletteColor[]; colours: PaletteColor[] } | null>(null);
  const colours = saved?.over === palette ? saved.colours : palette;
  async function save(next: PaletteColor[]): Promise<boolean> {
    setBusy(true);
    const reply = await request<{ palette: PaletteColor[] }>("POST", `/api/projects/${projectId}/palette`, { palette: next, was: colours });
    setBusy(false);
    if (!reply.data) {
      toast(refusal("The palette was not saved.", reply), "error");
      if (reply.status === 409) onSaved();     // brings what is there now
      return false;
    }
    setSaved({ over: palette, colours: reply.data.palette });
    onSaved();
    return true;
  }
  async function add() { if (await save([...colours, { name: name.trim(), color }])) setName(""); }
  return (
    <section className="panel" aria-labelledby="assets-palette">
      <header className="panel-header"><h2 id="assets-palette" className="section-title">Colour palette</h2></header>
      <div className="stack">
        {colours.length === 0 ? <p className="muted">No colours yet.</p> : (
          <ul className="cluster">
            {colours.map((c, i) => (
              <li key={`${c.color}-${i}`} className="tag">
                <Swatch color={c.color} />
                {c.name || "Unnamed"} <span className="mono">{c.color}</span>
                <button type="button" aria-label={`Remove ${c.name || c.color}`} disabled={busy} onClick={() => void save(colours.filter((_, j) => j !== i))}><X size={11} /></button>
              </li>
            ))}
          </ul>
        )}
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input type="color" className="color-input" aria-label="Colour" value={color} onChange={(e) => setColor(e.target.value)} />
          <input className="input w-short" aria-label="Colour name" placeholder="Name, such as Primary" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn" disabled={busy}><Plus size={14} aria-hidden /> {busy ? "Saving" : "Add colour"}</button>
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
