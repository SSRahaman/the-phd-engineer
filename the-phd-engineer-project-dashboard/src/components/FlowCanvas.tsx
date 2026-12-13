"use client";
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  MousePointer2, Hand, Square, Circle, Diamond, Cylinder, FileText, Type, MoveUpRight, Minus, StickyNote,
  Triangle, Hexagon, Cloud as CloudIcon, User, Star, MessageSquare, Table2,
  AlertTriangle, CheckCircle2, HelpCircle, AlertOctagon, Flag, MousePointerClick, Brain, Calculator, Server, Cpu, Monitor,
  Undo2, Redo2, Magnet, ZoomIn, ZoomOut, Maximize, Search, X, Save, Copy, Trash2, Check, Plus,
  ChevronsUp, ChevronUp, ChevronDown, ChevronsDown, Ban, Upload, Download,
} from "lucide-react";
import { exportSvg, exportPng, exportVideo } from "@/lib/flow/exportFlow";
import { toast } from "./Toaster";
import type { LucideIcon } from "lucide-react";
import { flowIcon } from "@/lib/flow/icons";
import { FLOW_ICONS_META } from "@/lib/flow/iconKeys";
import { GCP_ICONS } from "@/lib/flow/gcpIcons";
import { GcpGlyph } from "@/lib/flow/GcpGlyph";
import { Dropdown } from "./Dropdown";
import { PromptButton } from "./PromptButton";
import { nanoid } from "nanoid";

/*
  Mind-map / architecture canvas — a dependency-free SVG editor whose CHROME mirrors
  kflow's flow editor (the real one at /flow/{id}) so the two feel like one product:

    · left TOOL RAIL  — pick an active tool (select/hand/shape/text/arrow/line) with
      one-key shortcuts, kflow-style. A shape tool click-drags a sized shape onto the
      canvas; the arrow/line tool drags node→node to connect.
    · right INSERT dock — searchable Shapes grid + Basic-Icons grid; the SAME dock
      becomes the properties inspector when something is selected (kflow docks both on
      the right). Collapses to a slim side-tab.
    · bottom-centre ZOOM cluster (out · % · in · fit · fullscreen); bottom-left
      undo/redo/snap; a top "Saved / Unsaved" pill.

  The world is ONE <g transform> (kflow's principle: pan/zoom re-renders only the
  transform, never the nodes). Pointer hit-testing is done in world space.

  VIEWER (default) — pan / zoom / select only. Claude BUILDS the scene via API/MCP.
  EDITOR (`editable flowId=…`) — the full tool set above, then Save (PUT /api/flows/{id}).

  >>> WHY the human edits but doesn't CREATE the map: a map is Claude's understanding
  of the code (like boards). A person refines it — fixes a wrong arrow, drags a label,
  adds a missing node — they don't start one from scratch (that's phd_create_flow).
*/

type El = Record<string, unknown>;
interface Scene { els: El[] }
type XY = { x: number; y: number };

const n = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const s = (v: unknown) => (typeof v === "string" ? v : undefined);
const GRID = 8;
const nid = () => "n" + nanoid(8);
const isEdge = (e: El) => e.kind === "arrow" || e.kind === "line";

// Shape tools drawn as a sized box (drag-to-draw). Kept separate from select/hand/
// arrow/line/text because those don't lay down a box on empty canvas.
const SHAPE_TOOLS = new Set(["rect", "ellipse", "oval", "diamond", "triangle", "parallelogram", "trapezoid", "hexagon", "cylinder", "document", "star", "cloud", "actor", "sticky", "note", "comment"]);
const isShapeTool = (t: string) => SHAPE_TOOLS.has(t);

// Left tool rail (kflow parity): tool id · shortcut key · tooltip · glyph.
const RAIL: { t: string; k: string; label: string; Icon: LucideIcon }[] = [
  { t: "select", k: "V", label: "Select / move", Icon: MousePointer2 },
  { t: "hand", k: "H", label: "Pan (hand)", Icon: Hand },
  { t: "rect", k: "R", label: "Rectangle", Icon: Square },
  { t: "cylinder", k: "C", label: "Database", Icon: Cylinder },
  { t: "ellipse", k: "O", label: "Ellipse", Icon: Circle },
  { t: "diamond", k: "D", label: "Decision", Icon: Diamond },
  { t: "document", k: "S", label: "Document", Icon: FileText },
  { t: "text", k: "T", label: "Text", Icon: Type },
  { t: "arrow", k: "A", label: "Arrow — drag node→node", Icon: MoveUpRight },
  { t: "line", k: "L", label: "Line — drag node→node", Icon: Minus },
  { t: "sticky", k: "N", label: "Sticky note", Icon: StickyNote },
];
const TOOL_KEY: Record<string, string> = Object.fromEntries(RAIL.map((r) => [r.k.toLowerCase(), r.t]));

// Insert dock — the "Shapes" grid (each click drops a shape at canvas centre).
const SHAPES: { kind: string; label: string; Icon: LucideIcon }[] = [
  { kind: "rect", label: "Box", Icon: Square }, { kind: "ellipse", label: "Ellipse", Icon: Circle },
  { kind: "diamond", label: "Decision", Icon: Diamond }, { kind: "triangle", label: "Triangle", Icon: Triangle },
  { kind: "hexagon", label: "Hexagon", Icon: Hexagon }, { kind: "cylinder", label: "Database", Icon: Cylinder },
  { kind: "document", label: "Document", Icon: FileText }, { kind: "cloud", label: "Cloud", Icon: CloudIcon },
  { kind: "actor", label: "Actor", Icon: User }, { kind: "star", label: "Star", Icon: Star },
  { kind: "parallelogram", label: "I/O", Icon: Square }, { kind: "trapezoid", label: "Manual", Icon: Square },
  { kind: "sticky", label: "Note", Icon: StickyNote }, { kind: "comment", label: "Comment", Icon: MessageSquare },
  { kind: "table", label: "Table", Icon: Table2 }, { kind: "text", label: "Text", Icon: Type },
];

// Status badges — a SEMANTIC animated glyph (ported from kflow's BADGE_STYLE), NOT
// the variant word. Soft tint bg + fixed meaning colour so it reads instantly; the
// glyph gently pulses so the map feels alive ("check kflow animated icons").
const BADGE_META: { variant: string; Icon: LucideIcon; bg: string; fg: string }[] = [
  { variant: "warning", Icon: AlertTriangle, bg: "#fef3c7", fg: "#d97706" },
  { variant: "danger", Icon: AlertOctagon, bg: "#ffe4e6", fg: "#dc2626" },
  { variant: "pass", Icon: CheckCircle2, bg: "#dcfce7", fg: "#16a34a" },
  { variant: "done", Icon: Flag, bg: "#ccfbf1", fg: "#0d9488" },
  { variant: "question", Icon: HelpCircle, bg: "#dbeafe", fg: "#2563eb" },
  { variant: "press", Icon: MousePointerClick, bg: "#e0e7ff", fg: "#4f46e5" },
  { variant: "brain", Icon: Brain, bg: "#fce7f3", fg: "#db2777" },
  { variant: "calc", Icon: Calculator, bg: "#ffedd5", fg: "#ea580c" },
  { variant: "server", Icon: Server, bg: "#f1f5f9", fg: "#475569" },
  { variant: "chip", Icon: Cpu, bg: "#f3e8ff", fg: "#7c3aed" },
  { variant: "computer", Icon: Monitor, bg: "#dbeafe", fg: "#2563eb" },
];
const BADGE_BY: Record<string, { variant: string; Icon: LucideIcon; bg: string; fg: string }> = Object.fromEntries(BADGE_META.map((b) => [b.variant, b]));

// Right-click menu palettes (kflow: quick swatches, not a full colour picker).
const LINE_SWATCHES = ["#0f172a", "#475569", "#dc2626", "#ea580c", "#d97706", "#16a34a", "#0d9488", "#2563eb", "#4f46e5", "#7c3aed", "#db2777", "#6b7280"];
const FILL_SWATCHES = ["none", "#f1f5f9", "#fee2e2", "#ffedd5", "#fef9c3", "#dcfce7", "#ccfbf1", "#dbeafe", "#e0e7ff", "#ede9fe", "#fce7f3", "#e5e7eb"];

/* >>> ONE size for every icon node (user directive: "maintain shape size all over the
 * UI"). Product icons, uploaded icons and primitive glyphs all use ICON_NODE, and the
 * Insert-panel tiles use ICON_TILE, so a map never ends up with mismatched icon boxes. */
const ICON_NODE = { w: 76, h: 92 };
const ICON_TILE = 26; // glyph size inside an Insert-panel grid button

const niceLabel = (kind: string) =>
  kind === "rect" ? "Box" : kind === "ellipse" || kind === "oval" ? "Ellipse" : kind === "diamond" ? "Decision"
  : kind === "cylinder" ? "Database" : kind.charAt(0).toUpperCase() + kind.slice(1);
const defaultSize = (kind: string): { w: number; h: number } =>
  kind === "table" ? { w: 200, h: 110 } : kind === "badge" ? { w: 84, h: 84 } : kind === "sticky" || kind === "note" ? { w: 160, h: 120 }
  : kind === "text" ? { w: 120, h: 44 } : kind === "actor" ? { w: 80, h: 120 } : kind === "cylinder" ? { w: 140, h: 110 } : { w: 160, h: 90 };

