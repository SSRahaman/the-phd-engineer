import { json, fail, guard, person } from "@/lib/api";
import { projectServices } from "@/lib/services";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The services of one product, a row each (lib/services.ts): the projects of this project's group, or with `?of=apps` the
 * apps of its bench. `canChoose` says whether this caller may choose the accounts (`PUT ../git/account`).
 */
export async function GET(req: Request, ctx: Ctx) {
  const denied = await guard(req, "read"); if (denied) return denied;
  const { id } = await ctx.params;
  const services = await projectServices(id, new URL(req.url).searchParams.get("of"));
  return services ? json({ ...services, canChoose: !((await person(req, "admin")) instanceof Response) }) : fail("project not found", 404);
}
