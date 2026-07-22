import { getStore } from "@/lib/store";
import { validateScene } from "@/lib/flow/scene";
import type { FlowKind } from "@/lib/store/types";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const KINDS: FlowKind[] = ["mindmap", "architecture", "flow"];

/** Get one flow, full scene JSON included. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const flow = await (await getStore()).getFlow(id);
  return flow ? json(flow) : fail("flow not found", 404);
}

/** Replace a flow's scene / title / kind. Body: { title?, kind?, scene? }. */
export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const body = await readJson<{ title?: string; kind?: string; scene?: unknown }>(req);
  const patch: { title?: string; kind?: FlowKind; scene?: string } = {};
  if (body.title) patch.title = body.title.slice(0, 200);
  if (KINDS.includes(body.kind as FlowKind)) patch.kind = body.kind as FlowKind;
  if (body.scene !== undefined) {
    try { patch.scene = JSON.stringify(validateScene(body.scene)); }
    catch (e) { return fail(`invalid scene: ${(e as Error).message}`); }
  }
  const updated = await store.updateFlow(id, patch);
  return updated ? json(updated) : fail("flow not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteFlow(id);
  return json({ ok: true });
}
