import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The MCP endpoint and the standing brief — what Claude actually talks to.

  >>> WHY: a tool that is listed but fails, or a read-only token that can still change a card, is
  found by a model in the middle of someone's work. These run the real POST handler, which runs
  the real route handlers, so a renamed argument or a moved route breaks here first.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-mcp-"));
if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `mcp${Date.now().toString(36)}`;
  delete process.env.PHD_FIRESTORE_DATABASE;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-mcp";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_PUBLIC_URL;

const { handleMessage, handlePayload, toolText, toolAnnotations, MAX_RESULT_CHARS, PROTOCOL_VERSIONS, ToolError, schema, s } = await import("../src/lib/mcp/rpc");
const { getStore, resetStores } = await import("../src/lib/store");
const { POST, OPTIONS } = await import("../src/app/api/mcp/route");
const { buildTools } = await import("../src/app/api/mcp/tools");
const { saveTemplate } = await import("../src/lib/promptTemplate");
const { mintToken } = await import("../src/lib/auth/tokens");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");
const { agentBriefing, TEXT_BUDGET, DIGEST_BUDGET, sopHashOf } = await import("../src/lib/agentBriefing");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

/* ── the protocol, with two toy tools ─────────────────────────────────────────────────── */

const calls: string[] = [];
const toy = {
  tools: [
    { name: "look", title: "Look", description: "read something", scope: "read" as const, inputSchema: schema({ what: s.str("what") }), run: async (a: Record<string, unknown>) => { calls.push(`look:${a.what}`); return { saw: a.what }; } },
    { name: "change", title: "Change", description: "change something", scope: "write" as const, destructive: false, inputSchema: schema(), run: async () => { calls.push("change"); return "changed"; } },
    { name: "refuse", title: "Refuse", description: "always refuses", scope: "read" as const, inputSchema: schema(), run: async () => { throw new ToolError("no such card"); } },
    { name: "crash", title: "Crash", description: "always breaks", scope: "read" as const, inputSchema: schema(), run: async () => { throw new Error("secret internal detail"); } },
  ],
  canWrite: true,
  serverInfo: { name: "t", version: "1" },
  instructions: "be careful",
};
const rpc = (method: string, params?: unknown, id: number | string = 1) => ({ jsonrpc: "2.0", id, method, params });

test("initialize answers in the version the client asked for, or the newest it knows", async () => {
  const old = await handleMessage(rpc("initialize", { protocolVersion: "2024-11-05" }), toy);
  assert.equal((old!.result as { protocolVersion: string }).protocolVersion, "2024-11-05");
  const unknown = await handleMessage(rpc("initialize", { protocolVersion: "1999-01-01" }), toy);
  const r = unknown!.result as { protocolVersion: string; instructions: string; capabilities: { tools: unknown } };
  assert.equal(r.protocolVersion, PROTOCOL_VERSIONS[0]);
  assert.equal(r.instructions, "be careful");
  assert.ok(r.capabilities.tools);
});

test("a read-only caller is shown only read tools, and a write tool it names anyway is refused in words", async () => {
  const ro = { ...toy, canWrite: false };
  const listed = ((await handleMessage(rpc("tools/list"), ro))!.result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] }).tools;
  assert.deepEqual(listed.map((t) => t.name), ["look", "refuse", "crash"]);
  assert.ok(listed.every((t) => t.annotations.readOnlyHint));
  const before = calls.length;
  const res = (await handleMessage(rpc("tools/call", { name: "change" }), ro))!.result as { isError: boolean; content: { text: string }[] };
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /read-only/);
  assert.equal(calls.length, before, "the tool must not have run");
  assert.equal(((await handleMessage(rpc("tools/list"), toy))!.result as { tools: unknown[] }).tools.length, 4);
});

