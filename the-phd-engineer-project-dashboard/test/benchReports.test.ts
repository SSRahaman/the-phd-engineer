import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

/*
  What a Frappe bench keeps when one of its apps reports alone (#card1657), and how a computer learns the project app
  (#card1659), through the real route handlers.

  >>> WHY: `phd link` in `apps/hr_tools` tied that folder to the project of its bench. From then on it stood for the whole
  bench: in Devices, in the Git report (one repository, where there were four) and in the index. `phd` stops there now.
  Versions up to 0.3.6 go on, so these requests are the ones that they send.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-bench-reports";
process.env.PHD_MODE = "hosted";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
for (const name of ["GITLAB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"]) delete process.env[name];

const { signPrincipal, readPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, resetStores } = await import("../src/lib/store");
const { getDevice, registerDevice } = await import("../src/lib/devices");
const { getIndexStamp, listGitSnapshots } = await import("../src/lib/deviceData");
const linkRoute = await import("../src/app/api/agent/link/route");
const indexRoute = await import("../src/app/api/projects/[id]/index/route");
const facetRoute = await import("../src/app/api/projects/[id]/facets/[name]/route");
const snapshotRoute = await import("../src/app/api/projects/[id]/git/snapshot/route");
const gitRoute = await import("../src/app/api/projects/[id]/git/route");
after(() => resetStores());

const LAPTOP = "dev-laptop", OFFICE = "dev-office", BENCH = "/home/alex/frappe-bench";
const ME = signPrincipal({ kind: "token", userId: "u_me", name: "me", email: null, role: "member", scopes: ["read", "write"], tokenId: "t_me", deviceId: null });
const req = (method: string, path: string, body?: unknown) => new Request("https://phd.example.com" + path, {
  method, headers: { [PRINCIPAL_HEADER]: ME, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
});
const answer = async (res: Response) => ({ status: res.status, ...(await res.json()) });
before(async () => { for (const id of [LAPTOP, OFFICE]) assert.ok(!("error" in await registerDevice({ id, name: id.slice(4) }, readPrincipal(req("GET", "/"))!))); });

let made = 0, id = "";
const project = async (patch: object = { framework: "frappe" }) => {
  const store = await getStore(), p = await store.createProject({ name: `Bench ${++made}`, slug: `bench-${made}` });
  await store.updateProject(p.id, patch);
  return p.id;
};
beforeEach(async () => { id = await project(); });

/* what `phd` sends: from the bench each app with its name, from the folder of an app only that repository, without one */
const link = async (path: string | null, more: object = {}, device = LAPTOP) => answer(await linkRoute.POST(req("POST", "/api/agent/link", { deviceId: device, projectId: id, path, ...more })));
const folder = async (device = LAPTOP) => (await getDevice(device))!.paths[id];
const address = (app: string) => `https://github.com/demo-work/${app}`;
const repo = (app: string | null, root: string, branch = "main") => ({ app, root, isRepo: true, branch, remoteUrl: address(root.split("/").pop()!) });
const git = async (repos: unknown[], device = LAPTOP) => answer(await snapshotRoute.PUT(req("PUT", `/api/projects/${id}/git/snapshot`, { deviceId: device, at: new Date().toISOString(), repos }), { params: Promise.resolve({ id }) }));
const APPS = ["frappe", "blog", "hr_tools", "sales_app"];
const wholeBench = (branch = "main") => APPS.map((a) => repo(a, `${BENCH}/apps/${a}`, branch));
const branches = async (device = LAPTOP) => (await listGitSnapshots(id)).find((s) => s.deviceId === device)?.repos.map((r) => `${r.app} ${r.branch}`);
const shown = async (app?: string) => (await (await gitRoute.GET(req("GET", `/api/projects/${id}/git${app ? `?app=${app}` : ""}`), { params: Promise.resolve({ id }) })).json()).devices.map((d: { repo: { webUrl: string } }) => d.repo.webUrl);
const facet = async (own: string[], bench = BENCH) => answer(await facetRoute.PUT(req("PUT", `/api/projects/${id}/facets/frappe`, { deviceId: LAPTOP, data: { bench, sites: [], apps: [{ name: "frappe", core: true }, ...own.map((name) => ({ name, core: false }))] } }), { params: Promise.resolve({ id, name: "frappe" }) }));
/* the tree of an app begins with the folder of its code, which has the app's name; the one of a bench with `apps` */
const index = async (root: string, more: object = {}, device = LAPTOP, ...code: string[]) => {
  const node = (name: string, children: object[] = []) => ({ name, path: "", size: 1, files: 1, children });
  const body = { deviceId: device, root, index: { sizeBytes: 1, fileCount: 1, techStack: [], libraries: [], features: [], dirTree: node("top", (code.length ? code : [root === BENCH ? "apps" : root.split("/").pop()!]).map((name) => node(name))) }, ...more };
  return answer(await indexRoute.PUT(req("PUT", `/api/projects/${id}/index`, body), { params: Promise.resolve({ id }) }));
};
const indexed = async () => (await getIndexStamp(id))?.root;

