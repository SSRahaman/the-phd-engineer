import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  What a change is told when somebody deletes the same thing in that moment (#card1435).

  >>> WHY through the routes: the row is there when the route looks and gone when the store writes. The answer
  was a bare 500, or "saved" for a note nobody could ever see. `test/storeSuite.ts` asks the same of every database.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { MemoryRows } = await import("../src/lib/store/memoryRows");
const cards = await import("../src/app/api/cards/[id]/route");
const feedback = await import("../src/app/api/cards/[id]/feedback/route");
const docs = await import("../src/app/api/docs/[id]/route");
const notes = await import("../src/app/api/notes/[id]/route");
const sop = await import("../src/app/api/sop/[id]/route");
const roadmap = await import("../src/app/api/roadmap/[id]/route");
const memory = await import("../src/app/api/memory/[id]/route");
const revive = await import("../src/app/api/memory/[id]/revive/route");
const assets = await import("../src/app/api/assets/[id]/route");
const columns = await import("../src/app/api/columns/[id]/route");
const projects = await import("../src/app/api/projects/[id]/route");
const logo = await import("../src/app/api/projects/[id]/logo/route");
const palette = await import("../src/app/api/projects/[id]/palette/route");
const { connectRemote } = await import("../src/lib/autoRepository");
const { localPrincipal } = await import("../src/lib/auth/principal");
after(() => resetStores());

type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const send = (handler: Handler, method: string, id: string, body?: unknown) =>
  handler(new Request("http://localhost/api/x", { method, headers, body: body ? JSON.stringify(body) : undefined }), { params: Promise.resolve({ id }) });

const store = await getStore();
const count = (table: string) => (store as unknown as { rawCount(table: string): Promise<number> }).rawCount(table);
const project = await store.createProject({ name: "Atlas", slug: "atlas" }), projectId = project.id;
const lanes = await store.listColumns((await store.listBoards(projectId))[0].id);
const card = () => store.createCard({ columnId: lanes[0].id, title: "Login", body: "<p>Old</p>" });
const page = () => store.createDoc({ projectId, kind: "dev", title: "Page", content: "# Page" });
const entry = () => store.addMemory({ projectId, content: "Remember", author: "ai" });
const other = async () => { const n = await count("projects"); return store.createProject({ name: `Borealis ${n}`, slug: `borealis-${n}` }); };

/** Run `change`, with somebody else who deletes this row right before the change is written. */
async function deletedMeanwhile<T>(table: string, id: string, change: () => Promise<T>): Promise<T> {
  const rows = MemoryRows.prototype, write = rows.write;
  rows.write = async function (ops) { await write.call(this, [{ op: "delete", table, id }]); return write.call(this, ops); };
  try { return await change(); } finally { rows.write = write; }
}

/** What is sent, for which row, and what the answer says when that row is gone. */
const CHANGES: Array<[what: string, table: string, make: () => Promise<{ id: string }>, handler: Handler, method: string, body: unknown, says: string]> = [
  ["a card's title", "cards", card, cards.PATCH, "PATCH", { title: "Sign in" }, "card not found"],
  ["a card's description", "cards", card, cards.PATCH, "PATCH", { body: "<p>New</p>", bodyWas: "<p>Old</p>" }, "card not found"],
  ["a card's lane", "cards", card, cards.PATCH, "PATCH", { toColumnId: lanes[1].id, toPosition: 0, note: "Started" }, "card not found"],
  ["a card's place", "cards", card, cards.PATCH, "PATCH", { toColumnId: lanes[0].id, toPosition: 1 }, "card not found"],
  ["a note on a card", "cards", card, feedback.POST, "POST", { note: "The total is wrong" }, "card not found"],
  ["a card sent back", "cards", card, feedback.POST, "POST", { note: "Please redo", rework: true, toColumnId: lanes[1].id }, "card not found"],
  ["a page", "project_docs", page, docs.PATCH, "PATCH", { content: "# New" }, "Page not found"],
  ["a note", "project_notes", () => store.createNote({ projectId, title: "Note", content: "Old" }), notes.PATCH, "PATCH", { content: "New" }, "note not found"],
  ["a SOP step", "project_sop", () => store.addSopStep({ projectId, text: "Read first" }), sop.PATCH, "PATCH", { text: "Read twice" }, "SOP step not found"],
  ["a roadmap item", "project_roadmap", () => store.addRoadmapItem({ projectId, title: "Search" }), roadmap.PATCH, "PATCH", { status: "done" }, "roadmap item not found"],
  ["a memory entry", "project_memory", entry, revive.POST, "POST", undefined, "memory entry not found"],
  ["an asset's tags", "project_assets", () => store.upsertAsset({ projectId, folder: "assets", name: "a.png", key: "k", contentType: "image/png", size: 1 }), assets.PATCH, "PATCH", { tags: ["logo"] }, "asset not found"],
  ["an asset's folder", "project_assets", () => store.upsertAsset({ projectId, folder: "assets", name: "b.png", key: "k", contentType: "image/png", size: 1 }), assets.PATCH, "PATCH", { folder: "icons" }, "asset not found"],
  ["a lane's name", "board_columns", async () => store.createColumn({ boardId: (await store.listBoards(projectId))[0].id, title: "Later" }), columns.PATCH, "PATCH", { title: "Someday" }, "lane not found"],
  ["a project's description", "projects", other, projects.PATCH, "PATCH", { description: "New" }, "project not found"],
  ["a project's logo", "projects", other, logo.POST, "POST", { assetId: null }, "project not found"],
  ["a project's colours", "projects", other, palette.POST, "POST", { palette: [{ name: "Ink", color: "#112233" }] }, "project not found"],
];

for (const [what, table, make, handler, method, body, says] of CHANGES) {
  test(`${what}: a change of something that is deleted in that moment, or was before, answers "${says}"`, async () => {
    const { id } = await make(), history = await count("card_moves");
    const late = await deletedMeanwhile(table, id, () => send(handler, method, id, body));
    assert.deepEqual([late.status, (await late.json()).error], [404, says]);
    const later = await send(handler, method, id, body);
    assert.deepEqual([later.status, (await later.json()).error], [404, says], "the same as when it was gone before");
    assert.equal(await count("card_moves"), history, "and nothing is stored in the history of a card that is gone");
    assert.equal((await send(handler, method, (await make()).id, body)).ok, true, "what is there is still changed");
  });
}

test("deleting what somebody else has just deleted is no error, and it is in the Bin once", async () => {
  const p = await page(), m = await entry(), binned = await count("trash");
  assert.equal((await deletedMeanwhile("project_docs", p.id, () => send(docs.DELETE, "DELETE", p.id))).status, 200);
  assert.equal((await deletedMeanwhile("project_memory", m.id, () => send(memory.DELETE, "DELETE", m.id))).status, 200);
  assert.equal(await count("trash"), binned);
});

test("a checkout is not called linked to the repository of a project that is deleted in that moment", async () => {
  const { id } = await other(), link = () => connectRemote(id, "https://github.com/team/web", localPrincipal());
  assert.equal(await deletedMeanwhile("projects", id, link), null);
  assert.equal(await link(), null, "the same as when it was gone before");
});
