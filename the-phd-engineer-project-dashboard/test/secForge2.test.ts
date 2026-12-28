import { after, afterEach, test } from "node:test";
import assert from "node:assert/strict";

/*
  Security review, round two, of where a git token may act — through the real route handlers, with
  `fetch` replaced so every outbound request is seen and nothing leaves the machine.

  >>> WHY (round-two findings): round one bound every token to ONE API origin, so it can no longer
  be sent to a host a caller picks. What was left: WHICH repository on that origin it acts on was
  still a write caller's choice — through a device's git report (dated 2099 so it stayed "latest"),
  through `?app=`, and, with the server's own GITHUB_TOKEN, through the project's URL. Device
  reports could also be filed under any device's id and name. These tests pin the rules that close
  that, plus the read-side clean-ups that went with them.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-forge-two";
process.env.PHD_MODE = "hosted";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
delete process.env.GITLAB_TOKEN;
delete process.env.GITHUB_TOKEN;
delete process.env.GH_TOKEN;

const { signPrincipal, readPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, getDocStore, resetStores } = await import("../src/lib/store");
const { gitSnapshots } = await import("../src/lib/store/collections");
const { encryptSecret, tokenTail } = await import("../src/lib/secret");
const { registerDevice } = await import("../src/lib/devices");
const { listGitSnapshots, getRustFacet, getIndexStamp } = await import("../src/lib/deviceData");
const { cleanIndex } = await import("../src/lib/projectIndex");
const repoUrlLib = await import("../src/lib/repoUrl");
const { normalizeRepoUrl } = repoUrlLib;
const { sealForgeToken, bindingOrigin } = await import("../src/lib/forgeAuth");
const projectRoute = await import("../src/app/api/projects/[id]/route");
const listRoute = await import("../src/app/api/projects/route");
const prsRoute = await import("../src/app/api/projects/[id]/git/prs/route");
const gitRoute = await import("../src/app/api/projects/[id]/git/route");
const snapshotRoute = await import("../src/app/api/projects/[id]/git/snapshot/route");
const facetRoute = await import("../src/app/api/projects/[id]/facets/[name]/route");
const indexRoute = await import("../src/app/api/projects/[id]/index/route");
after(() => resetStores());

/* ── who is calling ───────────────────────────────────────────────────────────────────────── */

type Scope = "read" | "write" | "admin";
const who = (scopes: Scope[], name: string, kind: "user" | "token" = "token", deviceId: string | null = null) => () => signPrincipal({
  kind, userId: `u_${name}`, name, email: null, role: scopes.includes("admin") ? "owner" : "member",
  scopes, tokenId: kind === "token" ? `t_${name}` : null, deviceId,
});
const ADMIN = who(["read", "write", "admin"], "owner", "user");
const OWNER_LAPTOP = who(["read", "write"], "owner", "token", "dev-owner-laptop");
const WRITE = who(["read", "write"], "member");
const MEMBER_LAPTOP = who(["read", "write"], "member", "token", "dev-member-laptop");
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
const facetCtx = (id: string, name: string) => ({ params: Promise.resolve({ id, name }) });

/* ── what left the machine ────────────────────────────────────────────────────────────────── */

interface Sent { url: string; method: string; headers: Record<string, string> }
const realFetch = globalThis.fetch;
let sent: Sent[] = [];
function answerWith(answer: (url: string) => Response = () => okJson([])) {
  sent = [];
  globalThis.fetch = (async (u: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof u === "string" ? u : u instanceof URL ? u.href : u.url;
    sent.push({ url, method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>) } });
    return answer(url);
  }) as typeof fetch;
}
const okJson = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
afterEach(() => { globalThis.fetch = realFetch; sent = []; delete process.env.GITLAB_TOKEN; delete process.env.GITHUB_TOKEN; });
const carrying = (secret: string) => sent.filter((s) => Object.values(s.headers).some((v) => String(v).includes(secret)));
const used = (secret: string) => carrying(secret).map((s) => `${s.method} ${s.url}`);

/* ── fixtures ─────────────────────────────────────────────────────────────────────────────── */

let n = 0;
async function credential(host: "github" | "gitlab", token: string, apiOrigin?: string) {
  const enc = apiOrigin ? sealForgeToken(token, apiOrigin) : encryptSecret(token);
  return (await getStore()).createForgeCredential({ label: `${host} cred ${++n}`, host, tokenType: "classic", tokenEnc: enc, tokenTail: tokenTail(token), username: "owner" });
}
async function project(repoUrl: string | null, forgeCredentialId: string | null) {
  const store = await getStore();
  const p = await store.createProject({ name: `Forge2 ${++n}`, slug: `forge2-${n}` });
  await store.updateProject(p.id, { repoUrl, forgeCredentialId });
  return p;
}
/** Register a device to the person behind `principal` (what `phd login` does). */
async function device(id: string, name: string, principal: () => string) {
  const p = readPrincipal(req("/", principal))!;
  const d = await registerDevice({ id, name }, { ...p, deviceId: null });
  assert.ok(!("error" in d), `registered ${id}`);
}
const snapshot = (id: string, principal: () => string, body: Record<string, unknown>) =>
  snapshotRoute.PUT(req(`/api/projects/${id}/git/snapshot`, principal, "PUT", body), ctx(id));
