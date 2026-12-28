/**
 * A script sends a list where a text belongs. The list was stored in some places and the page that shows the text did not open;
 * in others it became "a,b", or the server failed (#card1675). Every route that stores a text says now what is wrong, and stores nothing.
 * A text of only spaces is no text either: it made a memory entry, a page or a lane that looks empty (#card1720).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "phd-list-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** Method, route, a body that is accepted, and its fields that are texts. */
type Row = [method: "POST" | "PATCH" | "PUT", route: string, id: string, body: Record<string, unknown>, fields: string[]];
let rows: Row[] = [], project = "";

before(async () => {
  const store = await getStore();
  const p = await store.createProject({ name: "Atlas", slug: "atlas" }), phone = await store.createProject({ name: "Phone", slug: "phone" });
  await store.updateProject(p.id, { framework: "frappe" });
  project = p.id;
  const board = (await store.listBoards(p.id))[0].id, lane = (await store.listColumns(board))[0].id;
  const card = await store.createCard({ columnId: lane, title: "A card" }), group = await store.createGroup({ name: "Shop" });
  const link = await store.addAppConnection({ projectId: p.id, appRef: "till", connectedId: phone.id, role: null, note: null });
  const step = await store.addSopStep({ projectId: p.id, text: "Read first" });
  const note = await store.createNote({ projectId: p.id, title: "A note", content: "Words", format: "md" });
  const folder = await store.createDriveFolder({ parentId: null, name: "Plans", color: null, addedBy: "you" });
  rows = [
    ["POST", "projects/[id]/memory", p.id, { content: "A fact" }, ["content", "author", "app"]],
    ["POST", "projects/[id]/log", p.id, { action: "Did it" }, ["action", "actor", "sessionId"]],
    ["POST", "projects/[id]/roadmap", p.id, { title: "Later" }, ["title", "detail", "app"]],
    ["POST", "projects/[id]/sop", p.id, { text: "Test it" }, ["dirRef", "skillRef", "app"]],   // `text` has its own words: lateEdits.test.ts
    ["POST", "projects/[id]/docs", p.id, { title: "A page", content: "Words" }, ["title", "content", "app"]],
    ["POST", "projects/[id]/notes", p.id, { title: "Another", content: "Words" }, ["title", "content", "header", "footer", "app"]],
    ["POST", "projects/[id]/cheatsheets", p.id, { library: "react", content: "Words" }, ["library", "content", "version"]],
    ["PUT", "projects/[id]/template", p.id, { before: "Begin", after: "End" }, ["before", "after", "app"]],
    ["POST", "projects/[id]/connections", p.id, { app: "shop", connectedId: phone.id }, ["app", "connectedId", "connectedApp", "role", "note"]],
    ["PATCH", "projects/[id]", p.id, { name: "Atlas" }, ["name", "rootPath", "description", "repoUrl", "forgeCredentialId", "githubUrl", "gitlabUrl", "homepage", "setupGuide", "aiPhilosophy", "uiPhilosophy", "brandColor", "frappeApp", "benchPath", "groupId", "groupRole", "groupAppRef"]],
    ["POST", "projects", "", { name: "New one" }, ["name", "rootPath", "repoUrl", "forgeCredentialId", "description", "benchPath", "frappeApp"]],
    ["POST", "projects/[id]/folders", p.id, { path: "plans" }, ["path"]],
    ["POST", "projects/[id]/icons", p.id, { scope: "module", key: "shop", assetId: "a-picture" }, ["key", "assetId"]],
    ["POST", "projects/[id]/logo", p.id, { assetId: null }, ["assetId"]],
    ["PATCH", "sop/[id]", step.id, { text: "Read first" }, ["dirRef", "skillRef"]],
    ["PATCH", "connections/[id]", link.id, { role: "client" }, ["role", "note"]],
    ["POST", "groups", "", { name: "Product" }, ["name", "description"]],
    ["PATCH", "groups/[id]", group.id, { name: "Shop" }, ["name", "description"]],
    ["POST", "cards", "", { columnId: lane, title: "New" }, ["columnId", "boardId", "projectId", "lane", "title", "body", "app"]],
    ["PATCH", "cards/[id]", card.id, { title: "A card" }, ["title", "body", "app"]],
    ["PATCH", "cards/[id]", card.id, { toColumnId: lane, toPosition: 0 }, ["toColumnId", "note"]],
    ["POST", "cards/[id]/feedback", card.id, { note: "Please look" }, ["note", "toColumnId"]],
    ["PATCH", "notes/[id]", note.id, { title: "A note" }, ["title", "content", "header", "footer"]],
    ["POST", "boards", "", { title: "Board" }, ["title", "projectId"]],
    ["PATCH", "boards/[id]", board, { title: "Board" }, ["title"]],
    ["POST", "columns", "", { boardId: board, title: "Lane" }, ["boardId", "title", "color"]],
    ["PATCH", "columns/[id]", lane, { title: "Lane" }, ["title"]],
    ["POST", "abbreviations", "", { key: "api", value: "Interface" }, ["key", "value"]],
    ["POST", "drive/folder", "", { name: "More" }, ["name", "parentId", "color"]],
    ["PATCH", "drive/[id]", folder.id, { name: "Plans" }, ["name", "parentId", "color"]],
    ["POST", "drive/doc", "", { name: "one.md", content: "Words" }, ["name", "content", "parentId", "id"]],
    ["POST", "resources", "", { name: "Our server" }, ["name", "vendor"]],
  ];
});
after(async () => { await resetStores(); rmSync(dir, { recursive: true, force: true }); });