type UploadedAsset = { id: string; name: string; contentType: string };
export function FlowCanvas({ scene, editable = false, flowId, projectId, title }: { scene: Scene; editable?: boolean; flowId?: string; projectId?: string; title?: string }) {
  const [els, setEls] = useState<El[]>(scene.els || []);
  const elsRef = useRef(els); elsRef.current = els;
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState({ x: 60, y: 60, scale: 1 });
  const viewRef = useRef(view); viewRef.current = view;
  const [sel, setSel] = useState<Set<string>>(new Set());
  const selRef = useRef(sel); selRef.current = sel;
  const [snapOn, setSnapOn] = useState(true); // "magnet": Inkscape-style snap to other shapes' edges/centres (kflow)
  const [guides, setGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] }); // alignment guide lines shown while snapping
  const guidesRef = useRef(false); guidesRef.current = guides.v.length > 0 || guides.h.length > 0;

  // active tool (kflow's tool model) + Insert-dock open state + icon/shape search.
  const [tool, setTool] = useState<string>("select");
  const toolRef = useRef(tool); toolRef.current = tool;
  const [insertOpen, setInsertOpen] = useState(false);
  const [query, setQuery] = useState("");
  // right-click context menu (kflow) + inline text editor (double-click).
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [edit, setEdit] = useState<string | null>(null);

  const wrapRef = useRef<HTMLDivElement>(null);

  // Undo/redo — history of `els` snapshots (kflow's commit(next, push) pattern).
  const history = useRef<El[][]>([scene.els || []]);
  const hIdx = useRef(0);
  const [undoable, setUndoable] = useState(false);
  const [redoable, setRedoable] = useState(false);
  const syncHistFlags = () => { setUndoable(hIdx.current > 0); setRedoable(hIdx.current < history.current.length - 1); };

  // interaction state (refs so pointer handlers see the latest without re-binding)
  const svgRef = useRef<SVGSVGElement>(null);
  const pan = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null);
  const drag = useRef<{ ids: string[]; sx: number; sy: number; orig: Map<string, XY>; moved: boolean } | null>(null);
  const resize = useRef<{ id: string; corner: string; sx: number; sy: number; b0: { x: number; y: number; w: number; h: number }; moved: boolean } | null>(null);
  const connect = useRef<{ from: string; kind: string } | null>(null);
  const [connectXY, setConnectXY] = useState<XY | null>(null);
  const [linkTarget, setLinkTarget] = useState<string | null>(null); // shape the live connection will snap to (kflow: highlight + live route)
  const rebind = useRef<{ id: string; end: "from" | "to" } | null>(null); // dragging an arrow's endpoint onto another shape (kflow rebind)
  const chan = useRef<{ id: string; axis: "x" | "y"; sx: number; sy: number } | null>(null); // dragging an arrow's MIDDLE segment to reshape its route (kflow chan → el.mid)
  // user-uploaded mind-map icons (Assets in the project's protected "mind-map" folder).
  const [assets, setAssets] = useState<UploadedAsset[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const drawRef = useRef<{ kind: string; x0: number; y0: number } | null>(null);
  const [drawBox, setDrawBox] = useState<{ x: number; y: number; w: number; h: number; kind: string } | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const marqueeRef = useRef<typeof marquee>(null); marqueeRef.current = marquee;

  useEffect(() => { setEls(scene.els || []); setDirty(false); history.current = [scene.els || []]; hIdx.current = 0; syncHistFlags(); }, [scene]);

  const byId = useMemo(() => { const m = new Map<string, El>(); for (const e of els) m.set(String(e.id), e); return m; }, [els]);

  // ── history-aware mutation ──
  const commit = useCallback((next: El[], push = true) => {
    setEls(next); setDirty(true);
    if (push) {
      history.current = history.current.slice(0, hIdx.current + 1);
      history.current.push(next);
      if (history.current.length > 80) history.current.shift();
      hIdx.current = history.current.length - 1;
    }
    syncHistFlags();
  }, []);
  const undo = useCallback(() => { if (hIdx.current <= 0) return; hIdx.current -= 1; setEls(history.current[hIdx.current]); setDirty(true); syncHistFlags(); }, []);
  const redo = useCallback(() => { if (hIdx.current >= history.current.length - 1) return; hIdx.current += 1; setEls(history.current[hIdx.current]); setDirty(true); syncHistFlags(); }, []);

  // ── coordinate + geometry helpers ──
  const snap = (v: number) => (snapOn ? Math.round(v / GRID) * GRID : Math.round(v));
  const toWorld = (cx: number, cy: number): XY => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (cx - r.left - viewRef.current.x) / viewRef.current.scale, y: (cy - r.top - viewRef.current.y) / viewRef.current.scale };
  };
  const nodeAt = (wx: number, wy: number): El | null => {
    for (let i = elsRef.current.length - 1; i >= 0; i--) {
      const e = elsRef.current[i]; if (isEdge(e)) continue;
      const b = box(e); if (wx >= b.x && wx <= b.x + b.w && wy >= b.y && wy <= b.y + b.h) return e;
    }
    return null;
  };
  // kflow's hitShape: the CLOSEST shape within a generous screen radius (72/scale px),
  // 0 distance = inside. This is what lets a connection MAGNETISE to a nearby shape
  // while drawing — the user doesn't have to land the cursor dead-on.
  const hitShape = (wx: number, wy: number, excludeId?: string): El | null => {
    const maxDist = 72 / viewRef.current.scale;
    let best: El | null = null, bestD = maxDist;
    for (let i = elsRef.current.length - 1; i >= 0; i--) {
      const e = elsRef.current[i]; if (isEdge(e) || String(e.id) === excludeId) continue;
      const b = box(e);
      const dx = Math.max(b.x - wx, 0, wx - (b.x + b.w)), dy = Math.max(b.y - wy, 0, wy - (b.y + b.h));
      const d = Math.hypot(dx, dy);
      if (d <= bestD) { bestD = d; best = e; }
    }
    return best;
  };

  // ── magnet snap (ported from kflow) ──
  // Nudge a single moving shape's delta so one of its edges/centres lines up with
  // another shape's edge/centre. Catch radius is kept in SCREEN px (÷scale) so it
  // feels identical at any zoom; the matched line is returned so a guide can be drawn
  // through it. This is Inkscape-style alignment, NOT a fixed grid — moving next to a
  // sibling clicks into alignment instead of jogging by 8px.
  const magnetSnap = (movingId: string, dx: number, dy: number): { dx: number; dy: number; gv: number[]; gh: number[] } => {
    const shp = elsRef.current.find((x) => String(x.id) === movingId);
    if (!shp || isEdge(shp)) return { dx, dy, gv: [], gh: [] };
    const b = box(shp);
    const bx = b.x + dx, by = b.y + dy;
    const myX = [bx, bx + b.w / 2, bx + b.w];
    const myY = [by, by + b.h / 2, by + b.h];
    const thr = 9 / viewRef.current.scale;
    let bX: { off: number; line: number } | null = null, bY: { off: number; line: number } | null = null;
    for (const other of elsRef.current) {
      if (String(other.id) === movingId || isEdge(other)) continue;
      const ob = box(other);
      const oX = [ob.x, ob.x + ob.w / 2, ob.x + ob.w];
      const oY = [ob.y, ob.y + ob.h / 2, ob.y + ob.h];
      for (const a of myX) for (const t of oX) { const dd = t - a; if (Math.abs(dd) <= (bX ? Math.abs(bX.off) : thr)) bX = { off: dd, line: t }; }
      for (const a of myY) for (const t of oY) { const dd = t - a; if (Math.abs(dd) <= (bY ? Math.abs(bY.off) : thr)) bY = { off: dd, line: t }; }
    }
    return { dx: dx + (bX?.off ?? 0), dy: dy + (bY?.off ?? 0), gv: bX ? [bX.line] : [], gh: bY ? [bY.line] : [] };
  };

  // ── add / delete / duplicate ──
  const centerWorld = (): XY => { const r = svgRef.current!.getBoundingClientRect(); return toWorld(r.left + r.width / 2, r.top + r.height / 2); };
  function addNode(partial: El) {
    const c = centerWorld();
    const id = nid();
    const w = n(partial.w, 160), h = n(partial.h, 90);
    const el: El = { id, x: snap(c.x - w / 2), y: snap(c.y - h / 2), w, h, stroke: "#0f172a", fill: "none", sw: 2, ...partial };
    commit([...elsRef.current, el]); setSel(new Set([id]));
  }
  const addShape = (kind: string) => addNode(kind === "table"
    ? { kind, w: 200, h: 110, text: "Table", cols: ["Column", "Type"], rows: [["id", "INT"]] }
    : { kind, ...defaultSize(kind), fill: kind === "sticky" || kind === "note" ? "#fef3c7" : "none", text: kind === "text" ? "Text" : niceLabel(kind) });
  const addIcon = (code: string) => addNode({ kind: "icon", builtin: code, ...ICON_NODE, text: "" });
  const addBadge = (variant: string) => addNode({ kind: "badge", variant, w: 84, h: 84, text: "" });
  const addAsset = (assetId: string, label: string) => addNode({ kind: "icon", asset: assetId, ...ICON_NODE, text: label });
  // ICON_NODE size is shared by every icon kind so a map stays visually even.
  const addGcp = (code: string, label: string) => addNode({ kind: "icon", gcp: code, ...ICON_NODE, text: label });

  // ── uploaded icons (kflow Rule 28): the user's own SVG/PNG icons, stored as
  //    Assets in this project's protected "mind-map" folder, droppable as nodes.
  //    The asset's auto-generated id IS its code (served sandboxed at /api/assets/{id}). ──
  const loadAssets = useCallback(async () => {
    if (!projectId) return;
    try {
      const r = await fetch(`/api/projects/${projectId}/assets?folder=mind-map`);
      if (r.ok) setAssets((await r.json()).filter((a: UploadedAsset) => a.contentType?.startsWith("image/")));
    } catch { /* offline / no project — assets section just stays empty */ }
  }, [projectId]);
  useEffect(() => { if (editable && projectId) loadAssets(); }, [editable, projectId, loadAssets]);

  async function uploadAsset(file: File) {
    if (!projectId || uploading) return;
    if (file.size > 10 * 1024 * 1024) return; // 10 MB cap (matches the route)
    setUploading(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/assets?folder=mind-map&name=${encodeURIComponent(file.name)}`,
        { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: await file.arrayBuffer() });
      if (res.ok) { const a = await res.json(); await loadAssets(); addAsset(a.id, a.name.replace(/\.[^.]+$/, "")); }
    } finally { setUploading(false); }
  }
  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; if (f) uploadAsset(f); e.target.value = ""; };
  // A shape laid down by drag-to-draw at explicit world coords (not centred).
  function addNodeAt(kind: string, x: number, y: number, w: number, h: number) {
    const id = nid();
    const el: El = { id, kind, x, y, w, h, stroke: "#0f172a", fill: kind === "sticky" || kind === "note" ? "#fef3c7" : "none", sw: 2, text: kind === "text" ? "Text" : niceLabel(kind) };
    if (kind === "table") { el.cols = ["Column", "Type"]; el.rows = [["id", "INT"]]; el.text = "Table"; }
    commit([...elsRef.current, el]); setSel(new Set([id]));
  }
  const deleteSel = useCallback(() => {
    const ids = selRef.current; if (ids.size === 0) return;
    commit(elsRef.current.filter((e) => !ids.has(String(e.id)) && !ids.has(String(e.from)) && !ids.has(String(e.to))));
    setSel(new Set());
  }, [commit]);
  const duplicateSel = useCallback(() => {
    const ids = selRef.current; if (ids.size === 0) return;
    const clones: El[] = []; const newSel = new Set<string>();
    for (const e of elsRef.current) if (ids.has(String(e.id)) && !isEdge(e)) {
      const id = nid(); clones.push({ ...e, id, x: n(e.x) + 24, y: n(e.y) + 24 }); newSel.add(id);
    }
    if (clones.length) { commit([...elsRef.current, ...clones]); setSel(newSel); }
  }, [commit]);
  const patchEls = (patch: Record<string, unknown>) => {
    const ids = selRef.current;
    commit(elsRef.current.map((e) => (ids.has(String(e.id)) ? { ...e, ...patch } : e)));
  };
  // Patch ONE element by id (used by the right-click menu, which targets one node
  // regardless of the current multi-selection).
  const patchOne = (id: string, patch: Record<string, unknown>) =>
    commit(elsRef.current.map((e) => (String(e.id) === id ? { ...e, ...patch } : e)));
  // Layer order = paint order among nodes (later in `els` = on top; edges always
  // paint under nodes). Move a node to front/back or one step forward/backward.
  const reorder = (id: string, dir: "front" | "back" | "forward" | "backward") => {
    const arr = [...elsRef.current];
    const nodeIdx = arr.map((e, i) => ({ e, i })).filter((x) => !isEdge(x.e));
    const pos = nodeIdx.findIndex((x) => String(x.e.id) === id);
    if (pos < 0) return;
    if (dir === "front") { const [it] = arr.splice(nodeIdx[pos].i, 1); arr.push(it); }
    else if (dir === "back") { const [it] = arr.splice(nodeIdx[pos].i, 1); arr.unshift(it); }
    else if (dir === "forward" && pos < nodeIdx.length - 1) { const a = nodeIdx[pos].i, b = nodeIdx[pos + 1].i; [arr[a], arr[b]] = [arr[b], arr[a]]; }
    else if (dir === "backward" && pos > 0) { const a = nodeIdx[pos].i, b = nodeIdx[pos - 1].i; [arr[a], arr[b]] = [arr[b], arr[a]]; }
    else return;
    commit(arr);
  };

  // ── zoom controls ──
  const zoomBy = (f: number) => setView((v) => {
    const r = svgRef.current!.getBoundingClientRect(); const cx = r.width / 2, cy = r.height / 2;
    const scale = Math.min(4, Math.max(0.15, v.scale * f));
    return { scale, x: cx - (cx - v.x) * (scale / v.scale), y: cy - (cy - v.y) * (scale / v.scale) };
  });
  const fit = () => {
    const nodes = elsRef.current.filter((e) => !isEdge(e)); if (!nodes.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of nodes) { const b = box(e); minX = Math.min(minX, b.x); minY = Math.min(minY, b.y); maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h); }
    const r = svgRef.current!.getBoundingClientRect(); const pad = 60;
    const scale = Math.min(2, Math.max(0.2, Math.min((r.width - pad * 2) / (maxX - minX), (r.height - pad * 2) / (maxY - minY))));
    setView({ scale, x: pad - minX * scale + (r.width - pad * 2 - (maxX - minX) * scale) / 2, y: pad - minY * scale + (r.height - pad * 2 - (maxY - minY) * scale) / 2 });
  };
  /** Run an export, surfacing progress and any failure instead of silently doing nothing. */
  const exportName = (title || "mind-map").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "mind-map";
  async function runExport(kind: string, fn: () => void | Promise<void>) {
    if (!svgRef.current) return;
    setExporting(kind);
    try { await fn(); setExportOpen(false); }
    catch (e) { toast(`${kind} export failed: ${(e as Error).message}`, "error"); }
    finally { setExporting(null); }
  }

  const toggleFullscreen = () => {
    const el = wrapRef.current; if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  const onWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    setView((v) => {
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const scale = Math.min(4, Math.max(0.15, v.scale * factor));
      const r = (e.currentTarget as SVGElement).getBoundingClientRect();
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      return { scale, x: cx - (cx - v.x) * (scale / v.scale), y: cy - (cy - v.y) * (scale / v.scale) };
    });
  }, []);

  // Start laying down a shape (or drop a text node) at the pointer — shared by the
  // background handler and onNodeDown so a shape tool draws even over an existing node.
  const beginDraw = (e: React.PointerEvent) => {
    const t = toolRef.current;
    const w = toWorld(e.clientX, e.clientY);
    svgRef.current?.setPointerCapture(e.pointerId);
    if (t === "text") { addNodeAt("text", snap(w.x - 60), snap(w.y - 22), 120, 44); setTool("select"); return; }
    drawRef.current = { kind: t, x0: w.x, y0: w.y };
    setDrawBox({ x: w.x, y: w.y, w: 0, h: 0, kind: t });
  };

  // ── pointer: background (draw / connect / pan / marquee) ──
  const onDown = (e: React.PointerEvent) => {
    if (e.button === 2) return; // right-click is for the context menu, not pan
    setMenu(null);
    // Safety net: any fresh press wipes a lingering connect/rebind preview (belt-and-
    // braces against an orphaned dashed line — user "very ugly" report).
    if (connect.current || rebind.current || chan.current) { connect.current = null; rebind.current = null; chan.current = null; setConnectXY(null); setLinkTarget(null); }
    const t = toolRef.current;
    // ARROW/LINE tool: start a connection from the shape under (or NEAR, via
    // hitShape) the press. It must NEVER fall through to pan — the user reported
    // "arrow becomes hand grab": that was the old empty-canvas pan path. If the
    // press isn't near any shape, do nothing (panning is the hand tool's job).
    if (editable && (t === "arrow" || t === "line")) {
      const w = toWorld(e.clientX, e.clientY);
      const from = hitShape(w.x, w.y);
      (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
      if (from) { setSel(new Set()); connect.current = { from: String(from.id), kind: t }; setConnectXY(w); setLinkTarget(null); }
      return;
    }
    const drawing = editable && (isShapeTool(t) || t === "text");
    if (e.target !== e.currentTarget && !drawing) return; // a node/handle handled it
    (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
    if (drawing) { setSel(new Set()); beginDraw(e); return; }
    if (editable && e.shiftKey && t !== "hand") { const w = toWorld(e.clientX, e.clientY); setMarquee({ x0: w.x, y0: w.y, x1: w.x, y1: w.y }); return; }
    setSel(new Set()); pan.current = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  };
  const onMove = (e: React.PointerEvent) => {
    if (drawRef.current) {
      const d = drawRef.current, w = toWorld(e.clientX, e.clientY);
      setDrawBox({ kind: d.kind, x: Math.min(d.x0, w.x), y: Math.min(d.y0, w.y), w: Math.abs(w.x - d.x0), h: Math.abs(w.y - d.y0) });
      return;
    }
    if (chan.current) {
      const c = chan.current;
      if (Math.abs(e.clientX - c.sx) + Math.abs(e.clientY - c.sy) <= 3) return; // ignore click jitter — don't touch a route on a select
      const w = toWorld(e.clientX, e.clientY);
      const v = c.axis === "x" ? w.x : w.y;
      setEls((prev) => prev.map((el) => (String(el.id) === c.id ? { ...el, mid: { axis: c.axis, v } } : el))); // live preview
      return;
    }
    if (rebind.current) {
      const w = toWorld(e.clientX, e.clientY);
      setConnectXY(w);
      const arrow = byId.get(rebind.current.id);
      const other = rebind.current.end === "from" ? s(arrow?.to) : s(arrow?.from);
      const tgt = hitShape(w.x, w.y, other); // exclude the arrow's OTHER end → no self-loop
      setLinkTarget(tgt ? String(tgt.id) : null);
      return;
    }
    if (connect.current) {
      const w = toWorld(e.clientX, e.clientY);
      setConnectXY(w);
      // LIVE magnetise: light up the nearest shape the connection will bind to.
      const tgt = hitShape(w.x, w.y, connect.current.from);
      setLinkTarget(tgt ? String(tgt.id) : null);
      return;
    }
    if (resize.current) {
      const r = resize.current; r.moved = true;
      const w0 = toWorld(r.sx, r.sy), w = toWorld(e.clientX, e.clientY);
      const dx = w.x - w0.x, dy = w.y - w0.y; const b = r.b0; let nx = b.x, ny = b.y, nw = b.w, nh = b.h;
      if (r.corner.includes("e")) nw = Math.max(40, b.w + dx);
      if (r.corner.includes("s")) nh = Math.max(40, b.h + dy);
      if (r.corner.includes("w")) { nw = Math.max(40, b.w - dx); nx = b.x + (b.w - nw); }
      if (r.corner.includes("n")) { nh = Math.max(40, b.h - dy); ny = b.y + (b.h - nh); }
      setEls((prev) => prev.map((el) => (String(el.id) === r.id ? { ...el, x: snap(nx), y: snap(ny), w: snap(nw), h: snap(nh) } : el)));
      return;
    }
    if (drag.current) {
      const d = drag.current; d.moved = true;
      let dx = (e.clientX - d.sx) / viewRef.current.scale, dy = (e.clientY - d.sy) / viewRef.current.scale;
      let gv: number[] = [], gh: number[] = [];
      if (snapOn && d.ids.length === 1) { const r = magnetSnap(d.ids[0], dx, dy); dx = r.dx; dy = r.dy; gv = r.gv; gh = r.gh; }
      if (gv.length || gh.length || guidesRef.current) setGuides({ v: gv, h: gh });
      setEls((prev) => prev.map((el) => { const o = d.orig.get(String(el.id)); return o ? { ...el, x: o.x + dx, y: o.y + dy } : el; }));
      return;
    }
    if (marqueeRef.current) { const w = toWorld(e.clientX, e.clientY); setMarquee((m) => (m ? { ...m, x1: w.x, y1: w.y } : m)); return; }
    if (pan.current) setView((v) => ({ ...v, x: pan.current!.vx + (e.clientX - pan.current!.sx), y: pan.current!.vy + (e.clientY - pan.current!.sy) }));
  };
  // End the active gesture. `cancel` skips committing (used by pointercancel).
  // >>> WHY this also runs from a WINDOW listener (see effect below): if the pointer
  // is released OUTSIDE the <svg> (e.g. over the right dock) the svg's onPointerUp
  // never fires and a connect/draw preview would dangle forever (user bug report,
  // Image "arrow picker has bugs"). The window net guarantees every gesture ends.
  const endInteraction = (cx: number, cy: number, cancel = false) => {
    // Middle-drag (chan): set the channel from the RELEASE POINT (authoritative, so it
    // works even if the live moves didn't register); a plain click (no move) leaves the
    // route untouched — it only selected the arrow.
    if (chan.current) {
      const c = chan.current; chan.current = null;
      if (!cancel && Math.abs(cx - c.sx) + Math.abs(cy - c.sy) > 3) {
        const w = toWorld(cx, cy), v = c.axis === "x" ? w.x : w.y;
        commit(elsRef.current.map((e) => (String(e.id) === c.id ? { ...e, mid: { axis: c.axis, v } } : e)), true);
      }
      // a plain click (no move) only selected the arrow — the route is untouched
      return;
    }
    // Rebind: dropping an arrow endpoint onto another shape re-attaches that end.
    // Resolve the target from the RELEASE POINT (authoritative), not the live-highlight
    // state — so a bind lands even if the last move didn't register.
    if (rebind.current) {
      const rb = rebind.current;
      rebind.current = null; setConnectXY(null); setLinkTarget(null);
      if (!cancel) {
        const arrow = elsRef.current.find((e) => String(e.id) === rb.id);
        const other = rb.end === "from" ? s(arrow?.to) : s(arrow?.from);
        const w = toWorld(cx, cy);
        const tgt = hitShape(w.x, w.y, other); // exclude the other end → no self-loop
        if (tgt && String(tgt.id) !== other) commit(elsRef.current.map((e) => (String(e.id) === rb.id ? { ...e, [rb.end]: String(tgt.id), mid: undefined } : e)));
      }
      return;
    }
    // Connect gesture (arrow/line tool OR a select-tool anchor drag) — handled FIRST
    // and the preview is ALWAYS cleared, so an orphaned dashed line can never persist
    // (user: "very ugly" stuck line). Reverts to Select after a bind, matching kflow.
    if (connect.current) {
      const conn = connect.current;
      connect.current = null; setConnectXY(null); setLinkTarget(null);
      if (!cancel) {
        const w = toWorld(cx, cy);
        const target = hitShape(w.x, w.y, conn.from); // magnetise (kflow), not just an exact hit
        if (target && String(target.id) !== conn.from) {
          const id = nid();
          commit([...elsRef.current, { id, kind: conn.kind, from: conn.from, to: String(target.id), ...(conn.kind === "arrow" ? { anim: true } : {}) }]);
          setSel(new Set([id]));
        }
      }
      setTool("select");
      return;
    }
    if (drawRef.current) {
      const d = drawRef.current;
      if (!cancel) {
        const w = toWorld(cx, cy);
        let x = Math.min(d.x0, w.x), y = Math.min(d.y0, w.y), ww = Math.abs(w.x - d.x0), hh = Math.abs(w.y - d.y0);
        if (ww < 12 || hh < 12) { const def = defaultSize(d.kind); ww = def.w; hh = def.h; x = d.x0; y = d.y0; } // a click (no drag) = default size at the point
        addNodeAt(d.kind, snap(x), snap(y), snap(ww), snap(hh));
      }
      drawRef.current = null; setDrawBox(null); setTool("select"); return;
    }
    // Node MOVE. If live moves fired, els already hold the final (snapped) position →
    // commit as-is. If they didn't (some environments don't stream pointermove), apply
    // the drop from the press→release delta so the node still lands where released.
    // A pure click (no move) must NOT dirty the doc or push a junk undo step.
    if (drag.current) {
      const d = drag.current; drag.current = null;
      const releaseMoved = Math.abs(cx - d.sx) + Math.abs(cy - d.sy) > 3;
      if (!cancel && d.moved) commit(elsRef.current, true);
      else if (!cancel && releaseMoved) {
        const dx = (cx - d.sx) / viewRef.current.scale, dy = (cy - d.sy) / viewRef.current.scale;
        commit(elsRef.current.map((el) => { const o = d.orig.get(String(el.id)); return o ? { ...el, x: snap(o.x + dx), y: snap(o.y + dy) } : el; }), true);
      }
      if (guidesRef.current) setGuides({ v: [], h: [] });
      return;
    }
    if (resize.current) { if (!cancel && resize.current.moved) commit(elsRef.current, true); resize.current = null; return; }
    if (marqueeRef.current) {
      if (!cancel) {
        const m = marqueeRef.current; const lo = { x: Math.min(m.x0, m.x1), y: Math.min(m.y0, m.y1) }, hi = { x: Math.max(m.x0, m.x1), y: Math.max(m.y0, m.y1) };
        const picked = new Set<string>();
        for (const el of elsRef.current) { if (isEdge(el)) continue; const b = box(el); if (b.x < hi.x && b.x + b.w > lo.x && b.y < hi.y && b.y + b.h > lo.y) picked.add(String(el.id)); }
        setSel(picked);
      }
      setMarquee(null); return;
    }
    pan.current = null;
  };
  const onUp = (e: React.PointerEvent) => endInteraction(e.clientX, e.clientY);
  const endRef = useRef(endInteraction); endRef.current = endInteraction;
  useEffect(() => {
    const up = (e: PointerEvent) => endRef.current(e.clientX, e.clientY, false);
    const cancel = (e: PointerEvent) => endRef.current(e.clientX, e.clientY, true);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => { window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); };
  }, []);

  // press an arrow's LINE → select it AND arm a middle-drag (kflow chan). A pure
  // click just selects (chan only reshapes once it actually moves). The channel axis
  // is taken from the grabbed segment's orientation: a horizontal segment drags
  // vertically (axis "y"), a vertical segment drags horizontally (axis "x").
  const onGrabMid = (id: string, e: React.PointerEvent, pts: number[]) => {
    if (e.button === 2) { setSel(new Set([id])); return; }
    setSel(new Set([id]));
    if (!editable) return;
    const w = toWorld(e.clientX, e.clientY);
    let bestSeg = 0, bestD = Infinity;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const d = segDist(w.x, w.y, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
      if (d < bestD) { bestD = d; bestSeg = i; }
    }
    const horiz = Math.abs(pts[bestSeg + 2] - pts[bestSeg]) >= Math.abs(pts[bestSeg + 3] - pts[bestSeg + 1]);
    chan.current = { id, axis: horiz ? "y" : "x", sx: e.clientX, sy: e.clientY };
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  // node pointer-down: connect (arrow/line tool) · draw-over (shape tool) · else select + drag.
  const onNodeDown = (id: string, e: React.PointerEvent) => {
    if (e.button === 2) return; // let onContextMenu handle right-click
    const t = toolRef.current;
    if (editable && (t === "arrow" || t === "line")) {
      e.stopPropagation();
      connect.current = { from: id, kind: t }; setConnectXY(toWorld(e.clientX, e.clientY));
      svgRef.current?.setPointerCapture(e.pointerId); return;
    }
    if (editable && (isShapeTool(t) || t === "text")) { e.stopPropagation(); setSel(new Set()); beginDraw(e); return; }
    e.stopPropagation();
    let next = new Set(selRef.current);
    if (e.shiftKey) { next.has(id) ? next.delete(id) : next.add(id); }
    else if (!next.has(id)) next = new Set([id]);
    setSel(next);
    if (!editable) return;
    svgRef.current?.setPointerCapture(e.pointerId);
    const orig = new Map<string, XY>();
    for (const el of elsRef.current) if (next.has(String(el.id)) && !isEdge(el)) orig.set(String(el.id), { x: n(el.x), y: n(el.y) });
    drag.current = { ids: [...next], sx: e.clientX, sy: e.clientY, orig, moved: false };
  };

  // double-click: edit a node's label inline; on empty canvas, drop a text node and edit it.
  const onDoubleClick = (e: React.MouseEvent) => {
    if (!editable) return;
    const w = toWorld(e.clientX, e.clientY);
    const el = nodeAt(w.x, w.y);
    if (el) { setSel(new Set([String(el.id)])); setEdit(String(el.id)); return; }
    const id = nid();
    commit([...elsRef.current, { id, kind: "text", x: snap(w.x - 60), y: snap(w.y - 22), w: 120, h: 44, stroke: "#0f172a", fill: "none", sw: 2, text: "" }]);
    setSel(new Set([id])); setEdit(id);
  };
  const editChange = (v: string) => setEls((prev) => prev.map((e) => (String(e.id) === edit ? { ...e, text: v } : e)));
  const finishEdit = () => {
    const id = edit; if (!id) { return; }
    const el = elsRef.current.find((e) => String(e.id) === id);
    // an empty text node is meaningless — drop it (kflow does the same)
    if (el && el.kind === "text" && !s(el.text)?.trim()) { commit(elsRef.current.filter((e) => String(e.id) !== id)); setSel(new Set()); }
    else commit(elsRef.current);
    setEdit(null);
  };
  // right-click a node → the kflow quick menu (colours / fill / layer / dup / delete).
  const onContextMenu = (e: React.MouseEvent) => {
    if (!editable) return;
    e.preventDefault(); e.stopPropagation(); // our menu wins over any app-level right-click menu
    const w = toWorld(e.clientX, e.clientY);
    const el = nodeAt(w.x, w.y);
    if (el) { setSel(new Set([String(el.id)])); setMenu({ x: e.clientX, y: e.clientY, id: String(el.id) }); }
    else setMenu(null);
  };

  async function save() {
    if (!flowId) return; setSaving(true);
    const res = await fetch(`/api/flows/${flowId}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ scene: { els } }) });
    setSaving(false); if (res.ok) setDirty(false);
  }
  function revert() { setEls(scene.els || []); setDirty(false); history.current = [scene.els || []]; hIdx.current = 0; syncHistFlags(); }

  // keyboard shortcuts (editor only): tools by single key + edit ops by ⌘/ctrl.
  const onKey = (e: React.KeyboardEvent) => {
    if (!editable) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return; // don't hijack the inspector
    const meta = e.metaKey || e.ctrlKey;
    if (meta && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (meta && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    else if (meta && e.key.toLowerCase() === "d") { e.preventDefault(); duplicateSel(); }
    else if (meta && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSel(); }
    else if (e.key === "Escape") { setSel(new Set()); setTool("select"); }
    else if (e.key.startsWith("Arrow")) { e.preventDefault(); const step = e.shiftKey ? GRID : 1; const d = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] }[e.key]!; patchNudge(d[0], d[1]); }
    else if (!meta && TOOL_KEY[e.key.toLowerCase()]) { setTool(TOOL_KEY[e.key.toLowerCase()]); }
  };
  const patchNudge = (dx: number, dy: number) => { const ids = selRef.current; commit(elsRef.current.map((el) => (ids.has(String(el.id)) && !isEdge(el) ? { ...el, x: n(el.x) + dx, y: n(el.y) + dy } : el))); };

  const selArr = els.filter((e) => sel.has(String(e.id)));
  const oneSel = selArr.length === 1 ? selArr[0] : null;
  const oneNode = oneSel && !isEdge(oneSel) ? oneSel : null;
  const nodeOptions = els.filter((e) => !isEdge(e)).map((e) => ({ id: String(e.id), label: s(e.text) || String(e.id) }));

  const HR = 7 / view.scale;   // handle radius, constant on screen
  const RS = 5 / view.scale;   // resize square half-size
  const dockOn = editable && (insertOpen || selArr.length > 0);
  const cursor = pan.current ? "grabbing" : tool === "hand" ? "grab" : (isShapeTool(tool) || tool === "text" || tool === "arrow" || tool === "line") ? "crosshair" : "default";
  const q = query.trim().toLowerCase();
  const shapesShown = SHAPES.filter((sp) => !q || sp.label.toLowerCase().includes(q) || sp.kind.includes(q));
  const iconsShown = FLOW_ICONS_META.filter((m) => !q || m.label.toLowerCase().includes(q) || m.code.includes(q));
  const badgesShown = BADGE_META.filter((bd) => !q || bd.variant.includes(q));
  // Google Cloud products — 225 of them, so only show a slice until the user searches.
  const gcpMatches = GCP_ICONS.filter((g) => !q || g.name.toLowerCase().includes(q) || g.code.includes(q));
  const gcpShown = q ? gcpMatches.slice(0, 60) : gcpMatches.filter((g) => g.set === "unique");

  return (
    <div ref={wrapRef} tabIndex={0} onKeyDown={onKey} data-flow-editor={editable ? "1" : undefined} style={{ position: "relative", width: "100%", height: "100%", outline: "none", background: "var(--bg)" }}>
      <style>{`@keyframes phdBadgePulse{0%,100%{transform:scale(1)}50%{transform:scale(1.13)}}.phd-badge-pulse{animation:phdBadgePulse 1.9s ease-in-out infinite;transform-origin:center}
        @keyframes phdFlowAnim{to{stroke-dashoffset:-16}}.phd-flow-anim{stroke-dasharray:9 7;animation:phdFlowAnim .55s linear infinite}
        @media (prefers-reduced-motion: reduce){.phd-badge-pulse,.phd-flow-anim{animation:none}}`}</style>
      {/* ── left tool rail (kflow) ── */}
      {editable && (
        <div className="card" style={{ position: "absolute", top: 16, left: 14, zIndex: 7, display: "flex", flexDirection: "column", gap: 2, padding: 6 }}>
          {RAIL.map((r) => {
            const active = tool === r.t;
            return (
              <button key={r.t} title={`${r.label}  (${r.k})`} onClick={() => setTool(r.t)}
                style={{ position: "relative", width: 34, height: 34, display: "grid", placeItems: "center", borderRadius: 9, border: "none", cursor: "pointer",
                  background: active ? "var(--accent)" : "transparent", color: active ? "#fff" : "var(--ink)" }}
                onMouseEnter={(e) => { if (!active) (e.currentTarget.style.background = "var(--sunken)"); }}
                onMouseLeave={(e) => { if (!active) (e.currentTarget.style.background = "transparent"); }}>
                <r.Icon size={17} />
                <span style={{ position: "absolute", right: 2, bottom: 0, fontSize: 8, fontWeight: 700, color: active ? "rgba(255,255,255,.8)" : "var(--muted)" }}>{r.k}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* ── top "Saved / Unsaved" pill ── */}
      {editable && (
        <div style={{ position: "absolute", top: 16, left: "50%", transform: "translateX(-50%)", zIndex: 7, display: "flex", gap: 6, alignItems: "center" }}>
          <div className="card" style={{ display: "flex", alignItems: "center", gap: 6, padding: ".3rem .6rem", fontSize: ".76rem", fontWeight: 600, color: dirty ? "var(--accent)" : "var(--muted)" }}>
            {dirty ? <span style={{ width: 7, height: 7, borderRadius: 999, background: "var(--accent)" }} /> : <Check size={13} />}
            {saving ? "Saving…" : dirty ? "Unsaved" : "Saved"}
          </div>
          {dirty && (
            <>
              <button className="btn btn-accent" style={{ padding: ".3rem .6rem" }} disabled={saving} onClick={save}><Save size={13} /> Save</button>
              <button className="btn btn-ghost" style={{ padding: ".3rem .5rem" }} onClick={revert} title="Discard changes"><Undo2 size={13} /></button>
            </>
          )}
        </div>
      )}

      <svg ref={svgRef} width="100%" height="100%" onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
        onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
        style={{ background: "var(--bg)", touchAction: "none", cursor, display: "block", userSelect: "none", WebkitUserSelect: "none" }}>
        <defs>
          <pattern id="grid" width={24} height={24} patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            <circle cx="1" cy="1" r="1" fill="var(--line)" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#grid)" pointerEvents="none" data-noexport="grid" />
        {/* data-world = the camera the exporter resets; data-noexport = UI furniture it drops */}
        <g data-world transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {els.filter(isEdge).map((e, i) => {
            const a = byId.get(String(e.from)), b = byId.get(String(e.to));
            if (!a || !b) return null;
            const em = e.mid as MidPin;
            return <Arrow key={String(e.id) || `a${i}`} a={a} b={b} anim={e.anim === true} head={e.kind !== "line"} label={s(e.text)} stroke={s(e.stroke) || "#94a3b8"}
              mid={em && typeof em === "object" && (em.axis === "x" || em.axis === "y") && Number.isFinite(em.v) ? em : null}
              selected={sel.has(String(e.id))} onSelect={() => setSel(new Set([String(e.id)]))}
              onGrabMid={editable ? (ev, pts) => onGrabMid(String(e.id), ev, pts) : undefined} />;
          })}
          {els.filter((e) => !isEdge(e)).map((e) => (
            <Node key={String(e.id)} el={e} selected={sel.has(String(e.id))} onDown={(ev) => onNodeDown(String(e.id), ev)} />
          ))}

          {/* connect drag preview (kflow live model) — if magnetised to a target,
              show the REAL routed connector + highlight the target; else a soft
              rounded lead line from the source's nearest edge to the cursor. */}
          {connect.current && connectXY && byId.get(connect.current.from) && (() => {
            const from = byId.get(connect.current!.from)!;
            const tgtEl = linkTarget ? byId.get(linkTarget) : null;
            if (tgtEl) {
              const pts = routeBound(box(from), box(tgtEl));
              const tb = box(tgtEl);
              return (
                <g pointerEvents="none" data-noexport>
                  <rect x={tb.x - 3} y={tb.y - 3} width={tb.w + 6} height={tb.h + 6} rx={14} fill="none" stroke="var(--accent)" strokeWidth={2 / view.scale} opacity={0.7} />
                  <path d={roundedPath(pts, 22)} fill="none" stroke="var(--accent)" strokeWidth={2.4 / view.scale} strokeLinecap="round" strokeLinejoin="round" />
                  {chevronHead(pts) && <path d={chevronHead(pts)!} fill="none" stroke="var(--accent)" strokeWidth={2.6 / view.scale} strokeLinecap="round" strokeLinejoin="round" />}
                </g>
              );
            }
            const bfrom = box(from);
            const sp = edgePoint(bfrom, nearestSide(bfrom, connectXY), connectXY);
            return <line data-noexport x1={sp.x} y1={sp.y} x2={connectXY.x} y2={connectXY.y} stroke="var(--accent)" strokeWidth={2 / view.scale} strokeLinecap="round" strokeDasharray={`${6 / view.scale} ${5 / view.scale}`} pointerEvents="none" />;
          })()}

          {/* rebind: highlight the shape an arrow endpoint will re-attach to */}
          {rebind.current && linkTarget && byId.get(linkTarget) && (() => {
            const tb = box(byId.get(linkTarget)!);
            return <rect data-noexport x={tb.x - 3} y={tb.y - 3} width={tb.w + 6} height={tb.h + 6} rx={14} fill="none" stroke="var(--accent)" strokeWidth={2 / view.scale} opacity={0.7} pointerEvents="none" />;
          })()}

          {/* selected arrow → draggable endpoint handles (drag an end onto another
              shape to re-attach it — kflow's rebind; the arrow re-routes live). */}
          {editable && oneSel && isEdge(oneSel) && byId.get(String(oneSel.from)) && byId.get(String(oneSel.to)) && (() => {
            const a = byId.get(String(oneSel.from))!, b = byId.get(String(oneSel.to))!;
            let pts = routeBound(box(a), box(b)); pts = clipToShape(pts, false, a); pts = clipToShape(pts, true, b);
            const ends: [number, number, "from" | "to"][] = [[pts[0], pts[1], "from"], [pts[pts.length - 2], pts[pts.length - 1], "to"]];
            return <g data-noexport>{ends.map(([ex, ey, end]) => (
              <circle key={end} cx={ex} cy={ey} r={HR * 1.15} fill="var(--surface)" stroke="var(--accent)" strokeWidth={2 / view.scale} style={{ cursor: "grab" }}
                onPointerDown={(e) => { e.stopPropagation(); rebind.current = { id: String(oneSel.id), end }; setConnectXY(toWorld(e.clientX, e.clientY)); setLinkTarget(null); svgRef.current?.setPointerCapture(e.pointerId); }} />
            ))}</g>;
          })()}

          {/* draw-a-shape preview */}
          {drawBox && (drawBox.w > 1 || drawBox.h > 1) && (
            <g data-noexport transform={`translate(${drawBox.x} ${drawBox.y})`} pointerEvents="none" opacity={0.85}>
              <Shape kind={drawBox.kind} w={Math.max(2, drawBox.w)} h={Math.max(2, drawBox.h)} fill="color-mix(in srgb, var(--accent) 8%, transparent)" stroke="var(--accent)" sw={1.5 / view.scale} />
            </g>
          )}

          {/* selected single node: connect anchors + resize handles */}
          {editable && oneNode && tool === "select" && (() => {
            const b = box(oneNode); const id = String(oneNode.id);
            const anchors: XY[] = [{ x: b.x + b.w / 2, y: b.y }, { x: b.x + b.w, y: b.y + b.h / 2 }, { x: b.x + b.w / 2, y: b.y + b.h }, { x: b.x, y: b.y + b.h / 2 }];
            const corners: [string, number, number][] = [["nw", b.x, b.y], ["ne", b.x + b.w, b.y], ["se", b.x + b.w, b.y + b.h], ["sw", b.x, b.y + b.h]];
            return (
              <g data-noexport>
                {anchors.map((p, i) => (
                  <circle key={`an${i}`} cx={p.x} cy={p.y} r={HR} fill="var(--accent)" stroke="var(--surface)" strokeWidth={1.5 / view.scale} style={{ cursor: "crosshair" }}
                    onPointerDown={(e) => { e.stopPropagation(); connect.current = { from: id, kind: "arrow" }; setConnectXY(toWorld(e.clientX, e.clientY)); svgRef.current?.setPointerCapture(e.pointerId); }} />
                ))}
                {corners.map(([c, cx, cy]) => (
                  <rect key={c} x={cx - RS} y={cy - RS} width={RS * 2} height={RS * 2} fill="var(--surface)" stroke="var(--accent)" strokeWidth={1.5 / view.scale}
                    style={{ cursor: c === "nw" || c === "se" ? "nwse-resize" : "nesw-resize" }}
                    onPointerDown={(e) => { e.stopPropagation(); resize.current = { id, corner: c, sx: e.clientX, sy: e.clientY, b0: b, moved: false }; svgRef.current?.setPointerCapture(e.pointerId); }} />
                ))}
              </g>
            );
          })()}

          {/* magnet alignment guides */}
          {(guides.v.length > 0 || guides.h.length > 0) && (
            <g pointerEvents="none" data-noexport>
              {guides.v.map((x, i) => <line key={`gv${i}`} x1={x} y1={-100000} x2={x} y2={100000} stroke="var(--accent)" strokeWidth={1 / view.scale} strokeDasharray={`${5 / view.scale} ${4 / view.scale}`} />)}
              {guides.h.map((y, i) => <line key={`gh${i}`} x1={-100000} y1={y} x2={100000} y2={y} stroke="var(--accent)" strokeWidth={1 / view.scale} strokeDasharray={`${5 / view.scale} ${4 / view.scale}`} />)}
            </g>
          )}

          {/* marquee */}
          {marquee && (
            <rect data-noexport x={Math.min(marquee.x0, marquee.x1)} y={Math.min(marquee.y0, marquee.y1)} width={Math.abs(marquee.x1 - marquee.x0)} height={Math.abs(marquee.y1 - marquee.y0)}
              fill="color-mix(in srgb, var(--accent) 12%, transparent)" stroke="var(--accent)" strokeWidth={1 / view.scale} strokeDasharray={`${4 / view.scale} ${3 / view.scale}`} pointerEvents="none" />
          )}
        </g>
      </svg>

      {/* ── bottom-left: undo / redo / snap ── */}
      {editable && (
        <div className="card" style={{ position: "absolute", bottom: 16, left: 14, zIndex: 7, display: "flex", gap: 2, padding: 5 }}>
          <button className="btn btn-ghost" style={{ padding: ".35rem" }} disabled={!undoable} title="Undo (⌘Z)" onClick={undo}><Undo2 size={16} /></button>
          <button className="btn btn-ghost" style={{ padding: ".35rem" }} disabled={!redoable} title="Redo (⌘⇧Z)" onClick={redo}><Redo2 size={16} /></button>
          <button className="btn btn-ghost" style={{ padding: ".35rem", color: snapOn ? "var(--accent)" : "var(--muted)" }} title="Snap to grid" onClick={() => setSnapOn((v) => !v)}><Magnet size={16} /></button>
        </div>
      )}

      {/* ── bottom-centre: zoom cluster ── */}
      <div className="card" style={{ position: "absolute", bottom: 16, left: "50%", transform: "translateX(-50%)", zIndex: 7, display: "flex", alignItems: "center", gap: 2, padding: 5 }}>
        <button className="btn btn-ghost" style={{ padding: ".35rem" }} title="Zoom out" onClick={() => zoomBy(1 / 1.2)}><ZoomOut size={16} /></button>
        <button className="btn btn-ghost" style={{ padding: ".3rem .35rem", fontSize: ".74rem", minWidth: 46 }} onClick={() => setView((v) => ({ ...v, scale: 1 }))} title="Reset to 100%">{Math.round(view.scale * 100)}%</button>
        <button className="btn btn-ghost" style={{ padding: ".35rem" }} title="Zoom in" onClick={() => zoomBy(1.2)}><ZoomIn size={16} /></button>
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 2px" }} />
        <button className="btn btn-ghost" style={{ padding: ".35rem" }} title="Fit to screen" onClick={fit}><Maximize size={15} /></button>
        <button className="btn btn-ghost" style={{ padding: ".35rem" }} title="Fullscreen" onClick={toggleFullscreen}><Maximize size={16} /></button>
        <span style={{ width: 1, height: 18, background: "var(--line)", margin: "0 2px" }} />
        <button className="btn btn-ghost" style={{ padding: ".35rem", color: exportOpen ? "var(--accent)" : undefined }}
          title="Export this map (SVG · PNG · MP4)" onClick={() => setExportOpen((v) => !v)}><Download size={16} /></button>
      </div>

      {/* Export menu — the picture people share, and how the map gets eyeballed for
          correctness at a readable size. */}
      {exportOpen && (
        <div className="card phd-fade-in" style={{ position: "absolute", bottom: 62, left: "50%", transform: "translateX(-50%)", zIndex: 8, width: 240, padding: ".55rem" }}>
          <div style={{ fontSize: ".62rem", fontWeight: 700, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--muted)", marginBottom: ".4rem" }}>Export</div>
          {exporting ? (
            <div className="muted" style={{ fontSize: ".8rem", padding: ".4rem" }}>{exporting}…</div>
          ) : (
            <div style={{ display: "grid", gap: 3 }}>
              <ExportRow label="SVG" hint="vector — scales forever" onClick={() => runExport("SVG", () => exportSvg(svgRef.current!, exportName))} />
              <ExportRow label="PNG · 1×" hint="quick share" onClick={() => runExport("PNG", () => exportPng(svgRef.current!, exportName, 1))} />
              <ExportRow label="PNG · 2×" hint="crisp on screen" onClick={() => runExport("PNG", () => exportPng(svgRef.current!, exportName, 2))} />
              <ExportRow label="PNG · 3×" hint="print / zoom in to check detail" onClick={() => runExport("PNG", () => exportPng(svgRef.current!, exportName, 3))} />
              <PromptButton
                className="" title="Export a PNG at a scale you pick"
                style={{ display: "flex", alignItems: "baseline", gap: ".5rem", width: "100%", padding: ".35rem .45rem", border: "none", background: "transparent", cursor: "pointer", borderRadius: 6, textAlign: "left" }}
                inputType="number" defaultValue="4" placeholder="scale ×" submitLabel="Export" inputStyle={{ width: 92 }}
                onSubmit={(raw) => { const scale = Math.max(0.25, Math.min(10, parseFloat(raw) || 0)); if (scale) runExport("PNG", () => exportPng(svgRef.current!, exportName, scale)); }}>
                <span style={{ fontSize: ".82rem", fontWeight: 600, color: "var(--ink)", whiteSpace: "nowrap" }}>PNG · custom</span>
                <span className="muted" style={{ fontSize: ".68rem" }}>pick any scale</span>
              </PromptButton>
              <ExportRow label="MP4" hint="records the flowing arrows" onClick={() => runExport("MP4", () => exportVideo(svgRef.current!, exportName, { seconds: 5, scale: 2 }))} />
            </div>
          )}
        </div>
      )}

      {/* ── right dock: Insert panel OR properties inspector (kflow docks both here) ── */}
      {dockOn ? (
        <aside className="phd-fade-in" style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: 244, background: "var(--surface)", borderLeft: "1px solid var(--line)", zIndex: 8, display: "flex", flexDirection: "column" }}>
          {selArr.length > 1 ? (
            <DockShell title={`${selArr.length} selected`} onClose={() => setSel(new Set())}>
              <div style={{ display: "flex", gap: ".4rem", padding: ".2rem 0" }}>
                <button className="btn" style={{ padding: ".35rem .6rem", fontSize: ".78rem" }} onClick={duplicateSel}><Copy size={13} /> Duplicate</button>
                <button className="btn btn-ghost" style={{ padding: ".35rem .6rem", fontSize: ".78rem", color: "var(--danger)" }} onClick={deleteSel}><Trash2 size={13} /> Delete</button>
              </div>
            </DockShell>
          ) : oneSel && isEdge(oneSel) ? (
            <DockShell title="Connection" onClose={() => setSel(new Set())}>
              <div style={{ display: "grid", gap: ".55rem" }}>
                <Field label="From"><Dropdown size="sm" width="100%" ariaLabel="Arrow from" value={s(oneSel.from) ?? ""} onChange={(v) => patchEls({ from: v })} options={nodeOptions.map((o) => ({ value: o.id, label: o.label }))} /></Field>
                <Field label="To (points here)"><Dropdown size="sm" width="100%" ariaLabel="Arrow to" value={s(oneSel.to) ?? ""} onChange={(v) => patchEls({ to: v })} options={nodeOptions.map((o) => ({ value: o.id, label: o.label }))} /></Field>
                <Field label="Mid-label"><input className="input" style={{ padding: ".3rem .5rem", fontSize: ".82rem" }} value={s(oneSel.text) ?? ""} onChange={(e) => patchEls({ text: e.target.value })} placeholder="e.g. calls, reads…" /></Field>
                <Field label="Style">
                  <div style={{ display: "flex", gap: 4 }}>
                    <Seg active={oneSel.anim !== true} onClick={() => patchEls({ anim: false })}>Solid</Seg>
                    <Seg active={oneSel.anim === true} onClick={() => patchEls({ anim: true })}>Animated</Seg>
                  </div>
                </Field>
                <button className="btn btn-ghost" style={{ justifySelf: "start", padding: ".3rem .5rem", color: "var(--danger)", fontSize: ".78rem" }} onClick={deleteSel}><Trash2 size={13} /> Delete connection</button>
              </div>
            </DockShell>
          ) : oneNode ? (
            <DockShell title="Properties" onClose={() => setSel(new Set())}>
              <div style={{ display: "grid", gap: ".55rem" }}>
                <Field label="Label"><input className="input" style={{ padding: ".3rem .5rem", fontSize: ".82rem" }} value={s(oneNode.text) ?? ""} onChange={(e) => patchEls({ text: e.target.value })} /></Field>
                <Field label="Feature tag"><input className="input" style={{ padding: ".3rem .5rem", fontSize: ".82rem" }} value={s(oneNode.tag) ?? ""} onChange={(e) => patchEls({ tag: e.target.value })} placeholder="e.g. storage" /></Field>
                <Field label="File path"><input className="input" style={{ padding: ".3rem .5rem", fontSize: ".78rem", fontFamily: "ui-monospace, monospace" }} value={s(oneNode.path) ?? ""} onChange={(e) => patchEls({ path: e.target.value })} placeholder="src/…" /></Field>
                <div style={{ display: "flex", gap: ".8rem", alignItems: "center" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".74rem" }} className="muted">Line
                    <input type="color" value={colorVal(s(oneNode.stroke), "#0f172a")} onChange={(e) => patchEls({ stroke: e.target.value })} style={{ width: 26, height: 22, border: 0, background: "none", cursor: "pointer" }} /></label>
                  <label style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".74rem" }} className="muted">Fill
                    <input type="color" value={colorVal(s(oneNode.fill), "#ffffff")} onChange={(e) => patchEls({ fill: e.target.value })} style={{ width: 26, height: 22, border: 0, background: "none", cursor: "pointer" }} />
                    <button className="btn btn-ghost" style={{ padding: "1px 5px", fontSize: ".66rem" }} onClick={() => patchEls({ fill: "none" })}>none</button></label>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 2 }}>
                  <span className="muted" style={{ fontSize: ".68rem" }}>{String(oneNode.kind)}{s(oneNode.builtin) ? ` · ${s(oneNode.builtin)}` : ""}</span>
                  <div style={{ display: "flex", gap: ".3rem" }}>
                    <button className="btn btn-ghost" style={{ padding: ".2rem .45rem", fontSize: ".72rem" }} onClick={duplicateSel} title="Duplicate (⌘D)"><Copy size={13} /></button>
                    <button className="btn btn-ghost" style={{ padding: ".2rem .45rem", fontSize: ".72rem", color: "var(--danger)" }} onClick={deleteSel} title="Delete (Del)"><Trash2 size={13} /></button>
                  </div>
                </div>
                <div className="muted" style={{ fontSize: ".66rem", marginTop: 2 }}>Tip: drag an anchor ● (select tool) to connect this node.</div>
              </div>
            </DockShell>
          ) : (
            /* Insert panel: search + Shapes grid + Basic icons grid */
            <DockShell title="Insert" onClose={() => setInsertOpen(false)}>
              <div style={{ position: "relative", marginBottom: ".55rem" }}>
                <Search size={14} style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "var(--muted)" }} />
                <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search shapes & icons…"
                  style={{ width: "100%", padding: ".4rem .5rem .4rem 1.8rem", fontSize: ".8rem" }} />
              </div>
              {shapesShown.length > 0 && <>
                <SectionLabel>Shapes</SectionLabel>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6, marginBottom: ".8rem" }}>
                  {shapesShown.map((sp) => (
                    <GridBtn key={sp.kind} title={sp.label} onClick={() => addShape(sp.kind)}><sp.Icon size={19} /></GridBtn>
                  ))}
                </div>
              </>}
              {(badgesShown.length > 0 || iconsShown.length > 0) && <SectionLabel>Basic icons</SectionLabel>}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6, paddingBottom: "1rem" }}>
                {badgesShown.map((bd) => (
                  <GridBtn key={bd.variant} title={bd.variant} onClick={() => addBadge(bd.variant)}><bd.Icon size={19} color={bd.fg} /></GridBtn>
                ))}
                {iconsShown.map((m) => { const { Icon, tint } = flowIcon(m.code); return (
                  <GridBtn key={m.code} title={`${m.label} (${m.code})`} onClick={() => addIcon(m.code)}><Icon size={19} color={tint || "var(--accent)"} /></GridBtn>
                ); })}
              </div>
              {/* GOOGLE CLOUD — Google's real product artwork, searched by product name */}
              {gcpMatches.length > 0 && (
                <div style={{ paddingBottom: "1rem" }}>
                  <SectionLabel>Google Cloud</SectionLabel>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                    {gcpShown.map((g) => (
                      <GridBtn key={g.code} title={`${g.name}  (${g.code})`} onClick={() => addGcp(g.code, g.name)}>
                        <GcpGlyph code={g.code} size={ICON_TILE} title={g.name} />
                      </GridBtn>
                    ))}
                  </div>
                  {!q && gcpMatches.length > gcpShown.length && (
                    <div className="muted" style={{ fontSize: ".68rem", marginTop: ".45rem" }}>
                      + {gcpMatches.length - gcpShown.length} more — search a product name (e.g. “bigquery”, “pubsub”).
                    </div>
                  )}
                  {q && gcpMatches.length > gcpShown.length && (
                    <div className="muted" style={{ fontSize: ".68rem", marginTop: ".45rem" }}>showing {gcpShown.length} of {gcpMatches.length} matches — refine the search.</div>
                  )}
                </div>
              )}

              {/* ASSETS — the user's OWN uploaded icons (kflow Rule 28) */}
              {projectId && (
                <div style={{ paddingBottom: "1rem" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: ".5rem" }}>
                    <SectionLabel>My icons</SectionLabel>
                    <button className="btn btn-ghost" style={{ padding: ".2rem .45rem", fontSize: ".72rem" }} disabled={uploading} onClick={() => fileInput.current?.click()} title="Upload an SVG/PNG icon">
                      <Upload size={13} /> {uploading ? "Uploading…" : "Upload"}
                    </button>
                    <input ref={fileInput} type="file" accept="image/svg+xml,image/png,image/jpeg,image/webp,image/gif" hidden onChange={onPickFile} />
                  </div>
                  {assets.length === 0 ? (
                    <button onClick={() => fileInput.current?.click()} disabled={uploading}
                      style={{ width: "100%", padding: ".9rem", border: "1px dashed var(--line)", borderRadius: 10, background: "var(--bg)", cursor: "pointer", color: "var(--muted)", fontSize: ".74rem", display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                      <Upload size={18} /> Upload your own icon<br />(SVG or PNG, auto-coded)
                    </button>
                  ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                      {assets.map((a) => (
                        <GridBtn key={a.id} title={`${a.name} — drop into the map`} onClick={() => addAsset(a.id, a.name.replace(/\.[^.]+$/, ""))}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`/api/assets/${a.id}`} alt={a.name} style={{ width: 26, height: 26, objectFit: "contain" }} />
                        </GridBtn>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </DockShell>
          )}
        </aside>
      ) : editable ? (
        /* collapsed — slim side-tab to open Insert (kflow's "ASSETS" tab) */
        <button onClick={() => setInsertOpen(true)} title="Insert shapes & icons"
          style={{ position: "absolute", top: "50%", right: 0, transform: "translateY(-50%)", zIndex: 7, display: "flex", flexDirection: "column", alignItems: "center", gap: 6,
            padding: ".7rem .3rem", border: "1px solid var(--line)", borderRight: "none", borderRadius: "10px 0 0 10px", background: "var(--surface)", cursor: "pointer", color: "var(--muted)" }}>
          <Plus size={15} />
          <span style={{ writingMode: "vertical-rl", fontSize: ".64rem", fontWeight: 700, letterSpacing: ".08em" }}>INSERT</span>
        </button>
      ) : null}

      {/* inline text editor (double-click) — an HTML textarea laid over the node */}
      {editable && edit && (() => {
        const el = byId.get(edit); if (!el) return null;
        const b = box(el);
        return (
          <textarea autoFocus value={s(el.text) ?? ""} onChange={(e) => editChange(e.target.value)} onBlur={finishEdit}
            onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); (e.currentTarget as HTMLTextAreaElement).blur(); } }}
            style={{ position: "absolute", left: view.x + b.x * view.scale, top: view.y + b.y * view.scale, width: b.w * view.scale, height: b.h * view.scale, zIndex: 9,
              border: "2px solid var(--accent)", borderRadius: 8, padding: 4, resize: "none", textAlign: "center", lineHeight: 1.2,
              font: `600 ${Math.max(9, 14 * view.scale)}px system-ui, sans-serif`, color: "var(--ink)", background: "var(--surface)", outline: "none", overflow: "hidden" }} />
        );
      })()}

      {/* right-click quick menu (kflow): line colour · fill · layer · duplicate · delete */}
      {editable && menu && (() => {
        const el = byId.get(menu.id); if (!el) return null;
        const isNode = !isEdge(el);
        const mw = 238, mh = isNode ? 320 : 150;
        const left = Math.max(8, Math.min(menu.x, (typeof window !== "undefined" ? window.innerWidth : 1440) - mw - 8));
        const top = Math.max(8, Math.min(menu.y, (typeof window !== "undefined" ? window.innerHeight : 800) - mh - 8));
        return (
          <>
            <div onPointerDown={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} style={{ position: "fixed", inset: 0, zIndex: 30 }} />
            <div className="card phd-fade-in" style={{ position: "fixed", left, top, zIndex: 31, width: mw, padding: ".6rem .7rem" }}>
              <div style={{ fontSize: ".62rem", fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--muted)", marginBottom: ".5rem" }}>{String(el.kind)}</div>
              <MenuLabel>Line colour</MenuLabel>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(12, 1fr)", gap: 3, marginBottom: ".6rem" }}>
                {LINE_SWATCHES.map((c) => <Swatch key={c} color={c} selected={s(el.stroke) === c} onClick={() => patchOne(menu.id, { stroke: c })} />)}
              </div>
              {isNode && <>
                <MenuLabel>Fill</MenuLabel>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(12, 1fr)", gap: 3, marginBottom: ".6rem" }}>
                  {FILL_SWATCHES.map((c) => <Swatch key={c} color={c} fill selected={(s(el.fill) ?? "none") === c} onClick={() => patchOne(menu.id, { fill: c })} />)}
                </div>
                <MenuLabel>Layer</MenuLabel>
                <div style={{ display: "flex", gap: 4, marginBottom: ".2rem" }}>
                  <LayerBtn title="Bring to front" onClick={() => reorder(menu.id, "front")}><ChevronsUp size={15} /></LayerBtn>
                  <LayerBtn title="Bring forward" onClick={() => reorder(menu.id, "forward")}><ChevronUp size={15} /></LayerBtn>
                  <LayerBtn title="Send backward" onClick={() => reorder(menu.id, "backward")}><ChevronDown size={15} /></LayerBtn>
                  <LayerBtn title="Send to back" onClick={() => reorder(menu.id, "back")}><ChevronsDown size={15} /></LayerBtn>
                </div>
              </>}
              <div style={{ height: 1, background: "var(--line)", margin: ".45rem 0" }} />
              <MenuItem onClick={() => { setSel(new Set([menu.id])); duplicateSel(); setMenu(null); }}><Plus size={14} /> Duplicate</MenuItem>
              <MenuItem danger onClick={() => { setSel(new Set([menu.id])); deleteSel(); setMenu(null); }}><Trash2 size={14} /> Delete</MenuItem>
            </div>
          </>
        );
      })()}

      {/* viewer-mode read-only info card */}
      {!editable && oneSel && (
        <div className="card" style={{ position: "absolute", top: 12, right: 12, width: 260, padding: ".8rem .9rem", zIndex: 6 }}>
          <div style={{ fontWeight: 650 }}>{s(oneSel.text) || String(oneSel.id)}</div>
          {s(oneSel.tag) && <span className="chip" style={{ marginTop: 6 }}>{s(oneSel.tag)}</span>}
          {s(oneSel.path) && <div className="muted" style={{ fontSize: ".75rem", marginTop: 8, fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{s(oneSel.path)}</div>}
          <div className="muted" style={{ fontSize: ".7rem", marginTop: 8 }}>kind: {String(oneSel.kind)}</div>
        </div>
      )}
    </div>
  );
}

/** Dock section shell — a titled, scrollable right-dock body with a close ✕. */
function DockShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: ".7rem .8rem", borderBottom: "1px solid var(--line)" }}>
        <span style={{ fontWeight: 650, fontSize: ".88rem" }}>{title}</span>
        <button className="btn btn-ghost" style={{ padding: ".2rem" }} onClick={onClose} title="Close"><X size={15} /></button>
      </div>
      <div style={{ padding: ".7rem .8rem", overflowY: "auto", flex: 1 }}>{children}</div>
    </>
  );
}
function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div style={{ display: "inline-block", fontSize: ".62rem", fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--accent)", background: "color-mix(in srgb, var(--accent) 12%, transparent)", padding: "2px 8px", borderRadius: 999, marginBottom: ".5rem" }}>{children}</div>;
}
function GridBtn({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button title={title} onClick={onClick}
      style={{ aspectRatio: "1", display: "grid", placeItems: "center", border: "1px solid var(--line)", borderRadius: 10, background: "var(--bg)", cursor: "pointer", color: "var(--ink)" }}
      onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--sunken)"; }}
      onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--line)"; e.currentTarget.style.background = "var(--bg)"; }}>
      {children}
    </button>
  );
}
/** One row in the export menu — the format, plus what it's actually good for. */
function ExportRow({ label, hint, onClick }: { label: string; hint: string; onClick: () => void }) {
  return (
    <button onClick={onClick} style={{ display: "flex", alignItems: "baseline", gap: ".5rem", width: "100%", padding: ".35rem .45rem", border: "none", background: "transparent", cursor: "pointer", borderRadius: 6, textAlign: "left" }}
      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--sunken)")}
      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
      <span style={{ fontSize: ".82rem", fontWeight: 600, color: "var(--ink)", whiteSpace: "nowrap" }}>{label}</span>
      <span className="muted" style={{ fontSize: ".68rem" }}>{hint}</span>
    </button>
  );
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label style={{ display: "grid", gap: ".2rem" }}><span className="muted" style={{ fontSize: ".7rem" }}>{label}</span>{children}</label>;
}
/** Two-state segment (Solid / Animated arrow style). */
function Seg({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} style={{ flex: 1, padding: ".32rem", fontSize: ".76rem", fontWeight: 600, cursor: "pointer", borderRadius: 7,
    border: "1px solid " + (active ? "var(--accent)" : "var(--line)"), background: active ? "var(--accent)" : "var(--surface)", color: active ? "#fff" : "var(--ink)" }}>{children}</button>;
}
/** Right-click menu bits. */
function MenuLabel({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: ".6rem", fontWeight: 700, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--muted)", marginBottom: ".35rem" }}>{children}</div>;
}
function Swatch({ color, selected, fill, onClick }: { color: string; selected: boolean; fill?: boolean; onClick: () => void }) {
  const none = color === "none";
  return (
    <button title={color} onClick={onClick} style={{ aspectRatio: "1", borderRadius: 999, cursor: "pointer", padding: 0, position: "relative",
      border: selected ? "2px solid var(--accent)" : "1px solid var(--line)", background: none ? "var(--surface)" : color }}>
      {none && <Ban size={11} style={{ position: "absolute", inset: 0, margin: "auto", color: "var(--muted)" }} />}
      {fill && !none && <span style={{ position: "absolute", inset: 0, borderRadius: 999, border: "1px solid rgba(0,0,0,.08)" }} />}
    </button>
  );
}
function LayerBtn({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return <button className="btn btn-ghost" title={title} onClick={onClick} style={{ flex: 1, padding: ".3rem", display: "grid", placeItems: "center" }}>{children}</button>;
}
function MenuItem({ danger, onClick, children }: { danger?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} style={{ display: "flex", alignItems: "center", gap: ".5rem", width: "100%", padding: ".35rem .3rem", border: "none", background: "transparent", cursor: "pointer", fontSize: ".82rem", color: danger ? "var(--danger)" : "var(--ink)", borderRadius: 6 }}
      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--sunken)")} onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>{children}</button>
  );
}

