import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  The table of services (#card1611): what each row says, for a group of projects and for a bench. Who may see and choose an
  account is in appAccounts.test.ts, what it costs in database reads in pageReads.test.ts.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-services";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;

const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { gitSnapshots } = await import("../src/lib/store/collections");
const { sealForgeToken } = await import("../src/lib/forgeAuth");
const { saveFacet, saveGitSnapshot } = await import("../src/lib/deviceData");
const { agentAccounts } = await import("../src/lib/services");
const route = await import("../src/app/api/projects/[id]/services/route");
type Services = import("../src/lib/services").Services & { canChoose: boolean };
type Row = Services["rows"][number];
after(() => resetStores());

const store = await getStore();
const read = async (id: string, of = ""): Promise<Services> => {
  const res = await route.GET(new Request(`http://localhost/api/projects/${id}/services${of && `?of=${of}`}`, { headers: { "sec-fetch-site": "same-origin" } }), { params: Promise.resolve({ id }) });
  assert.equal(res.status, 200);
  return (await res.json()) as Services;
};
let n = 0;
const account = (username: string | null) => store.createForgeCredential({ label: `Vault ${++n}`, host: "github", tokenType: "classic", tokenEnc: sealForgeToken(`ghp_${n}`, "https://api.github.com"), tokenTail: "tail", username });
const project = (name: string, more: { repoUrl?: string; forgeCredentialId?: string; rootPath?: string } = {}) => store.createProject({ name, slug: `${name.toLowerCase().replaceAll(" ", "-")}-${++n}`, ...more });
const report = (id: string, deviceName: string, at: string, repos: Record<string, unknown>[]) => saveGitSnapshot(id, { deviceId: deviceName.replaceAll(" ", "-"), deviceName, at, repos });
const cards = async (id: string, lanes: number[], app?: string) => {
  const columns = await store.listColumns((await store.listBoards(id))[0].id);
  for (const lane of lanes) await store.createCard({ columnId: columns[lane].id, title: "A card", appRef: app });
};
const only = (row: Row, ...keys: (keyof Row)[]) => Object.fromEntries(keys.map((k) => [k, row[k]]));

test("a group has one row for each project, with what its newest computer said", async () => {
  const work = await account("demo-work");
  const backend = await project("Shop backend", { repoUrl: "git@github.com:demo-work/backend.git", forgeCredentialId: work.id }), website = await project("Shop website", { rootPath: "/shop/website" });
  const group = await store.createGroup({ name: "Shop" });
  await store.updateProject(backend.id, { groupId: group.id, groupRole: "backend" });
  await store.updateProject(website.id, { groupId: group.id, groupRole: "website" });
  await report(backend.id, "Office Mac", "2026-12-26T10:00:00.000Z", [{ root: "/work/backend", branch: "main", remoteUrl: "https://github.com/demo-work/backend", statusKnown: true, account: "demo-work" }]);
  await report(backend.id, "Laptop", "2026-12-27T10:00:00.000Z", [{ root: "/shop/backend", branch: "orders", remoteUrl: "https://github.com/demo-work/backend", statusKnown: true, changed: [{ code: "M", path: "a.ts" }], changedCount: 3, account: "Demo-Private" }]);
  await cards(backend.id, [0, 1, 2, 3, 4]);

  const { of, rows, canChoose } = await read(website.id);
  assert.deepEqual([of, canChoose, rows.map((r) => [r.name, r.own])], ["group", true, [["Shop backend", false], ["Shop website", true]]]);
  assert.deepEqual(rows[0], {
    projectId: backend.id, app: null, name: "Shop backend", ref: backend.ref, role: "backend", master: false, own: false, stock: false, version: null, project: null, needsApp: false,
    folder: "/shop/backend", webUrl: "https://github.com/demo-work/backend", account: { state: "chosen", login: "demo-work" }, isRepo: true, elsewhere: false,
    branch: "orders", changed: 3, openCards: 3, reported: { by: "Laptop", at: "2026-12-27T10:00:00.000Z" }, others: [{ computer: "Laptop", folder: "/shop/backend", login: "Demo-Private" }],
  });
  assert.deepEqual(only(rows[1], "folder", "webUrl", "account", "branch", "changed", "openCards", "reported", "others"),
    { folder: "/shop/website", webUrl: null, account: { state: "none", login: null }, branch: null, changed: null, openCards: 0, reported: null, others: [] }, "no computer has sent it");
  await store.deleteForgeCredential(work.id);
  assert.deepEqual((await read(backend.id)).rows[0].account, { state: "none", login: null });
  await store.updateProject(backend.id, { forgeCredentialId: work.id });   // as a choice looks that an older release left behind
  assert.deepEqual((await read(backend.id)).rows[0].account, { state: "gone", login: null });
});

test("a computer is named only when it surely uses another account", async () => {
  const work = await account("demo-work"), p = await project("Shop app", { repoUrl: "https://github.com/demo-work/app", forgeCredentialId: work.id });
  const same = { root: "/a", branch: "main", remoteUrl: "https://github.com/demo-work/app" };
  await report(p.id, "One", "2026-12-27T10:00:01.000Z", [{ ...same, account: "DEMO-WORK" }]);
  await report(p.id, "Two", "2026-12-27T10:00:02.000Z", [same]);
  await report(p.id, "Three", "2026-12-27T10:00:03.000Z", [{ ...same, account: "demo-private" }]);
  // As an agent before this field stored its report.
  await (await getDocStore()).set(gitSnapshots(p.id), "Four", { deviceId: "Four", deviceName: "Four", at: "2026-12-27T10:00:04.000Z", repos: [{ app: null, isRepo: true, root: "/b", branch: "main", changed: [], changedCount: 0, webUrl: same.remoteUrl }] });
  // Somebody works in a copy (a fork) of their own, with their own account, as it has to be. Of the last one nobody knows the address.
  await report(p.id, "Five", "2026-12-27T10:00:05.000Z", [{ ...same, remoteUrl: "https://github.com/demo-private/app", account: "demo-private" }]);
  await report(p.id, "Six", "2026-12-27T10:00:06.000Z", [{ ...same, remoteUrl: undefined, account: "demo-private" }]);
  const others = async () => (await read(p.id)).rows[0].others;
  assert.deepEqual(await others(), [{ computer: "Three", folder: "/a", login: "demo-private" }]);
  await store.updateProject(p.id, { forgeCredentialId: (await account(null)).id });
  assert.deepEqual([await others(), (await read(p.id)).rows[0].account], [[], { state: "chosen", login: null }], "an account without a known name accuses nobody");
  await store.updateProject(p.id, { forgeCredentialId: null });
  assert.deepEqual(await others(), []);
});

test("a bench has one row for each app: the project app first, the stock apps last and without an account", async () => {
  const work = await account("demo-work"), school = await account("demo-school"), p = await project("Demo bench", { rootPath: "/bench" });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "sales_app" });
  assert.deepEqual((await read(p.id, "apps")).rows, [], "nothing is known before a computer sends it");
  await saveFacet(p.id, "frappe", { deviceId: "d1", deviceName: "Laptop", data: { bench: "/bench", sites: [], apps: [
    { name: "frappe", version: "15.2", branch: "version-15", core: true, remoteUrl: "https://github.com/frappe/frappe" },
    { name: "school_app", version: "0.1", branch: "develop", core: false, remoteUrl: "https://github.com/demo-school/school_app" },
    { name: "sales_app", version: "1.0", branch: "main", core: false, remoteUrl: "https://github.com/demo-work/sales_app" },
    { name: "notes_app", version: "0.0.1", branch: null, core: false },
  ] } });
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [
    { app: "frappe", root: "/bench/apps/frappe", branch: "version-15", remoteUrl: "https://github.com/frappe/frappe", statusKnown: true },
    { app: "sales_app", root: "/bench/apps/sales_app", branch: "orders", remoteUrl: "https://github.com/demo-work/sales_app", statusKnown: true },
  ]);
  await store.setAppAccount(p.id, "school_app", { repoUrl: "https://github.com/demo-school/school_app", forgeCredentialId: school.id });
  await store.setAppAccount(p.id, "old_app", { repoUrl: "https://github.com/demo-work/old_app", forgeCredentialId: work.id });
  await store.updateProject(p.id, { repoUrl: "https://github.com/demo-work/sales_app", forgeCredentialId: work.id });
  await cards(p.id, [0, 1], "sales_app");
  await cards(p.id, [0, 4], "school_app");
  await cards(p.id, [0]);

  const { of, rows } = await read(p.id);
  assert.equal(of, "apps", "without a group, a bench is asked for its apps");
  assert.deepEqual(rows.map((r) => [r.name, r.own, r.stock, r.account.login, r.branch, r.openCards, r.version]), [
    ["sales_app", true, false, "demo-work", "orders", 2, "1.0"],
    ["notes_app", false, false, null, null, 0, "0.0.1"],
    ["old_app", false, false, "demo-work", null, 0, null],
    ["school_app", false, false, "demo-school", "develop", 1, "0.1"],
    ["frappe", false, true, null, "version-15", null, "15.2"],
  ]);
  assert.deepEqual(rows.map((r) => [r.webUrl, r.folder, r.reported?.by ?? null]), [
    ["https://github.com/demo-work/sales_app", "/bench/apps/sales_app", "Laptop"], [null, "/bench/apps/notes_app", "Laptop"],
    ["https://github.com/demo-work/old_app", "/bench/apps/old_app", null], ["https://github.com/demo-school/school_app", "/bench/apps/school_app", "Laptop"],
    ["https://github.com/frappe/frappe", "/bench/apps/frappe", "Laptop"],
  ]);
});

