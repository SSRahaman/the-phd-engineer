import { after, afterEach, test } from "node:test";
import assert from "node:assert/strict";

/*
  An account for each app of a bench (#card1611), through the real route handlers, with `fetch` replaced so every
  outbound request is seen and nothing leaves the machine.

  >>> WHY most of this file is attacks: a chosen account acts on a repository. For the project's own account the rules came
  out of three security reviews (test/secForge*.test.ts). An app has an account of its own now, so each way that was closed
  there is tried here again: a report from a computer, another app's name, a member, a key, an address of another server.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-app-accounts";
process.env.PHD_MODE = "hosted";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
for (const k of ["GITLAB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"]) delete process.env[k];

const { signPrincipal, readPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, resetStores } = await import("../src/lib/store");
const { tokenTail } = await import("../src/lib/secret");
const { registerDevice } = await import("../src/lib/devices");
const { listGitSnapshots, saveFacet } = await import("../src/lib/deviceData");
const { sealForgeToken } = await import("../src/lib/forgeAuth");
const { listAudit } = await import("../src/lib/auth/audit");
const accountRoute = await import("../src/app/api/projects/[id]/git/account/route");
const agentAccounts = await import("../src/app/api/agent/accounts/route");
const servicesRoute = await import("../src/app/api/projects/[id]/services/route");
const contextRoute = await import("../src/app/api/projects/[id]/context/route");
const briefing = await import("../src/app/api/agent/briefing/route");
const projectRoute = await import("../src/app/api/projects/[id]/route");
const listRoute = await import("../src/app/api/projects/route");
const prsRoute = await import("../src/app/api/projects/[id]/git/prs/route");
const gitRoute = await import("../src/app/api/projects/[id]/git/route");
const reportRoute = await import("../src/app/api/projects/[id]/git/report/route");
const snapshotRoute = await import("../src/app/api/projects/[id]/git/snapshot/route");
const vaultRoute = await import("../src/app/api/settings/forge/route");
const vaultEntry = await import("../src/app/api/settings/forge/[id]/route");
const refRoute = await import("../src/app/api/ref/[ref]/route");
const { buildTools } = await import("../src/app/api/mcp/tools");
after(() => resetStores());

/* ── who is calling ───────────────────────────────────────────────────────────────────────── */

type Scope = "read" | "write" | "admin";
const who = (scopes: Scope[], name: string, kind: "user" | "token" = "token", deviceId: string | null = null) => () => signPrincipal({
  kind, userId: `u_${name}`, name, email: null, role: scopes.includes("admin") ? "owner" : "member",
  scopes, tokenId: kind === "token" ? `t_${name}` : null, deviceId,
});
const OWNER = who(["read", "write", "admin"], "owner", "user");
const OWNER_LAPTOP = who(["read", "write"], "owner", "token", "dev-owner-laptop");
/** A key with every permission, as Claude or a script may hold one. */
const OWNER_KEY = who(["read", "write", "admin"], "owner", "token");
const MEMBER = who(["read", "write"], "member", "user");
const MEMBER_LAPTOP = who(["read", "write"], "member", "token", "dev-member-laptop");
const READER = who(["read"], "reader", "user");

