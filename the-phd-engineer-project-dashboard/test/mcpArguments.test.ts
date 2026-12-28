/**
 * What Claude sends to a tool is used as it was meant, or said back (#card1797). A name that a tool does not know was dropped and
 * the answer was "ok", so a card came without the `description` that Claude had written for it. The limits that a schema names are
 * the limits of the route, so that Claude knows them before it writes.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dashboard } from "./claudeCalls";
const { handleMessage } = await import("../src/lib/mcp/rpc");
const { MCP_INSTRUCTIONS, buildTools, serverCard } = await import("../src/app/api/mcp/tools");
const { getObjectStore, resetStores } = await import("../src/lib/store");
const { saveFacet } = await import("../src/lib/deviceData");
const { getDoc } = await import("../src/lib/resources");
after(() => resetStores());

type Prop = { type: string; enum?: string[]; items?: Prop; properties?: Record<string, Prop>; required?: string[]; additionalProperties?: Prop | false; maxLength?: number; maxItems?: number };
const ORIGIN = "http://127.0.0.1:4400", tools = buildTools({ origin: ORIGIN, headers: {} }), propsOf = (t: (typeof tools)[number]) => (t.inputSchema.properties ?? {}) as Record<string, Prop>;
const ran: [string, Record<string, unknown>][] = [];
/** The same tools, which only say with what they were called. */
const deps = { tools: tools.map((t) => ({ ...t, run: async (args: Record<string, unknown>) => { ran.push([t.name, args]); return "ok"; } })), canWrite: true, serverInfo: serverCard(ORIGIN), instructions: "" };
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  ran.length = 0;
  const reply = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, deps as never) as { result: { isError?: boolean; content: { text: string }[] } };
  assert.equal(!!reply.result.isError, ran.length === 0, `${name}: refused and carried out, or neither`);
  return reply.result.isError ? reply.result.content[0].text : "";
}

/** A value that this field takes. */
function right(p: Prop, name = ""): unknown {
  if (p.type === "array") return [right(p.items!)];
  if (p.type === "object") return p.properties ? Object.fromEntries(Object.entries(p.properties).map(([k, v]) => [k, right(v, k)])) : {};
  return p.enum?.[0] ?? { string: name === "color" ? "#2f6fed" : "words", number: 3, boolean: true }[p.type];
}
/** Values that it cannot take. */
function wrong(p: Prop): unknown[] {
  if (p.type === "string") return [["a"], { a: 1 }, true, 3.1, ...(p.enum ? ["zzz"] : [])];
  if (p.type === "number") return ["soon", [1], true];
  if (p.type === "boolean") return ["perhaps", 1, []];
  if (p.type === "array") return [5, { a: 1 }, [null], ...(p.items!.enum ? [["zzz"]] : ["words"]), ...(p.items!.type === "object" ? [["words"], [{ zzz: 1 }]] : [])];
  return ["words", [1]];
}

/** Every limit that a field names, at any depth, with a value that is `text` or `n` entries long there and right everywhere else. */
function limits(p: Prop, wrap = (v: unknown): unknown => v): { most: number; of: (n: number, text: (n: number) => string) => unknown }[] {
  const here = p.maxLength ? [{ most: p.maxLength, of: (n: number, text: (n: number) => string) => wrap(text(n)) }]
    : p.maxItems ? [{ most: p.maxItems, of: (n: number) => wrap(Array.from({ length: n }, () => right(p.items!))) }] : [];
  const inside = p.type === "array" ? limits(p.items!, (v) => wrap([v]))
    : Object.entries(p.properties ?? {}).flatMap(([key, one]) => limits(one, (v) => wrap({ ...(right(p) as object), [key]: v })));
  return [...here, ...inside, ...(p.additionalProperties ? limits(p.additionalProperties, (v) => wrap({ till: v })) : [])];
}

