import { getObjectStore } from "@/lib/store";
import { GCP_ICON_CODES } from "@/lib/icons/gcpIcons";
import { MAX_SVG_BYTES, SVG_TOO_LARGE, sanitizeSvg } from "@/lib/sanitize";
import { json, fail, guard, wrongQuery } from "@/lib/api";

/**
 * Which Google Cloud product icons have had their ARTWORK replaced by the owner.
 *
 * >>> WHY overrides exist: Google rebrands products. The catalog CODE and NAME are the
 * identity and must never change (a note, a doc or a product's use-case notes refer to
 * `gcp:cloud_run` forever, on every install). Only the picture is swappable — upload
 * new art for a code and every existing use re-renders with it, no re-linking. Users
 * cannot rename an icon or invent new codes: an override must name a code that already
 * exists in the generated catalog.
 *
 * Stored on the ObjectStore under `gcp-icons/{code}.svg` — no DB row needed, since the
 * code IS the key.
 */
const KEY = (code: string) => `gcp-icons/${code.replace(/[^a-z0-9:_-]/gi, "")}.svg`;

/** GET → { codes: [...] } — the codes that currently have custom artwork. */
export async function GET() {
  const store = getObjectStore();
  const codes: string[] = [];
  // The store has no prefix-list, so probe the catalog. It's a small, cached read
  // (one HEAD-ish get per code) and only runs when a page first renders an icon.
  await Promise.all([...GCP_ICON_CODES].map(async (code) => {
    const buf = await store.get(KEY(code)).catch(() => null);
    if (buf) codes.push(code);
  }));
  return json({ codes });
}

/**
 * POST ?code=gcp:cloud_run — replace one icon's artwork. Raw body = the SVG bytes.
 * >>> RESTRICTION: the code must already exist in the catalog (no renaming, no new
 * products), and the SVG is sanitized before storage.
 */
export async function POST(req: Request) {
  const denied = await guard(req) ?? wrongQuery(req, "code"); if (denied) return denied;
  const code = new URL(req.url).searchParams.get("code") || "";
  if (!GCP_ICON_CODES.has(code)) return fail("There is no icon with this code. An icon can get other artwork, and no new code. Nothing was saved.");
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("The file is empty.");
  if (buf.length > MAX_SVG_BYTES) return fail(SVG_TOO_LARGE, 413);
  const svg = sanitizeSvg(buf.toString("utf8"));
  if (!/<svg[\s>]/i.test(svg)) return fail("only SVG artwork is accepted here");
  await getObjectStore().put(KEY(code), svg, "image/svg+xml");
  return json({ code, replaced: true }, 201);
}

/** DELETE ?code=… — drop the override and fall back to Google's shipped artwork. */
export async function DELETE(req: Request) {
  const denied = await guard(req) ?? wrongQuery(req, "code"); if (denied) return denied;
  const code = new URL(req.url).searchParams.get("code") || "";
  if (!GCP_ICON_CODES.has(code)) return fail("unknown icon code");
  await getObjectStore().delete(KEY(code));
  return json({ code, restored: true });
}