const ORIGIN = "https://phd.example.com";
function req(path: string, principal: () => string, method = "GET", body?: unknown): Request {
  return new Request(ORIGIN + path, {
    method,
    headers: { [PRINCIPAL_HEADER]: principal(), ...(body !== undefined ? { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

/* ── what left the machine ────────────────────────────────────────────────────────────────── */

let sent: { url: string; method: string; headers: Record<string, string> }[] = [];
const realFetch = globalThis.fetch;
const okJson = (data: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json", ...headers } });
function answerWith(answer: (url: string) => Response = () => okJson([])) {
  sent = [];
  globalThis.fetch = (async (u: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof u === "string" ? u : u instanceof URL ? u.href : u.url;
    sent.push({ url, method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>) } });
    return answer(url);
  }) as typeof fetch;
}
afterEach(() => { globalThis.fetch = realFetch; sent = []; for (const k of ["GITLAB_TOKEN", "GITHUB_TOKEN"]) delete process.env[k]; });
const used = (secret: string) => sent.filter((s) => Object.values(s.headers).some((v) => String(v).includes(secret))).map((s) => `${s.method} ${s.url}`);

/* ── fixtures ─────────────────────────────────────────────────────────────────────────────── */

let n = 0;
async function account(login: string, secret: string, host: "github" | "gitlab" = "github", apiOrigin = host === "github" ? "https://api.github.com" : "https://gitlab.com") {
  return (await getStore()).createForgeCredential({ label: `Vault name ${++n}`, host, tokenType: "classic", tokenEnc: sealForgeToken(secret, apiOrigin), tokenTail: tokenTail(secret), username: login });
}
async function device(id: string, name: string, principal: () => string) {
  const d = await registerDevice({ id, name }, { ...readPrincipal(req("/", principal))!, deviceId: null });
  assert.ok(!("error" in d), `registered ${id}`);
}
await device("dev-owner-laptop", "Owner laptop", OWNER_LAPTOP);
await device("dev-member-laptop", "Member laptop", MEMBER_LAPTOP);

const SALES = "https://github.com/demo-work/sales_app", SCHOOL = "https://github.com/demo-school/school_app";
const report = (id: string, principal: () => string, deviceId: string, repos: Record<string, unknown>[], at?: string) =>
  snapshotRoute.PUT(req(`/api/projects/${id}/git/snapshot`, principal, "PUT", { deviceId, at, repos }), ctx(id));
/** A bench whose computer reported two apps in two repositories. Nobody has chosen an account or a project app. */
async function bench(frappeApp: string | null = null) {
  const store = await getStore();
  const p = await store.createProject({ name: `Demo bench ${++n}`, slug: `demo-bench-${n}` });
  await store.updateProject(p.id, { framework: "frappe", frappeApp });
  const res = await report(p.id, OWNER_LAPTOP, "dev-owner-laptop", [
    { app: "frappe", root: "/bench/apps/frappe", branch: "version-15", remoteUrl: "https://github.com/frappe/frappe" },
    { app: "sales_app", root: "/bench/apps/sales_app", branch: "main", remoteUrl: SALES },
    { app: "school_app", root: "/bench/apps/school_app", branch: "develop", remoteUrl: SCHOOL },
  ]);
  assert.equal(res.status, 200);
  return p.id;
}
const choose = (id: string, body: unknown, principal = OWNER) => accountRoute.PUT(req(`/api/projects/${id}/git/account`, principal, "PUT", body), ctx(id));
const project = async (id: string) => (await (await getStore()).getProjectInfo(id))!;
type Pulls = { forge: { configured: boolean; canAct: boolean; hint?: string; currentBranch: string | null; webUrl: string | null; repoUrl: string | null; tokenLabel: string | null; assigned: Record<string, unknown> | null; availableCredentials: { id: string }[] }; prs: unknown[] };
const pulls = async (id: string, app: string | null, principal = READER) =>
  (await (await prsRoute.GET(req(`/api/projects/${id}/git/prs${app === null ? "" : `?app=${encodeURIComponent(app)}`}`, principal), ctx(id))).json()) as Pulls;
const act = (id: string, body: unknown, principal = MEMBER) => gitRoute.POST(req(`/api/projects/${id}/git`, principal, "POST", body), ctx(id));
const why = async (res: Response) => ((await res.json()) as { error?: string }).error ?? "";
const gitState = async (id: string, app: string) => ((await (await gitRoute.GET(req(`/api/projects/${id}/git?app=${app}`, MEMBER), ctx(id))).json()) as { repo: { repoUrl: string | null; host: string | null; webUrl: string | null } }).repo;

/* ── each app has its account ──────────────────────────────────────────────────────────────── */

test("each app is listed, opened and merged with its own account, on the repository chosen with it", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_APPS_WORK"), school = await account("demo-school", "ghp_APPS_SCHOOL");
  assert.equal((await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id })).status, 200);
  assert.equal((await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id })).status, 200);

  answerWith();
  for (const [app, repo] of [["sales_app", "demo-work/sales_app"], ["school_app", "demo-school/school_app"], [null, "demo-work/sales_app"]] as const) {
    sent = [];
    const { forge } = await pulls(id, app);
    assert.equal(forge.configured, true, `${app}: ${forge.hint}`);
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, new RegExp(`^https://api\\.github\\.com/repos/${repo}/pulls`));
    assert.deepEqual([used("ghp_APPS_WORK").length, used("ghp_APPS_SCHOOL").length], app === "school_app" ? [0, 1] : [1, 0]);
  }
  sent = [];
  answerWith((url) => okJson(/\/merge$/.test(url) ? { merged: true } : { html_url: "https://github.com/x", number: 4 }));
  assert.equal((await act(id, { app: "school_app", action: "pr-create", title: "Marks", base: "main" })).status, 201);
  assert.equal((await act(id, { app: "school_app", action: "pr-merge", number: 4 })).status, 200);
  assert.deepEqual(used("ghp_APPS_SCHOOL"), ["POST https://api.github.com/repos/demo-school/school_app/pulls", "PUT https://api.github.com/repos/demo-school/school_app/pulls/4/merge"]);
  assert.deepEqual(used("ghp_APPS_WORK"), []);
});

/* ── the attacks ───────────────────────────────────────────────────────────────────────────── */

test("attack: a report of a computer cannot move the repository an app's account acts on", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_ATTACK_REPORT");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  // A member's own computer, claiming a far-future time, says the app lives in another repository.
  assert.equal((await report(id, MEMBER_LAPTOP, "dev-member-laptop", [{ app: "sales_app", root: "/x", branch: "theirs", remoteUrl: "https://github.com/victim-org/prod-private" }], "2099-01-01T00:00:00.000Z")).status, 200);

  answerWith((url) => okJson(/\/merge$/.test(url) ? { merged: true } : []));
  assert.equal((await pulls(id, "sales_app")).forge.webUrl, SALES);
  await act(id, { app: "sales_app", action: "pr-merge", number: 7 });
  assert.ok(sent.length >= 2);
  assert.ok(sent.every((s) => s.url.startsWith("https://api.github.com/repos/demo-work/sales_app/")), JSON.stringify(sent.map((s) => s.url)));

  // "Check GitHub" compares that report with the repository of the app, and asks nothing about the other one.
  sent = [];
  const at = (await listGitSnapshots(id)).find((s) => s.deviceId === "dev-member-laptop")!.at;
  const res = await reportRoute.GET(req(`/api/projects/${id}/git/report?device=dev-member-laptop&at=${encodeURIComponent(at)}&app=sales_app`, MEMBER), ctx(id));
  assert.equal(res.status, 400);
  assert.deepEqual(sent, []);
});

test("attack: another app's name gets neither the account nor the repository", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_ATTACK_NAME");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  // Another app, and one that a member's computer reports in the very repository of sales_app.
  await report(id, MEMBER_LAPTOP, "dev-member-laptop", [{ app: "zz", root: "/z", branch: "zz-branch", remoteUrl: SALES }]);
  answerWith();
  for (const app of ["school_app", "zz", "SALES_APP", "nobody", "__proto__", "constructor", "toString", "hasOwnProperty", "../sales_app", "sales_app/../sales_app", ""]) {
    const { forge } = await pulls(id, app, MEMBER);
    assert.equal(forge.configured, false, `?app=${app}`);
    assert.equal((await act(id, { app, action: "pr-merge", number: 1 })).ok, false, `merge as ${app}`);
  }
  assert.deepEqual(used("ghp_ATTACK_NAME"), []);
});

