import "server-only";
import { getStore } from "./store";
import { isStaleDoc } from "./store/rows";
import { normalizeRepoUrl, repoSlug } from "./repoUrl";
import { forgeInfo, repoApiOrigin } from "./forge";
import { assignmentError, credentialsWithOrigin } from "./forgeAuth";
import { hasScope, type Principal } from "./auth/principal";

export function detectedRepository(remote: unknown) {
  const {host,webUrl} = normalizeRepoUrl(typeof remote === "string" ? remote : null);
  const {owner,repo} = forgeInfo(host,webUrl);
  const origin = repoApiOrigin(host,webUrl);
  if (!webUrl || !origin || !owner || !repo || !host) return null;
  return {host,webUrl,origin,owner,repo};
}

// A remote identifies a repository. Only a dashboard administrator can grant
// a credential to a new target. Device tokens inherit existing assignments.
export async function connectRemote(id:string, remote:unknown, who:Principal) {
  const target = detectedRepository(remote);
  if (!target) return null;
  const store = await getStore();
  const project = await store.getProjectInfo(id);
  if (!project) return null;
  const current = project.repoUrl || project.githubUrl || project.gitlabUrl;
  if (current && repoSlug(current) !== repoSlug(target.webUrl))
    return "Git remote differs from this project's saved repository. The saved repository was kept.";
  const provider = target.host === "github" ? "GitHub" : "GitLab";
  if (project.forgeCredentialId && !project.repoUrl) return "Verify your assigned repository in Code before linking this remote.";
  let credential = project.forgeCredentialId;
  if (!credential && hasScope(who,"admin")) {
    const matches = (await credentialsWithOrigin()).filter(c=>c.host === target.host && c.apiOrigin === target.origin &&
      c.username?.toLowerCase() === target.owner.toLowerCase());
    if (matches.length === 1 && !await assignmentError(matches[0].id,target.webUrl)) credential=matches[0].id;
  }
  if (!project.repoUrl || credential !== project.forgeCredentialId) {
    try {
      if (!await store.updateProject(id,{repoUrl:project.repoUrl || target.webUrl,forgeCredentialId:credential},project.updatedAt)) return null;
    } catch (e) {
      if (isStaleDoc(e)) return "Repository settings changed during linking. Check Code.";
      throw e;
    }
  }
  return provider + " · " + target.webUrl + (credential ? " · using the project account" : " · select an account in Code for private access");
}
