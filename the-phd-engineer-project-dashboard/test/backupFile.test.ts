import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { ObjectStore } from "../src/lib/store/types";

/*
  The whole backup, written from a workspace with one of everything and read back (#card1351).

  >>> WHAT A BACKUP MUST NOT DO: look whole when it is not. So most of what is here breaks something: the
  file is cut, a byte is changed, a stored file cannot be read, the list ends too early.
*/
const dir = await mkdtemp(path.join(os.tmpdir(), "phd-backup-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { fillWorkspace } = await import("./backupWorkspace");
const { getDocStore, getObjectStore, getStore, resetStores } = await import("../src/lib/store");
const { backupArchive } = await import("../src/lib/backup/export");
const { checkBackup } = await import("../src/lib/backup/check");
const { BackupError, readTar } = await import("../src/lib/backup/tar");
const { COLLECTION_PLAN, FOLDER_PLAN, TABLE_PLAN } = await import("../src/lib/backup/plan");
type Filled = Awaited<ReturnType<typeof fillWorkspace>>;

const collect = async (list: AsyncIterable<Uint8Array>) => { const all: Uint8Array[] = []; for await (const c of list) all.push(c); return Buffer.concat(all); };
/** The stores of this test, with some of the file store's answers replaced. */
const from = async (objects: Partial<ObjectStore> = {}) => {
  const real = getObjectStore();
  return { store: await getStore(), docs: await getDocStore(), dashboard: "https://phd.example.com", objects: new Proxy(real, { get: (t, k) => objects[k as keyof ObjectStore] ?? (typeof t[k as keyof ObjectStore] === "function" ? (t[k as keyof ObjectStore] as () => unknown).bind(t) : t[k as keyof ObjectStore]) }) };
};
const make = async (objects?: Partial<ObjectStore>) => collect(backupArchive(await from(objects)));
async function* pieces(b: Buffer, size = 65_536) { for (let i = 0; i < b.length || i === 0; i += size) yield b.subarray(i, i + size); }
const check = (b: Buffer) => checkBackup(pieces(b));
const names = async (b: Buffer) => { const out = new Map<string, Buffer>(); for await (const e of readTar(pieces(b))) out.set(e.name, await collect(e.body as AsyncIterable<Buffer>)); return out; };
const lines = (b: Buffer | undefined) => String(b).trimEnd().split("\n").map((l) => JSON.parse(l));

let world: Filled, tar: Buffer, whole: Map<string, Buffer>;
before(async () => { world = await fillWorkspace(); tar = await make(); whole = await names(tar); });
after(async () => { resetStores(); await rm(dir, { recursive: true, force: true }); });

test("everything that the plan takes is in the file, and the check counts the same", async () => {
  const found = await check(tar);
  for (const [table, choice] of Object.entries(TABLE_PLAN)) {
    const stored = await world.store.rawCount(table);
    assert.ok(stored > 0, `${table} is empty, so this test says nothing about it`);
    assert.equal(found.rows[table] ?? 0, "in" in choice ? stored : 0, table);
  }
  for (const [name, choice] of Object.entries(COLLECTION_PLAN)) assert.equal((found.docs[name] ?? 0) > 0, "in" in choice, name);
  for (const [folder, choice] of Object.entries(FOLDER_PLAN)) {
    const stored = [...world.files].filter(([k]) => k.startsWith(folder));
    assert.deepEqual(found.files[folder], "in" in choice ? { count: stored.length, bytes: stored.reduce((n, [, b]) => n + b.length, 0) } : undefined, folder);
  }
  for (const [key, body] of world.files) if (!key.startsWith("skills/staging/")) assert.deepEqual(whole.get(`objects/${key}`), body, key);
  assert.equal(found.dashboard, "https://phd.example.com");
  assert.ok(found.began <= found.ended && found.ended <= new Date().toISOString());
  assert.deepEqual(found.missing, []);

  // The counts for a person who opens the file are the ones that the check counted.
  const { rows, docs, files } = JSON.parse(String(whole.get("meta/summary.json")));
  const some = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).filter(([, n]) => n > 0));
  assert.deepEqual([some(rows), some(docs), files], [found.rows, found.docs, found.files]);
});

