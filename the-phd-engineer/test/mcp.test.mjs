/** `phd mcp`: a stdio JSON-RPC proxy to POST /api/mcp, with the bearer attached and four local tools merged in. */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { saveConfig } from "../lib/config.mjs";
import { handleMessage, LOCAL_TOOLS } from "../lib/mcp.mjs";
import { CLI, cleanup, makeRepo, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A, SESSION_B, writeTranscript } from "./helpers/transcripts.mjs";

let fake, box, repo;
before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.down = false; fake.sessions.clear(); fake.devices.clear(); fake.git.clear(); fake.index.clear();
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test box" }, box.env);
  repo = makeRepo(path.join(box.root, "shop"), box.env, { "src/a/x.js": "export const x = 1;\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
});

/** Talk to a real `phd mcp` process over stdio. */
function client(env, cwd) {
  const child = spawn(process.execPath, [CLI, "mcp"], { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", stderr = "";
  const waiting = new Map();
  child.stderr.on("data", (d) => { stderr += d; });
  child.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
      const key = Array.isArray(msg) ? "batch" : msg.id;
      waiting.get(key)?.(msg); waiting.delete(key);
    }
  });
  let id = 0;
  return {
    request: (method, params) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, ...(params ? { params } : {}) }) + "\n"); }),
    notify: (method) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n"),
    raw: (line, key) => new Promise((resolve) => { waiting.set(key, resolve); child.stdin.write(line + "\n"); }),
    close: () => new Promise((resolve) => { child.on("close", (code) => resolve({ code, stderr })); child.stdin.end(); }),
  };
}

test("initialize, tools/list (server tools + local tools), tools/call forwarded with the bearer, ping answered locally", async () => {
  const c = client({ ...box.env, CLAUDE_PROJECT_DIR: repo }, repo);

  const init = await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.serverInfo.name, "the-phd-engineer", "the dashboard's own answer, passed through");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  c.notify("notifications/initialized");

  const list = await c.request("tools/list");
  const names = list.result.tools.map((t) => t.name);
  assert.deepEqual(names, ["phd_health", "phd_list_projects", "phd_add_card", "phd_index_project", "phd_git_sync", "phd_sync_session", "phd_save_skill"]);
  assert.ok(list.result.tools.every((t) => t.inputSchema?.type === "object" && t.description));

  const call = await c.request("tools/call", { name: "phd_add_card", arguments: { title: "Fix rounding", kind: "bug" } });
  assert.deepEqual(JSON.parse(call.result.content[0].text), { tool: "phd_add_card", args: { title: "Fix rounding", kind: "bug" } });

  const before = fake.calls("/api/mcp").length;
  assert.deepEqual((await c.request("ping")).result, {});
  assert.equal(fake.calls("/api/mcp").length, before, "ping does not need the network");

  const unknown = await c.request("tools/call", { name: "phd_no_such_tool", arguments: {} });
  assert.equal(unknown.error.code, -32602, "the dashboard's error comes back untouched");
  const batch = await c.raw(JSON.stringify([{ jsonrpc: "2.0", id: 901, method: "ping" }, { jsonrpc: "2.0", id: 902, method: "tools/list" }]), "batch");
  assert.deepEqual(batch.map((m) => m.id), [901, 902]);
  const bad = await c.raw("this is not json", null);
  assert.equal(bad.error.code, -32700);

  const { code, stderr } = await c.close();
  assert.equal(code, 0);
  assert.equal(stderr, "");

  const posts = fake.calls("/api/mcp", "POST");
  assert.ok(posts.length >= 5);
  for (const p of posts) {
    assert.equal(p.auth, `Bearer ${TEST_TOKEN}`);
    assert.match(p.type, /application\/json/);
    assert.match(p.accept, /application\/json/);
  }
  assert.deepEqual(posts.map((p) => p.body.method).slice(0, 4), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  assert.equal(posts[3].body.params.name, "phd_add_card", "forwarded as it came");
});