test("attack: the project's own account is not used for another app, and an app's not for the project", async () => {
  const id = await bench("sales_app");
  const own = await account("demo-work", "ghp_ATTACK_OWN"), school = await account("demo-school", "ghp_ATTACK_SCHOOL");
  await (await getStore()).updateProject(id, { repoUrl: SALES, forgeCredentialId: own.id });
  answerWith();
  const before = await pulls(id, "school_app", MEMBER);
  assert.equal(before.forge.configured, false);
  assert.match(before.forge.hint ?? "", /another repository/);
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id });
  await pulls(id, "school_app", MEMBER);
  assert.deepEqual(used("ghp_ATTACK_OWN"), []);
  sent = [];
  await pulls(id, null, MEMBER);
  assert.deepEqual(used("ghp_ATTACK_SCHOOL"), []);
  assert.equal(used("ghp_ATTACK_OWN").length, 1);
});

test("attack: only an owner in the browser chooses. A member, a guest's key, a computer and Claude are refused", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_ATTACK_WHO");
  const body = { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: work.id };
  for (const [name, principal] of Object.entries({ MEMBER, READER, MEMBER_LAPTOP, OWNER_LAPTOP, OWNER_KEY })) {
    for (const sentBody of [body, { app: null, repoUrl: SALES, forgeCredentialId: work.id }, { app: "school_app", forgeCredentialId: null }]) {
      const res = await choose(id, sentBody, principal);
      assert.equal(res.status, 403, name);
      assert.ok(!(await res.text()).includes("demo-work"), "the answer names no account");
    }
  }
  const p = await project(id);
  assert.deepEqual([p.appAccounts, p.forgeCredentialId, p.repoUrl], [{}, null, null]);
  const noOne = await accountRoute.PUT(new Request(`${ORIGIN}/api/projects/${id}/git/account`, { method: "PUT", body: JSON.stringify(body) }), ctx(id));
  assert.equal(noOne.status, 401);
});

test("attack: a member who saves the project changes no app's account or repository", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_ATTACK_PATCH");
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: work.id });
  const kept = (await project(id)).appAccounts;
  assert.deepEqual(kept, { school_app: { repoUrl: SCHOOL, forgeCredentialId: work.id } });
  const evil = { school_app: { repoUrl: "https://github.com/victim-org/prod-private", forgeCredentialId: work.id } };
  for (const principal of [MEMBER, OWNER]) {
    for (const body of [{ appAccounts: evil }, { app_accounts: JSON.stringify(evil) }, { appAccounts: "" }, { repoUrl: "https://github.com/victim-org/prod-private", description: "x" }, { frappeApp: "school_app" }]) {
      const res = await projectRoute.PATCH(req(`/api/projects/${id}`, principal, "PATCH", body), ctx(id));
      assert.equal(res.status, "appAccounts" in body || "app_accounts" in body ? 400 : 200, JSON.stringify(body));
      assert.deepEqual((await project(id)).appAccounts, kept, JSON.stringify(body));
    }
  }
  answerWith();
  await pulls(id, null, MEMBER);
  assert.deepEqual(sent.map((s) => s.url.split("?")[0]), ["https://api.github.com/repos/demo-school/school_app/pulls"]);
});

test("attack: names, addresses and accounts that are refused, with nothing stored", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_ATTACK_BAD"), lab = await account("demo-lab", "glpat_ATTACK_BAD", "gitlab"), corp = await account("demo-corp", "glpat_ATTACK_CORP", "gitlab", "https://gitlab.example.com");
  const removed = await account("demo-gone", "ghp_ATTACK_GONE");
  await (await getStore()).deleteForgeCredential(removed.id);
  const ok = { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id };
  const refused: Record<string, unknown> = {
    "a prototype's name": { ...ok, app: "__proto__" }, "a way out of the folder": { ...ok, app: "../x" }, "no name": { ...ok, app: "" }, "a number": { ...ok, app: 7 }, "a list": { ...ok, app: ["sales_app"] },
    "a long name": { ...ok, app: "a".repeat(200) }, "an app no computer has": { ...ok, app: "ghost_app" }, "an inherited name": { ...ok, app: "constructor" }, "a stock app": { ...ok, app: "frappe", repoUrl: "https://github.com/frappe/frappe" },
    "an account of another provider": { ...ok, forgeCredentialId: lab.id }, "an account of another server": { ...ok, repoUrl: "https://gitlab.com/demo/x", forgeCredentialId: corp.id },
    "a deleted account": { ...ok, forgeCredentialId: removed.id }, "no such account": { ...ok, forgeCredentialId: "cred-1" }, "an account that is no text": { ...ok, forgeCredentialId: { id: work.id } },
    "no account said": { app: "sales_app", repoUrl: SALES }, "no address": { ...ok, repoUrl: "" }, "an address that is no text": { ...ok, repoUrl: [SALES] }, "an owner's page": { ...ok, repoUrl: "https://github.com/demo-work" },
    "another server that sounds alike": { ...ok, repoUrl: "https://github.com.evil.example/demo-work/sales_app" }, "an address that climbs": { ...ok, repoUrl: "https://github.com/demo-work/../user" },
  };
  for (const [what, body] of Object.entries(refused)) {
    const res = await choose(id, body);
    assert.ok(res.status === 400 || res.status === 404, `${what}: ${res.status}`);
    assert.ok((await why(res)).length > 10, `${what} says why`);
  }
  assert.deepEqual((await project(id)).appAccounts, {});
  assert.equal((await project(id)).forgeCredentialId, null);
  assert.equal((await choose("nobody", ok)).status, 404);
  assert.equal(({} as Record<string, unknown>).repoUrl, undefined, "nothing reached the prototype of all objects");
});

