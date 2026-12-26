import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Storage } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";
import { resetConfigCache } from "../src/lib/config";
import { MemoryDocStore } from "../src/lib/store/docsMemory";
import { MemoryRows } from "../src/lib/store/memoryRows";
import { FsObjectStore } from "../src/lib/store/fsObjects";
import { GcsObjectStore } from "../src/lib/store/gcsObjects";
import { closeFirestore, firestore } from "../src/lib/store/firestore/client";
import { FirestoreDocStore } from "../src/lib/store/firestore/docs";
import { FirestoreRows } from "../src/lib/store/firestore/rows";
import type { DocStore } from "../src/lib/store/docs";
import { openSqlite } from "../src/lib/store/sqlite/db";
import { SqliteDocStore } from "../src/lib/store/sqlite/docs";
import { SqliteRows } from "../src/lib/store/sqlite/rows";
import { PgDocStore } from "../src/lib/store/postgres/docs";
import { PgRows } from "../src/lib/store/postgres/rows";
import { PG_SKIP, PG_URL, freshPg } from "./pgHarness";
import type { Row, RowDriver } from "../src/lib/store/rows";
import type { ObjectStore } from "../src/lib/store/types";

/*
  Cursor walks and bounded reads in the store — on every backend (memory, SQLite, and PostgreSQL
  when PHD_TEST_DATABASE_URL names a throwaway database).

  >>> WHY (security review, round two): the Files usage scan read whole tables by OFFSET (Firestore
  bills every skipped row: ~N²/(2·page) reads per table) and paged Claude sessions by their start
  time, which a caller writes — 200 sessions sharing one start time made the Files page and the
  daily clean-up fail for good. It also downloaded every Drive text file whole. The store now walks
  by document id (`DocQuery.afterId`, `RowDriver.readAfter`) and can read the head of an object
  (`ObjectStore.getHead`); these pin the contract on memory/filesystem and, when the emulators are
  running, on Firestore and Cloud Storage:

    FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 STORAGE_EMULATOR_HOST=http://127.0.0.1:4443 node … --test test/secData2Store.test.ts
*/

const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST;
const GCS = process.env.STORAGE_EMULATOR_HOST;
if (FIRESTORE) {
  process.env.PHD_GCP_PROJECT = "demo-phd";
  delete process.env.PHD_FIRESTORE_DATABASE;
}
after(async () => { if (FIRESTORE) await closeFirestore(); });

/** A fresh namespace per Firestore test, deleted afterwards. */
async function freshPrefix(): Promise<() => Promise<void>> {
  process.env.PHD_FIRESTORE_PREFIX = `t${randomBytes(7).toString("hex")}`;
  resetConfigCache();
  const prefix = process.env.PHD_FIRESTORE_PREFIX;
  return async () => {
    const db = firestore();
    for (const c of await db.listCollections()) if (c.id.startsWith(`${prefix}_`)) await db.recursiveDelete(c);
  };
}

const docBackends: Array<{ name: string; skip?: string; make(): Promise<{ docs: DocStore; close(): Promise<void> }> }> = [
  { name: "memory", make: async () => ({ docs: new MemoryDocStore(), close: async () => {} }) },
  {
    name: "firestore", skip: FIRESTORE ? undefined : "FIRESTORE_EMULATOR_HOST is not set",
    make: async () => ({ docs: new FirestoreDocStore(), close: await freshPrefix() }),
  },
  {
    name: "sqlite",
    make: async () => { const db = await openSqlite(":memory:"); return { docs: new SqliteDocStore(() => Promise.resolve(db)), close: async () => db.close() }; },
  },
  {
    name: "postgres", skip: PG_URL ? undefined : PG_SKIP,
    make: async () => { const h = await freshPg("walk"); return { docs: new PgDocStore(() => Promise.resolve(h.db)), close: h.close }; },
  },
];

