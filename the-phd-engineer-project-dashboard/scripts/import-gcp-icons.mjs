#!/usr/bin/env node
/**
 * Import the official Google Cloud product SVG icons into the icon catalog.
 *
 * Sources (user-provided, on this machine):
 *   ~/Desktop/book reveled/google-cloud-legacy-icons/<product>/<product>.svg   (216 legacy 24px icons)
 *   ~/Desktop/book reveled/Unique Icons/<Product>/SVG/<Name>-512-color*.svg     (19 current "unique" icons)
 *
 * It writes ONE generated module — src/lib/icons/gcpIcons.ts — holding every icon as
 * an inline SVG body + its display name + a stable code. Claude picks an icon BY CODE
 * (e.g. "gcp:cloud_run"), so the model needs no filesystem access and the app needs no
 * upload step; the whole catalog ships with the build.
 *
 * >>> WHY the fills are inlined: these SVGs colour their shapes through a <style>
 * block (`.cls-1{fill:#669df6}`). Our sanitizer STRIPS <style> (it can carry
 * script-ish payloads), which would render every icon blank. So we parse the class →
 * fill/stroke rules and write them onto the elements as presentation attributes, then
 * drop the <style>. Colour is preserved with no stylesheet, and nothing executable
 * survives. Re-run this script if the source folders change.
 *
 * Usage: node scripts/import-gcp-icons.mjs
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";

const ROOT = join(homedir(), "Desktop", "book reveled");
const LEGACY_DIR = join(ROOT, "google-cloud-legacy-icons");
const UNIQUE_DIR = join(ROOT, "Unique Icons");
const OUT = join(process.cwd(), "src", "lib", "icons", "gcpIcons.ts");

/** "cloud_run" | "Cloud Run" → "Cloud Run" (a human product name). */
function titleFromSlug(slug) {
  const special = {
    api: "API", ai: "AI", gke: "GKE", gpu: "GPU", tpu: "TPU", sql: "SQL", vpc: "VPC",
    cdn: "CDN", dns: "DNS", iam: "IAM", ip: "IP", os: "OS", vm: "VM", ml: "ML",
    iot: "IoT", nat: "NAT", vpn: "VPN", sdk: "SDK", ide: "IDE", hpc: "HPC", db: "DB",
    id: "ID", cd: "CD", ci: "CI", ar: "AR", vr: "VR", tv: "TV",
  };
  return slug
    .replace(/[-_]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => special[w.toLowerCase()] ?? (w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

/**
 * Parse a `<style>` block's simple `.class{prop:value}` rules, then write those
 * paint properties onto every element carrying the class as real attributes.
 * Only paint-ish properties are copied — nothing that could smuggle behaviour.
 */
const PAINT = new Set(["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "opacity", "fill-opacity", "stroke-opacity", "fill-rule", "clip-rule", "stroke-miterlimit", "stroke-dasharray"]);

function inlineStyleClasses(svg) {
  const rules = new Map(); // class name → "fill:#abc;stroke:none"
  for (const m of svg.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    const css = m[1];
    // ".a, .b { fill: #fff; }" — selectors may be grouped
    for (const r of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = r[1].split(",").map((s) => s.trim());
      const decls = r[2].split(";").map((d) => d.trim()).filter(Boolean)
        .map((d) => { const i = d.indexOf(":"); return [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()]; })
        .filter(([p, v]) => PAINT.has(p) && !/url\(|expression|javascript:/i.test(v));
      if (!decls.length) continue;
      for (const sel of selectors) {
        const cm = /^\.([A-Za-z0-9_-]+)$/.exec(sel);
        if (!cm) continue;
        const prev = rules.get(cm[1]) ?? [];
        rules.set(cm[1], [...prev, ...decls]);
      }
    }
  }
  if (!rules.size) return svg;
  // write the class's paint props onto each element that uses it (existing explicit
  // attributes win — they're more specific than the class in our simple sheets)
  return svg.replace(/<([a-zA-Z][\w:-]*)\b([^>]*?)(\/?)>/g, (whole, tag, attrs, selfClose) => {
    const cls = /class\s*=\s*"([^"]*)"|class\s*=\s*'([^']*)'/.exec(attrs);
    if (!cls) return whole;
    const names = (cls[1] ?? cls[2] ?? "").split(/\s+/).filter(Boolean);
    const add = [];
    for (const nme of names) for (const [prop, val] of rules.get(nme) ?? []) {
      if (new RegExp(`\\b${prop}\\s*=`, "i").test(attrs)) continue; // don't override an explicit attr
      if (add.some(([p]) => p === prop)) continue;
      add.push([prop, val]);
    }
    if (!add.length) return whole;
    return `<${tag}${attrs} ${add.map(([p, v]) => `${p}="${v}"`).join(" ")}${selfClose ? "/" : ""}>`;
  });
}

/** Strip anything executable + the (now-inlined) <style>, and drop the XML prolog.
 *  `class` attributes are dropped too — their rules are already inlined, so keeping
 *  them would only invite collisions with the host page's CSS. Inline `style="..."`
 *  is converted to attributes for the paint props we allow (some sources put the
 *  fill there rather than in a class). */
function scrub(svg) {
  let s = svg.replace(/<\?xml[\s\S]*?\?>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<(script|foreignObject|iframe|object|embed|style)[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<(script|foreignObject|iframe|object|embed|style)\b[^>]*\/?>/gi, "");
  s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  s = s.replace(/(href|xlink:href)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]*)/gi, "");
  // inline style="fill:#abc" → fill="#abc" (keep url(#clip) refs, they're local defs)
  s = s.replace(/\sstyle\s*=\s*"([^"]*)"/gi, (_m, css) => {
    const attrs = css.split(";").map((d) => d.trim()).filter(Boolean)
      .map((d) => { const i = d.indexOf(":"); return [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()]; })
      .filter(([p, v]) => (PAINT.has(p) || p === "clip-path") && !/expression|javascript:/i.test(v))
      .map(([p, v]) => `${p}="${v}"`);
    return attrs.length ? " " + attrs.join(" ") : "";
  });
  s = s.replace(/\sclass\s*=\s*("[^"]*"|'[^']*')/gi, ""); // rules already inlined
  return s.trim();
}

/** Pull the viewBox + inner markup out of an <svg> document. */
function parseSvg(raw) {
  const open = /<svg\b([^>]*)>/i.exec(raw);
  if (!open) return null;
  const attrs = open[1];
  const vbm = /viewBox\s*=\s*"([^"]+)"|viewBox\s*=\s*'([^']+)'/i.exec(attrs);
  let viewBox = vbm ? (vbm[1] ?? vbm[2]) : null;
  if (!viewBox) {
    const w = /\bwidth\s*=\s*"([\d.]+)/i.exec(attrs), h = /\bheight\s*=\s*"([\d.]+)/i.exec(attrs);
    viewBox = w && h ? `0 0 ${w[1]} ${h[1]}` : "0 0 24 24";
  }
  const inner = raw.slice(open.index + open[0].length, raw.lastIndexOf("</svg>"));
  return { viewBox, inner: inner.trim() };
}

