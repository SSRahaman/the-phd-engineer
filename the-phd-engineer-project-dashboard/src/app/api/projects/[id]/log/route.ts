import { getStore } from "@/lib/store";
import { tell } from "@/lib/live";
import { json, fail, guard, personOf, projectGone, readJson, notText, withBody, tooLong } from "@/lib/api";
import { readPrincipal } from "@/lib/auth/principal";
import { withNames } from "@/lib/whoDidIt";
import { cut } from "@/lib/search/text";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's AI/human working log (newest first). `person` names who asked when that is not the reader. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await withNames(readPrincipal(req), await (await getStore()).listLog(id), (e) => [e.actor, e.createdAt]));
}

/*
 * >>> RULE: keep the actor CANONICAL. The log view decides which side of the conversation
 * a bubble sits on from this one field, and it recognises exactly two kinds: Claude and
 * a person. Any assistant synonym ("claude", "assistant", "bot") collapses to "ai" here so
 * the stored value never drifts — a second word for "Claude" would render Claude's own
 * entries as if a human wrote them. A real person's name (or "you") is passed through.
 */
const canonicalActor = (a?: string) => {
  const v = a?.trim() || "ai";
  return /^(ai|claude|assistant|bot)$/i.test(v) ? "ai" : v;
};

/**
 * Append a working-log entry. Body: { action, actor?, sessionId? }.
 * The AI logs every small change it makes AND stamps its Claude `sessionId`, so
 * a later session can trace what a past one did and resume the context.
 */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ action?: string; actor?: string; sessionId?: string }>(req, { action: 1, actor: 1, sessionId: 1 });
  const wrong = notText(b, "action", "actor", "sessionId"); if (wrong) return wrong;
  if (!b.action?.trim()) return fail("action is required");
  const actor = canonicalActor(b.actor);
  const sessionId = b.sessionId?.trim() || null;
  const long = tooLong("The entry", b.action, 20_000) ?? tooLong("The name of the actor", actor, 80) ?? tooLong("The session id", sessionId, 120); if (long) return long;
  const entry = await (await getStore()).addLog({ projectId: id, actor, personId: personOf(req), action: b.action, sessionId });
  tell({ by: actor, text: cut(b.action, 200), area: "log", projectId: id });
  return json(entry, 201);
}
