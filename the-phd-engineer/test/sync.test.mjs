/** Transcript sync: whole-line chunks, resume after 409, a file that grew, two runs at once. */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs, { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createApi } from "../lib/api.mjs";
import { collectClaudeFiles, reportClaudeFiles, skillDescriptor } from "../lib/claudeFiles.mjs";
import { chunkMeta, encodeCwd, findTranscript, MAX_BODY_BYTES, MAX_CHUNK_BYTES, MAX_LINE_BYTES, syncSession, transcriptHead, transcriptsForRoot } from "../lib/sessions.mjs";
import { localTranscriptPath } from "../lib/pull.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { cleanup, makeRepo, PACKAGE_ROOT, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { appendLines, line, SESSION_A, SESSION_B, transcriptPath, writeTranscript } from "./helpers/transcripts.mjs";

const DEVICE = "dev_0123456789abcdef01234567";
let fake, api, box;

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.sessions.clear(); fake.failNext.length = 0; fake.busyOnce.clear(); fake.delayMs = 0;
  fake.devices.set(DEVICE, { id: DEVICE, name: "test box", paths: {}, token: TEST_TOKEN });
  api = createApi({ url: fake.url, token: TEST_TOKEN });
});

const posts = () => fake.calls("/api/claude/sync", "POST");
const run = (file, extra = {}) => syncSession({ api, env: box.env, deviceId: DEVICE, sessionId: SESSION_A, file, cwd: "/work/shop", projectId: "p_shop", ...extra });

test("chunks are whole lines, sized in BYTES, contiguous, and add up to the file exactly", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 40 });
  const size = Buffer.byteLength(text);
  assert.ok(size > text.length, "the fixture has multi-byte characters, so byte and character offsets differ");

  const r = await run(file, { chunkBytes: 1500 });
  assert.equal(r.status, "ok");
  assert.equal(r.sent, size);
  assert.equal(r.offset, size);
  assert.ok(r.chunks > 5, `several chunks (${r.chunks})`);

  let expected = 0;
  for (const p of posts()) {
    assert.equal(p.body.offset, expected, "each chunk starts where the previous one ended");
    assert.ok(p.body.chunk.endsWith("\n"), "a chunk ends on a line boundary");
    assert.ok(Buffer.byteLength(p.body.chunk) <= 1500);
    for (const l of p.body.chunk.split("\n").filter(Boolean)) JSON.parse(l);   // every line is complete JSON
    expected += Buffer.byteLength(p.body.chunk);
    assert.equal(p.auth, `Bearer ${TEST_TOKEN}`);
    assert.equal(p.body.deviceId, DEVICE);
    assert.equal(p.body.projectId, "p_shop");
    assert.equal(p.body.cwd, "/work/shop");
    assert.equal(p.body.gitBranch, "main");
  }
  const stored = fake.sessions.get(SESSION_A);
  assert.equal(stored.raw, text, "the dashboard holds the file byte for byte");
  assert.equal(stored.byteCount, size);
  assert.equal(stored.turnCount, 40);
  assert.equal(stored.model, "claude-test-model-1");
  assert.equal(readState(box.env).sessions[SESSION_A].offset, size);
  assert.equal(r.turnCount, 40);
});

test("a half-written last line waits for the next run", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 3 });
  const torn = line(3).slice(0, 40);                       // no newline yet
  appendFileSync(file, torn);
  let r = await run(file);
  assert.equal(r.sent, Buffer.byteLength(text));
  assert.equal(fake.sessions.get(SESSION_A).raw, text);

  r = await run(file);
  assert.deepEqual([r.status, r.sent], ["ok", 0], "still torn: nothing to send");
  assert.equal(posts().length, 1);

  appendFileSync(file, line(3).slice(40));                 // the writer finishes the line
  r = await run(file);
  assert.equal(r.sent, Buffer.byteLength(line(3)));
  assert.equal(fake.sessions.get(SESSION_A).raw, text + line(3));
});