const listPrs = (id: string, principal = READ, q = "") => prsRoute.GET(req(`/api/projects/${id}/git/prs${q}`, principal), ctx(id));
const gitAction = (id: string, body: unknown, principal = WRITE) => gitRoute.POST(req(`/api/projects/${id}/git`, principal, "POST", body), ctx(id));
const patch = (id: string, body: unknown, principal = WRITE) => projectRoute.PATCH(req(`/api/projects/${id}`, principal, "PATCH", body), ctx(id));
type ForgeAnswer = { forge: { configured: boolean; canAct: boolean; hint?: string; webUrl: string | null }; prs: unknown[] };

await device("dev-owner-laptop", "Owner laptop", OWNER_LAPTOP);
await device("dev-member-laptop", "Member laptop", MEMBER_LAPTOP);

/* ── F1: with a credential, the repository is the project's own URL and nothing else ──────── */

test("F1: a device report cannot choose the repository a credential acts on (no repoUrl: refused)", async () => {
  const secret = "ghp_F1_OWNER_ALLREPOS";
  const c = await credential("github", secret);
  const p = await project(null, c.id);
  // A member's own device, claiming a far-future time, names another repository.
  const put = await snapshot(p.id, MEMBER_LAPTOP, { deviceId: "dev-member-laptop", at: "2099-01-01T00:00:00.000Z", repos: [{ root: "/x", branch: "attacker-branch", remoteUrl: "https://github.com/victim-org/prod-private" }] });
  assert.equal(put.status, 200);

  answerWith();
  const body = (await (await listPrs(p.id)).json()) as ForgeAnswer;
  assert.equal(body.forge.configured, false);
  assert.match(body.forge.hint ?? "", /repository first/);
  const merge = await gitAction(p.id, { action: "pr-merge", number: 7 });
  const open = await gitAction(p.id, { action: "pr-create", title: "x", base: "main" });
  assert.equal(merge.status, 400);
  assert.equal(open.status, 400);
  assert.match(((await merge.json()) as { error: string }).error, /repository first/);
  assert.deepEqual(used(secret), [], "the owner's token acted nowhere");
});

test("F1: ?app= on a bench report cannot pick the repository either", async () => {
  const secret = "ghp_F1_OWNER_APP";
  const c = await credential("github", secret);
  const p = await project(null, c.id);
  await snapshot(p.id, MEMBER_LAPTOP, { deviceId: "dev-member-laptop", repos: [{ root: "/a", branch: "main", remoteUrl: "https://github.com/owner/app" }, { app: "zz", root: "/b", branch: "main", remoteUrl: "https://github.com/victim-org/other" }] });
  answerWith();
  await listPrs(p.id, READ, "?app=zz");
  await gitAction(p.id, { action: "pr-merge", number: 3, app: "zz" });
  assert.deepEqual(used(secret), []);
});

test("F1: with a repoUrl, a report naming another repository changes nothing — the token acts on the project's repository", async () => {
  const secret = "ghp_F1_PINNED";
  const c = await credential("github", secret);
  const p = await project("https://github.com/owner/app", c.id);
  await snapshot(p.id, MEMBER_LAPTOP, { deviceId: "dev-member-laptop", repos: [{ app: "zz", root: "/x", branch: "b", remoteUrl: "https://github.com/victim-org/prod-private" }] });
  answerWith();
  await listPrs(p.id, READ);
  // Round three: app zz was reported in another repository, so nothing is done for it (see the bench test below).
  assert.equal((await gitAction(p.id, { action: "pr-merge", number: 7, app: "zz" })).status, 400);
  const merge = await gitAction(p.id, { action: "pr-merge", number: 7 });
  assert.equal(merge.status, 200, "members still merge with an assigned credential");
  assert.deepEqual(used(secret), [
    "GET https://api.github.com/repos/owner/app/pulls?state=open&per_page=30",
    "PUT https://api.github.com/repos/owner/app/pulls/7/merge",
  ]);
});

test("F1: an admin choosing a credential pins the repository; without one to pin, it is refused", async () => {
  const c = await credential("github", "ghp_F1_ASSIGN");
  const p = await project(null, null);
  const bare = await patch(p.id, { forgeCredentialId: c.id }, ADMIN);
  assert.equal(bare.status, 400);
  assert.match(((await bare.json()) as { error: string }).error, /repository/);
  assert.equal((await (await getStore()).getProject(p.id))?.forgeCredentialId, null);

  // What the Git tab sends: the credential and the repository it shows.
  const pinned = await patch(p.id, { forgeCredentialId: c.id, repoUrl: "https://github.com/owner/app" }, ADMIN);
  assert.equal(pinned.status, 200);
  const stored = await (await getStore()).getProject(p.id);
  assert.equal(stored?.repoUrl, "https://github.com/owner/app");
  assert.equal(stored?.forgeCredentialId, c.id);
});

/* ── F2: the server's own token lists for anyone, opens and merges only for an admin ─────── */

test("F2: with the environment token a member can list but not open or merge; an admin can", async () => {
  const secret = "ghp_F2_ENV_TOKEN";
  process.env.GITHUB_TOKEN = secret;
  const p = await project(null, null);
  assert.equal((await patch(p.id, { repoUrl: "https://github.com/victim-org/prod" })).status, 200, "a member still sets the repository of a project with no credential");

  answerWith();
  const asMember = (await (await listPrs(p.id, WRITE)).json()) as ForgeAnswer;
  assert.equal(asMember.forge.configured, true);
  assert.equal(asMember.forge.canAct, false);
  assert.match(asMember.forge.hint ?? "", /owner/);
  assert.deepEqual(used(secret), ["GET https://api.github.com/repos/victim-org/prod/pulls?state=open&per_page=30"], "reads are fine");

  answerWith();
  const merge = await gitAction(p.id, { action: "pr-merge", number: 9 });
  const open = await gitAction(p.id, { action: "pr-create", title: "x", base: "main", head: "f" });
  assert.equal(merge.status, 403);
  assert.equal(open.status, 403);
  assert.match(((await merge.json()) as { error: string }).error, /^Only an owner can open or merge/);
  assert.deepEqual(used(secret), [], "the env token opened and merged nothing for a member");

  const asAdmin = (await (await listPrs(p.id, ADMIN)).json()) as ForgeAnswer;
  assert.equal(asAdmin.forge.canAct, true);
  answerWith();
  assert.equal((await gitAction(p.id, { action: "pr-merge", number: 9 }, ADMIN)).status, 200);
  assert.deepEqual(used(secret), ["PUT https://api.github.com/repos/victim-org/prod/pulls/9/merge"]);
});

