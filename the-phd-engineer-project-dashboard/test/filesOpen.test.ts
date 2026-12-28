import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Files opens at once, and never calls a file unused before it knows (#card1368).

  >>> WHY: the list waited until everything ever written had been searched for where each file is used,
  one table after another: 13 to 20 seconds. Now the names come first (`?list=1`) and the places in a
  second answer (`/api/files/places`). What must not change is the care: "unused" is what deletes a file
  for good, so a text saved a second ago counts, on whichever server it was saved.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-files-open-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-files-open";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;
// The daily clean-up would add a search of its own.
(globalThis as unknown as { __phdHousekeptDay?: string }).__phdHousekeptDay = new Date().toISOString().slice(0, 10);

const { getStore, getDocStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { ATTACHMENTS, CLAUDE_SESSIONS, PROMPT_DRAFTS } = await import("../src/lib/store/collections");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");
const { saveAttachment, attachmentUrl, deleteAttachment, getAttachment, setAttachmentProject } = await import("../src/lib/attachments");
const { saveDoc } = await import("../src/lib/resources");
const { cleanAttachments, deleteFiles, usageIndex } = await import("../src/lib/files");
const { filterFiles, withPlaces } = await import("../src/lib/fileList");
const filesRoute = await import("../src/app/api/files/route");
const placesRoute = await import("../src/app/api/files/places/route");
const attachmentRoute = await import("../src/app/api/attachments/[id]/route");
const requestRoute = await import("../src/app/api/projects/[id]/template/draft/route");
const driveDoc = await import("../src/app/api/drive/doc/route");
import type { FileFilter, FileInfoList, FilePlaces } from "../src/lib/fileList";
import type { FileList } from "../src/lib/files";
import type { Row, RowOp } from "../src/lib/store/rows";

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const READER = signPrincipal({ kind: "token", userId: "u_reader", name: "reader", email: null, role: "member", scopes: ["read"], tokenId: "tok_reader", deviceId: null });
const WRITER = signPrincipal({ kind: "token", userId: "u_writer", name: "writer", email: null, role: "member", scopes: ["read", "write"], tokenId: "tok_writer", deviceId: null });
const ask = (url: string) => new Request("http://x" + url, { headers: { [PRINCIPAL_HEADER]: READER } });
const answered = async (r: Response) => { assert.equal(r.status, 200, `${r.status} ${await r.clone().text()}`); return r.json(); };
const open = async (url: string): Promise<FileList> => answered(await filesRoute.GET(ask(url)));
const list = async (project = ""): Promise<FileInfoList> => answered(await filesRoute.GET(ask("/api/files?list=1" + project)));
const places = async (query = ""): Promise<FilePlaces> => answered(await placesRoute.GET(ask("/api/files/places" + query)));
const names = (l: { files: Array<{ name: string }> }) => l.files.map((f) => f.name).sort();

const tick = () => new Promise((r) => setImmediate(r));
/** What is filed nowhere is read again once an hour. */
const hourLater = () => { delete (globalThis as { __phdAttachReconciled?: number }).__phdAttachReconciled; };

let seq = 0;
async function image(name: string, projectId: string | null = null) {
  const a = await saveAttachment({ bytes: Buffer.from(`GIF89a-${name}-${seq++}`), ext: "gif", name, uploadedBy: "you", source: "paste", projectId });
  return { id: a.id, md: `![${name}](${attachmentUrl(a.id)})` };
}

type ReadAfter = (table: string, after: string | null, limit: number, ...more: unknown[]) => Promise<Row[]>;
interface Raw { rawTables(): Promise<string[]>; rawReadAfter: ReadAfter; d: { write(ops: RowOp[]): Promise<void> } }
/** The store under the live wrapper. A change made through `d.write` tells nobody: that is how another server's change looks. */
const raw = async (): Promise<Raw> => { await getStore(); return (globalThis as unknown as { __phdStores: { data: Raw } }).__phdStores.data; };
/** Run `f` while every page of a table goes through `hook`. */
async function reading<T>(hook: (read: ReadAfter, ...args: Parameters<ReadAfter>) => Promise<Row[]>, f: () => Promise<T>): Promise<T> {
  const data = await raw(), read = data.rawReadAfter.bind(data) as ReadAfter;
  data.rawReadAfter = (...args) => hook(read, ...args);
  try { return await f(); } finally { delete (data as Partial<Raw>).rawReadAfter; }
}

test("the names come without the search for where each file is used", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Shop", slug: "shop" });
  const shown = await image("shown", project.id);
  await image("loose");
  await store.createNote({ projectId: project.id, title: "Login", content: shown.md });
  // The search cannot be done at all. The names must come all the same.
  await reading(async () => { throw new Error("deadline exceeded"); }, async () => {
    const quick = await list();
    assert.deepEqual(names(quick), ["loose", "shown"]);
    assert.ok(!("totals" in quick) && quick.files.every((f) => !("usedIn" in f)), "nothing in it looks like an answer about where files are used");
    assert.equal((await filesRoute.GET(ask("/api/files?list=1&unused=1"))).status, 400, "it cannot say which are unused, and does not pretend to");
    const slow = await placesRoute.GET(ask("/api/files/places"));
    assert.equal(slow.status, 503);
    assert.match((await slow.json()).error, /Could not check where files are still shown/);
  });
  assert.deepEqual((await places()).places[shown.id].map((u) => u.label), ["Login"]);
});

test("the list and the places put together are the full answer, in every view", async () => {
  const store = await getStore(), docs = await getDocStore();
  const [shop] = await store.listProjects(), other = await store.createProject({ name: "Billing", slug: "billing" });
  const session = "00000000-0000-4000-8000-000000000001";
  const pasted = await saveAttachment({ bytes: Buffer.from("GIF89a-session"), ext: "gif", name: "from a session", uploadedBy: "laptop", source: "claude", sessionId: session, projectId: other.id });
  await docs.set(CLAUDE_SESSIONS, session, { title: "Fix the invoice", startedAt: "2026-01-01T00:00:00.000Z", projectId: other.id, turnCount: 1, attachmentIds: [pasted.id], attachmentIdsAt: 1 });
  await docs.set(CLAUDE_SESSIONS, "00000000-0000-4000-8000-000000000002", { title: "Shows nothing", startedAt: "2026-01-01T00:00:00.000Z", projectId: null, turnCount: 1, attachmentIds: [], attachmentIdsAt: 1 });
  await image("only in billing", other.id);
  // Filed nowhere, and used in one project and in two.
  const one = await image("in one project"), two = await image("in two projects");
  await store.addMemory({ projectId: other.id, content: one.md + two.md, author: "ai" });
  await store.createNote({ projectId: shop.id, title: "Both", content: two.md });
  await store.upsertAsset({ projectId: other.id, folder: "assets", name: "logo.png", key: "k", contentType: "image/png", size: 3 });
  await store.upsertDriveFile({ key: "drive/plan.md", parentId: (await store.createDriveFolder({ parentId: null, name: "Specs" })).id, name: "plan.md", contentType: "text/markdown", size: 4 });

  // The page's side first: the full answer files "in one project" under Billing.
  const found = await places(), read = new Map<string, FileInfoList>();
  for (const view of ["", "&project=" + other.id, "&project=_none"]) read.set(view, await list(view));
  assert.deepEqual(names(read.get("&project=" + other.id)!), ["from a session", "in one project", "in two projects", "logo.png", "loose", "only in billing"], "its own files, and those that may turn out to be");
  assert.deepEqual(names(read.get("&project=_none")!), ["in one project", "in two projects", "loose"]);
  assert.deepEqual(found.titles, { [session]: "Fix the invoice" }, "only of sessions that show a file");
  const page = (view: string, filter: FileFilter) => {
    const l = read.get(view)!;
    return filterFiles(withPlaces(l.files, (f) => found.places[f.id] ?? [], new Map(l.projects.map((p) => [p.id, p.name])), new Map(Object.entries(found.titles))), filter);
  };
  const views: Array<[string, string, FileFilter]> = [
    ["", "", {}], ["", "unused=1", { unused: true }], ["", "kind=asset", { kind: "asset" }], ["", "kind=drive", { kind: "drive" }], ["", "q=invoice", { q: "invoice" }], ["", "q=Billing", { q: "Billing" }],
    ["&project=" + other.id, "", { project: other.id }], ["&project=" + other.id, "unused=1", { project: other.id, unused: true }], ["&project=_none", "", { project: null }], ["", "project=" + other.id, { project: other.id }],
  ];
  for (const [view, query, filter] of views) {
    const full = await open(`/api/files?${view.slice(1)}&${query}`);
    const byId = (files: Array<{ id: string }>) => [...files].sort((a, b) => (a.id < b.id ? -1 : 1));
    assert.ok(full.files.length > 0, `${view} ${query} compares nothing`);
    assert.deepEqual(byId(page(view, filter)), byId(full.files), `${view} ${query}`);
  }
  assert.equal((await getAttachment(one.id))?.projectId, other.id, "filed where it is used");
  assert.equal((await getAttachment(two.id))?.projectId, null);
});

test("a paste is filed where it is used, unless a person chose its project while the search ran", async () => {
  const store = await getStore(), [shop, other] = await store.listProjects();
  const pic = await image("filed by hand");
  await store.createNote({ projectId: shop.id, title: "Shows it", content: pic.md });
  const docs = await getDocStore(), patch = docs.patch.bind(docs);
  docs.patch = async (...args) => { for (let i = 0; i < 20; i++) await tick(); return patch(...args); };   // a database needs a moment
  try {
    for (const answer of [() => places(), () => open("/api/files")]) for (const chosen of [null, other.id]) {
      await patch(ATTACHMENTS, pic.id, { projectId: null, noProject: false });
      hourLater();
      await reading<unknown>(async (read, table, ...rest) => {
        if (table === "trash" && chosen) await setAttachmentProject(pic.id, chosen);   // the last thing that is read
        return read(table, ...rest);
      }, answer);
      assert.equal((await getAttachment(pic.id))?.projectId, chosen ?? shop.id, "nothing is left to do after the answer");
    }
  } finally { delete (docs as Partial<typeof docs>).patch; }
});

test("a person files a picture under no project: it stays there although one project uses it (#card1571)", async () => {
  const store = await getStore(), [shop, other] = await store.listProjects();
  const pic = await image("a logo for all", shop.id);
  await store.createNote({ projectId: shop.id, title: "Shows the logo", content: pic.md });
  const file = async (projectId: string | null) => assert.equal((await attachmentRoute.PATCH(new Request("http://x/api/attachments/x", { method: "PATCH", headers: { [PRINCIPAL_HEADER]: WRITER, "content-type": "application/json" }, body: JSON.stringify({ projectId }) }), { params: Promise.resolve({ id: pic.id }) })).status, 200);
  /** Under which project the page shows it, and the answer for Claude, after the page was loaded again. */
  const shownUnder = async () => {
    hourLater();
    const [l, found] = [await list(), await places()];
    const page = withPlaces(l.files, (f) => found.places[f.id] ?? [], new Map(l.projects.map((p) => [p.id, p.name])), new Map()).find((f) => f.id === pic.id);
    return [page?.projectName, (await open("/api/files")).files.find((f) => f.id === pic.id)?.projectName, (await getAttachment(pic.id))?.projectId];
  };
  assert.deepEqual(await shownUnder(), [shop.name, shop.name, shop.id]);
  await file(null);
  assert.deepEqual(await shownUnder(), [null, null, null]);
  assert.ok(names(await list("&project=_none")).includes("a logo for all"));
  await file(other.id);
  assert.deepEqual(await shownUnder(), [other.name, other.name, other.id]);
  await file(null);
  await file(shop.id);
  assert.deepEqual(await shownUnder(), [shop.name, shop.name, shop.id], "and any other choice wins again");
  // Chosen while a search runs that wants to file it.
  await (await getDocStore()).patch(ATTACHMENTS, pic.id, { projectId: null });
  hourLater();
  await reading(async (read, table, ...rest) => {
    if (table === "trash") await file(null);   // the last thing that is read
    return read(table, ...rest);
  }, () => places());
  assert.deepEqual(await shownUnder(), [null, null, null]);
});

test("a pasted file that is deleted while somebody files it under a project: the answer says that it is gone (#card1567)", async () => {
  const [shop] = await (await getStore()).listProjects(), docs = await getDocStore(), pic = await image("gone"), patch = docs.patch;
  docs.patch = async function (...change) { await deleteAttachment(pic.id); return patch.apply(this, change); };
  try {
    const res = await attachmentRoute.PATCH(new Request("http://x/api/attachments/x", { method: "PATCH", headers: { [PRINCIPAL_HEADER]: WRITER, "content-type": "application/json" }, body: JSON.stringify({ projectId: shop.id }) }), { params: Promise.resolve({ id: pic.id }) });
    assert.deepEqual([res.status, (await res.json()).error], [404, "no such file"]);
  } finally { docs.patch = patch; }
});

test("a picture in a request that is not sent yet is in use, and nobody is shown its words or whose it is (#card1571)", async () => {
  const [shop] = await (await getStore()).listProjects(), docs = await getDocStore();
  const pic = await image("a sketch"), ann = { ...localPrincipal(), kind: "user" as const, userId: "u_ann", name: "Ann" };
  let revision: string | null = null;
  const write = async (text: string) => {
    const res = await requestRoute.PUT(new Request(`http://x/api/projects/${shop.id}/template/draft`, { method: "PUT", headers: { [PRINCIPAL_HEADER]: signPrincipal(ann), "x-phd-draft-owner": "u_ann", "content-type": "application/json" }, body: JSON.stringify({ text, revision }) }), { params: Promise.resolve({ id: shop.id }) });
    revision = (await answered(res)).revision;
  };
  await write(`Build it like this, and keep it quiet: ${pic.md}`);
  const [row] = await docs.query<{ text: string }>(PROMPT_DRAFTS, {}), found = await places();
  assert.deepEqual(found.places[pic.id].map((u) => u.label.split(" — ")[0]), ["Unsent request"]);
  for (const secret of ["keep it quiet", "u_ann", "Ann", row.id]) assert.ok(!JSON.stringify(found).includes(secret), `the answer holds "${secret}"`);

  // Neither a person nor the daily clean-up takes it, however old it is.
  const kept = await deleteFiles([{ kind: "attachment", id: pic.id }], false);
  assert.deepEqual([kept.deleted, kept.skipped[0]?.reason.startsWith("still shown in Unsent request")], [0, true]);
  await cleanAttachments({ olderThanDays: 0 });
  assert.ok(await getAttachment(pic.id));

  // The release after this one writes down for which project a request is.
  await docs.patch(PROMPT_DRAFTS, row.id, { projectId: shop.id });
  assert.deepEqual((await places()).places[pic.id].map((u) => [u.label, u.projectId]), [[`Unsent request — ${shop.name}`, shop.id]]);

  await write("");
  assert.equal((await places()).places[pic.id], undefined, "cleared: nothing shows it any more");
});

test("without a pasted file nothing is searched, and a file without a record is reported", async () => {
  let reads = 0;
  const count = (f: () => Promise<unknown>) => reading((read, ...args) => { reads++; return read(...args); }, f);
  await count(() => places("?pasted=0"));
  assert.equal(reads, 0);
  await getObjectStore().put("rich/uploadedBeforeRecords.png", Buffer.from("GIF89a"), "image/png");
  hourLater();
  assert.equal((await places("?pasted=0")).added, 1);
  assert.ok(names(await list()).includes("uploadedBeforeRecords.png"));
  assert.equal((await places("?pasted=0")).added, 0);
});

test("a picture put into a text a second ago counts as used", async () => {
  const late = await image("late");
  await usageIndex();                               // somebody looked just now
  await saveDoc("gcp:cloud-run", `Use it for web apps.\n\n${late.md}`);
  assert.deepEqual((await open("/api/files?kind=attachment")).files.find((f) => f.id === late.id)?.usedIn.map((u) => u.label), ["Product doc: gcp:cloud-run"]);
});

test("also when another server saved the text", async () => {
  const far = await image("far"), data = await raw();
  await usageIndex();
  await data.d.write([{ op: "insert", table: "project_notes", row: { id: "note-far", project_id: null, title: "Saved elsewhere", content: far.md } }]);
  assert.equal((await open("/api/files?kind=attachment")).files.find((f) => f.id === far.id)?.usedIn.length, 1);
});

test("who asks while a search runs gets one that began afterwards", async () => {
  const store = await getStore(), project = (await store.listProjects())[0];
  const mid = await image("mid", project.id);
  let second: Promise<FileList> | null = null;
  // The notes have been read when somebody saves one and opens Files. The first search goes on meanwhile.
  await reading(async (read, table, ...rest) => {
    const rows = await read(table, ...rest);
    if (table === "project_notes" && !second) {
      await store.createNote({ projectId: project.id, title: "Just saved", content: mid.md });
      second = open("/api/files?kind=attachment");
      await tick();
    }
    return rows;
  }, async () => { await usageIndex(); await second; });
  const row = (await second!).files.find((f) => f.id === mid.id);
  assert.equal(row?.usedIn.length, 1, "the answer of the search that had already read the notes is not good enough");
});

test("something deleted while the search runs is found in the bin", async () => {
  const store = await getStore(), project = (await store.listProjects())[0];
  const moved = await image("moved", project.id);
  const note = await store.createNote({ projectId: project.id, title: "On its way out", content: moved.md });
  assert.equal((await store.listTrash()).length, 0, "the bin is empty when the search starts");
  const usage = await reading(async (read, table, ...rest) => {
    if (table === "project_notes") {
      for (let i = 0; i < 100; i++) await tick();   // everything else has been read by now
      await store.deleteNote(note.id);
    }
    return read(table, ...rest);
  }, () => usageIndex());
  assert.deepEqual(usage.places.get(moved.id)?.map((u) => u.type), ["bin"]);
});

test("a picture in a Drive text that was replaced or deleted is in use for as long as the Bin can bring the text back (#card1581)", async () => {
  const store = await getStore(), before = await image("before"), inFolder = await image("in a folder");
  const save = async (name: string, content: string, parentId: string | null = null) =>
    assert.equal((await driveDoc.POST(new Request("http://x/api/drive/doc", { method: "POST", headers: { [PRINCIPAL_HEADER]: WRITER }, body: JSON.stringify({ name, content, parentId }) }))).status, 201);
  await save("notes.md", `The plan ${before.md}`);
  await save("notes.md", "Without the picture");
  const folder = await store.createDriveFolder({ parentId: null, name: "Old plans" });
  await save("deep.md", inFolder.md, folder.id);
  await store.deleteDriveNode(folder.id);
  const usage = await usageIndex(), where = (id: string) => usage.places.get(id)?.map((u) => `${u.type}: ${u.label}`);
  assert.deepEqual([where(before.id), where(inFolder.id)], [["bin: Bin: notes.md"], ["bin: Bin: Old plans"]]);
});

test("a place without a title is named by its first words, without the signs of Markdown (#card1795)", async () => {
  const store = await getStore(), shop = await store.createProject({ name: "Marks", slug: "marks" }), pic = await image("marks"), projectId = shop.id;
  await store.addMemory({ projectId, content: `**Rule**: ask \`phd\` first ${pic.md}`, author: "ai" });
  await store.addSopStep({ projectId, text: `**Read** the \`README\` ${pic.md}` });
  await store.addLog({ projectId, actor: "ai", action: `**Done**: the sign-in page ${pic.md}` });
  const labels = (await usageIndex()).places.get(pic.id)!.map((u) => u.label);
  for (const shown of ["Rule: ask phd first", "SOP 1: Read the README", "Done: the sign-in page"]) assert.ok(labels.some((l) => l.startsWith(shown)), `${shown} in ${JSON.stringify(labels)}`);
});

test("after a failure nothing more is read", async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => ({ id: `log-${i}`, project_id: null, actor: "ai", action: "a step" }));
  await (await raw()).d.write(rows.map((row): RowOp => ({ op: "insert", table: "project_log", row })));
  let inLog = false, known = false, late = 0;
  await assert.rejects(reading(async (read, table, ...rest) => {
    if (known) late++;
    if (table === "project_log") { inLog = true; for (let i = 0; i < 1000 && !known; i++) await tick(); }   // in the middle of a table of two pages
    else if (inLog) { setImmediate(() => { known = true; }); throw new Error("deadline exceeded"); }
    return read(table, ...rest);
  }, () => usageIndex()), /table failed \(deadline exceeded\)/);
  assert.equal(late, 0, "the answer is lost, and every row is billed");
});

