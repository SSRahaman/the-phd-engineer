import { buildBriefing } from "@/lib/briefing";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * THE MISSION for a project — SOP + connected project paths + §1/§3, composed live.
 *
 * `?app=` scopes it to one app of a Frappe bench. `?format=md` returns the paste-ready markdown.
 *
 * >>> This is the same payload a card move or a task fetch hands back, so an AI that wants it
 * up-front and one that just picked work up are looking at exactly the same instructions.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const app = url.searchParams.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const b = await buildBriefing(id, app);
  if (!b) return fail("project not found", 404);
  if (url.searchParams.get("format") === "md") {
    return new Response(b.markdown, { headers: { "content-type": "text/markdown; charset=utf-8" } });
  }
  return json(b);
}