/** A colour value safe for <input type=color> (needs #rrggbb); fall back if "none"/named. */
function colorVal(v: string | undefined, dflt: string): string {
  return v && /^#[0-9a-fA-F]{6}$/.test(v) ? v : dflt;
}

const box = (e: El) => ({ x: n(e.x), y: n(e.y), w: n(e.w, 160), h: n(e.h, 90) });

/* ────────────────────────────────────────────────────────────────────────────
   ARROW ROUTING — ported faithfully from kflow's FlowCanvas (its "flow
   philosophy", AGENTS.md Rule 27). A bound connector is DERIVED from the two
   shapes' live boxes every render, in two tiers:
     1. STRAIGHT when possible — if the boxes are separated on exactly one axis
        AND their facing FLAT edge spans (inset off the rounded corners) overlap,
        one dead-straight segment reads as "cleanly connected".
     2. NEAREST-SIDE ELBOW otherwise — each end attaches to the side of its box
        nearest the other end, the attach point SLIDES along that edge toward the
        other shape, and the route leaves/enters PERPENDICULAR by a stub so it
        never hugs a border. Corners are then rounded (`roundedPath`) and the head
        is an open "→" chevron (an inline path, never an SVG marker, so it can
        never disagree with the line's colour).
   EDGE_INSET keeps attach points off the rounded corners; CONNECT_GAP floats the
   head just short of the border (the minimalist Eraser look).
   ──────────────────────────────────────────────────────────────────────────── */
