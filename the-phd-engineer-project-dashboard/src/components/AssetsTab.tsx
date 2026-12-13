"use client";
import { useEffect, useRef, useState } from "react";
import { Upload, FolderPlus, Folder, Trash2, ImageIcon, Star, Plus, Search, X, Palette as PaletteIcon, Lock, Waypoints } from "lucide-react";
import { isDefaultFolder } from "@/lib/store/defaults";
import { toast } from "./Toaster";
import { Dropdown } from "./Dropdown";
import { useBenchApps, AppScopePicker } from "./AppScope";
import { fmtTs } from "@/lib/fmt";

/*
  Project assets — folders (default assets/icons/live-codebase + custom), drag &
  drop upload, searchable/taggable files, set-logo, drag-to-folder move, and
  module/section/option icon configs, plus the project colour palette.
  >>> WHY id-stable uploads: re-uploading a file (a new logo) keeps its asset id
  (server upserts on folder+name) so references stay valid; updatedAt tracks it.
*/

interface Asset { id: string; folder: string; name: string; contentType: string; size: number; tags: string[]; createdAt: string; updatedAt: string }
interface FolderRow { id: string; path: string }
interface Icon { id: string; scope: string; key: string; assetId: string }
interface PaletteColor { name: string; color: string }

const OPTION_KEYS = ["back", "post", "like", "save", "edit", "delete", "add", "close", "menu", "search"];
const human = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

