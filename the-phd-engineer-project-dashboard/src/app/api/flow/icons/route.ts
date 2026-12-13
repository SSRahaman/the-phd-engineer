import { FLOW_ICONS_META } from "@/lib/flow/iconKeys";
import { GCP_ICONS } from "@/lib/flow/gcpIcons";
import { json } from "@/lib/api";

/**
 * The mind-map / diagram icon catalog — what Claude reads to know which icons exist
 * and the exact code-name for each, so it can pick one deliberately:
 *   · primitives  → {kind:"icon", builtin:"server"}      (vendor-neutral glyphs)
 *   · GCP products → {kind:"icon", gcp:"gcp:cloud_run"}  (Google's real artwork)
 *
 * >>> The codes are generated from Google's own product names and ship inside the
 * package, so they are IDENTICAL on every install — a mind-map drawn on one machine
 * renders the same on another. The SVG bodies are deliberately NOT returned (they'd
 * be ~350 KB of markup the model can't use); ask for `?format=list` for a compact
 * "code — name" text listing. Read-only.
 */
export function GET(req: Request) {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  const match = (code: string, name: string) => !q || name.toLowerCase().includes(q) || code.includes(q);

  const primitives = FLOW_ICONS_META.filter((i) => match(i.code, i.label));
  const gcp = GCP_ICONS.filter((g) => match(g.code, g.name)).map((g) => ({ code: g.code, name: g.name, set: g.set }));

  if (url.searchParams.get("format") === "list") {
    const lines = [
      `# architecture primitives (use as {kind:"icon", builtin:"<code>"})`,
      ...primitives.map((i) => `${i.code} — ${i.label}`),
      "",
      `# Google Cloud products (use as {kind:"icon", gcp:"<code>"}) — prefer set=unique when both exist`,
      ...gcp.map((g) => `${g.code} — ${g.name}${g.set === "unique" ? " *" : ""}`),
    ].join("\n");
    return new Response(lines, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return json({ primitives, gcp, counts: { primitives: primitives.length, gcp: gcp.length } });
}