type Side = "l" | "r" | "t" | "b";
type Box = { x: number; y: number; w: number; h: number };
const EDGE_INSET = 24, CONNECT_GAP = 6, ROUTE_STUB = 22;
const centerOf = (b: Box): XY => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const sideNormal = (side: Side): XY => side === "l" ? { x: -1, y: 0 } : side === "r" ? { x: 1, y: 0 } : side === "t" ? { x: 0, y: -1 } : { x: 0, y: 1 };
const offsetPt = (p: XY, nrm: XY, g: number): XY => ({ x: p.x + nrm.x * g, y: p.y + nrm.y * g });

/** Which edge of a box faces a point (dominant axis from the centre). */
function sideToward(b: Box, pt: XY): Side {
  const c = centerOf(b), dx = pt.x - c.x, dy = pt.y - c.y;
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "r" : "l") : (dy >= 0 ? "b" : "t");
}
/** The edge NEAREST a point — the perimeter you'd hit first coming from `pt`, so a
 *  connector never reaches ACROSS the shape to a far edge (kflow's rule). */
function nearestSide(b: Box, pt: XY): Side {
  const ox = pt.x < b.x ? b.x - pt.x : pt.x > b.x + b.w ? pt.x - (b.x + b.w) : 0;
  const oy = pt.y < b.y ? b.y - pt.y : pt.y > b.y + b.h ? pt.y - (b.y + b.h) : 0;
  if (ox > oy) return pt.x < b.x ? "l" : "r";
  if (oy > ox) return pt.y < b.y ? "t" : "b";
  return sideToward(b, pt);
}
/** The attach point on `side`, slid to line up with `toward`, kept off the rounded corners. */
function edgePoint(b: Box, side: Side, toward: XY): XY {
  const inX = Math.min(EDGE_INSET, b.w / 2), inY = Math.min(EDGE_INSET, b.h / 2);
  if (side === "l" || side === "r") return { x: side === "l" ? b.x : b.x + b.w, y: clampN(toward.y, b.y + inY, b.y + b.h - inY) };
  return { x: clampN(toward.x, b.x + inX, b.x + b.w - inX), y: side === "t" ? b.y : b.y + b.h };
}
const clampN = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Clean orthogonal connector: leave `s` perpendicular by a STUB, route, approach
 *  `t` perpendicular by a stub (`sd`/`td` = outward edge normals). `midAt` pins the
 *  middle channel (used when the user drags the arrow's middle segment). */
function stubRoute(s: XY, sd: XY, t: XY, td: XY, midAt?: number): number[] {
  const s1 = { x: s.x + sd.x * ROUTE_STUB, y: s.y + sd.y * ROUTE_STUB };
  const t1 = { x: t.x + td.x * ROUTE_STUB, y: t.y + td.y * ROUTE_STUB };
  const sh = sd.x !== 0, th = td.x !== 0;
  let mid: number[];
  if (sh && th) { const mx = midAt ?? (s1.x + t1.x) / 2; mid = [mx, s1.y, mx, t1.y]; }
  else if (!sh && !th) { const my = midAt ?? (s1.y + t1.y) / 2; mid = [s1.x, my, t1.x, my]; }
  else if (sh) mid = [t1.x, s1.y];
  else mid = [s1.x, t1.y];
  return [s.x, s.y, s1.x, s1.y, ...mid, t1.x, t1.y, t.x, t.y];
}
type MidPin = { axis: "x" | "y"; v: number } | null;

/** Route a both-ends-bound connector between two boxes (kflow's two-tier router).
 *  A user-dragged middle channel (`mid`) overrides the straight tier and pins the
 *  elbow's middle segment — that's how the user reshapes a route by dragging it. */
function routeBound(a: Box, b: Box, mid: MidPin = null): number[] {
  const ac = centerOf(a), bc = centerOf(b);
  const hGap = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)); // >0 ⇔ separated horizontally
  const vGap = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h)); // >0 ⇔ separated vertically
  if (!mid && hGap > 0 && vGap <= 0) {
    // Side by side → straight horizontal through the flat-span overlap.
    const inA = Math.min(EDGE_INSET, a.h / 2), inB = Math.min(EDGE_INSET, b.h / 2);
    const lo = Math.max(a.y + inA, b.y + inB), hi = Math.min(a.y + a.h - inA, b.y + b.h - inB);
    if (lo <= hi) {
      const y = clampN((ac.y + bc.y) / 2, lo, hi);
      return bc.x >= ac.x ? [a.x + a.w + CONNECT_GAP, y, b.x - CONNECT_GAP, y] : [a.x - CONNECT_GAP, y, b.x + b.w + CONNECT_GAP, y];
    }
  }
  if (!mid && vGap > 0 && hGap <= 0) {
    // Stacked → straight vertical through the flat-span overlap.
    const inA = Math.min(EDGE_INSET, a.w / 2), inB = Math.min(EDGE_INSET, b.w / 2);
    const lo = Math.max(a.x + inA, b.x + inB), hi = Math.min(a.x + a.w - inA, b.x + b.w - inB);
    if (lo <= hi) {
      const x = clampN((ac.x + bc.x) / 2, lo, hi);
      return bc.y >= ac.y ? [x, a.y + a.h + CONNECT_GAP, x, b.y - CONNECT_GAP] : [x, a.y - CONNECT_GAP, x, b.y + b.h + CONNECT_GAP];
    }
  }
  // Diagonal / misaligned → nearest-side elbow, refined so both ends aim at each other.
  const ts = nearestSide(b, ac);
  let tp = edgePoint(b, ts, ac);
  const ss = nearestSide(a, tp);
  const sp = edgePoint(a, ss, tp);
  tp = edgePoint(b, ts, sp);
  const ns = sideNormal(ss), nt = sideNormal(ts);
  const s = offsetPt(sp, ns, CONNECT_GAP), t = offsetPt(tp, nt, CONNECT_GAP);
  // A dragged middle channel pins the elbow's middle segment (parallel stubs only —
  // an x-channel for horizontal stubs, a y-channel for vertical stubs).
  let midAt: number | undefined;
  if (mid) {
    if (ns.x !== 0 && nt.x !== 0 && mid.axis === "x") midAt = mid.v;
    else if (ns.x === 0 && nt.x === 0 && mid.axis === "y") midAt = mid.v;
  }
  return stubRoute(s, ns, t, nt, midAt);
}

