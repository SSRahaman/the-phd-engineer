import { getStore } from "@/lib/store";
import { gitStatus, normalizeRepoUrl } from "@/lib/git";
import { forgeInfo, listPRs } from "@/lib/forge";
import { tokenForProject } from "@/lib/forgeAuth";
import { codeRoot } from "@/lib/projectPaths";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Open PRs/MRs for a project's repo + everything the Git tab needs to manage
 * credentials: the assigned credential, the vault entries usable for this host,
 * and whether we can list PRs (`configured`). Tokens are resolved server-side and
 * never returned.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  const p = await store.getProject(id);
  if (!p) return fail("project not found", 404);

  const st = await gitStatus(codeRoot(p) ?? p.rootPath); // Frappe → the app repo under the bench
  const repo = p.repoUrl ? normalizeRepoUrl(p.repoUrl) : { host: st.host, webUrl: st.webUrl };
  const info = forgeInfo(repo.host, repo.webUrl);
  const { token, source, label, username } = await tokenForProject(p.forgeCredentialId, repo.host);

  const all = await store.listForgeCredentials();
  const availableCredentials = repo.host ? all.filter((c) => c.host === repo.host) : all;
  const assigned = p.forgeCredentialId ? all.find((c) => c.id === p.forgeCredentialId) ?? null : null;

  const configured = !!(info.host && info.owner && info.repo && token);
  const forge = {
    host: info.host, owner: info.owner, repo: info.repo, webUrl: repo.webUrl,
    repoUrl: p.repoUrl ?? null, currentBranch: st.branch ?? null,
    configured, tokenSource: token ? source : null, tokenLabel: source === "credential" ? label : source === "env" ? "environment token" : null,
    assigned, availableCredentials,
    hint: !info.host ? "Set the project's repository URL (Overview → Edit) to a GitHub/GitLab repo."
      : !token ? "Assign a credential to this project below, or add one in Settings." : undefined,
  };
  if (!configured) return json({ forge, prs: [] });
  const res = await listPRs(info, repo.webUrl, token!);
  return json({ forge, prs: res.prs ?? [], error: res.error });
}
