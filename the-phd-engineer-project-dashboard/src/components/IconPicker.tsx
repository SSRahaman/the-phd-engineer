"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Search, X } from "lucide-react";
import { GCP_ICONS } from "@/lib/icons/gcpIcons";
import { PRIMITIVE_ICONS } from "@/lib/icons/iconKeys";
import { GcpGlyph } from "@/lib/icons/GcpGlyph";
import { primitiveIcon } from "@/lib/icons/icons";

/*
  THE icon picker — one component wherever an icon can be inserted (the rich-text editor's `$icn`,
  the markdown toolbar). It offers both catalogues the app ships: Google Cloud PRODUCTS (referenced
  by the stable `gcp:` code) and vendor-neutral architecture PRIMITIVES.
*/

export interface PickedIcon {
  /** Stable code — "gcp:cloud_run", or a primitive like "server". */
  code: string;
  name: string;
  kind: "gcp" | "primitive";
  /** The URL that renders it (an SVG served by the app). */
  url: string;
}

/*
  >>> RULE: an icon is always inserted WITH ITS NAME IN BOLD. The picture alone is ambiguous once
  it is small, and the words keep the document searchable, readable when exported as plain text,
  and meaningful to Claude reading the raw content. The markup is defined ONCE, here, so rich text
  and markdown stay identical.
*/
export const iconHtml = (i: PickedIcon) => `<img src="${i.url}" alt="${i.name}" title="${i.name}"><strong>${i.name}</strong>`;
export const iconMarkdown = (i: PickedIcon) => `![${i.name}](${i.url}) **${i.name}**`;

const gcp = (g: { code: string; name: string }): PickedIcon => ({ code: g.code, name: g.name, kind: "gcp", url: `/api/gcp-icons/${encodeURIComponent(g.code)}` });
const primitive = (p: { code: string; label: string }): PickedIcon => ({ code: p.code, name: p.label, kind: "primitive", url: `/api/icon-catalog/primitive/${encodeURIComponent(p.code)}` });

function find(q: string): PickedIcon[] {
  const needle = q.trim().toLowerCase();
  // With nothing typed, a useful starter set rather than every icon there is.
  if (!needle) return [...GCP_ICONS.filter((g) => g.set === "unique").map(gcp), ...PRIMITIVE_ICONS.slice(0, 12).map(primitive)].slice(0, 60);
  return [
    ...GCP_ICONS.filter((g) => g.name.toLowerCase().includes(needle) || g.code.includes(needle)).map(gcp),
    ...PRIMITIVE_ICONS.filter((p) => p.label.toLowerCase().includes(needle) || p.code.includes(needle)).map(primitive),
  ].slice(0, 60);
}

export function IconPicker({ onPick, onClose, style }: {
  onPick: (icon: PickedIcon) => void;
  onClose: () => void;
  /** Where to place it, when its owner knows (the caret). Position only. */
  style?: CSSProperties;
}) {
  const [search, setSearch] = useState({ q: "", active: 0 });
  const boxRef = useRef<HTMLDivElement>(null);
  const results = useMemo(() => find(search.q), [search.q]);
  const current = results[search.active];

  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!boxRef.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [onClose]);

  function onKey(e: KeyboardEvent) {
    const move = (by: number) => setSearch((s) => ({ ...s, active: Math.min(Math.max(s.active + by, 0), results.length - 1) }));
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); if (current) onPick(current); }
  }

  return (
    <div ref={boxRef} className="popover" role="dialog" aria-label="Insert icon" onKeyDown={onKey} style={style}>
      <div className="row">
        <label className="input-icon grow">
          <Search size={14} aria-hidden />
          <input autoFocus className="input input-sm" aria-label="Search icons" placeholder="Search icons" value={search.q}
            onChange={(e) => setSearch({ q: e.target.value, active: 0 })} />
        </label>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
      {results.length === 0 ? <p className="meta pad">No icon matches that search.</p> : (
        <div className="icon-grid">
          {results.map((it, i) => (
            <button key={it.kind + it.code} type="button" className={`icon-cell${i === search.active ? " is-active" : ""}`}
              aria-label={it.name} title={it.name} onClick={() => onPick(it)} onMouseMove={() => { if (i !== search.active) setSearch((s) => ({ ...s, active: i })); }}>
              {it.kind === "gcp" ? <GcpGlyph code={it.code} size={22} title={it.name} /> : <PrimitiveGlyph code={it.code} />}
            </button>
          ))}
        </div>
      )}
      <p className="meta truncate" aria-live="polite">{current ? current.name : "Search by product or shape name"}</p>
    </div>
  );
}

function PrimitiveGlyph({ code }: { code: string }) {
  const { Icon } = primitiveIcon(code);
  return <Icon size={20} />;
}
