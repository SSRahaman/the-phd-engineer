/**
 * `GET /api/host`: who may read the machine, when there is a machine to read, and what the answer
 * may never hold. These tests drive the real route handler; the ones marked LIVE read the real
 * machine the suite runs on.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

delete process.env.PHD_TEST_DB_BACKEND; // this file chooses its own store (see test/backend-override.mjs)
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "phd-host-api-")));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = ["test", "secret", "for", "the", "machine", "view"].join("-");
process.env.PHD_AUTH = "required";
delete process.env.PHD_MODE;
delete process.env.K_SERVICE;
delete process.env.PHD_GCS_BUCKET;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getDocStore, resetStores } = await import("../src/lib/store");
const { CLAUDE_SESSIONS, DEVICES } = await import("../src/lib/store/collections");
const { publicRuntime, machineViewOn } = await import("../src/lib/runtime");
const { hostState, readHost, stopHostSampler, REUSE_MS } = await import("../src/lib/host/collect");
const { linkSessions } = await import("../src/lib/host/link");
const route = await import("../src/app/api/host/route");
import type { HostAnswer, HostClaude } from "../src/lib/host/types";
import type { HostState, Sources } from "../src/lib/host/collect";

const live = os.platform() === "darwin" || os.platform() === "linux";
const children: ChildProcess[] = [];
after(() => {
  stopHostSampler();
  for (const c of children) if (c.pid) try { process.kill(c.pid); } catch { /* already gone */ }
  resetStores();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ORIGIN = "https://phd.example.com";
