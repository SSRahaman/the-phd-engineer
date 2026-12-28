import { fail, person, readJson, withBody } from "@/lib/api";
import { fromOurPages } from "@/lib/auth/http";
import { githubStatuses } from "@/lib/githubHealth";

const answer = (statuses: Awaited<ReturnType<typeof githubStatuses>>) =>
  Response.json({ statuses }, { headers: { "Cache-Control": "private, no-store" } });

export async function GET(req: Request) {
  const actor = await person(req, "admin");
  if (actor instanceof Response) return actor;
  return answer(await githubStatuses());
}

export async function POST(req: Request) {
  const actor = await person(req, "admin");
  if (actor instanceof Response) return actor;
  if (!fromOurPages(req)) return fail("Cross-site request refused.", 403);
  return withBody(async () => {
    const body = await readJson<{ id?: unknown }>(req, { id: 1 }, 512);
    if (typeof body?.id !== "string" || !/^[\w-]{1,128}$/.test(body.id)) return fail("Choose a saved GitHub account.");
    const statuses = await githubStatuses(body.id);
    return statuses.length ? answer(statuses) : fail("Saved GitHub account not found.", 404);
  });
}