/* ── outline attach (kflow "batch 71"): the router works in BOUNDING-BOX space, but
   a non-rectangular shape (diamond, triangle, star…) only touches its box at a few
   points — a head meeting it off-centre would sit on empty box edge and look like it
   stops short of / cuts through the shape. So we pull each bound endpoint IN from the
   box onto the shape's TRUE outline. A STAR is clipped to its convex hull (5 outer
   tips), never treated as a square (explicit user ask). ── */

/** Vertices of a shape's outline in world coords (null = box-like, no clip). */
function shapeVerts(b: Box, kind: string): XY[] | null {
  const { x, y, w, h } = b, cx = x + w / 2, cy = y + h / 2;
  switch (kind) {
    case "diamond": return [{ x: cx, y }, { x: x + w, y: cy }, { x: cx, y: y + h }, { x, y: cy }];
    case "triangle": return [{ x: cx, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    case "hexagon": { const i = Math.min(24, w * 0.25); return [{ x: x + i, y }, { x: x + w - i, y }, { x: x + w, y: cy }, { x: x + w - i, y: y + h }, { x: x + i, y: y + h }, { x, y: cy }]; }
    case "parallelogram": { const o = w * 0.2; return [{ x: x + o, y }, { x: x + w, y }, { x: x + w - o, y: y + h }, { x, y: y + h }]; }
    case "trapezoid": { const o = w * 0.22; return [{ x: x + o, y }, { x: x + w - o, y }, { x: x + w, y: y + h }, { x, y: y + h }]; }
    case "star": { const R = Math.min(w, h) / 2; const v: XY[] = []; for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5; v.push({ x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) }); } return v; } // convex hull of the star's outer tips
    default: return null;
  }
}
/** Where a horizontal/vertical scan line crosses the polygon. */
function polyCrossings(verts: XY[], axis: "x" | "y", line: number): number[] {
  const out: number[] = [], nn = verts.length;
  for (let i = 0; i < nn; i++) {
    const a = verts[i], c = verts[(i + 1) % nn];
    const [a0, a1, c0, c1] = axis === "x" ? [a.y, a.x, c.y, c.x] : [a.x, a.y, c.x, c.y];
    if ((a0 <= line && c0 >= line) || (a0 >= line && c0 <= line)) {
      if (a0 === c0) out.push(a1, c1); else out.push(a1 + (c1 - a1) * (line - a0) / (c0 - a0));
    }
  }
  return out;
}
/** How far the shape's outline is set IN from box `side` at `cross`. */
function outlineInset(b: Box, kind: string, side: Side, cross: number): number {
  const w = Math.abs(b.w), h = Math.abs(b.h), x = Math.min(b.x, b.x + b.w), y = Math.min(b.y, b.y + b.h);
  const cx = x + w / 2, cy = y + h / 2;
  if (kind === "ellipse" || kind === "oval") {
    if (side === "l" || side === "r") { const k = clampN((cross - cy) / (h / 2 || 1), -1, 1); return (w / 2) * (1 - Math.sqrt(1 - k * k)); }
    const k = clampN((cross - cx) / (w / 2 || 1), -1, 1); return (h / 2) * (1 - Math.sqrt(1 - k * k));
  }
  const verts = shapeVerts({ x, y, w, h }, kind);
  if (!verts) return 0;
  if (side === "l" || side === "r") {
    const xs = polyCrossings(verts, "x", clampN(cross, y + 0.5, y + h - 0.5));
    if (!xs.length) return 0;
    return side === "l" ? Math.min(...xs) - x : (x + w) - Math.max(...xs);
  }
  const ys = polyCrossings(verts, "y", clampN(cross, x + 0.5, x + w - 0.5));
  if (!ys.length) return 0;
  return side === "t" ? Math.min(...ys) - y : (y + h) - Math.max(...ys);
}
/** Pull one bound endpoint in from the box onto the shape's true outline. */
function clipToShape(pts: number[], atEnd: boolean, shape: El): number[] {
  if (pts.length < 4) return pts;
  const b = box(shape);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const i = atEnd ? pts.length - 2 : 0;
  const j = atEnd ? pts.length - 4 : 2;
  const px = pts[i], py = pts[i + 1];
  const out = pts.slice();
  if (Math.abs(px - pts[j]) >= Math.abs(py - pts[j + 1])) { // last segment horizontal
    const side: Side = px <= cx ? "l" : "r";
    let inset = outlineInset(b, String(shape.kind), side, py);
    inset = Math.min(inset, Math.abs(px - pts[j]) - 6);
    if (inset > 0.5) out[i] = px + (side === "l" ? 1 : -1) * inset;
  } else { // last segment vertical
    const side: Side = py <= cy ? "t" : "b";
    let inset = outlineInset(b, String(shape.kind), side, px);
    inset = Math.min(inset, Math.abs(py - pts[j + 1]) - 6);
    if (inset > 0.5) out[i + 1] = py + (side === "t" ? 1 : -1) * inset;
  }
  return out;
}
/** A closed polygon with softly ROUNDED corners (kflow) — for diamond/star/etc. */
function roundedPolygon(pts: XY[], r: number): string {
  const nn = pts.length; if (nn < 3) return "";
  let d = "";
  for (let i = 0; i < nn; i++) {
    const prev = pts[(i - 1 + nn) % nn], cur = pts[i], next = pts[(i + 1) % nn];
    const v1 = { x: cur.x - prev.x, y: cur.y - prev.y }, v2 = { x: next.x - cur.x, y: next.y - cur.y };
    const l1 = Math.hypot(v1.x, v1.y) || 1, l2 = Math.hypot(v2.x, v2.y) || 1;
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const p1 = { x: cur.x - (v1.x / l1) * rr, y: cur.y - (v1.y / l1) * rr };
    const p2 = { x: cur.x + (v2.x / l2) * rr, y: cur.y + (v2.y / l2) * rr };
    d += `${i === 0 ? "M" : " L"} ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${cur.x.toFixed(1)} ${cur.y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d + " Z";
}

/** Rounded-elbow SVG path through orthogonal waypoints (kflow, r=22). */
function roundedPath(pts: number[], r = 22): string {
  const P: XY[] = [];
  for (let i = 0; i < pts.length; i += 2) P.push({ x: pts[i], y: pts[i + 1] });
  if (P.length < 2) return "";
  if (P.length === 2) return `M ${P[0].x} ${P[0].y} L ${P[1].x} ${P[1].y}`;
  let d = `M ${P[0].x} ${P[0].y}`;
  for (let i = 1; i < P.length - 1; i++) {
    const prev = P[i - 1], cur = P[i], next = P[i + 1];
    const v1 = { x: cur.x - prev.x, y: cur.y - prev.y }, v2 = { x: next.x - cur.x, y: next.y - cur.y };
    const l1 = Math.hypot(v1.x, v1.y) || 1, l2 = Math.hypot(v2.x, v2.y) || 1;
    const rr = Math.min(r, l1 / 2, l2 / 2);
    d += ` L ${cur.x - (v1.x / l1) * rr} ${cur.y - (v1.y / l1) * rr}`;
    d += ` Q ${cur.x} ${cur.y} ${cur.x + (v2.x / l2) * rr} ${cur.y + (v2.y / l2) * rr}`;
  }
  const last = P[P.length - 1];
  return d + ` L ${last.x} ${last.y}`;
}
/** The point halfway along a polyline (by length) — where an arrow's label sits. */
function midOfPolyline(pts: number[]): XY {
  if (pts.length < 4) return { x: pts[0] || 0, y: pts[1] || 0 };
  const segs: { x: number; y: number; dx: number; dy: number; l: number }[] = [];
  let total = 0;
  for (let i = 0; i < pts.length - 2; i += 2) { const dx = pts[i + 2] - pts[i], dy = pts[i + 3] - pts[i + 1], l = Math.hypot(dx, dy); segs.push({ x: pts[i], y: pts[i + 1], dx, dy, l }); total += l; }
  let target = total / 2;
  for (const sg of segs) { if (target <= sg.l) { const tt = sg.l ? target / sg.l : 0; return { x: sg.x + sg.dx * tt, y: sg.y + sg.dy * tt }; } target -= sg.l; }
  return { x: pts[pts.length - 2], y: pts[pts.length - 1] };
}
/** Distance from a point to a line segment (for finding the grabbed arrow segment). */
function segDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
/** The open "→" chevron head path at the tip of a polyline (kflow: L=12.8, ~31°). */
function chevronHead(pts: number[]): string | null {
  if (pts.length < 4) return null;
  const hx = pts[pts.length - 2], hy = pts[pts.length - 1];
  let bi = pts.length - 4;
  while (bi >= 0 && Math.abs(pts[bi] - hx) < 0.01 && Math.abs(pts[bi + 1] - hy) < 0.01) bi -= 2;
  const ang = Math.atan2(hy - (bi >= 0 ? pts[bi + 1] : hy), hx - (bi >= 0 ? pts[bi] : hx - 1));
  const L = 12.8, A = 0.55;
  const w1 = { x: hx - L * Math.cos(ang - A), y: hy - L * Math.sin(ang - A) };
  const w2 = { x: hx - L * Math.cos(ang + A), y: hy - L * Math.sin(ang + A) };
  return `M ${w1.x} ${w1.y} L ${hx} ${hy} L ${w2.x} ${w2.y}`;
}

function Arrow({ a, b, anim, stroke, selected, onSelect, onGrabMid, head = true, label, mid }: { a: El; b: El; anim: boolean; stroke: string; selected?: boolean; onSelect?: () => void; onGrabMid?: (e: React.PointerEvent, pts: number[]) => void; head?: boolean; label?: string; mid?: MidPin }) {
  // route in box space, then clip each end onto the shape's TRUE outline so the head
  // meets a diamond/triangle/star's edge, not its empty bounding-box corner.
  let pts = routeBound(box(a), box(b), mid ?? null);
  pts = clipToShape(pts, false, a);
  pts = clipToShape(pts, true, b);
  const d = roundedPath(pts, 22);
  const col = selected ? "var(--accent)" : stroke;
  const hd = head ? chevronHead(pts) : null;
  const m = label ? midOfPolyline(pts) : null;
  return (
    <g className="phd-flow-el" onPointerDown={(e) => { if (onGrabMid) { e.stopPropagation(); onGrabMid(e, pts); } else if (onSelect) { e.stopPropagation(); onSelect(); } }} style={{ cursor: onGrabMid ? "move" : onSelect ? "pointer" : "default" }}>
      {/* fat transparent hit-line so the thin arrow is easy to click */}
      <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
      <path d={d} fill="none" stroke={col} strokeWidth={selected ? 3 : 2} strokeLinecap="round" strokeLinejoin="round" className={anim ? "phd-flow-anim" : undefined} />
      {hd && <path d={hd} fill="none" stroke={col} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />}
      {m && (
        <text x={m.x} y={m.y} textAnchor="middle" dominantBaseline="central" fontSize={13} fontWeight={600} paintOrder="stroke" stroke="var(--bg)" strokeWidth={5} strokeLinejoin="round" fill={col} style={{ userSelect: "none" }}>{label}</text>
      )}
    </g>
  );
}

function Node({ el, selected, onDown }: { el: El; selected: boolean; onDown: (e: React.PointerEvent) => void }) {
  const b = box(el);
  const stroke = s(el.stroke) || "#0f172a";
  const fill = s(el.fill) && el.fill !== "none" ? String(el.fill) : "var(--surface)";
  const kind = String(el.kind);
  const label = s(el.text) || String(el.id);
  const tag = s(el.tag);
  const path = s(el.path);
  const gProps = {
    transform: `translate(${b.x} ${b.y})`,
    onPointerDown: onDown,
    style: { cursor: "grab" as const },
  };
  const selStroke = selected ? "var(--accent)" : stroke;

  // ── icon node: a Google Cloud PRODUCT icon, a user-UPLOADED asset, else a lucide glyph ──
  if (kind === "icon") {
    const asset = s(el.asset);
    const gcp = s(el.gcp);
    const glyph = Math.min(b.w, b.h) * 0.46;
    if (gcp) {
      // Google's real product artwork (or the owner's replacement for this code).
      const band = s(el.text) || tag ? (tag ? 32 : 24) : 0; // reserved for the label
      const imgSz = Math.max(16, Math.min(b.w - 14, b.h - band - 10));
      return (
        <g {...gProps}>
          <rect width={b.w} height={b.h} rx={12} fill="var(--surface)" stroke={selected ? "var(--accent)" : "#cbd5e1"} strokeWidth={selected ? 3 : 1.5} />
          <foreignObject x={(b.w - imgSz) / 2} y={6} width={imgSz} height={imgSz} pointerEvents="none">
            <GcpGlyph code={gcp} size={imgSz} />
          </foreignObject>
          {(s(el.text) || tag) && (
            // label band sized to what it actually holds, so a long name wraps to two
            // lines inside the node instead of being clipped at the border
            <foreignObject x={1} y={b.h - (tag ? 32 : 24)} width={b.w - 2} height={tag ? 31 : 23} pointerEvents="none">
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", gap: 1, textAlign: "center", height: "100%", overflow: "hidden" }}>
                {s(el.text) && <div style={{ fontWeight: 600, fontSize: 10.5, color: "var(--ink)", lineHeight: 1.1, maxWidth: "100%", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" }}>{s(el.text)}</div>}
                {tag && <span style={{ fontSize: 9, fontWeight: 600, color: "var(--accent)", lineHeight: 1, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tag}</span>}
              </div>
            </foreignObject>
          )}
        </g>
      );
    }
    if (asset) {
      // Uploaded icon (served sandboxed at /api/assets/{id}); label sits beneath.
      const band = s(el.text) || tag ? (tag ? 32 : 24) : 0;
      const imgSz = Math.max(16, Math.min(b.w - 14, b.h - band - 10));
      return (
        <g {...gProps}>
          <rect width={b.w} height={b.h} rx={12} fill="var(--surface)" stroke={selected ? "var(--accent)" : "#cbd5e1"} strokeWidth={selected ? 3 : 1.5} />
          <image href={`/api/assets/${asset}`} x={(b.w - imgSz) / 2} y={6} width={imgSz} height={imgSz} preserveAspectRatio="xMidYMid meet" pointerEvents="none" />
          {(s(el.text) || tag) && (
            // label band sized to what it actually holds, so a long name wraps to two
            // lines inside the node instead of being clipped at the border
            <foreignObject x={1} y={b.h - (tag ? 32 : 24)} width={b.w - 2} height={tag ? 31 : 23} pointerEvents="none">
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", gap: 1, textAlign: "center", height: "100%", overflow: "hidden" }}>
                {s(el.text) && <div style={{ fontWeight: 600, fontSize: 10.5, color: "var(--ink)", lineHeight: 1.1, maxWidth: "100%", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" }}>{s(el.text)}</div>}
                {tag && <span style={{ fontSize: 9, fontWeight: 600, color: "var(--accent)", lineHeight: 1, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tag}</span>}
              </div>
            </foreignObject>
          )}
        </g>
      );
    }
    const { Icon, tint, label: iconLabel } = flowIcon(s(el.builtin));
    return (
      <g {...gProps}>
        <rect width={b.w} height={b.h} rx={12} fill="var(--surface)" stroke={selected ? "var(--accent)" : (tint || "#cbd5e1")} strokeWidth={selected ? 3 : 1.5} />
        <foreignObject x={4} y={4} width={b.w - 8} height={b.h - 8} pointerEvents="none">
          <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, overflow: "hidden", textAlign: "center" }}>
            <Icon size={glyph} color={tint || "var(--accent)"} />
            <div style={{ fontWeight: 600, fontSize: 11, color: "var(--ink)", lineHeight: 1.15, maxWidth: "100%" }}>{s(el.text) || iconLabel}</div>
            {tag && <span style={{ fontSize: 9, fontWeight: 600, color: "var(--accent)" }}>{tag}</span>}
          </div>
        </foreignObject>
      </g>
    );
  }

  // ── table node: cols header + rows grid ──
  if (kind === "table") {
    const cols = Array.isArray(el.cols) ? (el.cols as string[]) : ["Column"];
    const rows = Array.isArray(el.rows) ? (el.rows as string[][]) : [];
    return (
      <g {...gProps}>
        <rect width={b.w} height={b.h} rx={8} fill="var(--surface)" stroke={selStroke} strokeWidth={selected ? 3 : 1.5} />
        <foreignObject x={0} y={0} width={b.w} height={b.h} pointerEvents="none">
          <div style={{ height: "100%", overflow: "hidden", borderRadius: 8 }}>
            {label && <div style={{ fontWeight: 650, fontSize: 12, padding: "3px 8px", background: fill !== "var(--surface)" ? fill : "var(--sunken)" }}>{label}</div>}
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10.5 }}>
              <thead><tr>{cols.map((c, i) => <th key={i} style={{ border: "1px solid var(--line)", padding: "2px 5px", textAlign: "left", background: "var(--sunken)" }}>{c}</th>)}</tr></thead>
              <tbody>{rows.slice(0, 8).map((r, ri) => <tr key={ri}>{cols.map((_, ci) => <td key={ci} style={{ border: "1px solid var(--line)", padding: "2px 5px" }}>{r[ci] ?? ""}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </foreignObject>
      </g>
    );
  }

  // ── badge node: an animated SEMANTIC glyph on a tint (kflow), NOT the variant word ──
  if (kind === "badge") {
    const m = BADGE_BY[String(el.variant ?? "warning")] || BADGE_META[0];
    const bg = s(el.fill) && el.fill !== "none" ? String(el.fill) : m.bg;
    const glyph = Math.min(b.w, b.h) * 0.44;
    const hasLabel = !!label && label !== String(el.id);
    return (
      <g {...gProps}>
        <circle cx={b.w / 2} cy={b.h / 2} r={Math.min(b.w, b.h) / 2 - 2} fill={bg} stroke={selected ? "var(--accent)" : m.fg} strokeWidth={selected ? 3 : 2} />
        <foreignObject x={0} y={0} width={b.w} height={b.h} pointerEvents="none">
          <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, textAlign: "center" }}>
            <span className="phd-badge-pulse" style={{ display: "flex" }}><m.Icon size={glyph} color={m.fg} strokeWidth={2.2} /></span>
            {hasLabel && <span style={{ fontSize: 9, fontWeight: 600, color: m.fg, maxWidth: b.w - 8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>}
          </div>
        </foreignObject>
      </g>
    );
  }

  // ── geometric shapes (+ centred label), or plain text ──
  // The label box is inset to each shape's USABLE area (a diamond/triangle/cloud
  // only fills its centre) so text never spills outside the outline — and it's
  // centred, which reads cleanly for diagram shapes.
  const lb = labelBox(kind, b.w, b.h);
  return (
    <g {...gProps}>
      {kind !== "text" && <Shape kind={kind} w={b.w} h={b.h} fill={fill} stroke={selStroke} sw={selected ? 3 : n(el.sw, 2)} />}
      <foreignObject x={lb.x} y={lb.y} width={lb.w} height={lb.h} pointerEvents="none">
        <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3, overflow: "hidden", textAlign: "center" }}>
          <div style={{ fontWeight: 650, fontSize: 14, color: "var(--ink)", lineHeight: 1.2, maxWidth: "100%", overflowWrap: "anywhere" }}>{label}</div>
          {path && <div style={{ fontSize: 10.5, color: "var(--muted)", fontFamily: "ui-monospace, monospace", maxWidth: "100%", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{path}</div>}
          {tag && <div><span style={{ fontSize: 10, fontWeight: 600, color: "var(--accent)", background: "color-mix(in srgb, var(--accent) 14%, transparent)", padding: "1px 6px", borderRadius: 999 }}>{tag}</span></div>}
        </div>
      </foreignObject>
    </g>
  );
}

/** The inset label rectangle for a shape kind — keeps text inside the outline. */
function labelBox(kind: string, w: number, h: number): { x: number; y: number; w: number; h: number } {
  switch (kind) {
    case "diamond": case "triangle": case "star": return { x: w * 0.2, y: h * 0.24, w: w * 0.6, h: h * 0.52 };
    case "cloud": return { x: w * 0.16, y: h * 0.3, w: w * 0.68, h: h * 0.46 };
    case "hexagon": return { x: w * 0.14, y: 8, w: w * 0.72, h: h - 16 };
    case "parallelogram": case "trapezoid": return { x: w * 0.16, y: 8, w: w * 0.68, h: h - 16 };
    case "cylinder": return { x: 8, y: 16, w: w - 16, h: h - 26 };
    default: return { x: 8, y: 8, w: w - 16, h: h - 16 };
  }
}

/** Draw a shape by kind, normalised to a w×h box at the origin. Corners are ROUNDED
 *  everywhere (rects via rx; polygons via roundedPolygon) — no sharp corners (user
 *  directive), and strokes join round so even custom paths read soft. */
function Shape({ kind, w, h, fill, stroke, sw }: { kind: string; w: number; h: number; fill: string; stroke: string; sw: number }) {
  const common = { fill, stroke, strokeWidth: sw, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  const o: Box = { x: 0, y: 0, w, h };
  const poly = (k: string, r: number) => <path d={roundedPolygon(shapeVerts(o, k)!, r)} {...common} />;
  switch (kind) {
    case "ellipse": case "oval": return <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} {...common} />;
    case "diamond": return poly("diamond", 12);
    case "triangle": return poly("triangle", 10);
    case "parallelogram": return poly("parallelogram", 8);
    case "trapezoid": return poly("trapezoid", 8);
    case "hexagon": return poly("hexagon", 8);
    case "star": return <path d={roundedPolygon(starRenderVerts(w, h), Math.min(w, h) / 2 * 0.08)} {...common} />;
    case "cylinder": return (
      <g strokeLinejoin="round">
        <path d={`M0,10 a${w / 2},10 0 0 1 ${w},0 v${h - 20} a${w / 2},10 0 0 1 -${w},0 Z`} {...common} />
        <path d={`M0,10 a${w / 2},10 0 0 0 ${w},0`} fill="none" stroke={stroke} strokeWidth={sw} />
      </g>
    );
    case "document": return <path d={`M0,8 Q0,0 8,0 H${w - 8} Q${w},0 ${w},8 V${h - 10} q${-w * 0.25},14 ${-w * 0.5},0 q${-w * 0.25},-14 ${-w * 0.5},0 Z`} {...common} />;
    case "cloud": return <path d={cloudPath(w, h)} {...common} />;
    case "actor": return <ActorGlyph w={w} h={h} stroke={stroke} sw={sw} />;
    case "comment": return <path d={`M8,0 H${w - 8} a8,8 0 0 1 8,8 V${h - 20} a8,8 0 0 1 -8,8 H${w * 0.3} l-10,12 v-12 H8 a8,8 0 0 1 -8,-8 V8 a8,8 0 0 1 8,-8 Z`} {...common} />;
    case "sticky": case "note": return <rect width={w} height={h} rx={8} fill={fill === "var(--surface)" ? "#fef3c7" : fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />;
    default: return <rect width={w} height={h} rx={14} {...common} />;
  }
}
/** The 10 points of a 5-point star (outer/inner alternating) for RENDERING. */
function starRenderVerts(w: number, h: number): XY[] {
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2, r = R * 0.42;
  const v: XY[] = [];
  for (let i = 0; i < 10; i++) { const ang = -Math.PI / 2 + (i * Math.PI) / 5; const rad = i % 2 === 0 ? R : r; v.push({ x: cx + rad * Math.cos(ang), y: cy + rad * Math.sin(ang) }); }
  return v;
}

/** A simple three-bump cloud outline scaled to the box. */
function cloudPath(w: number, h: number): string {
  const u = (x: number, y: number) => `${(x * w).toFixed(1)},${(y * h).toFixed(1)}`;
  return `M ${u(0.25, 0.85)} a ${(0.2 * w).toFixed(1)} ${(0.2 * h).toFixed(1)} 0 0 1 ${(-0.02 * w).toFixed(1)} ${(-0.4 * h).toFixed(1)} a ${(0.22 * w).toFixed(1)} ${(0.28 * h).toFixed(1)} 0 0 1 ${(0.4 * w).toFixed(1)} ${(-0.12 * h).toFixed(1)} a ${(0.2 * w).toFixed(1)} ${(0.25 * h).toFixed(1)} 0 0 1 ${(0.36 * w).toFixed(1)} ${(0.15 * h).toFixed(1)} a ${(0.18 * w).toFixed(1)} ${(0.2 * h).toFixed(1)} 0 0 1 ${(-0.05 * w).toFixed(1)} ${(0.49 * h).toFixed(1)} Z`;
}
/** A stick-figure actor centred in the box. */
function ActorGlyph({ w, h, stroke, sw }: { w: number; h: number; stroke: string; sw: number }) {
  const cx = w / 2, r = Math.min(w, h) * 0.14, headY = h * 0.2;
  const bodyTop = headY + r, bodyBot = h * 0.7;
  return (
    <g fill="none" stroke={stroke} strokeWidth={sw} strokeLinecap="round">
      <circle cx={cx} cy={headY} r={r} />
      <line x1={cx} y1={bodyTop} x2={cx} y2={bodyBot} />
      <line x1={cx - w * 0.18} y1={h * 0.42} x2={cx + w * 0.18} y2={h * 0.42} />
      <line x1={cx} y1={bodyBot} x2={cx - w * 0.16} y2={h * 0.92} />
      <line x1={cx} y1={bodyBot} x2={cx + w * 0.16} y2={h * 0.92} />
    </g>
  );
}
