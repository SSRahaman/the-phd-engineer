import { getStore } from "@/lib/store";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's AI/human working log (newest first). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listLog(id));
}

/**
 * Append a working-log entry. Body: { action, actor?, sessionId? }.
 * The AI logs every small change it makes AND stamps its Claude `sessionId`, so
 * a later session can trace what a past one did and resume the context.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ action?: string; actor?: string; sessionId?: string }>(req);
  if (!b.action) return fail("action is required");
  const actor = (b.actor || "ai").slice(0, 80);
  const sessionId = b.sessionId ? String(b.sessionId).slice(0, 120) : null;
  const entry = await (await getStore()).addLog({ projectId: id, actor, action: b.action, sessionId });
  recordActivity({ actor, action: b.action.slice(0, 200), kind: "log", projectId: id });
  return json(entry, 201);
}
