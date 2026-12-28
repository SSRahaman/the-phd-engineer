import "server-only";
import { appAccount } from "./appAccounts";
import { cardScope, textScope } from "./appScope";
import { currentWork, openWork } from "./boardWork";
import { getFrappeFacet, listGitSnapshots, repoIn, type FrappeFacet, type GitSnapshot } from "./deviceData";
import { linkedProject } from "./devices";
import { forgeRepo, type RepoAccount } from "./forgeAuth";
import { hasFramework } from "./frameworks";
import { appCodeRoot } from "./projectPaths";
import { normalizeRepoUrl, repoSlug } from "./repoUrl";
import { getStore } from "./store";
import type { Project } from "./store/types";

/*
  The services of one product, side by side (#card1611): the projects of a group, or the apps of a bench. Where each one
  lives, which account works on it, and what its computers last said.

  >>> RESTRICTION: everybody who can open the project gets these answers, and so do computers. Of an account they hold the
  LOGIN NAME, which GitHub shows on every commit. Its id, its name in the vault and its key are an owner's. An owner's page
  asks /api/settings/forge for the accounts to choose from.
  >>> Which repository and which account: `forgeRepo` decides, as for a pull request. This file only adds what a list needs.
*/

/** `gone`: the account was deleted in Settings, and the choice still names it. `login` can be missing on an account saved long ago. */
export interface ChosenAccount { state: "none" | "chosen" | "gone"; login: string | null }

export interface ServiceRow {
  projectId: string;
  /** The app of a bench this row is about. Null for a whole project. */
  app: string | null;
  name: string;
  /** Short name of the project. An app has none. */
  ref: string | null;
  role: string | null;
  /** The folder around the other services, which `phd link --all` gives this role. It can stay without an address (#card1718). */
  master: boolean;
  /** The project this table was asked for, or the project app of the bench. */
  own: boolean;
  /** An app of Frappe itself. It is read and never changed, so it has no account. */
  stock: boolean;
  version: string | null;
  /** The project that the folder of this app was linked to, when it has one of its own beside the bench. */
  project: { id: string; name: string } | null;
  /** This is a bench in a group, and nobody has chosen its project app. Its folder, branch and files are not known then. */
  needsApp: boolean;
  folder: string | null;
  webUrl: string | null;
  account: ChosenAccount;
  /** False when the folder on the computer is no Git repository. */
  isRepo: boolean;
  /** An app that is linked to another dashboard. Its commits and changed files stay there. */
  elsewhere: boolean;
  branch: string | null;
  /** Files changed and not committed. Null when nobody knows. */
  changed: number | null;
  /** Active cards outside UAT and Done. Null for a stock app. */
  openCards: number | null;
  /** Which computer said so, and when. Null when none has. */
  reported: { by: string | null; at: string } | null;
  /** Computers whose folder asks for another account than the chosen one. The folder is the one on that computer. */
  others: { computer: string; folder: string | null; login: string }[];
}
export interface Services { of: "group" | "apps"; rows: ServiceRow[] }

/** The last part of an address or the name of an app, in one spelling: `sales_app` can be in a repository `Sales-App`. */
const lastPart = (s: string) => s.split("/").pop()!.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * The app that the project's own repository and account belong to: the one that is in that repository. Null: to none of them.
 * >>> WHY not simply the project app: "Set as project app" on a second app leaves both with the first one, because an owner chose
 * the account for that repository. And a bench can be a repository itself, as `phd link --all` makes it: then they are the
 * bench's. In both cases nobody may be told that the project app has this account.
 * >>> WHY by name too, and the project app first: somebody can work in a copy (a fork) and be the last one who sent the bench.
 * The copy keeps the name, or the project's repository has the app's.
 */
export function pairHolder(p: Pick<Project, "repoUrl" | "frappeApp">, apps: BenchApp[]): string | null {
  const own = repoSlug(p.repoUrl);
  if (!own) return p.frappeApp;
  const inIt = (u: string | null) => repoSlug(u) === own, named = (s: string) => lastPart(s) === lastPart(own);
  if (p.frappeApp && named(p.frappeApp)) return p.frappeApp;
  // The strongest sign first: what was sent last counts before what another computer sent long ago. `apps` begins with the project app.
  const signs: ((a: BenchApp) => boolean)[] = [(a) => inIt(a.webUrl), (a) => named(a.name), (a) => a.webUrls.some(inIt), (a) => a.webUrls.some(named)];
  for (const sign of signs) { const app = apps.find(sign); if (app) return app.name; }
  return apps.find((a) => a.name === p.frappeApp)?.webUrl ? null : p.frappeApp;
}