test("Devices keeps the folder of the bench when an app inside it is linked", async () => {
  await link(BENCH);
  const said = await link(`${BENCH}/apps/hr_tools`, { remoteUrl: address("hr_tools") });
  assert.equal(said.status, 200, "an older phd goes on with its other steps");
  assert.equal(await folder(), BENCH);
  // `phd` prints this line, versions before this change too
  assert.equal(said.repository, `hr_tools is a part of the bench in ${BENCH}, which is linked already. That folder stays the one of this project, and hr_tools needs no link of its own.`);
  assert.equal((await (await getStore()).getProjectInfo(id))!.repoUrl, null, "and the bench does not get the address of one app");

  await link(`${BENCH}/apps/hr_tools/`, {}, LAPTOP);
  assert.equal(await folder(), BENCH);
  await link("/home/alex/bench-2");
  assert.equal(await folder(), "/home/alex/bench-2", "the bench can move");
});

test("an app that is the project itself is linked and reports as before, also when it lies in a bench", async () => {
  const app = `${BENCH}/apps/sales_app`;
  await link(app, { remoteUrl: address("sales_app") });
  assert.equal(await folder(), app);
  assert.equal((await (await getStore()).getProjectInfo(id))!.repoUrl, address("sales_app"));
  await git([repo(null, app, "one")]);
  await git([repo(null, app, "two")]);
  assert.deepEqual(await branches(), ["null two"]);
  assert.deepEqual(await shown(), [address("sales_app")]);
  assert.equal((await index(app)).status, 200);
  assert.equal(await indexed(), app);
  // the whole bench takes the place of the app, never the other way round
  await link(BENCH);
  assert.equal(await folder(), BENCH);
});

test("the Git report of a bench stays whole when one of its apps reports alone", async () => {
  await link(BENCH);
  await git(wholeBench());
  const said = await git([repo(null, `${BENCH}/apps/hr_tools`, "new-form")]);
  assert.equal(said.status, 200, "after an error an older phd would leave out what it does next: the documentation");
  assert.deepEqual(await branches(), APPS.map((a) => `${a} main`));
  await git(wholeBench("develop"));
  assert.deepEqual(await branches(), APPS.map((a) => `${a} develop`), "the bench itself reports as before");
});

