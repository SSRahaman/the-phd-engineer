import { caller, fail } from "@/lib/api";
import { getStore } from "@/lib/store";
import { docsFor, documentationZip, withText } from "@/lib/docs/download";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const query = new URL(req.url).searchParams;
  const kind = query.get("kind") || "all";
  if (kind !== "all" && kind !== "dev" && kind !== "user") return fail("Unknown documentation audience");
  if (!await (await getStore()).getProjectInfo(id)) return fail("Project not found", 404);
  return documentationZip(await withText(await docsFor(id, query.get("app") || null, kind, query.get("page"))));
}