test("the file grew between runs: only the new bytes are sent", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 5 });
  await run(file);
  fake.reset();
  const more = appendLines(file, { count: 3, from: 5 });
  const r = await run(file);
  assert.equal(r.sent, Buffer.byteLength(more));
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].body.offset, Buffer.byteLength(text));
  assert.equal(posts()[0].body.chunk, more);
  assert.equal(fake.sessions.get(SESSION_A).raw, text + more);

  fake.reset();
  const again = await run(file);
  assert.deepEqual([again.status, again.sent, posts().length], ["ok", 0, 0], "nothing new → not even a request");
});

test("resume after 409: local state is gone, the dashboard says where to continue", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 10 });
  await run(file);
  const more = appendLines(file, { count: 4, from: 10 });
  updateState((s) => { delete s.sessions[SESSION_A]; }, box.env);          // e.g. state.json was deleted
  fake.reset();

  const r = await run(file);
  assert.equal(r.status, "ok");
  const all = posts();
  assert.equal(all[0].body.offset, 0, "it starts from what it knows: nothing");
  assert.equal(all.length, 2, "one refused attempt, then the real piece");
  assert.equal(all[1].body.offset, Buffer.byteLength(text), "continued from expectedOffset");
  assert.equal(r.sent, Buffer.byteLength(more), "nothing was uploaded twice");
  assert.equal(fake.sessions.get(SESSION_A).raw, text + more);
  assert.equal(readState(box.env).sessions[SESSION_A].offset, Buffer.byteLength(text + more));
});

test("resume after 409 the other way: the dashboard has LESS than local state thinks", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 6 });
  await run(file);
  fake.sessions.delete(SESSION_A);                       // the synced copy was deleted in the dashboard
  appendLines(file, { count: 1, from: 6 });
  fake.reset();
  const r = await run(file);
  assert.equal(r.status, "ok");
  assert.equal(posts()[0].body.offset, Buffer.byteLength(text));
  assert.equal(posts()[1].body.offset, 0);
  assert.equal(fake.sessions.get(SESSION_A).raw, readFileSync(file, "utf8"));
});

test("two runs at once: the second backs off, and every byte is stored once", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 30 });
  fake.delayMs = 60;
  const [a, b] = await Promise.all([run(file, { chunkBytes: 1500 }), run(file, { chunkBytes: 1500 })]);
  assert.deepEqual([a.status, b.status].sort(), ["busy", "ok"]);
  assert.equal(fake.sessions.get(SESSION_A).raw, text);

  // a second process that waits for the lock finds nothing left to do
  fake.reset();
  const { text: t2 } = writeTranscript(box.claudeDir, { count: 30, sessionId: SESSION_B });
  const fileB = transcriptPath(box.claudeDir, "/work/shop", SESSION_B);
  const [c, d] = await Promise.all([run(fileB, { sessionId: SESSION_B, chunkBytes: 1500 }), run(fileB, { sessionId: SESSION_B, chunkBytes: 1500, lockWaitMs: 15_000 })]);
  assert.deepEqual([c.status, d.status], ["ok", "ok"]);
  assert.equal(c.sent + d.sent, Buffer.byteLength(t2));
  assert.equal(fake.sessions.get(SESSION_B).raw, t2);
});

test("409 { busy: true } — another upload of that piece is in flight: stop, do not loop", async () => {
  const { file } = writeTranscript(box.claudeDir, { count: 4 });
  fake.busyOnce.add(SESSION_A);
  const r = await run(file);
  assert.equal(r.status, "busy");
  assert.equal(posts().length, 1, "exactly one request — no retry loop");
  assert.equal(fake.sessions.has(SESSION_A), false);
  const next = await run(file);
  assert.equal(next.status, "ok", "the next run picks it up");
});

test("diverged copies stop the upload instead of corrupting the stored transcript", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 4 });
  // the dashboard holds MORE than this file has (the same session id uploaded from elsewhere)
  fake.sessions.set(SESSION_A, { byteCount: Buffer.byteLength(text) + 500, raw: "x".repeat(Buffer.byteLength(text) + 500), turnCount: 9 });
  let r = await run(file);
  assert.equal(r.status, "diverged");
  assert.equal(r.sent, 0);
  assert.ok(readState(box.env).sessions[SESSION_A].diverged);

  // …or expects an offset in the MIDDLE of one of our lines
  fake.sessions.set(SESSION_A, { byteCount: 17, raw: "x".repeat(17), turnCount: 0 });
  r = await run(file);
  assert.equal(r.status, "diverged");
  assert.equal(fake.sessions.get(SESSION_A).byteCount, 17, "nothing was appended");
});