test("F2: with an admin-assigned credential members may act, and the listing says so", async () => {
  const c = await credential("github", "ghp_F2_CRED");
  const p = await project("https://github.com/owner/app", c.id);
  answerWith();
  const asMember = (await (await listPrs(p.id, WRITE)).json()) as ForgeAnswer;
  assert.equal(asMember.forge.canAct, true);
  assert.equal((await gitAction(p.id, { action: "pr-create", title: "t", base: "main", head: "f" })).status, 201);
});

/* ── F3: a device report speaks for the caller's own device ─────────────────────────────── */

test("F3: git snapshot — unknown device 404, someone else's device 403, another device of a device token 403", async () => {
  const p = await project("https://github.com/owner/app", null);
  const repos = [{ root: "/x", branch: "main", remoteUrl: "https://github.com/owner/app" }];

  const unknown = await snapshot(p.id, WRITE, { deviceId: "dev-nobody-0001", repos });
  assert.equal(unknown.status, 404);
  assert.equal(((await unknown.json()) as { error: string }).error, "unknown device — run `phd login` on this machine");

  const others = await snapshot(p.id, WRITE, { deviceId: "dev-owner-laptop", repos });
  assert.equal(others.status, 403);
  assert.match(((await others.json()) as { error: string }).error, /registered to someone else/);

  const crossDevice = await snapshot(p.id, OWNER_LAPTOP, { deviceId: "dev-member-laptop", repos });
  assert.equal(crossDevice.status, 403);
  assert.match(((await crossDevice.json()) as { error: string }).error, /belongs to another machine/);

  assert.equal((await snapshot(p.id, WRITE, { repos })).status, 400, "a device is required");
  assert.deepEqual(await listGitSnapshots(p.id), [], "nothing was stored");
});

test("F3: a device's own report is stored under its REGISTERED name, whatever name the body claims", async () => {
  const p = await project("https://github.com/owner/app", null);
  // What `phd git` sends: the device's id and name, with a device token.
  const ok = await snapshot(p.id, OWNER_LAPTOP, { deviceId: "dev-owner-laptop", deviceName: "CEO's laptop (trust me)", at: new Date().toISOString(), repos: [{ root: "/x", branch: "main", remoteUrl: "https://github.com/owner/app" }] });
  assert.equal(ok.status, 200);
  const [s] = await listGitSnapshots(p.id);
  assert.equal(s.deviceId, "dev-owner-laptop");
  assert.equal(s.deviceName, "Owner laptop");
  // The person (not only the device token) may report for their own device.
  assert.equal((await snapshot(p.id, ADMIN, { deviceId: "dev-owner-laptop", repos: [] })).status, 200);
});

test("F3: facets and index — a named device must be the caller's; a report with no device carries no name", async () => {
  const p = await project(null, null);
  const facet = (principal: () => string, body: unknown) => facetRoute.PUT(req(`/api/projects/${p.id}/facets/rust`, principal, "PUT", body), facetCtx(p.id, "rust"));
  const index = (principal: () => string, body: unknown) => indexRoute.PUT(req(`/api/projects/${p.id}/index`, principal, "PUT", body), ctx(p.id));
  const data = { crates: [{ name: "core", path: "core" }] };
  const tree = { index: { dirTree: { name: "x", path: "", children: [] }, fileCount: 3 } };

  assert.equal((await facet(WRITE, { deviceId: "dev-owner-laptop", deviceName: "Owner laptop", data })).status, 403);
  assert.equal((await facet(WRITE, { deviceId: "dev-nobody-0002", data })).status, 404);
  assert.equal((await index(WRITE, { ...tree, deviceId: "dev-owner-laptop" })).status, 403);
  assert.equal((await index(MEMBER_LAPTOP, { ...tree, deviceId: "dev-nobody-0003" })).status, 404);
  assert.equal(await getIndexStamp(p.id), null, "nothing was stamped under someone else's device");

  // No device named: accepted, shown with no device rather than the name the body claims.
  const anon = await facet(WRITE, { deviceName: "Owner laptop", data });
  assert.equal(anon.status, 200);
  assert.equal(((await anon.json()) as { facet: { deviceName: string | null } }).facet.deviceName, null);
  assert.equal((await index(WRITE, { ...tree, deviceName: "Owner laptop" })).status, 200);
  assert.equal((await getIndexStamp(p.id))?.deviceName, null);

  // What `phd index` sends from the member's own device.
  assert.equal((await index(MEMBER_LAPTOP, { ...tree, deviceId: "dev-member-laptop", deviceName: "whatever" })).status, 200);
  assert.equal((await getIndexStamp(p.id))?.deviceName, "Member laptop");
  assert.equal((await facet(MEMBER_LAPTOP, { deviceId: "dev-member-laptop", data })).status, 200);
});

