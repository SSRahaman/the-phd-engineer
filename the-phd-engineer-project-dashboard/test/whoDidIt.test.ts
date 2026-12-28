import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Principal } from "../src/lib/auth/principal";
import type { TrashEntry } from "../src/lib/store/types";

/*
  Two people in one workspace, and who the pages say did something (#card1676).

  >>> WHY through the routes: the word "you" is stored for every person, and it has to stay, because it decides what counts as
  a person's own word. Which of them it was is known only from the request, and which of them reads it only from the next one.
*/
const dir = mkdtempSync(path.join(tmpdir(), "phd-who-"));
delete process.env.PHD_TEST_DB_BACKEND; // the reads are counted on the memory driver (readMeter.ts), also in `npm run test:sqlite`
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-who-did-it";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;
(globalThis as unknown as { __phdHousekeptDay?: string }).__phdHousekeptDay = new Date().toISOString().slice(0, 10);

const { readsOf } = await import("./readMeter");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { createUser, getUser, patchUser, scopesForRole, userIdFor } = await import("../src/lib/auth/users");
const { audit } = await import("../src/lib/auth/audit");
const { linkDevicePath, registerDevice } = await import("../src/lib/devices");
const { contextSnapshot } = await import("../src/lib/projectContext");
const { getStore, getDocStore, resetStores } = await import("../src/lib/store");
const { buildTools } = await import("../src/app/api/mcp/tools");
const { AUDIT, CLAUDE_SESSIONS, SETTINGS } = await import("../src/lib/store/collections");
const { ACCEPTED } = await import("../src/lib/boardLanes");
type User = NonNullable<Awaited<ReturnType<typeof createUser>>>;

const routes = {
  cards: await import("../src/app/api/cards/route"),
  card: await import("../src/app/api/cards/[id]/route"),
  history: await import("../src/app/api/cards/[id]/history/route"),
  feedback: await import("../src/app/api/cards/[id]/feedback/route"),
  log: await import("../src/app/api/projects/[id]/log/route"),
  memory: await import("../src/app/api/projects/[id]/memory/route"),
  forget: await import("../src/app/api/memory/[id]/route"),
  bin: await import("../src/app/api/trash/route"),
  drive: await import("../src/app/api/drive/route"),
  driveSearch: await import("../src/app/api/drive/search/route"),
  driveNode: await import("../src/app/api/drive/[id]/route"),
  driveDoc: await import("../src/app/api/drive/doc/route"),
  driveUpload: await import("../src/app/api/drive/upload/route"),
  driveFolder: await import("../src/app/api/drive/folder/route"),
  files: await import("../src/app/api/files/route"),
  prompt: await import("../src/app/api/agent/prompt/route"),
  brief: await import("../src/app/api/agent/briefing/route"),
  context: await import("../src/app/api/projects/[id]/context/route"),
  person: await import("../src/app/api/access/users/[id]/route"),
};

let asha!: User, ravi!: User, project = "", lanes: Record<string, string> = {};
before(async () => {
  asha = (await createUser({ email: "asha@example.com", name: "Asha Rao", role: "owner" }))!;
  ravi = (await createUser({ email: "ravi@example.com", name: "Ravi Nair", role: "member" }))!;
  const store = await getStore(), p = await store.createProject({ name: "Atlas", slug: "atlas" });
  project = p.id;
  lanes = Object.fromEntries((await store.listColumns((await store.listBoards(p.id))[0].id)).map((c) => [c.title, c.id]));
});
after(() => { mock.timers.reset(); resetStores(); rmSync(dir, { recursive: true, force: true }); });

/* ── who asks ── */
const signedIn = (u: User) => ({ [PRINCIPAL_HEADER]: signPrincipal({ kind: "user", userId: u.id, name: u.name, email: u.email, role: u.role, scopes: scopesForRole(u.role), tokenId: null, deviceId: null }) });
/** Claude, or `phd`, with the token of this person's computer. */
const tokenOf = (u: User): Principal => ({ kind: "token", userId: u.id, name: "a laptop", email: null, role: u.role, scopes: ["read", "write"], tokenId: `tok_${u.id}`, deviceId: "device-1" });
const claudeOf = (u: User) => ({ [PRINCIPAL_HEADER]: signPrincipal(tokenOf(u)) });

