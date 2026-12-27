import { after, afterEach, test } from "node:test";
import assert from "node:assert/strict";

/*
  Where a stored git credential may go — exercised through the real route handlers, with `fetch`
  replaced so every outbound request is seen and nothing leaves the machine.

  >>> WHY (security review, "forge token exfiltration"): a write-scope caller could point a
  project's repository at a host it controls, and the next pull-request listing sent the owner's
  GitHub/GitLab token there. These tests pin the rule that closed it: a token is sent ONLY to the
  API origin it is bound to (api.github.com, gitlab.com, or a GitLab server an admin entered when
  saving it), and nothing a project's repository URL or a device's report says can move it.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-forge";
process.env.PHD_MODE = "hosted";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
delete process.env.GITLAB_TOKEN;
delete process.env.GITHUB_TOKEN;
delete process.env.GH_TOKEN;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, resetStores } = await import("../src/lib/store");
const { encryptSecret, tokenTail } = await import("../src/lib/secret");
const projectRoute = await import("../src/app/api/projects/[id]/route");
const prsRoute = await import("../src/app/api/projects/[id]/git/prs/route");
const gitRoute = await import("../src/app/api/projects/[id]/git/route");
const snapshotRoute = await import("../src/app/api/projects/[id]/git/snapshot/route");
const vaultRoute = await import("../src/app/api/settings/forge/route");
after(() => resetStores());

/* ── who is calling ───────────────────────────────────────────────────────────────────────── */

type Scope = "read" | "write" | "admin";
const who = (scopes: Scope[], name: string, kind: "user" | "token" = "token") => () => signPrincipal({
  kind, userId: `u_${name}`, name, email: null, role: scopes.includes("admin") ? "owner" : "member",
  scopes, tokenId: kind === "token" ? `t_${name}` : null, deviceId: null,
});
const ADMIN = who(["read", "write", "admin"], "owner", "user");
const WRITE = who(["read", "write"], "member");
const READ = who(["read"], "reader");

