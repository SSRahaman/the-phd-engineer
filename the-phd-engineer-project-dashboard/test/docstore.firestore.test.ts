import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Timestamp } from "@google-cloud/firestore";
import { resetConfigCache } from "../src/lib/config";
import type { DocData, DocQuery, DocRow, DocValue } from "../src/lib/store/docs";
import { MemoryDocStore } from "../src/lib/store/docsMemory";
import { firestore, closeFirestore, docCollection } from "../src/lib/store/firestore/client";
import { FirestoreDocStore, missingFirestoreIndexes, type FirestoreDocStoreOptions } from "../src/lib/store/firestore/docs";
import { conformance } from "./docstoreConformance";

/*
  The Firestore DocStore adapter against the Firestore EMULATOR.

  >>> WHY the emulator and not a mock: the adapter's whole job is to make Firestore's own
  semantics (type-bracketed inequalities, null handling, index order, transactions, listeners)
  equal the contract in docs.ts. A mock would only prove the adapter agrees with the mock.

  >>> WHY everything runs twice (native / fallback): in production a query either has its
  composite index (served by Firestore) or does not yet (equality filters on the server, the rest
  in memory). Both must return the same rows in the same order — and the emulator never asks for
  an index, so the fallback is forced through the adapter's test-only `failNativeQuery` hook.

  Run it:   FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 node … --test test/docstore.firestore.test.ts
  Without the variable every test here is SKIPPED — `npm test` needs no emulator.
*/

const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST;

