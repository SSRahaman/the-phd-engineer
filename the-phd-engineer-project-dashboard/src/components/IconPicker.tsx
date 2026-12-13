"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { GCP_ICONS } from "@/lib/icons/gcpIcons";
import { PRIMITIVE_ICONS } from "@/lib/icons/iconKeys";
import { GcpGlyph } from "@/lib/icons/GcpGlyph";
import { primitiveIcon } from "@/lib/icons/icons";

/*
  THE icon picker — one component, used everywhere an icon can be inserted:
  the rich-text editor (`$icn`), the markdown editor toolbar, and anything added
  later. Reusability is the point: a new surface wires up `<IconPicker/>` and
  inherits the same catalogue, search, keyboard handling and markup.

  It offers both catalogues the app ships: Google Cloud PRODUCTS (Google's real
  artwork, referenced by the stable `gcp:` code) and vendor-neutral architecture
  PRIMITIVES. Every result carries a code + human name, so the inserted markup is
  self-describing and survives export.
*/

export interface PickedIcon {
  /** stable code — "gcp:cloud_run" or a primitive like "server" */
  code: string;
  name: string;
  kind: "gcp" | "primitive";
  /** the URL that renders it (sandboxed SVG served by the app) */
  url: string;
}

/*
  The markup each editor inserts — defined ONCE here so rich text and markdown stay
  identical. An icon is always inserted WITH ITS NAME IN BOLD: the picture alone is
  ambiguous once it's small, and the words keep the document searchable, readable in
  plain-text export, and meaningful to Claude reading the raw content later.
*/
export const iconHtml = (i: PickedIcon) =>
  `<img src="${i.url}" alt="${i.name}" title="${i.name}"><strong>${i.name}</strong>`;
export const iconMarkdown = (i: PickedIcon) => `![${i.name}](${i.url}) **${i.name}**`;

const PRIMITIVE_URL = (code: string) => `/api/icon-catalog/primitive/${encodeURIComponent(code)}`;

export function IconPicker({ onPick, onClose, style }: {
  onPick: (icon: PickedIcon) => void;
  onClose: () => void;
  /** absolute position supplied by the host (caret coords, button anchor, …) */
  style?: React.CSSProperties;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!boxRef.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [onClose]);

  const results = useMemo<PickedIcon[]>(() => {
    const needle = q.trim().toLowerCase();
    const gcp: PickedIcon[] = GCP_ICONS
      .filter((g) => !needle || g.name.toLowerCase().includes(needle) || g.code.includes(needle))
      .map((g) => ({ code: g.code, name: g.name, kind: "gcp", url: `/api/gcp-icons/${encodeURIComponent(g.code)}` }));
    const prim: PickedIcon[] = PRIMITIVE_ICONS
      .filter((p) => !needle || p.label.toLowerCase().includes(needle) || p.code.includes(needle))
      .map((p) => ({ code: p.code, name: p.label, kind: "primitive", url: PRIMITIVE_URL(p.code) }));
    // when idle show a useful starter set rather than 225 rows
    const list = needle ? [...gcp, ...prim] : [...GCP_ICONS.filter((g) => g.set === "unique").map((g) => ({ code: g.code, name: g.name, kind: "gcp" as const, url: `/api/gcp-icons/${encodeURIComponent(g.code)}` })), ...prim.slice(0, 12)];
    return list.slice(0, 60);
  }, [q]);

  useEffect(() => { setActive(0); }, [q]);

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); const it = results[active]; if (it) onPick(it); }
  }

  return (
    <div ref={boxRef} className="card phd-fade-in" onKeyDown={onKey}
      style={{ position: "absolute", zIndex: 60, width: 300, padding: ".55rem", boxShadow: "var(--shadow)", ...style }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: ".5rem" }}>
        <div style={{ position: "relative", flex: 1 }}>
          <Search size={13} style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--muted)" }} />
          <input ref={inputRef} className="input" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="Search icons — “run”, “bigquery”, “server”…"
            style={{ width: "100%", padding: ".35rem .5rem .35rem 1.7rem", fontSize: ".8rem" }} />
        </div>
        <button className="btn btn-ghost" style={{ padding: ".25rem" }} onClick={onClose} title="Close"><X size={14} /></button>
      </div>
      {results.length === 0 ? (
        <div className="muted" style={{ fontSize: ".78rem", padding: ".5rem" }}>No icon matches “{q}”.</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 4, maxHeight: 220, overflowY: "auto" }}>
          {results.map((it, i) => (
            <button key={it.kind + it.code} title={`${it.name}  (${it.code})`} onClick={() => onPick(it)}
              onMouseEnter={() => setActive(i)}
              style={{ aspectRatio: "1", display: "grid", placeItems: "center", borderRadius: 8, cursor: "pointer",
                border: "1px solid " + (i === active ? "var(--accent)" : "var(--line)"),
                background: i === active ? "var(--sunken)" : "var(--bg)" }}>
              {it.kind === "gcp" ? <GcpGlyph code={it.code} size={22} title={it.name} /> : <PrimitiveGlyph code={it.code} />}
            </button>
          ))}
        </div>
      )}
      <div className="muted" style={{ fontSize: ".66rem", marginTop: ".45rem" }}>
        {results[active] ? <strong>{results[active].name}</strong> : "↑↓ to move · Enter to insert · Esc to close"}
      </div>
    </div>
  );
}

function PrimitiveGlyph({ code }: { code: string }) {
  const { Icon } = primitiveIcon(code);
  return <Icon size={20} />;
}
