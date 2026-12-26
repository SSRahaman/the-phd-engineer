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

const { getStore, resetStores } = await import("../src/lib/store");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { saveAttachment, attachmentUrl } = await import("../src/lib/attachments");
const { saveDoc } = await import("../src/lib/resources");
const { usageIndex } = await import("../src/lib/files");
const filesRoute = await import("../src/app/api/files/route");
import type { Row, RowOp } from "../src/lib/store/rows";

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const READER = signPrincipal({ kind: "token", userId: "u_reader", name: "reader", email: null, role: "member", scopes: ["read"], tokenId: "tok_reader", deviceId: null });
const ask = (url: string) => new Request("http://x" + url, { headers: { [PRINCIPAL_HEADER]: READER } });
const open = async (url: string) => { const r = await filesRoute.GET(ask(url)); assert.equal(r.status, 200, `${r.status} ${await r.clone().text()}`); return r.json(); };

const tick = () => new Promise((r) => setImmediate(r));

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

test("a picture put into a text a second ago counts as used", async () => {
  await (await getStore()).createProject({ name: "Shop", slug: "shop" });
  const late = await image("late");
  await usageIndex();                               // somebody looked just now
  await saveDoc("gcp:cloud-run", `Use it for web apps.\n\n${late.md}`);
  assert.deepEqual((await open("/api/files?kind=attachment")).files.find((f: { id: string }) => f.id === late.id).usedIn.map((u: { label: string }) => u.label), ["Product doc: gcp:cloud-run"]);
});

test("also when another server saved the text", async () => {
  const far = await image("far"), data = await raw();
  await usageIndex();
  await data.d.write([{ op: "insert", table: "project_notes", row: { id: "note-far", project_id: null, title: "Saved elsewhere", content: far.md } }]);
  assert.equal((await open("/api/files?kind=attachment")).files.find((f: { id: string }) => f.id === far.id).usedIn.length, 1);
});

test("who asks while a search runs gets one that began afterwards", async () => {
  const store = await getStore(), project = (await store.listProjects())[0];
  const mid = await image("mid", project.id);
  let first: Promise<unknown> | null = null, second: Promise<unknown> | null = null;
  // The notes have been read when somebody saves one and opens Files. The first search goes on meanwhile.
  await reading(async (read, table, ...rest) => {
    const rows = await read(table, ...rest);
    if (table === "project_notes" && !second) {
      await store.createNote({ projectId: project.id, title: "Just saved", content: mid.md });
      second = open("/api/files?kind=attachment");
      await tick();
    }
    return rows;
  }, async () => { first = usageIndex(); await first; await second; });
  const row = ((await second!) as { files: Array<{ id: string; usedIn: unknown[] }> }).files.find((f) => f.id === mid.id);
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

test("after a failure nothing more is read", async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => ({ id: `log-${i}`, project_id: null, actor: "ai", action: "a step" }));
  await (await raw()).d.write(rows.map((row): RowOp => ({ op: "insert", table: "project_log", row })));
  let inLog = false, failed = false, late = 0;
  await assert.rejects(reading(async (read, table, ...rest) => {
    if (failed) late++;
    if (table === "project_log") { inLog = true; while (!failed) await tick(); }   // in the middle of a table of two pages
    else if (inLog) { failed = true; throw new Error("deadline exceeded"); }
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