test("the three local tools of a project run on this machine and push to the dashboard", async () => {
  const { text } = writeTranscript(box.claudeDir, { cwd: repo, count: 3 });
  const ctx = { env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, cwd: repo };
  const call = async (name, args = {}) => JSON.parse((await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx)).result.content[0].text);

  const idx = await call("phd_index_project");
  assert.equal(idx.ok, true);
  assert.equal(idx.indexed, repo);
  assert.equal(fake.index.get("p_shop").index.fileCount, 2);
  assert.equal(fake.index.get("p_shop").deviceId, "dev_0123456789abcdef01234567");

  writeTree(repo, { "shop_api/hooks.py": 'app_name = "shop_api"\n', "shop_api/api.py": "import frappe\n\n@frappe.whitelist()\ndef ping(): pass\n" });
  const frappe = await call("phd_index_project");
  assert.deepEqual(frappe.offers.map((a) => [a.app, a.functions, a.docTypes, a.kept]), [["shop_api", 1, 0, false]]);
  fake.failNext.push({ match: /PUT .*\/app-api$/, status: 200, body: { ok: true, kept: true, from: "office" }, times: 1 });
  const kept = await call("phd_index_project");
  assert.deepEqual(kept.offers.map((a) => [a.kept, a.from]), [[true, "office"]], "the list of another computer stays, and Claude hears whose");
  assert.equal(idx.offers, undefined, "a project without Frappe has no such line");
  rmSync(path.join(repo, "shop_api"), { recursive: true });

  const git = await call("phd_git_sync");
  assert.equal(git.repos[0].branch, "main");
  assert.equal(fake.git.get("p_shop").length, 1);

  const sync = await call("phd_sync_session");
  assert.deepEqual(sync.sessions, [{ session: SESSION_A, status: "ok", sentBytes: Buffer.byteLength(text) }]);
  assert.equal(fake.sessions.get(SESSION_A).raw, text);
  assert.equal(fake.calls("/api/mcp").length, 0, "none of these went through the server's tool endpoint");

  assert.equal(idx.leftOut, undefined, "nothing to say, so no such line");
  assert.equal("leftOut" in fake.index.get("p_shop"), false);
  writeTree(repo, { ".phd-features.json": '[{ "name": "Shop", "dirs": ["src"] }, { "name": "Billing" }]' });
  const some = await call("phd_index_project");
  assert.deepEqual([some.ok, some.features, some.leftOut], [true, 1, ['.phd-features.json: entry 2 (Billing) has no list "dirs", so it is not in the index']]);
  assert.deepEqual(fake.index.get("p_shop").leftOut, some.leftOut, "and the page Code shows the same (#card1801)");

  const elsewhere = await handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "phd_git_sync", arguments: { path: box.root } } }, ctx);
  assert.equal(elsewhere.result.isError, true);
  assert.match(elsewhere.result.content[0].text, /not linked to a dashboard project.*phd link/);
});

test("a local tool says back an argument that it does not know or cannot use, and sends nothing (#card1797)", async () => {
  writeTranscript(box.claudeDir, { cwd: repo, count: 3 });
  const ctx = { env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, cwd: repo };
  const call = async (name, args) => { const { result } = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx); return [result.isError ?? false, result.content[0].text]; };
  for (const [name, args, said] of [
    ["phd_git_sync", { Fetch: true }, 'Unknown argument "Fetch". This tool takes path and fetch. Nothing was sent.'],
    ["phd_git_sync", { fetch: "yes" }, "fetch must be true or false. Nothing was sent."],
    ["phd_index_project", { application: "shop" }, 'Unknown argument "application". This tool takes path and app. Nothing was sent.'],
    ["phd_index_project", { app: ["shop"] }, "app must be text. Nothing was sent."],
    ["phd_index_project", ["shop"], "The arguments must be an object with path and app. Nothing was sent."],
    ["phd_sync_session", { sesion: SESSION_A }, 'Unknown argument "sesion". This tool takes path and session. Nothing was sent.'],
    ["phd_sync_session", { path: 7 }, "path must be text. Nothing was sent."],
  ]) assert.deepEqual(await call(name, args), [true, said]);
  assert.equal(fake.requests.length, 0);

  const [refused, said] = await call("phd_sync_session", { session: SESSION_B });
  assert.equal(refused, true);
  assert.equal(said, `Session "${SESSION_B}" is not on this computer, so nothing was sent. Leave session out to send every session of this project. A session of another computer is sent from there.`);
  assert.equal(fake.sessions.size, 0);

  // null is "left out" for a client that names every argument
  const [failed, all] = await call("phd_sync_session", { path: null, session: null });
  assert.deepEqual([failed, JSON.parse(all).sessions.map((s) => s.session)], [false, [SESSION_A]]);
  assert.ok(LOCAL_TOOLS.every((t) => t.inputSchema.additionalProperties === false), "and a client that checks for itself knows it before the call");
});

