/**
 * `phd pull` — a session synced from machine A, continued on machine B: the four ways the local
 * file can relate to the dashboard's copy, `--list`, a folder that is not linked, an unknown id.
 *
 * "Machine A" is the fake dashboard's stored transcript (recorded cwd: /Users/ada/shop);
 * "machine B" is the sandbox, where the same project lives in another folder.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createApi } from "../lib/api.mjs";
import { saveConfig } from "../lib/config.mjs";
import { compareCopies } from "../lib/pull.mjs";
import { encodeCwd, syncSession, transcriptsForRoot } from "../lib/sessions.mjs";
import { readState } from "../lib/state.mjs";
import { cleanup, makeRepo, runCli, sandbox } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN, TEST_USER_ID } from "./helpers/fake-dashboard.mjs";
import { line, SESSION_A, SESSION_B } from "./helpers/transcripts.mjs";

const DEVICE_B = "dev_bbbbbbbbbbbbbbbbbbbbbbbb";
const CWD_A = "/Users/ada/shop";
let fake, box, repo;

/** `count` transcript lines as machine A recorded them. */
const linesA = (count, from = 0, sessionId = SESSION_A) => Array.from({ length: count }, (_, i) => line(from + i, { cwd: CWD_A, sessionId })).join("");
/** Put a session on the "dashboard" as if machine A had synced it. */
function stored(id, raw, extra = {}) {
  // userId: machine A belongs to the same person as this machine (the fake's GET /api/auth/me)
  fake.sessions.set(id, { raw, byteCount: Buffer.byteLength(raw), lineCount: raw.split("\n").length - 1, turnCount: 2, status: "active", projectId: "p_shop", cwd: CWD_A, gitBranch: "main", deviceId: "dev_aaaaaaaaaaaaaaaaaaaaaaaa", deviceName: "ada-macbook", title: "Fix checkout rounding", lastActivityAt: "2026-12-14T09:00:00.000Z", userId: TEST_USER_ID, ...extra });
}
const localFile = (id = SESSION_A) => path.join(box.claudeDir, "projects", encodeCwd(repo), `${id}.jsonl`);
function writeLocal(text, id = SESSION_A) {
  mkdirSync(path.dirname(localFile(id)), { recursive: true });
  writeFileSync(localFile(id), text);
}
const pull = (args = [], opts = {}) => runCli(["pull", ...args], { env: box.env, cwd: repo, ...opts });
const rawCalls = (id = SESSION_A) => fake.calls(`/api/claude/sessions/${id}/raw`, "GET");

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.sessions.clear(); fake.devices.clear(); fake.failNext.length = 0; fake.delayMs = 0;
  fake.devices.set(DEVICE_B, { id: DEVICE_B, name: "desk", paths: {}, token: TEST_TOKEN });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE_B, deviceName: "desk" }, box.env);
  repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
});

test("no local copy: the newest session of the project is chosen, written 0600 where Claude Code looks, and the sync offset is the file size", async () => {
  const text = linesA(6);
  stored(SESSION_B, linesA(2, 0, SESSION_B), { title: "Older work", lastActivityAt: "2026-12-10T08:00:00.000Z" });
  stored(SESSION_A, text);
  stored("0a1b2c3d-9999-4999-8999-999999999999", linesA(1), { projectId: "p_other", lastActivityAt: "2026-12-14T10:00:00.000Z" });

  const r = await pull();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /Your most recently active session of this project: Fix checkout rounding\s+\(ada-macbook, /);
  assert.match(r.stdout, /✓ session pulled/);
  assert.match(r.stdout, new RegExp(`Continue it here \\(run in this folder\\):\\s+claude --resume ${SESSION_A}\\n`));
  assert.match(r.stdout, /paths recorded in it \(\/Users\/ada\/shop\) are that machine's, not this one's/);
  assert.ok(!r.stdout.includes(TEST_TOKEN));

  const list = fake.calls("/api/claude/sessions", "GET")[0];
  assert.deepEqual(list.query, { project: "p_shop", limit: "30" });
  assert.equal(list.auth, `Bearer ${TEST_TOKEN}`);
  assert.equal(rawCalls().length, 1);

  assert.equal(readFileSync(localFile(), "utf8"), text, "byte for byte what the dashboard holds");
  if (process.platform !== "win32") {
    assert.equal(statSync(localFile()).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(localFile())).mode & 0o777, 0o700);
  }
  assert.deepEqual(readdirSync(path.dirname(localFile())), [`${SESSION_A}.jsonl`], "no temp file left behind");

  const s = readState(box.env).sessions[SESSION_A];
  assert.deepEqual([s.file, s.offset, s.size, s.projectId, s.pulledCwd], [localFile(), Buffer.byteLength(text), Buffer.byteLength(text), "p_shop", repo]);

  // the next Stop hook / `phd sync` continues from there: nothing to send, no 409 round trip
  fake.reset();
  const api = createApi({ url: fake.url, token: TEST_TOKEN });
  let up = await syncSession({ api, env: box.env, deviceId: DEVICE_B, sessionId: SESSION_A, file: localFile(), cwd: repo, projectId: "p_shop" });
  assert.deepEqual([up.status, up.sent, fake.calls("/api/claude/sync").length], ["ok", 0, 0]);
  // …and what machine B adds goes up from that offset, first try
  const more = line(50, { cwd: repo });
  writeFileSync(localFile(), text + more);
  up = await syncSession({ api, env: box.env, deviceId: DEVICE_B, sessionId: SESSION_A, file: localFile(), cwd: repo, projectId: "p_shop" });
  assert.equal(up.status, "ok");
  assert.deepEqual(fake.calls("/api/claude/sync").map((q) => [q.body.offset, q.status]), [[Buffer.byteLength(text), 200]]);
  assert.equal(fake.sessions.get(SESSION_A).raw, text + more);
  // `phd sync` by hand finds it too, although its first lines name machine A's folder
  assert.deepEqual(transcriptsForRoot(box.env, repo).map((t) => [t.sessionId, t.cwd]), [[SESSION_A, repo]]);
});