test("a tool's refusal is a result the model reads; a crash says nothing about the inside; an unknown tool is a protocol error", async () => {
  const refused = (await handleMessage(rpc("tools/call", { name: "refuse" }), toy))!.result as { isError: boolean; content: { text: string }[] };
  assert.deepEqual([refused.isError, refused.content[0].text], [true, "no such card"]);
  const err = console.error; console.error = () => {};
  const crashed = (await handleMessage(rpc("tools/call", { name: "crash" }), toy))!.result as { isError: boolean; content: { text: string }[] };
  console.error = err;
  assert.equal(crashed.isError, true);
  assert.doesNotMatch(crashed.content[0].text, /secret internal detail/);
  const unknown = await handleMessage(rpc("tools/call", { name: "nope" }), toy);
  assert.equal(unknown!.error!.code, -32602);
  assert.equal((await handleMessage(rpc("no/such/method"), toy))!.error!.code, -32601);
  assert.equal((await handleMessage("garbage", toy))!.error!.code, -32600);
});

test("a batch runs in order; notifications get no answer; a result too long for a context is cut with a note", async () => {
  calls.length = 0;
  const batch = await handlePayload([
    rpc("tools/call", { name: "look", arguments: { what: "a" } }, 1),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    rpc("tools/call", { name: "change" }, 2),
    rpc("tools/call", { name: "look", arguments: { what: "b" } }, 3),
  ], toy);
  assert.equal(batch.status, 200);
  assert.deepEqual((batch.body as { id: number }[]).map((r) => r.id), [1, 2, 3]);
  assert.deepEqual(calls, ["look:a", "change", "look:b"]);
  assert.deepEqual(await handlePayload({ jsonrpc: "2.0", method: "notifications/initialized" }, toy), { status: 202, body: null });
  assert.equal((await handlePayload([], toy)).status, 400);
  const long = toolText("x".repeat(MAX_RESULT_CHARS + 500));
  assert.ok(long.length < MAX_RESULT_CHARS + 200);
  assert.match(long, /500 more characters/);
});

/* ── the real endpoint, through the real route handlers ───────────────────────────────── */

