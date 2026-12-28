/**
 * A text that is longer than its place was stored without its end, and the answer was "ok" (#card1796). Claude then told the
 * person that everything is saved. Every route stores a text whole or refuses it with a sentence that says how long it can be.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "phd-long-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { send, textRoutes } = await import("./textRoutes");
let rows: import("./textRoutes").TextRoute[] = [], project = "";

before(async () => { ({ rows, project } = await textRoutes(await getStore())); });
after(async () => { await resetStores(); rmSync(dir, { recursive: true, force: true }); });

/** Everything that is stored: the rows of all tables, and the files. */
async function stored(): Promise<string> {
  const { d } = (await getStore()) as unknown as { d: import("../src/lib/store/rows").RowDriver & { tables(): Promise<string[]> } };
  const tables = await Promise.all((await d.tables()).map((name) => d.find(name, {})));
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), "utf8"));
  return JSON.stringify(tables) + files.join("\n");
}
const answer = async (r: Response) => ({ status: r.status, error: ((await r.json()) as { error?: string }).error ?? "" });

/** How many characters each field can have. A field that names something else, by its id or its title, is in `NAMES` and not here. */
const MOST: Record<string, number> = {
  "projects/[id]/memory content": 20_000, "projects/[id]/memory author": 80,
  "projects/[id]/log action": 20_000, "projects/[id]/log actor": 80, "projects/[id]/log sessionId": 120,
  "projects/[id]/roadmap title": 300, "projects/[id]/roadmap detail": 20_000,
  "projects/[id]/sop dirRef": 1000, "projects/[id]/sop skillRef": 200, "sop/[id] dirRef": 1000, "sop/[id] skillRef": 200,
  "projects/[id]/docs title": 200, "projects/[id]/docs content": 100_000,
  "docs/[id] title": 200, "docs/[id] content": 100_000,
  "projects/[id]/notes title": 200, "projects/[id]/notes content": 200_000, "projects/[id]/notes header": 2000, "projects/[id]/notes footer": 2000,
  "notes/[id] title": 200, "notes/[id] content": 200_000, "notes/[id] header": 2000, "notes/[id] footer": 2000,
  "projects/[id]/cheatsheets library": 120, "projects/[id]/cheatsheets content": 40_000, "projects/[id]/cheatsheets version": 120,
  "projects/[id]/template before": 100_000, "projects/[id]/template after": 100_000,
  "projects/[id]/connections role": 80, "projects/[id]/connections note": 4000, "connections/[id] role": 80, "connections/[id] note": 4000,
  "projects name": 200, "projects description": 20_000, "projects rootPath": 4096, "projects repoUrl": 2000,
  "projects/[id] name": 200, "projects/[id] description": 20_000, "projects/[id] rootPath": 4096, "projects/[id] benchPath": 4096, "projects/[id] repoUrl": 2000,
  "projects/[id] githubUrl": 2000, "projects/[id] gitlabUrl": 2000, "projects/[id] homepage": 2000, "projects/[id] setupGuide": 20_000,
  "projects/[id] aiPhilosophy": 20_000, "projects/[id] uiPhilosophy": 20_000, "projects/[id] groupRole": 200,
  "projects/[id]/icons key": 80, "groups name": 200, "groups description": 40_000, "groups/[id] name": 200, "groups/[id] description": 40_000,
  "cards title": 300, "cards body": 40_000, "cards/[id] title": 300, "cards/[id] body": 40_000, "cards/[id] note": 40_000, "cards/[id]/feedback note": 40_000,
  "boards title": 200, "boards/[id] title": 200, "columns title": 120, "columns color": 40, "columns/[id] title": 120,
  "abbreviations key": 40, "abbreviations value": 2000, "projects/[id]/folders path": 120,
  "drive/folder name": 160, "drive/[id] name": 160, "drive/doc name": 160 /* with its ".md" */, "drive/doc content": 500_000, "resources name": 80,
};
const NAMES = new Set(["app", "columnId", "boardId", "projectId", "lane", "toColumnId", "connectedId", "connectedApp", "forgeCredentialId", "frappeApp", "benchPath", "groupId", "groupAppRef", "brandColor", "assetId", "parentId", "id", "color", "vendor"]);
/** Left out by the route with the body of the list: a card goes to its `columnId`, a note is no rework, and a document that is gone comes back as a new one. */
const UNUSED = ["POST cards boardId", "POST cards projectId", "POST cards lane", "POST cards/[id]/feedback toColumnId", "POST drive/doc id"];

