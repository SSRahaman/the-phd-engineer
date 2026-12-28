/**
 * `phd context sync` run by a person: any number of files, a file too large to send, a connection that
 * drops, a dashboard that hangs, Ctrl+C, and what the terminal shows. Over real HTTP against the fake dashboard.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { createApi } from "../lib/api.mjs";
import { FILE_LIMIT, setupDocs, syncDocs } from "../lib/documentation.mjs";
import { liveLine, syncProgress, timeLeft } from "../lib/progress.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { CLI, cleanup, makeRepo, runCli, sandbox, sleep, until } from "./helpers/fixtures.mjs";

const servers = [];
after(async () => { await Promise.all(servers.map((s) => s.close())); cleanup(); });

const DEV = "dev documentation", SHOTS = "user documentation/screen shots";
const pageName = (i) => `${DEV}/part ${Math.floor(i / 100)}/page ${i}.md`;

async function project(pages) {
  const fake = await startFakeDashboard();
  servers.push(fake);
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN });
  const root = makeRepo(path.join(box.root, "work"), box.env);
  const base = setupDocs(root);
  const write = (rel, data) => { fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true }); fs.writeFileSync(path.join(base, rel), data); };
  for (let i = 0; i < pages; i++) write(pageName(i), `# Page ${i}\n`);
  const steps = [];
  const api = createApi({ url: fake.url, token: TEST_TOKEN });
  const sync = (o = {}) => syncDocs({ api, cfg: { deviceId: "mac-user", url: fake.url }, env: box.env, root, projectId: "p_shop", retryMs: 1, onProgress: (e) => steps.push(e), ...o });
  const puts = () => fake.requests.filter((r) => r.method === "PUT").map((r) => r.body.path);
  return { fake, api, box, root, base, write, steps, sync, puts };
}
const last = (steps, name) => steps.filter((s) => s.step === name).at(-1);

test("a project of 2,500 pages is sent, counted file by file, and a second run sends nothing", async () => {
  const t = await project(2500);
  // the journal lists every page, so writing it after each one would cost the square of their number
  const { renameSync } = fs;
  let saves = 0;
  fs.renameSync = (from, to) => { if (/versions\.json$/.test(to)) saves++; renameSync(from, to); };
  syncBuiltinESMExports();
  let r;
  try { r = await t.sync(); } finally { fs.renameSync = renameSync; syncBuiltinESMExports(); }
  assert.equal(r.status, "Synced");
  assert.equal(r.uploaded, 2500);
  assert.equal(t.fake.docs.size, 2500);
  assert.ok(t.fake.docsBusiest > 1 && t.fake.docsBusiest <= 4, `${t.fake.docsBusiest} at a time`);
  assert.ok(saves >= 2 && saves < 100, `the journal was written ${saves} times`);
  const moves = t.steps.filter((s) => s.step === "move");
  assert.deepEqual(moves.map((m) => m.done), Array.from({ length: 2500 }, (_, i) => i + 1));
  assert.equal(moves.at(-1).bytes, moves.at(-1).ofBytes);
  const again = await t.sync();
  assert.deepEqual([again.status, again.uploaded, again.downloaded, t.puts().length], ["Synced", 0, 0, 2500]);
});

test("a file too large to send is named, and every other file still syncs", async () => {
  const t = await project(3);
  t.write(`${SHOTS}/huge.png`, Buffer.alloc(FILE_LIMIT + 1));
  t.write(`${SHOTS}/just fits.png`, Buffer.alloc(FILE_LIMIT));       // its JSON must be inside the dashboard's 8 MB
  t.write(`${DEV}/long.md`, "x".repeat(100_001));
  t.write(`${DEV}/table.csv`, "a,b");
  const r = await t.sync();
  assert.equal(r.uploaded, 4);
  assert.equal(r.status, "Review needed");
  assert.deepEqual(r.issues.map((i) => [i.kind, i.path]).sort(), [["failed", `${DEV}/long.md`], ["large", `${SHOTS}/huge.png`]]);
  assert.match(r.issues.find((i) => i.kind === "failed").text, /up to 100,000 characters/);
  assert.equal(last(t.steps, "plan").others, 1);
  assert.ok(!t.puts().includes(`${SHOTS}/huge.png`));
});

test("a dropped connection is tried again, and a page whose answer was lost is not a conflict", async () => {
  const t = await project(12);
  const dropped = new Set();
  t.fake.hangUp = (r, when) => {
    if (r.method !== "PUT" || dropped.has(r.body.path)) return false;
    const mine = r.body.path === pageName(3) ? "before" : r.body.path === pageName(7) ? "after" : null;
    if (mine !== when) return false;
    dropped.add(r.body.path);
    return true;
  };
  t.fake.failNext.push({ match: /^GET .*docs\/sync/, status: 503, times: 2 });
  const r = await t.sync();
  assert.equal(dropped.size, 2);
  assert.deepEqual([r.status, r.uploaded, r.issues], ["Synced", 12, []]);
  assert.ok(t.steps.some((s) => s.step === "retry"));
  // the page that arrived without an answer is known now: an edit to it is an ordinary upload
  const edited = path.join(t.base, pageName(7));
  fs.writeFileSync(edited, "# Changed\n");
  fs.utimesSync(edited, new Date(), new Date(Date.now() + 2000));
  assert.deepEqual([(await t.sync()).issues, t.fake.docs.get(pageName(7)).data.toString()], [[], "# Changed\n"]);
});

test("when the dashboard is gone the run stops soon, and the next one sends only what is left", async () => {
  const t = await project(200);
  t.fake.hangUp = (r) => r.method === "PUT" && t.fake.docs.size >= 50;
  await assert.rejects(t.sync(), (e) => /stopped answering after \d+ of 200 files/.test(e.message) && /run the same command again/.test(e.fix) && e.issues.length > 100);
  const asked = t.puts().length;
  // Every file tried four times would be 650. On a busy computer a few more than the least are on their way.
  assert.ok(asked < 100, `${asked} requests: it must not try every file against a dead connection`);
  const there = new Set(t.fake.docs.keys());
  t.fake.hangUp = () => false;
  t.fake.reset();
  const r = await t.sync();
  assert.deepEqual([r.status, r.issues, t.fake.docs.size], ["Synced", [], 200]);
  assert.ok(t.puts().every((p) => !there.has(p)), "a finished file was sent twice");
});

/**
 * The end of a run that got no more answers: what it says, and how often its limit had to pass. The limit is an hour. It passes at once when
 * every request under way is one that the dashboard leaves without an answer, so a busy computer never ends a run that still gets answers.
 */