const ORIGIN = "http://127.0.0.1:4400";
async function mcp(body: unknown, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) {
  const res = await POST(new Request(`${ORIGIN}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:4400", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}
async function tool(name: string, args: Record<string, unknown> = {}, headers?: Record<string, string>) {
  const r = await mcp(rpc("tools/call", { name, arguments: args }), headers);
  assert.equal(r.status, 200, `${name}: HTTP ${r.status}`);
  const res = r.json.result as { isError?: boolean; content: { text: string }[] };
  const text = res.content[0].text;
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* plain text */ }
  return { isError: res.isError === true, text, data: data as Record<string, unknown> };
}

test("a client is told what each tool is: a title, and every hint written out instead of left to the cautious defaults", async () => {
  const listed = ((await handleMessage(rpc("tools/list"), toy))!.result as { tools: { name: string; title: string; annotations: Record<string, unknown> }[] }).tools;
  const of = (name: string) => listed.find((t) => t.name === name)!;
  // the title is given at the top level (newer clients) and in the annotations (older ones)
  assert.equal(of("look").title, "Look");
  assert.equal(of("look").annotations.title, "Look");
  // a tool that reads: read-only, closed world, and nothing said about destroying
  assert.deepEqual(of("look").annotations, { title: "Look", readOnlyHint: true, openWorldHint: false });
  // a tool that only adds says so in so many words: left out, a client reads "may destroy data"
  assert.deepEqual(of("change").annotations, { title: "Change", readOnlyHint: false, destructiveHint: false, openWorldHint: false });

  const tool = (extra: Record<string, unknown>) => ({ name: "x", title: "X", description: "d", scope: "write" as const, inputSchema: schema(), run: async () => "", ...extra });
  // a write tool that forgot to say is taken as destructive, never as harmless
  assert.equal(toolAnnotations(tool({})).destructiveHint, true);
  assert.equal(toolAnnotations(tool({ destructive: true })).destructiveHint, true);
  assert.equal(toolAnnotations(tool({ destructive: false })).destructiveHint, false);
  // only a tool that says it reaches outside the dashboard is called open-world
  assert.equal(toolAnnotations(tool({ openWorld: true })).openWorldHint, true);
  assert.equal(toolAnnotations(tool({})).openWorldHint, false);
  // nothing is claimed that was not checked: no tool says a repeated call is harmless
  assert.equal("idempotentHint" in toolAnnotations(tool({})), false);
  // "destructive" is meaningless for a tool that reads, so it is not sent even if someone set it
  assert.equal("destructiveHint" in toolAnnotations({ ...tool({ destructive: true }), scope: "read" as const }), false);
});

test("the real tools: each has a short plain title, and the ones that replace, remove or reach outside are exactly these", () => {
  const tools = buildTools({ origin: ORIGIN, headers: {} });
  assert.equal(new Set(tools.map((t) => t.title)).size, tools.length, "two tools share a title");
  for (const t of tools) {
    assert.match(t.title, /^[A-Z][A-Za-z' ]{2,39}$/, `${t.name}: title "${t.title}"`);
    assert.doesNotMatch(t.title, /phd|_/i, t.name);
  }
  const names = (keep: (t: (typeof tools)[number]) => boolean) => tools.filter(keep).map((t) => t.name).sort();
  // >>> Changing either list is a decision about what a person is asked before Claude does it.
  assert.deepEqual(names((t) => t.openWorld === true), ["phd_git_create_pr", "phd_git_merge_pr", "phd_git_prs"]);
  assert.deepEqual(names((t) => t.scope === "write" && toolAnnotations(t).destructiveHint === false), [
    "phd_add_card", "phd_add_doc", "phd_add_folder", "phd_add_memory", "phd_add_resource", "phd_add_roadmap", "phd_add_sop",
    "phd_card_feedback", "phd_connect_app", "phd_create_board", "phd_create_project", "phd_drive_folder", "phd_git_create_pr",
    "phd_log", "phd_move_card", "phd_publish_skill", "phd_revive_memory",
  ]);
  // every tool that reads says so, and none of them says anything about destroying
  for (const t of tools.filter((x) => x.scope === "read")) assert.deepEqual(Object.keys(toolAnnotations(t)).sort(), ["openWorldHint", "readOnlyHint", "title"], t.name);
});

test("Claude hears that a pull request from a git worktree needs its branch: the reports name the one of the repository's own folder (#card1674)", () => {
  assert.match(buildTools({ origin: ORIGIN, headers: {} }).find((t) => t.name === "phd_git_create_pr")?.description ?? "", /In a git worktree always give `head`/);
});

test("every tool is well formed: unique name, a description, an object schema whose required fields exist", () => {
  const tools = buildTools({ origin: ORIGIN, headers: {} });
  assert.ok(tools.length >= 55, `only ${tools.length} tools`);
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length, "duplicate tool name");
  for (const t of tools) {
    assert.match(t.name, /^phd_[a-z_]+$/, t.name);
    assert.ok(t.description.length >= 20 && t.description.length <= 700, `${t.name}: description length ${t.description.length}`);
    const sch = t.inputSchema as { type: string; properties: Record<string, { description?: string }>; required?: string[] };
    assert.equal(sch.type, "object", t.name);
    for (const r of sch.required ?? []) assert.ok(sch.properties[r], `${t.name}: required "${r}" is not a property`);
    for (const [k, p] of Object.entries(sch.properties)) assert.ok(p.description, `${t.name}.${k} has no description`);
  }
  // Nothing that manages access is reachable from a model.
  assert.ok(!tools.some((t) => /token|password|user|invite|secret|credential/.test(t.name)));
});

test("no credentials: 401 that points an MCP client at the sign-in server; malformed JSON: a parse error", async () => {
  const anon = await mcp(rpc("tools/list"), {});
  assert.equal(anon.status, 401);
  assert.match(anon.headers.get("www-authenticate") || "", /resource_metadata=".*\/\.well-known\/oauth-protected-resource"/);
  const bad = await mcp("{not json");
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, -32700);
  assert.equal((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const pre = OPTIONS();
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
});

let projectId = "";
let projectRef = "";
let cardRef = "";

test("the working loop over MCP: project → SOP → card (a bug) → move with a note → history → log → memory", async () => {
  const created = await tool("phd_create_project", { name: "Billing API", framework: "rust", description: "Invoices" });
  assert.equal(created.isError, false, created.text);
  projectId = String(created.data.id);
  projectRef = `#${created.data.ref}`;
  assert.equal(created.data.framework, "rust");

  const listed = await tool("phd_list_projects");
  assert.match(listed.text, /Billing API/);

  // by ref, not id — the way a model will usually name it
  const sop = await tool("phd_add_sop", { projectId: projectRef, text: "Run `cargo clippy -- -D warnings` before every commit." });
  assert.equal(sop.isError, false, sop.text);
  const steps = await tool("phd_list_sop", { projectId });
  assert.match(steps.text, /cargo clippy/);

  const card = await tool("phd_add_card", { projectId: projectRef, title: "Invoice total is off by one cent", kind: "bug", priority: "high", tags: ["billing"], body: "Rounding happens **before** tax." });
  assert.equal(card.isError, false, card.text);
  assert.equal(card.data.kind, "bug");
  cardRef = `#${card.data.ref}`;

  const board = await tool("phd_get_board", { projectId });
  assert.match(board.text, /Invoice total is off by one cent/);
  const counts = (of: unknown) => (of as { title: string; total: number; bugs: number }[]).filter((c) => c.total).map((c) => [c.title, c.total, c.bugs]);
  assert.deepEqual(counts(board.data.counts), [["To do", 1, 1]]);
  assert.deepEqual(counts(JSON.parse((await tool("phd_list_boards", { projectId })).text)[0].counts), [["To do", 1, 1]]);
  assert.equal((await tool("phd_get_board", { boardId: "nothing" })).isError, true);

  const moved = await tool("phd_move_card", { card: cardRef, lane: "working on it", note: "Reproduced with a 3-line invoice." });
  assert.equal(moved.isError, false, moved.text);
  assert.match(moved.text, /cargo clippy/, "the move hands back the brief, with the SOP in it");

  const wrongLane = await tool("phd_move_card", { card: cardRef, lane: "Shipping" });
  assert.equal(wrongLane.isError, true);
  assert.match(wrongLane.text, /Lanes are: .*Working on it/);

  const edited = await tool("phd_update_card", { card: cardRef, kind: "task", priority: "none" });
  assert.equal(edited.isError, false, edited.text);
  assert.equal(edited.data.kind, "task");
  assert.equal(edited.data.priority ?? null, null);

  const history = await tool("phd_card_history", { card: cardRef });
  assert.match(history.text, /Reproduced with a 3-line invoice/);

  assert.equal((await tool("phd_log", { projectId, action: "Moved rounding after tax in `invoice.rs`.", sessionId: "sess-12345678" })).isError, false);
  assert.match((await tool("phd_list_log", { projectId })).text, /Moved rounding after tax/);
  assert.equal((await tool("phd_add_memory", { projectId, content: "Totals are stored in minor units (integer cents)." })).isError, false);

  const context = await tool("phd_project_context", { projectId: projectRef });
  assert.equal(context.isError, false, context.text.slice(0, 300));
  for (const expected of [/cargo clippy/, /minor units/, /Invoice total is off by one cent/]) assert.match(context.text, expected);

  const brief = await tool("phd_briefing", { projectId, sessionId: "sess-12345678" });
  assert.equal(brief.isError, false, brief.text);
  assert.match(brief.text, /cargo clippy/);

  const missing = await tool("phd_get_card", { card: "#card99999" });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /No card/);
  assert.equal((await tool("phd_add_card", { title: "no project" })).isError, true);
});

