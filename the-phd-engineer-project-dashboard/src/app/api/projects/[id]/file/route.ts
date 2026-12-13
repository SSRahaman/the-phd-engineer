import { getStore } from "@/lib/store";
import { resolveRoot } from "@/lib/indexer";
import { benchRoot, codeRoot } from "@/lib/projectPaths";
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
  const url = new URL(req.url);
  const rel = url.searchParams.get("path") || "";
  if (!/\.(md|markdown|txt)$/i.test(rel)) return fail("only .md / .txt files can be read here", 400);
  const project = await (await getStore()).getProject(id);
  if (!project?.rootPath) return fail("this project has no root path", 400);
  /*
    >>> `?app=` reads a doc from ANOTHER app of the same bench (the Docs tab scopes per app), so the
    root becomes `<bench>/apps/<app>` instead of the project's own app. The app name is validated
    (no path characters) and the SAME containment check below still applies to the resolved path.
  */
  const app = url.searchParams.get("app") || "";
  /*
    >>> `codeRoot()`, never `rootPath` — on a LEGACY Frappe project the bench sits in `rootPath` and
    the app is named separately, so resolving against rootPath looked one level too high and every
    doc the indexer had found 404'd. This is the exact call-site divergence projectPaths.ts warns
    about: resolve through the helper, always.
  */
  let root = resolveRoot(codeRoot(project) ?? project.rootPath);
  if (app) {
    if (!/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
    const bench = benchRoot(project);
    if (!bench) return fail("this project has no bench folder", 400);
    root = path.resolve(resolveRoot(bench), "apps", app);
  }
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) return fail("path escapes the project root", 403);
  try {
    const content = await readFile(target, "utf8");
    return json({ path: rel, content: content.slice(0, 200_000) });
  } catch { return fail("file not found", 404); }
}