type Entry = Record<string, unknown> & { id: string; person?: string | null };
type Route = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const seen: string[] = [];
async function ask<T = Entry>(headers: Record<string, string>, route: unknown, method: string, url: string, id = "", body?: unknown): Promise<T> {
  const req = new Request("https://phd.example.com" + url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await (route as Route)(req, { params: Promise.resolve({ id }) }), text = await res.text();
  assert.ok(res.ok, `${method} ${url}: ${res.status} ${text}`);
  seen.push(text);
  return JSON.parse(text) as T;
}
const newCard = (who: Record<string, string>, title: string) => ask(who, routes.cards.POST, "POST", "/api/cards", "", { columnId: lanes["To do"], title, kind: "task" });
/** What the entry says, and who a page shows beside it: undefined is the reader, or Claude, and null somebody whom nobody knows. */
const signs = (entries: Entry[], word: string, by: string) => entries.map((e) => [e[word], e[by], e.person]);

/* ── the four places the owner named ── */
test("the history of a card names the person, and says nothing more about the reader's own changes", async () => {
  const card = await newCard(signedIn(asha), "Checkout");
  await ask(signedIn(ravi), routes.card.PATCH, "PATCH", "/api/cards/x", card.id, { toColumnId: lanes.UAT, note: "Ready to look at" });
  await ask(signedIn(asha), routes.feedback.POST, "POST", "/api/cards/x/feedback", card.id, { note: "The total is wrong" });
  await ask(signedIn(ravi), routes.card.PATCH, "PATCH", "/api/cards/x", card.id, { title: "Checkout page" });
  await ask(claudeOf(ravi), routes.feedback.POST, "POST", "/api/cards/x/feedback", card.id, { note: "Looked at it" });

  const history = async (who: Record<string, string>) => signs((await ask<{ moves: Entry[] }>(who, routes.history.GET, "GET", "/api/cards/x/history", card.id)).moves, "kind", "by");
  assert.deepEqual(await history(signedIn(asha)), [["feedback", "ai", undefined], ["edit", "you", "Ravi Nair"], ["feedback", "you", undefined], ["move", "you", "Ravi Nair"], ["create", "you", undefined]]);
  assert.deepEqual(await history(signedIn(ravi)), [["feedback", "ai", undefined], ["edit", "you", undefined], ["feedback", "you", "Asha Rao"], ["move", "you", undefined], ["create", "you", "Asha Rao"]]);
  assert.deepEqual(await history(claudeOf(ravi)), await history(signedIn(ravi)), "Claude reads as the person it works for");
});

test("the log names who asked Claude for something", async () => {
  await ask(claudeOf(ravi), routes.prompt.POST, "POST", "/api/agent/prompt", "", { projectId: project, sessionId: "who-did-it-session", prompt: "Mend the total" });
  await ask(claudeOf(asha), routes.log.POST, "POST", "/api/projects/x/log", project, { action: "They want a shorter page", actor: "you" });
  await ask(claudeOf(asha), routes.log.POST, "POST", "/api/projects/x/log", project, { action: "Mended the total", actor: "ai" });
  const log = async (who: Record<string, string>) => signs(await ask<Entry[]>(who, routes.log.GET, "GET", "/api/projects/x/log", project), "action", "actor");
  assert.deepEqual(await log(signedIn(asha)), [["Mended the total", "ai", undefined], ["They want a shorter page", "you", undefined], ["Asked Claude: Mend the total", "you", "Ravi Nair"]]);
  assert.deepEqual(await log(signedIn(ravi)), [["Mended the total", "ai", undefined], ["They want a shorter page", "you", "Asha Rao"], ["Asked Claude: Mend the total", "you", undefined]]);
});

test("the memory names who wrote an entry, also among the removed ones", async () => {
  const add = (who: Record<string, string>, content: string, more = {}) => ask(who, routes.memory.POST, "POST", "/api/projects/x/memory", project, { content, ...more });
  await add(signedIn(asha), "The tax is rounded up");
  const gone = await add(signedIn(ravi), "The shop is closed on Sunday");
  await add(claudeOf(ravi), "The totals come from the server", { author: "ai" });
  const memory = async (who: Record<string, string>, query = "") => signs(await ask<Entry[]>(who, routes.memory.GET, "GET", `/api/projects/x/memory${query}`, project), "content", "author").sort();
  const all = [["The shop is closed on Sunday", "you", "Ravi Nair"], ["The tax is rounded up", "you", undefined], ["The totals come from the server", "ai", undefined]];
  assert.deepEqual(await memory(signedIn(asha)), all);
  assert.deepEqual(await memory(signedIn(asha), "?all=1"), all);
  await ask(signedIn(asha), routes.forget.DELETE, "DELETE", "/api/memory/x", gone.id);
  assert.deepEqual(await memory(signedIn(asha), "?trash=1"), [all[0]]);
});

test("the Bin names who deleted something, and Claude is not the reader", async () => {
  const mine = await newCard(signedIn(asha), "Mine"), theirs = await newCard(signedIn(asha), "Theirs"), claudes = await newCard(signedIn(asha), "Claude's");
  await ask(signedIn(asha), routes.card.DELETE, "DELETE", "/api/cards/x", mine.id);
  await ask(signedIn(ravi), routes.card.DELETE, "DELETE", "/api/cards/x", theirs.id);
  await ask(claudeOf(asha), routes.card.DELETE, "DELETE", "/api/cards/x", claudes.id);
  const bin = async (who: Record<string, string>) => signs(await ask<Entry[]>(who, routes.bin.GET, "GET", "/api/trash"), "label", "deletedBy");
  assert.deepEqual(await bin(signedIn(asha)), [["Claude's", "ai", undefined], ["Theirs", "you", "Ravi Nair"], ["Mine", "you", undefined]]);
  assert.deepEqual(await bin(signedIn(ravi)), [["Claude's", "ai", undefined], ["Theirs", "you", undefined], ["Mine", "you", "Asha Rao"]]);
});

test("whatever is deleted, the Bin names who did it: each route that deletes passes the person on", async () => {
  const store = await getStore(), { id: projectId } = await store.createProject({ name: "Lyra", slug: "lyra" }), { id: connectedId } = await store.createProject({ name: "Vela", slug: "vela" });
  const lane = await store.createColumn({ boardId: (await store.listBoards(projectId))[0].id, title: "Later" }), board = await store.createBoard({ projectId, title: "Second" });
  const file = { contentType: "text/plain", size: 1 };
  // A new kind has no place here, and the type check says so. Nothing writes an "item" any more.
  const things: Record<Exclude<TrashEntry["kind"], "item">, [route: { DELETE: unknown }, thing: { id: string }]> = {
    asset: [await import("../src/app/api/assets/[id]/route"), await store.upsertAsset({ projectId, folder: "assets", name: "a.txt", key: "assets/a", ...file })],
    board: [await import("../src/app/api/boards/[id]/route"), board],
    card: [routes.card, await store.createCard({ columnId: lane.id, title: "Late" })],
    column: [await import("../src/app/api/columns/[id]/route"), lane],
    connection: [await import("../src/app/api/connections/[id]/route"), await store.addAppConnection({ projectId, appRef: "shop", connectedId })],
    doc: [await import("../src/app/api/docs/[id]/route"), await store.createDoc({ projectId, kind: "dev", title: "Setup", content: "Words" })],
    drive: [routes.driveNode, await store.createDriveFolder({ parentId: null, name: "Old" })],
    note: [await import("../src/app/api/notes/[id]/route"), await store.createNote({ projectId, title: "Note", content: "Words" })],
    roadmap: [await import("../src/app/api/roadmap/[id]/route"), await store.addRoadmapItem({ projectId, title: "Later" })],
    sop: [await import("../src/app/api/sop/[id]/route"), await store.addSopStep({ projectId, text: "Read first" })],
    project: [await import("../src/app/api/projects/[id]/route"), { id: connectedId }],
  };
  for (const [kind, [route, { id }]] of Object.entries(things)) {
    await ask(signedIn(ravi), route.DELETE, "DELETE", `/api/${kind}/x`, id);
    const entry = (await ask<Entry[]>(signedIn(asha), routes.bin.GET, "GET", "/api/trash")).find((e) => e.kind === kind && e.entityId === id);
    assert.deepEqual([kind, entry?.deletedBy, entry?.person], [kind, "you", "Ravi Nair"]);
  }
  const inBin = async (label: string) => signs((await ask<Entry[]>(signedIn(asha), routes.bin.GET, "GET", "/api/trash")).filter((e) => e.label === label), "label", "deletedBy");
  // An upload over a file of the same name puts the older one into the Bin.
  const { POST: upload } = await import("../src/app/api/projects/[id]/assets/route");
  for (const [who, text] of [[asha, "one"], [ravi, "two"]] as const) await ask(signedIn(who), upload, "POST", "/api/projects/x/assets?name=plan.txt", projectId, text);
  assert.deepEqual(await inBin("plan.txt"), [["plan.txt", "you", "Ravi Nair"]]);
  // `phd docs sync --delete` comes with the token of a computer, as Claude does, and nobody can tell them apart.
  const page = await store.createDoc({ projectId, syncId: "sync-page", syncPath: "dev documentation/Old.md", kind: "dev", title: "Old page", content: "Words" });
  await registerDevice({ id: "device-1", name: "Home Mac" }, tokenOf(ravi));
  await linkDevicePath("device-1", projectId, "/work/lyra");
  const { PUT: sync } = await import("../src/app/api/projects/[id]/docs/sync/route");
  await ask(claudeOf(ravi), sync, "PUT", "/api/projects/x/docs/sync", projectId, { deviceId: "device-1", root: "/work/lyra", git: true, path: "dev documentation/Old.md", id: page.id, base: page.updatedAt, remove: true, mtime: new Date(Date.now() + 60_000).toISOString() });
  assert.deepEqual(await inBin("Old page"), [["Old page", "ai", undefined]]);
  await store.deleteProject(projectId, { by: "ai" });
});

/* ── the Drive and the list of files ── */
test("the Drive and Files name who added something, also in the answer to a change by somebody else", async () => {
  await ask(signedIn(asha), routes.driveFolder.POST, "POST", "/api/drive/folder", "", { name: "Drawings" });
  const doc = await ask(signedIn(ravi), routes.driveDoc.POST, "POST", "/api/drive/doc", "", { name: "Prices", content: "Tea 20" });
  await ask(claudeOf(ravi), routes.driveDoc.POST, "POST", "/api/drive/doc", "", { name: "Prices of Claude", content: "Tea 21" });
  const drive = async (who: Record<string, string>, route: unknown, url: string) => signs((await ask<{ nodes: Entry[] }>(who, route, "GET", url)).nodes, "name", "addedBy").sort();
  const all = [["Drawings", "you", undefined], ["Prices of Claude.md", "ai", undefined], ["Prices.md", "you", "Ravi Nair"]];
  assert.deepEqual(await drive(signedIn(asha), routes.drive.GET, "/api/drive"), all);
  assert.deepEqual(await drive(signedIn(asha), routes.driveSearch.GET, "/api/drive/search?q=prices"), all.slice(1));
  // The dialog of a file shows each of these answers as it is.
  const answers = [
    (await ask<{ node: Entry }>(signedIn(asha), routes.driveNode.GET, "GET", "/api/drive/x", doc.id)).node,
    await ask(signedIn(asha), routes.driveNode.PATCH, "PATCH", "/api/drive/x", doc.id, { name: "Price list.md" }),
    await ask(signedIn(asha), routes.driveDoc.POST, "POST", "/api/drive/doc", "", { id: doc.id, name: "Price list", content: "Tea 22", was: "Tea 20" }),
    await ask(signedIn(asha), routes.driveDoc.POST, "POST", "/api/drive/doc", "", { id: doc.id, name: "Price list", content: "Tea 22", was: "Tea 22" }),
  ];
  assert.deepEqual(answers.map((n) => n.person), Array(4).fill("Ravi Nair"));
  // Claude, or `phd`, puts a file under a name that is there: it stays the file of whoever added it, with the same words and with others.
  const upload = (text: string) => routes.driveUpload.POST(new Request("https://phd.example.com/api/drive/upload?name=Price list.md", { method: "POST", headers: claudeOf(asha), body: text })).then((r) => r.json() as Promise<Entry>);
  const write = (content: string) => ask(claudeOf(asha), routes.driveDoc.POST, "POST", "/api/drive/doc", "", { name: "Price list", content });
  assert.deepEqual([await upload("Tea 22"), await upload("Tea 23"), await write("Tea 23"), await write("Tea 24")].map((n) => [n.replaced, n.person]), [[false, "Ravi Nair"], [true, "Ravi Nair"], [false, "Ravi Nair"], [true, "Ravi Nair"]]);
  const inside = await ask<Entry>(signedIn(ravi), routes.driveFolder.POST, "POST", "/api/drive/folder", "", { name: "Photos" });
  const { path: way } = await ask<{ path: Entry[] }>(signedIn(asha), routes.drive.GET, "GET", "/api/drive?parent=" + inside.id);
  assert.deepEqual(signs(way, "name", "addedBy"), [["Photos", "you", "Ravi Nair"]]);
  await ask(signedIn(ravi), routes.driveNode.DELETE, "DELETE", "/api/drive/x", inside.id);
  for (const query of ["?list=1", ""]) {
    const { files } = await ask<{ files: Entry[] }>(signedIn(asha), routes.files.GET, "GET", "/api/files" + query);
    assert.deepEqual(files.map((f) => [f.name, f.uploadedBy]).sort(), [["Price list.md", "Ravi Nair"], ["Prices of Claude.md", "ai"]]);
  }
  await ask(signedIn(ravi), routes.files.DELETE, "DELETE", "/api/files", "", { ids: [{ kind: "drive", id: doc.id }] });
  assert.deepEqual(signs((await ask<Entry[]>(signedIn(asha), routes.bin.GET, "GET", "/api/trash")).slice(0, 1), "label", "deletedBy"), [["Price list.md", "you", "Ravi Nair"]]);
});

/* ── what Claude is told ── */
const toolsOf = (headers: Record<string, string>) => {
  const tools = buildTools({ origin: "https://phd.example.com", headers });
  return async <T>(name: string, args: Record<string, unknown>) => { const said = await tools.find((t) => t.name === name)!.run(args); seen.push(JSON.stringify(said)); return said as T; };
};

test("Claude is told which colleague asked, and nothing more about the person it works for", async () => {
  const card = await newCard(signedIn(asha), "Receipt"), ravis = toolsOf(claudeOf(ravi));
  await ask(signedIn(asha), routes.feedback.POST, "POST", "/api/cards/x/feedback", card.id, { note: "The date is missing" });
  const { moves } = await ravis<{ moves: Entry[] }>("phd_card_history", { card: card.id });
  assert.deepEqual(signs(moves, "kind", "by"), [["feedback", "you", "Asha Rao"], ["create", "you", "Asha Rao"]]);
  assert.ok((await ravis<Entry[]>("phd_list_log", { projectId: project })).some((e) => e.person === "Asha Rao"));
  assert.ok((await ravis<Entry[]>("phd_list_memory", { projectId: project })).some((e) => e.person === "Asha Rao"));
  const all = await ravis<{ humanFeedback: Entry[]; recentLog: Entry[]; memory: Entry[] }>("phd_project_context", { projectId: project });
  for (const list of [all.humanFeedback, all.recentLog, all.memory]) assert.ok(list.some((e) => e.person === "Asha Rao"));

  // The digest of every prompt and the brief of a session are a text, so the name stands in the line of the note.
  const digest = async (who: User) => (await ask<{ digest: string }>(claudeOf(who), routes.prompt.POST, "POST", "/api/agent/prompt", "", { projectId: project, sessionId: "digest-of-" + who.id, prompt: "" })).digest;
  const brief = async (who: User) => (await ask<{ text: string }>(claudeOf(who), routes.brief.GET, "GET", "/api/agent/briefing?project=" + project)).text;
  const notes = (text: string) => text.split("\n").filter((line) => line.includes('on "Checkout page"'));
  for (const told of [digest, brief]) {
    assert.deepEqual(notes(await told(ravi)), ['- on "Checkout page": Ready to look at', '- Asha Rao on "Checkout page": The total is wrong']);
    assert.deepEqual(notes(await told(asha)), ['- Ravi Nair on "Checkout page": Ready to look at', '- on "Checkout page": The total is wrong']);
  }
  // The digest has a fixed length, and its end would be cut: a name takes its room from the title.
  await ask(signedIn(asha), routes.feedback.POST, "POST", "/api/cards/x/feedback", (await newCard(signedIn(asha), "A-long-title-".repeat(12))).id, { note: "Too long" });
  const long = async (who: User) => (await brief(who)).split("\n").find((line) => line.endsWith(": Too long"))!.length;
  assert.equal(await long(ravi), await long(asha));
});

test("two people who accept cards in turn are one line for Claude, so a card that was sent back is not under forty others", async () => {
  const store = await getStore(), p = await store.createProject({ name: "Cygnus", slug: "cygnus" });
  const own = Object.fromEntries((await store.listColumns((await store.listBoards(p.id))[0].id)).map((c) => [c.title, c.id]));
  const card = (title: string) => ask(claudeOf(asha), routes.cards.POST, "POST", "/api/cards", "", { columnId: own.UAT, title, kind: "task" });
  const accept = async (who: User, title: string) => ask(signedIn(who), routes.card.PATCH, "PATCH", "/api/cards/x", (await card(title)).id, { toColumnId: own.Done, note: ACCEPTED });
  for (let n = 1; n <= 20; n++) await accept(n % 2 ? asha : ravi, "Card " + n);
  await ask(signedIn(ravi), routes.feedback.POST, "POST", "/api/cards/x/feedback", (await card("Totals")).id, { note: "The sum is wrong", rework: true, toColumnId: own["Working on it"] });
  for (let n = 21; n <= 23; n++) await accept(ravi, "Card " + n);
  const told = async () => (await ask<{ digest: string }>(claudeOf(asha), routes.prompt.POST, "POST", "/api/agent/prompt", "", { projectId: p.id, sessionId: "an-evening-of-two", prompt: "" })).digest.split("\n").filter((line) => line.startsWith("- "));
  assert.deepEqual(await told(), ['- on "Card 1" and 19 more: Accepted.', '- Ravi Nair on "Totals": The sum is wrong', "- … 1 more, with your next prompt"]);
  assert.equal((await told())[0], '- Ravi Nair on "Card 21" and 2 more: Accepted.', "one person alone is named");
});

test("the copy of a project is the same for every computer, and names each person", async () => {
  const { context, version } = (await contextSnapshot(project))!;
  assert.deepEqual([...new Set(context.recentLog.filter((e) => e.actor === "you").map((e) => e.person))].sort(), ["Asha Rao", "Ravi Nair"]);
  // What `phd_project_context` answers is for one reader.
  const mine = await ask<{ recentLog: Entry[] }>(claudeOf(asha), routes.context.GET, "GET", "/api/projects/x/context", project);
  assert.deepEqual([...new Set(mine.recentLog.filter((e) => e.actor === "you").map((e) => e.person))].sort(), ["Ravi Nair", undefined]);
  // An entry from before the accounts were kept: with anything new in it, every linked computer would load its copy again after the release.
  await (await getStore()).addMemory({ projectId: project, content: "From before", author: "you" });
  const old = (await contextSnapshot(project))!;
  assert.notEqual(old.version, version);
  assert.equal("person" in old.context.memory.find((m) => m.content === "From before")!, false);
  seen.push(JSON.stringify(old));
});

/* ── entries from before the account was kept ── */
/** What was looked up counts for a minute, so it is asked for again. The clock only goes forward: from the first call on it is this one. */
let stopped = false;
const aMinuteLater = () => {
  if (!stopped) mock.timers.enable({ apis: ["Date"], now: Date.now() });
  stopped = true;
  mock.timers.tick(61_000);
};
const memoryOf = async (who: User) => Object.fromEntries((await ask<Entry[]>(signedIn(who), routes.memory.GET, "GET", "/api/projects/x/memory", project)).map((m) => [m.content as string, m.person]));

test("an older entry is the first person's until there was a second one, and nobody's after that", async () => {
  assert.equal((await memoryOf(asha))["From before"], null, "two people were here: it says a person, never You");
  assert.equal((await memoryOf(ravi))["From before"], null);
  const store = await getDocStore(), since = ravi.createdAt;
  await store.patch("users", ravi.id, { createdAt: new Date(Date.now() + 3_600_000).toISOString() });
  aMinuteLater();
  assert.equal((await memoryOf(asha))["From before"], undefined, "Asha was alone, so it was Asha");
  assert.equal((await memoryOf(ravi))["From before"], "Asha Rao");
  await store.patch("users", ravi.id, { createdAt: since });
  aMinuteLater();
  assert.equal((await memoryOf(asha))["From before"], null);
});

/* ── somebody leaves ── */
const remove = (who: User) => ask(signedIn(asha), routes.person.DELETE, "DELETE", "/api/access/users/x", who.id);
test("who was removed keeps the name of that time, also when they come back and leave again", async () => {
  const sunday = "The shop is open on Monday";
  await ask(signedIn(ravi), routes.memory.POST, "POST", "/api/projects/x/memory", project, { content: sunday });
  await remove(ravi);
  assert.equal(await getUser(ravi.id), null);
  aMinuteLater();
  assert.equal((await memoryOf(asha))[sunday], "Ravi Nair");
  assert.equal((await memoryOf(asha))["From before"], null, "somebody else was here at that time, although nobody else is now");
  const again = (await createUser({ email: "ravi@example.com", name: "Ravi N.", role: "member" }))!;
  aMinuteLater();
  assert.equal((await memoryOf(asha))[sunday], "Ravi N.");
  assert.equal((await memoryOf(again))[sunday], undefined);
  await remove(again);
  aMinuteLater();
  assert.equal((await memoryOf(asha))[sunday], "Ravi N.");
  const kept = JSON.stringify(await (await getDocStore()).get(SETTINGS, "formerPeople"));
  assert.ok(kept.includes(ravi.createdAt), "here since the first time");
  assert.doesNotMatch(kept, /@/);
});

test("a removal from before the names were kept leaves the older entries to nobody, also when the audit has forgotten it", async () => {
  const docs = await getDocStore();
  // Asha alone, from the beginning: the entry is hers.
  await docs.delete(SETTINGS, "formerPeople");
  for (const row of await docs.query(AUDIT, {})) await docs.delete(AUDIT, row.id);
  aMinuteLater();
  assert.equal((await memoryOf(asha))["From before"], undefined);
  audit("user.delete", { actor: "Asha Rao", userId: asha.id, detail: "mia@example.com" });
  aMinuteLater();
  assert.equal((await memoryOf(asha))["From before"], null);
  for (const row of await docs.query(AUDIT, {})) await docs.delete(AUDIT, row.id);
  aMinuteLater();
  assert.equal((await memoryOf(asha))["From before"], null);
});

test("the audit knows since when somebody was here who was removed before the names were kept", async () => {
  const docs = await getDocStore(), store = await getStore(), mia = userIdFor("mia@example.com");
  const clear = async () => { await docs.delete(SETTINGS, "formerPeople"); for (const row of await docs.query(AUDIT, {})) await docs.delete(AUDIT, row.id); };
  const came = () => audit("user.create", { actor: "Mia Sen", userId: mia, detail: "member mia@example.com (invitation link)" });
  const left = () => audit("user.delete", { actor: "Asha Rao", userId: asha.id, detail: "mia@example.com" });
  await clear();
  aMinuteLater();
  came();
  aMinuteLater();
  await store.addMemory({ projectId: project, content: "After Mia came", author: "you" });
  await store.addMemory({ projectId: project, content: "By Mia, after going back to release 4 she was removed", author: "you", personId: mia });
  left();
  aMinuteLater();
  const read = async () => { const m = await memoryOf(asha); return [m["From before"], m["After Mia came"], m["By Mia, after going back to release 4 she was removed"]]; };
  assert.deepEqual(await read(), [undefined, null, "Mia Sen"], "Asha was alone until Mia came");
  await clear();
  // Here twice, and the audit has forgotten the first time: what is left in it says too late a day.
  left(); came(); left();
  aMinuteLater();
  assert.deepEqual(await read(), [null, null, "Mia Sen"]);
});

/* ── what goes out, and what it costs ── */
test("an address that somebody typed as a name is not shown", async () => {
  const kim = (await createUser({ email: "kim@example.com", name: "kim@example.com", role: "member" }))!;
  await ask(signedIn(kim), routes.memory.POST, "POST", "/api/projects/x/memory", project, { content: "Written by Kim" });
  assert.equal((await memoryOf(asha))["Written by Kim"], "kim");
  await patchUser(kim.id, { name: "  " });
});

test("a page that shows nobody else reads nobody, and each other person costs one read in a minute", async () => {
  const mei = (await createUser({ email: "mei@example.com", name: "Mei Lin", role: "member" }))!;
  const p = await (await getStore()).createProject({ name: "Borealis", slug: "borealis" });
  const say = (who: User, action: string) => ask(claudeOf(who), routes.log.POST, "POST", "/api/projects/x/log", p.id, { action, actor: "you" });
  const people = async (who: User) => {
    const { by } = await readsOf(() => ask(signedIn(who), routes.log.GET, "GET", "/api/projects/x/log", p.id));
    return Object.fromEntries(Object.entries(by).filter(([table]) => table.startsWith("x:")));
  };
  for (let i = 0; i < 5; i++) await say(asha, "Mine " + i);
  assert.deepEqual(await people(asha), {});
  for (let i = 0; i < 5; i++) await say(mei, "Mei's " + i);
  assert.deepEqual(await people(asha), { "x:users": 1 });
  assert.deepEqual(await people(asha), {});
  aMinuteLater();
  assert.deepEqual(await people(asha), { "x:users": 1 });
});

test("without sign-in there is one person, and every answer is as it was", async () => {
  delete process.env.PHD_AUTH;
  try {
    const card = await newCard({ "sec-fetch-site": "same-origin" }, "Local"), store = await getStore();
    const moves = await store.listCardMoves(card.id);
    assert.deepEqual(moves.map((m) => m.personId), [undefined]);
    assert.deepEqual(signs((await ask<{ moves: Entry[] }>({}, routes.history.GET, "GET", "/api/cards/x/history", card.id)).moves, "kind", "by"), [["create", "you", undefined]]);
    const notes = await ask<Entry[]>({}, routes.memory.GET, "GET", "/api/projects/x/memory", project);
    assert.ok(notes.length > 2 && notes.every((m) => !("person" in m)));
  } finally { process.env.PHD_AUTH = "required"; }
});

test("the status of the documentation says who may pause a computer, and not whose it is (#card1719)", async () => {
  const noor = (await createUser({ email: "noor@example.com", name: "Noor", role: "member" }))!, p = await (await getStore()).createProject({ name: "Vega", slug: "vega" });
  await registerDevice({ id: "device-2", name: "Home Mac" }, { ...tokenOf(ravi), deviceId: "device-2", tokenId: "tok_2" });
  await linkDevicePath("device-2", p.id, "/work/vega");
  const { GET } = await import("../src/app/api/projects/[id]/docs/sync/route");
  const paused = async (who: User) => (await ask<{ devices: { name: string; manage: boolean }[] }>(signedIn(who), GET, "GET", "/api/projects/x/docs/sync", p.id)).devices.map((d) => [d.name, d.manage]);
  assert.deepEqual([await paused(asha), await paused(ravi), await paused(noor)], [[["Home Mac", true]], [["Home Mac", true]], [["Home Mac", false]]]);
});

test("a new conversation is in the copy without the account, and an older one is as it was, so nobody loads a copy again (#card1719)", async () => {
  const p = await (await getStore()).createProject({ name: "Lyra", slug: "lyra-2" }), docs = await getDocStore();
  const talk = (n: number, startedAt: string) => docs.set(CLAUDE_SESSIONS, `talk-${n}`, { projectId: p.id, userId: ravi.id, deviceId: "device-1", deviceName: "Home Mac", devices: [], gitBranch: "main", title: `Talk ${n}`, model: "claude", startedAt, lastActivityAt: startedAt });
  await talk(1, "2026-12-31T23:59:00.000Z"); await talk(2, "2027-01-01T00:00:00.000Z");
  const [newer, older] = (await contextSnapshot(p.id))!.context.sessions.map((s) => JSON.stringify(s));
  assert.equal(newer, `{"id":"talk-2","projectId":"${p.id}","deviceId":"device-1","deviceName":"Home Mac","devices":[],"gitBranch":"main","title":"Talk 2","model":"claude","startedAt":"2027-01-01T00:00:00.000Z"}`);
  assert.equal(older, `{"id":"talk-1","projectId":"${p.id}","userId":"${ravi.id}","deviceId":"device-1","deviceName":"Home Mac","devices":[],"gitBranch":"main","title":"Talk 1","model":"claude","startedAt":"2026-12-31T23:59:00.000Z"}`);
});

test("no answer holds an account or an address", () => {
  assert.ok(seen.length > 60);
  for (const text of seen) assert.doesNotMatch(text, /u_[0-9a-f]{20}|personId|person_id|@example\.com/);
});