test("a session that went on at another computer is not \"diverged\" here: every line of this file is there", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 4 });
  await run(file);
  const s = fake.sessions.get(SESSION_A), more = "x".repeat(300) + "\n";
  Object.assign(s, { raw: s.raw + more, byteCount: s.byteCount + more.length });
  const r = await run(file, { event: "end" });                       // the window that stood open here is closed
  assert.deepEqual([r.status, r.behind], ["ok", true]);
  assert.deepEqual([s.status, s.raw], ["active", text + more], "the end is not this computer's to say");
  assert.equal(readState(box.env).sessions[SESSION_A].diverged ?? null, null);
});

test("asked for by hand, phd looks whether the dashboard still has the session (#card1575)", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 4 });
  await run(file);
  fake.sessions.delete(SESSION_A);                                    // a person deleted it in the dashboard
  fake.reset();
  assert.equal((await run(file)).sent, 0);
  assert.equal(posts().length, 0, "a hook with nothing new asks nothing");
  assert.equal((await run(file, { ask: true })).sent, Buffer.byteLength(text));
  assert.equal(fake.sessions.get(SESSION_A).raw, text);
  fake.reset();
  const again = await run(file, { ask: true });
  assert.deepEqual([again.status, again.sent, posts().length], ["ok", 0, 1], "one small question when all is there");
});

test("event: \"end\" is sent as an empty chunk at the final offset, after the data", async () => {
  const { file, text } = writeTranscript(box.claudeDir, { count: 3 });
  const r = await run(file, { event: "end" });
  assert.equal(r.status, "ok");
  const all = posts();
  assert.equal(all.length, 2);
  assert.equal(all[0].body.event, undefined);
  assert.deepEqual([all[1].body.offset, all[1].body.chunk, all[1].body.event], [Buffer.byteLength(text), "", "end"]);
  assert.equal(fake.sessions.get(SESSION_A).status, "ended");

  fake.reset();
  await run(file, { event: "end" });
  assert.equal(posts().length, 1, "already uploaded: just the end marker");
  assert.equal(posts()[0].body.chunk, "");
});

const imageLine = (n) => JSON.stringify({ type: "user", cwd: "/work/shop", message: { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(n) } }] } }) + "\n";

test("a line longer than a chunk is sent ALONE and stored — the lines around it never share its request", async () => {
  const file = transcriptPath(box.claudeDir, "/work/shop");
  mkdirSync(path.dirname(file), { recursive: true });
  const small = line(0), huge = imageLine(4_300_000), tail = line(2);
  writeFileSync(file, small + huge + tail);
  assert.ok(Buffer.byteLength(huge) > 4 * 1024 * 1024, "over the server's limit for a chunk of several lines");

  const r = await run(file);
  assert.equal(r.status, "ok");
  assert.equal(r.sent, Buffer.byteLength(small + huge + tail));
  assert.deepEqual(posts().map((p) => p.body.chunk.length), [small.length, huge.length, tail.length], "before · the long line alone · after");
  assert.ok(posts().every((p) => p.status === 200), "nothing was refused — a multi-line chunk over 4 MiB would have been (\"sent alone\")");
  assert.equal(fake.sessions.get(SESSION_A).raw, small + huge + tail);
  assert.equal(readState(box.env).sessions[SESSION_A].blocked ?? null, null);
});

test("the fake refuses what the server refuses: several lines over 4 MiB, one line over 24 MiB", async () => {
  assert.ok(MAX_CHUNK_BYTES <= 4 * 1024 * 1024 && MAX_LINE_BYTES <= 24 * 1024 * 1024 && MAX_BODY_BYTES <= 32_000_000, "the agent's limits stay within the server's");
  const two = imageLine(2_200_000) + imageLine(2_200_000);
  const post = (chunk) => api.post("/api/claude/sync", { deviceId: DEVICE, sessionId: SESSION_B, cwd: "/work/shop", offset: 0, chunk }).then(() => null, (e) => e);
  let e = await post(two);
  assert.equal(e.status, 400);
  assert.match(e.body.error, /chunk too large .* sent alone/);
  e = await post("x".repeat(24 * 1024 * 1024) + "\n");
  assert.equal(e.status, 400);
  assert.match(e.body.error, /^line too large/);
  assert.equal(fake.sessions.has(SESSION_B), false);
});

