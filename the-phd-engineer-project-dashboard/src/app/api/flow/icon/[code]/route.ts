import { FLOW_ICON_CODES } from "@/lib/flow/iconKeys";
import { PRIMITIVE_SVG } from "@/lib/flow/primitiveSvg";
import { fail } from "@/lib/api";

type Ctx = { params: Promise<{ code: string }> };

/**
 * Serve a vendor-neutral architecture primitive (server, database, queue…) as a
 * standalone SVG, so an icon inserted into a note or a markdown doc renders the same
 * way the mind-map draws it — from a URL, with no client-side icon library needed.
 *
 * >>> RESTRICTION: only codes in the catalog resolve, and the path is drawn from our
 * own generated table (never from the request), so this can't address anything else.
 * Served with a strict sandbox CSP + nosniff, like every other SVG the app serves.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { code: raw } = await ctx.params;
  const code = decodeURIComponent(raw).toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!FLOW_ICON_CODES.has(code)) return fail("unknown icon code", 404);
  const path = PRIMITIVE_SVG[code] ?? PRIMITIVE_SVG.box;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" color="#334155">${path}</svg>`;
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml",
      "cache-control": "public, max-age=86400",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}