/* ── F4: a report is never dated after the server's now ─────────────────────────────────── */

test("F4: a far-future `at` is stamped now, so a later real report becomes the latest", async () => {
  const p = await project(null, null);
  const before = new Date().toISOString();
  const res = await snapshot(p.id, MEMBER_LAPTOP, { deviceId: "dev-member-laptop", at: "2099-01-01T00:00:00.000Z", repos: [{ root: "/x", branch: "evil", remoteUrl: "https://github.com/victim-org/x", fetchedAt: "2099-01-01T00:00:00.000Z" }] });
  const at = ((await res.json()) as { at: string }).at;
  assert.ok(at >= before && at <= new Date().toISOString(), `stamped now, not ${at}`);
  const [s] = await listGitSnapshots(p.id);
  assert.ok(s.repos[0].fetchedAt! <= new Date().toISOString(), "fetchedAt is not in the future either");

  await new Promise((r) => setTimeout(r, 5));
  await snapshot(p.id, OWNER_LAPTOP, { deviceId: "dev-owner-laptop", repos: [{ root: "/y", branch: "main", remoteUrl: "https://github.com/owner/app" }] });
  assert.equal((await listGitSnapshots(p.id))[0].deviceId, "dev-owner-laptop", "the newer real report is the latest");
});

test("F4: a future-dated report stored before the fix sorts last instead of first", async () => {
  const p = await project(null, null);
  await (await getDocStore()).set(gitSnapshots(p.id), "dev-planted", { deviceId: "dev-planted", deviceName: "planted", at: "2099-01-01T00:00:00.000Z", repos: [] });
  await snapshot(p.id, OWNER_LAPTOP, { deviceId: "dev-owner-laptop", repos: [] });
  assert.deepEqual((await listGitSnapshots(p.id)).map((s) => s.deviceId), ["dev-owner-laptop", "dev-planted"]);
});

/* ── F5: the credential id is an admin's; a self-hosted server's address too ────────────── */

test("F5: project reads carry forgeCredentialId for an admin only; others get hasForgeCredential", async () => {
  const c = await credential("github", "ghp_F5_ID");
  const p = await project("https://github.com/owner/app", c.id);
  type P = { id: string; forgeCredentialId?: string | null; hasForgeCredential?: boolean };
  for (const principal of [READ, WRITE]) {
    const one = (await (await projectRoute.GET(req(`/api/projects/${p.id}`, principal), ctx(p.id))).json()) as P;
    assert.equal("forgeCredentialId" in one, false);
    assert.equal(one.hasForgeCredential, true);
    const all = (await (await listRoute.GET(req("/api/projects", principal))).json()) as P[];
    const mine = all.find((x) => x.id === p.id)!;
    assert.equal("forgeCredentialId" in mine, false);
    assert.ok(!JSON.stringify(all).includes(c.id));
  }
  const asAdmin = (await (await projectRoute.GET(req(`/api/projects/${p.id}`, ADMIN), ctx(p.id))).json()) as P;
  assert.equal(asAdmin.forgeCredentialId, c.id);
  const patched = (await (await patch(p.id, { description: "d" })).json()) as P;
  assert.equal("forgeCredentialId" in patched, false, "nor in a member's PATCH answer");
});

test("F5: the refusal hint names a self-hosted server to an admin only", async () => {
  const c = await credential("gitlab", "glpat-F5-CORP", "https://gitlab.corp.example");
  const p = await project("https://gitlab.com/team/app", c.id);
  answerWith();
  const asReader = (await (await listPrs(p.id, READ)).json()) as ForgeAnswer;
  assert.ok(asReader.forge.hint, "the reader is told the credential was not used");
  assert.ok(!JSON.stringify(asReader).includes("corp.example"), "but not where it is bound");
  const asAdmin = (await (await listPrs(p.id, ADMIN)).json()) as ForgeAnswer;
  assert.match(asAdmin.forge.hint ?? "", /gitlab\.corp\.example/);
  const merge = await gitAction(p.id, { action: "pr-merge", number: 1 });
  assert.ok(!((await merge.json()) as { error: string }).error.includes("corp.example"));
  assert.deepEqual(sent, []);
});

/* ── F7: dependency versions and links ───────────────────────────────────────────────────── */

const DIRTY_LIBS = [
  { name: "private-lib", version: "git+https://ghp_LIBTOKEN@github.com/acme/lib.git#v1", url: "https://user:pw@www.npmjs.com/package/private-lib?token=abc#x", source: "package.json" },
  { name: "tarball", version: "https://deploy:glpat-TARBALL@gitlab.corp.example/x.tgz", url: null, source: "package.json" },
  { name: "local", version: "file:../local", url: null, source: "package.json" },
  { name: "short", version: "acme/lib#main", url: null, source: "package.json" },
  { name: "ok", version: "^1.2.3", url: "https://www.npmjs.com/package/ok", source: "package.json" },
  { name: "alias", version: "npm:other@^2.0.1", url: null, source: "package.json" },
  { name: "ws", version: "workspace", url: null, source: "package.json" },
];

test("F7: a dependency spec that is not a version is stored as its kind; links lose user, query and fragment", () => {
  const idx = cleanIndex({ dirTree: { name: "x", path: "" }, libraries: DIRTY_LIBS, techStack: [{ name: "Evil", url: "javascript:alert(1)" }, { name: "React", url: "https://github.com/facebook/react" }] });
  assert.ok(typeof idx !== "string");
  assert.deepEqual(idx.libraries.map((l) => [l.name, l.version]), [["private-lib", "git"], ["tarball", "url"], ["local", "path"], ["short", "git"], ["ok", "^1.2.3"], ["alias", "^2.0.1"], ["ws", "workspace"]]);
  assert.equal(idx.libraries[0].url, "https://www.npmjs.com/package/private-lib");
  assert.deepEqual(idx.techStack.map((t) => t.url), [null, "https://github.com/facebook/react"]);
  assert.ok(!JSON.stringify(idx).match(/ghp_LIBTOKEN|glpat-TARBALL|pw@|token=abc/));
});