/** Where a service lives, and the account an owner chose for it. `reported` is the address a computer sent for a whole project. */
function placeOf(p: Project, app: string | null, apps: BenchApp[], reported: string | null = null): { webUrl: string | null; accountId: string | null } {
  const name = app || p.frappeApp, holder = pairHolder(p, apps), mine = !name || name === holder;
  const found = apps.find((a) => a.name === name)?.webUrl ?? reported;
  // The project app without the project's pair, and an app that no computer has sent: neither is in a repository with an account.
  if (!mine && !appAccount(p, name) && (!found || name === p.frappeApp)) return { webUrl: found, accountId: null };
  const pair = forgeRepo(p, { ...normalizeRepoUrl(found), holder }, app);
  if (pair.forgeCredentialId && !pair.refused) return { webUrl: pair.webUrl, accountId: pair.forgeCredentialId };
  // The saved address comes first, as in the Git tab: both ask an owner for an account on the same repository.
  return { webUrl: (mine ? normalizeRepoUrl(p.repoUrl).webUrl : null) ?? found, accountId: null };
}

/** Says what may be told of these accounts. Each one is read once. */
async function readAccounts(ids: (string | null)[]): Promise<(id: string | null) => ChosenAccount> {
  const store = await getStore(), wanted = [...new Set(ids)].filter((id): id is string => id !== null);
  const found = new Map(await Promise.all(wanted.map(async (id) => [id, await store.getForgeCredential(id)] as const)));
  return (id) => (id === null ? { state: "none", login: null } : found.get(id) ? { state: "chosen", login: found.get(id)!.username } : { state: "gone", login: null });
}

/** Each computer that has this service, newest report first. */
const reportsOf = (p: Pick<Project, "frappeApp">, app: string | null, snaps: GitSnapshot[]) =>
  snaps.flatMap((s) => { const repo = repoIn(s, app, p.frappeApp); return repo ? [{ by: s.deviceName, at: s.at, repo }] : []; });

/** The computers sent the apps of a bench, and nobody has chosen which of them is the project's. So nothing is known of "the" repository. */
export const needsApp = (p: Pick<Project, "frappeApp">, app: string | null, snaps: GitSnapshot[]): boolean =>
  !app && !p.frappeApp && snaps.some((s) => s.repos.some((r) => r.app)) && !reportsOf(p, app, snaps).length;

/**
 * What a call for a project, or for one app of its bench, is about: the repository with its account (`forgeRepo`), the branch a
 * computer is on, and the address that is saved for it.
 * >>> WHY not from the newest report alone: a computer can have the bench without this app, and an agent before 0.3.7 sends no
 * address that is called `upstream`. The app then passed for one in the project's repository, and "merge number 12 of
 * school_app" merged number 12 of the project app. The same came of "Set as project app" on school_app, so `pairHolder` is asked.
 * When that finds no app, a repository with the name of the bench folder is the bench's own. Any other one stays the project app's:
 * that can be in a copy with another name, and an owner chose this repository for it.
 */
export async function repoOf(p: Project, app: string | null, sent?: GitSnapshot[]): Promise<{ repo: RepoAccount; branch: string | null; saved: string | null }> {
  const [snaps, facet] = await Promise.all([sent ?? listGitSnapshots(p.id), isBench(p) ? getFrappeFacet(p.id) : null]), apps = benchApps(p, facet, snaps);
  const benchItself = !!facet?.bench && !!p.repoUrl && lastPart(facet.bench) === lastPart(repoSlug(p.repoUrl) ?? "");
  const want = app?.trim() || null, holder = pairHolder(p, apps) ?? (benchItself ? null : p.frappeApp);
  const name = want ?? (appAccount(p, p.frappeApp) ? p.frappeApp : holder);
  // A computer sends no branch of the bench's own repository. The one of the project app is not it.
  const reports = !name && p.frappeApp ? [] : reportsOf(p, name, snaps).map((r) => r.repo);
  const webUrl = apps.find((a) => a.name === name)?.webUrl ?? reports.find((r) => r.webUrl)?.webUrl;
  return {
    repo: forgeRepo(p, { ...normalizeRepoUrl(webUrl), holder, bench: isBench(p) && apps.length > 0 }, want),
    branch: reports[0]?.branch ?? null,
    saved: appAccount(p, name)?.repoUrl ?? (!name || name === holder ? p.repoUrl : null),
  };
}

/** `webUrl` is the newest address, `webUrls` holds each one that a computer sent. */
export interface BenchApp { name: string; stock: boolean; version: string | null; branch: string | null; webUrl: string | null; webUrls: string[] }

/**
 * The apps of a bench, from what its computers sent. An app with a saved account stays, also when no computer has it any more.
 * Stock apps come last. Without the list of the bench, the address says which those are, as it does on the computer.
 * >>> WHY the address comes from the Git reports, then from the list: `bench get-app` calls the address `upstream`, and an
 * agent that looks for `origin` alone reports the repository without one.
 */
