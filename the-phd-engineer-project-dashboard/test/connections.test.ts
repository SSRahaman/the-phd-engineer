import { test } from "node:test";
import assert from "node:assert/strict";

/* Which projects a prompt, a briefing and the snapshot on a computer name as connected (src/lib/connections.ts). */
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore } = await import("../src/lib/store");
const { connectedRefs, connectionsOf, groupPeers } = await import("../src/lib/connections");

test("an app names its group and its own links, and a project reached both ways once", async () => {
  const store = await getStore();
  const make = async (name: string, patch = {}) => { const p = await store.createProject({ name, slug: name.toLowerCase(), rootPath: "/work/" + name.toLowerCase() }); return (await store.updateProject(p.id, patch))!; };
  const group = await store.createGroup({ name: "One product", description: "They share the orders" });
  const phone = await make("Phone", { groupId: group.id, groupRole: "Client", framework: "react-native" });
  await make("Reports", { groupId: group.id });
  const other = await make("Other"), gone = await make("Gone");
  const bench = await make("Bench", { groupId: group.id, framework: "frappe" });
  await store.addAppConnection({ projectId: bench.id, appRef: "sales_app", connectedId: phone.id, role: "Phone client", note: "the orders" });
  await store.addAppConnection({ projectId: bench.id, appRef: "stock_app", connectedId: gone.id });
  await store.addAppConnection({ projectId: other.id, appRef: "web", connectedId: bench.id, connectedApp: "stock_app" });
  await store.deleteProject(gone.id);

  const peers = groupPeers(bench);
  const named = async (app?: string) => (await connectionsOf(bench, app, peers)).refs.map((r) => `${r.source} ${r.direction} ${r.name} ${r.path} ${r.role}`);
  const inGroup = { phone: "group peer Phone /work/phone Client", reports: "group peer Reports /work/reports null" };
  const link = "app outbound Phone /work/phone Phone client", asks = "app inbound Other /work/other null";
  assert.deepEqual(await named("sales_app"), [inGroup.reports, link], "the link says more than the group, so the group's line goes");
  assert.deepEqual(await named("stock_app"), [inGroup.phone, inGroup.reports, asks], "a project that is gone is not named");
  assert.deepEqual((await named()).sort(), [asks, inGroup.reports, link].sort(), "the whole bench names what any of its apps does");
  assert.deepEqual(await connectionsOf(bench, "sales_app"), await connectionsOf(bench, "sales_app", peers), "the group may be handed on");
  assert.deepEqual(await connectionsOf(other), await connectionsOf(other, null, Promise.resolve({ refs: [], shared: null, group: null })), "a project without a group");
  assert.deepEqual(await connectedRefs(bench, "sales_app"), (await connectionsOf(bench, "sales_app")).refs);
});

const count = (text: string, words: string) => text.split(words).length - 1;

test("what the projects of a group share is told once and to its last word, whatever way a project is reached (#card1673)", async () => {
  const { buildBriefing } = await import("../src/lib/briefing"), { agentBriefing } = await import("../src/lib/agentBriefing");
  const store = await getStore(), first = "The backend owns the sign-in.", last = "nobody renames a field of an order.";
  const group = await store.createGroup({ name: "Harbour", description: `${first}\n- **Ferry**: ${"it reads the list of orders, ".repeat(12)}${last}` });
  const make = async (name: string, patch = {}) => { const p = await store.createProject({ name, slug: name.toLowerCase().replace(" ", "-"), rootPath: `/harbour/${name.toLowerCase()}` }); return (await store.updateProject(p.id, { groupId: group.id, ...patch }))!; };
  const quay = await make("Quay", { framework: "frappe", groupAppRef: "quay_app" });
  for (const name of ["Crane", "Ferry", "Lock"]) await make(name);
  const told = async (id: string) => [(await buildBriefing(id))!.markdown, (await agentBriefing(id))!.text];
  for (const text of await told(quay.id)) assert.deepEqual([count(text, first), count(text, last)], [1, 1], text);

  // The other project of a group of two, and one of its apps works with this one. The note is about that app, the text about both.
  const pair = await store.createGroup({ name: "Pair", description: `${first} ${last}` });
  const phone = await make("Harbour phone", { groupId: pair.id }), bench = await make("Harbour bench", { groupId: pair.id, groupAppRef: "shop", framework: "frappe" });
  await store.addAppConnection({ projectId: bench.id, appRef: "shop", connectedId: phone.id, note: "GET /orders" });
  for (const text of await told(phone.id)) assert.deepEqual([count(text, last), count(text, "GET /orders")], [1, 1], text);
});