test("a list where a text belongs is refused and named, and nothing of it is stored", async () => {
  const wrong: string[] = [];
  for (const [method, route, id, body, fields] of rows) for (const field of fields) {
    const handler = ((await import(`../src/app/api/${route}/route`)) as Record<string, Handler>)[method];
    const req = new Request(`http://localhost:4300/api/${route.replace("[id]", id)}`, { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify({ ...body, [field]: field === "color" ? ["#ff0000"] : ["listed one", "listed two"] }) });
    const said = await handler(req, { params: Promise.resolve({ id }) }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 90)}`, (e: Error) => `threw ${e.message.slice(0, 70)}`);
    if (said !== `400 {"error":"${field} must be a text. Nothing was saved."}`) wrong.push(`${method} ${route} ${field}: ${said}`);
  }
  assert.deepEqual(wrong, []);
  const store = await getStore(), all = JSON.stringify([await store.listProjects(), await store.listMemory(project), await store.listLog(project), await store.listRoadmap(project), await store.listTrash()]);
  assert.doesNotMatch(all, /listed one/);
});

test("the same bodies without a list are accepted", async () => {
  for (const [method, route, id, body] of rows) {
    const handler = ((await import(`../src/app/api/${route}/route`)) as Record<string, Handler>)[method];
    const r = await handler(new Request(`http://localhost:4300/api/${route.replace("[id]", id)}`, { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    assert.ok(r.status < 300, `${method} ${route}: ${r.status} ${r.status < 300 ? "" : await r.text()}`);
  }
});

