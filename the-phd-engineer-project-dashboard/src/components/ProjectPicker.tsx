"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { FolderGit2, ChevronDown, Search, Check } from "lucide-react";

/*
  Searchable, auto-populated project dropdown. Fetches the project list once and
  filters as you type (autocomplete). Used on the "raise task/issue" form so a
  human can target any project. A deep little module: value + onChange in, a
  searchable picker out.
*/

interface Proj { id: string; name: string; slug: string }

export function ProjectPicker({ value, onChange }: { value: string | null; onChange: (id: string) => void }) {
  const [projects, setProjects] = useState<Proj[]>([]);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => { fetch("/api/projects").then((r) => r.json()).then(setProjects).catch(() => {}); }, []);
  useEffect(() => {
    function onDoc(e: MouseEvent) { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const selected = projects.find((p) => p.id === value) || null;
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? projects.filter((p) => p.name.toLowerCase().includes(s) || p.slug.includes(s)) : projects;
  }, [q, projects]);

  return (
    <div ref={box} style={{ position: "relative" }}>
      <button type="button" className="input" onClick={() => setOpen(!open)}
        style={{ display: "flex", alignItems: "center", gap: ".5rem", cursor: "pointer", textAlign: "left" }}>
        <FolderGit2 size={15} className="muted" />
        <span style={{ flex: 1, color: selected ? "var(--ink)" : "var(--muted)" }}>{selected ? selected.name : "Select a project…"}</span>
        <ChevronDown size={15} className="muted" />
      </button>
      {open && (
        <div className="card" style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, right: 0, zIndex: 40, padding: ".3rem", maxHeight: 280, overflow: "auto", boxShadow: "var(--shadow)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: ".2rem .4rem" }}>
            <Search size={14} className="muted" />
            <input autoFocus className="input" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} style={{ padding: ".35rem .4rem" }} />
          </div>
          {filtered.length === 0 ? <div className="muted" style={{ padding: ".5rem", fontSize: ".82rem" }}>{projects.length === 0 ? "No projects yet." : "No match."}</div> :
            filtered.map((p) => (
              <div key={p.id} onClick={() => { onChange(p.id); setOpen(false); setQ(""); }}
                style={{ display: "flex", alignItems: "center", gap: ".5rem", padding: ".4rem .5rem", borderRadius: 6, cursor: "pointer", background: p.id === value ? "var(--sunken)" : undefined }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "var(--sunken)")}
                onMouseLeave={(e) => (e.currentTarget.style.background = p.id === value ? "var(--sunken)" : "transparent")}>
                <FolderGit2 size={14} color="var(--accent)" />
                <span style={{ flex: 1, fontSize: ".88rem" }}>{p.name}</span>
                {p.id === value && <Check size={14} color="var(--accent)" />}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
