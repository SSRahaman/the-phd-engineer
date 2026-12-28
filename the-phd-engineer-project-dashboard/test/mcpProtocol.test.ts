import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The protocol's own rules, revision 2025-11-25: which revisions this server speaks, what it
  does with the version header, how it introduces itself, what a tool may be called, and what a
  model is told when it calls a tool wrongly.

  >>> WHY these tests exist: a revision named in PROTOCOL_VERSIONS is a promise to a client we
  never see. Nothing in the app breaks when the promise is false. A person's Claude just says
  "failed to connect". So each thing the revision asks of a server like this one is pinned here:
    1. it answers in the revision asked for, and sends an older client only what its revision has;
    2. a revision it does not speak, named in the header, is refused with 400, and nothing runs;
    3. the pictures it offers are the app's own files, the size it says, open without sign-in;
    4. every tool name fits the naming guidance, and every schema refuses unknown arguments;
    5. a tool called with missing or wrong arguments answers the MODEL, not the protocol.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-mcp-protocol-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-mcp-protocol";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_PUBLIC_URL;
delete process.env.K_REVISION;

const { handleMessage, PROTOCOL_VERSIONS, protocolHeaderProblem, serverInfoFor } = await import("../src/lib/mcp/rpc");
const { buildTools, serverCard } = await import("../src/app/api/mcp/tools");
const { POST } = await import("../src/app/api/mcp/route");
const { APP_DESCRIPTION } = await import("../src/lib/appInfo");
const { isPublicPath } = await import("../src/lib/auth/policy");
const { resetStores } = await import("../src/lib/store");
const { default: manifest } = await import("../src/app/manifest");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const rpc = (method: string, params?: unknown, id: number | string = 1) => ({ jsonrpc: "2.0", id, method, params });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- protocol answers are read loosely
type Loose = any;