test("the project app stands in the repository its computer reported when the bench has one of its own", async () => {
  const p = await project("Bench with a repository", { repoUrl: "https://github.com/demo-work/whole-bench" });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "sales_app" });
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [{ app: "sales_app", root: "/b/apps/sales_app", branch: "main", remoteUrl: "https://github.com/demo-work/sales_app" }]);
  const row = async (of: string) => (await read(p.id, of)).rows.map((r) => [r.webUrl, r.account.login])[0];
  assert.deepEqual(await row("apps"), ["https://github.com/demo-work/sales_app", null]);
  // The account of the bench's repository is not the one of the app, and an owner can choose one for the app.
  await store.updateProject(p.id, { forgeCredentialId: (await account("demo-bench")).id });
  assert.deepEqual([await row("apps"), await row("group")], [["https://github.com/demo-work/sales_app", null], ["https://github.com/demo-work/sales_app", null]]);
  const bench = { repository: "github.com/demo-work/whole-bench", account: "demo-bench" };
  assert.deepEqual(await agentAccounts(p.id), { frappeApp: "sales_app", project: bench, apps: { sales_app: { repository: "github.com/demo-work/sales_app", account: null } } }, "the folder of the bench keeps its own");
  await store.setAppAccount(p.id, "sales_app", { repoUrl: "https://github.com/demo-work/sales_app", forgeCredentialId: (await account("demo-work")).id });
  assert.deepEqual([await row("apps"), await row("group")], [["https://github.com/demo-work/sales_app", "demo-work"], ["https://github.com/demo-work/sales_app", "demo-work"]]);
});

