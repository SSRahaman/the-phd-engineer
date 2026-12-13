import { getStore } from "@/lib/store";
import { normalizeRepoUrl } from "@/lib/repoUrl";
import { forgeInfo, listPRs } from "@/lib/forge";
import { tokenForProject } from "@/lib/forgeAuth";
import { listGitSnapshots, repoIn } from "@/lib/deviceData";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Open pull requests for the project's repository, plus what is needed to act on them (which
 * credential is in use, which ones could be). The repository is the project's own URL, or the
 * remote its most recent device reported.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  const store = await getStore();
  const p = await store.getProject(id);
  if (!p) return fail("project not found", 404);

  const latest = repoIn((await listGitSnapshots(id))[0], app);
  const repo = p.repoUrl ? normalizeRepoUrl(p.repoUrl) : { host: latest?.host ?? null, webUrl: latest?.webUrl ?? null };
  const info = forgeInfo(repo.host, repo.webUrl);
  const { token, source, label } = await tokenForProject(p.forgeCredentialId, repo.host);

  const all = await store.listForgeCredentials();
  const availableCredentials = repo.host ? all.filter((c) => c.host === repo.host) : all;
  const assigned = p.forgeCredentialId ? all.find((c) => c.id === p.forgeCredentialId) ?? null : null;

  const configured = !!(info.host && info.owner && info.repo && token);
  const forge = {
    host: info.host, owner: info.owner, repo: info.repo, webUrl: repo.webUrl,
    repoUrl: p.repoUrl ?? null, currentBranch: latest?.branch ?? null,
    configured, tokenSource: token ? source : null, tokenLabel: source === "credential" ? label : source === "env" ? "environment token" : null,
    assigned, availableCredentials,
    hint: !info.host ? "Set the project's repository URL to a GitHub or GitLab repository."
      : !token ? "Choose a credential for this project below, or add one under Settings → Git credentials." : undefined,
  };
  if (!configured) return json({ forge, prs: [] });
  const res = await listPRs(info, repo.webUrl, token!);
  return json({ forge, prs: res.prs ?? [], error: res.error });
}
