"use client";
import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { humanBytes, plural } from "@/lib/fmt";

/*
  Directory map — the folder tree as packed circles, each sized by bytes. A circle with folders
  inside opens on click or Enter.

  >>> WHY hand-rolled packing: no d3 dependency. A spiral placement is compact enough and keeps
  the bundle small.
  >>> One colour for every circle: size is the only thing the map encodes, so a colour per folder
  would be decoration that reads as meaning.
*/

interface DirNode { name: string; path: string; size: number; files: number; children: DirNode[] }
type Packed = DirNode & { x: number; y: number; r: number };

/** Spiral-place circles (radius grows with the square root of size) into a compact cluster. */
function pack(nodes: DirNode[]): Packed[] {
  const max = Math.max(1, ...nodes.map((n) => n.size || 1));
  const items = nodes.map((n) => ({ ...n, r: 14 + 46 * Math.sqrt((n.size || 1) / max) })).sort((a, b) => b.r - a.r);
  const placed: Packed[] = [];
  for (const it of items) {
    if (placed.length === 0) { placed.push({ ...it, x: 0, y: 0 }); continue; }
    let spot: { x: number; y: number } | null = null;
    for (let ring = 1; ring < 4000 && !spot; ring++) {
      const dist = ring * 3;
      const steps = Math.max(12, Math.floor(dist / 2));
      for (let s = 0; s < steps; s++) {
        const a = (s / steps) * Math.PI * 2;
        const x = Math.cos(a) * dist, y = Math.sin(a) * dist;
        if (placed.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + it.r + 3)) { spot = { x, y }; break; }
      }
    }
    placed.push({ ...it, x: spot?.x ?? 0, y: spot?.y ?? 0 });
  }
  return placed;
}

export function DirBubble({ tree }: { tree: DirNode }) {
  const [trail, setTrail] = useState<DirNode[]>([tree]);
  const current = trail[trail.length - 1];

  const { packed, viewBox } = useMemo(() => {
    const p = pack(current.children.filter((c) => c.size > 0 || c.files > 0));
    if (p.length === 0) return { packed: p, viewBox: "-100 -100 200 200" };
    const minX = Math.min(...p.map((c) => c.x - c.r)), maxX = Math.max(...p.map((c) => c.x + c.r));
    const minY = Math.min(...p.map((c) => c.y - c.r)), maxY = Math.max(...p.map((c) => c.y + c.r));
    const pad = 20;
    return { packed: p, viewBox: `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}` };
  }, [current]);

  return (
    <div className="stack-sm">
      <nav className="crumbs" aria-label="Folder path">
        {trail.map((node, i) => (
          <span key={node.path || "root"} className="cluster">
            {i > 0 && <ChevronRight size={13} aria-hidden />}
            {i === trail.length - 1
              ? <span aria-current="page">{node.name} <span className="meta">{humanBytes(node.size)}</span></span>
              : <button type="button" className="link" onClick={() => setTrail(trail.slice(0, i + 1))}>{node.name}</button>}
          </span>
        ))}
      </nav>

      {packed.length === 0 ? (
        <p className="muted">No folders inside. This one holds {plural(current.files, "file")}.</p>
      ) : (
        <svg className="dir-map" viewBox={viewBox} role="group" aria-label={`Folders in ${current.name}, sized by bytes`}>
          {packed.map((c) => {
            const opens = c.children.length > 0;
            const open = () => setTrail([...trail, c]);
            return (
              <g key={c.path} className={opens ? "is-open" : undefined}
                role={opens ? "button" : undefined} tabIndex={opens ? 0 : undefined}
                aria-label={`${c.name}, ${humanBytes(c.size)}`}
                onClick={opens ? open : undefined}
                onKeyDown={opens ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } } : undefined}>
                <circle cx={c.x} cy={c.y} r={c.r} />
                <text x={c.x} y={c.y - 2} textAnchor="middle" fontSize={Math.min(13, c.r / 2.6)}>{c.name.length > 14 ? `${c.name.slice(0, 13)}…` : c.name}</text>
                {c.r > 24 && <text className="is-sub" x={c.x} y={c.y + 12} textAnchor="middle" fontSize={9}>{humanBytes(c.size)}</text>}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