async function lost(t) {
  const HOUR = 3_600_000, { now } = Date, { timeout } = AbortSignal, waiting = new Set();
  let asking = 0, passed = 0, limits = 0, e = null;
  const counted = (method) => async (...a) => { asking++; try { return await t.api[method](...a); } finally { asking--; } };
  Date.now = () => now() + passed;
  AbortSignal.timeout = () => { const c = new AbortController(); waiting.add(c); return c.signal; };
  try {
    t.sync({ api: { ...t.api, get: counted("get"), put: counted("put"), post: counted("post") }, silenceMs: HOUR }).then(() => { e = new Error("it must not succeed"); }, (x) => { e = x; });
    while (!e) {
      if (asking && asking === t.fake.hanging) {
        limits++; passed += HOUR;
        for (const c of waiting) c.abort(new DOMException("The time is over", "TimeoutError"));
        waiting.clear();
      }
      await sleep(1);
    }
  } finally { Date.now = now; AbortSignal.timeout = timeout; }
  await until(() => !t.fake.hanging);      // the lines are closed, and none of them counts for the next run
  return { e, limits, open: (e.issues ?? []).map((i) => i.path).sort() };
}

test("a dashboard that hangs ends the whole run after one limit: what was done, and by name what was not", async () => {
  const t = await project(12);
  t.fake.down = true;
  const start = await lost(t);
  assert.match(start.e.message, /^The dashboard did not answer \(.*no answer in time\)\. Nothing was changed, here or there$/);
  assert.match(start.e.fix, /run the same command again/);
  assert.equal(start.limits, 1, "all tries and the last report share one limit");

  // in the middle of the files
  t.fake.down = false;
  t.fake.hangUp = () => { t.fake.down = t.fake.docs.size >= 5; return false; };
  const middle = await lost(t);
  const there = [...t.fake.docs.keys()];
  assert.ok(there.length >= 5 && there.length < 12, `${there.length} arrived`);
  assert.equal(middle.e.message, `The dashboard stopped answering after ${there.length} of 12 files. Done: ${there.length} uploaded`);
  assert.deepEqual(middle.open, Array.from({ length: 12 }, (_, i) => pageName(i)).filter((p) => !there.includes(p)).sort());
  assert.equal(middle.limits, 1);

  // after the last file
  t.fake.down = false;
  t.fake.hangUp = (r, when) => { t.fake.down = when === "after" && t.fake.docs.size === 12; return false; };
  const end = await lost(t);
  assert.equal(end.e.message, `The dashboard stopped answering before the last check. Done: ${12 - there.length} uploaded`);
  assert.deepEqual([end.open, end.limits], [[], 1]);

  t.fake.down = false;
  t.fake.hangUp = () => false;
  assert.deepEqual([(await t.sync()).status, t.fake.docs.size], ["Synced", 12]);
});