test("every tool takes each of its fields, and refuses a name that it does not know and a value of another kind", async () => {
  for (const t of tools) {
    const props = propsOf(t), all = Object.fromEntries(Object.entries(props).map(([k, p]) => [k, right(p)]));
    if (!Object.keys(props).length) { assert.equal(await call(t.name, { reason: "x" }), "", "some clients send a field of their own to a tool without any"); continue; }
    assert.equal(await call(t.name, all), "");
    assert.deepEqual(ran[0][1], all, `${t.name}: what was sent is what the tool gets`);
    const said = await call(t.name, { ...all, zzz: "x" });
    assert.equal(said, `${t.name} does not know \`zzz\`. It takes ${Object.keys(props).join(", ")}. Nothing was done.`);
    assert.equal(await call(t.name, { ...all, zzz: null }), "", "an empty field that a client adds is no fault");
    for (const [key, p] of Object.entries(props)) for (const value of wrong(p)) {
      assert.match(await call(t.name, { ...all, [key]: value }), new RegExp(`^\`${key}.*\\. Nothing was done\\.$`), `${t.name} ${key} = ${JSON.stringify(value)}`);
    }
  }
});

test("null counts as left out at every depth, and takes no text away", async () => {
  const { project, claude } = await dashboard("memory"), projectId = project.id, till = { purpose: "Counts the till.", useCases: ["At night"], navigation: "Under Shop" };
  await claude("phd_set_feature_docs", { projectId, docs: { till } });
  const said = await claude("phd_set_feature_docs", { projectId, docs: { till: { purpose: null, useCases: ["At noon"], navigation: null }, shop: null } });
  assert.deepEqual([said.failed, said.data?.docs], [false, { till: { ...till, useCases: ["At noon"] } }], said.text);
  assert.equal((await claude("phd_set_feature_docs", { projectId, docs: { till: { purpose: "" } } })).data.docs.till.purpose, "", "an empty text takes one away");
  // A field that an entry needs is missing when it is null, and a feature may have a name that every object knows.
  assert.equal(await call("phd_set_palette", { projectId, palette: [{ name: "Ink", color: null }] }), "`palette[0]` needs `color`. Nothing was done.");
  assert.equal(await call("phd_set_feature_docs", { projectId, docs: { constructor: { purpose: "Builds" } } }), "");
});

test("a sentence repeats a name only when it has the form of one, and never a long one", async () => {
  const takes = "It takes projectId, action, sessionId, actor. Nothing was done.", log = (more: object) => call("phd_log", { projectId: "p", action: "Did it", ...more });
  assert.equal(await log({ ["n".repeat(500)]: 1 }), `phd_log does not know \`${"n".repeat(60)}…\`. ${takes}`);
  assert.equal(await log({ "Make the till count, please": 1 }), `phd_log does not know one of the names. ${takes}`);
  assert.equal(await log({ "Make the till count, please": 1, note: "x" }), `phd_log does not know \`note\`. ${takes}`);
  assert.ok((await log(Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`n${i}`, 1])))).length < 300);
  assert.equal(await call("phd_set_feature_docs", { projectId: "p", docs: { "Make the till count, please": { purpose: ["a"] } } }), "`docs.….purpose` must be a text, in quotes. Nothing was done.");
  assert.equal(await call("phd_set_feature_docs", { projectId: "p", docs: { "point-of-sale": { purpose: ["a"] } } }), "`docs.point-of-sale.purpose` must be a text, in quotes. Nothing was done.");
});

test("a text in place of an id, a ref or a lane does not come back whole", async () => {
  const { store, board, claude } = await dashboard("memory"), [lane] = await store.listColumns(board), card = (await store.createCard({ columnId: lane.id, title: "A card" })).id, words = "Count the till. ".repeat(500);
  for (const [tool, args] of [["phd_get_project", { projectId: words }], ["phd_get_card", { card: words }], ["phd_resolve_ref", { ref: words }],
    ["phd_move_card", { card, lane: words }], ["phd_move_card", { card, lane: "Testing", from: words }]] as [string, Record<string, unknown>][]) {
    const said = await claude(tool, args);
    assert.ok(said.failed && said.text.length < 300, `${tool} ${Object.keys(args)}: ${said.text.length} characters: ${said.text.slice(0, 120)}`);
  }
});

