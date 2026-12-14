import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The attachment listing reads EVERY record, page by page, on the real database too.

  >>> WHY a second file: test/secUploads2.test.ts proves the paging on the in-memory store. This
  one runs the same queries (document-id order with the `afterId` cursor, alone and after a
  `projectId ==` filter, which may be null) against the Firestore emulator when
  FIRESTORE_EMULATOR_HOST is set, so the queries are known to need no composite index and to page
  the same way in the cloud. Without the variable it runs on the in-memory store.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-sec-uploads2-paging-"));
if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `up2p${Date.now().toString(36)}`;
  delete process.env.PHD_FIRESTORE_DATABASE;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-uploads2-paging";
delete process.env.PHD_GCS_BUCKET;

const { getDocStore, resetStores } = await import("../src/lib/store");
const { ATTACHMENTS } = await import("../src/lib/store/collections");
const { setMany } = await import("../src/lib/store/docs");
const { listAttachments } = await import("../src/lib/attachments");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

test("listAttachments returns every record across pages, including a run of equal times longer than one query", async () => {
  // Round three: paging by createdAt could not get past 10,000 equal times; by document id there are no ties.
  const docs = await getDocStore();
  const same = "2025-02-02T00:00:00.000Z";
  const row = (id: string, createdAt: string) => ({ id, data: { key: `rich/${id}`, projectId: id.startsWith("p") ? "proj1" : null, name: id, contentType: "image/gif", size: 1, source: "paste", sessionId: null, uploadedBy: "paging", createdAt } });
  const rows = [
    // More than one query may return (10,000): one device's sync can give that many images one time.
    ...Array.from({ length: 10_050 }, (_, i) => row(`tie${String(i).padStart(5, "0")}.gif`, same)),
    ...Array.from({ length: 1250 }, (_, i) => row(`${i % 2 ? "p" : "n"}${String(i).padStart(5, "0")}.gif`, new Date(Date.parse("2025-01-01T00:00:00.000Z") + i * 1000).toISOString())),
    ...Array.from({ length: 900 }, (_, i) => row(`late${String(i).padStart(5, "0")}.gif`, new Date(Date.parse("2025-03-01T00:00:00.000Z") + i * 1000).toISOString())),
  ];
  await setMany(docs, ATTACHMENTS, rows);

  const all = await listAttachments();
  assert.equal(all.length, rows.length, "every record, once");
  assert.equal(new Set(all.map((a) => a.id)).size, rows.length);
  assert.ok(all.every((a, i) => i === 0 || all[i - 1].createdAt >= a.createdAt), "newest first");
  assert.equal((await listAttachments("proj1")).length, 625, "a project's records, read by its own equality filter");
  const none = await listAttachments(null);
  assert.equal(none.length, rows.length - 625, "the unfiled records, more than one page of them");
  assert.ok(none.every((a, i) => a.projectId === null && (i === 0 || none[i - 1].createdAt >= a.createdAt)));
});
