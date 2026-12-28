import { json, fail, guard } from "@/lib/api";
import { projectContents } from "@/lib/projectContents";

type Ctx = { params: Promise<{ id: string }> };

/** How much is in a project, and which computers have it linked (lib/projectContents.ts). It counts and lists nothing. */
export async function GET(req: Request, ctx: Ctx) {
  const denied = await guard(req, "read"); if (denied) return denied;
  const { id } = await ctx.params;
  const contents = await projectContents(id);
  return contents ? json(contents) : fail("project not found", 404);
}