test("a text is stored as it was sent, with the blanks at its beginning, and a name without those around it", async () => {
  const { store, project, board, claude } = await dashboard("memory"), projectId = project.id, words = "    count(till)\n\nCounts the till.\n";
  const other = await store.createProject({ name: "Phone", slug: "phone" }), [lane] = await store.listColumns(board), card = await store.createCard({ columnId: lane.id, title: "Round" });
  await store.updateProject(projectId, { framework: "frappe" });
  await saveFacet(projectId, "frappe", { deviceId: "d1", deviceName: "Laptop", data: { bench: "/bench", sites: [], apps: [{ name: "shop" }] } });
  const moves = async () => (await store.listCardMoves(card.id)).map((m) => m.note);
  const KEPT: [string, Record<string, unknown>, string, (id: string) => Promise<unknown>][] = [
    ["phd_add_card", { projectId, title: "New" }, "body", async (id) => (await store.getCard(id))!.body],
    ["phd_move_card", { card: card.id, lane: "Testing", from: lane.title }, "note", async () => (await moves())[0]],
    ["phd_card_feedback", { card: card.id }, "note", async () => (await moves())[0]],
    ["phd_log", { projectId }, "action", async () => (await store.listLog(projectId))[0].action],
    ["phd_add_sop", { projectId }, "text", async (id) => (await store.getSopStep(id))!.text],
    ["phd_add_memory", { projectId }, "content", async () => (await store.listMemory(projectId))[0].content],
    ["phd_add_roadmap", { projectId, title: "Later" }, "detail", async () => (await store.listRoadmap(projectId))[0].detail],
    ["phd_add_doc", { projectId, kind: "dev", title: "Page" }, "content", async (id) => (await store.getDoc(id))!.content],
    ["phd_set_cheatsheet", { projectId, library: "react" }, "content", async () => (await store.getCheatsheet(projectId, "react"))!.content],
    ["phd_add_drive_doc", { name: "Till" }, "content", async (id) => String(await getObjectStore().get((await store.getDriveNode(id))!.objectKey!))],
    ["phd_set_resource_doc", { code: "gcp:cloud_run" }, "markdown", () => getDoc("gcp:cloud_run")],
    ["phd_connect_app", { projectId, app: "shop", connectedId: other.id }, "note", async () => (await store.listAppConnections(projectId))[0].note],
    ["phd_update_card", { card: card.id }, "body", async () => (await store.getCard(card.id))!.body],
  ];
  for (const [tool, args, key, stored] of KEPT) {
    // Blanks alone are still nothing.
    if ((tools.find((t) => t.name === tool)!.inputSchema.required as string[]).includes(key)) assert.equal((await claude(tool, { ...args, [key]: " \n " })).text, `"${key}" is required. Nothing was done.`);
    const said = await claude(tool, { ...args, [key]: words });
    assert.equal(said.failed, false, `${tool}: ${said.text}`);
    assert.equal(await stored(said.data?.id), words, tool);
  }
  assert.equal((await claude("phd_add_card", { projectId, title: "  A name \n" })).data.title, "A name");
});

test("a new card can have no priority, a known word may have blanks around it, and a place beyond the last card is the end", async () => {
  const { store, project, board, claude } = await dashboard("memory"), projectId = project.id;
  const made = await claude("phd_add_card", { projectId, title: "Round", kind: " bug ", priority: "none" });
  assert.deepEqual([made.failed, made.data?.kind, made.data?.priority || null], [false, "bug", null], made.text);
  assert.equal((await claude("phd_update_card", { card: made.data.id, priority: "high\n" })).data.priority, "high");
  assert.equal(await call("phd_search", { query: "till", kinds: [" card", "doc "] }), "");
  assert.deepEqual(ran[0][1].kinds, ["card", "doc"]);
  assert.equal(await call("phd_update_card", { card: "#card1", priority: " " }), "`priority` must be one of: high, medium, low, none. Nothing was done.", "blanks alone are no known word, and take none away");
  const [todo, , testing] = await store.listColumns(board);
  for (const [title, position] of [["One", 0], ["Two", 100_000], ["Three", 2_000_000], ["Four", 0]] as const) {
    const card = await store.createCard({ columnId: todo.id, title }), moved = await claude("phd_move_card", { card: card.id, lane: testing.title, from: todo.title, position });
    assert.equal(moved.failed, false, moved.text);
  }
  assert.deepEqual((await store.getBoard(board))!.cards.filter((c) => c.columnId === testing.id).sort((a, b) => a.position - b.position).map((c) => c.title), ["Four", "One", "Two", "Three"]);
});

