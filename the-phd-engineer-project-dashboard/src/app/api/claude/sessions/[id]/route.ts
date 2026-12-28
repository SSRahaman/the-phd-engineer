import { caller, fail, json, readJson, withBody, notSwitch, notText, tooLong } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { getSession } from "@/lib/claude/sessions";
import { lastTurns, removeSession } from "@/lib/claude/sync";

type Ctx = { params: Promise<{ id: string }> };

/** One session with its most recent turns (`?turns=` how many, default 30). */
export async function GET(req: Request, ctx: Ctx) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const session = await getSession(id);
  if (!session) return fail("no such session", 404);
  const store = await getStore();
  const [mark] = await store.listClaudeSessionMarks([id]);
  const project = session.projectId ? await store.getProjectInfo(session.projectId) : null;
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
    const body = await readJson<{ name?: string | null; starred?: unknown }>(req, { name: 1, starred: 1 });
    const wrong = notText(body, "name") ?? tooLong("The name", body.name?.trim(), 120) ?? notSwitch("starred", body.starred); if (wrong) return wrong;
    const store = await getStore();
    if (body.name !== undefined) await store.setClaudeSessionName(id, body.name?.trim() || null);
    if (typeof body.starred === "boolean") await store.setClaudeSessionStar(id, body.starred);
    publish({ area: "claude", action: "update", projectId: null, entityId: id, by: p.name });
    return json({ ok: true });
  });
}

/**
 * Drop the synced copy. The transcript on the machine is untouched; the next sync from the
 * owner's own devices would send it again.
 * >>> Only the session's owner or a workspace owner (`removeSession`), and the id stays held for
 * the owner afterwards — removing someone else's session was the first step of taking it over.
 * An id with no row yet is a 404 that touches nothing (its first piece may be on its way in).
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  if (p.kind === "token") return fail("only a person at the dashboard can delete a synced session", 403);
  const { id } = await ctx.params;
  const r = await removeSession(id, p);
  if (r === "missing") return fail("no such session", 404);
  if (r !== "removed") return fail(r.refused, 403);
  return json({ ok: true });
}