test("a row and a document come back exactly as the store has them", async () => {
  const cards = lines(whole.get("data/rows/cards/000001.ndjson"));
  assert.deepEqual(cards, await world.store.rawReadAfter("cards", null, 100));
  assert.equal(cards[0].title, "Say \"hello\" \\ 🚀");
  const docs = await getDocStore();
  const turns = [...whole.keys()].filter((n) => n.startsWith("data/docs/claudeTurns/"));
  assert.equal(turns.length, 1);
  const [{ id, d }] = lines(whole.get(turns[0]));
  assert.deepEqual({ ...d, id }, (await docs.query(turns[0].split("/").slice(2, 4).join("/")))[0]);
  // Also what was sent about a project that is in the bin.
  assert.equal([...whole.keys()].filter((n) => n.startsWith("data/docs/gitSnapshots/")).length, 2);
});

test("the plan comes first and the proof last, and the file explains itself", () => {
  const order = [...whole.keys()];
  assert.deepEqual([order.slice(0, 2), order.slice(-3)], [["meta/part.json", "README.txt"], ["meta/summary.json", "meta/index.ndjson", "meta/complete.json"]]);
  assert.equal(order.filter((n) => n.startsWith("data/rows/")).at(-1), "data/rows/counters/000001.ndjson", "a card made meanwhile may not share its number after a restore");
  assert.deepEqual(JSON.parse(String(whole.get("meta/part.json"))).plan.collections, COLLECTION_PLAN);
  const text = String(whole.get("README.txt"));
  for (const words of ["npm run backup:check", "Everyone signs in again", "credentials file", "https://phd.example.com"]) assert.ok(text.includes(words), words);
  assert.deepEqual(JSON.parse(String(whole.get("meta/summary.json"))).leftOut, [], "what the plan leaves out is not news");
  assert.deepEqual(lines(whole.get("data/docs/settings/000001.ndjson")).map((l) => l.id), ["files"], "without the results of the checks");
});

test("a Mac's tar opens it", () => {
  const listed = spawnSync("tar", ["-tzf", "-"], { input: gzipSync(tar) });
  assert.equal(listed.status, 0, listed.stderr.toString());
  assert.equal(listed.stdout.toString().trimEnd().split("\n").length, whole.size);
});

/** What the check says about a file: "whole", or why not. */
const verdict = async (b: Buffer) => { try { await check(b); return "whole"; } catch (e) { if (e instanceof BackupError) return e.kind; throw e; } };

test("a file cut at any place is not whole", async () => {
  const packed = gzipSync(tar);
  assert.equal(await verdict(packed), "whole");
  assert.equal(await verdict(tar), "whole", "Safari unpacks the outer layer by itself");
  for (let i = 1; i < 40; i++) assert.equal(await verdict(packed.subarray(0, Math.floor((packed.length * i) / 40))), "cut");
  for (const missing of [1, 4, 8, 9]) assert.equal(await verdict(packed.subarray(0, packed.length - missing)), "cut");
  for (let i = 0; i < 40; i++) assert.equal(await verdict(tar.subarray(0, Math.floor((tar.length * i) / 40))), "cut");
  await assert.rejects(check(tar.subarray(0, tar.length - 3000)), /ends after "meta\/summary\.json", before the backup was finished/);
  await assert.rejects(check(packed.subarray(0, 0)), /ends before anything can be read/);
});

test("a changed byte anywhere is found, and the file it is in is named", async () => {
  // A small workspace of its own, so that every byte can have its turn: 4 ways to go through the plain archive.
  const small = await collect(backupArchive({ ...(await from({ list: async () => [], listAfter: async () => [] })) }));
  for (let at = 0; at < small.length; at += 61) {
    const b = Buffer.from(small);
    b[at] ^= 1 << (at % 8);
    assert.notEqual(await verdict(b), "whole", `byte ${at} of ${small.length}: ${small.subarray(at - 20, at + 20).toString("latin1")}`);
  }
  const key = "drive/deep/er/and/deeper.bin", b = Buffer.from(tar);
  b[b.indexOf(world.files.get(key)!)] ^= 1;
  await assert.rejects(check(b), (e: Error) => e.message === `"objects/${key}" is not what was written: its bytes have changed.`);
  const packed = gzipSync(tar);
  for (let i = 1; i < 30; i++) { const c = Buffer.from(packed); c[Math.floor((c.length * i) / 30)] ^= 4; assert.notEqual(await verdict(c), "whole"); }
  assert.equal(await verdict(Buffer.concat([packed, Buffer.from("x")])), "damaged");
});