export function benchApps(p: Pick<Project, "frappeApp" | "appAccounts">, facet: FrappeFacet | null, snaps: GitSnapshot[]): BenchApp[] {
  const apps = new Map<string, Omit<BenchApp, "webUrls">>(facet?.apps.map((a) => [a.name, { name: a.name, stock: a.core, version: a.version, branch: a.branch, webUrl: a.webUrl }]));
  for (const { app, branch, webUrl } of snaps.flatMap((s) => s.repos)) {
    if (app && !apps.has(app)) apps.set(app, { name: app, stock: /^https:\/\/github\.com\/frappe\//i.test(webUrl ?? ""), version: null, branch, webUrl });
  }
  for (const name of Object.keys(p.appAccounts)) if (!apps.has(name)) apps.set(name, { name, stock: false, version: null, branch: null, webUrl: null });
  const rank = (a: BenchApp) => (a.name === p.frappeApp ? 0 : a.stock ? 2 : 1);
  return [...apps.values()].map((a) => {
    const webUrls = [...reportsOf(p, a.name, snaps).map((r) => r.repo.webUrl), a.webUrl].filter((u) => u !== null);
    return { ...a, webUrl: webUrls[0] ?? null, webUrls };
  }).sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : 1));
}
const isBench = (p: Project) => hasFramework(p.framework, "frappe");

type Draft = Omit<ServiceRow, "account"> & { accountId: string | null; asked: ServiceRow["others"] };

function draftOf(p: Project, app: string | null, snaps: GitSnapshot[], apps: BenchApp[], more: Pick<ServiceRow, "name" | "ref" | "role" | "own" | "openCards">): Draft {
  const reports = reportsOf(p, app, snaps), latest = reports[0] ?? null, repo = latest?.repo ?? null, known = apps.find((a) => a.name === app);
  const open = needsApp(p, app, snaps), sent = latest ?? (open ? { by: snaps[0].deviceName, at: snaps[0].at } : null);
  const { webUrl, accountId } = placeOf(p, app, apps, repo?.webUrl);
  return {
    projectId: p.id, app, stock: known?.stock ?? false, version: known?.version ?? null, project: null, needsApp: open, ...more, master: /^\s*master folder\s*$/i.test(more.role ?? ""),
    folder: repo?.root ?? appCodeRoot(p, app), webUrl, accountId: known?.stock ? null : accountId,
    isRepo: repo?.isRepo ?? true, elsewhere: !!repo?.elsewhere, branch: repo ? repo.branch : known?.branch ?? null,
    changed: repo && (repo.statusKnown || repo.changedCount > 0) ? repo.changedCount : null,
    reported: sent && { by: sent.by, at: sent.at }, others: [],
    // >>> RULE: only a computer that is in this very repository. A copy (a fork) is pushed with an account of its own, and the
    // command that would "mend" it would break that. The agent has the same rule (`otherAccount` in its lib/gitAccount.mjs).
    asked: reports.flatMap(({ by, repo: r }) => (r.account && r.webUrl && repoSlug(r.webUrl) === repoSlug(webUrl) ? [{ computer: by ?? "A computer", folder: r.root, login: r.account }] : [])),
  };
}

/**
 * One row for each project of the group, this one included (`of` = "group"), or for each app of the bench ("apps").
 * Without `of` it is the group if the project is in one, then the bench, then the project alone.
 * >>> RULE: open cards come from the list the server keeps (`currentWork`), once for each project and not once for each app.
 */
export async function projectServices(id: string, of?: string | null): Promise<Services | null> {
  const store = await getStore(), p = await store.getProjectInfo(id);
  if (!p) return null;
  const apps = of === "apps" || (of !== "group" && !p.groupId && isBench(p));
  const drafts = apps ? await appDrafts(p) : await memberDrafts(p);
  const tell = await readAccounts(drafts.map((d) => d.accountId));
  return {
    of: apps ? "apps" : "group",
    rows: drafts.map(({ accountId, asked, ...row }): ServiceRow => {
      const account = tell(accountId), chosen = account.login?.toLowerCase();
      return { ...row, account, others: chosen ? asked.filter((o) => o.login.toLowerCase() !== chosen) : [] };
    }),
  };
}

/** The apps whose folder has a project of its own (`phd link` in that folder), on any computer that sent this bench. */
async function ownProjects(p: Project, snaps: GitSnapshot[]): Promise<Map<string, { id: string; name: string }>> {
  const store = await getStore(), found = new Map<string, string>();
  await Promise.all(snaps.map(async (s) => {
    const at = await linkedProject(s.deviceId);
    for (const { app, root } of s.repos) { const id = app && root ? at(root) : null; if (app && id && id !== p.id) found.set(app, id); }
  }));
  const projects = await Promise.all([...found].map(async ([app, id]) => [app, await store.getProjectInfo(id)] as const));
  return new Map(projects.flatMap(([app, own]) => (own ? [[app, { id: own.id, name: own.name }] as const] : [])));
}

