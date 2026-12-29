import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RowStore as Whole } from "../src/lib/store/rowStore";

/*
  When a visit to Files starts the clean-up, and when it must not (#card2088).

  >>> WHY: after a restore or a deploy people open Files to see whether everything came along. That visit started the clean-up, and
  what was past its days in the Bin was gone for good a second later. It also ran beside the scheduler, so it read the whole
  workspace twice a day.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-visit-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-the-visit";
process.env.PHD_AUTH = "required";
process.env.PHD_CRON_SECRET = "test-cron-secret";
delete process.env.PHD_GCS_BUCKET;
delete process.env.K_REVISION;

const { getStore, getDocStore, resetStores } = await import("../src/lib/store");
const { RATE_LIMITS, SETTINGS } = await import("../src/lib/store/collections");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { noteScheduled } = await import("../src/lib/cloudStatus");
const { dashboardRevision } = await import("../src/lib/runtime");
const filesRoute = await import("../src/app/api/files/route");
const placesRoute = await import("../src/app/api/files/places/route");
const { POST: nightly } = await import("../src/app/api/cron/housekeeping/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const READER = signPrincipal({ kind: "token", userId: "u_reader", name: "reader", email: null, role: "member", scopes: ["read"], tokenId: "tok_reader", deviceId: null });
const ask = (url: string) => new Request("http://x" + url, { headers: { [PRINCIPAL_HEADER]: READER } });
const store = (await getStore()) as Whole, docs = await getDocStore();
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
const report = () => docs.get<{ at: string; by?: string }>(SETTINGS, "housekeeping");

/** A workspace with one deleted note, 40 days in the Bin where 30 are kept. The times are hours ago. `night`: the scheduler ran it. */
async function begin(times: { ran?: number; night?: number; restored?: number; scheduled?: number }) {
  delete (globalThis as { __phdHousekeptDay?: string }).__phdHousekeptDay;   // a server that has just started
  await docs.delete(RATE_LIMITS, `housekeeping-${new Date().toISOString().slice(0, 10)}`);
  for (const [name, hours] of [["housekeeping", times.ran], ["restored", times.restored], ["housekeeping-scheduled", times.scheduled]] as const) {
    if (hours === undefined) await docs.delete(SETTINGS, name); else await docs.set(SETTINGS, name, { at: hoursAgo(hours) });
  }
  if (times.night !== undefined) await docs.set(SETTINGS, "housekeeping", { at: hoursAgo(times.night), by: "scheduler" });
  await store.rawWrite("trash", [{ id: "bin-old", kind: "note", entity_id: "note-old", project_id: null, label: "Old note", origin: null, snapshot: "{}", deleted_by: "you", deleted_at: hoursAgo(40 * 24) }]);
}
/** The two requests of the page Files, then what Claude asks for. */
async function visit() {
  for (const answer of [await filesRoute.GET(ask("/api/files?list=1")), await placesRoute.GET(ask("/api/files/places")), await filesRoute.GET(ask("/api/files"))]) assert.equal(answer.status, 200);
}
const inBin = async () => (await store.listTrash(10)).some((e) => e.id === "bin-old");
/** The visit does not wait for the clean-up, so this does. */
async function cleaned(since: string | undefined) {
  for (let i = 0; i < 200; i++) { if ((await report())?.at !== since) return true; await new Promise((r) => setTimeout(r, 5)); }
  return false;
}
const settled = () => new Promise((r) => setTimeout(r, 150));

const HELD: Array<[string, Parameters<typeof begin>[0]]> = [
  ["a backup from weeks ago was loaded an hour ago", { restored: 1, ran: 24 * 21 }],
  ["a backup was loaded, and nothing ever ran", { restored: 23 }],
  ["a deploy was made an hour ago", { scheduled: 1, ran: 24 * 3 }],
  ["the scheduler ran in the night", { scheduled: 24 * 9, night: 6 }],
  ["the scheduler ran almost a day ago and comes again in an hour", { scheduled: 24 * 9, night: 23 }],
];
for (const [when, times] of HELD) {
  test(`nobody's visit starts the clean-up when ${when}`, async () => {
    await begin(times);
    const before = (await report())?.at;
    await visit(); await settled();
    assert.equal(await inBin(), true, "the note can still be taken out of the Bin");
    assert.equal((await report())?.at, before, "nothing ran");
  });
}