test("a number where a text belongs is stored as that text, and what cannot be one is said back (#card1720)", async () => {
  const sheet = { projectId, library: "react", content: "Hooks" }, version = async () => (await (await getStore()).listCheatsheets(projectId))[0]?.version;
  // 3.10 reaches the server as 3.1, so a number with a point is no text that can be trusted.
  for (const odd of [["19"], { major: 19 }, true, 3.1]) {
    const said = await tool("phd_set_cheatsheet", { ...sheet, version: odd });
    assert.deepEqual([said.isError, said.text, await version()], [true, "`version` must be a text, in quotes. Nothing was done.", undefined]);
  }
  assert.equal((await tool("phd_set_cheatsheet", { ...sheet, version: 19 })).isError, false);
  assert.equal(await version(), "19");
  // null is a field that is left out, as before
  const card = await tool("phd_update_card", { card: cardRef, title: 2027, app: null });
  assert.equal(card.data.title, "2027", card.text);
});

test("a text where a list belongs is said back, and the list that is there stays (#card1720)", async () => {
  const card = (await tool("phd_update_card", { card: cardRef, tags: ["billing"] })).data, before = card.tags, now = async () => (await (await getStore()).getCard(card.id as string))!;
  const tags = async () => (await now()).tags;
  for (const wrong of ["bug", "", { a: 1 }, 7, true]) {
    const said = await tool("phd_update_card", { card: cardRef, title: "Not stored", tags: wrong });
    assert.deepEqual([said.isError, said.text, await tags()], [true, '`tags` must be a list, like ["one", "two"]. Nothing was done.', before], JSON.stringify(wrong));
  }
  assert.equal((await now()).title, card.title);
  // null is a field that is left out, as before, and a list is a list
  assert.equal((await tool("phd_update_card", { card: cardRef, priority: "low", tags: null })).isError, false);
  assert.deepEqual(await tags(), before);
  assert.deepEqual((await tool("phd_update_card", { card: cardRef, tags: [] })).data.tags, []);
  assert.deepEqual((await tool("phd_update_card", { card: cardRef, tags: before })).data.tags, before);
});