test("a file taken out, put in or put elsewhere is found", async () => {
  const { tarHeader, tarPadding, TAR_END } = await import("../src/lib/backup/tar");
  const pack = (list: [string, Buffer][]) => Buffer.concat([...list.flatMap(([n, b]) => [tarHeader(n, b.length, new Date(0)), b, tarPadding(b.length)]), TAR_END]);
  const all = [...whole], at = all.findIndex(([n]) => n === "objects/rich/one.txt");
  assert.equal(await verdict(pack(all)), "whole");
  await assert.rejects(check(pack(all.toSpliced(at, 1))), /"objects\/rich\/one\.txt" is missing, or not in its place/);
  await assert.rejects(check(pack(all.toSpliced(at, 0, ["objects/rich/added.txt", Buffer.from("x")]))), BackupError);
  await assert.rejects(check(pack(all.toSpliced(at, 2, all[at + 1], all[at]))), BackupError);
  await assert.rejects(check(pack([...all, ["objects/rich/late.txt", Buffer.from("x")]])), /comes after the end/);
  await assert.rejects(check(pack(all.slice(0, -1))), (e: InstanceType<typeof BackupError>) => e.kind === "cut" && /no "meta\/complete\.json"/.test(e.message));
});

test("another kind of file, and a backup of a later format, are told apart from a damaged one", async () => {
  assert.equal(await verdict(gzipSync("just text ".repeat(100))), "other");
  assert.equal(await verdict(Buffer.from("PK\u0003\u0004".padEnd(3000, "x"))), "other");
  const later = Buffer.from(String(whole.get("meta/part.json")).replace("phd-backup/1", "phd-backup/2"));
  const { tarHeader, tarPadding, TAR_END } = await import("../src/lib/backup/tar");
  await assert.rejects(check(Buffer.concat([tarHeader("meta/part.json", later.length, new Date()), later, tarPadding(later.length), TAR_END])), /format phd-backup\/2, and this version reads phd-backup\/1\. Update the code/);
});

test("a file that is deleted meanwhile is named as missing, and the backup is whole", async () => {
  const real = getObjectStore(), lost = "rich/one.txt";
  const b = await make({ get: async (k) => (k === lost ? null : real.get(k)), stat: async (k) => (k === lost ? null : real.stat(k)) });
  const found = await check(b);
  assert.deepEqual(found.missing, [lost]);
  assert.equal(found.files["rich/"].count, 1);
});

test("a text in the Drive that is edited meanwhile is in the backup under the name its row has, with the words of now", async () => {
  const store = await getStore(), objects = getObjectStore();
  const put = async (name: string) => { const key = `drive/${name}`; await objects.put(key, `${name}, one`, "text/markdown"); return store.upsertDriveFile({ parentId: null, name: `${name}.md`, key, contentType: "text/markdown", size: 10 }); };
  const [early, late, kept] = [await put("edited-early"), await put("edited-late"), await put("not-edited")];
  const edit = async (file: typeof early) => {
    const key = `drive/z-next-${file.name}`;
    await objects.put(key, `${file.name}, two`, "text/markdown");
    await store.editDriveFile(file, { key, contentType: "text/markdown", size: 10 });
    await objects.delete(file.objectKey!);
  };
  // One is edited when the rows are written and the files are not listed yet, the other between its listing and its turn.
  const archive = await names(await make({
    listAfter: async (prefix, after, limit) => { if (prefix === "drive/" && after === null) await edit(early); return objects.listAfter(prefix, after, limit); },
    get: async (key) => { if (key === late.objectKey) await edit(late); return objects.get(key); },
  }));
  const rows = lines(archive.get("data/rows/drive_nodes/000001.ndjson")) as Array<{ id: string; object_key: string }>;
  for (const [file, words] of [[early, "edited-early.md, two"], [late, "edited-late.md, two"], [kept, "not-edited, one"]] as const)
    assert.equal(String(archive.get(`objects/${rows.find((r) => r.id === file.id)!.object_key}`)), words);
  const { missing, files } = JSON.parse(String(archive.get("meta/summary.json")));
  assert.deepEqual([missing, files["drive/"].count], [[], [...archive.keys()].filter((n) => n.startsWith("objects/drive/")).length]);
  for (const { id } of [early, late, kept]) await store.deleteDriveNode(id);
  for (const key of (await store.emptyTrash()).keys) await objects.delete(key);
});

test("a file that is there and cannot be read ends the backup, and what was written is not whole", async () => {
  const real = getObjectStore();
  const broken: Record<string, Partial<ObjectStore>> = {
    "gives nothing": { get: async (k) => (k === "rich/one.txt" ? null : real.get(k)) },
    "fails": { get: async (k) => { if (k === "rich/one.txt") throw new Error("the disk is gone"); return real.get(k); } },
    "cannot be listed": { listAfter: async (p, a, n) => { if (p === "drive/") throw new Error("the disk is gone"); return real.listAfter(p, a, n); } },
  };
  for (const [what, objects] of Object.entries(broken)) {
    const out: Uint8Array[] = [];
    await assert.rejects(async () => { for await (const c of backupArchive(await from(objects))) out.push(c); }, /could not be read|the disk is gone/, what);
    assert.equal(await verdict(Buffer.concat(out)), "cut", what);
  }
});

