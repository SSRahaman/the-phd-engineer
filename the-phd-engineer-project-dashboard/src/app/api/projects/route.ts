import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";

/** List projects. */
export async function GET() {
  return json(await (await getStore()).listProjects());
}

/**
 * Create a project (also auto-creates its board). Body: { name, rootPath? }.
 * >>> RULE: project name is UNIQUE — a collision returns 409, not a 500.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ name?: string; rootPath?: string }>(req);
  if (!b.name) return fail("name is required");
  try {
    const project = await (await getStore()).createProject({ name: b.name.slice(0, 200), slug: slugify(b.name), rootPath: b.rootPath ?? null });
    return json(project, 201);
  } catch (e) {
    const msg = (e as Error).message || "";
    if (/UNIQUE|constraint/i.test(msg)) return fail(`a project named "${b.name}" already exists — names must be unique`, 409);
    throw e;
  }
}
