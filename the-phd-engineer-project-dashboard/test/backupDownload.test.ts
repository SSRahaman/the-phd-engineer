import { after, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import type { ObjectStore } from "../src/lib/store/types";

/*
  The backup on its way to the browser (#card1351): packed, no faster than the browser takes it, and over
  when the browser is gone. The files of this workspace are made up while they are read.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { checkBackup } = await import("../src/lib/backup/check");
const { backupsRunning, downloadBackup } = await import("../src/lib/backup/download");
type End = Parameters<Parameters<typeof downloadBackup>[1]>[0];

/** 60 files of 1 MB each that no program can pack smaller, and a count of how many were read. */
const FILES = 60;
const noise = randomBytes(1 << 20);
let read = 0;
async function from(more: Partial<ObjectStore> = {}) {
  const key = (i: number) => `drive/${String(i).padStart(4, "0")}`;
  const objects = {
    listAfter: async (prefix: string, after: string | null, limit: number) =>
      prefix !== "drive/" ? [] : Array.from({ length: FILES }, (_, i) => ({ key: key(i), size: noise.length, updatedAt: new Date(0).toISOString() })).filter((o) => after === null || o.key > after).slice(0, limit),
    get: async () => { read++; return noise; },
    ...more,
  } as unknown as ObjectStore;
  return { store: await getStore(), docs: await getDocStore(), objects, dashboard: "https://phd.example.com" };
}
/** Start one, and learn how it ended. */
async function start(t: TestContext, more?: Partial<ObjectStore>, giveUpMs?: number) {
  let said!: (e: End) => void;
  const ended = new Promise<End>((r) => { said = r; });
  read = 0;
  const reader = downloadBackup(await from(more), said, giveUpMs).getReader();
  t.after(() => reader.cancel().catch(() => {}));
  return { reader, ended };
}
type Reader = Awaited<ReturnType<typeof start>>["reader"];
async function* rest(reader: Reader) { for (;;) { const { done, value } = await reader.read(); if (done) return; yield value; } }
const drain = async (reader: Reader) => { let n = 0; for await (const c of rest(reader)) n += c.length; return n; };
before(async () => { await (await getStore()).createProject({ name: "Bench", slug: "bench" }); });
after(() => resetStores());

test("a download is one whole backup", async (t) => {
  const { reader, ended } = await start(t);
  assert.equal(backupsRunning(), 1);
  let bytes = 0;
  const found = await checkBackup((async function* () { for await (const c of rest(reader)) { bytes += c.length; yield c; } })());
  assert.deepEqual([found.rows.projects, found.files["drive/"]], [1, { count: FILES, bytes: FILES * noise.length }]);
  assert.deepEqual(await ended, { ok: true, bytes });
  assert.equal(backupsRunning(), 0);
});

test("nothing more is read while the browser takes nothing", async (t) => {
  // At any moment, and however slow this computer is: what was sent, the 16 files read before their turn, and
  // the few that are on their way through the packing.
  const { reader } = await start(t);
  await pause(100);
  assert.equal(read, 0, "nothing is read before the browser asks");
  let taken = 0;
  for (const until of [1, 10, 20]) {
    while (taken < until * noise.length) taken += (await reader.read()).value!.length;
    await pause(100);
    assert.ok(read <= until + 20, `${read} files of 1 MB were read, and the browser has taken ${until} MB`);
  }
});

test("reading ends when the browser goes away, and the file that was open is closed", async (t) => {
  let open = 0, closed!: () => void;
  const over = new Promise<void>((r) => { closed = r; });
  const { reader, ended } = await start(t, {
    listAfter: async (prefix, after) => (prefix === "drive/" && after === null ? [{ key: "drive/large", size: 50 * noise.length, updatedAt: new Date(0).toISOString() }] : []),
    stat: async () => ({ size: 50 * noise.length, updatedAt: new Date(0).toISOString() }) as Awaited<ReturnType<ObjectStore["stat"]>>,
    openRead: (async () => (async function* () { open++; try { for (;;) { read++; yield noise; } } finally { closed(); } })()) as unknown as ObjectStore["openRead"],
  });
  for (let i = 0; i < 40; i++) await reader.read();
  assert.equal(open, 1);
  await reader.cancel();
  assert.deepEqual([(await ended).ok, (await ended).why], [false, "the browser stopped it"]);
  await over;
  assert.ok(read < 10, `${read} MB were read for 2.5 MB`);
  assert.equal(backupsRunning(), 0);
});

test("a browser that has gone without a word is noticed", async (t) => {
  // Cloud Run does not say that the caller hung up. It only takes nothing any more.
  const { reader, ended } = await start(t, {}, 150);
  await reader.read();
  assert.deepEqual([(await ended).ok, (await ended).why], [false, "the browser took nothing for some minutes"]);
  assert.equal(backupsRunning(), 0);
  await assert.rejects(drain(reader), /took nothing/, "what is left must not look like the end of a file");
});

test("a failure in the middle breaks the download off, it does not end it", async (t) => {
  const { reader, ended } = await start(t, { get: async () => { if (++read > 30) throw new Error("the disk is gone"); return noise; } });
  await assert.rejects(drain(reader), /the disk is gone/);
  assert.deepEqual([(await ended).ok, (await ended).why], [false, "the disk is gone"]);
  assert.equal(backupsRunning(), 0);
});

test("a workspace larger than the memory it may use goes through", async () => {
  // backupLarge.mjs makes the workspace up while it is read, sends it through the download and the check.
  const { stdout } = await promisify(execFile)(process.execPath, ["--max-old-space-size=64", "--disable-warning=ExperimentalWarning", "--import", "./test/resolve-ts.mjs", "test/backupLarge.mjs"], { cwd: path.join(import.meta.dirname, ".."), timeout: 120_000 });
  const { workspaceMB, memoryMB } = JSON.parse(stdout);
  assert.ok(workspaceMB > 900, `the workspace had only ${workspaceMB} MB`);
  assert.ok(memoryMB < 400, `${memoryMB} MB of memory for a workspace of ${workspaceMB} MB`);
});
