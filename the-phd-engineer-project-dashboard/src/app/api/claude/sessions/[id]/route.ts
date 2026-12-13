import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Mark a `.claude` session for your own reference. Body: `{ name }` (`""` clears it) and/or
 * `{ starred }`. The two are independent — a session can be starred without ever being named.
 *
 * >>> The marks are stored in THIS app's database, keyed by the session's uuid. Nothing is
 * written into the `.claude` folder: `lib/claudeScan` is read-only by restriction, Claude Code
 * owns those files, and a transcript is an append-only record of what happened — a label or a
 * star the person added for their own navigation does not belong inside it.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  // A session id is the transcript's filename minus .jsonl — a uuid. Anything else is a typo
  // or an attempt to key the table by something it doesn't identify.
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(id)) return fail("invalid session id", 400);
  const b = await readJson<{ name?: string; starred?: boolean }>(req);
  if (b.name === undefined && b.starred === undefined) return fail("pass a name (\"\" clears it) or starred");
  const store = await getStore();
  let mark = null;
  if (b.name !== undefined) mark = await store.setClaudeSessionName(id, b.name.slice(0, 120));
  if (b.starred !== undefined) mark = await store.setClaudeSessionStar(id, !!b.starred);
  return json({ sessionId: id, name: mark?.name ?? null, starred: !!mark?.starred });
}