test("a computer that works in a copy with another name leaves the project app its account", async () => {
  const p = await project("Bench with a renamed copy", { repoUrl: "https://github.com/demo-work/sales-app", forgeCredentialId: (await account("demo-work")).id });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "sales_app" });
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [{ app: "sales_app", root: "/b/apps/sales_app", branch: "main", remoteUrl: "https://github.com/demo-private/my-copy", account: "demo-private" }]);
  const row = async () => (await read(p.id, "apps")).rows.map((r) => [r.webUrl, r.account.login, r.others]);
  assert.deepEqual(await row(), [["https://github.com/demo-work/sales-app", "demo-work", []]]);
  await store.updateProject(p.id, { forgeCredentialId: null });
  assert.deepEqual(await row(), [["https://github.com/demo-work/sales-app", null, []]], "an owner is asked for an account on the saved repository, as in the Git tab, and not on the copy");
});

test("a bench without a project app says so in the table of a group, and names the computer that sent it", async () => {
  const work = await account("demo-work"), p = await project("Bench of a group", { rootPath: "/bench" }), site = await project("Site of a group");
  const group = await store.createGroup({ name: "Bench and site" });
  await store.updateProject(p.id, { framework: "frappe", groupId: group.id });
  await store.updateProject(site.id, { groupId: group.id });
  const row = async () => only((await read(site.id)).rows.find((r) => r.projectId === p.id)!, "needsApp", "reported", "webUrl", "account");
  const nothing = { needsApp: false, reported: null, webUrl: null, account: { state: "none", login: null } };
  assert.deepEqual(await row(), nothing, "no computer has sent it");
  await report(p.id, "Laptop", "2026-12-27T09:00:00.000Z", []);
  assert.deepEqual(await row(), nothing, "a report without any app is no reason to choose one");
  const at = "2026-12-27T10:00:00.000Z", sales = "https://github.com/demo-work/sales_app";
  await report(p.id, "Laptop", at, [{ app: "sales_app", root: "/bench/apps/sales_app", branch: "main", remoteUrl: sales }, { app: "school_app", root: "/bench/apps/school_app", branch: "main", remoteUrl: "https://github.com/demo-school/school_app" }]);
  assert.deepEqual(await row(), { needsApp: true, reported: { by: "Laptop", at }, webUrl: null, account: { state: "none", login: null } });
  await store.updateProject(p.id, { repoUrl: sales, forgeCredentialId: work.id });
  assert.deepEqual(await row(), { needsApp: true, reported: { by: "Laptop", at }, webUrl: sales, account: { state: "chosen", login: "demo-work" } });
  await store.updateProject(p.id, { frappeApp: "sales_app" });
  assert.deepEqual(await row(), { needsApp: false, reported: { by: "Laptop", at }, webUrl: sales, account: { state: "chosen", login: "demo-work" } });
});