test("attack: a key in the address is not stored, not served and not in the log", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_ATTACK_URL");
  const res = await choose(id, { app: "sales_app", repoUrl: "https://demo:ghp_PASTED_KEY@github.com/demo-work/sales_app?token=ghp_PASTED_KEY#x", forgeCredentialId: work.id });
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes("ghp_"));
  assert.deepEqual((await project(id)).appAccounts.sales_app.repoUrl, SALES);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!JSON.stringify(await listAudit(500)).includes("ghp_"));
});

test("attack: a deleted account acts nowhere, and no other account takes its place", async () => {
  const id = await bench("sales_app");
  const store = await getStore();
  const own = await account("demo-work", "ghp_GONE_OWN"), school = await account("demo-school", "ghp_GONE_SCHOOL");
  await store.updateProject(id, { repoUrl: SALES, forgeCredentialId: own.id });
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id });
  const entry = (await project(id)).appAccounts.school_app;
  await store.deleteForgeCredential(school.id);
  assert.deepEqual((await project(id)).appAccounts, {}, "this release takes the entry away with the account");
  // The release before this one knows of no entries, and leaves it behind.
  await store.setAppAccount(id, "school_app", entry);
  process.env.GITHUB_TOKEN = "ghp_GONE_ENV";
  answerWith();
  const { forge } = await pulls(id, "school_app", OWNER);
  assert.equal(forge.configured, false);
  assert.match(forge.hint ?? "", /unavailable/);
  assert.equal((await act(id, { app: "school_app", action: "pr-merge", number: 1 }, OWNER)).status, 400);
  assert.deepEqual(sent, [], "neither the project's own account nor the server's token was used");
});

test("a project from before this change works as it did", async () => {
  const id = await bench("sales_app");
  const own = await account("demo-work", "ghp_BEFORE");
  await (await getStore()).updateProject(id, { repoUrl: SALES, forgeCredentialId: own.id });
  const p = await project(id);
  assert.deepEqual(p.appAccounts, {});
  answerWith();
  assert.equal((await pulls(id, null)).forge.configured, true);
  assert.equal((await pulls(id, "sales_app")).forge.configured, true);
  assert.equal((await pulls(id, "school_app")).forge.configured, false);
});

/* ── what the choice does ──────────────────────────────────────────────────────────────────── */

test("the account of the project app is the project's own, so the form, the Git tab and the release before show the same", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_OWN_1"), other = await account("demo-two", "ghp_OWN_2");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  let p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], [SALES, work.id, {}]);
  // Taking it away keeps the repository, as the Git tab did.
  await choose(id, { app: "sales_app", forgeCredentialId: null });
  p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId], [SALES, null]);
  // The bench itself lives in a repository of its own: the app gets an entry, and the bench keeps its address.
  await (await getStore()).updateProject(id, { repoUrl: "https://github.com/demo-work/whole-bench" });
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], ["https://github.com/demo-work/whole-bench", null, { sales_app: { repoUrl: SALES, forgeCredentialId: work.id } }]);
  // An entry stays an entry when it is changed, and without a name the project app is meant.
  await choose(id, { app: null, repoUrl: SALES, forgeCredentialId: other.id });
  assert.deepEqual((await project(id)).appAccounts, { sales_app: { repoUrl: SALES, forgeCredentialId: other.id } });
  await choose(id, { app: "sales_app", forgeCredentialId: null });
  assert.deepEqual((await project(id)).appAccounts, {});
});

test("when another app is the project app now, the first one still changes its account and gives it back", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_MOVED_1"), other = await account("demo-two", "ghp_MOVED_2"), school = await account("demo-school", "ghp_MOVED_3");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await projectRoute.PATCH(req(`/api/projects/${id}`, MEMBER, "PATCH", { frappeApp: "school_app" }), ctx(id));
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id });
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: other.id });
  let p = await project(id);
  const entry = { school_app: { repoUrl: SCHOOL, forgeCredentialId: school.id } };
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], [SALES, other.id, entry], "the replaced account is left nowhere");
  answerWith();
  for (const app of ["sales_app", "school_app", null]) await pulls(id, app);
  assert.deepEqual([used("ghp_MOVED_1").length, used("ghp_MOVED_2").length, used("ghp_MOVED_3").length], [0, 1, 2]);
  assert.equal((await choose(id, { app: "sales_app", forgeCredentialId: null })).status, 200);
  p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], [SALES, null, entry]);
});

test("without a project app, the app in the project's repository changes the project's account and gives it back", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_NOAPP_1"), other = await account("demo-two", "ghp_NOAPP_2");
  const login = async () => ((await (await servicesRoute.GET(req(`/api/projects/${id}/services?of=apps`, READER), ctx(id))).json()) as { rows: { name: string; account: { login: string | null } }[] }).rows.find((r) => r.name === "sales_app")!.account.login;
  await (await getStore()).updateProject(id, { repoUrl: SALES, forgeCredentialId: work.id });
  assert.equal(await login(), "demo-work");
  assert.equal((await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: other.id })).status, 200);
  assert.equal(await login(), "demo-two");
  assert.equal((await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: null })).status, 200);
  assert.equal(await login(), null, "the account of before does not come back");
  const p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], [SALES, null, {}]);
});

test("an account that was chosen before the project had a repository is taken away at once, and no second one is under it", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_TWICE_1"), other = await account("demo-two", "ghp_TWICE_2");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await projectRoute.PATCH(req(`/api/projects/${id}`, MEMBER, "PATCH", { frappeApp: "sales_app" }), ctx(id));
  // `phd link` saves the repository and the account of the project by itself.
  await (await getStore()).updateProject(id, { repoUrl: SALES, forgeCredentialId: work.id });
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: other.id });
  let p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], [SALES, other.id, {}], "the form on Overview shows the same choice");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: null });
  p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], [SALES, null, {}]);
});