test("(a) the local copy is identical: already up to date, the file is not rewritten", async () => {
  const text = linesA(4);
  stored(SESSION_A, text);
  writeLocal(text);
  const before = statSync(localFile());

  const r = await pull([SESSION_A]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ already up to date/);
  assert.match(r.stdout, new RegExp(`claude --resume ${SESSION_A}`));
  assert.equal(fake.calls("/api/claude/sessions", "GET").length, 0, "a full id needs no list");
  const now = statSync(localFile());
  assert.deepEqual([now.ino, now.mtimeMs], [before.ino, before.mtimeMs]);
  assert.equal(readState(box.env).sessions[SESSION_A].offset, Buffer.byteLength(text));
});

test("(b) the local copy is a byte prefix of the dashboard's: replaced with the longer one", async () => {
  const text = linesA(7);
  const have = linesA(3);
  stored(SESSION_A, text);
  writeLocal(have);

  const r = await pull([SESSION_A.slice(0, 13)]);          // a shortened id is resolved against the project's sessions
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ session updated \(\+/);
  assert.equal(readFileSync(localFile(), "utf8"), text);
  assert.deepEqual(readdirSync(path.dirname(localFile())), [`${SESSION_A}.jsonl`], "nothing to keep: every local byte is in the new file");
  assert.equal(readState(box.env).sessions[SESSION_A].offset, Buffer.byteLength(text));
});

test("(c) the dashboard's copy is a prefix of the local one: nothing is written, `phd sync` is the next step", async () => {
  const text = linesA(3);
  const mine = text + line(40, { cwd: repo }) + line(41, { cwd: repo });
  stored(SESSION_A, text);
  writeLocal(mine);

  const r = await pull([SESSION_A]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /nothing to pull — this machine is AHEAD of the dashboard/);
  assert.match(r.stdout, /send what is new from here:\s+phd sync/);
  assert.equal(readFileSync(localFile(), "utf8"), mine, "local work untouched");
  const s = readState(box.env).sessions[SESSION_A];
  assert.deepEqual([s.offset, s.size], [Buffer.byteLength(text), Buffer.byteLength(mine)], "the upload continues where the dashboard's copy ends");

  const sync = await runCli(["sync", "--no-files"], { env: box.env, cwd: repo });
  assert.equal(sync.code, 0, sync.stdout + sync.stderr);
  assert.equal(fake.sessions.get(SESSION_A).raw, mine);
  assert.deepEqual(fake.calls("/api/claude/sync").map((q) => q.status), [200], "one upload, from the right offset, no 409");
});

