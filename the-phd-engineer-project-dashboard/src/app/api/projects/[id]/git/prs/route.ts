import { firebaseGithubClient } from "@/lib/auth/providers";
import { getStore } from "@/lib/store";
import { forgeInfo, listPRs, repoApiOrigin } from "@/lib/forge";
import { tokenForProject, credentialsWithOrigin, forgeRepo, mayChangePrs } from "@/lib/forgeAuth";
import { listGitSnapshots, repoIn } from "@/lib/deviceData";
import { appAccount } from "@/lib/appAccounts";
import { json, fail, guard } from "@/lib/api";
import { withoutSecrets } from "@/lib/repoUrl";

type Ctx = { params: Promise<{ id: string }> };

/** What anybody who can read the project may know of an account. One saved long ago can be without a login name. */
const loginOf = (c: { username: string | null; host: string }) => c.username || `a ${c.host === "gitlab" ? "GitLab" : "GitHub"} account`;

/**
 * Open pull requests for the project's repository, plus what is needed to act on them (which
 * credential is in use, which ones could be). `forgeRepo` says which repository and which credential,
 * for the app of `?app=` or for the project.
 * `canAct` says whether this caller may open and merge pull requests here (`mayChangePrs`).
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  const store = await getStore();
  const p = await store.getProjectInfo(id);
  if (!p) return fail("project not found", 404);

  const latest = repoIn((await listGitSnapshots(id))[0], app, p.frappeApp);
  const repo = forgeRepo(p, latest, app);
  const info = forgeInfo(repo.host, repo.webUrl);
  const target = repoApiOrigin(info.host, repo.webUrl);
  const { auth, source, label, refused, refusedDetail } = repo.refused
    ? { auth: null, source: null, label: undefined, refused: repo.refused, refusedDetail: undefined }
    : await tokenForProject(repo.forgeCredentialId, info.host, target);

  /*
    >>> RESTRICTION: the vault — which credentials exist, their ids, and the server each is bound
    to — is an admin's (the only caller who can assign one). Anyone else who can read the project
    learns the login name and the provider of the credential in use, and nothing else. GitHub shows
    that name on every commit. The name a credential has in the vault is the owner's (#card1611).
  */
  const admin = !(await guard(req, "admin"));
  const vault = admin ? await credentialsWithOrigin() : [];
  const shown = (c: (typeof vault)[number]) => ({ id: c.id, label: c.label, host: c.host, apiOrigin: c.apiOrigin, username: c.username, tokenTail: c.tokenTail });
  // Only credentials that could be used here: same provider and, when the repository is known, bound to its server.
  const availableCredentials = vault.filter((c) => (!repo.host || c.host === repo.host) && (!target || c.apiOrigin === target)).map(shown);
  let assigned: ReturnType<typeof shown> | { label: string; host: string } | null = null;
  if (repo.forgeCredentialId && admin) {
    const c = vault.find((v) => v.id === repo.forgeCredentialId);
    assigned = c ? shown(c) : null;
  } else if (repo.forgeCredentialId) {
    const c = await store.getForgeCredential(repo.forgeCredentialId);
    assigned = c ? { label: loginOf(c), host: c.host } : null;
  }

  const configured = !!(info.host && info.owner && info.repo && auth);
  const canAct = configured && mayChangePrs(source, admin);
  const notUsed = (admin ? refusedDetail : undefined) ?? refused;
  const forge = {
    githubClient: admin && target === "https://api.github.com" && info.owner && info.repo ? firebaseGithubClient() ?? undefined : undefined,
    host: info.host, owner: info.owner, repo: info.repo, webUrl: repo.webUrl,
    repoUrl: withoutSecrets(appAccount(p, app || p.frappeApp)?.repoUrl ?? p.repoUrl), currentBranch: latest?.branch ?? null,
    configured, canAct, tokenSource: auth ? source : null, tokenLabel: !auth ? null : source !== "credential" ? "environment token" : admin ? label : assigned?.label,
    assigned, availableCredentials,
    hint: repo.refused ? repo.refused
      : !info.host ? "Set the project's repository URL to a GitHub or GitLab repository."
      : !info.owner || !info.repo ? "The repository URL must name an owner and a repository, like https://github.com/owner/repo."
      : notUsed ? notUsed
      : !auth ? (admin ? "Choose a credential for this project below, or add one under Settings → Git credentials." : "No git credential is chosen for this project. An admin can choose one on this tab.")
      : !canAct ? "These pull requests are listed with the server's own token. Opening or merging them with it needs an admin. Once an admin chooses a git credential for this project on this tab, you can open and merge them here."
      : undefined,
  };
  if (!configured) return json({ forge, prs: [] });
  const res = await listPRs(info, repo.webUrl, auth!);
  return json({ forge, prs: res.prs ?? [], error: res.error });
}
