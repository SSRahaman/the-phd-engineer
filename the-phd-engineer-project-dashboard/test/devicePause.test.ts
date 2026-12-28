import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// `next` names its files without the ending; the bundler adds it (the same hook as in localHost.test.ts).
register(
  "data:text/javascript," + encodeURIComponent(`
    export async function resolve(spec, ctx, next) {
      if (/^next\\/(server|dist\\/.+)$/.test(spec) && !spec.endsWith(".js")) return next(spec + ".js", ctx);
      return next(spec, ctx);
    }`),
  import.meta.url,
);

/*
  A computer that is marked offline in Devices is told so (#card1433).

  >>> WHY: it was answered like a stranger, "unauthorized". `phd` then said to run `phd login`, and
  that does not help: only Resume in Devices does.

  Every request here goes the way of a real one: through the gate (src/proxy.ts), and to the route
  only when the gate lets it pass, with the headers the gate hands on. The token is a device token,
  registered and paused through the dashboard's own routes.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-the-pause";
process.env.PHD_AUTH = "required";
for (const k of ["PHD_MODE", "K_SERVICE", "PHD_PUBLIC_URL", "PHD_ALLOWED_HOSTS"]) delete process.env[k];

const { NextRequest } = await import("next/server");
const { default: proxy } = await import("../src/proxy");
const { getDocStore, getStore } = await import("../src/lib/store");
const { TOKENS } = await import("../src/lib/store/collections");
const { getDevice } = await import("../src/lib/devices");
const { principalForToken } = await import("../src/lib/auth/authenticate");
const { findTokenByRaw, mintToken, revokeToken } = await import("../src/lib/auth/tokens");
const { createUser, patchUser } = await import("../src/lib/auth/users");
const { startSession } = await import("../src/lib/auth/sessions");
const { evictAllCredentials } = await import("../src/lib/auth/credentialCache");
const me = await import("../src/app/api/auth/me/route");
const devices = await import("../src/app/api/devices/route");
const device = await import("../src/app/api/devices/[id]/route");
const sync = await import("../src/app/api/claude/sync/route");
const mcp = await import("../src/app/api/mcp/route");
const projects = await import("../src/app/api/projects/route");
const skill = await import("../src/app/api/skills/[name]/route");
const uploads = await import("../src/app/api/skills/uploads/route");
const files = await import("../src/app/api/claude/files/route");
const link = await import("../src/app/api/agent/link/route");

type Handler = (req: Request, ctx: never) => Promise<Response> | Response;
const SITE = "http://localhost:3000", TOLD = "Device is offline. Resume it in Devices.";
const PC = "dev_laptop1", SESSION = "11111111-2222-4333-8444-555555555555";

/** One request: through the gate, then to its route. */
async function ask(handler: Handler, method: string, path: string, o: { token?: string; from?: string; cookie?: string; body?: unknown; site?: string; params?: object } = {}) {
  const site = o.site ?? SITE;
  const headers: Record<string, string> = { host: new URL(site).host, "content-type": "application/json", ...(o.token ? { authorization: "Bearer " + o.token } : {}), ...(o.from === undefined ? {} : { "x-phd-device": o.from }), ...(o.cookie ? { cookie: o.cookie, origin: site } : {}) };
  const body = o.body === undefined ? undefined : JSON.stringify(o.body);
  const gate = await proxy(new NextRequest(site + path, { method, headers, body }));
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  const passed = new Headers();
  for (const name of (gate.headers.get("x-middleware-override-headers") ?? "").split(",")) passed.set(name, gate.headers.get("x-middleware-request-" + name) ?? "");
  return handler(new Request(site + path, { method, headers: passed, body }), { params: Promise.resolve(o.params ?? {}) } as never);
}
const rpc = (id: unknown, method: string, params: object = {}) => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, params });

const owner = (await createUser({ email: "owner@example.com", name: "Owner", role: "owner", passwordHash: null }))!;
const cookie = (await startSession(owner.id, new Request(SITE))).setCookie.split(";")[0];
const newToken = (more: object = {}) => mintToken({ kind: "device", name: "Laptop", userId: owner.id, scopes: ["read", "write"], ...more });
const { raw: token } = await newToken();
const registers = (as = token) => ask(devices.POST, "POST", "/api/devices", { token: as, body: { id: PC, name: "Laptop", agentVersion: "0.3.5" } });
assert.equal((await registers()).status, 200, "`phd login` ends with this call, which ties the token to the computer");

