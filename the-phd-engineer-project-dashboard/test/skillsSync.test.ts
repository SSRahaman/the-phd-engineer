import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

/*
  POST /api/skills/sync — a computer says what it has installed and learns what to update.

  This is the second half of "one click updates every computer": the click publishes; the next
  session on each device asks here and is told. The properties that matter:
    - only a PUBLISHED version is ever offered (a waiting one is not named);
    - a device reports for itself and nobody else;
    - the report replaces what the server knew, so "devices behind" on the Skills page is true;
    - a report the server does not fully understand changes nothing.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-sync-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skill-sync";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { resetStores, getDocStore } = await import("../src/lib/store");
const { DEVICE_PAUSES, SKILL_INSTALLS } = await import("../src/lib/store/collections");
const { registerDevice, removeDevice } = await import("../src/lib/devices");
const { listSkills, skillDetail } = await import("../src/lib/skills/service");
const { SYNC_MAX_INSTALLED } = await import("../src/lib/skills/sync");
const { writeZip } = await import("../src/lib/skills/zip");
const { deflateRaw } = await import("../src/lib/skills/zipNode");
const syncRoute = await import("../src/app/api/skills/sync/route");
const importRoute = await import("../src/app/api/skills/import/route");
const one = await import("../src/app/api/skills/[name]/route");
const publishRoute = await import("../src/app/api/skills/[name]/publish/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const ORIGIN = "https://phd.example.com";
type P = Parameters<typeof signPrincipal>[0];
const OWNER: P = { kind: "user", userId: "u_owner", name: "Asha", email: null, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null };
const OTHER: P = { kind: "user", userId: "u_other", name: "Ben", email: null, role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null };
const device = (deviceId: string, userId = "u_owner"): P => ({ kind: "token", userId, name: deviceId, email: null, role: "member", scopes: ["read"], tokenId: `tok_${deviceId}`, deviceId });
const KEY: P = { kind: "token", userId: "u_owner", name: "api key", email: null, role: "member", scopes: ["read"], tokenId: "tok_key", deviceId: null };
function req(who: P | null, method: string, url: string, body?: unknown): Request {
  const headers: Record<string, string> = {};
  if (who) headers[PRINCIPAL_HEADER] = signPrincipal(who);
  const raw = body instanceof Uint8Array;
  if (body !== undefined && !raw) headers["content-type"] = "application/json";
  return new Request(`${ORIGIN}${url}`, { method, headers, body: body === undefined ? undefined : raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) });
}
const named = (name: string) => ({ params: Promise.resolve({ name }) });
const md = (name: string, body: string) => `---\nname: ${name}\ndescription: Use when testing ${name}.\n---\n# ${name}\n\n${body}\n`;
const zip = (name: string, body: string) => new Uint8Array(writeZip([{ name: `${name}/SKILL.md`, data: Buffer.from(md(name, body)) }], deflateRaw));
const sync = async (who: P | null, body: unknown) => {
  const res = await syncRoute.POST(req(who, "POST", "/api/skills/sync", body));
  return { status: res.status, data: await res.json() };
};
const add = async (name: string, body: string, ai = false) =>
  (await importRoute.POST(req(OWNER, "POST", `/api/skills/import${ai ? "?ai=1" : ""}`, zip(name, body)))).json();
const rows = async (deviceId: string) => (await (await getDocStore()).query<{ name: string; seq: number; digest: string; label: string; at: string }>(SKILL_INSTALLS, { where: [["deviceId", "==", deviceId]] }))
  .map((r) => ({ name: r.name, seq: r.seq, label: r.label, at: r.at })).sort((a, b) => a.name.localeCompare(b.name));
const viewer = { canWrite: true, canPublish: true };

const LAPTOP = "dev_laptop_01";
const DESKTOP = "dev_desktop_02";
let alpha1 = "";

test("setup: two devices and two published skills, one marked for every device", async () => {
  for (const [id, who] of [[LAPTOP, OWNER], [DESKTOP, OTHER]] as const) {
    const d = await registerDevice({ id, name: id, hostname: "host", platform: "linux", agentVersion: "0.2.0" }, who);
    assert.ok(!("error" in d), JSON.stringify(d));
  }
  const a = await add("alpha", "One.");
  const b = await add("beta", "One.");
  assert.deepEqual([a.published, b.published], [true, true]);
  alpha1 = a.version.digest;
  assert.equal((await one.PATCH(req(OWNER, "PATCH", "/api/skills/beta", { autoInstall: true }), named("beta"))).status, 200);
});

test("a device with nothing installed is offered the skills marked for every device, and nothing else", async () => {
  const r = await sync(device(LAPTOP), { installed: [] });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.updates, r.data.removed], [[], []]);
  assert.deepEqual(r.data.autoInstall.map((x: { name: string; label: string }) => [x.name, x.label]), [["beta", "v1"]]);
  assert.equal(typeof r.data.autoInstall[0].bytes, "number");
  assert.deepEqual(await rows(LAPTOP), []);
});

test("it reports what it installed: recorded, up to date, and a second identical report writes nothing", async () => {
  const installed = [{ name: "alpha", digest: alpha1, seq: 1, scope: "user", lite: false }];
  const r = await sync(device(LAPTOP), { installed });
  assert.deepEqual(r.data.updates, []);
  const first = await rows(LAPTOP);
  assert.deepEqual(first.map((x) => [x.name, x.seq, x.label]), [["alpha", 1, "v1"]]);
  await new Promise((done) => setTimeout(done, 5));
  await sync(device(LAPTOP), { installed });
  assert.deepEqual(await rows(LAPTOP), first, "same report, same row: the time it was written did not move");
  const list = await listSkills({}, viewer);
  assert.deepEqual(list.skills.find((s) => s.name === "alpha")!.devices, { installed: 1, behind: 0 });
});

test("a version that waits for the owner is never offered to a device", async () => {
  const waiting = await add("alpha", "Two, proposed by Claude.", true);
  assert.equal(waiting.published, false);
  const r = await sync(device(LAPTOP), { installed: [{ name: "alpha", digest: alpha1, seq: 1, scope: "user", lite: false }] });
  assert.deepEqual(r.data.updates, [], "nothing to update: v2 is not published");
  assert.doesNotMatch(JSON.stringify(r.data), new RegExp(waiting.version.digest));
});

test("one click later: the device is told, the Skills page counts it as behind, and after updating it is not", async () => {
  assert.equal((await publishRoute.POST(req(OWNER, "POST", "/api/skills/alpha/publish", { seq: 2 }), named("alpha"))).status, 200);
  const before = await sync(device(LAPTOP), { installed: [{ name: "alpha", digest: alpha1, seq: 1, scope: "user", lite: false }] });
  assert.deepEqual(before.data.updates, [], "manual skills stay manual after a publication");
  const bulk = await import("../src/app/api/skills/route");
  const mark = (who: P, names: string[], autoInstall = true) => bulk.PATCH(req(who, "PATCH", "/api/skills", { names, autoInstall }));
  for (const p of [OTHER, KEY, device(LAPTOP)]) assert.equal((await mark(p, ["alpha"])).status, 403);
  assert.equal((await mark(OWNER, ["alpha","../bad"])).status, 400);
  assert.deepEqual(await (await mark(OWNER, ["beta"], false)).json(), { changed: 1, failed: [] });
  assert.deepEqual(await (await mark(OWNER, ["alpha","beta","alpha","absent"])).json(), { changed: 2, failed: ["absent"] });
  const localProject = await sync(device(LAPTOP), { installed: [{ name: "alpha", digest: alpha1, seq: 1, scope: "project", lite: false }] });
  assert.deepEqual(localProject.data.updates, []);
  assert.deepEqual(localProject.data.autoInstall.map((s: {name:string}) => s.name), ["alpha","beta"]);
  const docs = await getDocStore();
  await docs.set(DEVICE_PAUSES, LAPTOP, { at: new Date().toISOString() });
  assert.equal((await sync(device(LAPTOP), { installed: [] })).status, 403);
  await docs.delete(DEVICE_PAUSES, LAPTOP);
  const r = await sync(device(LAPTOP), { installed: [{ name: "alpha", digest: alpha1, seq: 1, scope: "user", lite: false }] });
  assert.deepEqual(r.data.updates.map((x: { name: string; seq: number; label: string }) => [x.name, x.seq, x.label]), [["alpha", 2, "v2"]]);
  assert.deepEqual((await listSkills({}, viewer)).skills.find((s) => s.name === "alpha")!.devices, { installed: 1, behind: 1 });
  const detail = await skillDetail("alpha", undefined, viewer);
  assert.deepEqual(detail.installs.map((i) => [i.deviceId, i.label, i.behind]), [[LAPTOP, "v1", true]]);

  // the device installs what it was told and reports again
  const now = { name: "alpha", digest: r.data.updates[0].digest, seq: 2, scope: "user", lite: false };
  assert.deepEqual((await sync(device(LAPTOP), { installed: [now] })).data.updates, []);
  assert.deepEqual((await listSkills({}, viewer)).skills.find((s) => s.name === "alpha")!.devices, { installed: 1, behind: 0 });
});

test("a skill installed for the user and in a project is two installs, told once", async () => {
  const both = [
    { name: "alpha", digest: alpha1, seq: 1, scope: "user", lite: false },
    { name: "alpha", digest: alpha1, seq: 1, scope: "project", lite: true },
  ];
  const r = await sync(device(LAPTOP), { installed: both });
  assert.equal(r.data.updates.length, 1);
  assert.equal((await rows(LAPTOP)).length, 2);
  assert.equal((await one.PATCH(req(OWNER, "PATCH", "/api/skills/alpha", { autoInstall: false }), named("alpha"))).status, 200);
  assert.deepEqual((await sync(device(LAPTOP), { installed: both })).data.updates, []);
});

test("what a device stops listing is no longer counted; a deleted skill is reported as removed", async () => {
  const r = await sync(device(LAPTOP), { installed: [{ name: "beta", digest: "b".repeat(64), seq: 1, scope: "user", lite: false }] });
  assert.deepEqual((await rows(LAPTOP)).map((x) => x.name), ["beta"], "alpha's rows are gone");
  assert.deepEqual(r.data.autoInstall, [], "beta is installed here, so it is not offered again");
  assert.deepEqual(r.data.updates.map((x: { name: string }) => x.name), ["beta"], "its bytes differ from the published version");

  assert.equal((await one.DELETE(req(OWNER, "DELETE", "/api/skills/beta"), named("beta"))).status, 200);
  const gone = await sync(device(LAPTOP), { installed: [{ name: "beta", digest: "b".repeat(64), seq: 1, scope: "user", lite: false }] });
  assert.deepEqual([gone.data.removed, gone.data.updates, gone.data.autoInstall], [["beta"], [], []]);
});

test("a device reports for itself only", async () => {
  const body = { installed: [] };
  assert.equal((await sync(null, body)).status, 401);
  assert.equal((await sync(device(DESKTOP, "u_other"), { deviceId: LAPTOP, ...body })).status, 403, "a device token naming another device");
  assert.equal((await sync(KEY, body)).status, 400, "an API key must say which device");
  assert.equal((await sync(KEY, { deviceId: "dev_nobody_99", ...body })).status, 404);
  assert.equal((await sync(KEY, { deviceId: DESKTOP, ...body })).status, 403, "another person's device");
  assert.equal((await sync(KEY, { deviceId: LAPTOP, ...body })).status, 200, "the same person's device");
  assert.equal((await sync(OTHER, { deviceId: LAPTOP, ...body })).status, 403);
});

test("a report the server does not fully understand changes nothing", async () => {
  await sync(device(LAPTOP), { installed: [{ name: "alpha", digest: alpha1, seq: 1, scope: "user", lite: false }] });
  const before = await rows(LAPTOP);
  const good = { name: "alpha", digest: alpha1, seq: 1, scope: "user", lite: false };
  const bad: unknown[] = [
    { installed: "alpha" },
    { installed: [good, { ...good, name: "../etc" }] },
    { installed: [{ ...good, digest: "XYZ" }] },
    { installed: [{ ...good, seq: 0 }] },
    { installed: [{ ...good, scope: "system" }] },
    { installed: [{ ...good, lite: "no" }] },
    { installed: [good, good] },
    { installed: Array.from({ length: SYNC_MAX_INSTALLED + 1 }, () => good) },
    {},
  ];
  for (const body of bad) {
    const r = await sync(device(LAPTOP), body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(r.data.code, "bad_request");
  }
  assert.deepEqual(await rows(LAPTOP), before);
});

test("removing a device forgets what it had installed", async () => {
  assert.equal((await rows(LAPTOP)).length, 1);
  assert.equal(await removeDevice(LAPTOP), true);
  assert.deepEqual(await rows(LAPTOP), []);
  assert.deepEqual((await listSkills({}, viewer)).skills.find((s) => s.name === "alpha")!.devices, { installed: 0, behind: 0 });
});