test("an account stays with the app it was chosen for when another app becomes the project app", async () => {
  const work = await account("demo-work"), at = (app: string, owner = "demo-work") => `https://github.com/${owner}/${app}`;
  const p = await project("Bench with two apps", { repoUrl: at("sales_app"), forgeCredentialId: work.id });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "sales_app" });
  const repos = (sales = at("sales_app")) => [["sales_app", sales], ["notes_app", at("notes_app")]].map(([app, remoteUrl]) => ({ app, root: `/bench/apps/${app}`, branch: "main", remoteUrl }));
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", repos());
  const rows = async (of = "apps") => (await read(p.id, of)).rows.map((r) => [r.name, r.own, r.webUrl, r.account.login]);
  const before = [["sales_app", true, at("sales_app"), "demo-work"], ["notes_app", false, at("notes_app"), null]];
  assert.deepEqual(await rows(), before);

  await store.updateProject(p.id, { frappeApp: "notes_app" });
  const after = [["notes_app", true, at("notes_app"), null], ["sales_app", false, at("sales_app"), "demo-work"]];
  assert.deepEqual(await rows(), after);
  assert.deepEqual(await rows("group"), [[p.name, true, at("notes_app"), null]], "in the table of a group, the bench is its project app");
  const notes = { repository: "github.com/demo-work/notes_app", account: null };
  assert.deepEqual(await agentAccounts(p.id), { frappeApp: "notes_app", project: notes, apps: { notes_app: notes, sales_app: { repository: "github.com/demo-work/sales_app", account: "demo-work" } } }, "a computer hears the same");
  // An older agent reports no address that is called `upstream`. The list of the bench has it.
  await report(p.id, "Laptop", "2026-12-27T11:00:00.000Z", repos().map((r) => ({ ...r, remoteUrl: undefined })));
  await saveFacet(p.id, "frappe", { data: { bench: "/bench", apps: repos().map(({ app: name, remoteUrl }) => ({ name, remoteUrl })) } });
  assert.deepEqual(await rows(), after);
  // An owner chooses an account for the new one too.
  await store.setAppAccount(p.id, "notes_app", { repoUrl: at("notes_app"), forgeCredentialId: (await account("demo-notes")).id });
  assert.deepEqual(await rows(), [["notes_app", true, at("notes_app"), "demo-notes"], after[1]]);
  await store.setAppAccount(p.id, "notes_app", null);

  // Somebody works in a copy of the repository of their own. No other app is in the project's one, so the account is still its.
  await store.updateProject(p.id, { frappeApp: "sales_app" });
  await report(p.id, "Laptop", "2026-12-27T12:00:00.000Z", repos(at("sales_app", "demo-private")));
  assert.deepEqual(await rows(), before);
});

