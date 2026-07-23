import { getStore } from "@/lib/store";
import { resolveRoot } from "@/lib/indexer";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Read one of the project's OWN doc files (its dir-wise `.md`) from disk.
 * >>> RESTRICTION: this reads the local filesystem, so it is tightly fenced:
 *  - only `.md`/`.markdown`/`.txt` extensions,
 *  - the resolved absolute path MUST stay inside the project's rootPath (no `..`
 *    escape), and the route is `guard()`-ed (external callers need a key).
 */
export async function GET(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const rel = new URL(req.url).searchParams.get("path") || "";
  if (!/\.(md|markdown|txt)$/i.test(rel)) return fail("only .md / .txt files can be read here", 400);
  const project = await (await getStore()).getProject(id);
  if (!project?.rootPath) return fail("this project has no root path", 400);
  const root = resolveRoot(project.rootPath);
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) return fail("path escapes the project root", 403);
  try {
    const content = await readFile(target, "utf8");
    return json({ path: rel, content: content.slice(0, 200_000) });
  } catch { return fail("file not found", 404); }
}