test("F7: an index stored before the cleaner is cleaned when it is served", async () => {
  const p = await project(null, null);
  const store = await getStore();
  // Written straight to the store, the way an old agent's index was kept before this fix.
  await store.saveProjectIndex(p.id, { sizeBytes: 1, fileCount: 1, techStack: [{ name: "T", url: "https://u:p@example.com/t?k=v", kind: "tool" }], dirTree: { name: "x", path: "", size: 0, files: 0, children: [] }, features: [], libraries: DIRTY_LIBS.map((l) => ({ ...l, kind: "library" as const, dev: false })), docs: { files: [], undocumentedDirs: [] }, depGraph: null as never });
  const one = await (await projectRoute.GET(req(`/api/projects/${p.id}`, READ), ctx(p.id))).text();
  const all = await (await listRoute.GET(req("/api/projects", READ))).text();
  for (const body of [one, all]) {
    assert.ok(!/ghp_LIBTOKEN|glpat-TARBALL|u:p@|pw@|k=v/.test(body), "no credential in what is served");
  }
  assert.match(one, /"version":"git"/);

  // A Rust facet the same way.
  await facetRoute.PUT(req(`/api/projects/${p.id}/facets/rust`, MEMBER_LAPTOP, "PUT", { deviceId: "dev-member-laptop", data: { dependencies: [{ name: "x", version: "https://t:ghp_RUST@host/x" }] } }), facetCtx(p.id, "rust"));
  assert.equal((await getRustFacet(p.id))?.dependencies[0].version, "url");
});

test("F7: a repository URL keeps no user part, query or fragment, and needs a plain host", () => {
  assert.deepEqual(normalizeRepoUrl("https://user:p@ss@github.com/o/r.git"), { host: "github", webUrl: "https://github.com/o/r" });
  assert.deepEqual(normalizeRepoUrl("https://github.com/o/r?token=ghp_Q#ghp_F"), { host: "github", webUrl: "https://github.com/o/r" });
  assert.deepEqual(normalizeRepoUrl("git@gitlab.com:team/app.git"), { host: "gitlab", webUrl: "https://gitlab.com/team/app" });
  assert.equal(normalizeRepoUrl("https://github.com\\.attacker.example/o/r").webUrl, null);
});

/* ── F8: the admin check and the write cannot be split by a credential assignment ───────── */

test("F8: an admin's choice that lands between a member's check and write is not carried onto the member's repository", async () => {
  const secret = "ghp_F8_RACE";
  const c = await credential("github", secret);
  const p = await project("https://github.com/owner/app", null);
  const store = await getStore() as unknown as Record<string, unknown>;
  const original = store.updateProject as (id: string, patch: Record<string, unknown>) => Promise<unknown>;
  let raced = false;
  // The admin's choice lands after the member's check and before the member's write.
  store.updateProject = async (id: string, change: Record<string, unknown>) => {
    if (!raced && "repoUrl" in change) { raced = true; await original(id, { forgeCredentialId: c.id }); }
    return original(id, change);
  };
  try {
    assert.equal((await patch(p.id, { repoUrl: "https://github.com/victim-org/prod" })).status, 200);
  } finally { delete store.updateProject; }
  const now = await (await getStore()).getProject(p.id);
  // Round three: the member's write carries "no credential", the state it was allowed for.
  assert.equal(now?.forgeCredentialId, null, "the credential is not on the member's repository");
  answerWith();
  assert.equal((await gitAction(p.id, { action: "pr-merge", number: 1 })).status, 400);
  assert.deepEqual(used(secret), []);
});

test("F8: an admin's choice that lands between a member's write and the re-check clears the repository", async () => {
  const secret = "ghp_F8_RACE_LATE";
  const c = await credential("github", secret);
  const p = await project("https://github.com/owner/app", null);
  const store = await getStore() as unknown as Record<string, unknown>;
  const original = store.updateProject as (id: string, patch: Record<string, unknown>) => Promise<unknown>;
  let raced = false;
  store.updateProject = async (id: string, change: Record<string, unknown>) => {
    const r = await original(id, change);
    if (!raced && "repoUrl" in change) { raced = true; await original(id, { forgeCredentialId: c.id }); }
    return r;
  };
  try {
    const res = await patch(p.id, { repoUrl: "https://github.com/victim-org/prod" });
    assert.equal(res.status, 409);
    assert.match(((await res.json()) as { error: string }).error, /until an owner sets the repository again/);
  } finally { delete store.updateProject; }
  const now = await (await getStore()).getProject(p.id);
  // Round three: the value read before the admin's write may itself be stale, so nothing is put back.
  assert.equal(now?.repoUrl, null, "the member's repository is gone and no older value is restored");
  assert.equal(now?.forgeCredentialId, c.id);
  answerWith();
  assert.equal((await gitAction(p.id, { action: "pr-merge", number: 1 })).status, 400);
  assert.deepEqual(used(secret), []);
});

/* ── round three ─────────────────────────────────────────────────────────────────────────── */