test("an app with an address that is not called origin has a repository, and one with a project of its own names it", async () => {
  const docs = await getDocStore(), p = await project("Bench of a newcomer", { rootPath: "/bench" }), alone = await project("School alone"), gone = await project("Deleted alone");
  await store.updateProject(p.id, { framework: "frappe" });
  // `bench get-app` names the address `upstream`: the list of the bench has it, and the Git report of an older agent does not.
  await saveFacet(p.id, "frappe", { data: { bench: "/bench", apps: [{ name: "school_app", remoteUrl: "https://github.com/demo-school/school_app" }, { name: "sales_app" }, { name: "notes_app", remoteUrl: "https://github.com/demo-work/before_the_move" }] } });
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", ["school_app", "sales_app", "notes_app"].map((app) => ({ app, root: `/bench/apps/${app}`, branch: "main" })));
  await docs.set("devices", "Laptop", { name: "Laptop", paths: { [p.id]: "/bench", [alone.id]: "/Bench/apps/school_app/", [gone.id]: "/bench/apps/sales_app" } });
  // Somebody linked an app's folder to the bench's own project, as a second computer can do. That is no project of its own.
  // Its Git reports know the addresses that the list lacks or has wrong.
  await report(p.id, "Office Mac", "2026-12-27T09:00:00.000Z", ["notes_app", "sales_app"].map((app) => ({ app, root: `/work/${app}`, branch: "main", remoteUrl: `https://github.com/demo-work/${app}` })));
  await docs.set("devices", "Office-Mac", { name: "Office Mac", paths: { [p.id]: "/work/notes_app" } });
  await store.deleteProject(gone.id);
  const rows = (await read(p.id, "apps")).rows;
  assert.deepEqual(rows.map((r) => [r.name, r.webUrl, r.project]), [["notes_app", "https://github.com/demo-work/notes_app", null], ["sales_app", "https://github.com/demo-work/sales_app", null], ["school_app", "https://github.com/demo-school/school_app", { id: alone.id, name: "School alone" }]]);
});

test("an app that is linked to another dashboard keeps its row, and the row says so (#card1715)", async () => {
  const p = await project("Bench with a client");
  await store.updateProject(p.id, { framework: "frappe" });
  await report(p.id, "Laptop", "2026-12-28T10:00:00.000Z", [{ app: "client_app", root: "/bench/apps/client_app", branch: "main", elsewhere: true, remoteUrl: "https://github.com/demo-client/client_app" }, { app: "sales_app", root: "/bench/apps/sales_app", branch: "main", statusKnown: true, elsewhere: "yes" }]);
  const rows = (await read(p.id, "apps")).rows;
  assert.deepEqual(rows.map((r) => only(r, "name", "elsewhere", "changed", "webUrl")), [
    { name: "client_app", elsewhere: true, changed: null, webUrl: "https://github.com/demo-client/client_app" },
    { name: "sales_app", elsewhere: false, changed: 0, webUrl: null },
  ]);
});

