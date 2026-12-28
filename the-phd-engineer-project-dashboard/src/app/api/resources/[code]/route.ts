import { getDoc, saveDoc, resolveName, docTemplate, removeCustom, isValidCode, safeCode } from "@/lib/resources";
import { GCP_ICON_BY_CODE } from "@/lib/icons/gcpIcons";
import { json, fail, guard, readJson, actorOf, savedSince, notText, withBody, tooLong } from "@/lib/api";
import { tell } from "@/lib/live";

type Ctx = { params: Promise<{ code: string }> };

/**
 * One product's use-case notes — what it is in plain language, when to use it, and
 * when NOT to. `?format=md` returns the raw markdown (what Claude reads).
 * A product with no notes yet comes back with a starter template rather than blank,
 * so the writer is answering questions instead of facing an empty page.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { code: raw } = await ctx.params;
  const code = safeCode(raw);
  const name = await resolveName(code);
  if (!name) return fail("unknown product code", 404);

  const stored = await getDoc(code);
  const markdown = stored ?? docTemplate(name);
  if (new URL(req.url).searchParams.get("format") === "md") {
    return new Response(markdown, { headers: { "content-type": "text/markdown; charset=utf-8" } });
  }
  return json({ code, name, markdown, hasDoc: stored !== null, builtin: GCP_ICON_BY_CODE.has(code) });
}

/**
 * Save the notes. Body: { markdown, was? }. An empty body clears them. `was` is the text the edit began from: 409,
 * and nothing saved, when somebody saved another one since.
 */
export const PUT = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { code: raw } = await ctx.params;
  const code = safeCode(raw);
  if (!isValidCode(code)) return fail("bad product code");
  const name = await resolveName(code);
  if (!name) return fail("unknown product code", 404);

  const b = await readJson<{ markdown?: string; was?: string }>(req, { markdown: 1, was: 1 });
  const wrong = notText(b, "markdown", "was"); if (wrong) return wrong;      // a `was` that is no text passed for none
  if (typeof b.markdown !== "string") return fail("markdown is required");
  const long = tooLong("The text", b.markdown, 200_000); if (long) return long;
  if (b.was !== undefined && savedSince(b.was, (await getDoc(code)) ?? docTemplate(name), b.markdown)) return fail("These notes have changed. Keep your text and open the latest version.", 409);
  await saveDoc(code, b.markdown);
  tell({ by: actorOf(req), text: `${b.markdown.trim() ? "updated" : "cleared"} use-case notes for "${name}"`, area: "settings" });
  // What GET answers from now on: the next edit begins from it.
  return json({ code, name, saved: true, markdown: b.markdown.trim() ? b.markdown : docTemplate(name) });
}

/** Remove a user-added product (built-in catalog entries can't be deleted). */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { code: raw } = await ctx.params;
  const code = safeCode(raw);
  if (GCP_ICON_BY_CODE.has(code)) return fail("built-in products can't be removed — clear their notes instead");
  // Its notes go after its name. When the first try broke between the two, the next one takes them away.
  if (!(await resolveName(code)) && (await getDoc(code)) === null) return fail("This was deleted already. Load the page again.", 404);
  await removeCustom(code);
  return json({ code, removed: true });
}