for (const b of docBackends) {
  test(`${b.name} DocStore: afterId walks every document once, in id order, whatever the field values`, { skip: b.skip }, async () => {
    const { docs, close } = await b.make();
    try {
      // 450 documents that all share the value a field-cursor would page on.
      const ids = Array.from({ length: 450 }, (_, i) => `s${String((i * 7919) % 450).padStart(4, "0")}`);
      for (let i = 0; i < ids.length; i += 150) {
        await Promise.all(ids.slice(i, i + 150).map((id) => docs.set("claudeSessions", id, { startedAt: "2026-01-01T00:00:00.000Z", kind: id < "s0200" ? "a" : "b" })));
      }
      const seen: string[] = [];
      for (let after = ""; ; ) {
        const page = await docs.query("claudeSessions", { afterId: after, limit: 200 });
        seen.push(...page.map((d) => d.id));
        if (page.length < 200 || seen.length > ids.length) break;   // (the guard: a cursor that does not move must fail, not spin)
        after = page[page.length - 1].id;
      }
      assert.deepEqual(seen, [...ids].sort());
      // with an equality filter, still in id order
      const bs = await docs.query("claudeSessions", { where: [["kind", "==", "b"]], afterId: "s0300", limit: 5 });
      assert.deepEqual(bs.map((d) => d.id), ["s0301", "s0302", "s0303", "s0304", "s0305"]);
      // a cursor only makes sense in id order
      await assert.rejects(docs.query("claudeSessions", { afterId: "s0001", orderBy: ["startedAt", "asc"] }), /afterId pages in document-id order/);
      await assert.rejects(docs.query("claudeSessions", { afterId: "s0001", where: [["startedAt", ">", "2025"]] }), /afterId pages in document-id order/);
      await assert.rejects(docs.query("claudeSessions", { afterId: "../x" }), /invalid afterId/);
    } finally {
      await close();
    }
  });
}

const rowBackends: Array<{ name: string; skip?: string; make(): Promise<{ d: RowDriver; close(): Promise<void> }> }> = [
  { name: "memory", make: async () => ({ d: new MemoryRows(), close: async () => {} }) },
  {
    name: "firestore", skip: FIRESTORE ? undefined : "FIRESTORE_EMULATOR_HOST is not set",
    make: async () => {
      const close = await freshPrefix();
      const d = new FirestoreRows();
      await d.init();
      return { d, close };
    },
  },
  {
    name: "sqlite",
    make: async () => { const db = await openSqlite(":memory:"); return { d: new SqliteRows(() => Promise.resolve(db)), close: async () => db.close() }; },
  },
  {
    name: "postgres", skip: PG_URL ? undefined : PG_SKIP,
    make: async () => { const h = await freshPg("walk"); return { d: new PgRows(() => Promise.resolve(h.db)), close: h.close }; },
  },
];

for (const b of rowBackends) {
  test(`${b.name} rows: readAfter walks a table by key — no row skipped when rows before the cursor go, nothing billed twice`, { skip: b.skip }, async () => {
    const { d, close } = await b.make();
    try {
      const rows: Row[] = Array.from({ length: 1234 }, (_, i) => ({ id: `log-${String(i).padStart(5, "0")}`, project_id: "p1", actor: "ai", action: `line ${i}`, session_id: null, created_at: "2026-01-01T00:00:00.000Z" }));
      await d.writeAll("project_log", rows);
      const got: string[] = [];
      let pages = 0;
      for (let after: string | null = null; ; ) {
        const page = await d.readAfter("project_log", after, 500);
        pages++;
        got.push(...page.map((r) => String(r.id)));
        // Someone deletes rows the walk has already passed — with an offset, the next page would slide past rows.
        if (pages === 1) await d.write([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ op: "delete" as const, table: "project_log", id: `log-${String(n).padStart(5, "0")}` })));
        if (page.length < 500 || pages > 5) break;
        after = String(page[page.length - 1].id);
      }
      assert.equal(pages, 3, "1,234 rows in pages of 500 is three reads — no overlap, no step back");
      assert.deepEqual(got, rows.map((r) => String(r.id)), "every row once, in key order, although rows before the cursor were deleted mid-walk");
      assert.deepEqual((await d.readAfter("project_log", "log-01232", 10)).map((r) => r.id), ["log-01233"]);
      assert.deepEqual(await d.readAfter("project_log", "log-99999", 10), []);
      assert.deepEqual(await d.readAfter("no_such_table", null, 10), []);
      assert.deepEqual(await d.readAfter("project_log", "log-01232", 10, { omit: ["action", "created_at"] }), [{ id: "log-01233", project_id: "p1", actor: "ai", session_id: null }]);
    } finally {
      await close();
    }
  });
}

