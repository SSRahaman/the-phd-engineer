"use client";

/*
  Export a mind-map as SVG / PNG / MP4.

  The exporter CLONES the live <svg> rather than re-drawing the scene from JSON. That
  keeps one renderer: whatever the canvas draws is exactly what you get, and a change to
  a shape can never silently diverge from its exported picture.

  Three landmines, all of them ones that fail SILENTLY — kflow hit each and documented
  them; this implementation avoids the same three:

  1. **<foreignObject> taints the canvas.** Every label here is HTML inside a
     foreignObject, and a canvas that has drawn one refuses `toBlob()` / `captureStream()`
     — you get a blank PNG or a zero-byte video with no error worth the name. So
     `inlineForeignText()` converts each label to native <text>/<tspan> (measured and
     wrapped) before rasterising.
  2. **CSS variables don't exist in a standalone file.** The canvas paints with
     `var(--ink)` etc., which resolve to nothing once the SVG leaves the page — the
     export comes out invisible. Every var is resolved against the computed style, and
     the resolved value is quote-sanitised: a font stack like `"Inter", sans-serif`
     carries double quotes that break the XML and kill the whole export.
  3. **UI furniture must not ship.** The grid, selection handles, connect previews and
     marquee are tagged `data-noexport` and dropped, and the world transform is reset so
     the picture is framed by its CONTENT, not by wherever the user had panned.
*/

export interface ExportOptions {
  /** pixels of breathing room around the content (world units) */
  pad?: number;
  /** transparent background instead of the app's paper colour */
  transparent?: boolean;
}

const NS = "http://www.w3.org/2000/svg";

/** Resolve `var(--x)` against the page, and strip quotes that would break the XML. */
function resolveVars(value: string, computed: CSSStyleDeclaration): string {
  let out = value;
  for (let i = 0; i < 6 && out.includes("var("); i++) {
    out = out.replace(/var\(\s*(--[A-Za-z0-9-]+)\s*(?:,\s*([^()]*))?\)/g, (_m, name: string, fallback = "") =>
      (computed.getPropertyValue(name) || fallback).trim());
  }
  // >>> a double quote here ends the attribute and corrupts the document — see (2) above
  return out.replace(/"/g, "'").trim();
}

/* Real text measurement (kflow does the same): a character-width heuristic mis-wraps
   proportional fonts badly enough to push a label outside its shape. One shared 2D
   context is enough — we only set `font` before each measure. */
const FONT_STACK = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(s: string, size: number, weight = "400"): number {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return s.length * size * 0.55;
  measureCtx.font = `${weight} ${size}px ${FONT_STACK}`;
  return measureCtx.measureText(s).width;
}

/** Convert one <foreignObject> label into native <text> lines. */
function inlineForeignText(fo: SVGForeignObjectElement, computed: CSSStyleDeclaration) {
  const x = parseFloat(fo.getAttribute("x") || "0");
  const y = parseFloat(fo.getAttribute("y") || "0");
  const w = parseFloat(fo.getAttribute("width") || "0");
  const h = parseFloat(fo.getAttribute("height") || "0");

  // each visually distinct HTML line becomes one <text> run
  const runs: { text: string; size: number; weight: string; fill: string }[] = [];
  fo.querySelectorAll("div, span").forEach((el) => {
    const node = el as HTMLElement;
    const own = Array.from(node.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? "").join("").trim();
    if (!own) return;
    const cs = getComputedStyle(node);
    runs.push({
      text: own,
      size: parseFloat(cs.fontSize) || 12,
      weight: cs.fontWeight || "400",
      fill: resolveVars(cs.color || "#111", computed),
    });
  });
  if (!runs.length) { fo.remove(); return; }

  // wrap each run to the label box, then centre the block vertically
  const lines: typeof runs = [];
  for (const r of runs) {
    if (textWidth(r.text, r.size, r.weight) <= w) { lines.push(r); continue; }
    let cur = "";
    for (const word of r.text.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && textWidth(next, r.size, r.weight) > Math.max(24, w)) { lines.push({ ...r, text: cur }); cur = word; }
      else cur = next;
    }
    if (cur) lines.push({ ...r, text: cur });
  }

  const lineH = (r: { size: number }) => r.size * 1.25;
  const total = lines.reduce((a, r) => a + lineH(r), 0);
  let cursor = y + Math.max(0, (h - total) / 2);

  const g = document.createElementNS(NS, "g");
  for (const line of lines) {
    const t = document.createElementNS(NS, "text");
    t.setAttribute("x", String(x + w / 2));
    t.setAttribute("y", String(cursor + line.size * 0.92));
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("font-size", String(line.size));
    t.setAttribute("font-weight", line.weight);
    t.setAttribute("fill", line.fill);
    t.setAttribute("font-family", FONT_STACK.replace(/'/g, ""));
    t.textContent = line.text;
    g.appendChild(t);
    cursor += lineH(line);
  }
  fo.replaceWith(g);
}

/** Build a standalone SVG string of the current scene, framed to its content. */
export function buildExportSvg(live: SVGSVGElement, opts: ExportOptions = {}): { svg: string; width: number; height: number } {
  const pad = opts.pad ?? 40;
  const computed = getComputedStyle(document.documentElement);
  const clone = live.cloneNode(true) as SVGSVGElement;

  // (3) drop UI furniture + the pan/zoom camera
  clone.querySelectorAll("[data-noexport]").forEach((n) => n.remove());
  const world = clone.querySelector<SVGGElement>("[data-world]");
  if (world) world.removeAttribute("transform");

  // measure the CONTENT in world space from the live canvas (the clone isn't laid out)
  const liveWorld = live.querySelector<SVGGElement>("[data-world]");
  let box = liveWorld?.getBBox();
  if (!box || !box.width || !box.height) box = { x: 0, y: 0, width: 800, height: 600 } as DOMRect;

  // (1) labels → native text, so the canvas is never tainted
  clone.querySelectorAll("foreignObject").forEach((fo) => inlineForeignText(fo as SVGForeignObjectElement, computed));

  // (2) resolve every remaining var() in paint attributes
  clone.querySelectorAll<SVGElement>("*").forEach((el) => {
    for (const attr of ["fill", "stroke", "color", "stop-color"]) {
      const v = el.getAttribute(attr);
      if (v && v.includes("var(")) el.setAttribute(attr, resolveVars(v, computed));
    }
    if (el.getAttribute("style")?.includes("var(")) el.setAttribute("style", resolveVars(el.getAttribute("style")!, computed));
  });

  const width = Math.ceil(box.width + pad * 2);
  const height = Math.ceil(box.height + pad * 2);
  clone.setAttribute("viewBox", `${box.x - pad} ${box.y - pad} ${width} ${height}`);
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("xmlns", NS);

  const bg = opts.transparent ? "" :
    `<rect x="${box.x - pad}" y="${box.y - pad}" width="${width}" height="${height}" fill="${resolveVars("var(--bg)", computed) || "#f7f7f5"}"/>`;
  const inner = clone.innerHTML.replace(/<defs>[\s\S]*?<\/defs>/, ""); // grid pattern only
  const svg = `<svg xmlns="${NS}" viewBox="${box.x - pad} ${box.y - pad} ${width} ${height}" width="${width}" height="${height}">${bg}${inner}</svg>`;
  return { svg, width, height };
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSvg(live: SVGSVGElement, name: string, opts?: ExportOptions) {
  const { svg } = buildExportSvg(live, opts);
  download(new Blob([svg], { type: "image/svg+xml" }), `${name}.svg`);
}

/** Rasterise the export at `scale`× (capped so a huge map can't blow past canvas limits). */
export async function svgToCanvas(svg: string, width: number, height: number, scale: number): Promise<HTMLCanvasElement> {
  const MAX = 12000;
  const s = Math.min(scale, MAX / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * s);
  canvas.height = Math.round(height * s);
  const ctx = canvas.getContext("2d")!;
  const img = new Image();
  // a data: URL keeps the image same-origin — a blob: URL would taint the canvas
  const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("the SVG could not be rendered — see the console"));
    img.src = url;
  });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function exportPng(live: SVGSVGElement, name: string, scale = 2, opts?: ExportOptions) {
  const { svg, width, height } = buildExportSvg(live, opts);
  const canvas = await svgToCanvas(svg, width, height, scale);
  const blob: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("PNG encoding failed"))), "image/png"));
  download(blob, `${name}@${scale}x.png`);
}