test("the row of a bench in a group has the address of its project app when an older agent sends none", async () => {
  const p = await project("Older bench"), site = await project("Older site"), group = await store.createGroup({ name: "Older" });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "sales_app", groupId: group.id });
  await store.updateProject(site.id, { groupId: group.id });
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [{ app: "sales_app", root: "/bench/apps/sales_app", branch: "main" }]);
  await saveFacet(p.id, "frappe", { data: { bench: "/bench", apps: [{ name: "sales_app", remoteUrl: "https://github.com/demo-work/sales_app" }] } });
  const row = async (id: string, of: string) => (await read(id, of)).rows.find((r) => r.projectId === p.id)!.webUrl;
  assert.deepEqual([await row(p.id, "apps"), await row(site.id, "group")], ["https://github.com/demo-work/sales_app", "https://github.com/demo-work/sales_app"], "the row does not ask to publish what is on GitHub");
});

test("an app keeps its account while the newest report comes from a copy, also when it is not the project app any more", async () => {
  const at = (app: string, owner = "demo-work") => `https://github.com/${owner}/${app}`, repo = (app: string, remoteUrl: string) => ({ app, root: `/b/apps/${app}`, branch: "main", remoteUrl });
  const p = await project("Bench with a copy", { repoUrl: at("sales_app"), forgeCredentialId: (await account("demo-work")).id });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "notes_app" });
  await report(p.id, "Office Mac", "2026-12-27T09:00:00.000Z", [repo("sales_app", at("sales_app")), repo("notes_app", at("notes_app"))]);
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [repo("sales_app", at("sales_app", "mia-demo")), repo("notes_app", at("notes_app"))]);
  assert.deepEqual((await read(p.id, "apps")).rows.map((r) => [r.name, r.webUrl, r.account.login]), [["notes_app", at("notes_app"), null], ["sales_app", at("sales_app"), "demo-work"]]);
});

test("what a computer sent last says whose repository it is, before what another one sent long ago", async () => {
  const at = (app: string) => `https://github.com/demo-work/${app}`, repo = (app: string, remoteUrl: string) => ({ app, root: `/b/apps/${app}`, branch: "main", remoteUrl });
  const p = await project("Bench that was one repository", { repoUrl: at("shop"), forgeCredentialId: (await account("demo-work")).id });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "school_app" });
  await report(p.id, "Old Mac", "2026-11-01T10:00:00.000Z", [repo("sales_app", at("shop")), repo("school_app", at("shop"))]);
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [repo("sales_app", at("shop")), repo("school_app", at("school_app"))]);
  assert.deepEqual((await read(p.id, "apps")).rows.map((r) => [r.name, r.webUrl, r.account.login]), [["school_app", at("school_app"), null], ["sales_app", at("shop"), "demo-work"]]);
});

test("the project app keeps the account of a repository with its name, also when a second app is in that repository", async () => {
  const own = "https://github.com/demo-work/sales_app", p = await project("Bench with a shared repository", { repoUrl: own, forgeCredentialId: (await account("demo-work")).id });
  await store.updateProject(p.id, { framework: "frappe", frappeApp: "sales_app" });
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [["sales_app", "https://github.com/mia-demo/sales_copy"], ["sales_extra", own]].map(([app, remoteUrl]) => ({ app, root: `/b/apps/${app}`, branch: "main", remoteUrl })));
  assert.deepEqual((await read(p.id, "apps")).rows.map((r) => [r.name, r.webUrl, r.account.login]), [["sales_app", own, "demo-work"], ["sales_extra", own, "demo-work"]]);
});