test("a large file is passed on as it arrives, and one that changes on the way ends the backup", async () => {
  const real = getObjectStore(), body = Buffer.alloc(9 * 1024 * 1024, "0123456789abcde\n");
  await real.put("drive/large.bin", body);
  try {
    let held = 0;
    const b = await make({ get: async (k) => { const got = await real.get(k); held = Math.max(held, got?.length ?? 0); return got; } });
    assert.ok(held < 8 * 1024 * 1024, "the large file was read whole");
    assert.deepEqual((await names(b)).get("objects/drive/large.bin"), body);
    assert.equal((await check(b)).files["drive/"].count, 3);
    // A shorter one took its place between the question for its size and the reading.
    await assert.rejects(make({ stat: async (k) => { const s = await real.stat(k); return s && k === "drive/large.bin" ? { ...s, size: s.size + 5 } : s; } }), /changed while it was read/);
  } finally { await real.delete("drive/large.bin"); }
});

test("what is in the file store and in no plan is named, not copied and not passed over", async () => {
  const real = getObjectStore(), odd = ["old-exports/a/b.txt", "old-exports/c.txt", "claude/other/x.txt", "lost.txt"];
  for (const key of odd) await real.put(key, "x");
  try {
    const b = await make({ listAfter: async (p, a, n) => p === "rich/" ? [{ key: "rich//twice.txt", size: 1, updatedAt: new Date().toISOString() }, ...(await real.listAfter(p, a, n))] : real.listAfter(p, a, n) });
    const left = (await check(b)).leftOut.map((l) => l.what);
    for (const what of ["the folder old-exports/ of the file store", "the folder claude/other/ of the file store", "the file lost.txt", "the file rich//twice.txt"]) assert.equal(left.filter((w) => w === what).length, 1, `${what} in ${left}`);
    assert.ok(![...(await names(b)).keys()].some((n) => n.includes("old-exports") || n.includes("other")));
  } finally { for (const key of odd) await real.delete(key); }
  // The look beside the known folders may fail (a disk's own hidden folder). The backup of them stands.
  const b = await make({ listAfter: async (p, a, n) => { if (!p) throw new Error("not allowed"); return real.listAfter(p, a, n); } });
  assert.match(JSON.stringify((await check(b)).leftOut), /the rest of the file store.*not allowed/);
});

test("a table and a collection that this version does not know are named, not passed over", async () => {
  const docs = await getDocStore();
  await world.store.rawWrite("flows", [{ id: "f1", title: "A map" }]);
  await docs.set("oldThings", "one", { of: "a removed feature" });
  try {
    const b = await make(), { leftOut } = await check(b);
    assert.match(leftOut.find((l) => l.what === "the table flows")?.why ?? "", /feature was removed/);
    assert.match(leftOut.find((l) => l.what === "the collection oldThings")?.why ?? "", /does not know it/);
    assert.ok(![...(await names(b)).keys()].some((n) => /flows|oldThings/.test(n)));
  } finally { await docs.delete("oldThings", "one"); }
});

test("many rows and long ones are split into files of about 8 MB, and nothing is lost at the joints", async () => {
  const rows = Array.from({ length: 1203 }, (_, i) => ({ id: `n${String(i).padStart(5, "0")}`, project_id: world.projectId, title: `Note ${i}`, content: i % 100 ? "short" : "é".repeat(1_000_000) }));
  await world.store.rawWrite("project_notes", rows);
  try {
    const b = await make(), files = [...(await names(b))].filter(([n]) => n.startsWith("data/rows/project_notes/"));
    assert.ok(files.length >= 3 && files.every(([, f]) => f.length < 11 * 1024 * 1024), files.map(([n, f]) => `${n} ${f.length}`).join());
    const all = files.flatMap(([, f]) => lines(f));
    assert.equal(all.filter((r) => r.id.startsWith("n0")).length, 1203);
    assert.equal(new Set(all.map((r) => r.id)).size, all.length);
    assert.equal((await check(b)).rows.project_notes, all.length);
  } finally { for (const r of rows) await world.store.deleteNote(r.id); await world.store.emptyTrash?.(); }
});

test("gzip and back is the same archive", () => { assert.deepEqual(gunzipSync(gzipSync(tar)), tar); });
