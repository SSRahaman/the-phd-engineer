import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DocStore } from "../src/lib/store/docs";
import type { RowDriver } from "../src/lib/store/rows";
import type { ObjectStore } from "../src/lib/store/types";

/*
  A backup from every database and every file store (#card1351).

  How it is proved: what one backup holds is written into empty stores of another kind, and the backup of
  those must hold the same. That says two things at once. Each kind can be read to its last row, and the
  file has everything that a restore needs.
  >>> WHAT IT IS NOT: Firestore, Cloud Storage and S3 are stand-ins in this process (firestoreStandIn.ts,
  fakeGcs.ts, fakeS3.ts). PostgreSQL is not here: `npm run test:postgres` runs backupFile.test.ts on it.
*/
delete process.env.PHD_TEST_DB_BACKEND; // this file chooses its own stores (see test/backend-override.mjs)
const dir = await mkdtemp(path.join(os.tmpdir(), "phd-backup-stores-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { fillWorkspace } = await import("./backupWorkspace");
const { standInForFirestore } = await import("./firestoreStandIn");
const { startFakeGcs } = await import("./fakeGcs");
const { startFakeS3 } = await import("./fakeS3");
const { getDocStore, getObjectStore, getStore, resetStores } = await import("../src/lib/store");
const { FirestoreDocStore } = await import("../src/lib/store/firestore/docs");
const { FirestoreRows } = await import("../src/lib/store/firestore/rows");
const { FsObjectStore } = await import("../src/lib/store/fsObjects");
const { setMany } = await import("../src/lib/store/docs");
const { MemoryDocStore } = await import("../src/lib/store/docsMemory");
const { MemoryRows } = await import("../src/lib/store/memoryRows");
const { RowStore } = await import("../src/lib/store/rowStore");
const { S3ObjectStore } = await import("../src/lib/store/s3Objects");
const { openSqlite } = await import("../src/lib/store/sqlite/db");
const { SqliteDocStore } = await import("../src/lib/store/sqlite/docs");
const { SqliteRows } = await import("../src/lib/store/sqlite/rows");
const { checkBackup } = await import("../src/lib/backup/check");
const { backupArchive } = await import("../src/lib/backup/export");
const { WITHHELD_MARK } = await import("../src/lib/backup/format");
const { readTar } = await import("../src/lib/backup/tar");

type Files = Map<string, Buffer>;
const MARK = JSON.stringify(WITHHELD_MARK);

async function make(rows: InstanceType<typeof RowStore> | Awaited<ReturnType<typeof getStore>>, docs: DocStore, objects: ObjectStore): Promise<Files> {
  const all: Buffer[] = [];
  for await (const c of backupArchive({ store: rows, docs, objects, dashboard: "https://phd.example.com" })) all.push(c);
  const tar = Buffer.concat(all), files: Files = new Map();
  await checkBackup((async function* () { yield tar; })());
  for await (const entry of readTar((async function* () { yield tar; })())) {
    const parts: Buffer[] = [];
    for await (const c of entry.body) parts.push(c);
    files.set(entry.name, Buffer.concat(parts));
  }
  return files;
}
const lines = (b: Buffer) => b.toString("utf8").trimEnd().split("\n").map((l) => JSON.parse(l.replaceAll(MARK, "null")));
/** What is compared: every row and document, whatever order its fields came in, and every file. */
const content = (files: Files) => new Map([...files].flatMap(([name, body]): [string, unknown][] =>
  name.startsWith("data/") ? [[name, lines(body)]] : name.startsWith("objects/") ? [[name, body]] : []));

async function loadData(files: Files, driver: RowDriver, docs: DocStore) {
  // The driver's own start, not the store's: that one puts the first text shortcuts into an empty database.
  const store = new RowStore(driver);
  await driver.init();
  for (const [name, body] of files) {
    const [, kind, ...where] = name.split("/");
    if (!name.startsWith("data/")) continue;
    if (kind === "rows") await store.rawWrite(where[0], lines(body));
    else await setMany(docs, where.slice(0, -1).join("/"), lines(body).map(({ id, d }) => ({ id, data: d })));
  }
  return store;
}
async function loadFiles(files: Files, objects: ObjectStore) {
  for (const [name, body] of files) if (name.startsWith("objects/")) await objects.put(name.slice(8), body);
}

let first: Files;
before(async () => {
  const { store, projectId } = await fillWorkspace();
  // The index of a large project: about 4 MB of text, which Firestore keeps in pieces of 900 KB.
  const bench = (await store.rawReadAfter("projects", null, 10)).find((r) => r.id === projectId)!;
  await store.rawWrite("projects", [{ ...bench, tree_json: JSON.stringify(randomBytes(2_000_000).toString("hex")) }]);
  // One that is passed on as it arrives, and enough of them that a list has more than one page.
  await getObjectStore().put("claude/sessions/s1/large.jsonl", randomBytes(9 * 1024 * 1024));
  for (let i = 0; i < 1100; i++) await getObjectStore().put(`skills/blobs/${String(i).padStart(4, "0")}`, `blob ${i}`);
  first = await make(await getStore(), await getDocStore(), getObjectStore());
});
after(async () => { resetStores(); await rm(dir, { recursive: true, force: true }); });

test("a database in memory, in a SQLite file and in Firestore give the same backup", async () => {
  const sqlite = await openSqlite(path.join(dir, "second.db")), firestore = standInForFirestore();
  const kinds: Record<string, [RowDriver, DocStore]> = {
    memory: [new MemoryRows(), new MemoryDocStore()],
    sqlite: [new SqliteRows(() => Promise.resolve(sqlite), true), new SqliteDocStore(() => Promise.resolve(sqlite))],
    firestore: [new FirestoreRows(), new FirestoreDocStore()],
  };
  try {
    for (const [kind, [driver, docs]] of Object.entries(kinds)) {
      const store = await loadData(first, driver, docs);
      assert.deepEqual(content(await make(store, docs, getObjectStore())), content(first), kind);
    }
    assert.ok(firestore.reads > 0);
    const [stored] = (await firestore.collection("phd_projects").get()).docs;
    assert.ok((stored.data()._blobs as Record<string, number>).tree_json > 1, "the index was not kept in pieces, so this proved nothing about them");
  } finally { sqlite.close(); }
});

test("files in a folder, in S3 storage and in Cloud Storage give the same backup", async () => {
  const bucket = "phd-test-backup", key = { accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") };
  const s3 = await startFakeS3({ buckets: [bucket], ...key }), gcs = await startFakeGcs("some/prefix");
  try {
    const kinds: Record<string, ObjectStore> = {
      folder: new FsObjectStore(path.join(dir, "second")),
      s3: new S3ObjectStore({ bucket, region: s3.region, endpoint: s3.endpoint, credentials: async () => key, retries: 0 }),
      gcs: gcs.store,
    };
    for (const [kind, objects] of Object.entries(kinds)) {
      await loadFiles(first, objects);
      const second = await make(await getStore(), await getDocStore(), objects);
      assert.deepEqual([...content(second).keys()], [...content(first).keys()], kind);
      assert.deepEqual(content(second), content(first), kind);
    }
  } finally { await Promise.all([s3.close(), gcs.close()]); }
});