test("a bench in a group can take part as one app, and the rows of a group skip a deleted project", async () => {
  const work = await account("demo-work"), bench = await project("Group bench"), site = await project("Group site"), gone = await project("Group gone");
  const group = await store.createGroup({ name: "Mixed" });
  for (const p of [bench, site, gone]) await store.updateProject(p.id, { groupId: group.id });
  await store.updateProject(bench.id, { framework: "frappe", frappeApp: "sales_app", groupAppRef: "school_app", groupId: group.id });
  await store.setAppAccount(bench.id, "school_app", { repoUrl: "https://github.com/demo-school/school_app", forgeCredentialId: work.id });
  await cards(bench.id, [0, 0], "school_app");
  await cards(bench.id, [0], "sales_app");
  await store.deleteProject(gone.id);
  const { rows } = await read(site.id);
  assert.deepEqual(rows.map((r) => [r.name, r.app, r.account.login, r.openCards]), [["Group bench", "school_app", "demo-work", 2], ["Group site", null, null, 0]]);
  assert.deepEqual((await read(bench.id)).of, "group", "a bench that is in a group is asked for the group, unless its apps are wanted");
  assert.deepEqual((await read(bench.id, "apps")).rows.map((r) => r.name), ["school_app"]);
});

test("the row of a project that is one app counts every open card, also those that name no app", async () => {
  const alone = await project("Alone in its app"), group = await store.createGroup({ name: "One app" });
  await store.updateProject(alone.id, { framework: "frappe", frappeApp: "sales_app", groupAppRef: "sales_app", groupId: group.id });
  await cards(alone.id, [0, 1]);
  await cards(alone.id, [0], "sales_app");
  assert.deepEqual((await read(alone.id)).rows.map((r) => [r.app, r.openCards]), [["sales_app", 3]]);
  // As soon as a computer reports the bench, a card without an app is one about the bench.
  await saveFacet(alone.id, "frappe", { data: { bench: "/bench", apps: [{ name: "sales_app" }, { name: "hr_tools" }] } });
  assert.deepEqual((await read(alone.id)).rows.map((r) => [r.app, r.openCards]), [["sales_app", 1]]);
});

test("the master folder of a product can stay without an address, and a service is told how to get one (#card1718)", async () => {
  const group = await store.createGroup({ name: "Kiosk" }), rows: string[] = [];
  // `phd link --all` gives the first folder this role. Somebody may have typed it.
  for (const [name, groupRole] of [["Kiosk", "master folder"], ["Kiosk screen", "screen"], ["Kiosk till", "Master folder "], ["Kiosk web", null]] as const) {
    const p = await project(name);
    await store.updateProject(p.id, { groupId: group.id, groupRole });
    await report(p.id, "Laptop", "2026-12-28T10:00:00.000Z", [{ root: `/work/${name}`, branch: "main", isRepo: true, statusKnown: true }]);
    rows.push(p.id);
  }
  assert.deepEqual((await read(rows[1])).rows.map((r) => [r.name, r.webUrl, r.master]), [["Kiosk", null, true], ["Kiosk screen", null, false], ["Kiosk till", null, true], ["Kiosk web", null, false]]);
});

test("a project that is in no group is one row, and one that is not there is not found", async () => {
  const p = await project("Alone");
  await report(p.id, "Laptop", "2026-12-27T10:00:00.000Z", [{ root: "/alone", isRepo: false }]);
  const row = async () => (await read(p.id)).rows.map((r) => [r.name, r.own, r.isRepo, r.webUrl, r.reported?.by]);
  assert.deepEqual(await row(), [["Alone", true, false, null, "Laptop"]]);
  await report(p.id, "Laptop", "2026-12-27T11:00:00.000Z", [{ root: "/alone", branch: "main", remoteUrl: "https://github.com/demo-work/alone" }]);
  assert.deepEqual(await row(), [["Alone", true, true, "https://github.com/demo-work/alone", "Laptop"]], "nobody saved an address, so it is the one the computer sent");
  const res = await route.GET(new Request("http://localhost/api/projects/nobody/services", { headers: { "sec-fetch-site": "same-origin" } }), { params: Promise.resolve({ id: "nobody" }) });
  assert.equal(res.status, 404);
});