test("(d) the copies diverged: refused with the way out; --force takes the dashboard's and keeps the local file as .bak-<timestamp>", async () => {
  const text = linesA(5);
  const mine = linesA(2) + line(70, { cwd: repo, text: "work only this machine has" });
  stored(SESSION_A, text);
  writeLocal(mine);

  let r = await pull([SESSION_A]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /already has a different copy of session .* nothing was changed/);
  assert.match(r.stderr, new RegExp(`phd pull ${SESSION_A} --force`));
  assert.doesNotMatch(r.stdout, /claude --resume/);
  assert.equal(readFileSync(localFile(), "utf8"), mine);
  assert.deepEqual(readdirSync(path.dirname(localFile())), [`${SESSION_A}.jsonl`]);
  assert.equal(readState(box.env).sessions[SESSION_A], undefined, "a refused pull changes no sync state");

  r = await pull([SESSION_A, "--force"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /local copy replaced with the dashboard's/);
  assert.equal(readFileSync(localFile(), "utf8"), text);
  const kept = readdirSync(path.dirname(localFile())).filter((n) => n !== `${SESSION_A}.jsonl`);
  assert.equal(kept.length, 1);
  assert.match(kept[0], new RegExp(`^${SESSION_A}\\.jsonl\\.bak-\\d{8}-\\d{6}$`));
  assert.equal(readFileSync(path.join(path.dirname(localFile()), kept[0]), "utf8"), mine, "the local work is still there");
  assert.ok(r.stdout.includes(kept[0]), "and the person is told where");
  assert.equal(readState(box.env).sessions[SESSION_A].offset, Buffer.byteLength(text));
  assert.deepEqual(transcriptsForRoot(box.env, repo).map((t) => t.sessionId), [SESSION_A], "the backup is not mistaken for a session");
});

test("--list prints the project's sessions (name, device, when, size, id) and writes nothing", async () => {
  stored(SESSION_A, linesA(6));
  stored(SESSION_B, linesA(2, 0, SESSION_B), { title: "Older work", name: "invoice export", status: "ended", lastActivityAt: "2026-12-10T08:00:00.000Z" });
  stored("0a1b2c3d-9999-4999-8999-999999999999", linesA(1), { projectId: "p_other", title: "Another project" });

  const r = await pull(["--list"]);
  assert.equal(r.code, 0, r.stderr);
  const out = r.stdout;
  assert.ok(out.indexOf("Fix checkout rounding") < out.indexOf("invoice export"), "most recently active first; a given name wins over the title");
  assert.match(out, /ada-macbook · .* · \d+(\.\d+)? (B|KB) · 2 turns · main/);
  assert.ok(out.includes(SESSION_A) && out.includes(SESSION_B));
  assert.match(out, /invoice export\s+\(ended\)/);
  assert.doesNotMatch(out, /Another project/);
  assert.match(out, /phd pull <session id>/);
  assert.equal(fake.requests.filter((q) => q.path.endsWith("/raw")).length, 0);
  assert.equal(existsSync(path.join(box.claudeDir, "projects")), false);

  fake.sessions.clear();
  const none = await pull(["--list"]);
  assert.equal(none.code, 0);
  assert.match(none.stdout, /no synced sessions for this project yet/);
  const nothing = await pull();
  assert.equal(nothing.code, 1);
  assert.match(nothing.stderr, /no synced sessions for this project yet/);
});

test("a folder that is not linked: a clear error and `phd link`, before any request", async () => {
  stored(SESSION_A, linesA(3));
  const bare = makeRepo(path.join(box.root, "elsewhere"), box.env);
  const r = await runCli(["resume", SESSION_A], { env: box.env, cwd: bare });        // the alias
  assert.equal(r.code, 1);
  assert.match(r.stderr, /this folder is not linked to a dashboard project/);
  assert.match(r.stderr, /phd link/);
  assert.equal(fake.requests.length, 0);
  assert.equal(existsSync(path.join(box.claudeDir, "projects")), false);
});

test("a session of another project is not brought here: what is said next would take all of it to the project of this folder", async () => {
  fake.projects.push({ id: "p_blog", ref: "proj2", name: "Blog" });
  stored(SESSION_A, linesA(3), { projectId: "p_blog" });
  const r = await pull([SESSION_A]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /This conversation belongs to Blog #proj2, and this folder to another project\. Nothing was written\./);
  assert.match(r.stderr, /fix: run the same command in the folder of Blog\n/);
  assert.equal(existsSync(path.join(box.claudeDir, "projects")), false);
  assert.equal(readState(box.env).sessions[SESSION_A], undefined);

  // one whose project is gone from the dashboard is brought as before
  stored(SESSION_A, linesA(3), { projectId: "p_gone" });
  assert.equal((await pull([SESSION_A])).code, 0);
});

test("an id the dashboard does not know (404): says so, points at --list, writes nothing", async () => {
  const unknown = "ffffffff-0000-4000-8000-000000000000";
  const r = await pull([unknown]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, new RegExp(`the dashboard has no session ${unknown}`));
  assert.match(r.stderr, /phd pull --list/);
  assert.equal(rawCalls(unknown)[0].status, 404);
  assert.equal(existsSync(path.join(box.claudeDir, "projects")), false);
  assert.equal(readState(box.env).sessions[unknown], undefined);

  // an answer that is not a transcript (a proxy's page with 200) is never written either
  fake.failNext.push({ match: /GET \/api\/claude\/sessions\/.*\/raw/, status: 200, body: { error: "please sign in" }, times: 1 });
  const odd = await pull([unknown]);
  assert.equal(odd.code, 1);
  assert.match(odd.stderr, /did not answer with a transcript/);
  assert.equal(existsSync(path.join(box.claudeDir, "projects")), false);
});

test("compareCopies: the four relations, decided on bytes", () => {
  const a = Buffer.from("line one\nline two\n");
  assert.equal(compareCopies(null, a), "absent");
  assert.equal(compareCopies(Buffer.from(a), a), "identical");
  assert.equal(compareCopies(a.subarray(0, 9), a), "local-is-prefix");
  assert.equal(compareCopies(Buffer.concat([a, Buffer.from("three\n")]), a), "server-is-prefix");
  assert.equal(compareCopies(Buffer.from("line one\nline 2wo\n"), a), "diverged", "same length, other bytes");
  assert.equal(compareCopies(Buffer.from("line 0ne\n"), a), "diverged");
  assert.equal(compareCopies(Buffer.alloc(0), a), "local-is-prefix", "an empty local file has nothing to lose");
});
