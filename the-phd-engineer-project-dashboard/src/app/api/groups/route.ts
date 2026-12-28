import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson } from "@/lib/api";
import { cleanText } from "@/lib/sanitize";

/**
 * Project groups — a product/system of related projects that share services with each other
 * (e.g. a Frappe backend + a React-Native app + a Node.js cloud service). Membership lives on
 * the projects (PATCH /api/projects/{id} with { groupId, groupRole }); a group just names the
 * relationship so the AI reads a project's siblings + shared-service context.
 */

/** Every group with its member projects attached. */
export async function GET() {
  return json(await (await getStore()).listGroups());
}

/** Create a group. Body: { name, description? } — description is markdown (the architecture). */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ name?: string; description?: string }>(req);
  const wrong = notText(b, "name", "description"); if (wrong) return wrong;
  if (!b.name?.trim()) return fail("name is required");
  const description = b.description ? cleanText(b.description).slice(0, 40000) : null;
  const group = await (await getStore()).createGroup({ name: b.name.trim().slice(0, 200), description });
  return json(group, 201);
}
