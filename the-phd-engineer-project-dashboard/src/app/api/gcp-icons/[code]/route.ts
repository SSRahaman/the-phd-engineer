import { getObjectStore } from "@/lib/store";
import { GCP_ICON_BY_CODE } from "@/lib/icons/gcpIcons";
import { fail } from "@/lib/api";

type Ctx = { params: Promise<{ code: string }> };

/**
 * Serve a Google Cloud product icon by CODE — the owner's replacement artwork if one
 * was uploaded, else the artwork shipped with the app. One URL per code means every
 * use of an icon updates the moment its artwork is replaced.
 *
 * >>> RESTRICTION: the code must exist in the generated catalog (so this can only ever
 * address a known icon), uploaded SVG was sanitized on the way in, and it is served
 * with a strict sandbox CSP + nosniff so it can never execute in the page context.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { code } = await ctx.params;
  const icon = GCP_ICON_BY_CODE.get(decodeURIComponent(code));
  if (!icon) return fail("unknown icon code", 404);

  const headers: Record<string, string> = {
    "content-type": "image/svg+xml",
    "cache-control": "private, max-age=60",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "x-content-type-options": "nosniff",
  };
  const custom = await getObjectStore().get(`gcp-icons/${icon.code.replace(/[^a-z0-9:_-]/gi, "")}.svg`).catch(() => null);
  if (custom) return new Response(new Uint8Array(custom), { headers });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${icon.viewBox}">${icon.body}</svg>`;
  return new Response(svg, { headers });
}
