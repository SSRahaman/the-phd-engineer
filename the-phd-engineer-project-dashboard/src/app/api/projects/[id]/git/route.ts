import { getStore } from "@/lib/store";
import { gitStatus, gitPull, gitPush, gitCheckout } from "@/lib/git";
import { forgeInfo, createPR, mergePR } from "@/lib/forge";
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
  const body = await readJson<{ action?: string; ref?: string; title?: string; prBody?: string; base?: string; number?: number; method?: "merge" | "squash" | "rebase" }>(req);
  const action = body.action;
  const actor = req.headers.get("authorization") ? "ai" : "you";

  // ── version travel ──
  if (action === "checkout") {
    if (!body.ref) return fail("ref is required");
    const res = await gitCheckout(p.rootPath, body.ref);
    recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} checked out ${body.ref} in ${p.name}${res.ok ? "" : " (failed)"}`, kind: "git", projectId: id });
    return json(res);
  }

  // ── authenticated forge (PR create / merge) — token from env, never stored ──
  if (action === "pr-create" || action === "pr-merge") {
    const st = await gitStatus(p.rootPath);
    const info = forgeInfo(st.host, st.webUrl);
    if (!info.configured) return json({ ok: false, error: info.hint }, 400);
    if (action === "pr-create") {
      if (!body.title || !body.base) return fail("title and base are required");
      if (!st.branch) return fail("no current branch to open a PR from");
      const res = await createPR(st.webUrl, info, { title: body.title, body: body.prBody, base: body.base, head: st.branch });
      if (res.ok) recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} opened a PR on ${p.name}: ${body.title}`, kind: "git", projectId: id });
      return json(res, res.ok ? 201 : 400);
    }
    if (!body.number) return fail("number is required");
    const res = await mergePR(st.webUrl, info, body.number, body.method || "squash");
    if (res.ok) recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} merged PR #${body.number} on ${p.name}`, kind: "git", projectId: id });
    return json(res, res.ok ? 200 : 400);
  }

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