/** What the buttons in Devices send. */
async function setOffline(offline: boolean) {
  const r = await ask(device.PATCH, "PATCH", "/api/devices/" + PC, { cookie, body: { offline }, params: { id: PC } });
  assert.equal(r.status, 200);
}
/** Runs `fn` while the computer is marked offline. */
async function whilePaused<T>(fn: () => Promise<T>): Promise<T> {
  await setOffline(true);
  try { return await fn(); } finally { await setOffline(false); }
}

/** What a computer asks for all day, with the status it gets when it is not paused. */
const calls: [string, Handler, string, string, unknown, number, object?][] = [
  ["phd status", me.GET, "GET", "/api/auth/me", undefined, 200],
  ["a list", projects.GET, "GET", "/api/projects", undefined, 200],
  ["phd skills sync NAME", skill.GET, "GET", "/api/skills/none", undefined, 404, { name: "none" }],
  ["phd skills push", uploads.POST, "POST", "/api/skills/uploads", { name: "x" }, 400],
  ["registering again", devices.POST, "POST", "/api/devices", { id: PC, name: "Laptop", agentVersion: "0.3.5" }, 200],
  ["a session", sync.POST, "POST", "/api/claude/sync", { deviceId: PC, sessionId: SESSION, offset: 0, chunk: '{"type":"user"}\n' }, 200],
];
const send = ([, handler, method, path, body, , params]: (typeof calls)[number], as = token) => ask(handler, method, path, { token: as, body, params });

test("a paused computer is told so, whatever it asks for, and everything works again after Resume", async () => {
  for (const c of calls) assert.equal((await send(c)).status, c[5], "before: " + c[0]);
  await whilePaused(async () => {
    for (const c of calls) {
      const r = await send(c);
      assert.notEqual(r.status, 401, c[0]);
      assert.deepEqual(await r.json(), { error: TOLD, code: "device_paused" }, c[0]);
      assert.equal(r.headers.get("www-authenticate"), null, "nothing asks it to sign in: " + c[0]);
    }
  });
  for (const c of calls.filter((c) => c[0] !== "a session")) assert.equal((await send(c)).status, c[5], "after: " + c[0]);
});

test("the answer is a 403, except where an installed `phd` would keep a 403 for good", async () => {
  const status = await whilePaused(async () => Object.fromEntries(await Promise.all(calls.map(async (c) => [c[3], (await send(c)).status]))));
  assert.deepEqual(status, { "/api/auth/me": 403, "/api/projects": 403, "/api/skills/none": 403, "/api/skills/uploads": 403, "/api/devices": 423, "/api/claude/sync": 423 });
});

test("Claude gets the answer under the id of its call", async () => {
  const tool = rpc(7, "tools/call", { name: "phd_list_projects", arguments: {} });
  const call = (body: unknown, as = token) => ask(mcp.POST, "POST", "/api/mcp", { token: as, body });
  assert.equal((await (await call(tool)).json()).result.isError, undefined);
  await whilePaused(async () => {
    for (const [body, id] of [[tool, 7], [rpc("a-1", "initialize"), "a-1"], [rpc(0, "tools/list"), 0], [rpc(undefined, "notifications/initialized"), null], [[tool], null], [null, null]] as const) {
      const r = await call(body);
      assert.equal(r.status, 403);
      assert.equal(r.headers.get("www-authenticate"), null);
      assert.deepEqual(await r.json(), { jsonrpc: "2.0", id, error: { code: -32000, message: TOLD } });
    }
  });
  assert.equal((await call(tool)).status, 200);
});

test("nothing is carried out for a paused computer", async () => {
  const store = await getStore(), seen = (await getDevice(PC))!.lastSeenAt;
  await whilePaused(async () => {
    await ask(mcp.POST, "POST", "/api/mcp", { token, body: rpc(1, "tools/call", { name: "phd_create_project", arguments: { name: "Should not exist" } }) });
    await registers();
  });
  assert.ok(!(await store.listProjects()).some((p) => p.name === "Should not exist"));
  assert.equal((await getDevice(PC))!.lastSeenAt, seen);
});

test("a person whose sign-in has ended reads a sentence for people, because many pages show the reason as it is", async () => {
  const res = await proxy(new NextRequest(`${SITE}/api/drive`, { headers: { host: new URL(SITE).host, "sec-fetch-site": "same-origin" } }));
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "Your sign-in has ended. Reload the page and sign in again.", code: "unauthorized" });
});

