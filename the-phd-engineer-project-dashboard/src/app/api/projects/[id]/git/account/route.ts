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
 * give itself another account. (A key that an owner made with the permission Admin still changes the project's own account, by
 * PATCH on the project.) The pair is saved together, for the repository in the request, never for one from a report.
 * >>> WHY the project app without an entry of its own keeps its account in the project's own fields: the form on Overview,
 * the Git tab, `phd link` and the release before this one read those, and all of them have to show the same choice. An app
 * in another repository than the project's gets an entry, so that a bench with a repository of its own keeps its address.
 * `pairHolder` says whose those fields are: after "Set as project app" on a second app still the first one's, and nobody's in a
 * bench that is a repository itself.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await person(req, "admin"); if (who instanceof Response) return who;
  const { id } = await ctx.params;
  return withBody(async () => {
    const b = await readJson<{ app?: unknown; repoUrl?: unknown; forgeCredentialId?: unknown }>(req, { app: 1, repoUrl: 1, forgeCredentialId: 1 }, 8192);
    const account = b.forgeCredentialId, app = b.app ?? null;
    if (account !== null && (typeof account !== "string" || !account)) return fail("Choose an account, or choose that there is none.");
    if (app !== null && !isAppName(app)) return fail("That is not the name of an app. Nothing was saved.");
    const store = await getStore(), p = await store.getProjectInfo(id);
    if (!p) return fail("project not found", 404);
    const repoUrl = typeof b.repoUrl === "string" ? withoutSecrets(b.repoUrl) : null;

    const name = app ?? p.frappeApp, entry = appAccount(p, name);
    const apps = name ? benchApps(p, await getFrappeFacet(id), await listGitSnapshots(id)) : [], pair = pairHolder(p, apps);
    // Whose the project's fields are, as `repoOf` sees it: the Git tab asked with the repository from there.
    const holder = pair ?? p.frappeApp;
    if (app && app !== p.frappeApp) {
      const known = apps.find((a) => a.name === app);
      if (!known) return fail(`No computer has sent an app with the name ${app}. Run phd index in the bench folder first.`, 404);
      if (known.stock && account) return fail(`${app} is an app of Frappe itself. It is only read, so it needs no account.`);
      if (!account && !entry && app !== holder && forgeRepo(p, { ...normalizeRepoUrl(known.webUrl), holder }, app).forgeCredentialId) {
        return fail(`${app} is in the repository of the project and uses its account. Change it for ${pair ?? "the project"}.`);
      }
    }
    if (account) {
      const error = await assignmentError(account, repoUrl);
      if (error) return fail(error);
    }
    const own = !name || (name === holder && (!p.repoUrl || repoSlug(p.repoUrl) === repoSlug(repoUrl ?? entry?.repoUrl ?? p.repoUrl)));
    let saved = own ? await store.updateProject(id, account ? { repoUrl, forgeCredentialId: account } : { forgeCredentialId: null })
      : await store.setAppAccount(id, name, account && repoUrl ? { repoUrl, forgeCredentialId: account } : null);
    // An app has one choice. An entry from before it was in the project's fields would win over this one, as in the project's form.
    if (saved && own && entry) saved = await store.setAppAccount(id, name!, null);
    if (!saved) return fail("project not found", 404);
    await auditAccount(req, who, account && repoUrl ? { repoUrl, forgeCredentialId: account } : null, name ? `${p.name}, ${name}` : p.name);
    return json({ ok: true });
  });
}
