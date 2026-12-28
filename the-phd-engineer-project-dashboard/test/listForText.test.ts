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

const { send, textRoutes } = await import("./textRoutes");
type Row = import("./textRoutes").TextRoute;
let rows: Row[] = [], project = "";

before(async () => { ({ rows, project } = await textRoutes(await getStore())); });
after(async () => { await resetStores(); rmSync(dir, { recursive: true, force: true }); });

test("a list where a text belongs is refused and named, and nothing of it is stored", async () => {
  const wrong: string[] = [];
  for (const [method, route, id, body, fields] of rows) for (const field of fields) {
    const said = await send(method, route, id, { ...body, [field]: field === "color" ? ["#ff0000"] : ["listed one", "listed two"] }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 90)}`, (e: Error) => `threw ${e.message.slice(0, 70)}`);
    if (said !== `400 {"error":"${field} must be a text. Nothing was saved."}`) wrong.push(`${method} ${route} ${field}: ${said}`);
  }
  assert.deepEqual(wrong, []);
  const store = await getStore(), all = JSON.stringify([await store.listProjects(), await store.listMemory(project), await store.listLog(project), await store.listRoadmap(project), await store.listTrash()]);
  assert.doesNotMatch(all, /listed one/);
});

test("the same bodies without a list are accepted", async () => {
  for (const [method, route, id, body] of rows) {
    const r = await send(method, route, id, body);
    assert.ok(r.status < 300, `${method} ${route}: ${r.status} ${r.status < 300 ? "" : await r.text()}`);
  }
});

test("a route that takes a text out of a body looks whether it is one", () => {
  const otherwise = ["projects/[id]/index", "projects/[id]/palette", "roadmap/[id]"];   // cleaned word by word, or one of a fixed list
  const api = new URL("../src/app/api/", import.meta.url);
  const forgot = readdirSync(api, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith("route.ts")).filter((file) => {
    const code = readFileSync(new URL(file.split("/").map(encodeURIComponent).join("/"), api), "utf8");
    return /readJson<[^(]*: string\b/.test(code) && !/notText\(|wrongProjectText\(|typeof (b|body)\.\w+ [!=]== "string"/.test(code);
  }).map((file) => file.replace("/route.ts", "")).filter((route) => !otherwise.includes(route));
  assert.deepEqual(forgot, [], "use notText (lib/api.ts), and give the route a line above");
});

test("a project keeps its name and a card its title, and null for the app of a card is the bench itself", async () => {
  const store = await getStore(), card = rows.find((r) => r[1] === "cards/[id]")![2];
  const edit = async (route: string, id: string, body: Record<string, unknown>) => {
    const r = await send("PATCH", route, id, body);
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
    // One after the other: of two edits of one page at the same moment the second one can answer 409, which says nothing about its text.
    said[`${route} ${field}`] = [];
    for (const text of ["", " \n\t "]) {
      const r = await send(method, route, id, { ...body, [field]: text });
      said[`${route} ${field}`].push(r.ok ? "taken" : `${r.status} ${((await r.json()) as { error: string }).error}`);
    }
  }
  assert.deepEqual(Object.entries(said).filter(([, [none, spaces]]) => none !== "taken" && spaces === "taken"), []);
  for (const [one, words] of Object.entries({ "projects/[id]/memory content": "content is required", "projects/[id]/log action": "action is required", "projects/[id]/roadmap title": "title is required", "projects/[id]/docs title": "title is required",
    "docs/[id] title": "title cannot be empty", "boards title": "title is required", "columns title": "boardId and title are required", "columns/[id] title": "title is required" })) assert.deepEqual(said[one], [`400 ${words}`, `400 ${words}`], one);
});

test("a name of only spaces counts as left out, like an empty one", async () => {
  const made = async (method: "POST" | "PATCH", route: string, body: Record<string, unknown>) => (await (await send(method, route, project, body)).json()) as Record<string, unknown>;
  for (const none of ["", " \n\t "]) {
    assert.equal((await made("POST", "projects/[id]/log", { action: "Did it", actor: none })).actor, "ai", JSON.stringify(none));
    assert.equal((await made("POST", "projects/[id]/memory", { content: "A fact", author: none })).author, "you", JSON.stringify(none));
  }
  // A project that is in no product, and not in one without a name. The same for every other text that a project can be without.
  const store = await getStore(), without = rows.find((r) => r[1] === "projects/[id]" && r[0] === "PATCH")![4].filter((k) => k !== "name");
  await store.updateProject(project, { groupId: rows.find((r) => r[1] === "groups/[id]")![2] });
  for (const field of without) assert.equal((await made("PATCH", "projects/[id]", { [field]: " \n\t " }))[field] ?? null, null, field);
  assert.equal((await store.getProject(project))?.groupId, null);
});
