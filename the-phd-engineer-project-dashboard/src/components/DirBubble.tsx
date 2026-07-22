"use client";
import { useMemo, useState } from "react";
import { ChevronRight, Folder } from "lucide-react";

/*
  Project dir bubble — a dependency-free circle-pack of the directory tree.
  Each bubble is a directory sized by bytes; click one with children to drill in.
  Fed by the indexer's `dirTree` (automation), so it always reflects the real repo.
  >>> WHY hand-rolled packing: no d3 dependency. A spiral-placement pack is compact
  enough and keeps the bundle tiny (the whole app is dependency-light on purpose).
*/

interface DirNode { name: string; path: string; size: number; files: number; children: DirNode[] }
type Packed = DirNode & { x: number; y: number; r: number };

const PALETTE = ["#4f46e5", "#0891b2", "#059669", "#d97706", "#db2777", "#7c3aed", "#dc2626", "#0d9488"];
const hue = (s: string) => PALETTE[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTE.length];
function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const u = ["KB", "MB", "GB", "TB"]; let n = bytes / 1024, i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

/** Spiral-place circles (radius ∝ √size) into a compact cluster. */
function pack(nodes: DirNode[]): Packed[] {
  const max = Math.max(1, ...nodes.map((n) => n.size || 1));
  const items = nodes.map((n) => ({ ...n, r: 14 + 46 * Math.sqrt((n.size || 1) / max) }))
    .sort((a, b) => b.r - a.r);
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
  const [stack, setStack] = useState<DirNode[]>([tree]);
  const current = stack[stack.length - 1];
  const kids = current.children.filter((c) => c.size > 0 || c.files > 0);

  const { packed, vb } = useMemo(() => {
    const p = pack(kids);
    if (p.length === 0) return { packed: p, vb: "-100 -100 200 200" };
    const minX = Math.min(...p.map((c) => c.x - c.r)), maxX = Math.max(...p.map((c) => c.x + c.r));
    const minY = Math.min(...p.map((c) => c.y - c.r)), maxY = Math.max(...p.map((c) => c.y + c.r));
    const pad = 20;
    return { packed: p, vb: `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}` };
  }, [kids]);

  return (
    <div>
      {/* breadcrumb */}
      <div style={{ display: "flex", alignItems: "center", gap: ".25rem", flexWrap: "wrap", marginBottom: ".75rem", fontSize: ".82rem" }}>
        {stack.map((node, i) => (
          <span key={node.path || "root"} style={{ display: "inline-flex", alignItems: "center", gap: ".25rem" }}>
            {i > 0 && <ChevronRight size={13} className="muted" />}
            <button className="btn btn-ghost" style={{ padding: ".2rem .45rem" }} onClick={() => setStack(stack.slice(0, i + 1))}>
              <Folder size={13} /> {node.name} <span className="muted">{human(node.size)}</span>
            </button>
          </span>
        ))}
      </div>

      {kids.length === 0 ? (
        <p className="muted" style={{ fontSize: ".85rem" }}>No sub-directories here — this folder holds {current.files} file(s).</p>
      ) : (
        <svg viewBox={vb} style={{ width: "100%", height: 460, background: "var(--bg)", borderRadius: 12 }}>
          {packed.map((c) => {
            const color = hue(c.name);
            const drillable = c.children.length > 0;
            return (
              <g key={c.path} style={{ cursor: drillable ? "pointer" : "default" }}
                onClick={() => drillable && setStack([...stack, c])}>
                <circle cx={c.x} cy={c.y} r={c.r} fill={color} fillOpacity={0.14} stroke={color} strokeWidth={1.5} />
                <text x={c.x} y={c.y - 2} textAnchor="middle" fontSize={Math.min(13, c.r / 2.6)} fontWeight={600} fill="var(--ink)" style={{ pointerEvents: "none" }}>
                  {c.name.length > 14 ? c.name.slice(0, 13) + "…" : c.name}
                </text>
                {c.r > 24 && (
                  <text x={c.x} y={c.y + 12} textAnchor="middle" fontSize={9} fill="var(--muted)" style={{ pointerEvents: "none" }}>
                    {human(c.size)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      <p className="muted" style={{ fontSize: ".72rem", marginTop: ".5rem" }}>Bubbles are sized by folder size · click a folder to drill in.</p>
    </div>
  );
}

export { human as humanBytes };
