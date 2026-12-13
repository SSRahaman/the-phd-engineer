import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { getSession } from "@/lib/claude/sessions";
import { forgetSession, lastTurns } from "@/lib/claude/sync";

type Ctx = { params: Promise<{ id: string }> };

/** One session with its most recent turns (`?turns=` how many, default 30). */
export async function GET(req: Request, ctx: Ctx) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const session = await getSession(id);
  if (!session) return fail("no such session", 404);
  const store = await getStore();
  const mark = (await store.listClaudeSessionMarks()).find((m) => m.sessionId === id);
  const project = session.projectId ? await store.getProject(session.projectId) : null;
  const n = Number(new URL(req.url).searchParams.get("turns")) || 30;
  return json({
    session: { ...session, name: mark?.name ?? null, starred: mark?.starred ?? false },
    project: project ? { id: project.id, ref: project.ref, name: project.name } : null,
    turns: await lastTurns(id, n),
  });
}

/** Name or star a session (your own marks — they never touch the transcript). */
export async function PATCH(req: Request, ctx: Ctx) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  if (!(await getSession(id))) return fail("no such session", 404);
  return withBody(async () => {
    const body = await readJson<{ name?: unknown; starred?: unknown }>(req);
    const store = await getStore();
    if (body.name !== undefined) await store.setClaudeSessionName(id, typeof body.name === "string" ? body.name.trim().slice(0, 120) || null : null);
    if (typeof body.starred === "boolean") await store.setClaudeSessionStar(id, body.starred);
    publish({ area: "claude", action: "update", projectId: null, entityId: id, by: p.name });
    return json({ ok: true });
  });
}

/** Drop the synced copy. The transcript on the machine is untouched; the next sync would send it again. */
export async function DELETE(req: Request, ctx: Ctx) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  if (p.kind === "token") return fail("only a person at the dashboard can delete a synced session", 403);
  const { id } = await ctx.params;
  if (!(await forgetSession(id))) return fail("no such session", 404);
  return json({ ok: true });
}