test("a computer that has the bench without an app does not bring another app's pull requests", async () => {
  const id = await bench("sales_app"), store = await getStore();
  const own = await account("demo-work", "ghp_ABSENT");
  await store.updateProject(id, { repoUrl: SALES, forgeCredentialId: own.id });
  // The newest report comes from a computer that has no school_app.
  await report(id, MEMBER_LAPTOP, "dev-member-laptop", [{ app: "sales_app", root: "/b/apps/sales_app", branch: "main", remoteUrl: SALES }]);
  assert.equal((await listGitSnapshots(id))[0].deviceId, "dev-member-laptop");
  const refused = async () => {
    answerWith();
    const { forge } = await pulls(id, "school_app", MEMBER);
    assert.equal(forge.configured, false);
    assert.match(forge.hint ?? "", /another repository, github\.com\/demo-school\/school_app/);
    assert.match(await why(await act(id, { app: "school_app", action: "pr-merge", number: 12 })), /another repository/);
    assert.deepEqual(sent, [], "number 12 of sales_app is not merged for school_app");
  };
  await refused();
  assert.deepEqual([await gitState(id, "school_app"), await gitState(id, "sales_app")], [{ repoUrl: null, host: "github", webUrl: SCHOOL }, { repoUrl: SALES, host: "github", webUrl: SALES }], "phd_git_status names the repository of the app it was asked for");
  // An agent before 0.3.7 sends no address that is called `upstream`. The list of the bench has it.
  await report(id, OWNER_LAPTOP, "dev-owner-laptop", [{ app: "sales_app", root: "/bench/apps/sales_app", branch: "main", remoteUrl: SALES }, { app: "school_app", root: "/bench/apps/school_app", branch: "develop" }]);
  await saveFacet(id, "frappe", { data: { bench: "/bench", apps: [{ name: "sales_app", remoteUrl: SALES }, { name: "school_app", remoteUrl: SCHOOL }] } });
  await refused();
  answerWith();
  assert.equal((await pulls(id, "sales_app", MEMBER)).forge.configured, true);
});

test("a new project app gets no pull requests of the one before it, and an owner chooses for it in the Git tab", async () => {
  const id = await bench("sales_app"), store = await getStore();
  const work = await account("demo-work", "ghp_NEXT_1"), school = await account("demo-school", "ghp_NEXT_2"), lab = await account("demo-lab", "glpat_NEXT_3", "gitlab");
  await store.updateProject(id, { repoUrl: SALES, forgeCredentialId: work.id });
  await projectRoute.PATCH(req(`/api/projects/${id}`, MEMBER, "PATCH", { frappeApp: "school_app" }), ctx(id));
  answerWith((url) => okJson(/\/merge$/.test(url) ? { merged: true } : []));
  const { forge } = await pulls(id, "school_app", OWNER);
  assert.deepEqual([forge.configured, forge.repoUrl], [false, null]);
  assert.match(forge.hint ?? "", /another repository, github\.com\/demo-school\/school_app/);
  assert.ok(forge.availableCredentials.some((c) => c.id === school.id) && !forge.availableCredentials.some((c) => c.id === lab.id), "to choose from: accounts for its own repository");
  for (const body of [{ action: "pr-merge", number: 12 }, { action: "pr-create", title: "Marks", base: "main" }]) assert.match(await why(await act(id, { app: "school_app", ...body })), /another repository/);
  assert.deepEqual(sent, [], "number 12 of sales_app is not merged for school_app");
  // The Git tab shows the address of the new one, and sends that one with the account.
  const shown = await gitState(id, "school_app");
  assert.deepEqual([shown.repoUrl, shown.webUrl], [null, SCHOOL]);
  assert.equal((await choose(id, { app: "school_app", repoUrl: shown.webUrl, forgeCredentialId: school.id })).status, 200);
  const p = await project(id);
  assert.deepEqual([p.repoUrl, p.forgeCredentialId, p.appAccounts], [SALES, work.id, { school_app: { repoUrl: SCHOOL, forgeCredentialId: school.id } }]);
  for (const app of ["school_app", "sales_app"]) assert.equal((await pulls(id, app)).forge.configured, true, app);
  assert.deepEqual([used("ghp_NEXT_2"), used("ghp_NEXT_1")].map((all) => all.map((u) => u.split("?")[0])), [["GET https://api.github.com/repos/demo-school/school_app/pulls"], ["GET https://api.github.com/repos/demo-work/sales_app/pulls"]]);
});

test("Check GitHub says what to do for a new project app, and asks nothing about a repository that nobody saved", async () => {
  const id = await bench("sales_app"), store = await getStore();
  await store.updateProject(id, { repoUrl: SALES, forgeCredentialId: (await account("demo-work", "ghp_CHECK")).id });
  await projectRoute.PATCH(req(`/api/projects/${id}`, MEMBER, "PATCH", { frappeApp: "school_app" }), ctx(id));
  const at = (await listGitSnapshots(id))[0].at, check = (app: string) => reportRoute.GET(req(`/api/projects/${id}/git/report?app=${app}&device=dev-owner-laptop&at=${at}`, MEMBER), ctx(id));
  answerWith(() => okJson({}));
  assert.match(await why(await check("school_app")), /No repository is saved for this app yet\. An owner saves it by choosing an account under Pull requests/);
  assert.match(await why(await check("sales_app")), /tracking branch/, "the app with the address gets as far as before");
  assert.deepEqual(sent, []);
});