test("a clone or a worktree of an app beside its bench takes nothing from the bench", async () => {
  // An older `phd link` in `apps/hr_tools` asked to commit `.phd.json`. Every clone of that app then names the project of its
  // bench, and the hooks send the folder and the Git report of the clone as soon as somebody opens Claude there.
  await link(BENCH);
  await facet(["blog", "hr_tools", "sales_app"]);
  await git(wholeBench());
  const ref = (await (await getStore()).getProjectInfo(id))!.ref;
  for (const clone of ["/home/alex/code/hr_tools", `${BENCH}/apps/hr_tools/.claude/worktrees/fix`, "/home/alex/review"]) {
    const said = await link(clone, { remoteUrl: address("hr_tools") });
    assert.equal(said.status, 200);
    assert.equal(said.repository, `hr_tools is a part of the bench in ${BENCH}, which is linked already. That folder stays the one of this project. If the bench is gone, run phd link --unlink here, then phd link --project ${ref}.`);
    assert.equal(await folder(), BENCH, clone);
    const kept = await git([{ ...repo(null, clone, "fix"), remoteUrl: address("hr_tools") }]);
    assert.deepEqual([kept.status, kept.kept], [200, true], clone);
    assert.deepEqual(await branches(), APPS.map((a) => `${a} main`), clone);
  }
  await link("/home/alex/code/sales_app");
  assert.equal(await folder(), BENCH, "without an address the name of the folder says which app it is");
  assert.equal((await (await getStore()).getProjectInfo(id))!.repoUrl, null, "and the bench does not get the address of one app");
  assert.match((await index("/home/alex/code/hr_tools")).error, /Run phd link and then phd index in \/home\/alex\/frappe-bench/);

  await link(null);
  await link("/home/alex/code/hr_tools", { remoteUrl: address("hr_tools") });
  assert.equal(await folder(), "/home/alex/code/hr_tools", "the way out that the sentence names");
});

test("the last folder counts where it is no clone of an app, and where the computer has no bench", async () => {
  await link(BENCH);
  await git(wholeBench());
  await link("/home/alex/benches/main");
  assert.equal(await folder(), "/home/alex/benches/main", "somebody moved the bench");
  await link("/home/alex/code/hr_tools", { remoteUrl: address("hr_tools") });
  assert.equal(await folder(), "/home/alex/code/hr_tools", "the report is about a bench that is not the folder of this project any more");

  for (const clone of ["/home/sam/code/hr_tools", "/home/sam/work/hr_tools"]) {
    await link(clone, { remoteUrl: address("hr_tools") }, OFFICE);
    assert.equal(await folder(OFFICE), clone);
    assert.ok(!(await git([repo(null, clone)], OFFICE)).kept);
  }
});

test("an app that reports alone from another computer is never shown as the project app", async () => {
  await git(wholeBench());
  await git([repo(null, "/work/bench/apps/hr_tools")], OFFICE);
  assert.deepEqual(await shown(), [], "nobody chose the project app, so no repository is the project's");
  await (await getStore()).updateProject(id, { framework: "frappe", frappeApp: "sales_app" });
  assert.deepEqual(await shown(), [address("sales_app")]);
  assert.deepEqual(await shown("hr_tools"), [address("hr_tools"), address("hr_tools")], "it is that app, on both computers");
  // in a folder with any other name its address says which app it is
  await git([{ ...repo(null, "/work/people"), remoteUrl: "git@github.com:demo-work/hr_tools.git" }], OFFICE);
  assert.deepEqual(await shown(), [address("sales_app")]);
  assert.deepEqual(await shown("hr_tools"), [address("hr_tools"), address("hr_tools")]);
  // two apps of the bench can have one address, and then it says nothing
  await git([...wholeBench(), { ...repo("sales_copy", `${BENCH}/apps/sales_copy`), remoteUrl: address("sales_app") }]);
  await git([{ ...repo(null, "/work/sales"), remoteUrl: address("sales_app") }], OFFICE);
  assert.deepEqual(await shown(), [address("sales_app"), address("sales_app")]);
  // nor does an address that no bench has: it is the project app, as before
  for (const clone of ["/work/sales", "/work/apps/sales"]) {
    await git([repo(null, clone)], OFFICE);
    assert.deepEqual(new Set(await shown()), new Set([address("sales"), address("sales_app")]), clone);
  }
});

