import { caller, fail, json } from "@/lib/api";
import { getSession } from "@/lib/claude/sessions";
import { listTurns } from "@/lib/claude/sync";

/** Turns in order. `?after=<seq>` pages forward (a live view asks for what came after the last turn it has). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const session = await getSession(id);
  if (!session) return fail("no such session", 404);
  const q = new URL(req.url).searchParams;
  const after = q.get("after") === null ? -1 : Number(q.get("after"));
  const turns = await listTurns(id, Number.isFinite(after) ? after : -1, Number(q.get("limit")) || 200);
  return json({ turns, turnCount: session.turnCount, status: session.status });
}