test("a route that takes a text out of a body looks whether it is one", () => {
  const otherwise = ["projects/[id]/index", "projects/[id]/palette", "roadmap/[id]"];   // cleaned word by word, or one of a fixed list
  const api = new URL("../src/app/api/", import.meta.url);
  const forgot = readdirSync(api, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith("route.ts")).filter((file) => {
    const code = readFileSync(new URL(file.split("/").map(encodeURIComponent).join("/"), api), "utf8");
    return /readJson<[^(]*: string\b/.test(code) && !/notText\(|typeof (b|body)\.\w+ [!=]== "string"/.test(code);
  }).map((file) => file.replace("/route.ts", "")).filter((route) => !otherwise.includes(route));
  assert.deepEqual(forgot, [], "use notText (lib/api.ts), and give the route a line above");
});

test("a project keeps its name and a card its title, and null for the app of a card is the bench itself", async () => {
  const store = await getStore(), card = rows.find((r) => r[1] === "cards/[id]")![2];
  const edit = async (route: string, id: string, body: Record<string, unknown>) => {
    const { PATCH } = (await import(`../src/app/api/${route}/route`)) as Record<string, Handler>;
    const r = await PATCH(new Request(`http://localhost:4300/api/${route.replace("[id]", id)}`, { method: "PATCH", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    return [r.status, ((await r.json()) as { error?: string }).error];
  };
  for (const nothing of [null, "", "  "]) {
    assert.deepEqual(await edit("projects/[id]", project, { name: nothing, description: "Not stored" }), [400, "name cannot be empty"]);
    assert.deepEqual(await edit("cards/[id]", card, { title: nothing, body: "Not stored" }), [400, "title cannot be empty"]);
  }
  const kept = await store.getProject(project);
  assert.deepEqual([kept?.name, kept?.description, (await store.getCard(card))?.title], ["Atlas", null, "A card"]);
  await store.updateCard(card, { appRef: "shop" });
  assert.deepEqual(await edit("cards/[id]", card, { app: null }), [200, undefined]);
  assert.equal((await store.getCard(card))?.appRef, null);
});

test("where an empty text is refused, one of only spaces is not taken", async () => {
  const doc = await (await getStore()).createDoc({ projectId: project, kind: "dev", title: "A page", content: "Words" }), said: Record<string, string[]> = {};
  for (const [method, route, id, body, fields] of [...rows, ["PATCH", "docs/[id]", doc.id, { title: "A page" }, ["title"]] as Row]) for (const field of fields) {
    const handler = ((await import(`../src/app/api/${route}/route`)) as Record<string, Handler>)[method];
    said[`${route} ${field}`] = await Promise.all(["", " \n\t "].map(async (text) => {
      const req = new Request(`http://localhost:4300/api/${route.replace("[id]", id)}`, { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify({ ...body, [field]: text }) });
      const r = await handler(req, { params: Promise.resolve({ id }) });
      return r.ok ? "taken" : `${r.status} ${((await r.json()) as { error: string }).error}`;
    }));
  }
  assert.deepEqual(Object.entries(said).filter(([, [none, spaces]]) => none !== "taken" && spaces === "taken"), []);
  for (const [one, words] of Object.entries({ "projects/[id]/memory content": "content is required", "projects/[id]/log action": "action is required", "projects/[id]/roadmap title": "title is required", "projects/[id]/docs title": "title is required",
    "docs/[id] title": "title cannot be empty", "boards title": "title is required", "columns title": "boardId and title are required", "columns/[id] title": "title is required" })) assert.deepEqual(said[one], [`400 ${words}`, `400 ${words}`], one);
});

test("a name of only spaces counts as left out, like an empty one", async () => {
  const send = async (method: "POST" | "PATCH", route: string, body: Record<string, unknown>) => {
    const handler = ((await import(`../src/app/api/${route}/route`)) as Record<string, Handler>)[method];
    const r = await handler(new Request(`http://localhost:4300/api/${route.replace("[id]", project)}`, { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: project }) });
    return (await r.json()) as Record<string, unknown>;
  };
  for (const none of ["", " \n\t "]) {
    assert.equal((await send("POST", "projects/[id]/log", { action: "Did it", actor: none })).actor, "ai", JSON.stringify(none));
    assert.equal((await send("POST", "projects/[id]/memory", { content: "A fact", author: none })).author, "you", JSON.stringify(none));
  }
  // A project that is in no product, and not in one without a name. The same for every other text that a project can be without.
  const store = await getStore(), without = rows.find((r) => r[1] === "projects/[id]" && r[0] === "PATCH")![4].filter((k) => k !== "name");
  await store.updateProject(project, { groupId: rows.find((r) => r[1] === "groups/[id]")![2] });
  for (const field of without) assert.equal((await send("PATCH", "projects/[id]", { [field]: " \n\t " }))[field] ?? null, null, field);
  assert.equal((await store.getProject(project))?.groupId, null);
});
