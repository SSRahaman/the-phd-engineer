"use client";
import { useEffect, useState } from "react";
import { Plus, Trash2, Zap } from "lucide-react";
import { invalidateAbbrCache } from "./RichEditor";

interface Abbr { id: string; key: string; value: string }

export function AbbrManager() {
  const [list, setList] = useState<Abbr[]>([]);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");

  const load = () => fetch("/api/abbreviations").then((r) => r.json()).then(setList).catch(() => {});
  useEffect(() => { load(); }, []);

  async function add() {
    if (!key.trim() || !value.trim()) return;
    const res = await fetch("/api/abbreviations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: key.trim(), value: value.trim() }) });
    if (res.ok) { setKey(""); setValue(""); invalidateAbbrCache(); load(); }
  }
  async function remove(id: string) { await fetch(`/api/abbreviations/${id}`, { method: "DELETE" }); invalidateAbbrCache(); load(); }

  return (
    <div style={{ display: "grid", gap: "1rem", maxWidth: 620 }}>
      <div className="card" style={{ padding: "1rem", display: "grid", gap: ".5rem" }}>
        <label style={{ fontWeight: 600, fontSize: ".9rem" }}>New abbreviation</label>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
          <span className="muted">$</span>
          <input className="input" style={{ maxWidth: 140 }} placeholder="key" value={key} onChange={(e) => setKey(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))} />
          <span className="muted">→</span>
          <input className="input" placeholder="expands to…" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <button className="btn btn-accent" onClick={add}><Plus size={15} /> Add</button>
        </div>
        <p className="muted" style={{ fontSize: ".76rem" }}>Type <code>${key || "key"}</code> in any rich-text box to insert it. Built-in dynamic shortcuts: <code>$now</code>, <code>$today</code>.</p>
      </div>

      <div className="card" style={{ padding: ".5rem" }}>
        {list.length === 0 ? <p className="muted" style={{ padding: "1rem", textAlign: "center", fontSize: ".85rem" }}>No abbreviations yet.</p> :
          list.map((a) => (
            <div key={a.id} style={{ display: "flex", alignItems: "center", gap: ".75rem", padding: ".55rem .75rem", borderBottom: "1px solid var(--line)" }}>
              <Zap size={14} color="var(--accent)" />
              <code style={{ fontWeight: 600 }}>${a.key}</code>
              <span className="muted">→</span>
              <span style={{ flex: 1, fontSize: ".88rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.value}</span>
              <button className="btn btn-ghost" onClick={() => remove(a.id)}><Trash2 size={14} color="var(--danger)" /></button>
            </div>
          ))}
      </div>
    </div>
  );
}
