import { caller, json, readJson } from "@/lib/api";
import { ownerCaller, skillRoute, viewerFor, whoOf } from "@/lib/skills/http";
import { listSkills, setSkillAutoSync } from "@/lib/skills/service";

/**
 * GET /api/skills?q=&tag=&state= — the skills library. `state`: pending | published | deleted (deleted: only for a person who may publish).
 * A caller with read permission sees published skills only; one who may write also sees what is waiting.
 */
export async function GET(req: Request) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const q = new URL(req.url).searchParams;
    return json(await listSkills({ q: q.get("q") ?? undefined, tag: q.get("tag") ?? undefined, state: q.get("state") ?? undefined }, viewerFor(p, req)));
  });
}

export async function PATCH(req: Request) {
  return skillRoute(async () => {
    const p = await ownerCaller(req);
    if (p instanceof Response) return p;
    const body = await readJson<{ names?: unknown; autoInstall?: unknown }>(req, { names: 1, autoInstall: 1 });
    return json(await setSkillAutoSync(body?.names, body?.autoInstall, whoOf(p)));
  });
}