const SECRET = ["correct", "horse", "not", "a", "real", "pw", String(Date.now() % 1000)].join("-");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The address is put together here so that no whole address stands in this public file.
const mail = (who: string) => [who, "example.com"].join("@");
const admin = () => signPrincipal({ kind: "user", userId: "u_owner", name: "Owner", email: mail("owner"), role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
const member = () => signPrincipal({ kind: "user", userId: "u_member", name: "Member", email: mail("member"), role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null });
const adminToken = () => signPrincipal({ kind: "token", userId: "u_owner", name: "an admin key", email: null, role: "owner", scopes: ["read", "write", "admin"], tokenId: "tok_admin", deviceId: null });
const ask = (headers: Record<string, string> = {}) => route.GET(new Request(`${ORIGIN}/api/host`, { headers }));
const asAdmin = () => ask({ [PRINCIPAL_HEADER]: admin() });

test("nobody, a member and a token are refused before anything is read", async () => {
  const before = { last: hostState().last, timer: hostState().timer };
  const nobody = await ask();
  assert.equal(nobody.status, 401);
  const aMember = await ask({ [PRINCIPAL_HEADER]: member() });
  assert.equal(aMember.status, 403);
  const aToken = await ask({ [PRINCIPAL_HEADER]: adminToken() });
  assert.equal(aToken.status, 403, "an API key, even one with the admin permission, cannot map the machine");
  assert.equal(((await aToken.json()) as { code: string }).code, "person_required");
  for (const res of [nobody, aMember]) assert.ok(!(await res.text()).includes("snapshot"));
  assert.deepEqual({ last: hostState().last, timer: hostState().timer }, before, "no reading was made and no sampler started for them");
});

test("without sign-in there is no machine view, even for the dashboard's own page", async () => {
  const saved = process.env.PHD_AUTH;
  delete process.env.PHD_AUTH;
  try {
    assert.equal(machineViewOn(), false);
    assert.equal(publicRuntime().machine, false, "the navigation is told there is no Machine screen");
    const res = await ask({ "sec-fetch-site": "same-origin" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = (await res.json()) as HostAnswer;
    assert.equal(body.available, false);
    assert.ok(!body.available && body.reason === "sign-in");
    assert.match(!body.available ? body.message : "", /PHD_AUTH=required/);
    assert.ok(!("snapshot" in body), "nothing about the machine is in the answer");
    assert.equal(hostState().last ?? null, null, "and nothing was read");
    assert.equal(hostState().timer, null);
  } finally {
    process.env.PHD_AUTH = saved;
  }
});

test("on Cloud Run there is no machine of the owner's to show, even for an admin", async () => {
  process.env.K_SERVICE = "phd";
  try {
    assert.equal(publicRuntime().machine, false);
    const body = (await (await asAdmin()).json()) as HostAnswer;
    assert.ok(!body.available && body.reason === "platform");
    assert.match(!body.available ? body.message : "", /Cloud Run/);
    assert.equal(hostState().last ?? null, null);
  } finally {
    delete process.env.K_SERVICE;
  }
});

test("LIVE: an admin gets the machine, never cached, with no command-line argument in it", { skip: !live }, async () => {
  assert.equal(publicRuntime().machine, true);
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", "--", `--token=${SECRET}`], { stdio: "ignore" });
  children.push(child);
  await sleep(300);
  const res = await asAdmin();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-type"), "application/json");
  const text = await res.text();
  const body = JSON.parse(text) as HostAnswer;
  assert.ok(body.available);
  if (!body.available) return;
  assert.ok(body.snapshot.machine.cores > 0 && body.snapshot.programCount > 0);
  assert.ok(body.snapshot.programs.length <= 12, "the busiest dozen, not the whole machine");
  assert.ok(!text.includes(SECRET), "a password on a command line is not in the answer");
  assert.ok(!text.includes("--token"));
  assert.ok(!text.includes(dir), "nor is the dashboard's data folder");
  assert.ok(hostState().timer, "the first look started the history");
});

test("LIVE: a running Claude Code program is linked to the latest session synced from this machine in its folder", { skip: !live }, async () => {
  const work = path.join(dir, "frappe-bench");
  fs.mkdirSync(work);
  const script = path.join(dir, "claude");
  fs.writeFileSync(script, "setTimeout(() => {}, 30000);\n");
  const child = spawn(process.execPath, [script], { cwd: work, stdio: "ignore" });
  children.push(child);
  const docs = await getDocStore();
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const device = (hostname: string) => ({ name: "a computer", hostname, platform: os.platform(), agentVersion: "0.2.0", userId: "u_owner", paths: {}, createdAt: at(600), lastSeenAt: at(1) });
  await docs.set(DEVICES, "dev-this-one", device(os.hostname().toUpperCase()));
  await docs.set(DEVICES, "dev-elsewhere", device("another-computer"));
  const session = (deviceId: string, minutesAgo: number, title: string, cwd = work) => ({
    projectId: null, userId: "u_owner", deviceId, deviceName: "a computer", devices: [deviceId], cwd, gitBranch: null, title, model: null,
    startedAt: at(500), lastActivityAt: at(minutesAgo), status: "active", turnCount: 1, lineCount: 1, byteCount: 1, parts: 1,
  });
  await docs.set(CLAUDE_SESSIONS, "sess-older", session("dev-this-one", 90, "an older session here"));
  await docs.set(CLAUDE_SESSIONS, "sess-newest", session("dev-this-one", 5, "fix  the\n sales invoice print format"));
  await docs.set(CLAUDE_SESSIONS, "sess-other-machine", session("dev-elsewhere", 1, "same path, another computer"));
  await docs.set(CLAUDE_SESSIONS, "sess-other-folder", session("dev-this-one", 2, "another folder", path.join(dir, "elsewhere")));
  await sleep(Math.max(300, REUSE_MS + 100)); // a fresh reading, so the new program is in it
  const body = (await (await asAdmin()).json()) as HostAnswer;
  assert.ok(body.available);
  if (!body.available) return;
  const mine = body.snapshot.claude.find((c) => c.pid === child.pid);
  assert.ok(mine, "the stand-in for Claude Code is listed");
  assert.equal(mine!.folder, work);
  const link = body.sessions[String(child.pid)];
  assert.ok(link, "it has a session");
  assert.equal(link.id, "sess-newest", "the newest one from THIS machine in THIS folder");
  assert.equal(link.title, "fix the sales invoice print format", "the title is put on one line");
  assert.equal(link.status, "idle", "the status is worked out from the last upload (five minutes ago), not copied from what was stored");
});

test("a session link: this machine only, the same folder only, the newest, and never without a device", () => {
  const claude: HostClaude[] = [
    { pid: 10, cpu: 1, rssBytes: 1, elapsedSec: 5, folder: "~/bench" },
    { pid: 11, cpu: 1, rssBytes: 1, elapsedSec: 5, folder: "~/bench" },
    { pid: 12, cpu: 1, rssBytes: 1, elapsedSec: 5, folder: "~/other" },
    { pid: 13, cpu: 1, rssBytes: 1, elapsedSec: 5, folder: null },
  ];
  const s = (id: string, cwd: string | null, lastActivityAt: string, deviceId: string | null, extra: Partial<{ title: string | null; devices: string[]; status: "active" | "idle" | "ended" }> = {}) =>
    ({ id, cwd, lastActivityAt, deviceId, title: "t-" + id, status: "idle" as const, ...extra });
  const sessions = [
    s("a", "/Users/o/bench", "2026-12-01T10:00:00.000Z", "mine"),
    s("b", "/Users/o/bench/", "2026-12-02T10:00:00.000Z", "mine"),
    s("c", "/Users/o/bench", "2026-12-03T10:00:00.000Z", "theirs"),
    s("d", "/Users/o/bench/apps", "2026-12-04T10:00:00.000Z", "mine"),
    s("e", null, "2026-12-05T10:00:00.000Z", "mine"),
    s("f", "/Users/o/other", "2026-12-01T10:00:00.000Z", "theirs", { devices: ["theirs", "mine"], title: null, status: "ended" }),
  ];
  const links = linkSessions(claude, sessions, { home: "/Users/o", deviceIds: new Set(["mine"]) });
  assert.deepEqual(Object.keys(links).sort(), ["10", "11", "12"]);
  assert.equal(links["10"].id, "b", "the newest in the folder (a trailing slash is the same folder), not the other computer's");
  assert.equal(links["11"].id, "b", "two programs in one folder share the link");
  assert.deepEqual(links["12"], { id: "f", title: "Untitled session", status: "ended", lastActivityAt: "2026-12-01T10:00:00.000Z" }, "a session continued on this machine counts");
  assert.deepEqual(linkSessions(claude, sessions, { home: "/Users/o", deviceIds: new Set() }), {}, "no device of this machine is known: no guess");
  const long = linkSessions([claude[0]], [s("z", "/Users/o/bench", "2026-12-09T10:00:00.000Z", "mine", { title: "x".repeat(500) })], { home: "/Users/o", deviceIds: new Set(["mine"]) });
  assert.equal(long["10"].title.length, 120);
});

test("many viewers cost one reading: asked together they share it, asked again within two seconds they reuse it", async () => {
  let psRuns = 0;
  const clock = { t: 5_000_000 };
  const src: Sources = {
    platform: "linux", pid: 1, uid: 1000, littleEndian: true, dataDir: "/data", home: "/home/o",
    now: () => clock.t,
    run: async (cmd, args) => {
      if (cmd === "ps" && args[1].startsWith("pid=,ppid")) { psRuns++; await sleep(20); return "  7 1 0.0 0.0 100 00:01 node\n"; }
      return "";
    },
    readText: async () => "MemTotal: 100 kB\nMemAvailable: 50 kB\n",
    readLink: async () => null,
    listDir: async () => null,
    disk: async () => ({ totalBytes: 10, freeBytes: 5, dev: 1 }),
    hostname: () => "h", release: () => "r", arch: () => "a",
    cpus: () => [{ user: 1, nice: 0, sys: 0, idle: 1, irq: 0 }],
    loadavg: () => [0, 0, 0], totalmem: () => 1, uptime: () => 1,
  };
  const state: HostState = { prevCpu: null, history: [], timer: null };
  const [a, b, c] = await Promise.all([readHost(src, state), readHost(src, state), readHost(src, state)]);
  assert.equal(psRuns, 1, "three people asked at once: the machine was read once");
  assert.ok(a === b && b === c);
  clock.t += REUSE_MS - 1;
  assert.equal(await readHost(src, state), a, "a look a moment later gets the same reading");
  assert.equal(psRuns, 1);
  clock.t += 2;
  const next = await readHost(src, state);
  assert.equal(psRuns, 2, "after two seconds the machine is read again");
  assert.notEqual(next, a);
  clock.t -= 10_000; // the clock was set back: an old reading must not be kept for ever
  await readHost(src, state);
  assert.equal(psRuns, 3);
});
