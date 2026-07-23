import { getStore } from "@/lib/store";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard, readJson } from "@/lib/api";
import type { StructureDoc } from "@/lib/store/types";

type Ctx = { params: Promise<{ id: string }> };
const COLOR = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/;

/** Return the project's structure doc (also available on GET /api/projects/{id}). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  return p ? json(p.structure) : fail("project not found", 404);
}

/**
 * Store the AI's creative structure view. Body: { summary, groups:[{name,color,
 * summary,nodes:[{path,label,purpose}]}], by? }. Validated + capped; `generatedAt`
 * is set server-side.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<Partial<StructureDoc>>(req);
  if (!Array.isArray(b.groups)) return fail("groups must be an array");
  const groups = b.groups.slice(0, 20).map((g) => ({
    name: String(g?.name || "Group").slice(0, 80),
    color: COLOR.test(String(g?.color)) ? String(g.color) : "#4f46e5",
    summary: String(g?.summary || "").slice(0, 500),
    nodes: (Array.isArray(g?.nodes) ? g.nodes : []).slice(0, 60).map((n) => ({
      path: String(n?.path || "").slice(0, 400), label: String(n?.label || "").slice(0, 120), purpose: String(n?.purpose || "").slice(0, 500),
    })),
  }));
  const doc: StructureDoc = { summary: String(b.summary || "").slice(0, 2000), groups, generatedAt: new Date().toISOString(), by: String(b.by || (req.headers.get("authorization") ? "ai" : "you")).slice(0, 40) };
  const updated = await (await getStore()).setProjectStructure(id, doc);
  if (!updated) return fail("project not found", 404);
  recordActivity({ actor: doc.by, action: `${doc.by === "ai" ? "Claude" : "You"} mapped the project structure (${groups.length} zones)`, kind: "structure", projectId: id });
  return json(doc, 201);
}

/** Clear the structure. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).setProjectStructure(id, null);
  return json({ ok: true });
}
