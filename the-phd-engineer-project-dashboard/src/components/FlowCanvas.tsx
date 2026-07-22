"use client";
import { useMemo, useRef, useState, useCallback } from "react";

/*
  Mind-map / architecture canvas — a functional, dependency-free SVG renderer
  (the same principle as kflow's FlowCanvas: the world is ONE <g transform>, so
  pan/zoom only re-renders the transform string, never the nodes).

  >>> WHY a subset: kflow's production router (obstacle avoidance, pinned anchors,
  40+ shape niceties) is huge; the Foundation renders nodes + labels + feature
  tags + auto-routed nearest-side elbow arrows + pan/zoom/select. Claude BUILDS the
  scene via the API/MCP; this VIEWER is how a human reads it. Extend the router in
  a later pass — the scene model is already the full kflow model.

  Interface: <FlowCanvas scene={validatedScene} />. Everything else is internal.
*/

type El = Record<string, unknown>;
interface Scene { els: El[] }
type XY = { x: number; y: number };

const n = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const s = (v: unknown) => (typeof v === "string" ? v : undefined);

export function FlowCanvas({ scene }: { scene: Scene }) {
  const els = scene.els || [];
  const byId = useMemo(() => {
    const m = new Map<string, El>();
    for (const e of els) m.set(String(e.id), e);
    return m;
  }, [els]);

  const [view, setView] = useState({ x: 60, y: 60, scale: 1 });
  const [sel, setSel] = useState<string | null>(null);
  const drag = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null);

  const onWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    setView((v) => {
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const scale = Math.min(4, Math.max(0.15, v.scale * factor));
      // zoom about the cursor
      const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
      const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
      return { scale, x: cx - (cx - v.x) * (scale / v.scale), y: cy - (cy - v.y) * (scale / v.scale) };
    });
  }, []);

  const onDown = (e: React.PointerEvent) => {
    if (e.target === e.currentTarget) { setSel(null); drag.current = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; (e.currentTarget as SVGElement).setPointerCapture(e.pointerId); }
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    setView((v) => ({ ...v, x: drag.current!.vx + (e.clientX - drag.current!.sx), y: drag.current!.vy + (e.clientY - drag.current!.sy) }));
  };
  const onUp = () => { drag.current = null; };

  const selEl = sel ? byId.get(sel) : null;

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <svg width="100%" height="100%" onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
        style={{ background: "var(--bg)", touchAction: "none", cursor: drag.current ? "grabbing" : "grab", display: "block" }}>
        <defs>
          <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            <circle cx="1" cy="1" r="1" fill="var(--line)" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#grid)" pointerEvents="none" />
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {/* arrows first (under nodes) */}
          {els.filter((e) => e.kind === "arrow" || e.kind === "line").map((e, i) => {
            const a = byId.get(String(e.from)), b = byId.get(String(e.to));
            if (!a || !b) return null;
            return <Arrow key={`a${i}`} a={a} b={b} anim={e.anim === true} stroke={s(e.stroke) || "#94a3b8"} />;
          })}
          {els.filter((e) => e.kind !== "arrow" && e.kind !== "line").map((e) => (
            <Node key={String(e.id)} el={e} selected={sel === String(e.id)} onSelect={() => setSel(String(e.id))} />
          ))}
        </g>
      </svg>

      {selEl && (
        <div className="card" style={{ position: "absolute", top: 12, right: 12, width: 260, padding: ".8rem .9rem" }}>
          <div style={{ fontWeight: 650 }}>{s(selEl.text) || String(selEl.id)}</div>
          {s(selEl.tag) && <span className="chip" style={{ marginTop: 6 }}>{s(selEl.tag)}</span>}
          {s(selEl.path) && <div className="muted" style={{ fontSize: ".75rem", marginTop: 8, fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{s(selEl.path)}</div>}
          <div className="muted" style={{ fontSize: ".7rem", marginTop: 8 }}>kind: {String(selEl.kind)}</div>
        </div>
      )}
      <div className="muted" style={{ position: "absolute", bottom: 10, left: 12, fontSize: ".72rem" }}>
        scroll = zoom · drag = pan · {els.length} elements
      </div>
    </div>
  );
}

/** Nearest-side attach point on box `a` facing point `t`. */
function attach(box: { x: number; y: number; w: number; h: number }, t: XY): XY {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const dx = t.x - cx, dy = t.y - cy;
  if (Math.abs(dx) * box.h > Math.abs(dy) * box.w) {
    return { x: dx > 0 ? box.x + box.w : box.x, y: cy };      // left/right edge
  }
  return { x: cx, y: dy > 0 ? box.y + box.h : box.y };        // top/bottom edge
}
const box = (e: El) => ({ x: n(e.x), y: n(e.y), w: n(e.w, 160), h: n(e.h, 90) });

