import { getStore } from "@/lib/store";
import { sanitizeHtml } from "@/lib/sanitize";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

const KINDS = ["task", "issue", "improvement"] as const;

/** List a project's items (optionally ?kind=task|issue|improvement). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind");
  const opts = KINDS.includes(kind as typeof KINDS[number]) ? { kind: kind as typeof KINDS[number] } : undefined;
  return json(await (await getStore()).listProjectItems(id, { ...opts, app: url.searchParams.get("app") }));
}

/** Raise a task, issue or improvement. Body: { kind:'task'|'issue'|'improvement', title, body? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ kind?: string; title?: string; body?: string; dirRef?: string; sessionId?: string; app?: string }>(req);
  if (!b.title) return fail("title is required");
  const kind = KINDS.includes(b.kind as typeof KINDS[number]) ? (b.kind as typeof KINDS[number]) : "task";
  // >>> RESTRICTION: rich-text body is HTML from an untrusted source — sanitize.
  const body = b.body ? sanitizeHtml(b.body).slice(0, 40000) : null;
  const store = await getStore();
  const item = await store.createProjectItem({ projectId: id, kind, title: b.title.slice(0, 300), body, dirRef: b.dirRef ? b.dirRef.slice(0, 400) : null, appRef: b.app ?? null });
  // durable log + live notification (the AI raising an item is the headline event)
  const actor = req.headers.get("authorization") ? "ai" : "you";
  const sessionId = b.sessionId ? String(b.sessionId).slice(0, 120) : null;
  await store.addLog({ projectId: id, actor, action: `raised #${item.ref}: ${item.title}`, sessionId });
  recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} raised #${item.ref}: ${item.title}`, kind, projectId: id });
  return json(item, 201);
}
