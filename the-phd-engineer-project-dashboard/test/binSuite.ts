import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Row } from "../src/lib/store/rows";
import type { RowStore as Whole } from "../src/lib/store/rowStore";

/*
  What is deleted for good is gone, and nothing of it stays behind (#card1563).

  >>> WHY one test fills every place the dashboard stores something in: a prompt that was never sent, the
  prompt template, the feature notes and a guest's access stayed for ever, because each new place was
  added without a thought for the day the project goes. A place without a line in lib/bin.ts fails the
  first test, and one that says it is emptied but is not filled here fails the second.

  >>> WHY a suite: the memory store runs it, and so does the Firestore driver, which is what the live
  dashboard uses. Each file sets PHD_DB_BACKEND first, then calls `binSuite` with a way to count reads.
*/

export async function binSuite(reads: (f: () => Promise<unknown>) => Promise<number>): Promise<void> {

const dir = mkdtempSync(path.join(tmpdir(), "phd-bin-"));
Object.assign(process.env, { PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: dir, PHD_SECRET: "test-secret-for-the-bin", PHD_MODE: "local" });
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_AUTH;

const { getStore, getDocStore, getObjectStore, resetStores } = await import("../src/lib/store");
const registry = await import("../src/lib/store/collections");
const { BUCKET_LAYOUT } = await import("../src/lib/store/bucketLayout");
const { TABLES } = await import("../src/lib/store/rows");
const { TABLE_FATE, COLLECTION_FATE, FOLDER_FATE, cleanBin } = await import("../src/lib/bin");
const { draftKey, saveTemplate } = await import("../src/lib/promptTemplate");
const { saveFeatureDocs } = await import("../src/lib/featuresView");
const { saveAttachment } = await import("../src/lib/attachments");
const { imageKey } = await import("../src/lib/docs/projectSync");
const { registerDevice, linkDevicePath, getDevice } = await import("../src/lib/devices");
const { applySync } = await import("../src/lib/claude/sync");
const { storeFile } = await import("../src/lib/storeFile");
const { noteUsedSkills, usedSkills } = await import("../src/lib/skills/used");
const { localPrincipal } = await import("../src/lib/auth/principal");
const draftRoute = await import("../src/app/api/projects/[id]/template/draft/route");
const oneRoute = await import("../src/app/api/trash/[id]/route");
const binRoute = await import("../src/app/api/trash/route");
const templateRoute = await import("../src/app/api/projects/[id]/template/route");
const featuresRoute = await import("../src/app/api/projects/[id]/features/route");
const boardsRoute = await import("../src/app/api/boards/route");
const lanesRoute = await import("../src/app/api/columns/route");
const notesRoute = await import("../src/app/api/projects/[id]/notes/route");
const docsRoute = await import("../src/app/api/projects/[id]/docs/route");

after(() => { mock.restoreAll(); resetStores(); rmSync(dir, { recursive: true, force: true }); });

const store = (await getStore()) as Whole, docs = await getDocStore(), objects = getObjectStore();
const DEVICE = "dev-laptop-01", AT = "2026-12-01T10:00:00.000Z";
const PAGE = { "sec-fetch-site": "same-origin", "content-type": "application/json", "x-phd-draft-owner": "local" };
await registerDevice({ id: DEVICE, name: "Work laptop" }, localPrincipal());
await docs.set(registry.USERS, "u_ann", { email: "ann@example.com", name: "Ann", role: "member", createdAt: AT });

const purge = async (entry: string) => (await oneRoute.DELETE(new Request(`http://localhost/api/trash/${entry}`, { method: "DELETE", headers: PAGE }), { params: Promise.resolve({ id: entry }) })).json();
const empty = async () => (await binRoute.DELETE(new Request("http://localhost/api/trash", { method: "DELETE", headers: PAGE }))).json();
const entryOf = async (projectId: string) => (await store.listTrash(500)).find((e) => e.entityId === projectId)!.id;
let n = 0;
const makeProject = () => { const name = `Shop ${++n}`; return store.createProject({ name, slug: name.toLowerCase().replace(" ", "-") }); };
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
/** Say that these entries were deleted then. */
async function deletedAt(at: string, ...entries: string[]) {
  const rows = (await store.rawRead("trash", 0, 10_000)).filter((r) => entries.includes(String(r.id)));
  await store.rawWrite("trash", rows.map((r) => ({ ...r, deleted_at: at })));
}
/** So many deleted notes, written at once: deleted one by one they take half a minute on the stand-in. */
const notesInBin = (count: number, at: string) => store.rawWrite("trash", Array.from({ length: count }, (_, i) =>
  ({ id: `bin-${++n}`, kind: "note", entity_id: `note-${n}`, project_id: null, label: `N${i}`, origin: null, snapshot: "{}", deleted_by: "you", deleted_at: at })));
/** So many files of the Drive that were replaced, each in an entry of its own. */
const driveInBin = (count: number, at: string) => store.rawWrite("trash", Array.from({ length: count }, () => {
  const node = `older-${++n}`, file = { id: node, parent_id: null, kind: "file", name: "notes.md", object_key: `drive/${node}`, content_type: "text/plain", size: 5, created_at: at, updated_at: at };
  return { id: `bin-${node}`, kind: "drive", entity_id: node, project_id: null, label: "notes.md", origin: "replaced by a newer file", snapshot: JSON.stringify({ drive_nodes: [file] }), deleted_by: "you", deleted_at: at };
}));
/** A session on the laptop, in which Claude loads a skill. */
const loadSkill = (sessionId: string, projectId: string, skill: string, offset = 0) => applySync({
  deviceId: DEVICE, sessionId, projectId, offset,
  chunk: JSON.stringify({ type: "assistant", timestamp: AT, message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Skill", input: { skill } }] } }) + "\n",
}, localPrincipal());

/** Put something of the project into every place that can hold it. */
async function fill(id: string) {
  const lane = (await store.getBoard((await store.listBoards(id))[0].id))!.columns[0].id;
  await store.createCard({ columnId: lane, title: `Card of ${id}` });
  await store.addLog({ projectId: id, actor: "you", action: "asked" });
  await store.addSopStep({ projectId: id, text: "run the tests" });
  await store.addMemory({ projectId: id, content: "a fact", author: "ai" });
  await store.addRoadmapItem({ projectId: id, title: "Later" });
  await store.createDoc({ projectId: id, title: "Page", content: "words", kind: "user" });
  await store.createNote({ projectId: id, title: "Note", content: "words" });
  await store.deleteNote((await store.createNote({ projectId: id, title: "Old note", content: "words" })).id);
  await store.setCheatsheet({ projectId: id, library: "serde", content: "words" });
  await store.rawWrite("project_icons", [{ id: `icon-${id}`, project_id: id, created_at: AT, updated_at: AT }]);
  await store.rawWrite("app_connections", [{ id: `link-${id}`, project_id: id, app_ref: "shop", connected_id: id, connected_app: "billing", created_at: AT, updated_at: AT }]);
  await store.rawWrite("project_group_members", [{ id: `member-${id}`, group_id: "g1", project_id: id, created_at: AT }]);
  await store.rawWrite("project_items", [{ id: `item-${id}`, ref: `task${id}`, project_id: id, kind: "task", title: "An old task", status: "open", created_at: AT, updated_at: AT }]);
  const asset = await store.upsertAsset({ projectId: id, folder: "docs", name: "plan.txt", key: `assets/${id}/docs/plan.txt`, contentType: "text/plain", size: 5 });
  await objects.put(asset.key, "bytes", "text/plain");
  // The row of this one went with an earlier entry of the Bin. Its bytes are still there.
  await objects.put(`assets/${id}/_app/shop/docs/old.txt`, "bytes", "text/plain");
  await objects.put(imageKey(id, "a".repeat(64)), "bytes", "image/png");
  for (const app of [null, "shop"]) {
    await saveTemplate(id, { before: "our rules" }, app);
    await saveFeatureDocs(id, { api: { purpose: "words" } } as never, app);
  }
  const saved = await draftRoute.PUT(new Request("http://localhost/draft", { method: "PUT", headers: PAGE, body: JSON.stringify({ text: "not sent yet", revision: null }) }), { params: Promise.resolve({ id }) });
  assert.equal(saved.status, 200);
  await docs.set(registry.projectFacets(id), "frappe", { apps: [{ name: "shop" }], projectId: id });
  for (const facet of ["appApis", "api.shop-main", "apiNews"]) await docs.set(registry.projectFacets(id), facet, { projectId: id });   // what an app offers (#card1670)
  // Two drafts from before a draft said which project it is for: another person's, and one for an app.
  await docs.set(registry.PROMPT_DRAFTS, draftKey("user", "u_ann", id, ""), { text: `Ann's words for ${id}`, revision: "r1" });
  await docs.set(registry.PROMPT_DRAFTS, draftKey("user", "u_ann", id, "shop"), { text: `Ann's words for ${id}`, revision: "r1" });
  await docs.set(registry.SHARES, `share-${id}`, { type: "project", targetId: id, email: "guest@example.com" });
  await docs.set(registry.SHARES, `docs-${id}`, { type: "docs", targetId: id, email: "guest@example.com" });
  await linkDevicePath(DEVICE, id, `/home/me/${id}`);
  await noteUsedSkills(id, ["field-notes"], AT);
  for (const part of [registry.gitSnapshots, registry.documentationReports, registry.documentationRemoved]) await docs.set(part(id), DEVICE, { projectId: id });
  await loadSkill(`44444444-4444-4444-8444-${String(++n).padStart(12, "0")}`, id, "field-notes");
  await saveAttachment({ bytes: Buffer.from(`GIF89a ${id}`), ext: "gif", name: "pasted", uploadedBy: "you", projectId: id });
}

const collections = Object.values(registry).flatMap((v): [string, ((id: string) => string) | null][] =>
  typeof v === "string" ? [[v, null]] : typeof v === "function" ? [[(v as (id: string) => string)("x").split("/")[0], v as (id: string) => string]] : []);

/** What every place holds of these ids, by the name of the place. */
async function heldBy(ids: string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const look = (place: string, name: string, text: string) => { if (ids.some((id) => (name + " " + text).includes(id))) found.set(place, [...(found.get(place) ?? []), name].sort()); };
  for (const table of TABLES) for (const r of await store.rawRead(table, 0, 10_000)) look(table, String(r.id), JSON.stringify(r));
  for (const [name, part] of collections) {
    if (name === registry.LIVE) continue;   // news for open pages, gone in minutes. Only Firestore keeps it in a collection
    for (const coll of part ? ids.map((id) => part(id)) : [name]) for (const d of await docs.query(coll, { limit: 10_000 })) look(name, `${coll}/${d.id}`, JSON.stringify(d));
  }
  for (const { prefix } of BUCKET_LAYOUT) for (const o of await objects.list(prefix, 10_000)) look(prefix, o.key, "");
  return found;
}

test("every table, collection and folder says what happens to it when a project is deleted for good", () => {
  const same = (listed: object, stored: Iterable<string>, what: string) =>
    assert.deepEqual(Object.keys(listed).sort(), [...stored].sort(), `${what}: a new one gets its line in src/lib/bin.ts, and the line of one that is gone goes`);
  same(TABLE_FATE, TABLES, "tables");
  same(COLLECTION_FATE, new Set(collections.map(([name]) => name)), "collections");
  same(FOLDER_FATE, BUCKET_LAYOUT.map((f) => f.prefix), "folders of the file store");
  for (const [place, fate] of [TABLE_FATE, COLLECTION_FATE, FOLDER_FATE].flatMap((f) => Object.entries(f))) {
    if (typeof fate === "string") assert.ok(fate.length > 10, `${place}: say why it stays`);
  }
});

test("a project deleted for good leaves nothing behind, and its neighbour loses nothing", async () => {
  const gone = (await makeProject()).id;
  await fill(gone);
  // The neighbour's id begins with the whole id of the one that goes, so a folder read by its start would take both.
  const near = `${gone}2`, row = (await store.rawRead("projects", 0, 100)).find((r) => r.id === gone)!;
  await store.rawWrite("projects", [{ ...row, id: near, ref: "proj900", name: "Neighbour", slug: "neighbour" }]);
  await store.createBoard({ projectId: near, title: "Neighbour board" });
  await store.createColumn({ boardId: (await store.listBoards(near))[0].id, title: "To do" });
  await fill(near);
  const neighbour = await heldBy([near]);

  await store.deleteProject(gone);
  const [entry] = (await store.rawRead("trash", 0, 100)).filter((r) => r.entity_id === gone);
  const snapshot = JSON.parse(String(entry.snapshot)) as Record<string, Row[]>;
  const outside = new Set(["project_items", "project_group_members", "trash"]);
  for (const [table, fate] of Object.entries(TABLE_FATE)) if (fate === true && !outside.has(table)) assert.ok(snapshot[table]?.length, `${table}: this test puts nothing in it`);
  // Every id of the project's rows. The neighbour's ids begin the same way, so what is left is compared without them.
  const mine = [gone, ...Object.values(snapshot).flat().map((r) => String(r.id))];
  const own = async () => {
    const held = await heldBy(mine);
    for (const [place, names] of neighbour) held.set(place, (held.get(place) ?? []).filter((name) => !names.includes(name)));
    return [...held].filter(([, names]) => names.length).map(([place]) => place).sort();
  };
  const before = await own();
  for (const [place, fate] of [COLLECTION_FATE, FOLDER_FATE].flatMap((f) => Object.entries(f))) {
    if (typeof fate === "function" && place !== "devices") assert.ok(before.includes(place), `${place}: this test puts nothing in it`);
  }
  assert.ok((await getDevice(DEVICE))!.paths[gone], "the laptop's folder of the project");
  assert.ok(before.includes("project_items"));

  const { ok, objectsRemoved } = await purge(String(entry.id));
  assert.equal(ok, true);
  assert.equal(objectsRemoved, 7, "two files in assets/, one picture, two templates, two feature notes");
  assert.deepEqual(await own(), ["attachments", "claudeSessions"], "what stays has its reason in lib/bin.ts");
  assert.deepEqual(Object.keys((await getDevice(DEVICE))!.paths), [near]);
  const drafts = (await docs.query<{ text: string }>(registry.PROMPT_DRAFTS)).map((d) => d.text).sort();
  assert.deepEqual(drafts, [`Ann's words for ${near}`, `Ann's words for ${near}`, "not sent yet"], "only the neighbour's drafts are left");
  assert.deepEqual(await heldBy([near]), neighbour);
});

test("a session that goes on after its project was deleted for good makes no new list of used skills", async () => {
  const p = await makeProject(), session = "33333333-3333-4333-8333-333333333333";
  const first = await loadSkill(session, p.id, "field-notes");
  assert.ok(first.ok);
  await store.deleteProject(p.id);
  await purge(await entryOf(p.id));
  const again = await loadSkill(session, p.id, "nextjs", first.byteCount);
  assert.ok(again.ok, "the transcript is still stored");
  assert.deepEqual(await usedSkills(p.id), { skills: [], removed: [] });
  assert.deepEqual(await docs.query(registry.projectFacets(p.id)), []);
});

test("an open page that saves for a project in the Bin, or for one that is gone, leaves nothing behind either", async () => {
  const p = await makeProject(), ctx = { params: Promise.resolve({ id: p.id }) };
  await store.deleteProject(p.id);
  const board = await store.createBoard({ projectId: p.id, title: "Late board" });
  const lane = await store.createColumn({ boardId: board.id, title: "Late lane" });
  const card = await store.createCard({ columnId: lane.id, title: "Late card" });
  const link = { app_ref: "shop", connected_id: p.id, connected_app: "", created_at: AT, updated_at: AT };
  await store.rawWrite("app_connections", [{ ...link, id: "late-link", project_id: "another" }, { ...link, id: "late-self", project_id: p.id }]);
  await store.rawWrite("project_group_members", [{ id: "late-member", group_id: "g1", project_id: p.id, created_at: AT }]);
  // One that the page deleted again has an entry of its own, and nothing could ever be restored from it.
  const again = await store.createBoard({ projectId: p.id, title: "Deleted again" });
  await store.deleteBoard(again.id);
  await purge(await entryOf(p.id));
  assert.deepEqual([...(await heldBy([p.id, board.id, lane.id, card.id, again.id])).keys()], []);

  const put = (route: { PUT: (req: Request, c: typeof ctx) => Promise<Response> }, body: object) => route.PUT(new Request("http://localhost/api", { method: "PUT", headers: PAGE, body: JSON.stringify(body) }), ctx);
  assert.equal((await put(templateRoute, { before: "our rules" })).status, 404);
  assert.equal((await put(featuresRoute, { docs: { api: { purpose: "words" } } })).status, 404);
  assert.deepEqual([...(await heldBy([p.id])).keys()], []);
});

test("no address stores anything for a project that was deleted for good", async () => {
  const there = await makeProject(), { id: picture } = await store.upsertAsset({ projectId: there.id, folder: "icons", name: "logo.png", key: "logo", contentType: "image/png", size: 1 });
  // What to send to each address under a project, and what it answers for one that is there and for one that is gone.
  const saves: Record<string, [body: object | string, there: number, gone: number]> = {
    "PATCH ": [{ name: "Late" }, 200, 404],
    "POST assets?name=late.txt": ["late", 201, 404],
    "POST cheatsheets": [{ library: "serde", content: "late" }, 201, 404],
    "POST connections": [{ app: "shop", connectedId: "another" }, 400, 404],   // only for a Frappe bench
    "POST docs": [{ title: "Late", content: "late" }, 201, 404],
    "POST docs/sync": [{ deviceId: DEVICE }, 403, 403],   // only from a computer that is linked to it
    "PUT docs/sync": [{ deviceId: DEVICE }, 403, 403],
    "PUT app-api": [{ data: { app: "shop", functions: [], docTypes: [] } }, 200, 404],
    "PUT facets/[name]": [{ data: { apps: [] } }, 200, 404],
    "PUT features": [{ docs: { api: { purpose: "late" } } }, 200, 404],
    "POST folders": [{ path: "late" }, 201, 404],
    "POST git": [{ action: "late" }, 400, 404],
    "PUT git/account": [{ app: null, repoUrl: "https://github.com/demo-work/late", forgeCredentialId: null }, 200, 404],
    "PUT git/snapshot": [{ deviceId: DEVICE, repos: [] }, 200, 404],
    "POST icons": [{ scope: "module", key: "late", assetId: picture }, 201, 404],
    "PUT index": [{ index: { dirTree: { name: "late", children: [] } } }, 200, 404],
    "POST log": [{ action: "late" }, 201, 404],
    "POST logo": [{ assetId: picture }, 200, 404],
    "POST memory": [{ content: "late" }, 201, 404],
    "POST notes": [{ title: "Late" }, 201, 404],
    "POST palette": [{ palette: [] }, 200, 404],
    "POST roadmap": [{ title: "Late" }, 201, 404],
    "POST skills": [{ name: "nextjs", shown: true }, 200, 404],
    "POST sop": [{ text: "late" }, 201, 404],
    "PUT template": [{ before: "late" }, 200, 404],
    "PUT template/draft": [{ text: "late", revision: null }, 200, 404],
  };
  const folder = new URL("../src/app/api/projects/[id]/", import.meta.url), handlers = new Map<string, (req: Request, ctx: object) => Promise<Response>>();
  for (const file of (readdirSync(folder, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts"))) {
    const route = await import(new URL(file, folder).href);
    for (const method of ["POST", "PUT", "PATCH"]) if (route[method]) handlers.set(`${method} ${file.replace(/\/?route\.ts$/, "")}`, route[method]);
  }
  const address = (save: string) => save.split("?")[0];
  assert.deepEqual(Object.keys(saves).map(address).sort(), [...handlers.keys()].sort(), "a new address gets its line here");
  const send = (save: string, id: string) => {
    const [method, path] = save.split(" "), body = saves[save][0];
    return handlers.get(address(save))!(new Request(`http://localhost/api/projects/${id}/${path}`, { method, headers: PAGE, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id, name: "frappe" }) });
  };
  const board = (projectId: string) => boardsRoute.POST(new Request("http://localhost/api/boards", { method: "POST", headers: PAGE, body: JSON.stringify({ title: "Late", projectId }) }));

  const lane = (boardId: string) => lanesRoute.POST(new Request("http://localhost/api/columns", { method: "POST", headers: PAGE, body: JSON.stringify({ title: "Late", boardId }) }));

  for (const save of Object.keys(saves)) assert.equal((await send(save, there.id)).status, saves[save][1], save);
  assert.deepEqual([(await board(there.id)).status, (await lane((await store.listBoards(there.id))[0].id)).status], [201, 201]);

  const gone = await makeProject(), boardOfGone = (await store.listBoards(gone.id))[0].id;
  await store.deleteProject(gone.id);
  assert.equal((await send("POST memory", gone.id)).status, 201, "in the Bin: the project can come back");
  await purge(await entryOf(gone.id));
  for (const save of Object.keys(saves)) assert.equal((await send(save, gone.id)).status, saves[save][2], save);
  assert.deepEqual([(await lane(boardOfGone)).status, (await store.rawRead("board_columns", 0, 10_000)).filter((r) => r.board_id === boardOfGone)], [404, []], "a lane names its board only, so nothing would look for it");
  const refused = await board(gone.id);
  assert.deepEqual([refused.status, await refused.json()], [404, { error: "This project was deleted for good, so this was not saved. Copy what you still need from this page." }]);
  assert.deepEqual([...(await heldBy([gone.id])).keys()], []);
});

test("nothing is removed for a project that is there, or that another entry can still bring back", async () => {
  const p = await makeProject();
  await noteUsedSkills(p.id, ["field-notes"], AT);
  await objects.put(`assets/${p.id}/docs/a.txt`, "bytes", "text/plain");
  await saveTemplate(p.id, { before: "our rules" });
  const there = await heldBy([p.id]);
  // An entry of a project that exists: the workspace was imported again, for example.
  const snapshot = JSON.stringify({ project_assets: [{ id: "a1", project_id: p.id, object_key: `assets/${p.id}/docs/a.txt` }] });
  const entry = (id: string) => ({ id, kind: "project", entity_id: p.id, project_id: null, label: "Shop", origin: null, snapshot, deleted_by: "you", deleted_at: AT });
  await store.rawWrite("trash", [entry("double-1")]);
  await purge("double-1");
  assert.deepEqual(await heldBy([p.id]), there);

  await store.deleteProject(p.id);
  await store.rawWrite("trash", [entry("double-2")]);
  await purge("double-2");
  assert.deepEqual((await usedSkills(p.id)).skills.map((s) => s.name), ["field-notes"], "the project is still in the Bin");
  assert.ok(await objects.get(`assets/${p.id}/docs/a.txt`));
  await purge(await entryOf(p.id));
  assert.deepEqual([...(await heldBy([p.id])).keys()], []);
});

test("a restore during a deletion for good brings back all of the project, or nothing", async () => {
  const { RowStore } = await import("../src/lib/store/rowStore");
  const { id } = await makeProject();
  await saveTemplate(id, { before: "our rules" });
  await store.deleteProject(id);
  const entry = await entryOf(id);
  // The restore has read the entry and goes on to write. The other person's click is carried out in between.
  const internals = RowStore.prototype as unknown as { restoredItemOps(...rest: unknown[]): Promise<unknown> }, real = internals.restoredItemOps;
  const between = mock.method(internals, "restoredItemOps", async function (this: unknown, ...rest: unknown[]) { await purge(entry); return real.apply(this, rest); });
  const answer = await oneRoute.POST(new Request(`http://localhost/api/trash/${entry}`, { method: "POST", headers: PAGE }), { params: Promise.resolve({ id: entry }) });
  between.mock.restore();
  assert.equal(answer.status, 409);
  assert.match((await answer.json()).error, /no longer in the bin/i);
  assert.deepEqual([...(await heldBy([id])).keys()], []);
});

test("one place that fails stops neither the other places nor the other projects, and the next night finishes it", async () => {
  const [a, b] = [await makeProject(), await makeProject()];
  for (const p of [a, b]) { await saveFeatureDocs(p.id, { api: { purpose: "words" } } as never); await saveTemplate(p.id, { before: "our rules" }); await noteUsedSkills(p.id, ["field-notes"], AT); }
  await store.deleteProject(a.id);
  await store.deleteProject(b.id);
  const { FsObjectStore } = await import("../src/lib/store/fsObjects");
  const list = FsObjectStore.prototype.list;
  const broken = mock.method(FsObjectStore.prototype, "list", async function (this: InstanceType<typeof FsObjectStore>, prefix: string, limit?: number) {
    if (prefix.startsWith(`feature-docs/${a.id}`)) throw new Error("the file store did not answer");
    return list.call(this, prefix, limit);
  });
  const quiet = mock.method(console, "error", () => {});
  assert.equal((await empty()).ok, true);
  broken.mock.restore();
  assert.deepEqual([...(await heldBy([a.id])).keys()].sort(), ["feature-docs/", "settings"], "a note says that this purge is not finished");
  assert.deepEqual([...(await heldBy([b.id])).keys()], []);
  await cleanBin(0);
  assert.deepEqual([...(await heldBy([a.id])).keys()], []);
  assert.equal(quiet.mock.callCount(), 1, "and the log named the place");
  quiet.mock.restore();
});

test("a file that stays although the store reports no error is found, and the next night tries again", async () => {
  const { id } = await makeProject();
  await saveTemplate(id, { before: "our rules" });
  await store.deleteProject(id);
  // The folder store says nothing when the disk does not let a file go.
  const { FsObjectStore } = await import("../src/lib/store/fsObjects");
  const held = mock.method(FsObjectStore.prototype, "delete", async () => {}), quiet = mock.method(console, "error", () => {});
  await purge(await entryOf(id));
  const night = await cleanBin(0);
  held.mock.restore();
  quiet.mock.restore();
  assert.equal(night.error, "Files of something that was deleted for good are still in the file storage.", "a night that cannot either says so (#card1921)");
  assert.deepEqual([...(await heldBy([id])).keys()].sort(), ["prompt-templates/", "settings"], "a note says that this purge is not finished");
  assert.equal((await cleanBin(0)).error, undefined);
  assert.deepEqual([...(await heldBy([id])).keys()], []);
});

test("a server that stops as soon as the entries are out of the Bin: the next night removes the rest", async () => {
  await empty();
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const { id } = await makeProject();
    await noteUsedSkills(id, ["field-notes"], AT);
    await saveTemplate(id, { before: "our rules" });
    await store.deleteProject(id);
    ids.push(id);
  }
  // Nothing after the purge itself is carried out: the files, the notes and the projects are all still to do.
  const { RowStore } = await import("../src/lib/store/rowStore");
  const purges = RowStore.prototype.emptyTrash;
  let gone = () => {};
  const out = new Promise<void>((done) => { gone = done; });
  const stopped = mock.method(RowStore.prototype, "emptyTrash", async function (this: InstanceType<typeof RowStore>, ...rest: Parameters<typeof purges>) {
    await purges.apply(this, rest);
    gone();
    return new Promise<never>(() => {});
  });
  void empty();
  await out;
  stopped.mock.restore();
  assert.deepEqual(await store.listTrash(), []);
  await cleanBin(0);
  assert.deepEqual([...(await heldBy(ids)).keys()], []);
});

test("a purge that breaks off after the entries are out of the Bin: the next night removes the files, and no others (#card1581)", async () => {
  await empty();
  const { RowStore } = await import("../src/lib/store/rowStore");
  const save = async (name: string) => { const key = `drive/cut-${++n}`; await objects.put(key, "bytes", "text/plain"); return store.upsertDriveFile({ parentId: null, name, key, contentType: "text/plain", size: 5 }); };
  const left = async () => (await objects.list("drive/cut-")).length;
  const cut = async (purge: () => Promise<unknown>) => {
    const broken = mock.method(RowStore.prototype, "unreferenced", async () => { throw new Error("the database did not answer"); }), quiet = mock.method(console, "error", () => {});
    await purge().catch(() => {});
    broken.mock.restore(); quiet.mock.restore();
    assert.ok(quiet.mock.callCount() > 0 || purge !== night, "the log says so");
  };
  const night = () => cleanBin(30);
  for (let i = 0; i < 3; i++) await store.deleteDriveNode((await save(`cut ${i}.txt`)).id);
  const live = await save("stays.txt");
  await deletedAt(daysAgo(40), ...(await store.listTrash()).map((e) => e.id));
  await cut(night);
  assert.deepEqual([await store.listTrash(), await left()], [[], 4], "the entries are gone, and the files are still there");
  assert.deepEqual([await cleanBin(0), await left()], [{ purged: 0, objects: 3 }, 1]);
  // The same for one entry that a person deletes. Its file has come back under another row by the next night, for example with an imported workspace.
  await store.deleteDriveNode(live.id);
  const [entry] = await store.listTrash(), row = JSON.parse(String((await store.rawRead("trash", 0, 10))[0].snapshot)).drive_nodes[0] as Row;
  await cut(() => purge(entry.id));
  await store.rawWrite("drive_nodes", [row]);
  assert.deepEqual([await cleanBin(0), await left()], [{ purged: 0, objects: 0 }, 1], "a file that a row names stays");
  assert.deepEqual(await docs.query(registry.SETTINGS, { where: [["unfinishedPurge", ">", ""]] }), [], "and nothing is left to do");
  await store.deleteDriveNode(live.id);
  await empty();
});

test("a file that another entry can still bring back keeps its bytes, whichever of them is deleted for good first", async () => {
  await empty();
  const make = async () => {
    const folder = await store.createDriveFolder({ parentId: null, name: `Plans ${++n}` }), key = `drive/twice-${n}`;
    await objects.put(key, "bytes", "text/plain");
    const file = await store.upsertDriveFile({ parentId: folder.id, name: "plan.txt", key, contentType: "text/plain", size: 5 });
    await store.deleteDriveNode(folder.id);
    const [first] = await store.listTrash(1), kept = (await store.rawRead("trash", 0, 100)).filter((r) => r.id === first.id);
    // A restore that breaks off leaves its entry beside what came back, with the mark that it had begun.
    await store.restoreTrash(first.id);
    await store.rawWrite("trash", kept.map((r) => ({ ...r, restoring: AT })));
    await store.deleteDriveNode(file.id);
    return { key, folder: folder.id, entries: [first.id, (await store.listTrash(2)).find((e) => e.id !== first.id)!.id] };
  };
  for (const order of [[0, 1], [1, 0]]) {
    const { key, folder, entries } = await make();
    await purge(entries[order[0]]);
    assert.ok(await objects.get(key), "the other entry can still bring it back");
    await purge(entries[order[1]]);
    assert.equal(await objects.get(key), null);
    await store.deleteDriveNode(folder);
    await empty();
  }
});

test("removing one entry reads a few rows, however full the Bin is", async () => {
  await empty();
  const p = await makeProject();
  await notesInBin(300, daysAgo(1));
  const asset = async (projectId: string, name: string) => {
    const a = await store.upsertAsset({ projectId, folder: "docs", name, key: `assets/${projectId}/docs/${name}`, contentType: "text/plain", size: 5 });
    await objects.put(a.key, "bytes", "text/plain");
    await store.deleteAsset(a.id);
    return (await store.listTrash(1))[0].id;
  };
  const note = (await store.listTrash(1))[0].id;
  const file = await asset(p.id, "a.txt");
  await store.deleteProject(p.id);
  const cost: Record<string, number> = {};
  cost.note = await reads(() => purge(note));
  const project = await entryOf(p.id);
  cost.project = await reads(() => purge(project));
  assert.equal((await store.listTrash(500)).some((e) => e.id === file), false, "an entry inside a project goes into the project's");
  await driveInBin(300, daysAgo(1));
  const drive = await store.upsertDriveFile({ key: "drive/a.txt", parentId: null, name: "a.txt", contentType: "text/plain", size: 5 });
  await objects.put(drive.objectKey!, "bytes", "text/plain");
  await store.deleteDriveNode(drive.id);
  const [driveEntry] = await store.listTrash(1);
  cost.drive = await reads(() => purge(driveEntry.id));
  assert.equal(await objects.get(drive.objectKey!), null);
  // An upload into a folder that is gone stores nothing, and takes its bytes away again.
  cost.refused = await reads(() => assert.rejects(storeFile("drive/late", "bytes", "text/plain", () => store.upsertDriveFile({ key: "drive/late", parentId: "gone", name: "late.txt", contentType: "text/plain", size: 5 })), /FOREIGN KEY/));
  assert.equal(await objects.get("drive/late"), null);
  assert.ok(cost.note <= 5 && cost.drive <= 8 && cost.refused <= 3 && cost.project <= 40, JSON.stringify(cost));
});

test("a restore that broke off leaves its entry, and the bytes that the entry names stay, however deep in the folder they were (#card1581)", async () => {
  const outer = await store.createDriveFolder({ parentId: null, name: "Outer" }), inner = await store.createDriveFolder({ parentId: outer.id, name: "Inner" });
  const file = await store.upsertDriveFile({ key: "drive/deep", parentId: inner.id, name: "deep.txt", contentType: "text/plain", size: 5 });
  await objects.put("drive/deep", "bytes", "text/plain");
  await store.deleteDriveNode(outer.id);
  const left = (await store.rawRead("trash", 0, 10_000)).find((r) => r.entity_id === outer.id)!;
  await store.restoreTrash(String(left.id));
  await store.rawWrite("trash", [{ ...left, restoring: AT }]);              // the last step, which takes the entry away, did not happen
  await store.deleteDriveNode(file.id);
  await purge((await store.listTrash(500)).find((e) => e.entityId === file.id)!.id);
  assert.notEqual(await objects.get("drive/deep"), null);
  await purge(String(left.id));
  assert.equal(await objects.get("drive/deep"), null, "nothing names them any more");
});

test("the files of a folder that comes back while its entry is deleted for good wait for the night, and then only those go that no row names (#card1664)", async () => {
  await empty();
  const folder = await store.createDriveFolder({ parentId: null, name: "Many" }), names = ["kept", "lost"];
  for (const name of names) {
    await store.upsertDriveFile({ key: `drive/${name}-1`, parentId: folder.id, name: `${name}.txt`, contentType: "text/plain", size: 5 });
    await objects.put(`drive/${name}-1`, "bytes", "text/plain");
  }
  const there = () => Promise.all(names.map(async (name) => !!(await objects.get(`drive/${name}-1`))));
  await store.deleteDriveNode(folder.id);
  const [entry] = await store.listTrash(), rows = JSON.parse(String((await store.rawRead("trash", 0, 10))[0].snapshot)).drive_nodes as Row[];
  // The purge has read the entry. Before it is deleted, the first rows of a restore are stored. Then the server stops, so the last file never comes.
  const { d } = store as unknown as { d: { write(ops: unknown[]): Promise<void> } }, write = d.write.bind(d);
  const between = mock.method(d, "write", async (ops: unknown[]) => {
    between.mock.restore();
    await store.rawWrite("drive_nodes", rows.filter((r) => r.name !== "lost.txt"));
    return write(ops);
  });
  await purge(entry.id);
  assert.deepEqual([await there(), await store.listTrash()], [[true, true], []], "nobody can tell yet which rows are still to come");
  await cleanBin(0);
  assert.deepEqual(await there(), [true, false]);
  assert.deepEqual(await docs.query(registry.SETTINGS, { where: [["unfinishedPurge", ">", ""]] }), [], "and nothing is left to do");
  await store.deleteDriveNode(folder.id);
  await empty();
});

test("a restore that broke off is finished by the next one: what is missing comes back, and what is there stays as it is (#card1655)", async () => {
  await empty();
  const { id } = await makeProject(), board = (await store.listBoards(id))[0], lane = (await store.getBoard(board.id))!.columns[0];
  const cards = [];
  for (const title of ["first", "second", "third"]) cards.push(await store.createCard({ columnId: lane.id, title }));
  const name = (await store.getProjectInfo(id))!.name;
  await store.deleteProject(id);
  const left = (await store.rawRead("trash", 0, 10_000)).find((r) => r.entity_id === id)!;
  await store.restoreTrash(String(left.id));
  /** An entry as the first write of its restore leaves it. */
  const begun = (entry: Record<string, unknown>) => ({ ...entry, restoring: new Date().toISOString() });
  // On Firestore a large project comes back piece by piece. The server stopped after some of them.
  const rows = (store as unknown as { d: { write(ops: { op: "delete"; table: string; id: string }[]): Promise<void> } }).d;
  await rows.write([{ op: "delete", table: "cards", id: cards[1].id }]);
  await store.rawWrite("trash", [begun(left)]);
  await store.updateCard(cards[0].id, { title: "changed since" });
  const { POST } = oneRoute, again = () => POST(new Request(`http://localhost/api/trash/${left.id}`, { method: "POST", headers: PAGE }), { params: Promise.resolve({ id: String(left.id) }) });
  const answer = await again();
  assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
  assert.deepEqual((await store.getBoard(board.id))!.cards.filter((c) => c.columnId === lane.id).map((c) => c.title).sort(), ["changed since", "second", "third"]);
  assert.equal((await store.getProjectInfo(id))!.name, name);
  assert.equal((await store.listTrash(500)).some((e) => e.id === left.id), false, "and it leaves the Bin");
  assert.equal((await again()).status, 404);
  // A file keeps its name: the one in its place is the file itself.
  const file = await store.upsertDriveFile({ key: "drive/kept", parentId: null, name: "kept.txt", contentType: "text/plain", size: 5 });
  await store.deleteDriveNode(file.id);
  const entry = (await store.rawRead("trash", 0, 10_000)).find((r) => r.entity_id === file.id)!;
  await store.restoreTrash(String(entry.id));
  await store.rawWrite("trash", [begun(entry)]);
  const restored = await store.restoreTrash(String(entry.id));
  assert.deepEqual([restored?.as, (await store.getDriveNode(file.id))?.name], [undefined, "kept.txt"]);
  // Where it had to get another name or another place, the answer says so again.
  const folder = await store.createDriveFolder({ parentId: null, name: "Plans" }), inside = await store.upsertDriveFile({ key: "drive/inside", parentId: folder.id, name: "kept.txt", contentType: "text/plain", size: 5 });
  await store.deleteDriveNode(inside.id);
  await store.deleteDriveNode(folder.id);
  await purge((await store.listTrash(5)).find((e) => e.entityId === folder.id)!.id);
  const moved = (await store.rawRead("trash", 0, 10_000)).find((r) => r.entity_id === inside.id)!;
  const said = async () => { const r = await store.restoreTrash(String(moved.id)); return [r?.as, r?.atTop]; };
  assert.deepEqual(await said(), ["kept 2.txt", true]);
  await store.rawWrite("trash", [begun(moved)]);
  assert.deepEqual(await said(), ["kept 2.txt", true], "pressed again after it broke off");
  await store.deleteDriveNode(inside.id);
  await store.deleteDriveNode(file.id);
  await empty();
});

test("a page that was sent again under its old id is no restored one: the older words stay in the Bin (#card1655)", async () => {
  await empty();
  const { id } = await makeProject(), page = (content: string) => store.createDoc({ syncId: `page-${id}`, projectId: id, kind: "dev", title: "Setup", content, syncPath: "Setup.md" });
  await page("the older words");
  await store.deleteDoc(`page-${id}`);
  const older = (await store.listTrash(1))[0].id;
  await new Promise((r) => { setTimeout(r, 5); }); // the two saves lie a moment apart, as they do for a person
  await page("the newer words");
  await assert.rejects(store.restoreTrash(older), /newer/);
  assert.equal((await store.listTrash(5)).some((e) => e.id === older), true);
  assert.equal((await store.getDoc(`page-${id}`))?.content, "the newer words");
  await store.deleteDoc(`page-${id}`);
  await store.restoreTrash(older);
  assert.equal((await store.getDoc(`page-${id}`))?.content, "the older words", "with the newer one out of the way it comes back");
  await store.deleteProject(id);
  await empty();
});

test("a note that was sent again under its old id is no restored one either (#card1655)", async () => {
  await empty();
  const { id } = await makeProject(), chosen = `new-${"0123456789ab".repeat(2)}`;
  const send = async (content: string) => (await notesRoute.POST(new Request(`http://localhost/api/projects/${id}/notes`, { method: "POST", headers: PAGE, body: JSON.stringify({ id: chosen, title: "Prices", content }) }), { params: Promise.resolve({ id }) })).status;
  // The answer of the first save was lost. The note was deleted on another computer, and the page that still held it sent it again.
  assert.equal(await send("the older words"), 201);
  await store.deleteNote(chosen);
  const older = (await store.listTrash(1))[0].id;
  await new Promise((r) => { setTimeout(r, 5); });
  assert.equal(await send("the newer words"), 201);
  await assert.rejects(store.restoreTrash(older), /newer/);
  assert.equal((await store.listTrash(5)).some((e) => e.id === older), true, "the older words are still in the Bin");
  assert.equal((await store.findNote(chosen))?.content, "the newer words");
  await store.deleteProject(id);
  await empty();
});

test("a project comes back also when an open page sent one of its notes or pages again meanwhile (#card1655)", async () => {
  await empty();
  const { id } = await makeProject(), chosen = (letter: string) => `new-${letter.repeat(24)}`;
  const send = async (route: typeof notesRoute | typeof docsRoute, letter: string, content: string) =>
    (await route.POST(new Request(`http://localhost/api/projects/${id}/x`, { method: "POST", headers: PAGE, body: JSON.stringify({ id: chosen(letter), title: `Title ${letter}`, content }) }), { params: Promise.resolve({ id }) })).status;
  for (const [route, a, b] of [[notesRoute, "a", "b"], [docsRoute, "c", "d"]] as const) for (const letter of [a, b]) assert.equal(await send(route, letter, "the older words"), 201);
  await store.deleteProject(id);
  // The project in the Bin takes them, because it can come back. The page still had the id, as the answer to its first save was lost.
  for (const [route, a, b] of [[notesRoute, "a", "b"], [docsRoute, "c", "d"]] as const) { assert.equal(await send(route, a, "the older words"), 201); assert.equal(await send(route, b, "the newer words"), 201); }
  await store.restoreTrash(await entryOf(id));
  const shown = (rows: Array<{ id: string; title: string; content: string }>) => rows.map((r) => `${r.title}: ${r.content}${r.id.startsWith("new-") ? "" : " (another id)"}`).sort();
  assert.deepEqual(shown(await store.listNotes(id)), ["Title a: the older words", "Title b: the newer words", "Title b: the older words (another id)"]);
  assert.deepEqual(shown(await store.listDocs(id)), ["Title c: the older words", "Title d: the newer words", "Title d: the older words (another id)"]);
  await store.deleteProject(id);
  await empty();
});

test("a project comes back with one file for each name and one icon for each place, also when an open page stored one meanwhile (#card1664)", async () => {
  await empty();
  const { id } = await makeProject(), other = await makeProject();
  const file = (name: string, key: string, folder = "docs", app: string | null = null) => store.upsertAsset({ projectId: id, folder, name, key: `assets/${id}/${key}`, contentType: "text/plain", size: 1, appRef: app });
  const [plan, second, ofApp] = [await file("plan.txt", "older"), await file("plan-2.txt", "second"), await file("plan.txt", "of the app", "docs", "shop")];
  await file("list.txt", "list");
  await store.setIconConfig({ projectId: id, scope: "module", key: "api", assetId: plan.id });
  await store.setCheatsheet({ projectId: id, library: "git", content: "older" }); await store.setCheatsheet({ projectId: id, library: "npm", content: "kept" });
  await store.createFolder({ projectId: id, path: "photos" });
  await store.deleteProject(id);
  // The project in the Bin takes these, because it can come back.
  const newer = await file("plan.txt", "newer");
  await store.setIconConfig({ projectId: id, scope: "module", key: "api", assetId: newer.id });
  await store.setCheatsheet({ projectId: id, library: "git", content: "newer" });
  await store.createFolder({ projectId: id, path: "photos" });
  await store.upsertAsset({ projectId: other.id, folder: "docs", name: "list.txt", key: `assets/${other.id}/list`, contentType: "text/plain", size: 1 });
  await store.restoreTrash(await entryOf(id));
  const files = (await store.listAssets(id)).map((a) => `${a.folder}/${a.name}: ${a.key.split("/").pop()}`).sort();
  assert.deepEqual(files, ["docs/list.txt: list", "docs/plan-2.txt: second", "docs/plan-3.txt: older", "docs/plan.txt: newer"], "the newer one keeps the name, and the older one takes the next free one");
  assert.deepEqual(await Promise.all([plan, second, ofApp].map(async (a) => (await store.getAsset(a.id))?.name)), ["plan-3.txt", "plan-2.txt", "plan.txt"], "each keeps its id, and another app of a bench has names of its own");
  assert.deepEqual((await store.listIconConfig(id)).map((i) => [i.key, i.assetId]), [["api", newer.id]]);
  assert.deepEqual((await store.listCheatsheets(id)).map((c) => `${c.library}: ${c.content}`), ["git: newer", "npm: kept"]);
  assert.equal((await store.listFolders(id)).filter((f) => f.path === "photos").length, 1);
  for (const p of [id, other.id]) await store.deleteProject(p);
  await empty();
});

test("two people press Restore at the same moment: everything is back, and nobody is asked to remove it (#card1655)", async () => {
  await empty();
  const { id } = await makeProject(), board = (await store.listBoards(id))[0], lane = (await store.getBoard(board.id))!.columns[0];
  // More than one commit of Firestore holds.
  const at = new Date().toISOString(), cards = Array.from({ length: 700 }, (_, i) => ({ id: `both-${n}-${i}`, ref: `both${n}x${i}`, column_id: lane.id, title: `Card ${i}`, tags: "[]", position: i, kind: "task", created_at: at, updated_at: at }));
  await store.rawWrite("cards", cards);
  const note = await store.createNote({ projectId: id, title: "Prices", content: "x" });
  const folder = await store.createDriveFolder({ parentId: null, name: "Plans" });
  await store.upsertDriveFile({ key: "drive/both", parentId: folder.id, name: "a.txt", contentType: "text/plain", size: 1 });
  const press = (entry: string) => oneRoute.POST(new Request(`http://localhost/api/trash/${entry}`, { method: "POST", headers: PAGE }), { params: Promise.resolve({ id: entry }) });
  const things: Array<[string, () => Promise<unknown>, () => Promise<number>]> = [
    ["a note", () => store.deleteNote(note.id), async () => (await store.listNotes(id)).length],
    ["a folder", () => store.deleteDriveNode(folder.id), async () => (await store.listDrive(folder.id)).length],
    // From before a task was a card. It comes back as one, so there is no row with the id that the entry names.
    ["a task of an older release", () => store.rawWrite("trash", [{ id: `bin-item-${id}`, kind: "task", entity_id: `item-${id}`, project_id: id, label: "An old task", origin: null, deleted_by: "you", deleted_at: at,
      snapshot: JSON.stringify({ project_items: [{ id: `item-${id}`, project_id: id, kind: "task", title: "An old task", status: "open", created_at: at }] }) }]),
      async () => (await store.getBoard(board.id))!.cards.filter((c) => c.title === "An old task").length],
    ["a project", () => store.deleteProject(id), async () => (await store.getBoard(board.id))!.cards.length - 700],
  ];
  for (const [what, remove, there] of things) {
    await remove();
    const [entry] = await store.listTrash(1);
    const answers = await Promise.all([press(entry.id), press(entry.id), press(entry.id)]);
    const said = await Promise.all(answers.map(async (r) => `${r.status} ${((await r.json()) as { error?: string }).error ?? ""}`));
    assert.ok(said.some((a) => a.startsWith("200")), `${what}: ${said.join(" | ")}`);
    assert.ok(said.every((a) => a.startsWith("200") || /no longer in the Bin/i.test(a)), `${what}: ${said.join(" | ")}`);
    assert.equal(await there(), 1, what);
    assert.deepEqual(await store.listTrash(5), [], what);
  }
  await store.deleteProject(id);
  await store.deleteDriveNode(folder.id);
  await empty();
});

test("a documentation picture deleted for good takes its file along, unless another page or entry has the same one", async () => {
  await empty();
  const p = await makeProject(), other = await makeProject();
  const picture = async (project: string, name: string, sha: string) => {
    await objects.put(imageKey(project, sha), "bytes", "image/png");
    return store.createDoc({ projectId: project, kind: "user", title: name, content: "", syncPath: `user documentation/screen shots/${name}`, imageHash: sha });
  };
  const bin = async (id: string) => { await store.deleteDoc(id); return (await store.listTrash(1))[0].id; };
  const one = "1".repeat(64), two = "2".repeat(64), there = async (sha: string, project = p.id) => !!(await objects.get(imageKey(project, sha)));
  await picture(other.id, "board.png", one);
  const board = await picture(p.id, "board.png", one), again = await picture(p.id, "again.png", one), files = await picture(p.id, "files.png", two);

  await purge(await bin(files.id));
  assert.equal(await there(two), false);
  await purge(await bin(board.id));
  assert.equal(await there(one), true, "another page shows the same picture");
  const second = await bin(again.id), third = await bin((await picture(p.id, "third.png", one)).id);
  await purge(second);
  assert.equal(await there(one), true, "an entry in the Bin can still bring it back");
  const cost = await reads(() => purge(third));
  assert.ok(cost <= 8, `${cost} reads`);
  assert.deepEqual([await there(one), await there(one, other.id)], [false, true], "the other project has a file of its own");
});

test("the nightly run starts at the oldest entry, and a night with nothing to do reads a handful of rows", async () => {
  await empty();
  const old = await makeProject();
  await noteUsedSkills(old.id, ["field-notes"], AT);
  await store.deleteProject(old.id);
  await deletedAt(daysAgo(40), await entryOf(old.id));
  await notesInBin(520, daysAgo(1));
  assert.deepEqual(await cleanBin(0), { purged: 0, objects: 0 }, "0 days: the Bin is only emptied by hand");
  assert.equal((await cleanBin(30)).purged, 1);
  assert.deepEqual([...(await heldBy([old.id])).keys()], []);
  const cost = await reads(() => cleanBin(30));
  assert.ok(cost <= 25, `${cost} reads`);
  assert.equal((await store.rawRead("trash", 0, 10_000)).length, 520);
});

test("an entry that cannot be removed does not hold up the older ones, and one night has an end", async () => {
  await empty();
  await notesInBin(530, daysAgo(40));
  const all = (await store.rawRead("trash", 0, 10_000)).map((r) => String(r.id));
  const { RowStore } = await import("../src/lib/store/rowStore");
  const real = RowStore.prototype.purgeTrash, stuck = new Set(all.slice(0, 30));
  const broken = mock.method(RowStore.prototype, "purgeTrash", function (this: InstanceType<typeof RowStore>, ids: string | string[]) {
    if ([ids].flat().some((id) => stuck.has(id))) throw new Error("the database did not answer");
    return real.call(this, ids);
  });
  const quiet = mock.method(console, "error", () => {});
  assert.equal((await cleanBin(30)).purged, 470, "500 entries were tried");
  broken.mock.restore();
  quiet.mock.restore();
  assert.equal((await cleanBin(30)).purged, 60, "the next night goes on");
  assert.deepEqual(await store.listTrash(), []);
});

test("many versions that were replaced go in one night without a look through the whole Bin for each (#card1581)", async () => {
  await empty();
  const versions = 41, save = async (n: number) => { const key = `drive/v${n}`; await objects.put(key, "bytes", "text/plain"); return store.upsertDriveFile({ parentId: null, name: "notes.md", key, contentType: "text/plain", size: 5 }); };
  let live = await save(0);
  for (let n = 1; n <= versions + 200; n++) live = await save(n);
  const entries = await store.listTrash(500, "oldest");
  await deletedAt(daysAgo(40), ...entries.slice(0, versions).map((e) => e.id));
  const cost = await reads(async () => assert.deepEqual(await cleanBin(30), { purged: versions, objects: versions }));
  assert.ok(cost <= 1200, `${cost} reads. An entry is two, and one by one they were all read ${versions} times`);
  assert.deepEqual([(await store.listTrash(500)).length, !!(await objects.get(live.objectKey!)), (await objects.list("drive/")).length], [200, true, 201]);
  // One that cannot go does not keep the others.
  const { RowStore } = await import("../src/lib/store/rowStore");
  const left = (await store.listTrash(500, "oldest")).slice(0, 5).map((e) => e.id), real = RowStore.prototype.purgeTrash;
  await deletedAt(daysAgo(40), ...left);
  const broken = mock.method(RowStore.prototype, "purgeTrash", function (this: InstanceType<typeof RowStore>, ids: string | string[]) {
    if ([ids].flat().includes(left[2])) throw new Error("the database did not answer");
    return real.call(this, ids);
  }), quiet = mock.method(console, "error", () => {});
  assert.deepEqual(await cleanBin(30), { purged: 4, objects: 4, error: "An entry of the Bin could not be deleted for good: the database did not answer" });
  broken.mock.restore(); quiet.mock.restore();
  await store.deleteDriveNode(live.id);
});
}