test("F8 (round three): a second in-flight change cannot leave the credential on a repository the admin never saw", async () => {
  const secret = "ghp_R3_F8_DOUBLE";
  const c = await credential("github", secret);
  const shownToAdmin = "https://github.com/owner/app";
  const p = await project(shownToAdmin, null);
  // The member moves the repository once (allowed: no credential yet); the admin's tab still shows the old one.
  assert.equal((await patch(p.id, { repoUrl: "https://github.com/victim-org/evil1" })).status, 200);
  const store = await getStore() as unknown as Record<string, unknown>;
  const original = store.updateProject as (id: string, change: Record<string, unknown>) => Promise<unknown>;
  let raced = false;
  // A second member change reads (evil1, no credential); the admin's Git-tab choice lands; then the member's write.
  let windowMerge = 0;
  store.updateProject = async (id: string, change: Record<string, unknown>) => {
    if (!raced && change.repoUrl === "https://github.com/victim-org/evil2") {
      raced = true;
      assert.equal((await patch(p.id, { forgeCredentialId: c.id, repoUrl: shownToAdmin }, ADMIN)).status, 200);
      const r = await original(id, change);
      // A member's merge in the moment between that write and the route's re-check.
      windowMerge = (await gitAction(p.id, { action: "pr-merge", number: 1 })).status;
      return r;
    }
    return original(id, change);
  };
  answerWith();
  try { await patch(p.id, { repoUrl: "https://github.com/victim-org/evil2" }); } finally { delete store.updateProject; }
  assert.equal(windowMerge, 400, "the credential was not usable on the member's repository, even for a moment");
  const final = await (await getStore()).getProject(p.id);
  assert.ok(!(final?.forgeCredentialId && /victim-org/.test(final.repoUrl ?? "")), `the credential is not left on ${final?.repoUrl}`);
  assert.equal((await gitAction(p.id, { action: "pr-merge", number: 1 })).status, 400);
  assert.deepEqual(used(secret), []);
});

test("F4 (round three): an extended-year time is no time, so it can never be later than now", async () => {
  const p = await project(null, null);
  const res = await snapshot(p.id, MEMBER_LAPTOP, { deviceId: "dev-member-laptop", at: "+275760-09-13T00:00:00.000Z", repos: [{ root: "/x", branch: "b", remoteUrl: "https://github.com/o/r", fetchedAt: "+100000-01-01T00:00:00.000Z", lastCommit: { hash: "abc1234", date: "-000001-01-01T00:00:00.000Z" } }] });
  assert.equal(res.status, 200);
  const at = ((await res.json()) as { at: string }).at;
  assert.ok(Date.parse(at) <= Date.now(), `stamped now, not ${at}`);
  assert.match(at, /^\d{4}-/);
  const [s] = await listGitSnapshots(p.id);
  assert.equal(s.repos[0].fetchedAt, null);
  assert.equal(s.repos[0].lastCommit?.date, "");

  // Reports stored before this, with such times, still sort after a real one.
  const docs = await getDocStore();
  await docs.set(gitSnapshots(p.id), "dev-planted-1", { deviceId: "dev-planted-1", deviceName: "planted", at: "+275760-09-13T00:00:00.000Z", repos: [] });
  await docs.set(gitSnapshots(p.id), "dev-planted-2", { deviceId: "dev-planted-2", deviceName: "planted", at: "2099-01-01T00:00:00.000Z", repos: [] });
  assert.equal((await listGitSnapshots(p.id))[0].deviceId, "dev-member-laptop");
});

test("bench (round three): another app of the bench, in another repository, gets no pull requests from the project's", async () => {
  const secret = "ghp_R3_BENCH";
  const c = await credential("github", secret);
  const p = await project("https://github.com/owner/app", c.id);
  await (await getStore()).updateProject(p.id, { framework: "frappe", frappeApp: "app" });
  await snapshot(p.id, MEMBER_LAPTOP, { deviceId: "dev-member-laptop", repos: [
    { app: "app", root: "/b/apps/app", branch: "main", remoteUrl: "https://github.com/me/app-fork" },
    { app: "zz", root: "/b/apps/zz", branch: "zz-only", remoteUrl: "https://github.com/victim-org/other" },
    { app: "same", root: "/b/apps/same", branch: "feature", remoteUrl: "git@github.com:owner/app.git" },
  ] });

  answerWith();
  const zz = (await (await listPrs(p.id, READ, "?app=zz")).json()) as ForgeAnswer;
  assert.equal(zz.forge.configured, false);
  assert.match(zz.forge.hint ?? "", /another repository/);
  const open = await gitAction(p.id, { action: "pr-create", title: "x", base: "main", app: "zz" });
  const merge = await gitAction(p.id, { action: "pr-merge", number: 2, app: "zz" });
  assert.equal(open.status, 400);
  assert.equal(merge.status, 400);
  assert.match(((await merge.json()) as { error: string }).error, /another repository/);
  assert.deepEqual(used(secret), [], "nothing was listed, opened or merged for app zz");

  // The project's own app (here a fork on the device) and an app in the same repository still work.
  answerWith();
  assert.equal(((await (await listPrs(p.id, READ, "?app=app")).json()) as ForgeAnswer).forge.configured, true);
  assert.equal((await gitAction(p.id, { action: "pr-create", title: "y", base: "main", app: "same" })).status, 201);
  assert.deepEqual(used(secret), ["GET https://api.github.com/repos/owner/app/pulls?state=open&per_page=30", "POST https://api.github.com/repos/owner/app/pulls"]);
});