test("blocked = a line the server really refuses: remembered at its offset, not pushed again on every run", async () => {
  const file = transcriptPath(box.claudeDir, "/work/shop");
  mkdirSync(path.dirname(file), { recursive: true });
  const small = line(0), huge = imageLine(4_300_000);
  writeFileSync(file, small + huge + line(2));
  fake.failNext.push({ match: /POST \/api\/claude\/sync/, status: 400, body: { error: "line too large (4300180 bytes; a single line may be up to 25165824)" }, times: 1, skip: 1 });

  let r = await run(file);
  assert.equal(r.status, "blocked");
  assert.match(r.reason, /the dashboard refused one 4\.\d MB transcript line \(line too large/);
  assert.equal(r.sent, Buffer.byteLength(small), "what came before the long line is up");
  assert.equal(posts().length, 2);
  assert.equal(posts()[1].body.chunk.length, huge.length, "the long line went alone, whole");
  assert.equal(fake.sessions.get(SESSION_A).raw, small);
  assert.equal(readState(box.env).sessions[SESSION_A].blocked.at, Buffer.byteLength(small));

  fake.reset();
  r = await run(file);
  assert.equal(r.status, "blocked");
  assert.equal(posts().length, 0, "a hook does not push 4 MB again on every turn");

  r = await run(file, { retryBlocked: true });
  assert.equal(r.status, "ok", "`phd sync` by hand offers it again — and this time the server takes it");
  assert.equal(readState(box.env).sessions[SESSION_A].blocked ?? null, null);
  assert.equal(fake.sessions.get(SESSION_A).byteCount, readFileSync(file).length);
});

test("a line over the agent's own limit is never offered: blocked without a request", async () => {
  const file = transcriptPath(box.claudeDir, "/work/shop");
  mkdirSync(path.dirname(file), { recursive: true });
  const small = line(0);
  writeFileSync(file, small + imageLine(300_000) + line(2));
  const r = await run(file, { chunkBytes: 100_000, lineBytes: 200_000 });
  assert.equal(r.status, "blocked");
  assert.match(r.reason, /larger than .* more than the dashboard accepts/);
  assert.equal(posts().length, 1, "only the line before it was sent");
  assert.equal(fake.sessions.get(SESSION_A).raw, small);
});

test("an unknown device is an error the caller can explain; bad ids and missing files are skipped", async () => {
  const { file } = writeTranscript(box.claudeDir, { count: 2 });
  fake.devices.clear();
  await assert.rejects(run(file), (e) => e.status === 404 && /unknown device/.test(e.message));
  assert.equal((await run(file, { sessionId: "short" })).status, "skipped");
  fake.devices.set(DEVICE, { id: DEVICE, paths: {}, token: TEST_TOKEN });
  assert.equal((await run(path.join(box.root, "nope.jsonl"))).status, "missing");
});

test("the fake dashboard refuses a request that is no JSON in the words of the real one", async () => {
  const source = path.resolve(PACKAGE_ROOT, "..", "the-phd-engineer-project-dashboard", "src", "lib", "api.ts");      // not there when the package stands alone
  const res = await fetch(`${fake.url}/api/claude/sync`, { method: "POST", headers: { authorization: `Bearer ${TEST_TOKEN}`, "content-type": "application/json" }, body: '{"chunk": ' });
  const { error } = await res.json();
  assert.deepEqual([res.status, error], [400, "The request is not valid JSON. Nothing was saved."]);
  if (fs.existsSync(source)) assert.ok(readFileSync(source, "utf8").includes(`new BodyError(400, "${error}")`), "src/lib/api.ts says something else now");
});

test("finding transcripts: the folder name is lossy, the recorded cwd decides", () => {
  const root = "/work/my-app";
  writeTranscript(box.claudeDir, { cwd: root, sessionId: SESSION_A, count: 2 });
  writeTranscript(box.claudeDir, { cwd: `${root}/packages/web`, sessionId: SESSION_B, count: 2 });
  writeTranscript(box.claudeDir, { cwd: "/work/my-app-other", sessionId: "99999999-0000-4000-8000-000000000001", count: 2 });   // encodes to a name that STARTS like root's
  writeTranscript(box.claudeDir, { cwd: "/work/my/app", sessionId: "99999999-0000-4000-8000-000000000002", count: 2 });        // encodes to the SAME name as root
  mkdirSync(path.join(box.claudeDir, "projects", encodeCwd(root), SESSION_A, "subagents"), { recursive: true });
  writeFileSync(path.join(box.claudeDir, "projects", encodeCwd(root), SESSION_A, "subagents", "agent-abcdef123456.jsonl"), line(0));
  assert.equal(encodeCwd("/work/my/app"), encodeCwd(root));

  const found = transcriptsForRoot(box.env, root);
  assert.deepEqual(found.map((t) => t.sessionId).sort(), [SESSION_A, SESSION_B].sort());
  assert.equal(found.find((t) => t.sessionId === SESSION_B).cwd, `${root}/packages/web`);
  assert.equal(findTranscript(box.env, SESSION_B).cwd, `${root}/packages/web`);
  assert.equal(findTranscript(box.env, "not-there-0000"), null);
  assert.deepEqual(transcriptHead(transcriptPath(box.claudeDir, root)), { cwd: root, gitBranch: "main" });
  assert.deepEqual(chunkMeta(line(1, { gitBranch: "feat/x" })), { gitBranch: "feat/x", model: "claude-test-model-1" });
  assert.deepEqual(chunkMeta(`{"type":"user","message":{"content":"say \\"gitBranch\\":\\"evil\\""}}\n`), { gitBranch: undefined, model: undefined });
});

test("a folder inside with a link of its own keeps its sessions: nothing of it is filed under the project around it, or sent to another dashboard", () => {
  const root = path.join(box.root, "Shop");
  const link = (dir, project, url = fake.url) => writeTree(dir, { ".phd.json": JSON.stringify({ project, url }) });
  link(root, "p_shop"); link(path.join(root, "backend"), "p_backend"); link(path.join(root, "client"), "p_shop", "https://other.example.com"); link(path.join(root, "fix"), "p_shop");
  writeTree(path.join(root, "broken"), { ".phd.json": "{" });
  const ran = { "": 1, "docs/plan": 2, "backend": 3, "backend/src": 4, "client": 5, "fix": 6, "broken": 7, "gone": 8 };
  const id = (n) => `99999999-0000-4000-8000-00000000000${n}`;
  for (const [rel, n] of Object.entries(ran)) writeTranscript(box.claudeDir, { cwd: path.join(root, rel), sessionId: id(n), count: 2 });

  const of = (dir) => transcriptsForRoot(box.env, dir).map((t) => t.sessionId).sort();
  assert.deepEqual(of(root), [1, 2, 6, 8].map(id), "its own, and those of another copy of the same project. A folder that is gone counts for the one around it");
  assert.deepEqual(of(path.join(root, "backend")), [3, 4].map(id));
  // Some editors on Windows put a mark before the first letter of a file. The folder counted as not linked (#card1797).
  writeTree(path.join(root, "broken"), { ".phd.json": `\ufeff${JSON.stringify({ project: "p_broken", url: fake.url })}` });
  assert.deepEqual(of(path.join(root, "broken")), [id(7)]);
});

for (const [k, name] of ["Café", "দোকান"].entries()) test(`a folder whose name the Finder stored as two signs has the sessions and the memory that Claude Code keeps under one: ${name}`, { skip: process.platform !== "darwin" && "only the disk of a Mac opens one folder under both spellings" }, async () => {
  const root = path.join(box.root, name.normalize("NFD")), given = root.normalize("NFC"), dashes = (dir) => dir.replace(/[^A-Za-z0-9]/g, "-");      // as the disk has it, and as Claude Code names it
  makeRepo(root, box.env, { ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  const id = (n) => `99999999-0000-4000-8000-0000000000${k}${n}`, wrote = (cwd, n) => writeTranscript(box.claudeDir, { cwd, sessionId: id(n), count: 2 }).file;
  wrote(given, 1); wrote(path.join(given, "src"), 2);
  wrote(path.join(box.root, dashes(path.basename(given))), 3);                 // another folder, for which Claude Code has the same name
  const older = path.join(box.claudeDir, "projects", dashes(root));            // where `phd pull` up to 0.3.7 put a session
  mkdirSync(older); fs.renameSync(wrote(root, 4), path.join(older, `${id(4)}.jsonl`));
  writeFileSync(path.join(older, `${id(1)}.jsonl`), line(0, { cwd: given, sessionId: id(1) }));      // and a copy of one that went on where it began

  const of = (dir) => transcriptsForRoot(box.env, dir).map((t) => t.sessionId).sort(), all = [1, 2, 4].map(id);
  assert.deepEqual([of(root), of(given)], [all, all], "from a terminal, and from Claude Code");
  const first = transcriptsForRoot(box.env, root).find((t) => t.sessionId === id(1)), place = path.join(box.claudeDir, "projects", dashes(given));
  assert.deepEqual([first.cwd, path.dirname(first.file)], [given, place], "the dashboard gets the name that Claude Code gave, and the copy that goes on");
  assert.equal(path.dirname(localTranscriptPath(box.env, root, id(1))), place, "phd pull puts a session where claude --resume looks");
  writeTree(place, { "memory/MEMORY.md": "- remembers things\n" });
  assert.deepEqual(collectClaudeFiles(box.env, [{ root, projectId: "p_shop" }]).filter((f) => f.project).map((f) => f.rel), ["memory/MEMORY.md"]);

  // a hook up to 0.3.7 noted the folder a second time, under the name that Claude Code gave it
  updateState((s) => { s.links = { [root]: { projectId: "p_shop", url: fake.url }, [given]: { projectId: "p_shop", url: fake.url } }; }, box.env);
  const phd = (...args) => runCli(args, { env: { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }, cwd: root }).then((r) => r.stdout);
  assert.match(await phd("sync", "--all"), /3 sessions checked · \S+ KB uploaded\n/);
  assert.match(await phd("sync"), /3 sessions checked · 0 B uploaded\n/, "the copy that stayed behind does not count as diverged");
  assert.match(await phd("status"), /sessions    3 on this machine, 3 fully uploaded/);
});

test("a session by its id: the copy that lies where Claude Code looks, not the one that an older phd pull left under the other name", { skip: process.platform !== "darwin" && "only the disk of a Mac opens one folder under both spellings" }, async () => {
  const root = path.join(box.root, "দোকান".normalize("NFD"), "shop"), given = root.normalize("NFC"), away = "/Users/alex/elsewhere/shop";
  makeRepo(root, box.env, { ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  const older = path.join(box.claudeDir, "projects", root.replace(/[^A-Za-z0-9]/g, "-")), left = (id, cwd) => writeFileSync(path.join(older, `${id}.jsonl`), line(0, { cwd, sessionId: id }));
  mkdirSync(older, { recursive: true });
  assert.ok(path.basename(older) < encodeCwd(root), "the old copy is the first one that the disk names");
  // one began here. The other came from another computer: with an older phd, then again with this one, and it went on
  const { file } = writeTranscript(box.claudeDir, { cwd: given, count: 3 }), pulled = localTranscriptPath(box.env, root, SESSION_B);
  left(SESSION_A, given); left(SESSION_B, away);
  writeFileSync(pulled, [0, 1, 2].map((i) => line(i, { cwd: away, sessionId: SESSION_B })).join(""));
  updateState((s) => { s.sessions[SESSION_B] = { file: pulled, pulledCwd: root }; }, box.env);
  assert.deepEqual([SESSION_A, SESSION_B].map((id) => findTranscript(box.env, id).file), [file, pulled]);

  const phd = (...args) => runCli(["sync", ...args], { env: { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }, cwd: root });
  await phd();
  assert.deepEqual((await Promise.all([SESSION_A, SESSION_B].map((id) => phd("--session", id)))).map((r) => [r.code, /up to date/.test(r.stdout)]), [[0, true], [0, true]]);
  assert.match((await phd()).stdout, /2 sessions checked · 0 B uploaded\n/, "and phd sync keeps to that copy");

  // copies in two folders are another thing, and no name says which one goes on: the first, as before
  const id = "99999999-0000-4000-8000-000000000003", first = path.join(path.dirname(writeTranscript(box.claudeDir, { cwd: "/work/app", count: 1 }).file), `${id}.jsonl`);
  writeTranscript(box.claudeDir, { cwd: "/work/shop", sessionId: id }); writeFileSync(first, line(0, { cwd: "/work/shop", sessionId: id }));
  assert.equal(findTranscript(box.env, id).file, first);
});

test("a folder without such a letter: the disk is not asked how it spells the name", () => {
  const { native } = fs.realpathSync;
  let asked = 0;
  fs.realpathSync.native = (...a) => { asked++; return native(...a); };
  try { transcriptsForRoot(box.env, path.join(box.root, "Shop")); assert.equal(asked, 0); } finally { fs.realpathSync.native = native; }
});

test(".claude files report: memory with content, skills by name and description only, every linked checkout, nothing else", async () => {
  const root = path.join(box.root, "shop");
  const other = path.join(box.root, "unlinked");
  writeTree(box.claudeDir, {
    "CLAUDE.md": "# my global memory\n",
    "settings.json": `{"env":{"SECRET":"do-not-send"}}`,
    "skills/pdf-tools/SKILL.md": `---\nname: pdf-tools\ndescription: >\n  Read and split\n  PDF files.\n---\n\nSECRET BODY that must never be uploaded\n`,
    "skills/plain/SKILL.md": `---\nname: "plain"\ndescription: 'One line.'\n---\nbody\n`,
    "skills/not-a-skill/notes.txt": "x",
    [`projects/${encodeCwd(root)}/memory/MEMORY.md`]: "- remembers things\n",
    [`projects/${encodeCwd(root)}/memory/decisions.md`]: "decided\n",
    [`projects/${encodeCwd(other)}/memory/MEMORY.md`]: "private to an unlinked folder\n",
  });
  writeTree(root, { "CLAUDE.md": "# shop memory\n", ".claude/skills/release/SKILL.md": `---\nname: release\ndescription: Cut a release.\n---\n`, ".env": "TOKEN=nope" });
  writeTree(other, { "CLAUDE.md": "# unlinked\n" });

  const files = collectClaudeFiles(box.env, [{ root, projectId: "p_shop" }]);
  const key = (f) => `${f.kind}:${f.project ?? "-"}:${f.rel}`;
  assert.deepEqual(files.map(key).sort(), [
    "memory:-:~/.claude/CLAUDE.md",
    "memory:p_shop:CLAUDE.md",
    "memory:p_shop:memory/MEMORY.md",
    "memory:p_shop:memory/decisions.md",
    "skill:-:~/.claude/skills/pdf-tools/SKILL.md",
    "skill:-:~/.claude/skills/plain/SKILL.md",
    "skill:p_shop:.claude/skills/release/SKILL.md",
  ].sort());
  const skill = files.find((f) => f.rel.endsWith("pdf-tools/SKILL.md"));
  assert.deepEqual([skill.name, skill.description, skill.content], ["pdf-tools", "Read and split PDF files.", undefined]);
  assert.equal(files.find((f) => f.rel === "memory/MEMORY.md").content, "- remembers things\n");
  const wire = JSON.stringify(files);
  for (const secret of ["SECRET BODY", "do-not-send", "TOKEN=nope", "unlinked"]) assert.ok(!wire.includes(secret), `"${secret}" stays on the machine`);

  const r = await reportClaudeFiles({ api, env: box.env, deviceId: DEVICE, links: [{ root, projectId: "p_shop" }] });
  assert.deepEqual([r.saved, r.memory, r.skills], [7, 4, 3]);
  assert.equal(fake.claudeFiles.get(DEVICE).length, 7);
  assert.deepEqual(skillDescriptor("no front matter"), { name: null, description: null });
});

test("what the report of the .claude files cuts or leaves out is said by phd sync, and in the file itself (#card1797)", async () => {
  const root = path.join(box.root, "shop"), rows = Object.fromEntries(Array.from({ length: 402 }, (_, i) => [`.claude/skills/s${String(i).padStart(3, "0")}/SKILL.md`, `---\nname: s${i}\n---\n`]));
  makeRepo(root, box.env, { ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }), "CLAUDE.md": `${"x".repeat(199_999)}😀${"y".repeat(50_000)}` });
  writeTree(box.claudeDir, { "CLAUDE.md": "# mine\n" });
  fake.claudeFiles.clear();
  const phd = async () => { const r = await runCli(["sync"], { env: { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }, cwd: root }); assert.equal(r.code, 0, r.stderr); return r.stdout; };
  const said = await phd(), sent = () => fake.claudeFiles.values().next().value, cut = sent().find((f) => f.project && f.rel === "CLAUDE.md");
  assert.match(said, new RegExp(`\\.claude files reported: 2 memory files \\(with content\\), 0 skills .*\\n    Sent without the end, because a file may have 200,000 characters: ${path.join(root, "CLAUDE.md")}\\n`));
  assert.equal(cut.content, "x".repeat(199_999), "and no half emoji at the end");
  assert.equal(cut.description, "Only the first 200,000 of 250,001 characters are here. The whole file is on the computer.");
  assert.equal(sent().find((f) => !f.project).description, undefined);

  writeTree(root, rows);
  assert.match(await phd(), /\n {4}400 of 404 files were sent, the most that the dashboard keeps of one computer\. Not sent: 4 skills\n/);
  assert.equal(sent().length, 400);

  // 6 MB for all of them together: that was in the file already, and now a person reads it too
  fake.claudeFiles.clear();
  const many = path.join(box.root, "many");
  writeTree(many, { "CLAUDE.md": "z" });
  writeTree(path.join(box.claudeDir, "projects", encodeCwd(many), "memory"), Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`m${String(i).padStart(2, "0")}.md`, "é".repeat(100_000)])));
  const r = await reportClaudeFiles({ api, env: box.env, deviceId: DEVICE, links: [{ root: many, projectId: "p_many" }] });
  assert.deepEqual(r.leftOut, [`Sent without the text, because all memory files together may have 6 MB: ${["29", "30"].map((n) => path.join(box.claudeDir, "projects", encodeCwd(many), "memory", `m${n}.md`)).join(" and ")}`]);
  assert.equal(JSON.stringify(sent()).includes(box.root), false, "where a file lies on this computer is for the person here");
});