const ORIGIN = "http://127.0.0.1:4400";
const LOCAL = { "sec-fetch-site": "same-origin" };
async function mcp(body: unknown, headers: Record<string, string> = {}) {
  const res = await POST(new Request(`${ORIGIN}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:4400", ...LOCAL, ...headers }, body: JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: (text ? JSON.parse(text) : null) as Loose };
}
const init = (version: string) => rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "c", version: "1" } });

const OLDER = PROTOCOL_VERSIONS.filter((v: string) => v !== "2025-11-25");

/* ── 1. revisions ─────────────────────────────────────────────────────────── */

test("revisions: newest first, each once, and 2025-11-25 is the newest spoken", () => {
  assert.equal(PROTOCOL_VERSIONS[0], "2025-11-25");
  assert.deepEqual([...PROTOCOL_VERSIONS], [...new Set(PROTOCOL_VERSIONS)].sort().reverse());
  for (const v of PROTOCOL_VERSIONS) assert.match(v, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(OLDER, ["2025-06-18", "2025-03-26", "2024-11-05"]);
});

test("initialize: the answer is in the revision asked for; one this server does not know gets the newest", async () => {
  const toy = { tools: [], canWrite: false, serverInfo: serverCard("https://phd.test"), instructions: "i" };
  for (const v of PROTOCOL_VERSIONS) {
    const r = (await handleMessage(init(v), toy))!.result as Loose;
    assert.equal(r.protocolVersion, v);
  }
  for (const odd of ["2026-07-28", "1999-01-01", "", "2025-11-25 ", "latest"]) {
    const r = (await handleMessage(init(odd), toy))!.result as Loose;
    assert.equal(r.protocolVersion, "2025-11-25", `asked ${JSON.stringify(odd)}`);
  }
  // not a string at all: still an answer, never a crash
  const none = (await handleMessage(rpc("initialize", { protocolVersion: 20251125 }), toy))!.result as Loose;
  assert.equal(none.protocolVersion, "2025-11-25");
});

test("initialize: the description, pictures and link go to a 2025-11-25 client, and an older one gets only what its revision has", async () => {
  const card = serverCard("https://phd.test");
  const toy = { tools: [], canWrite: false, serverInfo: card, instructions: "i" };
  const now = (await handleMessage(init("2025-11-25"), toy))!.result as Loose;
  assert.deepEqual(now.serverInfo, card);
  assert.deepEqual(Object.keys(now.serverInfo).sort(), ["description", "icons", "name", "title", "version", "websiteUrl"]);
  for (const v of OLDER) {
    const old = (await handleMessage(init(v), toy))!.result as Loose;
    assert.deepEqual(old.serverInfo, { name: "phd-engineer", title: "PhD Engineer", version: "local" }, v);
  }
  // a client that asked for something unknown is answered in the newest revision, so it gets the newest shape
  const unknown = (await handleMessage(init("2031-01-01"), toy))!.result as Loose;
  assert.deepEqual(unknown.serverInfo, card);
  // a server with no title has none invented for it
  assert.deepEqual(serverInfoFor("2025-06-18", { name: "n", version: "1", description: "d", websiteUrl: "https://x.test" }), { name: "n", version: "1" });
  assert.deepEqual(serverInfoFor("2025-11-25", { name: "n", version: "1", description: "d" }), { name: "n", version: "1", description: "d" });
});

/* ── 2. the version header ────────────────────────────────────────────────── */

test("version header (pure): none and every listed revision pass; anything else is refused, except on initialize", () => {
  const list = rpc("tools/list");
  assert.equal(protocolHeaderProblem(null, list), null);
  assert.equal(protocolHeaderProblem("", list), null);
  assert.equal(protocolHeaderProblem("   ", list), null);
  for (const v of PROTOCOL_VERSIONS) {
    assert.equal(protocolHeaderProblem(v, list), null, v);
    assert.equal(protocolHeaderProblem(` ${v} `, list), null, `${v} with spaces`);
  }
  // near misses included: one digit short, one long, two values in one header, another case
  for (const bad of ["2026-07-28", "1999-01-01", "latest", "2025-11-25, 2025-06-18", "2025-1-25", "2025-11-250", "2025-11-25x", "V2025-11-25"]) {
    const p = protocolHeaderProblem(bad, list);
    assert.ok(p, `${JSON.stringify(bad)} must be refused`);
    assert.equal(p!.id, null);
    assert.equal(p!.error!.code, -32600);
    assert.deepEqual((p!.error!.data as { supported: string[] }).supported, [...PROTOCOL_VERSIONS]);
    assert.ok(!JSON.stringify(p).includes(bad), "the answer repeats nothing the client sent");
  }
  // initialize: nothing is agreed yet, so the header cannot be wrong
  assert.equal(protocolHeaderProblem("2026-07-28", init("2026-07-28")), null);
  // but only a lone initialize: a batch, a notification or another method is held to the header
  assert.ok(protocolHeaderProblem("2026-07-28", [init("2026-07-28")]));
  assert.ok(protocolHeaderProblem("2026-07-28", [init("2026-07-28"), list]));
  assert.ok(protocolHeaderProblem("2026-07-28", { jsonrpc: "2.0", method: "notifications/initialized" }));
  assert.ok(protocolHeaderProblem("2026-07-28", { method: "Initialize" }));
  assert.ok(protocolHeaderProblem("2026-07-28", null));
  assert.ok(protocolHeaderProblem("2026-07-28", "initialize"));
});

test("version header (the endpoint): an unsupported revision gets 400 and nothing runs; initialize still negotiates", async () => {
  // every listed revision, and no header at all, are served
  assert.equal((await mcp(rpc("tools/list"))).status, 200);
  for (const v of PROTOCOL_VERSIONS) {
    const ok = await mcp(rpc("tools/list"), { "mcp-protocol-version": v });
    assert.equal(ok.status, 200, v);
    assert.ok(ok.json.result.tools.length > 0);
  }

  // a revision this server does not speak
  const refused = await mcp(rpc("tools/list"), { "mcp-protocol-version": "2026-07-28" });
  assert.equal(refused.status, 400);
  assert.equal(refused.json.jsonrpc, "2.0");
  assert.equal(refused.json.error.code, -32600);
  assert.deepEqual(refused.json.error.data.supported, [...PROTOCOL_VERSIONS]);
  assert.ok(!refused.text.includes("2026-07-28"));
  assert.equal(refused.headers.get("access-control-allow-origin"), "*", "a browser-based client can read why it was refused");
  assert.equal(refused.headers.get("cache-control"), "no-store");

  // a write under a refused header changes nothing
  const write = await mcp(rpc("tools/call", { name: "phd_create_project", arguments: { name: "Made under a bad header" } }), { "mcp-protocol-version": "1999-01-01" });
  assert.equal(write.status, 400);
  const projects = await mcp(rpc("tools/call", { name: "phd_list_projects", arguments: {} }));
  assert.ok(!projects.text.includes("Made under a bad header"));

  // the same header on initialize: the body negotiates, and the answer names a revision this server speaks
  const first = await mcp(init("2026-07-28"), { "mcp-protocol-version": "2026-07-28" });
  assert.equal(first.status, 200);
  assert.equal(first.json.result.protocolVersion, "2025-11-25");
  // a notification under a bad header is refused too (it would otherwise be a silent 202)
  const note = await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": "2026-07-28" });
  assert.equal(note.status, 400);
  // and under a good one it is accepted with no body
  const fine = await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": "2025-11-25" });
  assert.deepEqual([fine.status, fine.text], [202, ""]);
});

/* ── 3. how the server introduces itself ──────────────────────────────────── */

test("the endpoint's own card: the app's sentence, pictures on this origin, a link to this dashboard", async () => {
  const now = (await mcp(init("2025-11-25"))).json.result;
  assert.equal(now.protocolVersion, "2025-11-25");
  assert.equal(now.serverInfo.name, "phd-engineer");
  assert.equal(now.serverInfo.title, "PhD Engineer");
  assert.equal(now.serverInfo.description, APP_DESCRIPTION);
  assert.equal(now.serverInfo.websiteUrl, ORIGIN);
  assert.ok(now.serverInfo.icons.length >= 2);
  for (const icon of now.serverInfo.icons) assert.equal(new URL(icon.src).origin, ORIGIN, "never a third party's picture");
  const old = (await mcp(init("2025-06-18"))).json.result;
  assert.deepEqual(Object.keys(old.serverInfo).sort(), ["name", "title", "version"]);
});

test("the pictures are the app's own files: they exist, are the size stated, are on the home-screen manifest, and need no sign-in", () => {
  const card = serverCard("https://phd.example");
  const onManifest = manifest().icons ?? [];
  assert.ok(card.icons && card.icons.length >= 2);
  const kinds = new Set<string>();
  for (const icon of card.icons!) {
    const url = new URL(icon.src);
    assert.equal(url.origin, "https://phd.example");
    assert.equal(url.search, "");
    const file = path.join("src", "app", url.pathname);
    assert.ok(existsSync(file), `${file} must exist`);
    assert.ok(isPublicPath(url.pathname), `${url.pathname} must be open without sign-in, or a client draws a broken picture`);
    assert.equal(icon.sizes?.length, 1);
    kinds.add(icon.mimeType ?? "");
    if (icon.mimeType === "image/png") {
      // a PNG says its own size: width and height are the two 4-byte numbers after the IHDR tag
      const head = readFileSync(file).subarray(0, 24);
      assert.equal(head.subarray(1, 4).toString("latin1"), "PNG");
      assert.equal(`${head.readUInt32BE(16)}x${head.readUInt32BE(20)}`, icon.sizes![0]);
    } else {
      assert.equal(icon.mimeType, "image/svg+xml");
      assert.equal(icon.sizes![0], "any");
      assert.match(readFileSync(file, "utf8"), /^<svg /);
    }
    const same = onManifest.find((m) => m.src === url.pathname && m.type === icon.mimeType && m.sizes === icon.sizes![0]);
    assert.ok(same, `${url.pathname} is not on the manifest with the same kind and size`);
  }
  // PNG is the kind every client can draw; the SVG is the sharp one for those that can
  assert.ok(kinds.has("image/png") && kinds.has("image/svg+xml"));
});

test("the app's one sentence is written in one place", () => {
  const holders: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && readFileSync(p, "utf8").includes(APP_DESCRIPTION)) holders.push(p.split(path.sep).join("/"));
    }
  };
  walk("src");
  assert.deepEqual(holders, ["src/lib/appInfo.ts"]);
  assert.ok(APP_DESCRIPTION.length > 20 && APP_DESCRIPTION.length < 160 && APP_DESCRIPTION.endsWith("."));
  assert.equal(manifest().description, APP_DESCRIPTION);
});

/* ── 4. names and schemas ─────────────────────────────────────────────────── */

const via = { origin: ORIGIN, headers: { ...LOCAL } };

test("every tool name fits the naming guidance: 1 to 128 of A-Z a-z 0-9 _ - . and nothing else", () => {
  const tools = buildTools(via);
  assert.ok(tools.length >= 60);
  for (const t of tools) {
    assert.match(t.name, /^[A-Za-z0-9_.-]{1,128}$/, t.name);
    // this server's own convention, tighter than the guidance: one prefix, lower case, no dots or dashes
    assert.match(t.name, /^phd_[a-z0-9_]{2,60}$/, t.name);
  }
  assert.equal(new Set(tools.map((t) => t.name.toLowerCase())).size, tools.length, "no two names differ only by case");
});

test("every tool takes an object and refuses arguments it does not name; one with no arguments says exactly that", () => {
  const tools = buildTools(via);
  let bare = 0;
  for (const t of tools) {
    const sch = t.inputSchema as { type?: string; properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown; $schema?: unknown };
    assert.equal(sch.type, "object", t.name);
    assert.equal(sch.additionalProperties, false, `${t.name} must refuse unknown arguments`);
    assert.equal(sch.$schema, undefined, `${t.name}: no dialect named, so the revision's default applies`);
    if (!Object.keys(sch.properties ?? {}).length) {
      bare += 1;
      assert.equal(sch.required, undefined, t.name);
    }
  }
  assert.ok(bare >= 1, "the table has tools with no arguments, so the rule above is exercised");
});