const DUE: Array<[string, Parameters<typeof begin>[0]]> = [
  ["nothing ever ran", {}],
  ["nobody but visitors runs it, and the last one is almost a day old", { ran: 23 }],
  ["the scheduler has missed its night", { scheduled: 24 * 9, night: 27 }],
  ["a restore and a deploy are longer ago, and nothing ran since", { restored: 25, scheduled: 30, ran: 24 * 21 }],
];
for (const [when, times] of DUE) {
  test(`a visit starts it when ${when}, and once`, async () => {
    await begin(times);
    const before = (await report())?.at;
    await visit();
    assert.ok(await cleaned(before), "it ran");
    assert.equal(await inBin(), false);
    const first = (await report())!.at;
    await visit(); await settled();
    assert.equal((await report())!.at, first, "a second visit starts nothing");
  });
}

test("the scheduler's own run is known as one, and a visitor's is not", async () => {
  await begin({});
  assert.equal((await nightly(new Request("http://x/api/cron/housekeeping", { method: "POST", headers: { authorization: "Bearer test-cron-secret" } }))).status, 200);
  assert.equal((await report())!.by, "scheduler");
  await begin({ night: 27 });
  const before = (await report())!.at;
  await visit();
  assert.ok(await cleaned(before));
  assert.equal((await report())!.by, undefined);
});

test("a server that was too early looks again on the same day", async () => {
  // Without that, a visit in the morning would put the clean-up off to the next day, and Settings, Cloud would say that it has stopped.
  await begin({ ran: 19 });
  await visit(); await settled();
  assert.equal(await inBin(), true);
  await docs.set(SETTINGS, "housekeeping", { at: hoursAgo(21) });
  const before = (await report())!.at;
  await visit();
  assert.ok(await cleaned(before));
});

test("the last step of a deploy holds a visit back, in the database that it points at", async () => {
  await begin({ ran: 24 * 40, scheduled: 24 * 60 });   // the database of a year ago, which somebody named by mistake
  await noteScheduled();
  await visit(); await settled();
  assert.equal(await inBin(), true, "until the night somebody can still see that it is the wrong one");
});

test("on Cloud Run a version that this database has not seen yet waits a day, also when the deploy script left no note", async () => {
  // Without a daily job the script leaves none, and with one it does so only with its last call, when the new version already answers.
  const deploy = (name: string) => { process.env.K_REVISION = name; delete (globalThis as { __phdHousekeptDay?: string }).__phdHousekeptDay; };
  const seen = () => docs.get<{ at: string }>(RATE_LIMITS, `housekeeping-version-${dashboardRevision()}`);
  const since = async (hours: number) => docs.set(RATE_LIMITS, `housekeeping-version-${dashboardRevision()}`, { at: hoursAgo(hours) });
  const held = async (why: string) => { await visit(); await settled(); assert.equal(await inBin(), true, why); };
  try {
    await begin({ ran: 24 * 21 });   // the database of three weeks ago, which somebody named by mistake
    deploy("phd-engineer-00001-one");
    await held("the first visit only writes down that the version was here");
    assert.ok(Date.now() - Date.parse((await seen())!.at) < 60_000);
    await since(23);
    await held("nor does one of the same day");
    deploy("phd-engineer-00002-two");
    await held("the next deploy has a day of its own");
    // The traffic goes to both. Each has waited its day, so neither is new again.
    await since(25); deploy("phd-engineer-00001-one"); await since(48);
    const before = (await report())!.at;
    await visit();
    assert.ok(await cleaned(before), "after its day a visit starts the clean-up as before");
    assert.equal(await inBin(), false);
    await begin({ ran: 24 * 21 }); deploy("phd-engineer-00002-two");
    const last = (await report())!.at;
    await visit();
    assert.ok(await cleaned(last), "and with the other version too");
  } finally { delete process.env.K_REVISION; }
});
