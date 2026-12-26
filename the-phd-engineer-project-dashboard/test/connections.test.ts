import { test } from "node:test";
import assert from "node:assert/strict";

/* Which projects a prompt, a briefing and the snapshot on a computer name as connected (src/lib/connections.ts). */
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore } = await import("../src/lib/store");
const { connectedRefs, groupPeers } = await import("../src/lib/connections");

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
  const named = async (app?: string) => (await connectedRefs(bench, app, peers)).map((r) => `${r.source} ${r.direction} ${r.name} ${r.path} ${r.role}`);
  const inGroup = { phone: "group peer Phone /work/phone Client", reports: "group peer Reports /work/reports null" };
  const link = "app outbound Phone /work/phone Phone client", asks = "app inbound Other /work/other null";
  assert.deepEqual(await named("sales_app"), [inGroup.reports, link], "the link says more than the group, so the group's line goes");
  assert.deepEqual(await named("stock_app"), [inGroup.phone, inGroup.reports, asks], "a project that is gone is not named");
  assert.deepEqual((await named()).sort(), [asks, inGroup.reports, link].sort(), "the whole bench names what any of its apps does");
  assert.deepEqual(await connectedRefs(bench, "sales_app"), await connectedRefs(bench, "sales_app", peers), "the group may be handed on");
  assert.deepEqual(await connectedRefs(other), await connectedRefs(other, null, Promise.resolve([])), "a project without a group");
});