test("the schemas name no dialect and use only keywords that every dialect reads the same way", () => {
  // the revision's default dialect is JSON Schema 2020-12; older clients assumed draft-07.
  // A schema built from these keywords means the same in both, so one table serves every client.
  const PLAIN = new Set(["type", "description", "properties", "required", "additionalProperties", "items", "enum", "maxLength", "maxItems"]);
  const seen = new Set<string>();
  const walk = (node: unknown, where: string) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      seen.add(key);
      assert.ok(PLAIN.has(key), `${where}: "${key}" is not one of the plain keywords`);
      if (key === "properties") for (const [name, prop] of Object.entries(value as Record<string, unknown>)) walk(prop, `${where}.${name}`);
      if (key === "items") walk(value, `${where}[]`);
    }
  };
  for (const t of buildTools(via)) walk(t.inputSchema, t.name);
  for (const used of ["type", "properties", "required", "additionalProperties", "items", "enum"]) assert.ok(seen.has(used), `${used} is used somewhere, so the walk reached it`);
});

/* ── 5. a wrong call answers the model ────────────────────────────────────── */

test("a tool called with nothing, or with the wrong kind of value, is a result the model reads: never a protocol error, never a change", async () => {
  const tools = buildTools(via);
  const deps = { tools, canWrite: true, serverInfo: serverCard(ORIGIN), instructions: "" };
  const withRequired = tools.filter((t) => ((t.inputSchema as { required?: string[] }).required ?? []).length > 0);
  assert.ok(withRequired.length >= 40);
  for (const t of withRequired) {
    const required = (t.inputSchema as { required: string[] }).required;
    const properties = (t.inputSchema as { properties: Record<string, { type: string }> }).properties;
    const wrongKind = Object.fromEntries(required.map((k) => [k, properties[k].type === "object" ? 42 : { odd: true }]));   // 42 for a text is that text
    for (const args of [{}, wrongKind, undefined, "not an object", [1, 2]]) {
      const res = (await handleMessage(rpc("tools/call", { name: t.name, arguments: args }), deps))!;
      assert.equal(res.error, undefined, `${t.name}: bad arguments are not a protocol error`);
      const result = res.result as { isError?: boolean; content: { type: string; text: string }[] };
      assert.equal(result.isError, true, `${t.name} with ${JSON.stringify(args)}`);
      assert.equal(result.content[0].type, "text");
      assert.ok(result.content[0].text.includes(required[0]), `${t.name}: the answer names the missing argument, got ${JSON.stringify(result.content[0].text)}`);
      assert.ok(!/failed on the server/.test(result.content[0].text), `${t.name}: refused in words, not crashed`);
    }
  }
  // a field that is needed and is the only one left out: this one took every tag off the picture (#card1720)
  for (const more of [{}, { tags: null }]) {
    const { result } = (await handleMessage(rpc("tools/call", { name: "phd_tag_asset", arguments: { assetId: "a1", ...more } }), deps))! as { result: { isError?: boolean; content: { text: string }[] } };
    assert.deepEqual([result.isError, result.content[0].text], [true, '`tags` must be the full list of tags, like ["one", "two"]. An empty list takes them all off. Nothing was done.']);
  }
  // a list for any text of any tool is said back with its name, before the tool runs (#card1720)
  for (const t of tools) for (const [key, { type }] of Object.entries((t.inputSchema as { properties: Record<string, { type: string }> }).properties)) if (type === "string") {
    const { result } = (await handleMessage(rpc("tools/call", { name: t.name, arguments: { [key]: ["a"] } }), deps))! as { result: { isError?: boolean; content: { text: string }[] } };
    assert.deepEqual([result.isError, result.content[0].text], [true, `\`${key}\` must be a text, in quotes. Nothing was done.`], t.name);
  }
  // and so is a text for any list. The names that can stand in it are fixed for `kinds` of phd_search: one text with commas works there.
  const listed: string[] = [];
  for (const t of tools) for (const [key, prop] of Object.entries((t.inputSchema as { properties: Record<string, { type: string; items?: { enum?: string[]; properties?: object } }> }).properties)) if (prop.type === "array" && !prop.items?.enum) {
    const { result } = (await handleMessage(rpc("tools/call", { name: t.name, arguments: { [key]: "bug" } }), deps))! as { result: { isError?: boolean; content: { text: string }[] } };
    listed.push(`${t.name}: ${result.isError ? result.content[0].text.replace(/ Nothing was done\.$/, "") : "taken"}`);
  }
  assert.deepEqual(listed, [
    'phd_add_card: `tags` must be a list, like ["one", "two"].', 'phd_update_card: `tags` must be a list, like ["one", "two"].', 'phd_tag_asset: `tags` must be a list, like ["one", "two"].',
    "phd_set_palette: `palette` must be a list of { name, color }.", "phd_publish_skill: `files` must be a list of { path, content }.", 'phd_publish_skill: `remove` must be a list, like ["one", "two"].',
    "phd_delete_files: `files` must be a list of { kind, id }.",
  ]);
  // nothing was made by any of those calls
  const projects = (await handleMessage(rpc("tools/call", { name: "phd_list_projects", arguments: {} }), deps))!.result as { content: { text: string }[] };
  assert.doesNotMatch(projects.content[0].text, /"id"\s*:/);
  // a tool that does not exist is the one case that IS a protocol error
  const unknown = (await handleMessage(rpc("tools/call", { name: "phd_no_such_tool", arguments: {} }), deps))!;
  assert.equal(unknown.error!.code, -32602);
});