/* ── the head of an object ── */

const objBackends: Array<{ name: string; skip?: string; make(): Promise<{ store: ObjectStore; close(): Promise<void> }> }> = [
  {
    name: "fs",
    make: async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "phd-secdata2-objects-"));
      return { store: new FsObjectStore(dir), close: () => rm(dir, { recursive: true, force: true }) };
    },
  },
  {
    name: "gcs", skip: GCS ? undefined : "STORAGE_EMULATOR_HOST is not set",
    make: async () => {
      const raw = new Storage({ projectId: "demo-phd", authClient: new PassThroughClient() });
      const bucket = `phd-test-${randomBytes(8).toString("hex")}`;
      await raw.createBucket(bucket);
      return {
        store: new GcsObjectStore({ bucket, projectId: "demo-phd" }),
        close: async () => { await raw.bucket(bucket).deleteFiles({ force: true }); await raw.bucket(bucket).delete(); },
      };
    },
  },
];

for (const b of objBackends) {
  test(`${b.name} objects: getHead reads only the first bytes asked for`, { skip: b.skip }, async () => {
    const { store, close } = await b.make();
    try {
      const big = Buffer.alloc(3 * 1024 * 1024, 0x61);
      big.write("![x](/api/uploads/head-image.png)", 0);
      await store.put("drive/big.md", big);
      const head = await store.getHead("drive/big.md", 1024);
      assert.equal(head?.length, 1024);
      assert.ok(head?.toString("utf8").startsWith("![x](/api/uploads/head-image.png)"));
      await store.put("drive/small.md", "short");
      assert.equal((await store.getHead("drive/small.md", 1024))?.toString("utf8"), "short", "a smaller object comes back whole");
      await store.put("drive/empty.md", "");
      assert.equal((await store.getHead("drive/empty.md", 1024))?.length, 0);
      assert.equal(await store.getHead("drive/missing.md", 1024), null);
    } finally {
      await close();
    }
  });
}

/* ── D8: a refused Firestore says where the role is granted ── */

test("a PERMISSION_DENIED from Firestore names the database and the IAM condition the deploy grants the role through", async () => {
  const saved = { p: process.env.PHD_GCP_PROJECT, d: process.env.PHD_FIRESTORE_DATABASE, h: process.env.FIRESTORE_EMULATOR_HOST };
  process.env.PHD_GCP_PROJECT = "acme-prod";
  process.env.PHD_FIRESTORE_DATABASE = "phd-db";
  resetConfigCache();
  try {
    const denied = Object.assign(new Error("7 PERMISSION_DENIED: Missing or insufficient permissions."), { code: 7 });
    const docMsg = (new FirestoreDocStore() as unknown as { explain(a: string, e: unknown): Error }).explain("read users/u1", denied).message;
    assert.match(docMsg, /roles\/datastore\.user on database "phd-db", granted through an IAM condition \(resource\.name == "projects\/acme-prod\/databases\/phd-db"\)/);
    assert.doesNotMatch(docMsg, /on project/);

    // The row driver: a client whose every read is refused.
    const g = globalThis as unknown as { __phdFirestore?: { db: unknown; key: string } };
    const held = g.__phdFirestore;
    const refuse = { get: async () => { throw denied; } };
    g.__phdFirestore = { key: `acme-prod|phd-db|${process.env.FIRESTORE_EMULATOR_HOST ?? ""}`, db: { collection: () => ({ doc: () => refuse }) } };
    try {
      await assert.rejects(new FirestoreRows().get("projects", "p1"), /roles\/datastore\.user\) on database "phd-db", granted through an IAM condition \(resource\.name == "projects\/acme-prod\/databases\/phd-db"\)/);
    } finally {
      g.__phdFirestore = held;
    }
  } finally {
    for (const [k, v] of [["PHD_GCP_PROJECT", saved.p], ["PHD_FIRESTORE_DATABASE", saved.d]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetConfigCache();
  }
});