test("the index of a bench stays when one of its apps is indexed alone", async () => {
  await link(BENCH);
  await facet(["hr_tools", "sales_app"]);
  await index("/work/bench", {}, OFFICE, "apps", "hr_tools");
  assert.equal(await indexed(), "/work/bench", "a bench is one also when a folder in it has the name of an app");
  await index(BENCH);
  const refused = await index(`${BENCH}/apps/hr_tools`);
  assert.equal(refused.status, 409, "a person reads this in the terminal, and the Rust workspace of the app is not sent after it");
  assert.equal(refused.error, `This project is the whole bench, so the code of hr_tools alone does not take its place. Run phd link and then phd index in ${BENCH}. To show hr_tools only, choose Set as project app in the dashboard, under Code and Frappe`);
  assert.equal(await indexed(), BENCH);
  // from a computer that has only a clone of that app, in a folder of any name
  const clone = await index("/work/people", {}, OFFICE, "hr_tools");
  assert.deepEqual([clone.status, clone.error], [409, "This project is the whole bench, so the code of hr_tools alone does not take its place. Run phd index on a computer that has the bench. To show hr_tools only, choose Set as project app in the dashboard, under Code and Frappe"]);
  assert.equal(await indexed(), BENCH);
  // an app that nobody reported yet, in the linked bench; and a stock app, which nobody can choose
  await link(BENCH);
  assert.equal((await index(`${BENCH}/apps/new_app`, {}, LAPTOP, "src")).status, 409);
  assert.equal((await index(`${BENCH}/apps/frappe`)).error, `This project is the whole bench, so the code of frappe alone does not take its place. Run phd link and then phd index in ${BENCH}`);

  // a newer phd says that it was asked for in the bench: `phd index --app hr_tools`
  assert.equal((await index(`${BENCH}/apps/hr_tools`, { bench: BENCH })).status, 200);
  assert.equal(await indexed(), `${BENCH}/apps/hr_tools`);
});

test("the index of the project app is taken, and that of another app is not", async () => {
  await (await getStore()).updateProject(id, { framework: "frappe", frappeApp: "sales_app" });
  await facet(["hr_tools", "sales_app"]);
  assert.equal((await index(`${BENCH}/apps/sales_app`)).status, 200);
  assert.equal((await index(`${BENCH}/apps/hr_tools`)).status, 409);
  assert.equal((await index("/work/people", {}, OFFICE, "hr_tools")).status, 409);
  assert.equal(await indexed(), `${BENCH}/apps/sales_app`);
  assert.equal((await index("/work/sales", {}, OFFICE, "sales_app")).status, 200, "a clone of the project app is taken, as before");
  assert.equal((await index("/work/other", {}, OFFICE, "src")).status, 200, "and so is a folder that says nothing about its app");
});

test("a bench with one app of one's own: that app is its index, also in the first report", async () => {
  // an older phd sends the index first, and the list of the apps after it
  assert.equal((await index(`${BENCH}/apps/sales_app`)).status, 200);
  await facet(["sales_app"]);
  assert.equal((await index(`${BENCH}/apps/sales_app`)).status, 200);
});

test("the first app of one's own is the index of its bench, also when the bench reported before it was made", async () => {
  await link(BENCH);
  await facet([]);
  assert.equal((await index(BENCH)).status, 200);
  // >>> RULE: an older phd sends its list of the apps after the index. A refusal here would keep that list old, and refuse for good.
  assert.equal((await index(`${BENCH}/apps/hr_tools`)).status, 200);
  assert.equal(await indexed(), `${BENCH}/apps/hr_tools`);
  for (const stock of ["frappe", "erpnext"]) assert.equal((await index(`${BENCH}/apps/${stock}`)).status, 409, "the list has the one, and the name says it of the other");

  // with another app of one's own on the list nobody can tell the two apart, so the words say what helps
  await facet(["sales_app"]);
  const no = await index(`${BENCH}/apps/hr_tools`);
  assert.equal(no.status, 409);
  assert.match(no.error, /Run phd link and then phd index in \/home\/alex\/frappe-bench\. If that is refused too, update phd on this computer: open Connect in the dashboard$/);
});

