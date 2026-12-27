import { after, before, test } from "node:test";
import assert from "node:assert/strict";

/*
  Which repository belongs to a Frappe project (#card1579), through the real route handlers.

  >>> WHY: a bench reports one repository for each app, each with its name. A computer that linked only the app
  (`phd link` in `apps/sales_app`) reports that one repository, without a name. The Git tab asks for the
  project's app by name and got nothing, so an app that is a project of its own said "No device has reported". And a
  bench whose project app nobody had chosen showed the first app by name: Frappe's own repository, with its pull requests.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-bench-app";
process.env.PHD_MODE = "hosted";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
for (const name of ["GITLAB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"]) delete process.env[name];

const { signPrincipal, readPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, resetStores } = await import("../src/lib/store");
const { registerDevice } = await import("../src/lib/devices");
const { projectContext } = await import("../src/lib/projectContext");
const gitRoute = await import("../src/app/api/projects/[id]/git/route");
const prsRoute = await import("../src/app/api/projects/[id]/git/prs/route");
const reportRoute = await import("../src/app/api/projects/[id]/git/report/route");
const snapshotRoute = await import("../src/app/api/projects/[id]/git/snapshot/route");
after(() => resetStores());

const DEVICE = "dev-laptop";
const ME = signPrincipal({ kind: "token", userId: "u_me", name: "me", email: null, role: "member", scopes: ["read", "write"], tokenId: "t_me", deviceId: DEVICE });
const req = (path: string, body?: unknown) => new Request("https://phd.example.com" + path, {
  method: body === undefined ? "GET" : "PUT",
  headers: { [PRINCIPAL_HEADER]: ME, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const repo = (app: string | null, url: string) => ({ app, root: `/work/bench/apps/${app ?? "sales_app"}`, isRepo: true, branch: "main", remoteUrl: url, host: "github", webUrl: url });
const FRAPPE = "https://github.com/frappe/frappe", SALES = "https://github.com/demo-work/sales_app", SCHOOL = "https://github.com/demo-personal/school_app";

before(async () => { const d = await registerDevice({ id: DEVICE, name: "laptop" }, { ...readPrincipal(req("/"))!, deviceId: null }); assert.ok(!("error" in d)); });

async function project(name: string, frappeApp: string | null, repos: unknown[]) {
  const store = await getStore(), p = await store.createProject({ name, slug: name.toLowerCase().replace(" ", "-") });
  await store.updateProject(p.id, { framework: "frappe", frappeApp });
  const res = await snapshotRoute.PUT(req(`/api/projects/${p.id}/git/snapshot`, { deviceId: DEVICE, at: new Date().toISOString(), repos }), ctx(p.id));
  assert.ok(res.ok, await res.clone().text());
  return p.id;
}
const git = async (id: string, app?: string) => (await gitRoute.GET(req(`/api/projects/${id}/git${app ? `?app=${app}` : ""}`), ctx(id))).json();
const shown = async (id: string, app?: string) => (await git(id, app)).devices.map((d: { repo: { webUrl: string } }) => d.repo.webUrl);
const forge = async (id: string, app?: string) => (await (await prsRoute.GET(req(`/api/projects/${id}/git/prs${app ? `?app=${app}` : ""}`), ctx(id))).json()).forge;

test("an app that is a project of its own: its page shows the computer that reported it, by name and without", async () => {
  const id = await project("Sales", "sales_app", [repo(null, SALES)]);
  assert.deepEqual(await shown(id, "sales_app"), [SALES], "the Git tab asks for the project's app");
  assert.deepEqual(await shown(id), [SALES]);
  assert.equal((await forge(id, "sales_app")).webUrl, SALES);
  assert.equal((await forge(id, "sales_app")).currentBranch, "main");
  for (const app of [null, "sales_app"]) assert.equal((await projectContext(id, app))?.git?.repo?.webUrl, SALES, `what Claude is told, asked with ${app}`);
  // "Check GitHub" goes on to GitHub's part: this report has no tracking branch
  const res = await reportRoute.GET(req(`/api/projects/${id}/git/report?device=${DEVICE}&at=x&app=sales_app`), ctx(id));
  assert.doesNotMatch((await res.json()).error, /same GitHub repository/, "the report is found");
  // it is that one app and no other
  assert.deepEqual(await shown(id, "school_app"), []);
});

test("a bench: the project app's repository, and another app only when it is asked for", async () => {
  const id = await project("Bench", "sales_app", [repo("frappe", FRAPPE), repo("sales_app", SALES), repo("school_app", SCHOOL)]);
  assert.deepEqual(await shown(id, "sales_app"), [SALES]);
  assert.deepEqual(await shown(id), [SALES], "without a name the project's own app, not the first by name");
  assert.deepEqual(await shown(id, "school_app"), [SCHOOL]);
  assert.deepEqual(await shown(id, "gone_app"), []);
  assert.equal((await git(id)).needsApp, undefined);
});

test("a bench whose project app nobody chose has no repository of its own: Frappe's is never shown as the project's", async () => {
  const id = await project("New bench", null, [repo("frappe", FRAPPE), repo("sales_app", SALES)]);
  const answer = await git(id);
  assert.deepEqual(answer.devices, []);
  assert.equal(answer.repo.webUrl, null);
  assert.equal(answer.needsApp, true, "the page says what to do");
  assert.equal((await forge(id)).webUrl, null, "and no pull requests of the framework are listed");
  assert.equal((await projectContext(id, null))?.git?.repo ?? null, null);
  assert.deepEqual(await shown(id, "sales_app"), [SALES], "an app that is asked for is still found");
});

test("a project of any other kind is as before", async () => {
  const p = await (await getStore()).createProject({ name: "Website", slug: "website" });
  assert.equal((await git(p.id)).needsApp, undefined, "nobody has reported yet: that is another message");
  await snapshotRoute.PUT(req(`/api/projects/${p.id}/git/snapshot`, { deviceId: DEVICE, at: new Date().toISOString(), repos: [repo(null, "https://github.com/demo-work/website")] }), ctx(p.id));
  assert.deepEqual(await shown(p.id), ["https://github.com/demo-work/website"]);
});
