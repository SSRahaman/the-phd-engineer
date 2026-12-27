import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { FirestoreRows } from "../src/lib/store/firestore/rows";
import { RowStore } from "../src/lib/store/rowStore";
import { StaleDoc } from "../src/lib/store/rows";
import { standInForFirestore, type FirestoreStandIn } from "./firestoreStandIn";
import type { Row, RowOp } from "../src/lib/store/rows";

/*
  The fingerprints stored with the pages, on Firestore (#card1369).

  The promise under test: a list of pages never names a fingerprint that is not the one of the text saved
  at that time, whoever saves and on whichever server, also the release before, which knows nothing of
  fingerprints. And a text without one is read once, not at every look. storeSuite.ts holds the plain
  cases for every database; here two servers write at the same moment on purpose.
*/

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const PROJECT = "p1";
/** A page as the release before this one leaves it. */
const older = (id: string, text: string, at = "2026-01-05T10:00:00.000Z"): Row => ({ id, project_id: PROJECT, kind: "dev", title: id, content: text, app_ref: null, updated_at: at, sync_path: null, source_time: null, image_hash: null });
const insert = (row: Row): RowOp => ({ op: "insert", table: "project_docs", row });
const hashes = async (s: RowStore) => Object.fromEntries((await s.listDocHashes(PROJECT)).map((d) => [d.id, d.hash]));
const stored = (db: FirestoreStandIn, id: string) => db.docs.get("phd_project_docs/" + id)!.data;

/** Two servers over one database that holds `n` pages without a fingerprint. */
async function servers(n: number) {
  const db = standInForFirestore(), drivers = [new FirestoreRows(), new FirestoreRows()], [one, two] = drivers.map((d) => new RowStore(d));
  for (let i = 0; i < n; i += 400) await drivers[0].write(Array.from({ length: Math.min(400, n - i) }, (_, k) => insert(older(`d${i + k}`, `text ${i + k}`))));
  db.pass(5 * 60_000);
  const count = { reads: db.reads, writes: 0 };
  db.onChange = () => { count.writes++; };
  const costs = async (f: () => Promise<unknown>) => { const was = db.reads; count.writes = 0; await f(); return [db.reads - was, count.writes]; };
  return { db, one, two, drivers, costs };
}
/** Begins `work` and comes back when its first commit has reached the server. It becomes visible when `go` is called. */
async function untilCommit<T>(db: FirestoreStandIn, work: () => Promise<T>) {
  let go = () => {}, done: Promise<T> | null = null;
  await new Promise<void>((arrived, ended) => {
    db.pause = async (kind) => {
      if (kind !== "commit") return;
      db.pause = async () => {};
      arrived();
      await new Promise<void>((release) => { go = release; });
    };
    done = work();
    done.then(() => ended(new Error("it ended without a commit")), ended);
  });
  return { go, done: done! as Promise<T> };
}

test("the texts of a large project are read once, however many people look, and then never again", async () => {
  const { db, one, two, costs } = await servers(450);
  const [reads, writes] = await costs(async () => {
    const all = await Promise.all(Array.from({ length: 10 }, () => hashes(one)));
    for (const seen of all) assert.deepEqual([Object.keys(seen).length, seen.d449], [450, sha256("text 449")]);
  });
  // The list, the texts, and the driver's own look at each row it writes to. Ten people cost what one does.
  assert.ok(reads <= 3 * 450 + 10, `${reads} reads`);
  assert.equal(writes, 450);
  assert.equal((await one.getDoc("d7"))!.updatedAt, "2026-01-05T10:00:00.000Z", "the page is as old as it was");
  db.pass(5 * 60_000);
  assert.deepEqual(await costs(async () => assert.equal((await hashes(two)).d0, sha256("text 0"))), [450, 0], "another server reads its list, and no text");
  await hashes(one); db.pass(5 * 60_000);
  assert.deepEqual(await costs(() => hashes(one)), [2, 0], "and a check that finds nothing costs two reads");
});

test("a page too long for one document gets its fingerprint with one write, and its text stays whole", async () => {
  const { db, drivers, one, two, costs } = await servers(0), long = "Größe “M” ".repeat(80_000);
  await drivers[1].write([insert(older("long", long))]);
  db.pass(5 * 60_000);
  assert.ok(db.docs.has("phd_project_docs/long/blobs/content.0"), "its text is in documents of its own");
  const [, writes] = await costs(async () => assert.equal((await hashes(one)).long, sha256(long)));
  assert.equal(writes, 1, "the row, and no part of the text");
  assert.equal((await two.getDoc("long"))!.content, long);
  assert.equal(stored(db, "long").content_hash, sha256(long));
});

test("a page that is saved while its fingerprint is being stored keeps its new text, and the late fingerprint does not count", async () => {
  const { db, one, two } = await servers(3);
  const look = await untilCommit(db, () => hashes(one));
  await two.updateDoc("d1", { content: "saved meanwhile" }, "2026-01-05T10:00:00.000Z");
  look.go();
  assert.equal((await look.done).d1, sha256("text 1"), "true when it was read");
  assert.deepEqual([stored(db, "d1").content, stored(db, "d1").content_hash], ["saved meanwhile", sha256("text 1")], "the late one has landed on the newer page");
  for (const server of [one, two]) assert.equal((await hashes(server)).d1, sha256("saved meanwhile"));
});