test("the remaining read tools answer on a fresh workspace instead of failing", async () => {
  const skip = new Set(["phd_resolve_ref", "phd_get_card", "phd_card_history", "phd_get_session", "phd_resource_doc", "phd_search_drive", "phd_get_board", "phd_get_skill", "phd_read_skill_file", "phd_search_skill", "phd_search"]); // the three skill tools need a skill: test/skillsMcp.test.ts
  const tools = buildTools({ origin: ORIGIN, headers: {} }).filter((t) => t.scope === "read" && !skip.has(t.name));
  for (const t of tools) {
    const needsProject = ((t.inputSchema as { required?: string[] }).required ?? []).includes("projectId");
    const r = await tool(t.name, needsProject ? { projectId } : {});
    assert.equal(r.isError, false, `${t.name}: ${r.text.slice(0, 300)}`);
  }
  assert.equal((await tool("phd_resolve_ref", { ref: cardRef })).data.type, "card");
  assert.equal((await tool("phd_search_drive", { q: "nothing" })).isError, false);
  assert.equal((await tool("phd_get_session", { sessionId: "no-such-session-id" })).isError, true);
});

test("on a board too long for one answer Claude still gets every total, every open card and the person's note", async () => {
  // Answers are cut at MAX_RESULT_CHARS. With the descriptions first, 30 cards were enough to lose the rest.
  const store = await getStore(), p = await store.createProject({ name: "Long board", slug: "long-board" });
  const [todo, working, testing, uat, done] = await store.listColumns((await store.listBoards(p.id))[0].id);
  const body = "<p>" + "A long description. ".repeat(100) + "</p>";
  for (let i = 0; i < 300; i++) await store.createCard({ columnId: done.id, title: "Finished " + i, body });
  for (let i = 0; i < 60; i++) await store.createCard({ columnId: todo.id, title: `Open <${i}>`, body });
  const waiting = await store.createCard({ columnId: uat.id, title: "Waiting", body });
  // A move takes its place from the clock, far behind the numbers of the cards that were created.
  const open = (await store.listBoards(p.id))[0].id;
  for (const [title, lane] of [["Open <7>", working.id], ["Finished 3", working.id], ["Finished 4", testing.id]]) {
    await store.moveCard((await store.getBoardInfo(open))!.cards.find((c) => c.title === title)!.id, lane, "end");
  }
  await store.addCardFeedback({ cardId: waiting.id, note: "The button is hidden", by: "you" });

  const board = await tool("phd_get_board", { projectId: p.id });
  assert.match(board.text, /\(cut: /, "this board does not fit, or the test proves nothing");
  assert.ok(!board.text.includes("A long description"));
  const counts = JSON.parse(board.text.slice(board.text.indexOf("["), board.text.indexOf("]") + 1)) as { title: string; total: number }[];
  assert.deepEqual(counts.map((c) => [c.title, c.total]), [["To do", 59], ["Working on it", 2], ["Testing", 1], ["UAT", 1], ["Done", 298]]);
  const active = ["Open <7>", "Finished 3", "Finished 4"], titles = [...board.text.matchAll(/"title": "((?:Open|Finished|Waiting)[^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual([titles.slice(0, 3), titles.slice(3, 62).every((t) => t.startsWith("Open")), titles[62]], [active, true, "Waiting"], "work in hand, the backlog, what waits for a person, then what is finished");
  assert.match((await tool("phd_get_card", { card: waiting.id })).text, /A long description/);

  const context = (await tool("phd_project_context", { projectId: p.id })).data as unknown as { humanFeedback: { note: string }[]; openWork: { title: string }[]; boards: { lanes: { total: number }[] }[]; leftOut: Record<string, string> };
  assert.deepEqual(context.humanFeedback.map((f) => f.note), ["The button is hidden"]);
  assert.deepEqual(context.openWork.slice(0, 3).map((c) => c.title), active);
  assert.deepEqual(context.boards[0].lanes.map((l) => l.total), [59, 2, 1, 1, 298]);
  assert.equal(Number(/^(\d+) more: phd_get_board$/.exec(context.leftOut.openWork)?.[1]) + context.openWork.length, 62);
  await store.deleteProject(p.id);
});

test("the first call for a project of a real size brings what a person wrote, the rules, the work and the memory", async () => {
  // The file index of this repository is 98,000 characters. It came first, an answer is cut at 60,000, and Claude got nothing else.
  const store = await getStore(), p = await store.createProject({ name: "Real size", slug: "real-size" });
  const long = (what: string, n: number) => `${what} ${n}. ` + "It says what was done and why. ".repeat(50);
  const files = Array.from({ length: 600 }, (_, i) => ({ path: `docs/a-folder/a-page-with-a-name-${i}.md`, dir: "docs/a-folder", title: "Page " + i, size: 1000 }));
  await store.saveProjectIndex(p.id, {
    sizeBytes: 1, fileCount: 600, techStack: [{ name: "Next.js", url: null, kind: "framework" }], features: [], dirTree: { name: "root", path: "", size: 1, files: 600, children: [] },
    libraries: Array.from({ length: 400 }, (_, i) => ({ name: "library-" + i, version: "1.0.0", kind: "library" as const, url: null, source: "package.json", dev: false })),
    docs: { files, undocumentedDirs: [] }, depGraph: { nodes: [], edges: [], sourceFiles: 0, parsedAt: "2026-12-24T00:00:00.000Z" },
  } as never);
  const columns = await store.listColumns((await store.listBoards(p.id))[0].id);
  const waiting = await store.createCard({ columnId: columns[3].id, title: "Waiting" });
  await store.addCardFeedback({ cardId: waiting.id, note: "<p>" + "The button is hidden. ".repeat(1500) + "</p>", by: "you" });
  await store.createCard({ columnId: columns[1].id, title: "In hand" });
  await store.addSopStep({ projectId: p.id, text: "Read before you touch code" });
  for (let n = 1; n <= 40; n++) await store.addMemory({ projectId: p.id, content: long("Memory", n), author: "ai" });
  for (let n = 1; n <= 30; n++) await store.addLog({ projectId: p.id, actor: "ai", action: long("Entry", n) });

  const answer = await tool("phd_project_context", { projectId: p.id }), c = answer.data as Record<string, never>;
  assert.doesNotMatch(answer.text, /\(cut: /);
  assert.ok(answer.text.length > 20_000 && answer.text.length < MAX_RESULT_CHARS, String(answer.text.length));
  const words = (list: Record<string, string>[], key: string) => list.map((x) => x[key].slice(0, 22));
  assert.deepEqual(words(c.humanFeedback, "note"), ["<p>The button is hidde"], "a note of 33,000 characters is shortened, never dropped");
  assert.match(JSON.stringify(c.sop), /Read before you touch code/);
  assert.deepEqual(words(c.openWork, "title"), ["In hand"]);
  assert.match(words(c.memory, "content")[0], /^Memory 40\./, "the newest first");
  assert.match(words(c.recentLog, "action")[0], /^Entry 30\./);
  const left = c.leftOut as Record<string, string>, project = c.project as Record<string, unknown>;
  assert.deepEqual([project.name, project.docs, project.dirTree, project.libraries, project.depGraph], ["Real size", undefined, undefined, undefined, undefined]);
  assert.equal(Number.parseInt(left.memory) + (c.memory as unknown[]).length, 40);
  assert.equal(Number.parseInt(left.recentLog) + (c.recentLog as unknown[]).length, 25);
  const known = new Set(buildTools({ origin: ORIGIN, headers: {} }).map((t) => t.name));
  for (const [part, says] of Object.entries(left)) for (const name of says.match(/phd_\w+/g) ?? ["none"]) assert.ok(known.has(name), `${part}: ${says}`);
  assert.deepEqual(Object.keys(left).sort(), ["boards", "memory", "project", "recentLog"]);

  // What a person can make as long as they like must not push the rest out either.
  await store.updateProject(p.id, { setupGuide: "Set it up. ".repeat(8000), aiPhilosophy: "Work so. ".repeat(8000), uiPhilosophy: "Look so. ".repeat(8000) });
  await saveTemplate(p.id, { before: "Read first. ".repeat(8000), after: "Test last. ".repeat(8000) });
  const full = await tool("phd_project_context", { projectId: p.id }), f = full.data as Record<string, never>;
  assert.doesNotMatch(full.text, /\(cut: /);
  assert.deepEqual([(f.humanFeedback as unknown[]).length, (f.openWork as unknown[]).length, (f.sop as unknown[]).length], [1, 1, (c.sop as unknown[]).length]);
  assert.match(JSON.stringify(f.workPrompt), /Read first.*Test last/);
  assert.match((f.leftOut as Record<string, string>).workPrompt, /phd_work_prompt/);
  await store.deleteProject(p.id);
});

test("one card says nothing about its place, because the stored number is not one", async () => {
  const added = await tool("phd_add_card", { projectId, title: "First" });
  const top = await tool("phd_move_card", { card: added.data.id, lane: "Testing", position: 0, note: "up" });
  const found = await tool("phd_resolve_ref", { ref: added.data.ref });
  for (const one of [added, top, await tool("phd_get_card", { card: added.data.id }), await tool("phd_update_card", { card: added.data.id, priority: "low" }), { ...found, data: found.data.entity as Record<string, unknown> }]) {
    assert.equal(one.isError, false, one.text);
    assert.equal(one.data.title, "First");
    assert.equal(one.data.position, undefined);
  }
  await (await getStore()).deleteCard(String(added.data.id));
});

test("a read-only token sees no write tools and cannot change anything, by name or through the route", async () => {
  const ro = await mintToken({ kind: "api", name: "viewer", userId: null, scopes: ["read"] });
  const auth = { authorization: `Bearer ${ro.raw}` };
  const listed = (await mcp(rpc("tools/list"), auth)).json.result.tools as { name: string }[];
  assert.ok(listed.length > 20);
  assert.ok(!listed.some((t) => t.name === "phd_add_card" || t.name === "phd_log"));
  const tried = await tool("phd_add_card", { projectId, title: "should not exist" }, auth);
  assert.equal(tried.isError, true);
  assert.match(tried.text, /read-only/);
  assert.match((await tool("phd_list_projects", {}, auth)).text, /Billing API/);
  const board = await (await getStore()).getBoard((await (await getStore()).listBoards(projectId))[0].id);
  assert.ok(!board!.cards.some((c) => c.title === "should not exist"));

  // A write token works, and what it does is recorded as Claude's.
  const rw = await mintToken({ kind: "api", name: "claude", userId: null, scopes: ["write"] });
  const added = await tool("phd_add_card", { projectId, title: "Filed by a token", kind: "task" }, { authorization: `Bearer ${rw.raw}` });
  assert.equal(added.isError, false, added.text);
  assert.equal((await mcp(rpc("tools/list"), { authorization: "Bearer phd_not_a_real_token" })).status, 401);
});

test("with sign-in required, the caller's signed identity is what the route handlers see", async () => {
  process.env.PHD_AUTH = "required";
  try {
    assert.equal((await mcp(rpc("tools/list"), { "sec-fetch-site": "same-origin" })).status, 401, "same-origin means nothing once sign-in is required");
    const reader = { ...localPrincipal(), kind: "token" as const, scopes: ["read" as const], tokenId: "t_reader" };
    const asReader = { [PRINCIPAL_HEADER]: signPrincipal(reader) };
    assert.match((await tool("phd_list_projects", {}, asReader)).text, /Billing API/);
    assert.equal((await tool("phd_log", { projectId, action: "nope" }, asReader)).isError, true);
    const writer = { ...reader, scopes: ["read" as const, "write" as const], tokenId: "t_writer" };
    const logged = await tool("phd_log", { projectId, action: "Signed in as a token." }, { [PRINCIPAL_HEADER]: signPrincipal(writer) });
    assert.equal(logged.isError, false, logged.text);
    assert.equal((await mcp(rpc("tools/list"), { [PRINCIPAL_HEADER]: "forged.signature" })).status, 401);
  } finally {
    delete process.env.PHD_AUTH;
  }
});

/* ── the standing brief ───────────────────────────────────────────────────────────────── */

test("the brief never exceeds what a hook may inject, and every SOP step is in it", async () => {
  const store = await getStore();
  const long = "Before changing a public function, read every caller and update the README of the folder it lives in. ".repeat(4);
  for (let i = 0; i < 24; i++) await store.addSopStep({ projectId, text: `Rule ${i + 1} — ${long}` });
  const steps = await store.listSop(projectId);

  const b = (await agentBriefing(projectId, { sessionId: "sess-brief-1", event: "start" }))!;
  assert.ok(b.text.length <= TEXT_BUDGET, `text is ${b.text.length}`);
  assert.ok(b.digest.length <= DIGEST_BUDGET, `digest is ${b.digest.length}`);
  for (let i = 1; i <= 24; i++) assert.ok(b.text.includes(`Rule ${i} —`), `SOP rule ${i} is missing from the brief`);
  assert.match(b.text, /cargo clippy/);
  assert.match(b.sopMarkdown, /Rule 24/);
  assert.equal(b.sopHash, sopHashOf(steps, (await store.getProject(projectId))!));

  // Changing a step changes the hash, which is what makes a device rewrite its .phd/SOP.md.
  await store.updateSopStep(steps[0].id, { text: "Run `cargo clippy` AND `cargo fmt --check` before every commit." });
  const after = (await agentBriefing(projectId, { sessionId: "sess-brief-1", event: "prompt" }))!;
  assert.notEqual(after.sopHash, b.sopHash);
  assert.equal(await agentBriefing("no-such-project", {}), null);
});

test("feedback a person leaves reaches the session as new, once more as a repeat, and then no more", async () => {
  const store = await getStore();
  const hit = await store.resolveRef(cardRef);
  assert.equal(hit?.type, "card");
  await store.addCardFeedback({ cardId: hit!.entity.id, note: "The total is still wrong for zero-rated items.", by: "you" });

  // `seenBy` is the session's own hook (a write-scope token). Without it nothing is recorded —
  // which is what a read-only caller gets (see test/secDataBriefing.test.ts).
  const hook = "token:device-hook";
  const first = (await agentBriefing(projectId, { sessionId: "sess-fb-1", event: "prompt", seenBy: hook }))!;
  assert.match(first.digest, /zero-rated items/);
  assert.match(first.digest, /New from the person/);
  const second = (await agentBriefing(projectId, { sessionId: "sess-fb-1", event: "prompt", seenBy: hook }))!;
  assert.doesNotMatch(second.digest, /New from the person/);
  assert.match(second.digest, /Shown once before[\s\S]*zero-rated items/, "the first answer may have been lost");
  const third = (await agentBriefing(projectId, { sessionId: "sess-fb-1", event: "prompt", seenBy: hook }))!;
  assert.doesNotMatch(third.digest, /zero-rated items/);
  // Another session (another device) has not seen it yet.
  const other = (await agentBriefing(projectId, { sessionId: "sess-fb-2", event: "prompt", seenBy: hook }))!;
  assert.match(other.digest, /zero-rated items/);
});