if (!EMULATOR) {
  test("firestore DocStore (emulator)", { skip: "FIRESTORE_EMULATOR_HOST is not set — start the Firestore emulator to run the Firestore DocStore tests" }, () => {});
} else {
  // A `demo-` project (the emulator's "can never be a real project" convention) and the default database.
  process.env.PHD_GCP_PROJECT = "demo-phd";
  delete process.env.PHD_FIRESTORE_DATABASE;
  type Store = FirestoreDocStore;
  type Options = FirestoreDocStoreOptions;

  // the adapter warns once per missing index — collected here instead of flooding the test output
  const warnings: string[] = [];
  const realWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };

  after(async () => {
    console.warn = realWarn;
    await closeFirestore();   // the gRPC channel would keep the process alive
  });

  /** A brand-new namespace: every test (and every conformance case) gets its own collection prefix. */
  const freshPrefix = (): string => {
    const prefix = `t${randomBytes(7).toString("hex")}`;
    process.env.PHD_FIRESTORE_PREFIX = prefix;
    resetConfigCache();
    return prefix;
  };
  const wipe = async (docs: Store): Promise<void> => {
    for (const coll of await docs.collections()) await docs.deleteWhere(coll);
  };
  const indexMissing = (): Error => Object.assign(
    new Error("9 FAILED_PRECONDITION: The query requires an index. You can create it here: https://console.firebase.google.com/v1/r/project/demo-phd/firestore/indexes?create_composite=Abc123"),
    { code: 9 },
  );
  const FALLBACK: Options = { failNativeQuery: () => indexMissing() };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (cond: () => boolean, ms = 8000): Promise<void> => {
    const until = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > until) throw new Error("timed out waiting for the listener");
      await sleep(25);
    }
  };

  const t = (name: string, fn: (docs: Store, prefix: string) => Promise<void>, opts: Options = {}) =>
    test(`firestore: ${name}`, async () => {
      const prefix = freshPrefix();
      const docs = new FirestoreDocStore(opts);
      try { await fn(docs, prefix); } finally { await wipe(docs); }
    });

  /* ── adapter-specific behaviour (first: the missing-index registry is capped, and the suites below fill it) ── */

  t("a simulated missing index falls back, and is recorded and warned about exactly once", async (docs, prefix) => {
    for (const [id, user, at] of [["a", "u1", "2026-01-01"], ["b", "u1", "2026-01-03"], ["c", "u2", "2026-01-02"]] as const) {
      await docs.set("events", id, { user, at });
      await docs.set("turns/p1", id, { user, at });
      await docs.set("turns/p2", id, { user, at });
    }
    const q: DocQuery = { where: [["user", "==", "u1"]], orderBy: ["at", "desc"] };
    const before = warnings.length;
    for (let i = 0; i < 3; i++) assert.deepEqual((await docs.query("events", q)).map((d) => d.id), ["b", "a"]);
    assert.deepEqual((await docs.query("turns/p1", q)).map((d) => d.id), ["b", "a"]);
    assert.deepEqual((await docs.query("turns/p2", q)).map((d) => d.id), ["b", "a"]);

    const mine = missingFirestoreIndexes().filter((m) => m.collectionGroup === `${prefix}_x_events` || (m.collectionGroup === "rows" && m.collection === "turns/*"));
    assert.equal(mine.length, 2, "one entry per distinct index — repeated queries and sibling partitions share one");
    const flat = mine.find((m) => m.collection === "events")!;
    assert.deepEqual(flat.fields, [["user", "asc"], ["at", "desc"]]);
    assert.equal(flat.url, "https://console.firebase.google.com/v1/r/project/demo-phd/firestore/indexes?create_composite=Abc123");
    assert.deepEqual(missingFirestoreIndexes(flat.at).filter((m) => mine.includes(m)), mine, "a check that began before the last query counts both");
    assert.ok(!missingFirestoreIndexes(performance.now()).some((m) => mine.includes(m)), "one that begins now counts neither");
    assert.equal(warnings.length - before, 2, "one console.warn per distinct index");
    assert.match(warnings[before], /missing composite index/);
  }, FALLBACK);

  test("firestore: only FAILED_PRECONDITION falls back — any other error is thrown", async () => {
    const prefix = freshPrefix();
    const plain = new FirestoreDocStore();
    try {
      await plain.set("events", "a", { user: "u1" });
      const recorded = missingFirestoreIndexes().length;
      const failing = (code: number, message: string) => new FirestoreDocStore({ failNativeQuery: () => Object.assign(new Error(message), { code }) });
      await assert.rejects(() => failing(14, "14 UNAVAILABLE: the backend is down").query("events"), /UNAVAILABLE.*the backend is down/);
      await assert.rejects(() => failing(4, "4 DEADLINE_EXCEEDED: too slow").query("events", { where: [["user", "==", "u1"]] }), /DEADLINE_EXCEEDED/);
      await assert.rejects(() => failing(7, "7 PERMISSION_DENIED: Missing or insufficient permissions.").query("events"), /roles\/datastore\.user/);
      await assert.rejects(() => failing(5, "5 NOT_FOUND: The database (default) does not exist for project demo-phd").query("events"), /database "\(default\)".*deploy script/);
      await assert.rejects(() => failing(14, "14 UNAVAILABLE: down").deleteWhere("events", { where: [["user", "==", "u1"]] }), /UNAVAILABLE/);
      assert.equal(missingFirestoreIndexes().length, recorded, "nothing but a missing index is recorded");
      assert.ok(!missingFirestoreIndexes().some((m) => m.collectionGroup === `${prefix}_x_events`));
      assert.deepEqual((await plain.query("events")).map((d) => d.id), ["a"], "the document was never touched");
    } finally { await wipe(plain); }
  });

  t("the reserved field _j is refused on every write path", async (docs) => {
    await assert.rejects(() => docs.set("things", "a", { _j: "x" }), /"_j" is a reserved field name/);
    await assert.rejects(() => docs.create("things", "a", { ok: 1, _j: { a: 1 } }), /reserved/);
    assert.equal(await docs.get("things", "a"), null, "nothing was written");
    await docs.set("things", "a", { ok: 1 });
    await assert.rejects(() => docs.patch("things", "a", { _j: null }), /reserved/);
    await assert.rejects(() => docs.increment("things", "a", "_j"), /reserved/);
    assert.deepEqual(await docs.get("things", "a"), { id: "a", ok: 1 });
    assert.deepEqual(await docs.query("things", { where: [["_j", "==", "x"]] }), [], "and it can never be matched");
    assert.deepEqual(await docs.query("things", { orderBy: ["_j", "asc"] }), []);
  });

  t("the stored document: scalars native, everything else packed into _j, expireAt a real Timestamp", async (docs) => {
    const at = "2031-05-06T07:08:09.000Z";
    const long = "x".repeat(1001);
    await docs.set("ttl", "a", { n: 1.5, s: "short", edge: "y".repeat(1000), b: false, z: null, expireAt: at, obj: { k: [[1], [2]] }, list: [1, 2], long, __odd__: 7, "dotted.name": 8 });
    const raw = (await firestore().collection(docCollection("ttl")).doc("a").get()).data()!;
    assert.deepEqual(Object.keys(raw).sort(), ["_j", "b", "edge", "expireAt", "n", "s", "z"]);
    assert.ok(raw.expireAt instanceof Timestamp, "expireAt must be a Firestore timestamp — a TTL policy ignores strings");
    assert.equal(raw.expireAt.toMillis(), Date.parse(at));
    assert.equal(typeof raw._j, "string");
    assert.deepEqual(JSON.parse(raw._j as string), { obj: { k: [[1], [2]] }, list: [1, 2], long, __odd__: 7, "dotted.name": 8 });
    assert.deepEqual(await docs.get("ttl", "a"), { id: "a", n: 1.5, s: "short", edge: "y".repeat(1000), b: false, z: null, expireAt: at, obj: { k: [[1], [2]] }, list: [1, 2], long, __odd__: 7, "dotted.name": 8 });

    await docs.set("ttl", "plain", { n: 1 });
    assert.ok(!("_j" in (await firestore().collection(docCollection("ttl")).doc("plain").get()).data()!), "no packed field when there is nothing to pack");

    await docs.set("ttl/p1", "a", { expireAt: null, v: 1 });
    const part = (await firestore().collection(docCollection("ttl")).doc("p1").collection("rows").doc("a").get()).data()!;
    assert.deepEqual(part, { expireAt: null, v: 1 }, "a partition lives in <collection>/<partition>/rows; a null expireAt stays null");

    await assert.rejects(() => docs.set("ttl", "bad", { expireAt: "next tuesday" }), /ttl\/bad: expireAt must be an ISO-8601/);
    await assert.rejects(() => docs.set("ttl", "bad", { expireAt: 1_900_000_000 }), /expireAt must be/);
    await assert.rejects(() => docs.patch("ttl", "a", { expireAt: { at } }), /expireAt must be/);
    assert.equal(await docs.get("ttl", "bad"), null);

    // not natively queryable (it is a timestamp there) — but a query on it still answers like every other backend
    await docs.set("ttl", "later", { expireAt: "2040-01-01T00:00:00.000Z" });
    assert.deepEqual((await docs.query("ttl", { where: [["expireAt", ">", "2035-01-01T00:00:00.000Z"]] })).map((d) => d.id), ["later"]);
    assert.deepEqual((await docs.query("ttl", { where: [["__odd__", "==", 7]] })).map((d) => d.id), ["a"]);
  });

  t("a document over 900,000 bytes is refused, naming the collection and id", async (docs) => {
    await assert.rejects(() => docs.set("big", "huge", { text: "x".repeat(950_000) }), /big\/huge: the document is \d+ bytes — over the 900000-byte limit/);
    await assert.rejects(() => docs.create("big/p1", "huge", { a: "é".repeat(460_000) }), /big\/p1\/huge.*900000/, "bytes are counted, not characters");
    assert.equal(await docs.get("big", "huge"), null);
    await docs.set("big", "grows", { a: "x".repeat(500_000) });
    await assert.rejects(() => docs.patch("big", "grows", { b: "x".repeat(500_000) }), /big\/grows.*900000/);
    assert.deepEqual(Object.keys((await docs.get("big", "grows"))!).sort(), ["a", "id"], "the refused patch changed nothing");
    await docs.set("big", "fits", { text: "x".repeat(890_000) });
    assert.equal((await docs.get<{ text: string }>("big", "fits"))?.text.length, 890_000);
  });

  t("watch delivers documents written after subscribing, in order, and nothing after unsubscribe", async (docs) => {
    await docs.set("live", "old", { seq: 5, note: "at the cursor — not delivered" });
    await docs.set("live", "first", { seq: 6, payload: { deep: [[1]] } });
    await docs.set("live/other", "x", { seq: 99 });
    const got: DocRow[] = [];
    const batches: number[] = [];
    const stop = docs.watch("live", "seq", 5, (rows) => { batches.push(rows.length); got.push(...rows); });
    try {
      await waitFor(() => got.length === 1);
      assert.deepEqual(got[0], { id: "first", seq: 6, payload: { deep: [[1]] } }, "what is already stored after the cursor arrives first, decoded");
      await docs.set("live", "c", { seq: 12 });
      await docs.set("live", "a", { seq: 13, big: "z".repeat(3000) });
      await docs.set("live", "b", { seq: 14 });
      await waitFor(() => got.length === 4);
      assert.deepEqual(got.map((d) => d.seq), [6, 12, 13, 14]);
      assert.deepEqual(got.map((d) => d.id), ["first", "c", "a", "b"]);
      assert.equal((got[2] as DocRow<{ big: string }>).big.length, 3000);

      await docs.patch("live", "c", { seq: 12, touched: true });
      await docs.delete("live", "b");
      await docs.set("live", "low", { seq: 1 });
      await docs.set("live", "d", { seq: 15 });
      await waitFor(() => got.length === 5);
      assert.equal(got[4].id, "d", "a modified, a deleted and a below-the-cursor document are not news");
    } finally { stop(); }
    stop();   // idempotent
    await docs.set("live", "late", { seq: 100 });
    await sleep(400);
    assert.equal(got.length, 5, "nothing is delivered after unsubscribe");
    assert.ok(batches.every((n) => n > 0), "the handler is never called with nothing");
  });

  t("watch from null sees every value; a throwing handler or a bad call never reaches the caller", async (docs) => {
    await docs.set("live", "a", { at: "2026-01-01T00:00:00.000Z" });
    await docs.set("live", "n", { at: null });
    const got: string[] = [];
    const realError = console.error;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")); };
    let stop = () => {};
    try {
      stop = docs.watch("live", "at", null, (rows) => { got.push(...rows.map((r) => r.id)); throw new Error("handler bug"); });
      await waitFor(() => got.length === 1);
      await docs.set("live", "b", { at: "2026-01-02T00:00:00.000Z" });
      await waitFor(() => got.length === 2);
      assert.deepEqual(got, ["a", "b"], "the listener survives a throwing handler; an explicit null is not after null");
      assert.ok(errors.some((e) => /handler bug/.test(e)));
      assert.doesNotThrow(() => docs.watch("Bad Name", "at", null, () => {})());
      assert.doesNotThrow(() => docs.watch("live", "not a field", 1, () => {})());
    } finally { stop(); console.error = realError; }
  });

  t("collections lists flat collections and partitions that hold documents", async (docs, prefix) => {
    assert.deepEqual(await docs.collections(), []);
    await docs.set("users", "u1", { n: 1 });
    await docs.set("claudeTurns/s-1", "t1", { n: 1 });
    await docs.set("claudeTurns/s.2", "t1", { n: 1 });
    await docs.set("both", "same", { flat: true });
    await docs.set("both/same", "row", { partitioned: true });
    await docs.set("emptied/p", "x", { n: 1 });
    await docs.delete("emptied/p", "x");
    // the DataStore's tables and another workspace's documents live next door — never listed
    await firestore().collection(`${prefix}_projects`).doc("p").set({ n: 1 });
    await firestore().collection(`${prefix}other_x_users`).doc("u").set({ n: 1 });
    try {
      assert.deepEqual(await docs.collections(), ["both", "both/same", "claudeTurns/s-1", "claudeTurns/s.2", "users"]);
    } finally {
      await firestore().collection(`${prefix}_projects`).doc("p").delete();
      await firestore().collection(`${prefix}other_x_users`).doc("u").delete();
    }
  });

  /*
    >>> WHY three adapters: one adapter queues its own writes per document (see `serial` in the
    adapter), which would let these pass without Firestore ever arbitrating. Three instances
    stand in for three Cloud Run instances — the precondition and the transactions have to hold
    BETWEEN them.
  */
  const instances = (docs: Store): Store[] => [docs, new FirestoreDocStore(), new FirestoreDocStore()];

  t("30 parallel creates of one id, from three instances: exactly one wins", async (docs) => {
    const stores = instances(docs);
    const wins = await Promise.all(Array.from({ length: 30 }, (_, i) => stores[i % 3].create("race", "one", { winner: i, payload: [i] })));
    assert.equal(wins.filter(Boolean).length, 1);
    const stored = await docs.get<{ winner: number; payload: number[] }>("race", "one");
    assert.equal(wins.indexOf(true), stored?.winner);
    assert.deepEqual(stored?.payload, [stored?.winner]);
  });

  t("30 parallel increments, from three instances: 30 distinct results, final value 30", async (docs) => {
    const stores = instances(docs);
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => stores[i % 3].increment("race", "counter", "n")));
    assert.deepEqual([...results].sort((a, b) => a - b), Array.from({ length: 30 }, (_, i) => i + 1));
    assert.deepEqual(await docs.get("race", "counter"), { id: "counter", n: 30 });
    assert.equal(await docs.increment("race", "counter", "n", -2.5), 27.5);
  });

  t("20 parallel patches of distinct fields (scalar and non-scalar), from three instances, all land", async (docs) => {
    const stores = instances(docs);
    await docs.set("race", "doc", { base: true, list: ["kept"] });
    const value = (i: number): unknown => (i % 3 === 0 ? i : i % 3 === 1 ? { i, tags: [`t${i}`] } : "s".repeat(990 + i * 2));
    const ok = await Promise.all(Array.from({ length: 20 }, (_, i) => stores[i % 3].patch("race", "doc", { [`f${i}`]: value(i) })));
    assert.ok(ok.every(Boolean));
    const expected: DocData = { id: "doc", base: true, list: ["kept"] };
    for (let i = 0; i < 20; i++) expected[`f${i}`] = value(i);
    assert.deepEqual(await docs.get("race", "doc"), expected);
  });

  t("deleteWhere over 900 documents deletes them all, in batches", async (docs) => {
    const ids = Array.from({ length: 900 }, (_, i) => `d${String(i).padStart(4, "0")}`);
    for (let i = 0; i < ids.length; i += 100) {
      await Promise.all(ids.slice(i, i + 100).map((id, j) => docs.set("sweep", id, { stale: true, n: i + j })));
    }
    for (let i = 0; i < 5; i++) await docs.set("sweep", `keep${i}`, { stale: false, n: i });
    assert.equal(await docs.deleteWhere("sweep", { where: [["stale", "==", true], ["n", ">=", 0]], limit: 450 }), 450, "a limit larger than one batch");
    assert.equal((await docs.query("sweep", { where: [["stale", "==", true]] })).length, 450);
    assert.equal(await docs.deleteWhere("sweep", { where: [["stale", "==", true]] }), 450);
    assert.deepEqual((await docs.query("sweep")).map((d) => d.id), ["keep0", "keep1", "keep2", "keep3", "keep4"]);
    for (let i = 0; i < 9; i++) await Promise.all(ids.slice(i * 100, i * 100 + 100).map((id) => docs.set("sweep/part", id, { v: 1 })));
    assert.equal(await docs.deleteWhere("sweep/part"), 900, "no query → the whole partition");
    assert.equal(await docs.deleteWhere("sweep"), 5);
    assert.deepEqual(await docs.collections(), []);
  });

  /* ── the shared contract, served by Firestore and by the in-memory fallback ── */

  const harness = (name: string, opts: Options) => ({
    name,
    async make() {
      freshPrefix();
      const docs = new FirestoreDocStore(opts);
      return { docs, close: () => wipe(docs) };
    },
  });
  conformance(harness("firestore (native)", {}));
  conformance(harness("firestore (fallback)", FALLBACK));

  /* ── randomized differential: reference ≡ Firestore native ≡ Firestore fallback ── */

  test("firestore: 150 random documents × 150 random valid queries — the reference, native and fallback return identical rows in identical order", async () => {
    const seed = Number(process.env.PHD_TEST_SEED) || (randomBytes(4).readUInt32LE(0) || 1);
    // mulberry32 — tiny, seedable, good enough to shuffle test data; the seed is printed on failure
    let state = seed >>> 0;
    const rnd = (): number => {
      state = (state + 0x6d2b79f5) >>> 0;
      let x = state;
      x = Math.imul(x ^ (x >>> 15), x | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const int = (n: number) => Math.floor(rnd() * n);
    const pick = <T,>(xs: readonly T[]): T => xs[int(xs.length)];
    const chance = (p: number) => rnd() < p;

    const KINDS = ["api", "device", "web", "Ω", "😀"] as const;
    const USERS = ["u1", "u2", "u3", "u4", "u5"] as const;
    const GLYPHS = ["a", "B", "z", " ", "é", "中", "｡", "😀", "𠀀", "~", "_"] as const;
    const word = () => Array.from({ length: int(5) }, () => pick(GLYPHS)).join("");
    const stamp = () => new Date(Date.UTC(2026, 0, 1 + int(40), int(3) * 8)).toISOString();
    const num = () => pick([int(26) - 5, int(26) - 5, int(10) + 0.5, -int(4) - 0.25, 1e12 + int(3), 0]);
    const mixed = (): DocValue => pick<() => DocValue>([() => null, () => true, () => false, num, word, () => pick(USERS)])();

    const docs = new Map<string, DocData>();
    for (let i = 0; i < 150; i++) {
      const id = `${pick(["d", "D", "_", "z.", "a-"])}${String(i).padStart(3, "0")}`;
      const d: DocData = { kind: pick(KINDS), at: stamp(), title: word() };
      if (chance(0.85)) d.user = chance(0.2) ? null : pick(USERS);
      if (chance(0.8)) d.n = num();
      if (chance(0.7)) d.flag = chance(0.15) ? null : chance(0.5);
      if (chance(0.75)) d.mixed = mixed();
      if (chance(0.5)) d.payload = pick<unknown>([{ a: [[i]] }, [i, [i]], "p".repeat(1001 + i), { title: word() }]);
      docs.set(id, d);
    }
    const all = [...docs.values()];
    const FIELDS = ["kind", "user", "n", "flag", "at", "title", "mixed"] as const;
    const valueOf = (field: string): DocValue => {
      const seen = pick(all)[field];
      if (seen !== undefined && chance(0.8)) return seen as DocValue;
      return field === "n" ? num() : field === "flag" ? chance(0.5) : field === "at" ? stamp() : field === "mixed" ? mixed() : field === "kind" ? pick(KINDS) : field === "user" ? pick(USERS) : word();
    };
    const randomQuery = (): DocQuery => {
      const q: DocQuery = {};
      const where: NonNullable<DocQuery["where"]> = [];
      for (let i = int(3); i > 0; i--) { const f = pick(FIELDS); where.push([f, "==", chance(0.12) ? null : valueOf(f)]); }
      let ineq: string | null = null;
      if (chance(0.45)) {
        ineq = pick(FIELDS);
        for (let i = 1 + int(2); i > 0; i--) {
          let v = valueOf(ineq);
          while (v === null) v = valueOf(ineq);
          where.push([ineq, pick(["<", "<=", ">", ">="] as const), v]);
        }
      }
      if (where.length) q.where = where;
      if (ineq ? chance(0.5) : chance(0.6)) q.orderBy = [ineq ?? pick([...FIELDS, "absent"]), chance(0.5) ? "asc" : "desc"];
      if (chance(0.4)) q.limit = 1 + int(30);
      return q;
    };

    const reference = new MemoryDocStore();
    freshPrefix();
    const native = new FirestoreDocStore();
    const fallback = new FirestoreDocStore(FALLBACK);
    try {
      const entries = [...docs.entries()];
      for (const [id, d] of entries) await reference.set("fuzz/p", id, d);
      for (let i = 0; i < entries.length; i += 50) await Promise.all(entries.slice(i, i + 50).map(([id, d]) => native.set("fuzz/p", id, d)));

      let nonEmpty = 0;
      for (let i = 0; i < 150; i++) {
        const q = randomQuery();
        const label = `seed ${seed}, query #${i} ${JSON.stringify(q)} (re-run with PHD_TEST_SEED=${seed})`;
        const expected = await reference.query("fuzz/p", q);
        assert.deepEqual(await native.query("fuzz/p", q), expected, `native ≠ reference — ${label}`);
        assert.deepEqual(await fallback.query("fuzz/p", q), expected, `fallback ≠ reference — ${label}`);
        if (expected.length) nonEmpty++;
      }
      assert.ok(nonEmpty >= 40, `seed ${seed}: the generator must produce queries that match something (${nonEmpty}/150 did)`);
      assert.ok(missingFirestoreIndexes().length <= 200, "the missing-index registry is capped");
    } finally {
      await wipe(native);
    }
  });
}
