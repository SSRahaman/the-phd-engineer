import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ObjectStore } from "../src/lib/store/types";

/*
  What a change is told when somebody deletes the same thing in that moment (#card1435).

  >>> WHY through the routes: the row is there when the route looks and gone when the store writes. The answer
  was a bare 500, or "saved" for a note nobody could ever see. `test/storeSuite.ts` asks the same of every database.
*/
const dir = mkdtempSync(path.join(tmpdir(), "phd-late-edits-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { rowsInUse } = await import("./rowsInUse");
const cards = await import("../src/app/api/cards/[id]/route");
const feedback = await import("../src/app/api/cards/[id]/feedback/route");
const docs = await import("../src/app/api/docs/[id]/route");
const notes = await import("../src/app/api/notes/[id]/route");
const sop = await import("../src/app/api/sop/[id]/route");
const newStep = await import("../src/app/api/projects/[id]/sop/route");
const roadmap = await import("../src/app/api/roadmap/[id]/route");
const memory = await import("../src/app/api/memory/[id]/route");
const revive = await import("../src/app/api/memory/[id]/revive/route");
const assets = await import("../src/app/api/assets/[id]/route");
const columns = await import("../src/app/api/columns/[id]/route");
const projects = await import("../src/app/api/projects/[id]/route");
const logo = await import("../src/app/api/projects/[id]/logo/route");
const palette = await import("../src/app/api/projects/[id]/palette/route");
const icons = await import("../src/app/api/projects/[id]/icons/route");
const cheatsheets = await import("../src/app/api/projects/[id]/cheatsheets/route");
const projectAssets = await import("../src/app/api/projects/[id]/assets/route");
const template = await import("../src/app/api/projects/[id]/template/route");
const abbreviations = await import("../src/app/api/abbreviations/route");
const drive = await import("../src/app/api/drive/[id]/route");
const driveDoc = await import("../src/app/api/drive/doc/route");
const driveUpload = await import("../src/app/api/drive/upload/route");
const allCards = await import("../src/app/api/cards/route");
const resources = await import("../src/app/api/resources/route");
const { connectRemote } = await import("../src/lib/autoRepository");
const { localPrincipal } = await import("../src/lib/auth/principal");
after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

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
const picture = async (name: string) => (await store.upsertAsset({ projectId, folder: "icons", name, key: name, contentType: "image/png", size: 1 })).id;
const pictures: Record<string, string> = { first: await picture("first.png"), second: await picture("second.png"), third: await picture("third.png") };
const other = async () => { const n = await count("projects"); return store.createProject({ name: `Borealis ${n}`, slug: `borealis-${n}` }); };

/** Run `change`, with somebody else who deletes this row right before the change is written. */
async function deletedMeanwhile<T>(table: string, id: string, change: () => Promise<T>): Promise<T> {
  const rows = rowsInUse(), write = rows.write;
  rows.write = async function (ops) { await write.call(this, [{ op: "delete", table, id }]); return write.call(this, ops); };
  try { return await change(); } finally { rows.write = write; }
}

/** The pages for assets and for Drive show the words of the answer as they are. The other pages have their own for a 404 (`failure`). */
const DELETED = "This was deleted meanwhile. Load the page again.";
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
  ["an asset's tags", "project_assets", () => store.upsertAsset({ projectId, folder: "assets", name: "a.png", key: "k", contentType: "image/png", size: 1 }), assets.PATCH, "PATCH", { tags: ["logo"] }, DELETED],
  ["an asset's folder", "project_assets", () => store.upsertAsset({ projectId, folder: "assets", name: "b.png", key: "k", contentType: "image/png", size: 1 }), assets.PATCH, "PATCH", { folder: "icons" }, DELETED],
  ["a name in Drive", "drive_nodes", () => store.createDriveFolder({ parentId: null, name: "Plans", addedBy: "you" }), drive.PATCH, "PATCH", { name: "Old plans" }, DELETED],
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

/**
 * What is saved under a name is found by it. Gone before, it is stored as new. Gone in that moment, the person is told
 * (#card1567), except for a file: its bytes are stored already, so the server tries again by itself (#card1581).
 */
const upload = (route: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>, query: string) => (words: string) =>
  route(new Request(`http://localhost/api/x?${query}`, { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: words }), { params: Promise.resolve({ id: projectId }) });
const NAMED: Array<[what: string, table: string, save: (words: string) => Promise<Response>, told: boolean]> = [
  ["an icon", "project_icons", (which) => send(icons.POST, "POST", projectId, { scope: "option", key: "board", assetId: pictures[which] }), true],
  ["a cheatsheet", "project_cheatsheets", (content) => send(cheatsheets.POST, "POST", projectId, { library: "react", content }), true],
  ["an uploaded asset", "project_assets", upload(projectAssets.POST, "folder=assets&name=plan.txt"), false],
  ["an abbreviation", "abbreviations", (value) => send(abbreviations.POST, "POST", "", { key: "atl", value }), true],
  ["a text in Drive", "drive_nodes", (content) => send(driveDoc.POST, "POST", "", { name: "Plan", content }), false],
  ["a file in Drive", "drive_nodes", upload(driveUpload.POST, "name=plan.txt"), false],
];
for (const [what, table, save, told] of NAMED) {
  test(`${what} that is saved while somebody deletes the one of that name: ${told ? "the answer says so, and another try stores it" : "it is stored as a new one"}`, async () => {
    const { id } = await (await save("first")).json() as { id: string };
    const late = await deletedMeanwhile(table, id, () => save("second")), answer = await late.json() as { id: string; error?: string };
    assert.deepEqual([late.status, answer.error], told ? [404, "This was deleted meanwhile. Save it again to keep your version."] : [201, undefined]);
    const next = told ? (await (await save("second")).json() as { id: string }).id : answer.id;
    assert.notEqual(next, id);
    assert.equal((await (await save("third")).json() as { id: string }).id, next, "stored as a new one, which the next save finds");
  });
}

test("a card added to a lane that is deleted, before or in that moment, is refused with a sentence", async () => {
  const lane = await store.createColumn({ boardId: (await store.listBoards(projectId))[0].id, title: "Doomed" }), before = await count("cards");
  const add = () => send(allCards.POST, "POST", "", { columnId: lane.id, title: "New" });
  for (const answer of [await deletedMeanwhile("board_columns", lane.id, add), await add()])
    assert.deepEqual([answer.status, (await answer.json()).error], [404, "That lane no longer exists. Open the board again."]);
  assert.equal(await count("cards"), before);
});

test("a card for a board or a project that is deleted, before or in that moment, is refused with a sentence (#card1566)", async () => {
  const rows = rowsInUse(), write = rows.write;
  for (const whole of [false, true]) for (const where of ["columnId", "boardId", "projectId"] as const) {
    const p = await other(), [board] = await store.listBoards(p.id), [lane] = await store.listColumns(board.id), before = await count("cards");
    const add = async () => {
      const answer = await send(allCards.POST, "POST", "", { [where]: { columnId: lane.id, boardId: board.id, projectId: p.id }[where], title: "New" });
      return [answer.status, (await answer.json()).error];
    };
    rows.write = async function (ops) { rows.write = write; await (whole ? store.deleteProject(p.id) : store.deleteBoard(board.id)); return write.call(this, ops); };
    try { assert.deepEqual(await add(), [404, "That lane no longer exists. Open the board again."], `${where}, in that moment`); } finally { rows.write = write; }
    assert.deepEqual(await add(), {
      columnId: [404, "That lane no longer exists. Open the board again."], boardId: [404, "There is no such board. Nothing was saved."], projectId: [400, "That project has no board. Nothing was saved."],
    }[where], `${where}, before`);
    assert.equal(await count("cards"), before, "and no card lies in a lane that nobody can open");
  }
});

test("the message of a database that fails is for the log, and our own reasons are for the person", async () => {
  const objects = await (globalThis as unknown as { __phdStores: { objects: Promise<ObjectStore> } }).__phdStores.objects, put = objects.put;
  objects.put = async () => { throw new Error("EACCES: permission denied, open '/srv/data/x.json'"); };
  try {
    // Thrown on, so the server logs it and answers a bare 500. The page has its own words for that.
    await assert.rejects(send(template.PUT, "PUT", projectId, { before: "Read first" }), /EACCES/);
    await assert.rejects(send(resources.POST, "POST", "", { name: "Pigeon Post" }), /EACCES/);
  } finally { objects.put = put; }
  const answer = async (sent: Promise<Response>) => { const r = await sent; return [r.status, (await r.json() as { error: string }).error]; };
  assert.deepEqual(await answer(send(template.PUT, "PUT", "gone", { before: "Read first" })), [404, "project not found"]);
  assert.deepEqual(await answer(send(template.GET, "GET", "gone")), [404, "project not found"]);
  assert.equal((await send(resources.POST, "POST", "", { name: "Pigeon Post" })).status, 201);
  assert.deepEqual(await answer(send(resources.POST, "POST", "", { name: "Pigeon Post" })), [400, '"Pigeon Post" has already been added']);
});

test("a SOP step that is saved with nothing in it stays as it is, and one without words is refused (#card1566)", async () => {
  const { id } = await store.addSopStep({ projectId, text: "Read first" });
  assert.equal((await (await send(sop.PATCH, "PATCH", id, {})).json()).text, "Read first");
  for (const text of ["", "  ", null, 5]) {
    const [changed, added] = [await send(sop.PATCH, "PATCH", id, { text }), await send(newStep.POST, "POST", projectId, { text })];
    assert.deepEqual([changed.status, (await changed.json()).error, added.status, (await added.json()).error], [400, "text cannot be empty", 400, "text is required"], JSON.stringify(text));
  }
});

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