test("a folder called apps outside a bench says nothing about an app", async () => {
  // the bench itself can lie in one
  const bench = "/srv/apps/frappe-bench";
  await link(bench);
  await facet(["hr_tools", "sales_app"], bench);
  assert.equal((await index(bench, {}, LAPTOP, "apps", "sites")).status, 200);
  assert.equal(await indexed(), bench);
  // also under the name of an app
  assert.equal((await index("/srv/apps/hr_tools", {}, OFFICE, "apps", "sites")).status, 200);

  // and so can a clone of the project app, in a folder with another name
  await (await getStore()).updateProject(id, { frappeApp: "sales_app" });
  assert.equal((await index("/work/apps/sales", {}, OFFICE, "sales_app")).status, 200);
  assert.equal(await indexed(), "/work/apps/sales");
  // a clone of another app is that app there too
  assert.equal((await index("/work/apps/people", {}, OFFICE, "hr_tools")).status, 409);
});

test("a project that never reported a bench is no bench, whatever its app is called", async () => {
  id = await project({ framework: "frappe", frappeApp: "sales_app" });
  await link("/work/apps/sales");
  assert.equal((await index("/work/apps/sales", {}, LAPTOP, "sales_app")).status, 200);
  assert.equal((await index("/work/apps/sales", {}, LAPTOP, "src")).status, 200);
  await git([repo(null, "/work/apps/sales")]);
  assert.deepEqual(await shown(), [address("sales")]);
});

test("the letters of an app's name may differ", async () => {
  await (await getStore()).updateProject(id, { frappeApp: "Sales_App" });
  await facet(["hr_tools", "sales_app"]);
  assert.equal((await index(`${BENCH}/apps/sales_app`)).status, 200);
  assert.equal((await index(`${BENCH}/apps/HR_Tools`)).status, 409);
});

test("a folder called apps in a project that is no bench changes nothing", async () => {
  id = await project({ framework: "nextjs" });
  await link("/work/shop");
  await link("/work/shop/apps/web");
  assert.equal(await folder(), "/work/shop/apps/web");
  await git([repo("a", "/work/shop/a"), repo("b", "/work/shop/b")]);
  await git([repo(null, "/work/shop/apps/web")]);
  assert.deepEqual(await branches(), ["null main"]);
  assert.equal((await index("/work/shop/apps/web")).status, 200);
});

test("the answer to a report names the project app, so that phd follows the choice of a person", async () => {
  assert.equal((await facet(["hr_tools", "sales_app"])).frappeApp, null);
  await (await getStore()).updateProject(id, { frappeApp: "sales_app" });
  assert.equal((await facet(["hr_tools", "sales_app"])).frappeApp, "sales_app");
  assert.equal((await git(wholeBench())).frappeApp, "sales_app");
});

test("what the limits of phd left out of the index is kept beside it, until an index is whole (#card1801)", async () => {
  const left = async (more: object) => { assert.equal((await index("/home/alex/shop", more)).status, 200); return (await getIndexStamp(id))?.leftOut; };
  const said = "The index names 24 of 31 features";
  assert.deepEqual(await left({ leftOut: [said, ` ${said} `] }), [said, said]);
  assert.equal(await left({}), undefined, "an older phd says nothing of it");
  for (const odd of [said, [7, null, "", " "], { 0: said }, null]) assert.equal(await left({ leftOut: odd }), undefined, JSON.stringify(odd));
  assert.equal((await left({ leftOut: Array(9).fill("w".repeat(9_000)) }))?.join("").length, 10_000);
});
