import { BodyError, fail, json, person, readJson } from "@/lib/api";
import { publish } from "@/lib/live";
import { attempts, countAttempt, tooMany } from "@/lib/auth/audit";
import { decideDevice } from "@/lib/auth/oauthServer";

/** Approve or decline a `phd login` request. The CLI's next poll gets its token (or the refusal). */
const WINDOW = 15 * 60;

export async function POST(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const key = `devcode:${p.userId ?? "local"}`;
  if ((await attempts(key, WINDOW)) >= 10) return tooMany(WINDOW);
  try {
    const body = await readJson<{ user_code?: unknown; approve?: unknown; name?: unknown }>(req);
    const ok = await decideDevice(typeof body.user_code === "string" ? body.user_code : "", p, body.approve === true, body.name);
    if (!ok) { await countAttempt(key, WINDOW); return fail("That code is not waiting for approval. Check it, or run `phd login` again.", 404); }
    publish({ area: "access", action: "create", projectId: null, entityId: null, by: p.name });
    return json({ ok: true, approved: body.approve === true });
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
