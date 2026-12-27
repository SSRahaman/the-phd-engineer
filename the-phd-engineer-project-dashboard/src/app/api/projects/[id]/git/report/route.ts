import { getStore } from "@/lib/store";
import { guard, json, fail } from "@/lib/api";
import { repoSlug } from "@/lib/repoUrl";
import { listGitSnapshots, repoIn } from "@/lib/deviceData";
import { forgeRepo, tokenForProject } from "@/lib/forgeAuth";
import { githubReport, repoApiOrigin } from "@/lib/forge";
import { repoOf } from "@/lib/services";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const denied = await guard(req, "read"); if (denied) return denied;
  const { id } = await ctx.params;
  const p = await (await getStore()).getProjectInfo(id);
  if (!p) return fail("Project not found.", 404);
  const params = new URL(req.url).searchParams, app = params.get("app");
  // Never what a computer reported: the repository is the one saved for this app, or else for the project.
  const { host, webUrl, forgeCredentialId } = forgeRepo(p, null, app);
  const target = repoApiOrigin(host, webUrl);
  if (!webUrl || host !== "github" || !target) return fail("Set a GitHub repository under Overview → Edit.");
  const device = params.get("device");
  let branch: string | undefined;
  if (device !== null) {
    const snaps = await listGitSnapshots(id), snap = snaps.find(s => s.deviceId === device);
    const repo = snap && repoIn(snap, app, p.frappeApp);
    if (!repo?.isRepo || !repo.webUrl || repoSlug(repo.webUrl) !== repoSlug(webUrl)) {
      // The address of the project is another app's, as after "Set as project app" (`pairHolder`), and the tab shows this app's own.
      if (app && repo?.webUrl && !(await repoOf(p, app, snaps)).saved) return fail("No repository is saved for this app yet. An owner saves it by choosing an account under Pull requests below.");
      return fail("The device and project must point to the same GitHub repository.");
    }
    if (snap?.at !== params.get("at")) return fail("The device report changed. Reload and check again.", 409);
    if (!repo.trackedBranch || repo.detached || !repo.upstream || !repo.lastCommit) {
      return fail("Check the tracking branch and run phd git --fetch with the updated agent.");
    }
    branch = repo.trackedBranch;
  }

  // No repository URL, token or branch is accepted from the request.
  const credentials = forgeCredentialId ? await tokenForProject(forgeCredentialId, host, target) : null;
  if (credentials && !credentials.auth) return fail("Reconnect the project's GitHub account.", 403);
  const result = await githubReport(webUrl, credentials?.auth ?? null, branch).catch(() => null);
  if (!result?.ok || !result.data || typeof result.data !== "object") {
    return fail(!result ? "Could not check GitHub. Check the repository and try again." :
      branch ? "Check the tracked branch and the account’s Contents read permission on GitHub." :
      "Check the repository address and the GitHub account’s access to this project.", 502);
  }
  const checkedAt = new Date().toISOString();
  if (branch) {
    const data = result.data as { name?: string; commit?: { sha?: string } };
    const hash = data.commit?.sha;
    if (data.name !== branch || typeof hash !== "string" || !/^[a-f0-9]{40}$/.test(hash)) return fail("GitHub did not confirm this exact branch.", 502);
    return json({ hash, branch, checkedAt });
  }
  const languages = Object.entries(result.data)
    .filter(([k, v]) => k.length > 0 && k.length <= 64 && Number.isSafeInteger(v) && v > 0)
    .map(([name, bytes]) => ({ name, bytes }));
  return json({ languages, checkedAt });
}