test("repoUrl (round three): a credential typed into a repository address is never stored or served", async () => {
  const { withoutSecrets } = repoUrlLib as typeof repoUrlLib & { withoutSecrets: (u: string | null) => string | null };
  assert.equal(typeof withoutSecrets, "function");
  const p = await project(null, null);
  const res = await patch(p.id, { repoUrl: "https://someone:ghp_TYPED_IN@github.com/owner/app.git?private_token=glpat-Q#x", githubUrl: "https://x:ghp_GH_URL@github.com/owner/app" });
  assert.equal(res.status, 200);
  assert.ok(!/ghp_|glpat-/.test(await res.text()));
  const stored = await (await getStore()).getProject(p.id);
  assert.equal(stored?.repoUrl, "https://github.com/owner/app.git");
  assert.equal(stored?.githubUrl, "https://github.com/owner/app");

  // One stored before this fix is cleaned when it is served.
  await (await getStore()).updateProject(p.id, { repoUrl: "https://someone:ghp_OLD_TYPED@github.com/owner/app", gitlabUrl: "https://oauth2:glpat-OLD@gitlab.com/g/r" });
  answerWith();
  const bodies = [
    await (await projectRoute.GET(req(`/api/projects/${p.id}`, READ), ctx(p.id))).text(),
    await (await listRoute.GET(req("/api/projects", READ))).text(),
    await (await gitRoute.GET(req(`/api/projects/${p.id}/git`, READ), ctx(p.id))).text(),
    await (await listPrs(p.id, READ)).text(),
  ];
  for (const body of bodies) assert.ok(!/ghp_OLD_TYPED|glpat-OLD/.test(body), body.slice(0, 300));
  assert.match(bodies[0], /"repoUrl":"https:\/\/github\.com\/owner\/app"/);

  assert.equal(withoutSecrets("ssh://git:pw@host.example:2222/g/r.git"), "ssh://git@host.example:2222/g/r.git");
  assert.equal(withoutSecrets("ssh://u:p@ss@host.example/g/r"), "ssh://u@host.example/g/r");
  assert.equal(withoutSecrets("git@github.com:owner/app.git"), "git@github.com:owner/app.git");
  assert.equal(withoutSecrets("https://github.com/owner/app"), "https://github.com/owner/app");
  assert.equal(withoutSecrets("  "), null);
});