test("a slow dashboard is not a silent one: the run goes on as long as answers come", async () => {
  const t = await project(32);
  t.fake.slowPaths.set("/api/projects/p_shop/docs/sync", 300);
  const from = Date.now();
  const r = await t.sync({ silenceMs: 2000 });
  assert.deepEqual([r.status, r.uploaded], ["Synced", 32]);
  assert.ok(Date.now() - from > 2000, "longer than the limit in all");
});

test("in the background one attempt is made at one file at a time", async () => {
  const t = await project(8);
  t.fake.hangUp = (r) => r.method === "PUT" && r.body.path === pageName(2);
  fs.writeFileSync(path.join(t.root, ".phd.json"), JSON.stringify({ project: "p_shop" }));      // the automatic sync works only in a linked folder
  const r = await t.sync({ auto: true });
  assert.equal(t.fake.docsBusiest, 1);
  assert.equal(t.puts().filter((p) => p === pageName(2)).length, 1);
  assert.deepEqual(r.issues.map((i) => i.path), [pageName(2)]);
});

/** The project as `phd link` leaves it, for the real command. */
async function linkedProject(pages) {
  const t = await project(pages);
  fs.writeFileSync(path.join(t.root, ".phd.json"), JSON.stringify({ project: "p_shop", url: t.fake.url }));
  return t;
}

