import { getStore } from "@/lib/store";
import { gitStatus, gitPull, gitPush, gitCheckout, gitPushToUrl, gitCommitAll, normalizeRepoUrl } from "@/lib/git";
import { forgeInfo, createPR, mergePR } from "@/lib/forge";
import { tokenForProject } from "@/lib/forgeAuth";
import { recordActivity } from "@/lib/activity";
import { codeRoot } from "@/lib/projectPaths";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Local git status for a project (fast, read-only — no network). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  // Frappe → the real repo is the app under the bench, not rootPath. codeRoot handles it.
  return json(await gitStatus(codeRoot(p) ?? p.rootPath));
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
  // Frappe → the git repo is the app under the bench (<bench>/apps/<frappeApp>), not rootPath.
  const root = codeRoot(p) ?? p.rootPath;
  const body = await readJson<{ action?: string; ref?: string; title?: string; prBody?: string; base?: string; number?: number; method?: "merge" | "squash" | "rebase"; message?: string }>(req);
  const action = body.action;
  const actor = req.headers.get("authorization") ? "ai" : "you";

  // ── version travel ──
  if (action === "checkout") {
    if (!body.ref) return fail("ref is required");
    const res = await gitCheckout(root, body.ref);
    recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} checked out ${body.ref} in ${p.name}${res.ok ? "" : " (failed)"}`, kind: "git", projectId: id });
    return json(res);
  }

  // ── authenticated forge — token from the project's assigned credential, else env ──
  if (action === "push-token" || action === "pr-create" || action === "pr-merge") {
    const st = await gitStatus(root);
    // The project's manually-set repoUrl wins; else fall back to the local remote.
    const repo = p.repoUrl ? normalizeRepoUrl(p.repoUrl) : { host: st.host, webUrl: st.webUrl };
    const { token, source, label } = await tokenForProject(p.forgeCredentialId, repo.host);

    if (action === "push-token") {
      const target = p.repoUrl || st.webUrl;
      if (!target) return json({ ok: false, error: "Set a repository URL for this project first (Overview → Edit)." }, 400);
      if (!token) return json({ ok: false, error: "No token — assign a credential to this project (Git tab) or add one in Settings." }, 400);
      const res = await gitPushToUrl(root, target, token);
      recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} pushed ${p.name}${res.ok ? ` via ${source === "credential" ? label : "env token"}` : " (failed)"}`, kind: "git", projectId: id });
      return json({ ...res, status: await gitStatus(root) }, res.ok ? 200 : 400);
    }

    const info = forgeInfo(repo.host, repo.webUrl);
    if (!info.host || !info.owner || !info.repo) return json({ ok: false, error: "This project isn't a GitHub/GitLab repo — set its repository URL (Overview → Edit)." }, 400);
    if (!token) return json({ ok: false, error: "No token — assign a credential to this project (Git tab) or add one in Settings." }, 400);
    if (action === "pr-create") {
      if (!body.title || !body.base) return fail("title and base are required");
      if (!st.branch) return fail("no current branch to open a PR from");
      const res = await createPR(info, repo.webUrl, token, { title: body.title, body: body.prBody, base: body.base, head: st.branch });
      if (res.ok) recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} opened a PR on ${p.name}: ${body.title}`, kind: "git", projectId: id });
      return json(res, res.ok ? 201 : 400);
    }
    if (!body.number) return fail("number is required");
    const res = await mergePR(info, repo.webUrl, token, body.number, body.method || "squash");
    if (res.ok) recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} merged PR #${body.number} on ${p.name}`, kind: "git", projectId: id });
    return json(res, res.ok ? 200 : 400);
  }

  if (action === "commit") {
    const message = (body.message ?? "").trim();
    if (!message) return fail("a commit message is required");
    const res = await gitCommitAll(root, message.slice(0, 2000));
    if (res.ok) recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} committed in ${p.name}: ${message.slice(0, 80)}`, kind: "git", projectId: id });
    return json({ ...res, status: await gitStatus(root) }, res.ok ? 200 : 400);
  }
  if (action === "fetch") {
    const status = await gitStatus(root, { fetch: true });
    if (status.behind) recordActivity({ actor, action: `${p.name}: ${status.behind} commit${status.behind === 1 ? "" : "s"} to pull`, kind: "git", projectId: id });
    return json({ status });
  }
  if (action === "pull") {
    const res = await gitPull(root);
    recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} pulled ${p.name}${res.ok ? "" : " (failed)"}`, kind: "git", projectId: id });
    return json({ ...res, status: await gitStatus(root) });
  }
  if (action === "push") {
    const res = await gitPush(root);
    recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} pushed ${p.name}${res.ok ? "" : " (failed)"}`, kind: "git", projectId: id });
    return json({ ...res, status: await gitStatus(root) });
  }
  return fail("unknown action — use fetch | pull | push | push-token | commit | checkout | pr-create | pr-merge");
}