function Arrow({ a, b, anim, stroke }: { a: El; b: El; anim: boolean; stroke: string }) {
  const ba = box(a), bb = box(b);
  const p1 = attach(ba, { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 });
  const p2 = attach(bb, { x: ba.x + ba.w / 2, y: ba.y + ba.h / 2 });
  const midX = (p1.x + p2.x) / 2;
  const d = `M ${p1.x} ${p1.y} L ${midX} ${p1.y} L ${midX} ${p2.y} L ${p2.x} ${p2.y}`;
  // the final segment into b is horizontal (midX → p2.x at y=p2.y), so the head
  // points right (0) when b is to the right of the mid-channel, else left (π).
  const headAng = p2.x >= midX ? 0 : Math.PI;
  return (
    <g>
      <path d={d} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round"
        strokeDasharray={anim ? "6 6" : undefined}>
        {anim && <animate attributeName="stroke-dashoffset" from="24" to="0" dur="0.6s" repeatCount="indefinite" />}
      </path>
      <Head x={p2.x} y={p2.y} angle={headAng} stroke={stroke} />
    </g>
  );
}
function Head({ x, y, angle, stroke }: { x: number; y: number; angle: number; stroke: string }) {
  const L = 11, a = 0.5;
  const p = (t: number) => `${x - L * Math.cos(angle - t)},${y - L * Math.sin(angle - t)}`;
  return <path d={`M ${p(a)} L ${x},${y} L ${p(-a)}`} fill="none" stroke={stroke} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />;
}

function Node({ el, selected, onSelect }: { el: El; selected: boolean; onSelect: () => void }) {
  const b = box(el);
  const stroke = s(el.stroke) || "#0f172a";
  const fill = s(el.fill) && el.fill !== "none" ? String(el.fill) : "var(--surface)";
  const kind = String(el.kind);
  const label = s(el.text) || String(el.id);
  const tag = s(el.tag);
  const path = s(el.path);

  return (
    <g transform={`translate(${b.x} ${b.y})`} onPointerDown={(e) => { e.stopPropagation(); onSelect(); }} style={{ cursor: "pointer" }}>
      <Shape kind={kind} w={b.w} h={b.h} fill={fill} stroke={selected ? "var(--accent)" : stroke} sw={selected ? 3 : n(el.sw, 2)} />
      <foreignObject x={8} y={8} width={b.w - 16} height={b.h - 16} pointerEvents="none">
        <div style={{ height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", gap: 3, overflow: "hidden" }}>
          <div style={{ fontWeight: 650, fontSize: 14, color: "var(--ink)", lineHeight: 1.2 }}>{label}</div>
          {path && <div style={{ fontSize: 10.5, color: "var(--muted)", fontFamily: "ui-monospace, monospace", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{path}</div>}
          {tag && <div><span style={{ fontSize: 10, fontWeight: 600, color: "var(--accent)", background: "color-mix(in srgb, var(--accent) 14%, transparent)", padding: "1px 6px", borderRadius: 999 }}>{tag}</span></div>}
        </div>
      </foreignObject>
    </g>
  );
}

function Shape({ kind, w, h, fill, stroke, sw }: { kind: string; w: number; h: number; fill: string; stroke: string; sw: number }) {
  const common = { fill, stroke, strokeWidth: sw };
  if (kind === "ellipse" || kind === "oval") return <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} {...common} />;
  if (kind === "diamond") return <polygon points={`${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`} {...common} />;
  if (kind === "cylinder") return (
    <g>
      <path d={`M0,10 a${w / 2},10 0 0 1 ${w},0 v${h - 20} a${w / 2},10 0 0 1 -${w},0 Z`} {...common} />
      <path d={`M0,10 a${w / 2},10 0 0 0 ${w},0`} fill="none" stroke={stroke} strokeWidth={sw} />
    </g>
  );
  if (kind === "hexagon") { const i = Math.min(24, w / 4); return <polygon points={`${i},0 ${w - i},0 ${w},${h / 2} ${w - i},${h} ${i},${h} 0,${h / 2}`} {...common} />; }
  if (kind === "sticky") return <rect width={w} height={h} rx={4} fill={fill === "var(--surface)" ? "#fef3c7" : fill} stroke={stroke} strokeWidth={sw} />;
  // rect / text / document / others → rounded rectangle
  return <rect width={w} height={h} rx={12} {...common} />;
}