test("more skills than the dashboard keeps of one computer: the memory of every project goes first, then its own skills (#card1797)", async () => {
  const links = ["shop", "blog"].map((name) => {
    const root = path.join(box.root, name);
    writeTree(root, { "CLAUDE.md": `# ${name}\n`, ".claude/skills/release/SKILL.md": "---\nname: release\n---\n" });
    writeTree(path.join(box.claudeDir, "projects", encodeCwd(root), "memory"), { "MEMORY.md": `- ${name}\n` });
    return { root, projectId: `p_${name}` };
  });
  writeTree(box.claudeDir, { "CLAUDE.md": "# mine\n", ...Object.fromEntries(Array.from({ length: 410 }, (_, i) => [`skills/s${i}/SKILL.md`, `---\nname: s${i}\n---\n`])) });
  const r = await reportClaudeFiles({ api, env: box.env, deviceId: DEVICE, links });
  assert.deepEqual([r.memory, r.skills, r.leftOut], [5, 395, ["400 of 417 files were sent, the most that the dashboard keeps of one computer. Not sent: 17 skills"]]);
  const sent = fake.claudeFiles.get(DEVICE).filter((f) => f.project);
  assert.deepEqual(sent.map((f) => `${f.project} ${f.rel}`).sort(), links.flatMap(({ projectId }) => ["CLAUDE.md", "memory/MEMORY.md", ".claude/skills/release/SKILL.md"].map((rel) => `${projectId} ${rel}`)).sort());
});