function loadIcon(file) {
  const parsed = parseSvg(scrub(inlineStyleClasses(readFileSync(file, "utf8"))));
  if (!parsed || !parsed.inner) return null;
  return parsed;
}

const icons = [];
const seen = new Set();

// ── 1. the current "Unique" product icons (higher quality → they win a code clash) ──
if (existsSync(UNIQUE_DIR)) {
  for (const dir of readdirSync(UNIQUE_DIR).sort()) {
    const svgDir = join(UNIQUE_DIR, dir, "SVG");
    if (!existsSync(svgDir) || !statSync(svgDir).isDirectory()) continue;
    const file = readdirSync(svgDir).find((f) => f.toLowerCase().endsWith(".svg"));
    if (!file) continue;
    const parsed = loadIcon(join(svgDir, file));
    if (!parsed) continue;
    const code = "gcp:" + dir.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (seen.has(code)) continue;
    seen.add(code);
    icons.push({ code, name: titleFromSlug(dir), set: "unique", src: `Unique Icons/${dir}/SVG/${file}`, ...parsed });
  }
}

// ── 2. the legacy product icon set ──
// A product must appear ONCE. The two sets spell some names differently
// ("vertexai" vs "vertex_ai"), so compare on a squashed key (letters+digits only)
// as well as the exact code — the Unique (current) artwork always wins.
const squash = (c) => c.replace(/[^a-z0-9]/g, "");
const seenSquashed = new Set([...seen].map(squash));
if (existsSync(LEGACY_DIR)) {
  for (const dir of readdirSync(LEGACY_DIR).sort()) {
    const file = join(LEGACY_DIR, dir, `${dir}.svg`);
    if (!existsSync(file)) continue;
    const parsed = loadIcon(file);
    if (!parsed) continue;
    const code = "gcp:" + dir.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (seen.has(code) || seenSquashed.has(squash(code))) continue; // the Unique icon already covers this product
    seen.add(code); seenSquashed.add(squash(code));
    icons.push({ code, name: titleFromSlug(dir), set: "legacy", src: `google-cloud-legacy-icons/${dir}/${dir}.svg`, ...parsed });
  }
}

