/**
 * What Claude sends to a tool is used as it was meant, or said back (#card1797). A name that a tool does not know was dropped and
 * the answer was "ok", so a card came without the `description` that Claude had written for it. The limits that a schema names are
 * the limits of the route, so that Claude knows them before it writes.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { dashboard } from "./claudeCalls";
const { handleMessage } = await import("../src/lib/mcp/rpc");
const { buildTools, serverCard } = await import("../src/app/api/mcp/tools");
const { resetStores } = await import("../src/lib/store");
const { saveFacet } = await import("../src/lib/deviceData");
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
      assert.match(await call(t.name, { ...all, [key]: value }), new RegExp(`^\`${key}`), `${t.name} ${key} = ${JSON.stringify(value)}`);
    }
  }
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
    phd_add_drive_doc: { name: "one.md", content: "Words" }, phd_connect_app: { projectId, app: "shop" }, phd_set_work_prompt: { projectId }, phd_tag_asset: { assetId: logo.id, tags: [] },
    phd_add_resource: { name: "Our server" }, phd_set_resource_doc: { code: "gcp:cloud_run", markdown: "Words" }, phd_set_palette: { projectId, palette: [] },
  };
  // A tool that replaces a text asks first which text Claude has read, and names it in the answer.
  const sent = async (name: string, args: Record<string, unknown>) => {
    const a = await claude(name, args), asks = /\b(textVersion|bodyVersion) "([0-9a-f]{12})"/.exec(a.text);
    return a.failed && asks ? claude(name, { ...args, [asks[1]]: asks[2] }) : a;
  };
  const checked: string[] = [], missing: string[] = [];
  for (const t of tools) for (const [key, p] of Object.entries(propsOf(t))) for (const { most, of } of limits(p)) {
    if (!ARGS[t.name]) { missing.push(`${t.name} ${key}`); continue; }
    checked.push(`${t.name} ${key}`);
    // Two projects are connected once, so each field needs another one at the other end.
    if (t.name === "phd_connect_app") ARGS[t.name].connectedId = (await store.createProject({ name: `Phone ${key}`, slug: `phone-${checked.length}` })).id;
    // Each text begins with a number of its own, because two projects cannot have one name.
    const text = (n: number) => `a${checked.length}`.padEnd(n - 3, "w") + (t.name === "phd_add_drive_doc" ? ".md" : "end");
    // The refused call first: a name that is taken by then would be refused for that.
    const more = await sent(t.name, { ...ARGS[t.name], [key]: of(most + 1, text) });
    assert.ok(more.failed && /too long|too many|is the most|at most/i.test(more.text), `${t.name} ${key}: ${most + 1} should be refused and was answered: ${more.text.slice(0, 200)}`);
    const fits = await sent(t.name, { ...ARGS[t.name], [key]: of(most, text) });
    assert.equal(fits.failed, false, `${t.name} ${key}: ${most} should fit: ${fits.text.slice(0, 200)}`);
  }
  assert.deepEqual(missing, []);
  assert.ok(checked.length >= 30, `${checked.length} limits: ${checked.join(", ")}`);
});

test("phd_log keeps whose words they are, as the rules of a project ask Claude to say it", async () => {
  const { store, project, claude } = await dashboard("memory"), projectId = project.id;
  await claude("phd_log", { projectId, action: "Make the till count", actor: "you" });
  await claude("phd_log", { projectId, action: "Built the count" });
  assert.deepEqual((await store.listLog(projectId)).map((e) => [e.action, e.actor]).sort(), [["Built the count", "ai"], ["Make the till count", "you"]]);
  const said = await claude("phd_log", { projectId, action: "Did it", actor: "boss" });
  assert.deepEqual([said.failed, said.text], [true, "`actor` must be one of: ai, you."]);
});

test("a place in a lane is a whole number, and a wrong one moves nothing", async () => {
  const { store, board, claude } = await dashboard("memory"), [lane] = await store.listColumns(board), card = await store.createCard({ columnId: lane.id, title: "A card" });
  for (const position of [-1, 1.5, "first"]) assert.deepEqual(await claude("phd_move_card", { card: card.id, lane: "Testing", position }).then((a) => [a.failed, a.text]), [true, "`position` must be a whole number."]);
  assert.equal((await store.getCard(card.id))!.columnId, lane.id);
});