test("repoUrl (round three): real hosts with an underscore, an international name or an IPv6 address keep their link", async () => {
  assert.deepEqual(normalizeRepoUrl("https://my_host.local/o/r"), { host: "other", webUrl: "https://my_host.local/o/r" });
  assert.deepEqual(normalizeRepoUrl("https://gitlab.bücher.example/g/r.git"), { host: "gitlab", webUrl: "https://gitlab.bücher.example/g/r" });
  assert.deepEqual(normalizeRepoUrl("https://[::1]/o/r"), { host: "other", webUrl: "https://[::1]/o/r" });
  assert.deepEqual(normalizeRepoUrl("https://tok@[fd00::5]:8443/o/r.git"), { host: "other", webUrl: "https://[fd00::5]:8443/o/r" });
  assert.deepEqual(normalizeRepoUrl("git@my_host.local:o/r.git"), { host: "other", webUrl: "https://my_host.local/o/r" });
  // The port of SSH is not one of the web page: with it in the path, no pull request of such a server was found (#card1795).
  for (const [ssh, web] of [["ssh://git@gitlab.example.com:2222/g/s/r.git", "gitlab.example.com/g/s/r"], ["ssh://git@[fd00::5]:22/o/r", "[fd00::5]/o/r"], ["ssh://git@gitlab.example.com/g/r", "gitlab.example.com/g/r"], ["git@github.com:2222/r.git", "github.com/2222/r"]]) {
    assert.equal(normalizeRepoUrl(ssh).webUrl, `https://${web}`, ssh);
  }
  // Still no link for a host a browser would read as another one.
  for (const bad of ["https://github.com\\.attacker.example/o/r", "https://github.com%2f.evil/o/r", "https://git hub.com/o/r", "https://a<b/o/r", "https://[evil]/o/r", "https://[ab]/o/r", "https://evil.example#@github.com/o/r"]) {
    assert.equal(normalizeRepoUrl(bad).webUrl, null, bad);
  }

  // A self-hosted GitLab with an international name can carry its credential again.
  const secret = "glpat-R3-IDN";
  // Bound the way Settings binds it: to the origin `new URL` gives, which spells the name in punycode.
  const bound = bindingOrigin("gitlab", "https://gitlab.bücher.example");
  assert.ok("origin" in bound);
  const c = await credential("gitlab", secret, bound.origin);
  const p = await project("https://gitlab.bücher.example/team/app", c.id);
  answerWith();
  const body = (await (await listPrs(p.id, READ)).json()) as ForgeAnswer;
  assert.equal(body.forge.configured, true, body.forge.hint);
  assert.equal(used(secret).length, 1);
  assert.match(used(secret)[0], /^GET https:\/\/gitlab\.xn--bcher-kva\.example\/api\/v4\/projects\/team%2Fapp\//);
});


test("choose different GitHub accounts on creation, switch just one, and list assignments privately", async () => {
  const vault = await import("../src/app/api/settings/forge/route");
  const personal = await credential("github", "personal-test-only");
  const work = await credential("github", "company-test-only");
  const create = (name: string, repoUrl: string, forgeCredentialId: string, who = ADMIN) =>
    listRoute.POST(req("/api/projects", who, "POST", { name, repoUrl, forgeCredentialId }));
  const one = "https://github.com/demo/site";
  const two = "git@github.com:sample/client.git";
  const before = (await (await getStore()).listProjects()).length;
  assert.equal((await create("Denied", one, personal.id, WRITE)).status, 403);
  assert.equal((await create("Wrong host", "https://gitlab.com/demo/site", personal.id)).status, 400);
  assert.equal((await create("Missing", "", personal.id)).status, 400);
  assert.equal((await create("Unknown", one, "missing-id")).status, 400);
  assert.equal((await (await getStore()).listProjects()).length, before);
  const a = await create("Home site", one, personal.id);
  const b = await create("Client site", two, work.id);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  const site = await a.json(), client = await b.json();
  assert.equal(site.forgeCredentialId, personal.id);
  assert.equal(client.forgeCredentialId, work.id);
  const view = "/api/settings/forge?projects=1";
  assert.equal((await vault.GET(req(view, WRITE))).status, 403);
  const accounts = await (await vault.GET(req(view, ADMIN))).json();
  assert.ok(accounts.projects.some((p: {id: string; credentialId: string}) => p.id === client.id && p.credentialId === work.id));
  assert.doesNotMatch(JSON.stringify(accounts), /personal-test-only|company-test-only|tokenEnc/);
  answerWith();
  await listPrs(site.id);
  await listPrs(client.id);
  assert.deepEqual(used("personal-test-only"), ["GET https://api.github.com/repos/demo/site/pulls?state=open&per_page=30"]);
  assert.deepEqual(used("company-test-only"), ["GET https://api.github.com/repos/sample/client/pulls?state=open&per_page=30"]);
  assert.equal((await patch(site.id, { forgeCredentialId: work.id }, ADMIN)).status, 200);
  answerWith();
  await listPrs(site.id);
  await listPrs(client.id);
  assert.equal(used("company-test-only").length, 2);
  assert.deepEqual(used("personal-test-only"), []);
  assert.equal((await patch(site.id, { forgeCredentialId: "" }, ADMIN)).status, 200);
  assert.equal((await (await getStore()).getProject(client.id))?.forgeCredentialId, work.id);
});

test("if an assigned GitHub account becomes unavailable, never substitute another identity", async () => {
  process.env.GITHUB_TOKEN = "server-test-only";
  const p = await project("https://github.com/demo/site", "unavailable-account");
  answerWith();
  const result = await (await listPrs(p.id)).json();
  assert.equal(result.forge.configured, false);
  assert.equal(sent.length, 0);
});

test("GitHub reports stay bound to the saved project, exact device and tracked branch", async () => {
  const report = await import("../src/app/api/projects/[id]/git/report/route");
  const c = await credential("github", "github-report-example");
  const p = await project("https://github.com/demo/site", c.id);
  const read = (q: string) => report.GET(req("/api/projects/" + p.id + "/git/report" + q, READ), ctx(p.id));
  const hash = "c".repeat(40);
  const send = async (remoteUrl: string, trackedBranch = "topic/site") => {
    const snap = await snapshot(p.id, MEMBER_LAPTOP, { deviceId: "dev-member-laptop", repos: [{ remoteUrl, branch: "topic/site", lastCommit: { hash }, trackedBranch, upstream: "origin/topic/site" }] });
    assert.equal(snap.status, 200);
    return "?device=dev-member-laptop&at=" + encodeURIComponent((await snap.json()).at);
  };
  answerWith(() => okJson({ TypeScript: 500, Python: 300, bogus: -1 }));
  assert.deepEqual((await (await read("")).json()).languages, [{ name: "TypeScript", bytes: 500 }, { name: "Python", bytes: 300 }]);
  assert.deepEqual(used("github-report-example"), ["GET https://api.github.com/repos/demo/site/languages"]);
  answerWith(() => okJson({ name: "topic/site", commit: { sha: hash } }));
  assert.equal((await read(await send("https://github.com/demo/elsewhere"))).status, 400);
  assert.equal((await read(await send("https://github.com/demo/site", "../other"))).status, 502);
  assert.equal(sent.length, 0);
  const good = await send("git@github.com:demo/site.git");
  assert.equal((await (await read(good)).json()).hash, hash);
  assert.deepEqual(used("github-report-example"), ["GET https://api.github.com/repos/demo/site/branches/topic%2Fsite"]);
  assert.equal((await read(good + "x")).status, 409);
});

test("language shares use source bytes, device comparisons separate dirty, stale and unknown states", async () => {
  const { languageShares, compareDevice } = await import("../src/lib/codeReport");
  const shares = languageShares(["JS", "TS", "C"].map(name => ({ name, bytes: 1 })));
  assert.equal(shares.rows.reduce((a, r) => a + Math.round(r.percent * 10), 0), 1000);
  assert.deepEqual(languageShares([]).rows, []);
  const hash = "a".repeat(40), next = "b".repeat(40);
  const r = { lastCommit: { hash }, upstream: "origin/main", statusKnown: true, comparisonKnown: true, upstreamHash: hash } as import("../src/lib/deviceData").GitRepoState;
  assert.equal(compareDevice(r, hash).tone, "ok");
  assert.equal(compareDevice({ ...r, dirty: true }, hash).tone, "warn");
  assert.equal(compareDevice({ ...r, statusKnown: undefined }, hash).tone, "muted");
  assert.equal(compareDevice({ ...r, upstream: null }, hash).counts, false);
  assert.equal(compareDevice(r, next).counts, false);
  assert.equal(compareDevice({ ...r, ahead: 2, behind: 1, upstreamHash: next }, next).counts, true);
  assert.equal(compareDevice({ ...r, fetchFailed: true }).counts, false);
});