test("a save that has begun is not refused because a fingerprint was stored meanwhile", async () => {
  const { db, one, two } = await servers(3);
  for (const save of [
    async () => { await two.updateDoc("d1", { content: "saved" }, "2026-01-05T10:00:00.000Z"); },
    () => two.deleteDoc("d2", "2026-01-05T10:00:00.000Z"),
  ]) {
    const saving = await untilCommit(db, save);
    await hashes(one); // stores what is missing, and so touches the row that is being saved
    saving.go();
    await saving.done;
    for (const id of ["d0", "d1", "d2"]) { const doc = db.docs.get("phd_project_docs/" + id); if (doc) { delete doc.data.content_hash; delete doc.data.content_hash_at; } }
  }
  assert.deepEqual(await hashes(one), { d0: sha256("text 0"), d1: sha256("saved") });
  assert.equal((await one.listTrash()).length, 1, "and the deleted page is in the Bin once");
  await assert.rejects(two.updateDoc("d1", { content: "from an old copy" }, "2026-01-05T10:00:00.000Z"), StaleDoc, "a real change is still refused");
});

test("when fingerprints cannot be stored, the answer is still right and the log says so", async (t) => {
  const { db, one, two, drivers } = await servers(3), log = t.mock.method(console, "warn", () => {});
  const look = await untilCommit(db, () => hashes(one));
  await drivers[1].write([{ op: "delete", table: "project_docs", id: "d2" }]); // the batch now names a page that is gone
  look.go();
  assert.equal((await look.done).d0, sha256("text 0"));
  assert.match(String(log.mock.calls[0]?.arguments[0]), /3 fingerprints.*read again/);
  assert.equal(stored(db, "d0").content_hash, undefined);
  assert.deepEqual(await hashes(two), { d0: sha256("text 0"), d1: sha256("text 1") }, "the next look stores the others");
  assert.equal(stored(db, "d0").content_hash, sha256("text 0"));
});

test("a first look that breaks off keeps what it has read, and the next one goes on from there", async (t) => {
  const { one, drivers, costs } = await servers(450), find = drivers[0].find.bind(drivers[0]);
  let parts = 0;
  t.mock.method(drivers[0], "find", async (...ask: Parameters<typeof find>) => {
    if (Array.isArray(ask[1]?.id) && ++parts === 3) throw new Error("the database is away");
    return find(...ask);
  });
  for (const seen of await Promise.allSettled([hashes(one), hashes(one)])) assert.match(String(seen.status === "rejected" && seen.reason), /away/);
  let next: Record<string, string> = {};
  const [, writes] = await costs(async () => { next = await hashes(one); });
  assert.deepEqual([writes, Object.keys(next).length, next.d449], [50, 450, sha256("text 449")], "two parts of 200 pages were stored already");
});

/**
 * One random run: two servers of this release and one of the release before, four people who save, delete, restore
 * and look. Each query and commit waits its turn by lot. Returns what was wrong, or null.
 */
async function run(seed: number): Promise<string | null> {
  let s = seed * 7919; const roll = (n: number) => (s = (s * 48271) % 2147483647) % n;
  const { db, drivers, one, two } = await servers(6);
  const versions = new Map<string, Array<{ at: number; is: string }>>();
  db.onChange = (path, data, at) => {
    const id = /^phd_project_docs\/([^/]+)$/.exec(path)?.[1];
    if (id) versions.set(id, [...(versions.get(id) ?? [{ at: 0, is: "absent" }]), { at, is: data ? `${data.updated_at} ${sha256(data.content as string)}` : "absent" }]);
  };
  for (let i = 0; i < 6; i++) versions.set("d" + i, [{ at: 0, is: `2026-01-05T10:00:00.000Z ${sha256("text " + i)}` }]);
  const waiting: Array<{ go: () => void; what: string; since: number }> = [];
  db.pause = (what) => new Promise((go) => { waiting.push({ go, what, since: db.clock }); });
  let made = 0, clock = Date.now(), problem: string | null = null;
  const later = () => new Date(clock += 1000).toISOString();
  const save = async () => {
    const id = "d" + roll(6), now = await one.getDoc(id), kind = roll(6), text = `text ${id} ${made++}`;
    try {
      if (!now) return void await one.restoreTrash((await one.listTrash()).find((x) => x.entityId === id)?.id ?? "none");
      if (kind < 2) await drivers[1].write([{ op: "update", table: "project_docs", id, patch: { content: text, updated_at: later() }, expectedUpdatedAt: now.updatedAt }]); // the release before
      else if (kind === 2) await one.deleteDoc(id, now.updatedAt);
      else await [one, two][roll(2)].updateDoc(id, kind === 3 ? { title: text } : { content: text }, now.updatedAt);
    } catch { /* someone was faster */ }
  };
  const look = async () => {
    const from = db.clock, seen = new Map((await [one, two][roll(2)].listDocHashes(PROJECT)).map((d) => [d.id, `${d.updatedAt} ${d.hash}`])), to = db.clock;
    for (const [id, was] of versions) {
      const possible = was.filter((v, i) => v.at <= to && (was[i + 1]?.at ?? Infinity) >= from).map((v) => v.is);
      if (!possible.includes(seen.get(id) ?? "absent")) problem ??= `seed ${seed}: ${id} is "${seen.get(id) ?? "absent"}", was ${JSON.stringify(possible)}`;
    }
  };
  let open = 4;
  for (let i = 0; i < 4; i++) void (async () => { for (let k = 0; k < 6 && !problem; k++) await (roll(2) ? save : look)(); })().finally(() => { open--; });
  while (open) {
    await new Promise(setImmediate);
    if (!waiting.length) continue;
    // Firestore's client gives up on a commit after a minute, and a kept list looks two minutes back (kept.ts).
    const late = waiting.findIndex((w) => w.what === "commit" && db.clock - w.since > 75e6);
    waiting.splice(late >= 0 ? late : roll(waiting.length), 1)[0].go();
    if (roll(6) === 0) db.pass(roll(25_000));
  }
  return problem;
}

test("no list ever names a fingerprint of another text than the one saved at that time", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (let seed = 1; seed <= 200; seed++) assert.equal(await run(seed), null);
});