test("a long text about a group does not take the connected projects out of what Claude gets", async () => {
  const { projectContext } = await import("../src/lib/projectContext"), { contextForModel } = await import("../src/lib/contextForModel");
  const store = await getStore(), group = await store.createGroup({ name: "Mill", description: `${"The mill grinds slowly. ".repeat(400)}The end.` });
  const ids: string[] = [];
  for (const name of ["Wheel", "Stone", "Sack"]) { const p = await store.createProject({ name, slug: name.toLowerCase(), rootPath: `/mill/${name.toLowerCase()}` }); await store.updateProject(p.id, { groupId: group.id }); ids.push(p.id); }
  const whole = (await projectContext(ids[0]))!, told = contextForModel(whole) as unknown as { group: { description: string; siblings: unknown[] }; connected: { name: string }[]; leftOut: Record<string, string> };
  assert.equal(count(JSON.stringify(whole.connected) + JSON.stringify(whole.group), "The end."), 1, "the copy on a computer holds it once");
  assert.deepEqual([told.connected.map((c) => c.name).sort(), told.group.siblings.length], [["Sack", "Stone"], 2]);
  assert.match(told.group.description, /^The mill grinds slowly\./);
  assert.match(told.leftOut.group, /page/);
});

test("a text about what projects share that is too long is refused, when it is made as when it is changed (#card1673)", async () => {
  const store = await getStore(), bench = await store.createProject({ name: "Mill", slug: "mill" }), shop = await store.createProject({ name: "Mill shop", slug: "mill-shop" });
  await store.updateProject(bench.id, { framework: "frappe" });
  const group = await store.createGroup({ name: "Mill" }), link = await store.addAppConnection({ projectId: bench.id, appRef: "flour", connectedId: shop.id });
  const ask = async (method: "POST" | "PATCH", route: string, id: string, body: Record<string, unknown>) => {
    const handler = ((await import(`../src/app/api/${route}/route`)) as Record<string, (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>>)[method];
    return (await handler(new Request("http://localhost:4300/api", { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })).status;
  };
  const app = { app: "bran", connectedId: shop.id };
  for (const [method, route, id, body, field, longest] of [
    ["POST", "groups", "", { name: "Another" }, "description", 40_000], ["PATCH", "groups/[id]", group.id, {}, "description", 40_000],
    ["POST", "projects/[id]/connections", bench.id, app, "note", 4_000], ["PATCH", "connections/[id]", link.id, {}, "note", 4_000],
  ] as const) {
    assert.equal(await ask(method, route, id, { ...body, [field]: "x".repeat(longest + 1) }), 413, `${method} ${route}`);
    assert.ok((await ask(method, route, id, { ...body, [field]: "x".repeat(longest) })) < 300, `${method} ${route}: the longest that fits`);
  }
  assert.deepEqual((await store.listGroups()).filter((g) => g.name === "Another").map((g) => g.description?.length), [40_000]);
  assert.deepEqual((await store.listAppConnections(bench.id)).map((c) => c.note?.length), [4_000, 4_000]);
});

/* ── what the pages and Claude's tool answer (#card1718) ── */

type Asked = { frappe: boolean; connections: { id: string; role: string | null; inbound: boolean }[]; connected?: { source: string; name: string; app: string | null; role: string | null }[]; shared?: string | null; group?: { name: string; app: string | null } | null };
const HERE = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const ask = async <T>(method: "GET" | "POST" | "PATCH", route: string, id: string, body?: unknown, query = ""): Promise<T> => {
  const handler = ((await import(`../src/app/api/${route}/route`)) as Record<string, (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>>)[method];
  const res = await handler(new Request(`http://localhost:4300/api${query}`, { method, headers: HERE, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  assert.ok(res.ok, `${method} ${route}: ${res.status}`);
  return (await res.json()) as T;
};
const connectionsAt = (id: string, query = "") => ask<Asked>("GET", "projects/[id]/connections", id, undefined, query);
/** One product as `phd link --all` leaves it: one group, each project with its role, and the app of the bench that the others build on. */
async function product(name: string, more: { groupAppRef?: string; frappeApp?: string | null } = { groupAppRef: "shop_api" }) {
  const store = await getStore(), group = await store.createGroup({ name, description: "They share the orders" });
  const make = async (part: string, patch: object) => { const p = await store.createProject({ name: `${name} ${part}`, slug: `${name} ${part}`.toLowerCase().replaceAll(" ", "-"), rootPath: `/${name}/${part}` }); return (await store.updateProject(p.id, { groupId: group.id, ...patch }))!; };
  return { group, bench: await make("bench", { framework: "frappe", frappeApp: "shop_api", groupRole: "backend", ...more }), phone: await make("phone", { framework: "react-native", groupRole: "mobile app" }), master: await make("folder", { groupRole: "master folder" }) };
}
const seen = (a: Asked) => a.connected?.map((r) => [r.name, r.app, r.role, r.source]);

test("a phone app that `phd link --all` connected is there for the app of the bench, and for Claude at both ends, in one shape (#card1718)", async () => {
  const { buildTools } = await import("../src/app/api/mcp/tools"), tool = buildTools({ origin: "http://localhost:4300", headers: HERE }).find((t) => t.name === "phd_connections")!;
  const { group, bench, phone } = await product("Bakery"), store = await getStore();
  const ofBench = [["Bakery folder", null, "master folder", "group"], ["Bakery phone", null, "mobile app", "group"]], ofPhone = [["Bakery bench", "shop_api", "backend", "group"], ["Bakery folder", null, "master folder", "group"]];
  assert.deepEqual(seen(await connectionsAt(bench.id, "?app=shop_api&all=1")), ofBench);
  for (const [args, want] of [[{ projectId: bench.id }, ofBench], [{ projectId: bench.id, app: "shop_api" }, ofBench], [{ projectId: phone.id }, ofPhone]] as const) {
    const told = (await tool.run(args)) as Asked;
    assert.deepEqual([seen(told), told.shared, told.group?.name], [want, "They share the orders", "Bakery"]);
    assert.deepEqual([typeof told.frappe, told.connections], ["boolean", []], "what an older session looks for is still there");
  }
  assert.equal((await connectionsAt(bench.id, "?all=1")).group?.app, "shop_api", "the page of an app asks whether the group is about it");

  // One of them is connected to a single app as well: named once, by the more exact of the two.
  await store.addAppConnection({ projectId: bench.id, appRef: "shop_api", connectedId: phone.id, role: "till", note: "GET /orders" });
  assert.deepEqual(seen(await connectionsAt(bench.id, "?app=shop_api&all=1")), [ofBench[0], ["Bakery phone", null, "till", "app"]]);
  const alone = await store.createProject({ name: "Alone", slug: "alone" });
  assert.deepEqual(await connectionsAt(alone.id, "?all=1"), { frappe: false, connections: [], connected: [], shared: null, group: null });
  await store.updateProject(alone.id, { groupId: group.id });
  assert.deepEqual(Object.keys(await connectionsAt(alone.id)), ["frappe", "connections"], "Overview has the group in its table, and does not pay for it twice");
});

test("a product that names no app of a bench is about the project app: Code → Frappe asks for that, and lists its projects (#card1718)", async () => {
  const about = async (name: string, more: { groupAppRef?: string; frappeApp?: string | null }) => (await connectionsAt((await product(name, more)).bench.id, "?app=shop_api&all=1")).group;
  assert.deepEqual(await about("Kiosk", {}), { name: "Kiosk", app: "shop_api" }, "the project app was chosen after the product was connected, or two apps were connected at once");
  assert.deepEqual(await about("Tram", { groupAppRef: "stock_app" }), { name: "Tram", app: "stock_app" }, "it names another app: that is on Overview");
  assert.deepEqual(await about("Ferry", { frappeApp: null }), { name: "Ferry", app: null }, "nobody has said which app the project is");
});

test("a bench is named once for each app that is linked, and not once more for the group (#card1718)", async () => {
  const { agentBriefing } = await import("../src/lib/agentBriefing"), store = await getStore();
  // What the form on Overview saves when two apps are chosen there: the group names neither, and each app has its own link.
  const { bench, phone, master } = await product("Cafe", {});
  const link = (appRef: string) => store.addAppConnection({ projectId: bench.id, appRef, connectedId: phone.id, role: "mobile app", appRole: "backend" });
  const ofPhone = async () => (await connectionsOf(phone)).refs.map((r) => [r.name, r.app, r.path, r.source]), folder = ["Cafe folder", null, "/Cafe/folder", "group"];
  const whole = ["Cafe bench", null, "/Cafe/bench/apps/shop_api", "group"], linked = (app: string) => ["Cafe bench", app, `/Cafe/bench/apps/${app}`, "app"];
  await link("stock_app");
  assert.deepEqual(await ofPhone(), [whole, folder, linked("stock_app")], "the group is about the app of the project, which has no link: both stay");
  await link("shop_api");
  assert.deepEqual((await ofPhone()).sort(), [folder, linked("shop_api"), linked("stock_app")].sort());
  assert.deepEqual((await connectionsOf(master)).refs.map((r) => [r.name, r.app]), [["Cafe bench", null], ["Cafe phone", null]], "nobody linked an app to the folder");
  const lines = (await agentBriefing(phone.id))!.text.split("\n").filter((l) => l.startsWith("- Cafe bench"));
  assert.deepEqual(lines.sort(), ["- Cafe bench", "- Cafe bench"].map((l, i) => `${l} (${bench.ref}), app ${["shop_api", "stock_app"][i]} — backend`), "two lines that say the same would tell nobody which app");
});

test("the role beside a name is the role of that project, from whichever page the two were connected (#card1718)", async () => {
  const { agentBriefing } = await import("../src/lib/agentBriefing");
  const { bench, phone } = await product("Market");
  /** On the page of the app, then on the page of the phone app, which lists both links. */
  const both = async (app = "shop_api") => [...(await connectionsAt(bench.id, `?app=${app}`)).connections, ...(await connectionsAt(phone.id)).connections].map((c) => c.role);
  // From the page of the phone app: the person says what the bench is.
  await ask("POST", "projects/[id]/connections", bench.id, { app: "shop_api", connectedId: phone.id, role: "mobile app", appRole: "backend" });
  assert.deepEqual(await both(), ["mobile app", "backend"]);
  const line = async (id: string, name: string) => (await agentBriefing(id))!.text.split("\n").find((l) => l.startsWith(`- ${name} (`));
  assert.match((await line(bench.id, "Market phone"))!, / — mobile app$/);
  assert.match((await line(phone.id, "Market bench"))!, / — backend$/);

  // Claude, or the page of the bench, says what the phone app is. Nobody has said what the bench is to it.
  await ask("POST", "projects/[id]/connections", bench.id, { app: "stock_app", connectedId: phone.id, role: "scanner" });
  assert.deepEqual(await both("stock_app"), ["scanner", "backend", null]);
  // With both words, each page shows the role of the other one at once (#card1795).
  const { buildTools } = await import("../src/app/api/mcp/tools"), connect = buildTools({ origin: "http://localhost:4300", headers: HERE }).find((t) => t.name === "phd_connect_app")!;
  const kiosk = await product("Kiosk stand");
  await connect.run({ projectId: kiosk.bench.id, app: "shop_api", connectedId: kiosk.phone.id, role: "till", appRole: "price list" });
  assert.deepEqual([...(await connectionsAt(kiosk.bench.id, "?app=shop_api")).connections, ...(await connectionsAt(kiosk.phone.id)).connections].map((c) => c.role), ["till", "price list"]);

  // Either page changes the role that it shows, and never the other one.
  const row = async (id: string) => (await connectionsAt(id)).connections[0], at = await row(phone.id);
  const saved = await ask<{ role: string; note: string }>("PATCH", "connections/[id]", at.id, { role: "shop server", note: "orders", was: { role: "backend", note: "" }, inbound: true });
  assert.deepEqual([saved.role, saved.note, await both()], ["shop server", "orders", ["mobile app", "shop server", null]]);
  await ask("PATCH", "connections/[id]", at.id, { role: "app for customers", was: { role: "mobile app" } });
  assert.deepEqual(await both(), ["app for customers", "shop server", null]);
});

test("two apps of one bench that are linked are the far end for each other, and none is connected to itself (#card1718)", async () => {
  const { bench } = await product("Depot");
  await ask("POST", "projects/[id]/connections", bench.id, { app: "shop_api", connectedId: bench.id, connectedApp: "stock_app", role: "counts the stock" });
  const from = async (app: string) => {
    const { connections, connected } = await connectionsAt(bench.id, `?app=${app}&all=1`), far = connected!.filter((r) => r.name === "Depot bench") as unknown as { fromApp: string; app: string; path: string; role: string | null }[];
    return { page: connections.map((c) => [(c as unknown as { otherRootPath: string }).otherRootPath, c.role, c.inbound]), claude: far.map((r) => [r.fromApp, r.app, r.path, r.role]) };
  };
  assert.deepEqual(await from("shop_api"), { page: [["/Depot/bench/apps/stock_app", "counts the stock", false]], claude: [["shop_api", "stock_app", "/Depot/bench/apps/stock_app", "counts the stock"]] });
  assert.deepEqual(await from("stock_app"), { page: [["/Depot/bench/apps/shop_api", null, true]], claude: [["stock_app", "shop_api", "/Depot/bench/apps/shop_api", null]] }, "nobody has said yet what shop_api is to it");

  // Its page writes the role of the other app, and that one keeps the role it has.
  const [row] = (await connectionsAt(bench.id, "?app=stock_app")).connections;
  await ask("PATCH", "connections/[id]", row.id, { role: "takes the orders", was: { role: "" }, inbound: row.inbound });
  assert.deepEqual([(await from("stock_app")).claude[0][3], (await from("shop_api")).claude[0][3]], ["takes the orders", "counts the stock"]);
  assert.equal((await connectionsAt(bench.id)).connections.length, 1, "the whole bench has the link once");
});