test("a bench that is a repository itself lends its account to no app, not even to the project app", async () => {
  const id = await bench("sales_app"), whole = "https://github.com/demo-work/whole-bench";
  await (await getStore()).updateProject(id, { repoUrl: whole, forgeCredentialId: (await account("demo-work", "ghp_WHOLE")).id });
  await saveFacet(id, "frappe", { data: { bench: "/Users/demo/whole-bench", apps: [] } });
  answerWith((url) => okJson(/\/merge$/.test(url) ? { merged: true } : []));
  for (const app of ["sales_app", "school_app"]) {
    assert.match((await pulls(id, app, MEMBER)).forge.hint ?? "", /github\.com\/demo-work\/whole-bench\. This app is in another repository/, app);
    assert.equal((await act(id, { app, action: "pr-merge", number: 3 })).status, 400, app);
  }
  assert.deepEqual([(await gitState(id, "sales_app")).webUrl, sent], [SALES, []]);
  assert.equal((await pulls(id, null, MEMBER)).forge.currentBranch, null, "no computer sends the branch of the bench");
  assert.deepEqual(sent.map((s) => s.url.split("?")[0]), ["https://api.github.com/repos/demo-work/whole-bench/pulls"], "without the name of an app it is the bench");
  // A project app in a copy with another name looks alike. An owner chose this repository for it, so its pull requests stay.
  await saveFacet(id, "frappe", { data: { bench: "/Users/demo/frappe-bench", apps: [] } });
  assert.equal((await pulls(id, "sales_app", MEMBER)).forge.configured, true);
});

test("a name that no computer has sent, and an app without an address, get no pull requests of another app", async () => {
  const id = await bench("sales_app"), store = await getStore();
  await store.updateProject(id, { repoUrl: SALES, forgeCredentialId: (await account("demo-work", "ghp_NAMES")).id });
  await report(id, MEMBER_LAPTOP, "dev-member-laptop", [{ app: "sales_app", root: "/b/apps/sales_app", branch: "main", remoteUrl: SALES }, { app: "notes_app", root: "/b/apps/notes_app", branch: "main" }]);
  answerWith((url) => okJson(/\/merge$/.test(url) ? { merged: true } : []));
  for (const app of ["scool_app", "School_App", "notes_app"]) {
    assert.match((await pulls(id, app, MEMBER)).forge.hint ?? "", /No computer has sent an address for this app/, app);
    assert.match(await why(await act(id, { app, action: "pr-merge", number: 12 })), /No computer has sent an address/, app);
  }
  assert.deepEqual(sent, [], "number 12 of sales_app is merged for no other name");
  // A bench that nobody has linked: there is no list a name could be missing in, so it is the project's repository as before.
  const alone = await store.createProject({ name: `Unlinked bench ${++n}`, slug: `unlinked-${n}`, repoUrl: SALES, forgeCredentialId: (await account("demo-work", "ghp_NAMES_2")).id });
  await store.updateProject(alone.id, { framework: "frappe" });
  assert.equal((await pulls(alone.id, "sales_app", MEMBER)).forge.configured, true);
});

test("what an owner saves in the project's form later wins over an entry for the same repository", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_FORM_1"), other = await account("demo-two", "ghp_FORM_2");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: work.id });
  await projectRoute.PATCH(req(`/api/projects/${id}`, MEMBER, "PATCH", { frappeApp: "sales_app" }), ctx(id));
  assert.equal(Object.keys((await project(id)).appAccounts).length, 2, "choosing the project app changes no account");
  const saved = await projectRoute.PATCH(req(`/api/projects/${id}`, OWNER, "PATCH", { repoUrl: SALES, forgeCredentialId: other.id }), ctx(id));
  assert.equal(saved.status, 200);
  answerWith();
  await pulls(id, "sales_app");
  assert.equal(used("ghp_FORM_2").length, 1);
  assert.deepEqual(used("ghp_FORM_1"), []);
  assert.deepEqual(Object.keys((await project(id)).appAccounts), ["school_app"], "another app keeps its account");
});

test("two owners who choose for two apps in the same moment lose nothing", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_TWO_1"), school = await account("demo-school", "ghp_TWO_2");
  const both = await Promise.all([
    choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id }), choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id }),
  ]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.deepEqual((await project(id)).appAccounts, { sales_app: { repoUrl: SALES, forgeCredentialId: work.id }, school_app: { repoUrl: SCHOOL, forgeCredentialId: school.id } });
});

test("the audit log says who chose which account for which app, also in the project's form", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_AUDIT");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await choose(id, { app: "sales_app", forgeCredentialId: null });
  await projectRoute.PATCH(req(`/api/projects/${id}`, OWNER, "PATCH", { repoUrl: SCHOOL, forgeCredentialId: work.id }), ctx(id));
  await projectRoute.PATCH(req(`/api/projects/${id}`, OWNER, "PATCH", { description: "no change of the account" }), ctx(id));
  await new Promise((r) => setTimeout(r, 20));
  const { name } = await project(id);
  const log = (await listAudit(500)).filter((e) => e.event === "git.account" && e.detail?.includes(name)).reverse();
  assert.deepEqual(log.map((e) => [e.actor, e.detail]), [
    ["owner", `demo-work on github.com/demo-work/sales_app, for ${name}, sales_app`],
    ["owner", `No account, for ${name}, sales_app`],
    ["owner", `demo-work on github.com/demo-school/school_app, for ${name}`],
  ]);
});

test("Settings names each app that uses an account, and deleting the account frees them all", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_LIST_1"), school = await account("demo-school", "ghp_LIST_2");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: work.id });
  const list = async () => ((await (await vaultRoute.GET(req("/api/settings/forge?projects=1", OWNER))).json()) as { projects: { id: string; name: string; app?: string; credentialId: string }[] }).projects.filter((p) => p.id === id);
  const { name } = await project(id);
  assert.deepEqual(await list(), [{ id, name, credentialId: work.id }, { id, name: `${name}, school_app`, app: "school_app", credentialId: work.id }]);
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id });
  assert.equal((await vaultEntry.DELETE(req(`/api/settings/forge/${work.id}`, OWNER, "DELETE"), ctx(work.id))).status, 200);
  assert.deepEqual((await list()).map((p) => p.app), ["school_app"], "the other account stays where it was");
});

