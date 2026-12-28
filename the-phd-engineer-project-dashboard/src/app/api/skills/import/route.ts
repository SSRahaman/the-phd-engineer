import { caller, json, readBytes, wrongQuery } from "@/lib/api";
import { SKILL_LIMITS } from "@/lib/skills/contract";
import { skillRoute, whoFor } from "@/lib/skills/http";
import { importZip } from "@/lib/skills/ingest";

/**
 * POST /api/skills/import?name=&note= — a whole skill as one .zip (raw body, ≤ 32 MB).
 * With no ?name= the name is the one in SKILL.md's front matter.
 */
export async function POST(req: Request) {
  return skillRoute(async () => {
    const p = await caller(req, "write");
    if (p instanceof Response) return p;
    const q = new URL(req.url).searchParams, strange = wrongQuery(req, "name", "note", "ai"); if (strange) return strange;
    const bytes = await readBytes(req, SKILL_LIMITS.zipBytes);
    return json(await importZip({ bytes, name: q.get("name"), note: q.get("note") ?? undefined, who: whoFor(p, req) }));
  });
}
