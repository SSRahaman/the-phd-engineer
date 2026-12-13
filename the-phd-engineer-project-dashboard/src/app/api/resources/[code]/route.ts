import { getDoc, saveDoc, resolveName, docTemplate, removeCustom, isValidCode, safeCode } from "@/lib/resources";
import { GCP_ICON_BY_CODE } from "@/lib/icons/gcpIcons";
import { json, fail, guard, readJson } from "@/lib/api";
import { recordActivity } from "@/lib/activity";

type Ctx = { params: Promise<{ code: string }> };

/**
 * One product's use-case notes — what it is in plain language, when to use it, and
 * when NOT to. `?format=md` returns the raw markdown (what Claude reads).
 * A product with no notes yet comes back with a starter template rather than blank,
 * so the writer is answering questions instead of facing an empty page.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { code: raw } = await ctx.params;
  const code = safeCode(decodeURIComponent(raw));
  const name = await resolveName(code);
  if (!name) return fail("unknown product code", 404);

  const stored = await getDoc(code);
  const markdown = stored ?? docTemplate(name);
  if (new URL(req.url).searchParams.get("format") === "md") {
    return new Response(markdown, { headers: { "content-type": "text/markdown; charset=utf-8" } });
  }
  return json({ code, name, markdown, hasDoc: stored !== null, builtin: GCP_ICON_BY_CODE.has(code) });
}

/** Save the notes. Body: { markdown }. An empty body clears them. */
export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { code: raw } = await ctx.params;
  const code = safeCode(decodeURIComponent(raw));
  if (!isValidCode(code)) return fail("bad product code");
  const name = await resolveName(code);
  if (!name) return fail("unknown product code", 404);

  const b = await readJson<{ markdown?: string }>(req);
  if (typeof b.markdown !== "string") return fail("markdown is required");
  await saveDoc(code, b.markdown);
  recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: `${b.markdown.trim() ? "updated" : "cleared"} use-case notes for "${name}"`, kind: "resource" });
  return json({ code, name, saved: true });
}

/** Remove a user-added product (built-in catalog entries can't be deleted). */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { code: raw } = await ctx.params;
  const code = safeCode(decodeURIComponent(raw));
  if (GCP_ICON_BY_CODE.has(code)) return fail("built-in products can't be removed — clear their notes instead");
  await removeCustom(code);
  return json({ code, removed: true });
}
