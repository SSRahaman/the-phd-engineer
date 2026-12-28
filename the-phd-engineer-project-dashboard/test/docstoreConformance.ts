import { test } from "node:test";
import assert from "node:assert/strict";
import type { DocStore } from "../src/lib/store/docs";

/*
  The DocStore CONFORMANCE suite — one set of assertions, run against every adapter.

  >>> WHY one suite for all adapters: sign-in, tokens, devices and synced sessions are written
  once against the DocStore interface. If the in-memory adapter the unit tests run on and
  Firestore disagreed about a null, a sort or an atomic create, the bug would only appear in
  production and never in a test. `conformance()` is the contract; an adapter that passes it is interchangeable.

  >>> WHY its own file (and NOT `*.test.ts`): `npm test` runs every `test/*.test.ts` as a test
  file. A file that only EXPORTS the suite must not match that glob — importing a test file from
  another one would register (and run) its tests twice. Adapters register themselves in
  docstore.test.ts (in-memory) and docstore.firestore.test.ts (Firestore emulator).
*/

export interface Harness { name: string; make(): Promise<{ docs: DocStore; close(): Promise<void> }> }

export function conformance(h: Harness): void {
  const t = (name: string, fn: (docs: DocStore) => Promise<void>) =>
    test(`${h.name}: ${name}`, async () => {
      const { docs, close } = await h.make();
      try { await fn(docs); } finally { await close(); }
    });

  t("get of a missing document is null; set then get round-trips with the id attached", async (docs) => {
    assert.equal(await docs.get("things", "a"), null);
    await docs.set("things", "a", { n: 1, s: "x", b: true, z: null, nested: { k: [1, 2, { d: "e" }] }, dropped: undefined });
    assert.deepEqual(await docs.get("things", "a"), { id: "a", n: 1, s: "x", b: true, z: null, nested: { k: [1, 2, { d: "e" }] } });
  });

  t("conditional patches accept exactly one writer per revision", async (docs) => {
    await docs.set("things", "draft", { revision: "first", text: "before" });
    const results = await Promise.all(["a", "b"].map(text =>
      docs.patch("things", "draft", { revision: text, text }, "first")));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await docs.patch("things", "draft", { text: "stale" }, "first"), false);
    const current = await docs.get("things", "draft");
    assert.equal(current?.text, results[0] ? "a" : "b");
  });

  t("set fully replaces; patch shallow-merges and reports a missing document", async (docs) => {
    await docs.set("things", "a", { n: 1, keep: "old" });
    await docs.set("things", "a", { n: 2 });
    assert.deepEqual(await docs.get("things", "a"), { id: "a", n: 2 });
    assert.equal(await docs.patch("things", "a", { extra: "y", n: 3 }), true);
    assert.deepEqual(await docs.get("things", "a"), { id: "a", n: 3, extra: "y" });
    assert.equal(await docs.patch("things", "missing", { n: 1 }), false);
    assert.equal(await docs.get("things", "missing"), null, "patch must not create");
  });

  t("create is atomic create-if-absent", async (docs) => {
    assert.equal(await docs.create("things", "a", { v: 1 }), true);
    assert.equal(await docs.create("things", "a", { v: 2 }), false);
    assert.deepEqual(await docs.get("things", "a"), { id: "a", v: 1 });
    const wins = await Promise.all(Array.from({ length: 8 }, (_, i) => docs.create("things", "race", { winner: i })));
    assert.equal(wins.filter(Boolean).length, 1, "exactly one concurrent create may win");
  });

  t("an id stored inside the data never shadows the document id", async (docs) => {
    await docs.set("things", "real", { id: "fake", v: 1 });
    assert.deepEqual(await docs.get("things", "real"), { id: "real", v: 1 });
  });

  t("delete removes; deleting a missing document is fine", async (docs) => {
    await docs.set("things", "a", { v: 1 });
    await docs.delete("things", "a");
    await docs.delete("things", "a");
    assert.equal(await docs.get("things", "a"), null);
  });

  t("names lists what holds something, without its parts", async (docs) => {
    await docs.set("things", "a", { v: 1 });
    await docs.set("turns/s-1", "a", { v: 1 });
    await docs.set("turns/s-2", "a", { v: 1 });
    await docs.set("empty", "a", { v: 1 });
    await docs.delete("empty", "a");
    assert.deepEqual((await docs.names!()).sort(), ["things", "turns"]);
  });

  t("collections and partitions are separate namespaces", async (docs) => {
    await docs.set("things", "a", { where: "flat" });
    await docs.set("things/p1", "a", { where: "p1" });
    await docs.set("things/p2", "a", { where: "p2" });
    assert.equal((await docs.get<{ where: string }>("things", "a"))?.where, "flat");
    assert.equal((await docs.get<{ where: string }>("things/p1", "a"))?.where, "p1");
    assert.deepEqual((await docs.query("things/p2")).map((d) => d.id), ["a"]);
    assert.equal((await docs.query("things")).length, 1, "a partition's documents are not in the flat collection");
  });

  t("query: equality, explicit null, inequality, ordering, limit", async (docs) => {
    const rows = [
      { id: "d1", kind: "api", user: "u1", at: "2026-01-01T00:00:00.000Z", n: 5, gone: null },
      { id: "d2", kind: "api", user: "u2", at: "2026-01-03T00:00:00.000Z", n: 1, gone: "2026-02-01T00:00:00.000Z" },
      { id: "d3", kind: "device", user: "u1", at: "2026-01-02T00:00:00.000Z", n: 9, gone: null },
      { id: "d4", kind: "api", user: "u1", at: "2026-01-04T00:00:00.000Z", n: 3 },   // `gone` missing on purpose
    ];
    for (const { id, ...data } of rows) await docs.set("q", id, data);
    const ids = async (q?: Parameters<DocStore["query"]>[1]) => (await docs.query("q", q)).map((d) => d.id);

    assert.deepEqual(await ids(), ["d1", "d2", "d3", "d4"], "no orderBy → document-id order");
    assert.deepEqual(await ids({ where: [["kind", "==", "api"]] }), ["d1", "d2", "d4"]);
    assert.deepEqual(await ids({ where: [["kind", "==", "api"], ["user", "==", "u1"]] }), ["d1", "d4"]);
    assert.deepEqual(await ids({ where: [["gone", "==", null]] }), ["d1", "d3"], "explicit null only — a missing field does not match");
    assert.deepEqual(await ids({ where: [["at", ">", "2026-01-02T00:00:00.000Z"]] }), ["d2", "d4"], "an inequality orders by its field");
    assert.deepEqual(await ids({ where: [["at", ">=", "2026-01-02T00:00:00.000Z"]], orderBy: ["at", "desc"] }), ["d4", "d2", "d3"]);
    assert.deepEqual(await ids({ orderBy: ["n", "asc"] }), ["d2", "d4", "d1", "d3"]);
    assert.deepEqual(await ids({ orderBy: ["n", "desc"], limit: 2 }), ["d3", "d1"]);
    assert.deepEqual(await ids({ where: [["user", "==", "u1"]], orderBy: ["at", "desc"], limit: 2 }), ["d4", "d3"], "equality + orderBy must work with or without a composite index");
    assert.deepEqual(await ids({ where: [["kind", "==", "api"], ["n", "<", 5]], orderBy: ["n", "asc"] }), ["d2", "d4"]);
    assert.deepEqual(await ids({ orderBy: ["gone", "asc"] }), ["d1", "d3", "d2"], "a document without the orderBy field is not returned; null sorts first");
    assert.deepEqual(await ids({ where: [["kind", "==", "nothing"]] }), []);
  });

  t("query: ties in orderBy break on document id, in the direction of the sort", async (docs) => {
    for (const id of ["b", "a", "c"]) await docs.set("ties", id, { rank: 1 });
    await docs.set("ties", "z", { rank: 0 });
    assert.deepEqual((await docs.query("ties", { orderBy: ["rank", "asc"] })).map((d) => d.id), ["z", "a", "b", "c"]);
    assert.deepEqual((await docs.query("ties", { orderBy: ["rank", "desc"] })).map((d) => d.id), ["c", "b", "a", "z"]);
  });

  t("increment is atomic and creates the document / field at zero", async (docs) => {
    assert.equal(await docs.increment("counters", "c", "n"), 1);
    assert.equal(await docs.increment("counters", "c", "n", 4), 5);
    await docs.set("counters", "has", { other: "kept" });
    assert.equal(await docs.increment("counters", "has", "n", 2), 2);
    assert.deepEqual(await docs.get("counters", "has"), { id: "has", other: "kept", n: 2 });
    const results = await Promise.all(Array.from({ length: 10 }, () => docs.increment("counters", "race", "n")));
    assert.deepEqual([...results].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "ten concurrent increments yield ten distinct values");
    assert.equal((await docs.get<{ n: number }>("counters", "race"))?.n, 10);
  });

  t("increment uses binary-double arithmetic, as JavaScript and Firestore do", async (docs) => {
    // (local-data.md §4, gap 22: an adapter that added in decimal would give 0.3 here.)
    assert.equal(await docs.increment("counters", "frac", "n", 0.1), 0.1);
    assert.equal(await docs.increment("counters", "frac", "n", 0.2), 0.1 + 0.2);
    assert.equal((await docs.get<{ n: number }>("counters", "frac"))?.n, 0.30000000000000004);
    assert.equal(await docs.increment("counters", "frac", "n", -0.30000000000000004), 0);
    assert.equal(await docs.increment("counters", "big", "n", 2 ** 53), 2 ** 53);
  });

  t("concurrent patches of different fields all land", async (docs) => {
    await docs.set("things", "p", { base: true });
    await Promise.all(Array.from({ length: 6 }, (_, i) => docs.patch("things", "p", { [`f${i}`]: i })));
    assert.deepEqual(await docs.get("things", "p"), { id: "p", base: true, f0: 0, f1: 1, f2: 2, f3: 3, f4: 4, f5: 5 });
  });

  t("deleteWhere deletes the matches and reports how many", async (docs) => {
    for (let i = 0; i < 5; i++) await docs.set("sweep", `s${i}`, { expiresAt: `2026-01-0${i + 1}T00:00:00.000Z`, keep: i % 2 === 0 });
    assert.equal(await docs.deleteWhere("sweep", { where: [["expiresAt", "<", "2026-01-03T00:00:00.000Z"]] }), 2);
    assert.deepEqual((await docs.query("sweep")).map((d) => d.id), ["s2", "s3", "s4"]);
    assert.equal(await docs.deleteWhere("sweep", { where: [["keep", "==", false]] }), 1);
    assert.equal(await docs.deleteWhere("sweep"), 2, "no query → the whole collection");
    assert.deepEqual(await docs.query("sweep"), []);
    assert.equal(await docs.deleteWhere("sweep"), 0);
  });

  t("count says how many documents hold these values, and reads none", async (docs) => {
    for (let i = 0; i < 5; i++) await docs.set("talks", `t${i}`, { projectId: i < 3 ? "p1" : null, open: i % 2 === 0, n: i, title: "x".repeat(3000) });
    await docs.set("talks", "bare", { n: 0 });
    await docs.set("talks/p1", "other", { projectId: "p1" });
    const cases: Array<[Record<string, string | number | boolean | null>, number]> = [[{ projectId: "p1" }, 3], [{ projectId: "p2" }, 0], [{ projectId: null }, 2], [{ projectId: "p1", open: true }, 2], [{ n: 0 }, 2], [{ n: "0" }, 0], [{ open: 1 }, 0], [{}, 6]];
    for (const [equal, want] of cases) {
      assert.equal(await docs.count("talks", equal), want, JSON.stringify(equal));
      assert.equal((await docs.query("talks", { where: Object.entries(equal).map(([field, value]) => [field, "==", value]) })).length, want, "as query finds them");
    }
    assert.equal(await docs.count("nothing", { projectId: "p1" }), 0);
    await assert.rejects(() => docs.count("talks", { id: "t1" }), /invalid query field/);
    await assert.rejects(() => docs.count("Bad Name", {}));
  });

  t("expireAt round-trips as the ISO string it was written as", async (docs) => {
    const at = "2031-05-06T07:08:09.000Z";
    await docs.set("ttl", "a", { expireAt: at, expiresAt: at });
    assert.deepEqual(await docs.get("ttl", "a"), { id: "a", expireAt: at, expiresAt: at });
    assert.equal(await docs.patch("ttl", "a", { expireAt: "2032-01-01T00:00:00.000Z" }), true);
    assert.equal((await docs.get<{ expireAt: string }>("ttl", "a"))?.expireAt, "2032-01-01T00:00:00.000Z");
    assert.equal((await docs.query<{ expireAt: string }>("ttl"))[0].expireAt, "2032-01-01T00:00:00.000Z");
  });

  t("a large document (400 KB of text) round-trips", async (docs) => {
    const big = "x".repeat(400_000);
    await docs.set("big", "a", { text: big });
    assert.equal((await docs.get<{ text: string }>("big", "a"))?.text.length, 400_000);
  });

  t("invalid collection names, ids and queries are rejected the same way everywhere", async (docs) => {
    await assert.rejects(() => docs.get("Bad Name", "a"));
    await assert.rejects(() => docs.get("things/../x", "a"));
    await assert.rejects(() => docs.get("things", "a/b"));
    await assert.rejects(() => docs.set("things", "", { v: 1 }));
    await assert.rejects(() => docs.query("things", { where: [["a", ">", 1], ["b", "<", 2]] }), /one field/);
    await assert.rejects(() => docs.query("things", { where: [["a", ">", 1]], orderBy: ["b", "asc"] }), /orderBy/);
    await assert.rejects(() => docs.query("things", { limit: 0 }));
  });

  t("patch moves a top-level field between scalar and non-scalar without leaving a stale copy", async (docs) => {
    await docs.set("things", "m", { v: 1, s: "short", keep: true });
    assert.equal(await docs.patch("things", "m", { v: { deep: [1, { x: null }] } }), true);
    assert.deepEqual(await docs.get("things", "m"), { id: "m", v: { deep: [1, { x: null }] }, s: "short", keep: true });
    assert.deepEqual(await docs.query("things", { where: [["v", "==", 1]] }), [], "the old scalar must not still be queryable");
    assert.equal(await docs.patch("things", "m", { v: 2, s: "y".repeat(5000) }), true);
    assert.deepEqual(await docs.get("things", "m"), { id: "m", v: 2, s: "y".repeat(5000), keep: true });
    assert.deepEqual((await docs.query("things", { where: [["v", "==", 2]] })).map((d) => d.id), ["m"]);
    assert.deepEqual(await docs.query("things", { where: [["s", "==", "short"]] }), [], "the old short string must not still be queryable");
    assert.equal(await docs.patch("things", "m", { s: "short again", v: [1] }), true);
    assert.deepEqual(await docs.get("things", "m"), { id: "m", v: [1], s: "short again", keep: true });
    assert.deepEqual((await docs.query("things", { where: [["s", "==", "short again"]] })).map((d) => d.id), ["m"]);
  });

  t("nested arrays and deep structures round-trip", async (docs) => {
    const data = { matrix: [[1, 2], [3]], deep: { a: [[["x"]], [], [{ b: [[null]] }]] }, empty: {}, none: [], mixed: [1, "two", false, null, { three: 3 }] };
    await docs.set("things", "nested", data);
    assert.deepEqual(await docs.get("things", "nested"), { id: "nested", ...data });
    assert.deepEqual((await docs.query("things"))[0], { id: "nested", ...data });
  });

  t("a 5,000-character top-level string round-trips", async (docs) => {
    const text = "long — ünïcödé 😀 ".repeat(300).slice(0, 5000);
    assert.equal(text.length, 5000);
    await docs.set("things", "long", { text, title: "t" });
    assert.deepEqual(await docs.get("things", "long"), { id: "long", text, title: "t" });
    assert.equal(await docs.create("things", "long2", { text }), true);
    assert.equal((await docs.get<{ text: string }>("things", "long2"))?.text, text);
  });

  t("strings order by Unicode code point (emoji, CJK, accents)", async (docs) => {
    // code-point order — NOT UTF-16 order, which would put the two astral characters before U+FF61
    const ordered = ["", "Z", "a", "z", "é", "中文", "日本", "｡", "😀", "😀a", "𠀀"];
    const shuffled = [5, 0, 9, 3, 7, 1, 10, 4, 8, 2, 6];
    for (const i of shuffled) await docs.set("uni", `d${String(i).padStart(2, "0")}`, { title: ordered[i], i });
    const titles = async (q: Parameters<DocStore["query"]>[1]) => (await docs.query<{ title: string }>("uni", q)).map((d) => d.title);
    assert.deepEqual(await titles({ orderBy: ["title", "asc"] }), ordered);
    assert.deepEqual(await titles({ orderBy: ["title", "desc"] }), [...ordered].reverse());
    assert.deepEqual(await titles({ where: [["title", ">", "中文"]] }), ["日本", "｡", "😀", "😀a", "𠀀"]);
    assert.deepEqual(await titles({ where: [["title", "<=", "｡"]], orderBy: ["title", "desc"], limit: 3 }), ["｡", "日本", "中文"]);
    assert.deepEqual(await titles({ where: [["title", "==", "😀"]] }), ["😀"]);
  });

  t("deleteWhere honours a limit (and an order)", async (docs) => {
    for (let i = 0; i < 6; i++) await docs.set("sweep", `s${i}`, { n: i });
    assert.equal(await docs.deleteWhere("sweep", { orderBy: ["n", "desc"], limit: 2 }), 2);
    assert.deepEqual((await docs.query("sweep")).map((d) => d.id), ["s0", "s1", "s2", "s3"]);
    assert.equal(await docs.deleteWhere("sweep", { limit: 1 }), 1, "no order → the first by document id");
    assert.deepEqual((await docs.query("sweep")).map((d) => d.id), ["s1", "s2", "s3"]);
    assert.equal(await docs.deleteWhere("sweep", { where: [["n", ">=", 2]], limit: 5 }), 2, "a limit above the number of matches deletes the matches");
    assert.deepEqual((await docs.query("sweep")).map((d) => d.id), ["s1"]);
  });

  t("a document with 300 top-level keys round-trips and stays queryable", async (docs) => {
    const data = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i % 3 === 0 ? i : i % 3 === 1 ? `v${i}` : { i, list: [i] }]));
    await docs.set("wide", "a", data);
    assert.deepEqual(await docs.get("wide", "a"), { id: "a", ...data });
    assert.deepEqual((await docs.query("wide", { where: [["k297", "==", 297], ["k298", "==", "v298"]] })).map((d) => d.id), ["a"]);
    assert.equal(await docs.patch("wide", "a", { k0: "changed" }), true);
    assert.deepEqual(await docs.get("wide", "a"), { id: "a", ...data, k0: "changed" });
  });
}