test("an index over 7 MB goes up with two levels of folders, and Claude hears that it is not all (#card1797)", async () => {
  // 7,200 folders with long names: what is over 7 MB of an index is its tree
  const long = (s) => s.padEnd(240, "x");
  for (let a = 0; a < 2; a++) for (let b = 0; b < 60; b++) for (let c = 0; c < 60; c++) mkdirSync(path.join(repo, long(`a${a}`), long(`b${b}`), long(`c${c}`)), { recursive: true });
  const { result } = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_index_project" } }, { env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, cwd: repo });
  assert.deepEqual(JSON.parse(result.content[0].text).leftOut, ["The index is larger than 7 MB, so it shows the first two levels of folders. Their sizes count everything inside"]);
  const { dirTree } = fake.index.get("p_shop").index, deep = (n) => n.children.length ? 1 + Math.max(...n.children.map(deep)) : 0;
  assert.equal(deep(dirTree), 2);
});

test("dashboard unreachable, token refused, not signed in: the proxy still starts and says what to do", async () => {
  const ctx = { env: box.env, cwd: repo };
  const req = (method, params) => handleMessage({ jsonrpc: "2.0", id: 7, method, params }, ctx);

  saveConfig({ token: "phd_dev_REVOKEDrevokedREVOKED000000" }, box.env);
  const refused = await req("tools/call", { name: "phd_add_card", arguments: {} });
  assert.equal(refused.error.code, -32001);
  assert.match(refused.error.message, /did not accept this machine's token.*phd login/);
  assert.ok(!JSON.stringify(refused).includes("REVOKED"));

  saveConfig({ url: "http://127.0.0.1:9", token: TEST_TOKEN }, box.env);
  const init = await req("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.serverInfo.name, "phd");
  assert.match(init.result.instructions, /not reachable/);
  assert.deepEqual((await req("tools/list")).result.tools.map((t) => t.name), LOCAL_TOOLS.map((t) => t.name));
  // each local tool says what it is in the dashboard's own terms: a title, and every hint written out
  const hinted = Object.fromEntries(LOCAL_TOOLS.map((t) => [t.name, t.annotations]));
  assert.deepEqual(hinted, {
    phd_index_project: { title: "Index this checkout", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    phd_git_sync: { title: "Send git state", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    phd_sync_session: { title: "Upload Claude Code sessions", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    phd_save_skill: { title: "Save a skill here and send it", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  });
  for (const t of LOCAL_TOOLS) assert.equal(t.title, t.annotations.title, t.name);
  assert.equal(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, ctx), null, "a notification never gets an answer");

  // a computer that is marked offline in Devices: refused with the dashboard's own sentence, as an answer to the call
  saveConfig({ url: fake.url }, box.env);
  const refusal = { jsonrpc: "2.0", id: 7, error: { code: -32000, message: "Device is offline. Resume it in Devices." } };
  const paused = { match: /^POST \/api\/mcp$/, status: 403, body: refusal, times: 9 };
  fake.failNext.push(paused);
  assert.match((await req("initialize")).result.instructions, /\(Device is offline\. Resume it in Devices\.\)/);
  assert.deepEqual(await req("tools/call", { name: "phd_add_card", arguments: {} }), refusal);
  paused.times = 0;

  saveConfig({ token: null }, box.env);
  assert.match((await req("tools/call", { name: "phd_list_projects" })).error.message, /not signed in.*phd login/);
  assert.equal((await handleMessage({ id: 1, method: "x" }, ctx)).error.code, -32600);
});

test("a refusal that does not name the call is still the answer to it (#card1410)", async () => {
  // both as the dashboard sends them: its MCP route for a call of 5 MB, and the gate before it for one of 9 MB
  for (const [status, body, said] of [
    [413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, "Request too large"],
    [413, { error: "This is too large (9 MB). At most 8 MB can be sent at once. Nothing was saved." }, "This is too large (9 MB). At most 8 MB can be sent at once. Nothing was saved."],
    [403, { error: "Device is offline. Resume it in Devices.", code: "device_paused" }, "Device is offline. Resume it in Devices."],
  ]) {
    const refusal = { match: /^POST \/api\/mcp$/, status, body, times: 9 };
    fake.failNext.push(refusal);
    const c = client({ ...box.env, CLAUDE_PROJECT_DIR: repo }, repo);
    const init = await c.request("initialize");
    const call = await Promise.race([c.request("tools/call", { name: "phd_add_drive_doc", arguments: {} }), sleep(3000, "Claude waits for ever")]);
    await c.close();
    refusal.times = 0;
    assert.ok(init.result.instructions.includes(`(${said})`), init.result.instructions);
    assert.equal(call.error?.message, said, JSON.stringify(call));
  }
});
