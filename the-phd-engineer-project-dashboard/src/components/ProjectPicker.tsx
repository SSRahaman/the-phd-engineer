"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Check, Search } from "lucide-react";

/*
  Searchable project dropdown: fetches the project list once and filters as you type.
  A deep little module — value + onChange in, a searchable picker out. Same trigger and popover
  as the house `Dropdown`.
*/

interface Proj { id: string; name: string; slug: string; brandColor?: string | null }

export function ProjectPicker({ value, onChange, id, "aria-labelledby": labelledBy }: {
  value: string | null;
  onChange: (id: string) => void;
  id?: string;
  "aria-labelledby"?: string;
}) {
  const [projects, setProjects] = useState<Proj[]>([]);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => { fetch("/api/projects").then((r) => (r.ok ? r.json() : [])).then(setProjects).catch(() => {}); }, []);
  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    function onDoc(e: MouseEvent) { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const selected = projects.find((p) => p.id === value) || null;
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? projects.filter((p) => p.name.toLowerCase().includes(s) || p.slug.includes(s)) : projects;
  }, [q, projects]);
  const pick = (p: Proj | undefined) => { if (!p) return; onChange(p.id); setOpen(false); setQ(""); };

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, filtered.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); pick(filtered[active]); }
  }

  return (
    <div ref={box} className="phd-select phd-select-block">
      <button
        type="button" id={id} className="input phd-select-trigger" aria-haspopup="listbox" aria-expanded={open}
        aria-label={labelledBy ? undefined : "Project"} aria-labelledby={labelledBy}
        onClick={() => { setActive(0); setOpen(!open); }}
      >
        {selected && <span className="swatch" style={selected.brandColor ? { background: selected.brandColor } : undefined} aria-hidden />}
        <span className={`grow truncate${selected ? "" : " muted"}`}>{selected ? selected.name : "Select a project"}</span>
        <ChevronDown size={14} className="muted" aria-hidden />
      </button>
      {open && (
        <div className="phd-menu multi-menu">
          <div className="input-icon multi-search">
            <Search size={14} aria-hidden />
            <input ref={search} className="input input-sm" placeholder="Search projects" aria-label="Search projects" value={q}
              onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey} />
          </div>
          <ul role="listbox" className="multi-list">
            {filtered.length === 0 && <li className="menu-label">{projects.length === 0 ? "No projects yet." : "Nothing matches."}</li>}
            {filtered.map((p, i) => (
              <li key={p.id} role="option" aria-selected={p.id === value}
                className={`phd-menu-item${i === active ? " is-active" : ""}`}
                onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(p); }}>
                <span className="swatch" style={p.brandColor ? { background: p.brandColor } : undefined} aria-hidden />
                <span className="grow truncate">{p.name}</span>
                {p.id === value && <Check size={14} aria-hidden />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