test("an account is renewed only when it can still read the repository of every app that uses it", async () => {
  const id = await bench();
  const work = await account("demo-work", "ghp_RENEW_OLD");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: work.id });
  let schoolOpen = false;
  answerWith((url) => url.endsWith("/user") ? okJson({ id: 49, login: "demo-work" }, { "x-oauth-scopes": "repo" })
    : url.includes("/school_app/") && !schoolOpen ? new Response("{}", { status: 404 }) : okJson([]));
  const renew = () => vaultEntry.PATCH(req(`/api/settings/forge/${work.id}`, OWNER, "PATCH", { token: "ghp_RENEW_NEW", tokenType: "classic" }), ctx(work.id));
  const refused = await renew();
  assert.equal(refused.status, 403);
  assert.match(await why(refused), /demo-school\/school_app/);
  schoolOpen = true;
  assert.equal((await renew()).status, 200);
  assert.ok(sent.some((s) => s.url.includes("/demo-work/sales_app/")) && sent.some((s) => s.url.includes("/demo-school/school_app/")));
});

test("languages and Check GitHub use the account and the repository of the app", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_REPORT_1"), school = await account("demo-school", "ghp_REPORT_2");
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id });
  answerWith(() => okJson({ Python: 10 }));
  for (const app of ["school_app", null]) await reportRoute.GET(req(`/api/projects/${id}/git/report${app ? `?app=${app}` : ""}`, READER), ctx(id));
  assert.deepEqual(used("ghp_REPORT_2"), ["GET https://api.github.com/repos/demo-school/school_app/languages"]);
  assert.deepEqual(used("ghp_REPORT_1"), ["GET https://api.github.com/repos/demo-work/sales_app/languages"]);
});

/* ── who sees what ─────────────────────────────────────────────────────────────────────────── */

test("a member sees the login name of the chosen account, and nothing else of the vault", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_SEEN_1"), spare = await account("demo-spare", "ghp_SEEN_2");
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: work.id });
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  answerWith();
  const secrets = [work.id, spare.id, work.label, spare.label, "demo-spare", "ghp_", "appAccounts", "api.github.com"];
  const { ref } = await project(id);
  const byRef = (principal: () => string) => refRoute.GET(req(`/api/ref/${ref}`, principal), { params: Promise.resolve({ ref }) });
  for (const principal of [MEMBER, READER, MEMBER_LAPTOP]) {
    const texts = [
      JSON.stringify(await pulls(id, "school_app", principal)), JSON.stringify(await pulls(id, null, principal)),
      await (await projectRoute.GET(req(`/api/projects/${id}`, principal), ctx(id))).text(),
      await (await listRoute.GET(req("/api/projects", principal))).text(),
      await (await agentAccounts.GET(req(`/api/agent/accounts?project=${id}`, principal))).text(),
      await (await briefing.GET(req(`/api/agent/briefing?project=${id}&app=school_app`, principal))).text(),
      await (await servicesRoute.GET(req(`/api/projects/${id}/services?of=apps`, principal), ctx(id))).text(),
      await (await contextRoute.GET(req(`/api/projects/${id}/context`, principal), ctx(id))).text(),
      await (await byRef(principal)).text(),
      JSON.stringify(await buildTools({ origin: ORIGIN, headers: { [PRINCIPAL_HEADER]: principal() } }).find((t) => t.name === "phd_resolve_ref")!.run({ ref: `#${ref}` })),
    ];
    for (const at of [8, 9]) assert.equal(JSON.parse(texts[at]).entity.id, id, "the short name still gives the project");
    for (const s of secrets) texts.forEach((t, i) => assert.ok(!t.includes(s), `answer ${i} holds ${s}`));
    assert.match(texts[0], /demo-work/);
    assert.equal(JSON.parse(texts[6]).canChoose, false, "and the page shows them no button");
  }
  for (const [principal, may] of [[OWNER, true], [OWNER_KEY, false]] as const) {
    assert.equal((await (await servicesRoute.GET(req(`/api/projects/${id}/services`, principal), ctx(id))).json() as { canChoose: boolean }).canChoose, may);
  }
  const own = (await (await projectRoute.GET(req(`/api/projects/${id}`, OWNER), ctx(id))).json()) as { appAccounts?: unknown };
  assert.deepEqual(own.appAccounts, { school_app: { repoUrl: SCHOOL, forgeCredentialId: work.id } });
  assert.deepEqual((await (await byRef(OWNER)).json() as { entity: unknown }).entity, own, "an owner gets by the short name what the project itself answers");
});