test("tables are read side by side, a few at a time", async () => {
  let now = 0, most = 0;
  await reading(async (read, ...args) => {
    most = Math.max(most, ++now);
    await tick();
    try { return await read(...args); } finally { now--; }
  }, () => usageIndex());
  assert.ok(most > 1, "one after another, as it was");
  assert.ok(most <= 6, `${most} at once: a small server has to hold every page that is being searched`);
});

test("a picture whose record has no time stands last, and the page opens for everybody (#card1655)", async () => {
  const [shop] = await (await getStore()).listProjects(), pic = await image("no time", shop.id), docs = await getDocStore();
  const { createdAt, ...rest } = (await docs.get<{ createdAt?: string }>(ATTACHMENTS, pic.id))!;
  assert.ok(createdAt);
  await docs.set(ATTACHMENTS, pic.id, rest);
  const { files } = await list();
  assert.deepEqual([files.at(-1)?.id, files.at(-1)?.createdAt], [pic.id, ""]);
  assert.equal((await open("/api/files")).files.at(-1)?.id, pic.id);
  // The page counts it among the unused ones, and nobody knows how old it is.
  await cleanAttachments({ olderThanDays: 1 });
  assert.ok(await docs.get(ATTACHMENTS, pic.id), "the nightly run leaves it");
  await cleanAttachments({ olderThanDays: 0 });
  assert.equal(await docs.get(ATTACHMENTS, pic.id), null, "Delete unused takes it along");
});
