import { getStore } from "@/lib/store";
import type { Project } from "@/lib/store/types";
import { checkFolder } from "@/lib/system/folder";
import { json, fail, guard, readJson } from "@/lib/api";
import { recordActivity } from "@/lib/activity";
import { access } from "node:fs/promises";
import { join } from "node:path";

type Ctx = { params: Promise<{ id: string }> };

/*
  RE-MAP a project to a different folder — after a move, a rename, a new machine, or a
  switch to an external drive.

  >>> WHY this is safe by construction: everything the project owns — tasks, bugs,
  memory, roadmap, boards and cards, mind-maps, docs, SOP, the log — is keyed by the
  PROJECT ID, never by its path. Re-indexing rewrites only the index columns (tree,
  features, libraries, dependency graph). So changing the folder cannot delete anything;
  the index simply describes the old location until it is rebuilt.

  >>> WHAT ACTUALLY GOES WRONG is pointing at the WRONG folder: file paths on mind-map
  nodes and `dirRef` on items are repo-RELATIVE, so they stay correct for the same
  project moved elsewhere — and become quietly meaningless against a different codebase.
  That is why this endpoint verifies before it switches, and why a low match needs an
  explicit `force`.
*/

const exists = async (p: string) => { try { await access(p); return true; } catch { return false; } };

/** How much of what we already indexed can still be found at the candidate folder. */
async function verify(project: Project, path: string) {
  const probes = new Set<string>();
  // top-level folders we recorded for this project
  for (const c of project.dirTree?.children ?? []) if (c?.name) probes.add(c.name);
  // and a few known documentation files — real repo-relative paths, so they're a
  // much stronger signal than folder names alone
  for (const f of (project.docs?.files ?? []).slice(0, 12)) probes.add(f);

  const list = [...probes].slice(0, 24);
  if (!list.length) return { checked: 0, found: 0, ratio: 1, missing: [] as string[] };
  const results = await Promise.all(list.map(async (rel) => ({ rel, ok: await exists(join(path, rel)) })));
  const found = results.filter((r) => r.ok).length;
  return { checked: list.length, found, ratio: found / list.length, missing: results.filter((r) => !r.ok).map((r) => r.rel).slice(0, 8) };
}

/** POST { path, force? } — verify, then switch. Without `force` a poor match is refused. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return fail("project not found", 404);

  const b = await readJson<{ path?: string; force?: boolean; dryRun?: boolean }>(req);
  const path = (b.path ?? "").trim().replace(/\/+$/, "");
  if (!path) return fail("path is required");

  const folder = await checkFolder(path);
  if (!folder.ok) return fail(folder.reason ?? "that folder can't be used");

  const v = await verify(project, path);
  const verdict = v.checked === 0 ? "unverified" : v.ratio >= 0.6 ? "same-project" : v.ratio >= 0.25 ? "partial" : "different";

  // what the caller is told BEFORE anything changes
  const report = {
    from: project.rootPath, to: path, verdict,
    matched: v.found, checked: v.checked, missing: v.missing,
    keeps: "tasks, bugs, memory, roadmap, boards, mind-maps, docs and the log are keyed by project — none of them are touched",
  };
  if (b.dryRun) return json({ ...report, applied: false });

  if (verdict === "different" && !b.force) {
    return json({ ...report, applied: false, needsForce: true,
      warning: `Only ${v.found} of ${v.checked} known files were found there — this looks like a DIFFERENT codebase. File paths on mind-map nodes and items would no longer line up. Re-send with force:true if you're sure.` }, 409);
  }

  const updated = await store.updateProject(id, { rootPath: path });
  // the previous location stays recoverable — a reference to it in the log still reads
  await store.addLog({
    projectId: id, actor: req.headers.get("authorization") ? "ai" : "you",
    action: `Re-mapped the project folder\n\n- **From:** \`${project.rootPath ?? "(not set)"}\`\n- **To:** \`${path}\`\n- **Verified:** ${v.found}/${v.checked} known files found (${verdict})\n\nNothing was deleted — every task, bug, memory note, mind-map, board and doc is keyed by the project, not its path. Re-index to refresh the file map.`,
  });
  recordActivity({ actor: "you", action: `Re-mapped ${project.name} to ${path}`, kind: "project", projectId: id });

  return json({ ...report, applied: true, project: updated, nextStep: "re-index to refresh the file map and dependency graph" });
}