/**
 * Record the animated flow as MP4 (WebM where MP4 isn't supported).
 *
 * >>> The marching-ants arrows are a CSS animation, and a standalone SVG carries no
 * stylesheet — so the dashes would simply freeze. Each frame re-drives the animation in
 * JS by writing the `stroke-dashoffset` the keyframes would have produced, then
 * re-rasterises. Keep this in step with the `phd-flow-anim` keyframes.
 */
export async function exportVideo(live: SVGSVGElement, name: string, opts: ExportOptions & { seconds?: number; fps?: number; scale?: number } = {}) {
  const seconds = opts.seconds ?? 5, fps = opts.fps ?? 25, scale = opts.scale ?? 2;
  const { svg, width, height } = buildExportSvg(live, opts);

  const canvas = document.createElement("canvas");
  const s = Math.min(scale, 3000 / Math.max(width, height));
  canvas.width = Math.round(width * s); canvas.height = Math.round(height * s);
  const ctx = canvas.getContext("2d")!;

  const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
    .find((t) => MediaRecorder.isTypeSupported(t)) || "video/webm";
  const stream = canvas.captureStream(fps);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
  const chunks: BlobPart[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise<Blob>((resolve) => { rec.onstop = () => resolve(new Blob(chunks, { type: mime })); });
  rec.start();

  const frames = seconds * fps;
  for (let i = 0; i < frames; i++) {
    // 16px dash cycle, matching @keyframes phdFlowAnim { to { stroke-dashoffset: -16 } } at .55s
    const offset = -(((i / fps) % 0.55) / 0.55) * 16;
    const frameSvg = svg.replace(/class="phd-flow-anim"/g, `stroke-dasharray="9 7" stroke-dashoffset="${offset.toFixed(2)}"`);
    const img = new Image();
    await new Promise<void>((res) => { img.onload = () => res(); img.onerror = () => res(); img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(frameSvg); });
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    await new Promise((r) => setTimeout(r, 1000 / fps));
  }
  rec.stop();
  const blob = await done;
  download(blob, `${name}.${mime.includes("mp4") ? "mp4" : "webm"}`);
}
