import { appAccount, isAppName } from "@/lib/appAccounts";
import { fail, json, person, readJson, withBody } from "@/lib/api";
import { getFrappeFacet, listGitSnapshots } from "@/lib/deviceData";
import { assignmentError, auditAccount, forgeRepo } from "@/lib/forgeAuth";
import { normalizeRepoUrl, repoSlug, withoutSecrets } from "@/lib/repoUrl";
import { benchApps, pairHolder } from "@/lib/services";
import { getStore } from "@/lib/store";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Choose the account that works on a service. Body: `{ app, repoUrl, forgeCredentialId }`. `app` names an app of a bench,
 * null is the project itself. `repoUrl` is the repository that was shown when the owner chose. `null` as the account takes
 * the choice away, and the project keeps its repository.
 *
 * >>> RULE (#card1611): an owner in the browser, and nobody else. A key is refused too, so neither Claude nor a computer can
 * give itself another account. The pair is saved together, for the repository in the request, never for one from a report.
 * >>> WHY the project app without an entry of its own keeps its account in the project's own fields: the form on Overview,
 * the Git tab, `phd link` and the release before this one read those, and all of them have to show the same choice. An app
 * in another repository than the project's gets an entry, so that a bench with a repository of its own keeps its address.
 * After "Set as project app" on a second app those fields still belong to the first one (`pairHolder`), and so does its choice.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await person(req, "admin"); if (who instanceof Response) return who;
  const { id } = await ctx.params;
  return withBody(async () => {
    const b = await readJson<{ app?: unknown; repoUrl?: unknown; forgeCredentialId?: unknown } | null>(req, 8192);
    const account = b?.forgeCredentialId, app = b?.app ?? null;
    if (account !== null && (typeof account !== "string" || !account)) return fail("Choose an account, or choose that there is none.");
    if (app !== null && !isAppName(app)) return fail("That is not the name of an app.");
    const store = await getStore(), p = await store.getProjectInfo(id);
    if (!p) return fail("project not found", 404);
    const repoUrl = typeof b?.repoUrl === "string" ? withoutSecrets(b.repoUrl) : null;

    const name = app ?? p.frappeApp, entry = appAccount(p, name);
    let holder = p.frappeApp;
    if (app && app !== p.frappeApp && !entry) {
      const apps = benchApps(p, await getFrappeFacet(id), await listGitSnapshots(id)), known = apps.find((a) => a.name === app);
      if (!known) return fail(`No computer has sent an app with the name ${app}. Run \`phd index\` in the bench folder first.`, 404);
      if (known.stock) return fail(`${app} is an app of Frappe itself. It is only read, so it needs no account.`);
      holder = pairHolder(p, apps);
      if (!account && app !== holder && forgeRepo(p, normalizeRepoUrl(known.webUrl), app).forgeCredentialId) {
        return fail(`${app} is in the repository of the project and uses its account. Change it for ${holder ?? "the project"}.`);
      }
    }
    if (account) {
      const error = await assignmentError(account, repoUrl);
      if (error) return fail(error);
    }
    const own = !name || (name === holder && !entry && (!p.repoUrl || !repoUrl || repoSlug(p.repoUrl) === repoSlug(repoUrl)));
    const saved = own ? await store.updateProject(id, account ? { repoUrl, forgeCredentialId: account } : { forgeCredentialId: null })
      : await store.setAppAccount(id, name, account && repoUrl ? { repoUrl, forgeCredentialId: account } : null);
    if (!saved) return fail("project not found", 404);
    await auditAccount(req, who, account && repoUrl ? { repoUrl, forgeCredentialId: account } : null, name ? `${p.name}, ${name}` : p.name);
    return json({ ok: true });
  });
}
