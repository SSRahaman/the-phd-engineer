"use client";
import { useEffect, useRef, useState } from "react";
import { Upload, FolderPlus, Folder, Trash2, ImageIcon, Star, Plus } from "lucide-react";
import { toast } from "./Toaster";

/*
  Project assets — folders (default assets/icons/live-codebase + user-created),
  uploads (SVG sanitized + PNG/images), set-logo, and icon configs
  (module/section/option → an uploaded icon). Bytes live in the ObjectStore; this
  is the UI over the /assets, /folders, /logo, /icons routes.
*/

interface Asset { id: string; folder: string; name: string; contentType: string; size: number }
interface FolderRow { id: string; path: string }
interface Icon { id: string; scope: string; key: string; assetId: string }

const OPTION_KEYS = ["back", "post", "like", "save", "edit", "delete", "add", "close", "menu", "search"];
const human = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

export function AssetsTab({ projectId, logoAssetId, features, onLogo }: { projectId: string; logoAssetId: string | null; features: { name: string }[]; onLogo: (id: string | null) => void }) {
  const [folders, setFolders] = useState<FolderRow[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [icons, setIcons] = useState<Icon[]>([]);
  const [folder, setFolder] = useState("assets");
  const [newFolder, setNewFolder] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const loadFolders = () => fetch(`/api/projects/${projectId}/folders`).then((r) => r.json()).then(setFolders).catch(() => {});
  const loadAssets = () => fetch(`/api/projects/${projectId}/assets`).then((r) => r.json()).then(setAssets).catch(() => {});
  const loadIcons = () => fetch(`/api/projects/${projectId}/icons`).then((r) => r.json()).then(setIcons).catch(() => {});
  useEffect(() => { loadFolders(); loadAssets(); loadIcons(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function upload(file: File) {
    const res = await fetch(`/api/projects/${projectId}/assets?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(file.name)}`, {
      method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
    });
    if (res.ok) { const a: Asset = await res.json(); setAssets((p) => [a, ...p]); toast(`Uploaded ${a.name}`, "success"); }
    else toast((await res.json().catch(() => ({}))).error || "upload failed", "error");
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

  const inFolder = assets.filter((a) => a.folder === folder);
  const iconAssets = assets.filter((a) => a.folder === "icons" && a.contentType.startsWith("image/"));
  const iconFor = (scope: string, key: string) => icons.find((i) => i.scope === scope && i.key === key)?.assetId || "";

  return (
    <div>
      {/* folders */}
      <div style={{ display: "flex", gap: ".4rem", flexWrap: "wrap", alignItems: "center", marginBottom: ".9rem" }}>
        {folders.map((f) => (
          <button key={f.id} className={`btn ${folder === f.path ? "btn-accent" : ""}`} style={{ padding: ".35rem .6rem" }} onClick={() => setFolder(f.path)}>
            <Folder size={14} /> {f.path}
          </button>
        ))}
        <input className="input" style={{ width: 150, padding: ".35rem .5rem" }} placeholder="new folder…" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addFolder()} />
        <button className="btn" onClick={addFolder}><FolderPlus size={14} /></button>
      </div>

      {/* upload */}
      <div style={{ display: "flex", gap: ".5rem", alignItems: "center", marginBottom: "1rem" }}>
        <button className="btn btn-accent" onClick={() => fileRef.current?.click()}><Upload size={15} /> Upload to {folder}</button>
        <input ref={fileRef} type="file" hidden accept="image/svg+xml,image/png,image/jpeg,image/gif,image/webp,.ico,.pdf"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
        <span className="muted" style={{ fontSize: ".75rem" }}>SVG (sanitized) · PNG · JPG · GIF · WEBP · max 10 MB</span>
      </div>

      {/* asset grid */}
      {inFolder.length === 0 ? <p className="muted" style={{ fontSize: ".85rem" }}>No files in <strong>{folder}</strong> yet.</p> : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(130px,1fr))", gap: ".75rem" }}>
          {inFolder.map((a) => (
            <div key={a.id} className="card" style={{ padding: ".5rem", position: "relative" }}>
              <div style={{ height: 80, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--sunken)", borderRadius: 8, overflow: "hidden" }}>
                {a.contentType.startsWith("image/") ? <img src={`/api/assets/${a.id}`} alt={a.name} style={{ maxWidth: "100%", maxHeight: "100%" }} /> : <ImageIcon size={22} className="muted" />}
              </div>
              <div style={{ fontSize: ".72rem", marginTop: ".35rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={a.name}>{a.name}</div>
              <div className="muted" style={{ fontSize: ".66rem" }}>{human(a.size)}</div>
              <div style={{ display: "flex", gap: ".2rem", marginTop: ".3rem" }}>
                {a.contentType.startsWith("image/") && <button className="btn btn-ghost" style={{ padding: 3 }} title="Set as logo" onClick={() => setLogo(a.id)}><Star size={13} color={a.id === logoAssetId ? "var(--accent)" : "var(--muted)"} fill={a.id === logoAssetId ? "var(--accent)" : "none"} /></button>}
                <button className="btn btn-ghost" style={{ padding: 3, marginLeft: "auto" }} onClick={() => del(a)}><Trash2 size={13} color="var(--danger)" /></button>
              </div>
            </div>
          ))}
        </div>
      )}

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
              <select className="input" style={{ padding: ".25rem .3rem", fontSize: ".76rem", flex: 1 }} value={current} onChange={(e) => assign(scope, k, e.target.value)}>
                <option value="">—</option>
                {iconAssets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}