test("a stranger learns nothing new: an unknown, expired or revoked token is answered as before, also of a paused computer", async () => {
  const docs = await getDocStore();
  /** Everything a caller can see of an answer. */
  const all = async (r: Response) => ({ status: r.status, headers: Object.fromEntries([...r.headers].filter(([k]) => k !== "date")), body: await r.text() });
  const asked = (as: string) => Promise.all([
    ask(projects.GET, "GET", "/api/projects", { token: as }), registers(as), ask(me.GET, "GET", "/api/auth/me", { token: as }),
    ask(mcp.POST, "POST", "/api/mcp", { token: as, body: rpc(7, "tools/list") }),
  ].map(async (r) => all(await r)));
  const unknown = await asked("phd_dev_" + "0".repeat(48));
  const gate = { status: 401, headers: { "content-type": "application/json", "www-authenticate": `Bearer realm="phd", resource_metadata="${SITE}/.well-known/oauth-protected-resource"` }, body: JSON.stringify({ error: "unauthorized — sign in, or send an access token as 'Authorization: Bearer <token>'", code: "unauthorized" }) };
  assert.deepEqual(unknown, [gate, gate, { status: 401, headers: { "content-type": "application/json" }, body: '{"error":"unauthorized"}' }, gate], "today's answer, word for word");

  await whilePaused(async () => {
    const left = (await createUser({ email: "left@example.com", name: "Left", role: "member", passwordHash: null }))!;
    const [expired, revoked, ofLeft] = await Promise.all([newToken({ deviceId: PC, ttlMs: 60_000 }), newToken({ deviceId: PC }), newToken({ deviceId: PC, userId: left.id })]);
    for (const t of [expired, revoked, ofLeft]) assert.equal((await ask(projects.GET, "GET", "/api/projects", { token: t.raw })).status, 403, "it is known");
    await docs.patch(TOKENS, expired.token.id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    await revokeToken((await findTokenByRaw(revoked.raw))!);
    await patchUser(left.id, { disabled: true });
    evictAllCredentials();
    for (const [why, t] of Object.entries({ expired, revoked, ofLeft })) assert.deepEqual(await asked(t.raw), unknown, why);
  });
});

test("the pause counts from the next request on, although a credential is remembered for 30 seconds", async () => {
  const works = async (as = token) => (await ask(projects.GET, "GET", "/api/projects", { token: as })).status;
  const { raw: other } = await newToken({ deviceId: "dev_other1" });
  const { raw: key } = await mintToken({ kind: "api", name: "CI", userId: owner.id, scopes: ["read"], deviceId: PC });
  const who = async () => { const p = await principalForToken(token); return [p?.deviceId, p?.scopes, p?.paused]; };
  assert.deepEqual([await works(), await works(other), await works(key)], [200, 200, 200]); // now it is remembered
  await whilePaused(async () => {
    assert.deepEqual([await works(), await works(other), await works(key)], [403, 200, 200], "only this computer: a person's own key is used on many");
    assert.deepEqual(await who(), [PC, [], true], "known, and it may do nothing: a route that forgets the pause refuses it all the same");
  });
  assert.deepEqual([await works(), await who()], [200, [PC, ["read", "write"], undefined]], "it has the permissions it had");
  assert.equal((await registers()).status, 200);
});

test("a computer that signed in with an access key is stopped too: phd names it with every request (#card1569)", async () => {
  const { raw: key } = await mintToken({ kind: "api", name: "Build server", userId: owner.id, scopes: ["read", "write"] });
  const from = (id: string | undefined, c: (typeof calls)[number]) => ask(c[1], c[2], c[3], { token: key, from: id, body: c[4], params: c[6] });
  const others = calls.filter((c) => c[0] !== "a session"), statuses = async (id?: string) => Promise.all(others.map(async (c) => (await from(id, c)).status));
  const free = others.map((c) => c[5]);
  assert.deepEqual(await statuses(PC), free);
  await whilePaused(async () => {
    for (const c of calls) assert.deepEqual(await (await from(PC, c)).json(), { error: TOLD, code: "device_paused" }, c[0]);
    const claude = await ask(mcp.POST, "POST", "/api/mcp", { token: key, from: PC, body: rpc(7, "tools/call", { name: "phd_create_project", arguments: { name: "Not from here" } }) });
    assert.deepEqual([claude.status, await claude.json()], [403, { jsonrpc: "2.0", id: 7, error: { code: -32000, message: TOLD } }]);
    // The same key on another computer goes on, and a name that is none is no reason to fail.
    for (const id of ["dev_other1", "", "a/b", "../devices", "______", "__proto__", "x".repeat(500)]) assert.deepEqual(await statuses(id), free, id.slice(0, 20));
  });
  assert.deepEqual(await statuses(PC), free, "after Resume");
  assert.ok(!(await (await getStore()).listProjects()).some((p) => p.name === "Not from here"));
});

test("an older phd does not name the computer: what it sends about a paused one is refused all the same (#card1569)", async () => {
  const { raw: key } = await mintToken({ kind: "api", name: "Old", userId: owner.id, scopes: ["read", "write"] });
  const session = () => ask(sync.POST, "POST", "/api/claude/sync", { token: key, body: { deviceId: PC, sessionId: "22222222-2222-4333-8444-555555555555", offset: 0, chunk: '{"type":"user"}\n' } });
  const report = () => ask(files.PUT, "PUT", "/api/claude/files", { token: key, body: { deviceId: PC, files: [] } });
  const project = await (await getStore()).createProject({ name: "Atlas", slug: "atlas" });
  const tie = () => ask(link.POST, "POST", "/api/agent/link", { token: key, body: { deviceId: PC, projectId: project.id, path: "/work/atlas" } });
  await whilePaused(async () => {
    const [s, f, l] = [await session(), await report(), await tie()];
    assert.deepEqual([l.status, await l.json()], [403, { error: TOLD, code: "device_paused" }], "phd link: `phd` tells every other 403 to sign in again, which does not help here (#card1720)");
    assert.deepEqual([s.status, await s.json()], [423, { error: TOLD, code: "device_paused" }], "not 403: an installed phd would never offer this session again");
    assert.deepEqual([f.status, await f.json()], [403, { error: TOLD, code: "device_paused" }]);
  });
  assert.deepEqual([(await session()).status, (await report()).status, (await tie()).status], [200, 200, 200], "after Resume, whole");
});

test("naming a computer gives no right: a token of one computer cannot speak for another", async () => {
  const { raw: other } = await newToken({ deviceId: "dev_other1" });
  const { raw: reader } = await mintToken({ kind: "api", name: "Reader", userId: owner.id, scopes: ["read"] });
  await whilePaused(async () => assert.equal((await ask(projects.GET, "GET", "/api/projects", { token: other, from: PC })).status, 200, "its own sign-in says which computer it is"));
  assert.equal((await ask(devices.POST, "POST", "/api/devices", { token: reader, from: PC, body: { id: PC, name: "Mine" } })).status, 403);
  assert.equal((await principalForToken(reader, PC))?.deviceId, null, "an access key speaks for a person, never for a computer");
});

test("the dashboard without sign-in tells it as well, also when it is called by a public name", async () => {
  delete process.env.PHD_AUTH;
  try {
    const list = (more: object = {}) => ask(devices.GET, "GET", "/api/devices", { token, ...more }), byName = { site: "https://phd.example.com" };
    const claude = (more: object = {}) => ask(mcp.POST, "POST", "/api/mcp", { token, body: rpc(7, "tools/list"), ...more });
    assert.deepEqual([(await list()).status, (await list(byName)).status, (await claude(byName)).status], [200, 200, 200]);
    await setLocal(true);
    for (const more of [{}, byName]) {
      const [l, c] = [await list(more), await claude(more)];
      assert.deepEqual([l.status, await l.json()], [423, { error: TOLD, code: "device_paused" }]);
      assert.deepEqual([c.status, await c.json()], [403, { jsonrpc: "2.0", id: 7, error: { code: -32000, message: TOLD } }]);
    }
    const { raw: key } = await mintToken({ kind: "api", name: "CI", userId: owner.id, scopes: ["read"] });
    for (const more of [{}, byName]) assert.deepEqual([(await list({ ...more, token: key })).status, (await list({ ...more, token: key, from: PC })).status], [200, 423], "an access key as well, when phd names the computer");
    // Most lists never ask who is calling here, so by a public name the gate alone holds them back.
    assert.equal((await ask(projects.GET, "GET", "/api/projects", { token, ...byName })).status, 403);
    const stranger = { ...byName, token: "phd_dev_" + "0".repeat(48) };
    assert.equal((await (await list(stranger)).json()).code, "host_not_allowed", "as before");
    assert.equal((await list({ token: stranger.token })).status, 401, "as before");
    await setLocal(false);
    assert.equal((await list()).status, 200);
  } finally { await setLocal(false); process.env.PHD_AUTH = "required"; }

  async function setLocal(offline: boolean) {
    const r = await device.PATCH(new Request(SITE + "/api/devices/" + PC, { method: "PATCH", headers: { "sec-fetch-site": "same-origin" }, body: JSON.stringify({ offline }) }), { params: Promise.resolve({ id: PC }) });
    assert.equal(r.status, 200);
  }
});