test("a tool reads only fields that its schema names: any other is refused before it runs", () => {
  let seen = 0;
  for (const t of tools) for (const [, dot, quoted] of String(t.run).matchAll(/\ba\.(\w+)|\((?:a|args), "(\w+)"/g)) {
    seen++; assert.ok(Object.hasOwn(propsOf(t), dot ?? quoted), `${t.name} reads ${dot ?? quoted}`);
  }
  assert.ok(seen > 100, `the pattern finds the fields: ${seen}`);
});

test("a whole number and a switch may stand in quotes, and an empty one is left out", async () => {
  assert.equal(await call("phd_move_card", { card: "#card1", lane: "Testing", position: "2" }), "");
  assert.equal(ran[0][1].position, 2);
  assert.equal(await call("phd_move_card", { card: "#card1", lane: "Testing", position: " " }), "");
  assert.equal(ran[0][1].position, undefined);
  assert.equal(await call("phd_set_cheatsheet", { projectId: "p", library: "react", content: "Words", version: 19 }), "");
  assert.equal(ran[0][1].version, "19");
});

test("the limit that a schema names is the limit of the route: one letter more is refused, and the whole text is stored", async () => {
  const { store, project, board, claude } = await dashboard("memory"), projectId = project.id, other = await store.createProject({ name: "Phone", slug: "phone" });
  await store.updateProject(projectId, { framework: "frappe" });
  await saveFacet(projectId, "frappe", { deviceId: "d1", deviceName: "Laptop", data: { bench: "/bench", sites: [], apps: [{ name: "shop" }] } });
  const [lane] = await store.listColumns(board), card = await store.createCard({ columnId: lane.id, title: "A card" });
  const step = await store.addSopStep({ projectId, text: "Read first" });
  const logo = await store.upsertAsset({ projectId, folder: "assets", name: "logo.png", key: "k", contentType: "image/png", size: 1 });
  // What each tool with a limit is called with. The field under test is written over.
  const ARGS: Record<string, Record<string, unknown>> = {
    phd_create_project: { name: "New" }, phd_update_project: { projectId: other.id }, phd_create_board: { title: "Board" }, phd_add_card: { projectId, title: "New" }, phd_update_card: { card: card.id },
    phd_move_card: { card: card.id, lane: "Testing" }, phd_card_feedback: { card: card.id, note: "Words" }, phd_log: { projectId, action: "Did it" }, phd_add_sop: { projectId, text: "Rule" },
    phd_update_sop: { stepId: step.id }, phd_add_memory: { projectId, content: "Fact" }, phd_add_roadmap: { projectId, title: "Later" }, phd_add_doc: { projectId, kind: "dev", title: "Page", content: "Words" },
    phd_set_cheatsheet: { projectId, library: "react", content: "Words" }, phd_set_feature_docs: { projectId, docs: {} }, phd_add_folder: { projectId, path: "icons" }, phd_drive_folder: { name: "Plans" },
    phd_add_drive_doc: { name: "one.md", content: "Words" }, phd_connect_app: { projectId, app: "shop" }, phd_set_work_prompt: { projectId, after: "Test it." }, phd_tag_asset: { assetId: logo.id, tags: [] },
    phd_add_resource: { name: "Our server" }, phd_set_resource_doc: { code: "gcp:cloud_run", markdown: "Words" }, phd_set_palette: { projectId, palette: [] },
    phd_set_icon: { projectId, scope: "module", key: "till", assetId: logo.id }, phd_publish_skill: { name: "till-notes", files: [{ path: "SKILL.md", content: "---\nname: till-notes\ndescription: Use when the till is counted.\n---\n# Till\n" }] },
  };
  const TOO_LONG = /too long|too many|is the most|at most/i;
  // These must name something that is there, or have a form of their own. Such a value is refused for that, and not for its length.
  const NAMES = ["app", "connectedApp", "assetId"];
  // A tool that replaces a text asks first which text Claude has read, and names it in the answer.
  const sent = async (name: string, args: Record<string, unknown>) => {
    const a = await claude(name, args), asks = /\b(textVersion|bodyVersion) "([0-9a-f]{12})"/.exec(a.text);
    return a.failed && asks ? claude(name, { ...args, [asks[1]]: asks[2] }) : a;
  };
  const checked: string[] = [], missing: string[] = [];
  for (const t of tools) for (const [key, p] of Object.entries(propsOf(t))) for (const { most, of } of limits(p)) {
    if (!ARGS[t.name]) { missing.push(`${t.name} ${key}`); continue; }
    checked.push(`${t.name} ${key}`);
    // Two projects are connected once, so each field needs another one at the other end. A project's name is taken once.
    if (t.name === "phd_create_project") ARGS[t.name].name = `New ${checked.length}`;
    if (t.name === "phd_connect_app") ARGS[t.name].connectedId = (await store.createProject({ name: `Phone ${key}`, slug: `phone-${checked.length}` })).id;
    // Each text begins with a number of its own, because two projects cannot have one name.
    const text = (n: number) => `a${checked.length}`.padEnd(n - 3, "w") + (t.name === "phd_add_drive_doc" ? ".md" : "end");
    // The refused call first: a name that is taken by then would be refused for that.
    const more = await sent(t.name, { ...ARGS[t.name], [key]: of(most + 1, text) });
    assert.ok(more.failed && TOO_LONG.test(more.text), `${t.name} ${key}: ${most + 1} should be refused and was answered: ${more.text.slice(0, 200)}`);
    const fits = await sent(t.name, { ...ARGS[t.name], [key]: of(most, text) });
    assert.ok(!fits.failed || (NAMES.includes(key) && !TOO_LONG.test(fits.text)), `${t.name} ${key}: ${most} should fit: ${fits.text.slice(0, 200)}`);
  }
  assert.deepEqual(missing, []);
  // And the other way round: a very long text finds a limit that only the route knows.
  const unnamed: string[] = [];
  for (const t of tools) for (const [key, p] of Object.entries(propsOf(t))) if (ARGS[t.name] && p.type === "string" && !p.enum && !p.maxLength) {
    const said = await sent(t.name, { ...ARGS[t.name], [key]: "w".repeat(20_000) });
    if (said.failed && TOO_LONG.test(said.text)) unnamed.push(`${t.name} ${key}`);
  }
  assert.deepEqual(unnamed, []);
  assert.ok(checked.length >= 30, `${checked.length} limits: ${checked.join(", ")}`);
});

test("the skill and the instructions name only tools that exist, and fields that they take", async () => {
  const { LOCAL_TOOLS } = await import("../../the-phd-engineer/lib/mcp.mjs") as { LOCAL_TOOLS: { name: string; inputSchema: { properties?: object } }[] };
  const takes = new Map([...tools, ...LOCAL_TOOLS].map((t) => [t.name, Object.keys(t.inputSchema.properties ?? {})])), wrong: string[] = [];
  const text = readFileSync(new URL("../../the-phd-engineer/SKILL.md", import.meta.url), "utf8") + MCP_INSTRUCTIONS;
  let fields = 0;
  // `phd_move_card { card, lane, from, note }`, or `phd_update_card` (title, …).
  for (const [, name, braces, round] of text.matchAll(/\b(phd_[a-z_]+)(?: \{ ([^}]*) \}|` \((title[^)]*)\))?/g)) {
    if (!takes.has(name)) wrong.push(name);
    for (const [field] of (braces ?? round ?? "").matchAll(/[a-zA-Z]+/g)) { fields++; if (!takes.get(name)?.includes(field)) wrong.push(`${name} ${field}`); }
  }
  assert.deepEqual(wrong, []);
  assert.ok(fields >= 5, `the pattern finds fields: ${fields}`);
});

test("phd_log keeps whose words they are, as the rules of a project ask Claude to say it", async () => {
  const { store, project, claude } = await dashboard("memory"), projectId = project.id;
  await claude("phd_log", { projectId, action: "Make the till count", actor: "you" });
  await claude("phd_log", { projectId, action: "Built the count" });
  assert.deepEqual((await store.listLog(projectId)).map((e) => [e.action, e.actor]).sort(), [["Built the count", "ai"], ["Make the till count", "you"]]);
  const said = await claude("phd_log", { projectId, action: "Did it", actor: "boss" });
  assert.deepEqual([said.failed, said.text], [true, "`actor` must be one of: ai, you. Nothing was done."]);
});

test("a place in a lane is a whole number, and a wrong one moves nothing", async () => {
  const { store, board, claude } = await dashboard("memory"), [lane] = await store.listColumns(board), card = await store.createCard({ columnId: lane.id, title: "A card" });
  for (const position of [-1, 1.5, "first"]) assert.deepEqual(await claude("phd_move_card", { card: card.id, lane: "Testing", position }).then((a) => [a.failed, a.text]), [true, "`position` must be a whole number. Nothing was done."]);
  assert.equal((await store.getCard(card.id))!.columnId, lane.id);
});

test("how many sessions, turns or files there should be is a whole number too, and a wrong one is said back", async () => {
  const { claude } = await dashboard("memory");
  for (const [tool, field, more] of [["phd_list_sessions", "limit", {}], ["phd_get_session", "turns", { sessionId: "none" }], ["phd_list_files", "limit", {}]] as const) for (const number of [5.5, -1]) {
    assert.deepEqual(await claude(tool, { ...more, [field]: number }).then((a) => [a.failed, a.text]), [true, `\`${field}\` must be a whole number. Nothing was done.`], `${tool} ${number}`);
  }
  assert.equal((await claude("phd_list_sessions", { limit: 0 })).failed, false, "nothing, as before, is the usual number");
});

