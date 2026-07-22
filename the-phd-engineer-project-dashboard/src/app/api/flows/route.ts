import { getStore } from "@/lib/store";
import { validateScene } from "@/lib/flow/scene";
import { recordActivity } from "@/lib/activity";
import type { FlowKind } from "@/lib/store/types";
import { json, fail, guard, readJson } from "@/lib/api";

const KINDS: FlowKind[] = ["mindmap", "architecture", "flow"];

/** List flows (optionally ?projectId=). */
export async function GET(req: Request) {
  const store = await getStore();
  const projectId = new URL(req.url).searchParams.get("projectId") || undefined;
  const flows = await store.listFlows(projectId);
  // list view: omit the (potentially large) scene body, keep an element count
  return json(flows.map(({ scene, ...f }) => ({ ...f, elements: countEls(scene) })));
}

/** Create a flow. Body: { title, kind?, scene, projectId? }. Scene is validated + whitelist-copied. */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const store = await getStore();
  const body = await readJson<{ title?: string; kind?: string; scene?: unknown; projectId?: string }>(req);
  if (!body.title) return fail("title is required");
  let scene;
  try { scene = validateScene(body.scene); } catch (e) { return fail(`invalid scene: ${(e as Error).message}`); }
  const kind = (KINDS.includes(body.kind as FlowKind) ? body.kind : "mindmap") as FlowKind;
  const flow = await store.createFlow({ projectId: body.projectId ?? null, title: body.title.slice(0, 200), kind, scene: JSON.stringify(scene) });
  const actor = req.headers.get("authorization") ? "ai" : "you";
  recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} created mind-map "${flow.title}"`, kind: "flow", projectId: flow.projectId ?? undefined });
  return json({ ...flow, elements: scene.els.length }, 201);
}

function countEls(scene: string): number {
  try { return (JSON.parse(scene).els as unknown[]).length; } catch { return 0; }
}