test("a text that is far too long is refused everywhere, and nothing of it is stored", async () => {
  const long = "q".repeat(600_000), taken: string[] = [];
  for (const [method, route, id, body, fields] of rows) for (const field of fields) {
    const said = await send(method, route, id, { ...body, [field]: long }).then(answer, (e: Error) => ({ status: 0, error: `threw ${e.message}` }));
    if (said.status < 400 || said.status >= 500 || said.error.length > 300) taken.push(`${method} ${route} ${field}`);
  }
  assert.deepEqual(taken, UNUSED);
  assert.doesNotMatch(await stored(), /q{40}/);
});

test("a text that just fits is stored whole, and one letter more is refused with both numbers", async () => {
  const wrong: string[] = [], without: string[] = [];
  let n = 0;
  for (const [method, route, id, body, fields] of rows) for (const field of fields) {
    const most = MOST[`${route} ${field}`];
    if (!most) { if (!NAMES.has(field)) without.push(`${route} ${field}`); continue; }
    const text = `t${n++}_`.padEnd(field === "name" && route === "drive/doc" ? most - 3 : most, "a");
    // A second one of a kind that is there once only needs a name of its own.
    const own = route === "projects" && field !== "name" ? { name: `New ${n}` } : route === "projects/[id]/connections" ? { app: `shop${n}` } : {};
    const fits = await send(method, route, id, { ...body, ...own, [field]: text }), said = fits.ok ? "" : await fits.text();
    if (!fits.ok || !(await stored()).includes(text)) wrong.push(`${route} ${field}: ${fits.status} ${said.slice(0, 120)}`);
    const more = await answer(await send(method, route, id, { ...body, ...own, [field]: `${text}a` }));
    const numbers = `${(most + 1).toLocaleString("en")} characters, and ${most.toLocaleString("en")} is the most. Nothing was saved.`;
    if (more.status !== 413 || !more.error.includes(numbers)) wrong.push(`${route} ${field}, one more: ${more.status} ${more.error.slice(0, 160)}`);
    if ((await stored()).includes(`${text}a`)) wrong.push(`${route} ${field}, one more is stored`);
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(without, [], "say in MOST how many characters it can have");
});

test("a palette is stored as it was sent, or refused and the one that was there stays", async () => {
  const store = await getStore(), colour = (name: string, color = "#2f6fed") => ({ name, color }), save = async (palette: unknown) => answer(await send("POST", "projects/[id]/palette", project, { palette }));
  const full = Array.from({ length: 40 }, (_, i) => colour(`Colour ${i + 1}`));
  assert.deepEqual(await save(full), { status: 200, error: "" });
  for (const [sent, status, said] of [
    [[colour("Sea", "blue")], 400, "Colour 1 is not written like #2f6fed. Nothing was saved."], [[full[0], { name: "Sea", hex: "#2f6fed" }], 400, "Colour 2 is not written like #2f6fed. Nothing was saved."],
    [[...full, colour("One more")], 413, "These are 41 colours, and 40 is the most. Nothing was saved."], [[colour("n".repeat(41))], 413, "The name of colour 1 is too long: 41 characters, and 40 is the most. Nothing was saved."],
    [[colour(7 as never)], 400, "The name of colour 1 must be a text. Nothing was saved."], [[null], 400, "Colour 1 is not written like #2f6fed. Nothing was saved."],
  ] as const) assert.deepEqual(await save(sent), { status, error: said });
  assert.deepEqual((await store.getProject(project))?.palette, full);
});

test("the words of a card count, and not the tags that the editor puts around them", async () => {
  const store = await getStore(), board = (await store.listBoards(project))[0].id, lane = (await store.listColumns(board))[0].id, card = await store.createCard({ columnId: lane, title: "Long" });
  const save = async (body: string) => answer(await send("PATCH", "cards/[id]", card.id, { body })), item = "<li><p>four</p></li>";
  // Markdown with 10,000 lines of four letters, and the same after a person has saved it.
  assert.deepEqual(await save("four".repeat(10_000)), { status: 200, error: "" });
  assert.deepEqual(await save(`<ul>${item.repeat(10_000)}</ul>`), { status: 200, error: "" });
  assert.equal((await store.getCard(card.id))?.body?.length, 200_009);
  assert.deepEqual(await save(`<ul>${item.repeat(10_000)}</ul>s`), { status: 413, error: "The description is too long: 40,001 characters, and 40,000 is the most. Nothing was saved." });
  assert.match((await save(`<p>${'<b class="x">a</b>'.repeat(40_000)}${"<br>".repeat(40_000)}</p>`)).error, /^The description, with its formatting, is too long: \d+,\d+ characters, and 400,000 is the most\. Nothing was saved\.$/);
  const moved = await answer(await send("PATCH", "cards/[id]", card.id, { toColumnId: lane, note: "n".repeat(40_001) }));
  assert.deepEqual(moved, { status: 413, error: "The note is too long: 40,001 characters, and 40,000 is the most. Nothing was saved. The card was not moved." });
});
