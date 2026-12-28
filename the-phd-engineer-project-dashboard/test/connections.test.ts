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
  assert.deepEqual(await connectionsOf(other), await connectionsOf(other, null, Promise.resolve({ refs: [], shared: null })), "a project without a group");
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