icons.sort((a, b) => a.name.localeCompare(b.name));

const body = `/* AUTO-GENERATED by scripts/import-gcp-icons.mjs — do not edit by hand.
 *
 * The official Google Cloud product icon set, inlined as sanitized SVG bodies so the
 * whole catalog ships with the build (no uploads, no network, no filesystem access).
 * A product is picked BY CODE (e.g. "gcp:cloud_run") — in the icon picker, in a note's
 * or doc's markup (/api/gcp-icons/{code}) and in the cloud-resources notes.
 * Call phd_resources (or GET /api/resources) for the full list with names.
 *
 * Colour note: the sources paint via a <style> sheet; the importer inlines those class
 * fills as presentation attributes and drops the <style>, so the icons keep their real
 * Google colours while staying free of anything executable.
 *
 * ${icons.length} icons — ${icons.filter((i) => i.set === "unique").length} current "unique" + ${icons.filter((i) => i.set === "legacy").length} legacy.
 */

export interface GcpIcon {
  /** stable code Claude/users reference, e.g. "gcp:cloud_run" */
  code: string;
  /** human product name, e.g. "Cloud Run" */
  name: string;
  /** which Google set it came from */
  set: "unique" | "legacy";
  /** source file this was generated from (relative to ~/Desktop/book reveled) */
  src: string;
  viewBox: string;
  /** inner SVG markup (already sanitized) */
  body: string;
}

export const GCP_ICONS: GcpIcon[] = ${JSON.stringify(icons.map((i) => ({ code: i.code, name: i.name, set: i.set, src: i.src, viewBox: i.viewBox, body: i.inner })), null, 0)};

/** code → icon, for O(1) lookup when serving or rendering one icon. */
export const GCP_ICON_BY_CODE: Map<string, GcpIcon> = new Map(GCP_ICONS.map((i) => [i.code, i]));
export const GCP_ICON_CODES: Set<string> = new Set(GCP_ICONS.map((i) => i.code));
`;

writeFileSync(OUT, body);
console.log(`wrote ${OUT}`);
console.log(`  ${icons.length} icons (${icons.filter((i) => i.set === "unique").length} unique, ${icons.filter((i) => i.set === "legacy").length} legacy)`);
console.log(`  sample codes: ${icons.slice(0, 6).map((i) => i.code).join(", ")}`);

/* ── also publish the catalog as a MARKDOWN reference in the skill ────────────────
   >>> WHY: Claude should be able to pick the right product icon by NAME/CODE without
   calling the app (or before it is running). The ids are derived from Google's own
   product folder names and ship INSIDE the package, so they are IDENTICAL on every
   install — a note authored on one machine renders the same on another. */
const SKILL_REF = join(process.cwd(), "..", "the-phd-engineer", "references", "gcp-icons.md");
const rows = icons.map((i, n) => `| ${n + 1} | \`${i.code}\` | ${i.name} | ${i.set} |`).join("\n");
const md = `# Google Cloud product icons — the catalog

Google's OFFICIAL product artwork, bundled with the dashboard. A product is named by
its code everywhere — in the cloud-resources notes (\`phd_resource_doc\`) and as an
icon in a note or doc:

\`\`\`markdown
![Cloud Run](/api/gcp-icons/gcp:cloud_run) **Cloud Run**
\`\`\`

**The code is the identity.** Codes + names are generated from Google's own product
names and ship inside the package, so they are **the same on every install** — a note
written on one machine renders identically on another. An owner may replace an icon's
ARTWORK (if Google rebrands) and every existing use updates automatically; the code
and name never change, and icons cannot be renamed.

Also available live: \`phd_resources\` (MCP) or \`GET /api/resources\`.

${icons.length} icons — ${icons.filter((i) => i.set === "unique").length} current ("unique" set, the modern multi-colour marks) + ${icons.filter((i) => i.set === "legacy").length} legacy.
Prefer a \`unique\`-set icon when both exist for a product.

| # | code (id) | product name | set |
|---|-----------|--------------|-----|
${rows}
`;
try { writeFileSync(SKILL_REF, md); console.log(`wrote ${SKILL_REF}`); }
catch (e) { console.warn(`(skipped skill reference: ${e.message})`); }
