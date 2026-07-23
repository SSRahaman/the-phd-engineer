"use client";
import { useState } from "react";
import { Boxes, Sparkles, FolderTree, Trash2, RefreshCw } from "lucide-react";
import { toast } from "./Toaster";
import { fmtTs } from "@/lib/fmt";

/*
  The CREATIVE structure map (Pass 7): the AI groups the codebase's folders into
  logical zones (UI layer, data layer, API…) with per-folder purposes and a colour
  per zone — a view of UNDERSTANDING, distinct from the mechanical dir bubble. The
  AI generates it via phd_set_structure; here we render it, and offer a starter
  seed (from the feature map) so the tab isn't blank before the AI runs.
*/

interface Node { path: string; label: string; purpose: string }
interface Group { name: string; color: string; summary: string; nodes: Node[] }
interface StructureDoc { summary: string; groups: Group[]; generatedAt: string; by: string }

const SEED_COLORS = ["#4f46e5", "#0891b2", "#059669", "#d97706", "#db2777", "#7c3aed"];

export function StructureTab({ projectId, structure, features, onStructure }: {
  projectId: string; structure: StructureDoc | null; features: { name: string; tag: string; dirs: string[] }[];
  onStructure: (s: StructureDoc | null) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function save(doc: { summary: string; groups: Group[] }) {
    setBusy(true);
    const res = await fetch(`/api/projects/${projectId}/structure`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...doc, by: "you" }) });
    setBusy(false);
    if (res.ok) { onStructure(await res.json()); toast("Structure saved", "success"); } else toast("could not save", "error");
  }
  async function clear() { await fetch(`/api/projects/${projectId}/structure`, { method: "DELETE" }); onStructure(null); }
  function seed() {
    if (features.length === 0) { toast("Re-index first so there are folders to group.", "warning"); return; }
    // A neutral starter: one zone per feature dir. The AI reorganises into real layers.
    const groups: Group[] = features.slice(0, 12).map((f, i) => ({
      name: f.name, color: SEED_COLORS[i % SEED_COLORS.length], summary: "",
      nodes: f.dirs.map((d) => ({ path: d, label: f.name, purpose: "" })),
    }));
    save({ summary: "Starter map from the feature index — ask Claude to enrich it into logical zones.", groups });
  }

  if (!structure) {
    return (
      <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
        <Sparkles size={26} color="var(--accent)" />
        <p style={{ margin: ".6rem 0 .2rem", fontWeight: 600 }}>No structure map yet</p>
        <p className="muted" style={{ fontSize: ".85rem", maxWidth: 460, margin: "0 auto 1rem" }}>
          Ask Claude to generate one — it groups your folders into logical zones (UI layer, data layer, API…) with a purpose for each, per its understanding. Or seed a starter you can hand to Claude to enrich.
        </p>
        <button className="btn btn-accent" onClick={seed} disabled={busy}><Sparkles size={15} /> {busy ? "Seeding…" : "Seed a starter"}</button>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", marginBottom: "1rem" }}>
        <div>
          <p style={{ fontSize: ".9rem" }}>{structure.summary}</p>
          <p className="muted" style={{ fontSize: ".72rem", marginTop: ".3rem" }}>{structure.groups.length} zones · by {structure.by === "ai" ? "Claude" : structure.by} · {fmtTs(structure.generatedAt)}</p>
        </div>
        <div style={{ display: "flex", gap: ".4rem", flexShrink: 0 }}>
          <button className="btn" onClick={seed} disabled={busy} title="Re-seed from features"><RefreshCw size={14} /></button>
          <button className="btn" onClick={clear} title="Clear"><Trash2 size={14} color="var(--danger)" /></button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(300px,1fr))", gap: "1rem", alignItems: "start" }}>
        {structure.groups.map((g, i) => (
          <div key={i} className="card" style={{ padding: 0, overflow: "hidden", borderTop: `3px solid ${g.color}` }}>
            <div style={{ padding: ".7rem .85rem", background: `color-mix(in srgb, ${g.color} 10%, transparent)` }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".5rem", fontWeight: 650 }}>
                <Boxes size={16} color={g.color} /> {g.name}
                <span className="muted" style={{ fontSize: ".72rem", marginLeft: "auto" }}>{g.nodes.length}</span>
              </div>
              {g.summary && <p className="muted" style={{ fontSize: ".78rem", marginTop: ".3rem" }}>{g.summary}</p>}
            </div>
            <div style={{ padding: ".6rem .7rem", display: "grid", gap: ".45rem" }}>
              {g.nodes.map((n, j) => (
                <div key={j} style={{ display: "flex", gap: ".5rem", alignItems: "flex-start" }}>
                  <FolderTree size={14} color={g.color} style={{ marginTop: 2, flexShrink: 0 }} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: ".84rem", fontWeight: 550 }}>{n.label || n.path}</div>
                    <div className="muted" style={{ fontSize: ".7rem", fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{n.path}</div>
                    {n.purpose && <div className="muted" style={{ fontSize: ".78rem", marginTop: ".15rem" }}>{n.purpose}</div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