export function AssetsTab({ projectId, logoAssetId, features, palette: palette0, onLogo, onPalette, defaultApp }: {
  projectId: string; logoAssetId: string | null; features: { name: string }[]; palette: PaletteColor[];
  onLogo: (id: string | null) => void; onPalette: (p: PaletteColor[]) => void; defaultApp?: string | null;
}) {
  const [folders, setFolders] = useState<FolderRow[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [icons, setIcons] = useState<Icon[]>([]);
  const [folder, setFolder] = useState("assets");
  const [newFolder, setNewFolder] = useState("");
  const [query, setQuery] = useState("");
  const [dropping, setDropping] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // A Frappe bench holds many apps, each with its OWN assets — scope like the other tabs. "" = bench.
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");

  const loadFolders = () => fetch(`/api/projects/${projectId}/folders`).then((r) => r.json()).then(setFolders).catch(() => {});
  const loadAssets = () => fetch(`/api/projects/${projectId}/assets${app ? `?app=${encodeURIComponent(app)}` : ""}`).then((r) => r.json()).then(setAssets).catch(() => {});
  const loadIcons = () => fetch(`/api/projects/${projectId}/icons`).then((r) => r.json()).then(setIcons).catch(() => {});
  useEffect(() => { loadFolders(); loadIcons(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadAssets(); }, [app]); // eslint-disable-line react-hooks/exhaustive-deps

  async function uploadFiles(files: File[]) {
    for (const file of files) {
      const res = await fetch(`/api/projects/${projectId}/assets?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(file.name)}${app ? `&app=${encodeURIComponent(app)}` : ""}`, {
        method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
      });
      if (res.ok) { const a: Asset = await res.json(); setAssets((p) => [a, ...p.filter((x) => x.id !== a.id)]); toast(`Uploaded ${a.name}`, "success"); }
      else toast((await res.json().catch(() => ({}))).error || "upload failed", "error");
    }
  }
  async function addFolder() {
    if (!newFolder.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/folders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: newFolder.trim() }) });
    if (res.ok) { setNewFolder(""); loadFolders(); toast("Folder created", "success"); } else toast("could not create folder", "error");
  }
  async function del(a: Asset) { await fetch(`/api/assets/${a.id}`, { method: "DELETE" }); setAssets((p) => p.filter((x) => x.id !== a.id)); if (a.id === logoAssetId) onLogo(null); }
  async function setLogo(id: string | null) { await fetch(`/api/projects/${projectId}/logo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assetId: id }) }); onLogo(id); toast(id ? "Logo set" : "Logo cleared", "success"); }
  async function assignIcon(scope: string, key: string, assetId: string) {
    if (!assetId) return;
    const res = await fetch(`/api/projects/${projectId}/icons`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope, key, assetId }) });
    if (res.ok) loadIcons();
  }
  async function patchAsset(id: string, body: Record<string, unknown>) {
    const res = await fetch(`/api/assets/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) { const a: Asset = await res.json(); setAssets((p) => p.map((x) => x.id === id ? a : x)); }
  }
  const addTag = (a: Asset, t: string) => { const tag = t.trim().toLowerCase(); if (tag && !a.tags.includes(tag)) patchAsset(a.id, { tags: [...a.tags, tag] }); };
  const removeTag = (a: Asset, t: string) => patchAsset(a.id, { tags: a.tags.filter((x) => x !== t) });
  const moveToFolder = (assetId: string, toFolder: string) => { patchAsset(assetId, { folder: toFolder }); toast(`Moved to ${toFolder}`, "info"); };

  const q = query.trim().toLowerCase();
  const shown = assets.filter((a) => a.folder === folder && (!q || a.name.toLowerCase().includes(q) || a.tags.some((t) => t.includes(q))));
  const iconAssets = assets.filter((a) => a.folder === "icons" && a.contentType.startsWith("image/"));
  const iconFor = (scope: string, key: string) => icons.find((i) => i.scope === scope && i.key === key)?.assetId || "";

  return (
    <div>
      <AppScopePicker apps={apps} value={app} onChange={setApp} noun="assets" />
      {/* folders (drop targets for move) */}
      <div style={{ display: "flex", gap: ".4rem", flexWrap: "wrap", alignItems: "center", marginBottom: ".7rem" }}>
        {folders.map((f) => {
          const sys = isDefaultFolder(f.path);
          return (
            <button key={f.id} className={`btn ${folder === f.path ? "btn-accent" : ""}`} style={{ padding: ".35rem .6rem" }}
              title={sys ? "System folder — always here, can't be renamed or deleted" : undefined}
              onClick={() => setFolder(f.path)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); const aid = e.dataTransfer.getData("assetId"); if (aid) moveToFolder(aid, f.path); }}>
              {f.path === "mind-map" ? <Waypoints size={14} /> : sys ? <Lock size={13} /> : <Folder size={14} />} {f.path}
            </button>
          );
        })}
        <input className="input" style={{ width: 140, padding: ".35rem .5rem" }} placeholder="new folder…" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addFolder()} />
        <button className="btn" onClick={addFolder}><FolderPlus size={14} /></button>
        <div style={{ display: "flex", alignItems: "center", gap: ".3rem", marginLeft: "auto" }}>
          <Search size={14} className="muted" />
          <input className="input" style={{ width: 170, padding: ".35rem .5rem" }} placeholder="search name / tag…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>

      {/* drop zone + upload */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDropping(true); }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => { e.preventDefault(); setDropping(false); const files = Array.from(e.dataTransfer.files); if (files.length) uploadFiles(files); }}
        className="card"
        style={{ padding: "1rem", marginBottom: "1rem", border: `1.5px dashed ${dropping ? "var(--accent)" : "var(--line)"}`, background: dropping ? "color-mix(in srgb, var(--accent) 6%, transparent)" : "var(--surface)", textAlign: "center", transition: "background .12s, border-color .12s" }}>
        <Upload size={20} color={dropping ? "var(--accent)" : "var(--muted)"} />
        <div style={{ fontSize: ".85rem", marginTop: ".3rem" }}><strong>Drag & drop</strong> files here, or <button className="btn btn-ghost" style={{ padding: ".1rem .3rem", color: "var(--accent)" }} onClick={() => fileRef.current?.click()}>browse</button> — into <strong>{folder}</strong></div>
        <div className="muted" style={{ fontSize: ".72rem" }}>SVG (sanitized) · PNG · JPG · GIF · WEBP · max 10 MB</div>
        <input ref={fileRef} type="file" hidden multiple accept="image/svg+xml,image/png,image/jpeg,image/gif,image/webp,.ico,.pdf"
          onChange={(e) => { const fs = Array.from(e.target.files || []); if (fs.length) uploadFiles(fs); e.target.value = ""; }} />
      </div>

      {/* asset grid */}
      {shown.length === 0 ? <p className="muted" style={{ fontSize: ".85rem" }}>{q ? "No match." : <>No files in <strong>{folder}</strong> yet.</>}</p> : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(160px,1fr))", gap: ".75rem" }}>
          {shown.map((a) => (
            <div key={a.id} className="card" draggable style={{ padding: ".5rem", cursor: "grab" }}
              onDragStart={(e) => e.dataTransfer.setData("assetId", a.id)} title="Drag onto a folder to move">
              <div style={{ height: 78, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--sunken)", borderRadius: 8, overflow: "hidden" }}>
                {a.contentType.startsWith("image/") ? <img src={`/api/assets/${a.id}`} alt={a.name} style={{ maxWidth: "100%", maxHeight: "100%" }} /> : <ImageIcon size={22} className="muted" />}
              </div>
              <div style={{ fontSize: ".72rem", marginTop: ".35rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={a.name}>{a.name}</div>
              <div className="muted" style={{ fontSize: ".64rem" }}>{human(a.size)} · {fmtTs(a.updatedAt)}</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: ".2rem", marginTop: ".3rem" }}>
                {a.tags.map((t) => <span key={t} className="chip" style={{ fontSize: ".64rem", padding: ".05rem .4rem", cursor: "pointer" }} onClick={() => removeTag(a, t)}>{t} <X size={9} /></span>)}
                <input placeholder="+tag" style={{ width: 44, border: 0, background: "transparent", fontSize: ".64rem", outline: "none", color: "var(--ink)" }}
                  onKeyDown={(e) => { if (e.key === "Enter") { addTag(a, (e.target as HTMLInputElement).value); (e.target as HTMLInputElement).value = ""; } }} />
              </div>
              <div style={{ display: "flex", gap: ".2rem", marginTop: ".2rem" }}>
                {a.contentType.startsWith("image/") && <button className="btn btn-ghost" style={{ padding: 3 }} title="Set as logo" onClick={() => setLogo(a.id)}><Star size={13} color={a.id === logoAssetId ? "var(--accent)" : "var(--muted)"} fill={a.id === logoAssetId ? "var(--accent)" : "none"} /></button>}
                <button className="btn btn-ghost" style={{ padding: 3, marginLeft: "auto" }} onClick={() => del(a)}><Trash2 size={13} color="var(--danger)" /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      <PaletteEditor projectId={projectId} palette={palette0} onPalette={onPalette} />

      {/* icon configs */}
      <div style={{ marginTop: "1.5rem" }}>
        <h3 style={{ fontSize: "1rem", fontWeight: 650, marginBottom: ".3rem" }}>Icon configs</h3>
        <p className="muted" style={{ fontSize: ".8rem", marginBottom: ".6rem" }}>Assign an uploaded icon (from the <strong>icons</strong> folder) to an option, module, or section.</p>
        {iconAssets.length === 0 ? <p className="muted" style={{ fontSize: ".82rem" }}>Upload icons to the <strong>icons</strong> folder first.</p> : (
          <div style={{ display: "grid", gap: ".75rem" }}>
            <IconRowGroup title="Options (back / post / like …)" scope="option" keys={OPTION_KEYS} iconAssets={iconAssets} iconFor={iconFor} assign={assignIcon} />
            {features.length > 0 && <IconRowGroup title="Modules" scope="module" keys={features.map((f) => f.name)} iconAssets={iconAssets} iconFor={iconFor} assign={assignIcon} />}
          </div>
        )}
      </div>
    </div>
  );
}

function PaletteEditor({ projectId, palette, onPalette }: { projectId: string; palette: PaletteColor[]; onPalette: (p: PaletteColor[]) => void }) {
  const [colors, setColors] = useState<PaletteColor[]>(palette);
  const [name, setName] = useState(""); const [color, setColor] = useState("#4f46e5");
  async function save(next: PaletteColor[]) {
    setColors(next);
    const res = await fetch(`/api/projects/${projectId}/palette`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ palette: next }) });
    if (res.ok) { onPalette(next); } else toast("could not save palette", "error");
  }
  return (
    <div style={{ marginTop: "1.5rem" }}>
      <h3 style={{ fontSize: "1rem", fontWeight: 650, marginBottom: ".3rem", display: "flex", alignItems: "center", gap: ".4rem" }}><PaletteIcon size={16} /> Colour palette</h3>
      <p className="muted" style={{ fontSize: ".8rem", marginBottom: ".6rem" }}>The project&apos;s UI colours (if it has a UI).</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: ".5rem", marginBottom: ".6rem" }}>
        {colors.map((c, i) => (
          <div key={i} className="card" style={{ padding: ".4rem .5rem", display: "flex", alignItems: "center", gap: ".4rem" }}>
            <span style={{ width: 18, height: 18, borderRadius: 4, background: c.color, border: "1px solid var(--line)" }} />
            <div style={{ fontSize: ".78rem" }}>{c.name || <span className="muted">unnamed</span>} <code className="muted" style={{ fontSize: ".68rem" }}>{c.color}</code></div>
            <button className="btn btn-ghost" style={{ padding: 2 }} onClick={() => save(colors.filter((_, j) => j !== i))}><X size={12} color="var(--danger)" /></button>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: ".4rem", alignItems: "center" }}>
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} style={{ width: 36, height: 28, border: 0, background: "none", cursor: "pointer" }} />
        <input className="input" style={{ width: 130, padding: ".35rem .5rem" }} placeholder="colour name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && /^#[0-9a-fA-F]{3,8}$/.test(color)) { save([...colors, { name, color }]); setName(""); } }} />
        <button className="btn" onClick={() => { if (/^#[0-9a-fA-F]{3,8}$/.test(color)) { save([...colors, { name, color }]); setName(""); } }}><Plus size={14} /> Add colour</button>
      </div>
    </div>
  );
}

function IconRowGroup({ title, scope, keys, iconAssets, iconFor, assign }: { title: string; scope: string; keys: string[]; iconAssets: Asset[]; iconFor: (s: string, k: string) => string; assign: (s: string, k: string, a: string) => void }) {
  return (
    <div className="card" style={{ padding: ".7rem .85rem" }}>
      <div style={{ fontWeight: 600, fontSize: ".85rem", marginBottom: ".5rem" }}>{title}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(180px,1fr))", gap: ".5rem" }}>
        {keys.map((k) => {
          const current = iconFor(scope, k);
          return (
            <div key={k} style={{ display: "flex", alignItems: "center", gap: ".5rem" }}>
              <div style={{ width: 26, height: 26, borderRadius: 6, background: "var(--sunken)", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", flexShrink: 0 }}>
                {current ? <img src={`/api/assets/${current}`} alt={k} style={{ maxWidth: "100%", maxHeight: "100%" }} /> : <Plus size={12} className="muted" />}
              </div>
              <span style={{ fontSize: ".8rem", width: 64, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{k}</span>
              <div style={{ flex: 1 }}>
                <Dropdown size="sm" width="100%" ariaLabel={`Icon for ${k}`} value={current || ""} onChange={(v) => assign(scope, k, v)}
                  options={[{ value: "", label: "—" }, ...iconAssets.map((a) => ({ value: a.id, label: a.name }))]} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