// Each ended in an error of the server, and Claude was told that its call "may have been carried out or not".
test("half an emoji and a zero byte break no tool: they are stored where the database can, and named where it cannot", async () => {
  const { store, project, board, claude } = await dashboard("memory"), [lane] = await store.listColumns(board), { loadConfig } = await import("../src/lib/config");
  const card = await store.createCard({ columnId: lane.id, title: "A card" }), good: Record<string, unknown> = { projectId: project.id, card: card.id, boardId: board };
  const put = (p: Prop, text: string): unknown => (p.type === "array" ? [put(p.items!, text)] : p.type === "object" ? (p.properties ? Object.fromEntries(Object.entries(p.properties).map(([k, v]) => [k, k === "color" ? "#2f6fed" : put(v, text)])) : { till: { purpose: text } }) : text);
  for (const bad of ["half \ud83d", "zero \u0000"]) for (const t of tools) {
    const props = propsOf(t), needed = Object.fromEntries(((t.inputSchema.required ?? []) as string[]).map((k) => [k, good[k] ?? right(props[k], k)]));
    for (const [key, p] of Object.entries(props)) if (!p.enum && p.type !== "number" && p.type !== "boolean") {
      const said = await claude(t.name, { ...needed, [key]: put(p, bad) });
      assert.doesNotMatch(said.text, /failed on the server|broke off/, `${t.name} ${key}`);
      assert.ok(said.text.isWellFormed(), `${t.name} ${key}: a program in Python fails as soon as it writes half an emoji on`);
    }
  }
  const { backend } = loadConfig().db, half = await claude("phd_add_memory", { projectId: project.id, content: "half \ud83d" });
  if (backend !== "postgres") return assert.equal((await store.listMemory(project.id)).at(-1)?.content, "half \ud83d", "SQLite keeps what was sent");
  assert.equal(half.text, "The text in `content` holds half an emoji, which cannot be stored. Take it out and send the text again. Nothing was saved.");
  assert.match((await claude("phd_add_memory", { projectId: project.id, content: "zero \u0000" })).text, /^The text in `content` holds a zero byte, which cannot be stored\./);
});