test("Ctrl+C stops at once, says how far it got, and leaves nothing half written", async () => {
  const t = await linkedProject(400);
  t.fake.slowPaths.set("/api/projects/p_shop/docs/sync", 15);
  const child = spawn(process.execPath, [CLI, "context", "sync"], { cwd: t.root, env: t.box.env });
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  await until(() => t.fake.docs.size > 40);
  child.kill("SIGINT");
  assert.equal(await new Promise((r) => child.on("close", r)), 130);
  assert.match(err, /Stopped after \d+ of 400 changes\. Both copies are whole\./);
  const sent = new Set(t.fake.docs.keys());
  assert.ok(sent.size < 400);
  assert.deepEqual(fs.readdirSync(t.base, { recursive: true }).filter((f) => path.basename(f).startsWith(".phd-")), []);
  t.fake.slowPaths.clear();
  t.fake.reset();
  const r = await runCli(["context", "sync"], { cwd: t.root, env: t.box.env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Synced · 400 files · \d+ uploaded · 0 downloaded\n/);
  assert.ok(t.puts().every((p) => !sent.has(p)));
});

test("a pipe gets the result and no progress, with what to do about each kind of issue", async () => {
  const t = await linkedProject(30);
  const first = await runCli(["context", "sync"], { cwd: t.root, env: t.box.env });
  assert.deepEqual([first.code, first.stderr], [0, ""]);
  for (let i = 0; i < 12; i++) fs.unlinkSync(path.join(t.base, pageName(i)));
  t.write(`${SHOTS}/huge.png`, Buffer.alloc(FILE_LIMIT + 1));
  t.write(`${DEV}/new.md`, "# New\n");
  const status = await runCli(["context", "status"], { cwd: t.root, env: t.box.env });
  assert.match(status.stdout, /1 file to send · run phd context sync/);
  const r = await runCli(["context", "sync"], { cwd: t.root, env: t.box.env });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /Removed here, still in the dashboard \(12\)/);
  assert.equal(r.stdout.match(/^    .*page \d+\.md$/gm).length, 12, "a script gets every name");
  assert.match(r.stdout, /phd docs sync --delete/);
  assert.match(r.stdout, /Too large to sync \(1\)\n.*huge\.png is 5\.5 MB\. The limit is 5\.5 MB/);
  assert.match(r.stderr, /13 files need a decision/);
  const confirmed = await runCli(["docs", "sync", "--delete"], { cwd: t.root, env: t.box.env });
  assert.match(confirmed.stdout, /· 0 uploaded · 0 downloaded · 12 removed from the dashboard\n/);
  assert.doesNotMatch(r.stderr, /\r|\x1b\[K|    at /);
});

test("a file that is never sent is named with the reason, the first five and then how many more, and nothing else changes (#card1797)", async () => {
  const t = await linkedProject(1), run = async (...args) => { const r = await runCli(["docs", ...args], { cwd: t.root, env: t.box.env }); assert.equal(r.code, 0, r.stdout + r.stderr); return r.stdout; };
  assert.doesNotMatch(await run("sync"), /Not sent/);
  t.write(`${DEV}/flow.png`, "x");
  t.write(`${DEV}/notes.txt`, "x");
  t.write(`${DEV}/what next?.md`, "x");
  t.write(`${SHOTS}/list.md`, "x");
  t.write("old/plan.md", "x");
  t.write(`${DEV}/.DS_Store`, "x");
  const said = [
    "", "  Not sent to the dashboard (5)",
    `    ${DEV}/flow.png — a picture belongs in ${SHOTS}`,
    `    ${DEV}/notes.txt — a page needs a name that ends in .md`,
    `    ${DEV}/what next?.md — a name cannot have ?`,
    `    old/ — only ${DEV} and user documentation are sent`,
    `    ${SHOTS}/list.md — only pictures are sent from screen shots: .png, .jpg, .gif or .webp`,
    "    Rename or move a file to send it.", "",
  ].join("\n");
  for (const mode of ["status", "sync"]) { const out = await run(mode); assert.match(out, /^Synced · 1 files · 0 uploaded/); assert.ok(out.endsWith(said), out); }

  for (const name of ["a:b.md", "plan.markdown", "end .", "tab\there.md"]) t.write(`${DEV}/${name}`, "x");
  const more = await run("sync");
  assert.match(more, /Not sent to the dashboard \(9\)\n(?: {4}.* — .*\n){5} {4}and 4 more\n {4}Rename or move a file to send it\.\n$/);
  assert.match(more, /\/a:b\.md — a name cannot have : \(Finder shows it as \/\)\n/);
  assert.deepEqual((await t.sync()).leftOut.map((l) => l.why).filter((w) => /cannot end|not shown/.test(w)), ["a name cannot end with a dot or a space", "its name has a sign that is not shown"]);
  assert.deepEqual([...t.fake.docs.keys()], [pageName(0)]);
});

test("the terminal shows each step on one line that never wraps", () => {
  const written = [];
  const out = { isTTY: true, columns: 80, write: (s) => written.push(s) };
  let clock = 0;
  const p = syncProgress(out, () => clock);
  p.onProgress({ step: "ask" });
  p.onProgress({ step: "plan", files: 1350, others: 2, same: 1230, send: 120, sendBytes: 3_000_000, take: 1, remove: 0 });
  assert.match(written.join(""), /Read 1,350 files on this computer {2}\(2 files left out\)/);
  clock = 60_000;
  p.onProgress({ step: "move", done: 30, of: 121, bytes: 1_000_000, ofBytes: 3_000_000, path: `${DEV}/${"long name ".repeat(12)}.md` });
  p.onProgress({ step: "move", done: 31, of: 121, bytes: 1_000_000, ofBytes: 3_000_000, path: "too soon to draw.md" });
  p.onProgress({ step: "move", done: 30, of: 121, bytes: 1_000_000, ofBytes: 3_000_000, path: "again.md" });
  clock += 1000;
  p.onProgress({ step: "retry", seconds: 4 });
  p.onProgress({ step: "move", done: 121, of: 121, bytes: 3_000_000, ofBytes: 3_000_000, path: "x.md" });
  p.end();
  const text = written.join("");
  assert.match(text, /Read 1,350 files on this computer/);
  assert.match(text, /Compared: 1,230 files already the same, 120 files to send \(2\.9 MB\), 1 change to download/);
  assert.match(text, /Syncing 30 of 121 {2}24%/);
  assert.match(text, /did not answer\. Trying again in 4 s {2}\(30 of 121 done\)/);
  assert.doesNotMatch(text, /too soon/);
  assert.match(text, /Went through 121 changes\n/);
  assert.equal(p.reached().done, 121);
  for (const s of written.filter((w) => !w.endsWith("\n"))) assert.ok(s.replace(/\r|\x1b\[K/g, "").length < 80, s);
  assert.equal(timeLeft(30, 120, 60_000), "about 3 min left");
  assert.equal(timeLeft(2, 120, 60_000), "", "too early to say");
  const piped = [];
  const line = liveLine({ write: (s) => piped.push(s) });
  line.show("a"); line.keep("b"); line.clear();
  assert.deepEqual(piped, []);
});