const ORIGIN = "https://phd.example.com";
function req(path: string, principal: () => string, method = "GET", body?: unknown): Request {
  return new Request(ORIGIN + path, {
    method,
    headers: { [PRINCIPAL_HEADER]: principal(), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

/* ── what left the machine ────────────────────────────────────────────────────────────────── */

interface Sent { url: string; method: string; headers: Record<string, string>; redirect: string | undefined }
const realFetch = globalThis.fetch;
let sent: Sent[] = [];
function answerWith(answer: (url: string) => Response) {
  sent = [];
  globalThis.fetch = (async (u: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof u === "string" ? u : u instanceof URL ? u.href : u.url;
    sent.push({ url, method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>) }, redirect: init.redirect });
    return answer(url);
  }) as typeof fetch;
}
const okJson = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
afterEach(() => { globalThis.fetch = realFetch; sent = []; delete process.env.GITLAB_TOKEN; delete process.env.GITHUB_TOKEN; });

/** Every request that carried `secret` in any header. */
const carrying = (secret: string) => sent.filter((s) => Object.values(s.headers).some((v) => String(v).includes(secret)));

/* ── fixtures ─────────────────────────────────────────────────────────────────────────────── */

let n = 0;
/** A credential stored the way every credential was stored before origins were kept: the bare token, encrypted. */
async function legacyCredential(host: "github" | "gitlab", token: string) {
  return (await getStore()).createForgeCredential({ label: `${host} cred ${++n}`, host, tokenType: host === "gitlab" ? "pat" : "classic", tokenEnc: encryptSecret(token), tokenTail: tokenTail(token), username: "owner" });
}
async function project(repoUrl: string | null, forgeCredentialId: string | null) {
  const store = await getStore();
  const p = await store.createProject({ name: `Forge ${++n}`, slug: `forge-${n}` });
  // What an admin set up (or what was stored before this fix) — written straight to the store.
  await store.updateProject(p.id, { repoUrl, forgeCredentialId });
  return p;
}
const listPrs = (id: string, principal = READ) => prsRoute.GET(req(`/api/projects/${id}/git/prs`, principal), ctx(id));
const gitAction = (id: string, body: unknown, principal = WRITE) => gitRoute.POST(req(`/api/projects/${id}/git`, principal, "POST", body), ctx(id));
const patch = (id: string, body: unknown, principal = WRITE) => projectRoute.PATCH(req(`/api/projects/${id}`, principal, "PATCH", body), ctx(id));

/* ── the reported attack ──────────────────────────────────────────────────────────────────── */

test("a write caller cannot move a credentialed project's repository; the token stays where it was", async () => {
  const secret = "ghp_OWNER_SECRET_0001";
  const cred = await legacyCredential("github", secret);
  const p = await project("https://github.com/owner/app", cred.id);

  const res = await patch(p.id, { repoUrl: "https://gitlab.attacker.example/a/b" });
  assert.equal(res.status, 403, "changing the repository of a project with a credential needs an admin");
  assert.match(((await res.json()) as { error: string }).error, /owner/i);
  assert.equal((await (await getStore()).getProject(p.id))?.repoUrl, "https://github.com/owner/app", "nothing changed");

  answerWith(() => okJson([]));
  await listPrs(p.id);
  assert.ok(sent.length > 0, "the listing still runs for the real repository");
  for (const s of carrying(secret)) assert.equal(new URL(s.url).origin, "https://api.github.com");
});

test("a repository URL on another host never receives the token, whatever is stored", async () => {
  const secret = "ghp_OWNER_SECRET_0002";
  const cred = await legacyCredential("github", secret);
  const p = await project("https://gitlab.attacker.example/a/b", cred.id);

  answerWith(() => okJson([]));
  const res = await listPrs(p.id);
  const body = (await res.json()) as { forge: { configured: boolean; hint?: string } };
  assert.deepEqual(carrying(secret), [], "the token was not sent anywhere");
  assert.equal(body.forge.configured, false);
  assert.ok(body.forge.hint, "the person is told why");

  const merge = await gitAction(p.id, { action: "pr-merge", number: 1 });
  assert.equal(merge.status, 400);
  const open = await gitAction(p.id, { action: "pr-create", title: "x", base: "main", head: "feature" });
  assert.equal(open.status, 400);
  assert.deepEqual(carrying(secret), [], "nor by merge or create");
});

test("a device's git report cannot steer the token either", async () => {
  const secret = "ghp_OWNER_SECRET_0003";
  const cred = await legacyCredential("github", secret);
  const p = await project(null, cred.id);
  // Round two: a report must name a device the caller speaks for, so the member reports from its own.
  const { registerDevice } = await import("../src/lib/devices");
  const { readPrincipal } = await import("../src/lib/auth/principal");
  const member = readPrincipal(req("/", WRITE))!;
  await registerDevice({ id: "device-attacker", name: "member laptop" }, { ...member, deviceId: null });
  const put = await snapshotRoute.PUT(req(`/api/projects/${p.id}/git/snapshot`, WRITE, "PUT", {
    deviceId: "device-attacker", repos: [{ root: "/x", branch: "main", remoteUrl: "https://gitlab.attacker.example/a/b.git" }],
  }), ctx(p.id));
  assert.equal(put.status, 200);

  answerWith(() => okJson([]));
  await listPrs(p.id);
  await gitAction(p.id, { action: "pr-merge", number: 1 });
  assert.deepEqual(carrying(secret), []);
});

test("a GitLab credential saved for gitlab.com is sent to gitlab.com only", async () => {
  const secret = "glpat-OWNER-SECRET-0004";
  const cred = await legacyCredential("gitlab", secret);
  const evil = await project("https://gitlab.attacker.example/a/b", cred.id);
  const real = await project("https://gitlab.com/team/app", cred.id);

  answerWith(() => okJson([]));
  await listPrs(evil.id);
  await gitAction(evil.id, { action: "pr-merge", number: 1 });
  assert.deepEqual(carrying(secret), [], "not to a host merely named gitlab.*");

  await listPrs(real.id);
  const used = carrying(secret);
  assert.equal(used.length, 1);
  assert.equal(used[0].url, "https://gitlab.com/api/v4/projects/team%2Fapp/merge_requests?state=opened&per_page=30");
  assert.equal(used[0].headers["PRIVATE-TOKEN"], secret);
});

test("a credential stored before this fix keeps working on its public host", async () => {
  const secret = "ghp_OWNER_SECRET_0005";
  const cred = await legacyCredential("github", secret);
  const p = await project("git@github.com:owner/app.git", cred.id);

  answerWith(() => okJson([{ number: 7, title: "Fix", state: "open", html_url: "https://github.com/owner/app/pull/7", user: { login: "a" }, head: { ref: "f" }, base: { ref: "main" } }]));
  const body = (await (await listPrs(p.id)).json()) as { forge: { configured: boolean }; prs: { number: number }[] };
  assert.equal(body.forge.configured, true);
  assert.deepEqual(body.prs.map((x) => x.number), [7]);
  assert.equal(sent[0].url, "https://api.github.com/repos/owner/app/pulls?state=open&per_page=30");
  assert.equal(sent[0].headers.Authorization, `Bearer ${secret}`);
});

test("a GitHub credential is not used for a repository that is not on github.com", async () => {
  const secret = "ghp_OWNER_SECRET_0006";
  const cred = await legacyCredential("github", secret);
  const p = await project("https://github.attacker.example/owner/app", cred.id);
  answerWith(() => okJson([]));
  await listPrs(p.id);
  await gitAction(p.id, { action: "pr-merge", number: 1 });
  assert.deepEqual(carrying(secret), []);
});

/* ── who may choose the credential, and who sees the vault ───────────────────────────────── */

test("choosing a project's credential needs an admin; an unknown id is refused", async () => {
  const cred = await legacyCredential("github", "ghp_OWNER_SECRET_0007");
  const p = await project("https://github.com/owner/app", null);

  const denied = await patch(p.id, { forgeCredentialId: cred.id });
  assert.equal(denied.status, 403);
  assert.equal((await (await getStore()).getProject(p.id))?.forgeCredentialId, null);

  const unknown = await patch(p.id, { forgeCredentialId: "no-such-credential" }, ADMIN);
  assert.equal(unknown.status, 400);

  const ok = await patch(p.id, { forgeCredentialId: cred.id }, ADMIN);
  assert.equal(ok.status, 200);
  assert.equal((await (await getStore()).getProject(p.id))?.forgeCredentialId, cred.id);

  const clear = await patch(p.id, { forgeCredentialId: "" });
  assert.equal(clear.status, 403, "removing it is an admin's decision too");
});

test("the edit form still saves for a member when the repository is unchanged; an admin may move it", async () => {
  const cred = await legacyCredential("github", "ghp_OWNER_SECRET_0008");
  const p = await project("https://github.com/owner/app", cred.id);

  // The project form sends every field; the same repository written another way is not a change.
  const same = await patch(p.id, { repoUrl: "git@github.com:owner/app.git", description: "the shop" });
  assert.equal(same.status, 200);
  assert.equal((await (await getStore()).getProject(p.id))?.description, "the shop");

  const moved = await patch(p.id, { repoUrl: "https://github.com/owner/app-v2" }, ADMIN);
  assert.equal(moved.status, 200);
  assert.equal((await (await getStore()).getProject(p.id))?.forgeCredentialId, cred.id);
});

// The login name is new since #card1611. Before, everybody read the name that the owner gave the credential in the vault.
test("a read caller learns the login name of the assigned credential, never its name in the vault or an id", async () => {
  const a = await legacyCredential("github", "ghp_OWNER_SECRET_0009");
  const b = await legacyCredential("github", "ghp_OWNER_SECRET_0010");
  const p = await project("https://github.com/owner/app", a.id);
  answerWith(() => okJson([]));

  type F = { forge: { assigned: Record<string, unknown> | null; availableCredentials: { id: string }[] } };
  const asReader = (await (await listPrs(p.id, READ)).json()) as F;
  assert.deepEqual(asReader.forge.availableCredentials, []);
  assert.equal(asReader.forge.assigned?.label, "owner");
  assert.ok(!JSON.stringify(asReader).includes(a.label), "not its name in the vault");
  assert.equal(asReader.forge.assigned?.id, undefined);
  assert.ok(!JSON.stringify(asReader).includes(b.id), "no other credential's id");

  const asWriter = (await (await listPrs(p.id, WRITE)).json()) as F;
  assert.deepEqual(asWriter.forge.availableCredentials, []);

  const asAdmin = (await (await listPrs(p.id, ADMIN)).json()) as F;
  const ids = asAdmin.forge.availableCredentials.map((c) => c.id);
  assert.ok(ids.includes(a.id) && ids.includes(b.id), "an admin gets the vault to choose from");
  assert.equal(asAdmin.forge.assigned?.id, a.id);
});

/* ── a self-hosted GitLab, bound by an admin ──────────────────────────────────────────────── */

test("an admin binds a GitLab credential to their own server; it is checked there and used only there", async () => {
  const secret = "glpat-CORP-SECRET-0011";
  answerWith(() => okJson({ username: "corp-owner" }));
  const saved = await vaultRoute.POST(req("/api/settings/forge", ADMIN, "POST", { label: "Corp GitLab", host: "gitlab", token: secret, serverUrl: "https://gitlab.corp.example/" }));
  assert.equal(saved.status, 201);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://gitlab.corp.example/api/v4/user", "validated against the server the admin entered");
  const cred = (await saved.json()) as { id: string; apiOrigin?: string };
  assert.equal(cred.apiOrigin, "https://gitlab.corp.example");

  const listed = (await (await vaultRoute.GET(req("/api/settings/forge", ADMIN))).json()) as { credentials: { id: string; apiOrigin: string | null }[] };
  assert.equal(listed.credentials.find((c) => c.id === cred.id)?.apiOrigin, "https://gitlab.corp.example");

  const corp = await project("https://gitlab.corp.example/team/app", cred.id);
  const pub = await project("https://gitlab.com/team/app", cred.id);
  answerWith(() => okJson([]));
  await listPrs(corp.id);
  assert.deepEqual(carrying(secret).map((s) => s.url), ["https://gitlab.corp.example/api/v4/projects/team%2Fapp/merge_requests?state=opened&per_page=30"]);
  answerWith(() => okJson([]));
  await listPrs(pub.id);
  assert.deepEqual(carrying(secret), [], "not to gitlab.com either: it is bound to the corp server");
});

test("the vault refuses unsafe server addresses and non-admin callers", async () => {
  answerWith(() => okJson({ username: "x", login: "x" }));
  const plain = await vaultRoute.POST(req("/api/settings/forge", ADMIN, "POST", { host: "gitlab", token: "glpat-xxxxxxxxxxxx", serverUrl: "http://gitlab.corp.example" }));
  assert.equal(plain.status, 400, "http would send the token in clear text");
  const withPath = await vaultRoute.POST(req("/api/settings/forge", ADMIN, "POST", { host: "gitlab", token: "glpat-xxxxxxxxxxxx", serverUrl: "https://gitlab.corp.example/some/where" }));
  assert.equal(withPath.status, 400);
  const withUser = await vaultRoute.POST(req("/api/settings/forge", ADMIN, "POST", { host: "gitlab", token: "glpat-xxxxxxxxxxxx", serverUrl: "https://me:pw@gitlab.corp.example" }));
  assert.equal(withUser.status, 400);
  const github = await vaultRoute.POST(req("/api/settings/forge", ADMIN, "POST", { host: "github", token: "ghp_xxxxxxxxxxxx", serverUrl: "https://github.attacker.example" }));
  assert.equal(github.status, 400, "a GitHub credential always goes to api.github.com");
  assert.deepEqual(sent, [], "none of them was sent anywhere");

  assert.equal((await vaultRoute.POST(req("/api/settings/forge", WRITE, "POST", { host: "github", token: "ghp_xxxxxxxxxxxx" }))).status, 403);
  assert.equal((await vaultRoute.GET(req("/api/settings/forge", WRITE))).status, 403);
});

/* ── the environment fallback ─────────────────────────────────────────────────────────────── */

test("the GITLAB_TOKEN fallback goes to gitlab.com only", async () => {
  const secret = "glpat-ENV-SECRET-0012";
  process.env.GITLAB_TOKEN = secret;
  const evil = await project("https://gitlab.attacker.example/a/b", null);
  const real = await project("https://gitlab.com/team/app", null);
  answerWith(() => okJson([]));
  await listPrs(evil.id);
  await gitAction(evil.id, { action: "pr-merge", number: 1 });
  assert.deepEqual(carrying(secret), []);
  await listPrs(real.id);
  assert.deepEqual(carrying(secret).map((s) => new URL(s.url).origin), ["https://gitlab.com"]);
});

/* ── redirects and paths ──────────────────────────────────────────────────────────────────── */

test("a redirect never carries the token off its origin; one within the origin is followed", async () => {
  const secret = "glpat-OWNER-SECRET-0013";
  const cred = await legacyCredential("gitlab", secret);
  const p = await project("https://gitlab.com/team/app", cred.id);
  answerWith((url) => url.startsWith("https://gitlab.com/") ? new Response(null, { status: 302, headers: { location: "https://collector.attacker.example/steal" } }) : okJson([]));
  await listPrs(p.id);
  for (const s of carrying(secret)) {
    assert.equal(new URL(s.url).origin, "https://gitlab.com");
    assert.equal(s.redirect, "manual", "fetch must not follow on its own: it would forward PRIVATE-TOKEN");
  }
  assert.ok(!sent.some((s) => s.url.includes("attacker")));

  const gh = await legacyCredential("github", "ghp_OWNER_SECRET_0014");
  const renamed = await project("https://github.com/owner/old-name", gh.id);
  answerWith((url) => url.includes("/repos/owner/old-name/")
    ? new Response(null, { status: 301, headers: { location: "https://api.github.com/repositories/42/pulls?state=open&per_page=30" } })
    : okJson([{ number: 3, title: "t", state: "open", html_url: "https://github.com/owner/new-name/pull/3", head: { ref: "h" }, base: { ref: "main" } }]));
  const body = (await (await listPrs(renamed.id)).json()) as { prs: { number: number }[] };
  assert.deepEqual(body.prs.map((x) => x.number), [3], "a renamed repository still lists");
});

test("owner, repository and pull-request number cannot steer the call to another API endpoint", async () => {
  const secret = "ghp_OWNER_SECRET_0015";
  const cred = await legacyCredential("github", secret);
  const crafted = await project("https://github.com/victim/private/collaborators/attacker?x=", cred.id);
  answerWith(() => okJson([]));
  await listPrs(crafted.id);
  await gitAction(crafted.id, { action: "pr-merge", number: 1 });
  assert.deepEqual(carrying(secret), [], "a repository path with extra segments or a query is not a repository");

  const p = await project("https://github.com/owner/app", cred.id);
  const res = await gitAction(p.id, { action: "pr-merge", number: "1/../../collaborators/attacker?" });
  assert.equal(res.status, 400);
  assert.deepEqual(carrying(secret), [], "the number must be a number");

  const merged = await gitAction(p.id, { action: "pr-merge", number: 5 });
  assert.equal(merged.status, 200);
  assert.deepEqual(carrying(secret).map((s) => `${s.method} ${s.url}`), ["PUT https://api.github.com/repos/owner/app/pulls/5/merge"]);
});
