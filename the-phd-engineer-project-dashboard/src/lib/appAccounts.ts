import type { AppAccount, Project } from "./store/types";

/*
  An account for each app of a bench (#card1611): the column `projects.app_accounts`, read and written here only.

  >>> RULE: the repository and the account of an app are saved together, by an owner, for the repository that was shown at
  that moment. A device's report never moves the pair. It is the rule of `forgeRepo` (lib/forgeAuth) for the project's own
  account (security review, round two and three). `forgeRepo` is the one place that says which pair a call uses.
*/

/** The name of an app as Frappe allows it. `__proto__`, `../x` and an empty text are none. */
export const isAppName = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9_]{0,119}$/i.test(v);

/** What the column holds, field by field. Anything else that stands there, or nothing, as in a project from before it, is no account. */
export function readAppAccounts(raw: unknown): Record<string, AppAccount> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([app, v]) => {
    const { repoUrl, forgeCredentialId } = (v ?? {}) as Partial<AppAccount>;
    return isAppName(app) && repoUrl && typeof repoUrl === "string" && forgeCredentialId && typeof forgeCredentialId === "string" ? [[app, { repoUrl, forgeCredentialId }]] : [];
  }));
}

/** The pair of one app. >>> `Object.hasOwn`, because the name comes from an address, and every object has a `constructor`. */
export const appAccount = (p: Pick<Project, "appAccounts">, app: string | null | undefined): AppAccount | null =>
  app && Object.hasOwn(p.appAccounts, app) ? p.appAccounts[app] : null;

/** The address an owner or a member saved for this app, or for the project. For another app than the project's, the project's address is none. */
export const savedRepo = (p: Pick<Project, "repoUrl" | "frappeApp" | "appAccounts">, app: string | null): string | null =>
  appAccount(p, app || p.frappeApp)?.repoUrl ?? (!app || app === p.frappeApp ? p.repoUrl : null);

/** Every account a project uses, its own one first (`app` null). Settings, the renewal and the table ask this, so that none is forgotten. */
export function accountsInUse(p: Pick<Project, "repoUrl" | "githubUrl" | "forgeCredentialId" | "appAccounts">): { app: string | null; repoUrl: string | null; forgeCredentialId: string }[] {
  const own = p.forgeCredentialId ? [{ app: null, repoUrl: p.repoUrl || p.githubUrl, forgeCredentialId: p.forgeCredentialId }] : [];
  return [...own, ...Object.entries(p.appAccounts).sort(([a], [b]) => (a < b ? -1 : 1)).map(([app, pair]) => ({ app, ...pair }))];
}
