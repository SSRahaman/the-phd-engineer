import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's tasks + issues (optionally ?kind=task|issue). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const kind = new URL(req.url).searchParams.get("kind");
  const opts = kind === "task" || kind === "issue" ? { kind: kind as "task" | "issue" } : undefined;
  return json(await (await getStore()).listProjectItems(id, opts));
}

/** Raise a task or issue. Body: { kind:'task'|'issue', title, body? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ kind?: string; title?: string; body?: string }>(req);
  if (!b.title) return fail("title is required");
  const kind = b.kind === "issue" ? "issue" : "task";
  const item = await (await getStore()).createProjectItem({ projectId: id, kind, title: b.title.slice(0, 300), body: b.body ?? null });
  return json(item, 201);
}
