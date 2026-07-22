"use client";
import { useEffect, useState } from "react";
import { KeyRound, Copy, Check, Trash2, Plus, TriangleAlert } from "lucide-react";

interface KeyRow { id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null }

export function KeysManager() {
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<string | null>(null); // raw key, shown once
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = () => fetch("/api/keys").then((r) => r.json()).then(setKeys).catch(() => {});
  useEffect(() => { load(); }, []);

  async function create() {
    if (!name.trim()) return;
    setBusy(true);
    const res = await fetch("/api/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() }) });
    setBusy(false);
    if (res.ok) { const d = await res.json(); setFresh(d.key); setName(""); setCopied(false); load(); }
  }
  async function revoke(id: string) {
    await fetch(`/api/keys/${id}`, { method: "DELETE" });
    load();
  }
  function copy() { if (fresh) { navigator.clipboard.writeText(fresh); setCopied(true); } }

  return (
    <div style={{ display: "grid", gap: "1rem", maxWidth: 640 }}>
      {fresh && (
        <div className="card" style={{ padding: "1rem", borderColor: "var(--accent)" }}>
          <div style={{ display: "flex", gap: ".5rem", alignItems: "center", fontWeight: 650 }}>
            <TriangleAlert size={16} color="var(--warn)" /> Copy this key now — it won't be shown again.
          </div>
          <div style={{ display: "flex", gap: ".5rem", marginTop: ".6rem" }}>
            <code style={{ flex: 1, padding: ".55rem .7rem", background: "var(--sunken)", borderRadius: 10, fontFamily: "ui-monospace, monospace", fontSize: ".8rem", wordBreak: "break-all" }}>{fresh}</code>
            <button className="btn" onClick={copy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "Copied" : "Copy"}</button>
          </div>
          <p className="muted" style={{ fontSize: ".78rem", marginTop: ".5rem" }}>
            Paste it into the CLI when the <code>the-phd-engineer</code> skill asks, or set it as <code>PHD_API_TOKEN</code>.
          </p>
        </div>
      )}

      <div className="card" style={{ padding: "1rem" }}>
        <label style={{ fontWeight: 600, fontSize: ".9rem" }}>New API key</label>
        <div style={{ display: "flex", gap: ".5rem", marginTop: ".5rem" }}>
          <input className="input" placeholder="What is it for? e.g. 'my laptop CLI'" value={name}
            onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} />
          <button className="btn btn-accent" onClick={create} disabled={busy}><Plus size={15} /> Create</button>
        </div>
      </div>

      <div className="card" style={{ padding: ".5rem" }}>
        {keys.length === 0 ? (
          <p className="muted" style={{ padding: "1rem", textAlign: "center", fontSize: ".85rem" }}>No keys yet.</p>
        ) : keys.map((k) => (
          <div key={k.id} style={{ display: "flex", alignItems: "center", gap: ".75rem", padding: ".65rem .75rem", borderBottom: "1px solid var(--line)" }}>
            <KeyRound size={16} color="var(--muted)" />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: ".9rem" }}>{k.name}</div>
              <div className="muted" style={{ fontSize: ".72rem", fontFamily: "ui-monospace, monospace" }}>
                {k.prefix}…  ·  created {new Date(k.createdAt).toLocaleDateString()}  ·  {k.lastUsedAt ? `used ${new Date(k.lastUsedAt).toLocaleDateString()}` : "never used"}
              </div>
            </div>
            <button className="btn btn-ghost" onClick={() => revoke(k.id)} title="Revoke"><Trash2 size={15} color="var(--danger)" /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