async function appDrafts(p: Project): Promise<Draft[]> {
  const [facet, snaps, work] = await Promise.all([getFrappeFacet(p.id), listGitSnapshots(p.id), currentWork(await getStore(), p.id)]);
  const projects = await ownProjects(p, snaps), apps = benchApps(p, facet, snaps);
  return apps.map((a) => {
    const draft = { ...draftOf(p, a.name, snaps, apps, { name: a.name, ref: null, role: null, own: a.name === p.frappeApp, openCards: a.stock ? null : openWork(work.boards, a.name).open.length }), project: projects.get(a.name) ?? null };
    // The list of a bench is older than the state of Git, or newer. Without a report of its repository, the list is what a computer said.
    return draft.reported || !facet?.apps.some((x) => x.name === a.name) ? draft : { ...draft, reported: { by: facet.deviceName, at: facet.at } };
  });
}

async function memberDrafts(p: Project): Promise<Draft[]> {
  const store = await getStore();
  const members = (p.groupId ? await store.getGroup(p.groupId) : null)?.members ?? [{ id: p.id, name: p.name, ref: p.ref, role: null, framework: p.framework, app: null }];
  const rows = await Promise.all(members.map(async (m): Promise<Draft[]> => {
    const project = m.id === p.id ? p : await store.getProjectInfo(m.id);
    if (!project) return [];   // deleted while the others were read
    const bench = isBench(project) ? getFrappeFacet(m.id) : Promise.resolve(null);
    const [facet, snaps, work] = await Promise.all([bench, listGitSnapshots(m.id), textScope(project, m.app, bench).then((s) => currentWork(store, m.id, cardScope(s)))]);
    return [draftOf(project, m.app, snaps, benchApps(project, facet, snaps), { name: m.name, ref: m.ref || null, role: m.role, own: m.id === p.id, openCards: work.open.length })];
  }));
  return rows.flat();
}

/* ── for a computer ───────────────────────────────────────────────────────────────────────────── */

/** `account` is a login name, or null when none is chosen. The repository is written without `https://`. */
export interface GitAccount { repository: string | null; account: string | null }
const bare = (webUrl: string | null) => webUrl?.replace(/^https?:\/\//, "") ?? null;

/** What `phd git account` compares a folder with: the project, and each app of a bench that is not Frappe's own. */
export async function agentAccounts(projectId: string): Promise<{ frappeApp: string | null; project: GitAccount; apps: Record<string, GitAccount> } | null> {
  const p = await (await getStore()).getProjectInfo(projectId);
  if (!p) return null;
  const [facet, snaps] = await Promise.all([isBench(p) ? getFrappeFacet(p.id) : null, listGitSnapshots(p.id)]);
  const all = benchApps(p, facet, snaps);
  // `project` is what the folder of the bench is compared with. When it is a repository itself, the project's own fields are its.
  const bench = p.frappeApp && !appAccount(p, p.frappeApp) && pairHolder(p, all) === null;
  const own = bench ? { webUrl: normalizeRepoUrl(p.repoUrl).webUrl, accountId: p.forgeCredentialId } : placeOf(p, null, all, reportsOf(p, null, snaps)[0]?.repo.webUrl);
  const apps = all.filter((a) => !a.stock).map((a) => ({ name: a.name, ...placeOf(p, a.name, all) }));
  const tell = await readAccounts([own.accountId, ...apps.map((a) => a.accountId)]);
  const say = (x: { webUrl: string | null; accountId: string | null }): GitAccount => ({ repository: bare(x.webUrl), account: tell(x.accountId).login });
  // `phd` asks this of every service of a product once a day. No report of a bench goes up from that folder, whose answer would name the project app.
  return { frappeApp: p.frappeApp || null, project: say(own), apps: Object.fromEntries(apps.map((a) => [a.name, say(a)])) };
}

/**
 * The same for the brief of a session, from the project it has read already: one read, and only when an account is chosen.
 * >>> WHY nothing is said of an app without an account of its own: only the reports say whether it is in the project's
 * repository, and "this folder uses another account" is worse when it is wrong than when it is missing.
 */
export async function chosenAccount(p: Project, app: string | null): Promise<GitAccount> {
  const { webUrl, accountId } = placeOf(p, app, []);
  return accountId ? { repository: bare(webUrl), account: (await readAccounts([accountId]))(accountId).login } : { repository: null, account: null };
}