test("a guest gets nothing: not the table, not the accounts, and not the way to choose one", async () => {
  const { isPublicPath } = await import("../src/lib/auth/policy");
  const { viewerCookie } = await import("../src/lib/auth/viewer");
  const id = await bench("sales_app"), work = await account("demo-work", "ghp_GUEST_1");
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: work.id });
  // As a browser asks that is signed in to the shared pages only.
  const cookie = viewerCookie(new Request(ORIGIN), "guest@example.com").split(";")[0];
  const guest = (path: string, method = "GET", body?: unknown) => new Request(ORIGIN + path, { method, headers: { cookie, origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const table = `/api/projects/${id}/services`, choice = `/api/projects/${id}/git/account`, computers = "/api/agent/accounts";
  for (const path of [table, choice, computers]) assert.equal(isPublicPath(path), false, path);
  for (const res of [
    await servicesRoute.GET(guest(table), ctx(id)), await agentAccounts.GET(guest(`${computers}?project=${id}`)),
    await accountRoute.PUT(guest(choice, "PUT", { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: null }), ctx(id)),
  ]) {
    assert.equal(res.status, 401);
    assert.doesNotMatch(await res.text(), /demo-|Vault name/);
  }
  assert.equal((await project(id)).appAccounts.school_app.forgeCredentialId, work.id);
});

/* ── for the agent on a computer ───────────────────────────────────────────────────────────── */

test("GET /api/agent/accounts names the repository and the login name of the project and of each app", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_AGENT_1"), school = await account("demo-school", "ghp_AGENT_2");
  const read = async (q = `?project=${id}`) => agentAccounts.GET(req(`/api/agent/accounts${q}`, MEMBER_LAPTOP));
  assert.deepEqual(await (await read()).json(), {
    frappeApp: "sales_app", project: { repository: "github.com/demo-work/sales_app", account: null },
    apps: { sales_app: { repository: "github.com/demo-work/sales_app", account: null }, school_app: { repository: "github.com/demo-school/school_app", account: null } },
  });
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id });
  assert.deepEqual(await (await read()).json(), {
    frappeApp: "sales_app", project: { repository: "github.com/demo-work/sales_app", account: "demo-work" },
    apps: { sales_app: { repository: "github.com/demo-work/sales_app", account: "demo-work" }, school_app: { repository: "github.com/demo-school/school_app", account: "demo-school" } },
  });
  assert.equal((await read("?project=nobody")).status, 404);
  assert.equal((await read("")).status, 404);
  assert.equal((await agentAccounts.GET(new Request(`${ORIGIN}/api/agent/accounts?project=${id}`))).status, 401);
});

test("a project of one repository answers with its own, and with no apps", async () => {
  const store = await getStore();
  const p = await store.createProject({ name: `Demo backend ${++n}`, slug: `demo-backend-${n}`, repoUrl: "git@github.com:demo-work/backend.git" });
  const read = async () => (await agentAccounts.GET(req(`/api/agent/accounts?project=${p.id}`, READER))).json();
  assert.deepEqual(await read(), { frappeApp: null, project: { repository: "github.com/demo-work/backend", account: null }, apps: {} });
  const work = await account("demo-work", "ghp_AGENT_3");
  await choose(p.id, { app: null, repoUrl: "https://github.com/demo-work/backend", forgeCredentialId: work.id });
  assert.deepEqual(await read(), { frappeApp: null, project: { repository: "github.com/demo-work/backend", account: "demo-work" }, apps: {} });
  await store.deleteForgeCredential(work.id);
  assert.deepEqual(await read(), { frappeApp: null, project: { repository: "github.com/demo-work/backend", account: null }, apps: {} });
});

test("the brief of a session holds the login name for the project, or for the app it was asked for", async () => {
  const id = await bench("sales_app");
  const work = await account("demo-work", "ghp_BRIEF_1"), school = await account("demo-school", "ghp_BRIEF_2");
  const brief = async (app?: string) => ((await (await briefing.GET(req(`/api/agent/briefing?project=${id}${app ? `&app=${app}` : ""}`, MEMBER_LAPTOP))).json()) as { project: { gitAccount: string | null; gitRepository: string | null } }).project;
  const said = async (app?: string) => { const { gitAccount, gitRepository } = await brief(app); return [gitAccount, gitRepository]; };
  assert.deepEqual(await said(), [null, null]);
  await choose(id, { app: "sales_app", repoUrl: SALES, forgeCredentialId: work.id });
  assert.deepEqual(await said(), ["demo-work", "github.com/demo-work/sales_app"]);
  assert.deepEqual(await said("sales_app"), ["demo-work", "github.com/demo-work/sales_app"]);
  assert.deepEqual(await said("school_app"), [null, null], "the project's account is never said of another app");
  await choose(id, { app: "school_app", repoUrl: SCHOOL, forgeCredentialId: school.id });
  assert.deepEqual(await said("school_app"), ["demo-school", "github.com/demo-school/school_app"]);
});

test("the account a folder asks for is stored only when it looks like a login name", async () => {
  const id = await bench();
  const said: [unknown, string | null][] = [
    ["demo-work", "demo-work"], [" demo.two_3 ", "demo.two_3"], ["_demo", "_demo"], ["-demo", null], [undefined, null], [null, null], ["", null], [7, null], [["demo-work"], null], [{ login: "demo-work" }, null],
    ["a".repeat(101), null], ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", null], ["github_pat_11ABCDEFG0abcdefghij", null], ["gho_abcdefghijklmnop", null], ["glpat-abcdefghijklmnop", null],
    ["0123456789abcdef0123456789abcdef01234567", null], ["demo:secret", null], ["demo@example.com", null], ["https://github.com/demo", null], ["demo work", null], ["<b>demo</b>", null], ["x-access-token", null], ["oauth2", null],
    // Names that only begin like a key, and keys of other servers.
    ["glenn-smith", "glenn-smith"], ["global-shop", "global-shop"], ["ghost-writer", "ghost-writer"], ["ATBBabcdefghijklmnopqrstuv", null], ["ATATT3xFfGF0abcdefghijkl", null], ["gldt-abcdefghijklmnop", null], ["ghs_abcdefghijklmnop", null],
  ];
  assert.equal((await report(id, MEMBER_LAPTOP, "dev-member-laptop", said.map(([account], i) => ({ app: `app_${i}`, root: "/x", branch: "main", account })))).status, 200);
  const snap = (await listGitSnapshots(id)).find((s) => s.deviceId === "dev-member-laptop")!;
  assert.deepEqual(snap.repos.map((r) => r.account), said.map(([, want]) => want));
});
