import { getStore } from "@/lib/store";
import { gitStatus, gitPull, gitPush } from "@/lib/git";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Local git status for a project (fast, read-only — no network). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  return json(await gitStatus(p.rootPath));
}

/**
 * Git actions. Body: { action: "fetch" | "pull" | "push" }.
 * `fetch` updates remote-tracking refs so `behind` reflects the real remote (the
 * "changes to pull" signal). `pull` is fast-forward-only; `push` uses ambient
 * auth. All are guarded; pull/push/fetch-with-updates fire an activity event.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  if (!p.rootPath) return fail("this project has no root path");
  const { action } = await readJson<{ action?: string }>(req);
  const actor = req.headers.get("authorization") ? "ai" : "you";

  if (action === "fetch") {
    const status = await gitStatus(p.rootPath, { fetch: true });
    if (status.behind) recordActivity({ actor, action: `${p.name}: ${status.behind} commit${status.behind === 1 ? "" : "s"} to pull`, kind: "git", projectId: id });
    return json({ status });
  }
  if (action === "pull") {
    const res = await gitPull(p.rootPath);
    recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} pulled ${p.name}${res.ok ? "" : " (failed)"}`, kind: "git", projectId: id });
    return json({ ...res, status: await gitStatus(p.rootPath) });
  }
  if (action === "push") {
    const res = await gitPush(p.rootPath);
    recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} pushed ${p.name}${res.ok ? "" : " (failed)"}`, kind: "git", projectId: id });
    return json({ ...res, status: await gitStatus(p.rootPath) });
  }
  return fail("unknown action — use fetch | pull | push");
}
