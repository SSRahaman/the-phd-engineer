/**
 * A session that is asked for by its id goes to the project of the folder it ran in, or nowhere (#card1797): `phd sync --session` and Claude's
 * tool `phd_sync_session`. By its id it was sent from any folder of the computer, under the project of the folder where somebody asked.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { handleMessage } from "../lib/mcp.mjs";
import { expectUpload } from "../lib/sessions.mjs";
import { updateState } from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { appendLines, line, transcriptPath, writeTranscript } from "./helpers/transcripts.mjs";

const OTHER = "https://other.example.com", DEVICE = "dev_0123456789abcdef01234567";
let fake, box, shop;
const at = (...p) => path.join(box.root, ...p);
const linkFile = (project, url = fake.url) => ({ ".phd.json": JSON.stringify({ project, url }) });

before(async () => {
  fake = await startFakeDashboard({ projects: ["shop", "blog", "backend"].map((name, i) => ({ id: `p_${name}`, ref: `proj${i + 1}`, name })) });
  box = sandbox();
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  shop = makeRepo(at("shop"), box.env, linkFile("p_shop"));
  makeRepo(path.join(shop, "backend"), box.env, linkFile("p_backend"));      // a service in the folder of a product
  makeRepo(at("blog"), box.env, linkFile("p_blog"));
  makeRepo(at("private"), box.env, { "notes/diary.md": "# diary\n" });
  makeRepo(at("client"), box.env, linkFile("p_shop", OTHER));                // the same id at another dashboard is another project
  writeTree(at("half"), { ".phd.json": "{" });
  for (const dir of [path.join(shop, ".claude/worktrees/fix"), at("shop-fix")]) git(shop, box.env, "worktree", "add", "-q", "-b", path.basename(dir), dir);
});
after(async () => { await fake.close(); cleanup(); });

/** Both ways to ask for a session by its id, in the folder `cwd`. → what was said, and the project it is stored under (undefined: nothing was sent) */
const ways = {
  async "phd sync --session"(sessionId, cwd) {
    const r = await runCli(["sync", "--session", sessionId, "--no-files"], { env: box.env, cwd });
    return { refused: r.code !== 0, said: (r.stdout + r.stderr).trim() };
  },
  async phd_sync_session(sessionId, cwd) {
    const { result } = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_sync_session", arguments: { session: sessionId } } }, { env: { ...box.env, CLAUDE_PROJECT_DIR: cwd }, cwd });
    return { refused: result.isError === true, said: result.content[0].text };
  },
};
async function ask(way, sessionId, cwd = shop) {
  fake.reset();
  const answer = await ways[way](sessionId, cwd);
  return { ...answer, project: fake.sessions.get(sessionId)?.projectId, sent: fake.calls("/api/claude/sync").length };
}

for (const way of Object.keys(ways)) {
  test(`${way}: the folder of the session names its project, not the folder where somebody asks`, async () => {
    for (const [ran, project] of [
      [shop, "p_shop"],
      [path.join(shop, "src/cart"), "p_shop"],
      [path.join(shop, ".claude/worktrees/fix"), "p_shop"],
      [at("shop-fix/src"), "p_shop"],
      [path.join(shop, ".claude/worktrees/merged-and-gone"), "p_shop"],      // as in phd sync: a folder that is gone counts for the one around it
      [at("blog/posts"), "p_blog"],
      [path.join(shop, "backend/src"), "p_backend"],
    ]) {
      const { sessionId, text } = wrote(ran), r = await ask(way, sessionId), stored = fake.sessions.get(sessionId);
      assert.deepEqual([r.refused, r.project, stored?.raw === text, stored?.cwd], [false, project, true, ran], `${ran}: ${r.said}`);
      assert.equal(r.said.includes(ran), project !== "p_shop", `where it is from is said when it is of another project: ${r.said}`);
    }
  });

  test(`${way}: nothing of a folder that is not linked to this dashboard is sent, and it says why`, async () => {
    const HERE = "If it belongs here, run phd link in that folder first.";
    for (const [ran, said] of [
      [at("private"), `This session ran in ${at("private")}. That folder is not linked to a project of this dashboard, so nothing was sent. ${HERE}`],
      [at("private/notes"), `This session ran in ${at("private/notes")}. That folder is not linked to a project of this dashboard, so nothing was sent. ${HERE}`],
      [at("half"), `This session ran in ${at("half")}. That folder is not linked to a project of this dashboard, so nothing was sent. ${HERE}`],
      [at("client/src"), `This session ran in ${at("client/src")}. That folder is linked to another dashboard (${OTHER}), so nothing was sent. ${HERE}`],
      [at("moved-away"), `This session ran in ${at("moved-away")}. That folder is not there any more, so phd cannot tell its project, and nothing was sent. If you moved it, move it back and try again.`],
    ]) {
      const r = await ask(way, wrote(ran).sessionId);
      assert.deepEqual([r.refused, r.project, r.sent], [true, undefined, 0], `${ran}: ${r.said}`);
      assert.ok(r.said.endsWith(said), `${r.said}\n  and not: ${said}`);
    }
  });

  test(`${way}: a first question with a long text or a picture in it does not hide the folder, which stands behind it`, async () => {
    const sessionId = randomUUID(), file = transcriptPath(box.claudeDir, at("blog"), sessionId);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ type: "queue-operation", operation: "enqueue", sessionId, content: "x".repeat(300_000) }) + "\n" + behind("y".repeat(2_000_000), { cwd: at("blog"), sessionId }));
    const r = await ask(way, sessionId);
    assert.deepEqual([r.refused, r.project], [false, "p_blog"], r.said);
  });

  test(`${way}: a session that names no folder is sent from its own, as with phd sync, and from no other`, async () => {
    const sessionId = randomUUID(), file = transcriptPath(box.claudeDir, at("blog"), sessionId);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ type: "queue-operation", operation: "enqueue", sessionId, content: "x".repeat(300_000) }) + "\n");
    const no = await ask(way, sessionId);
    assert.deepEqual([no.refused, no.project, no.sent], [true, undefined, 0], no.said);
    assert.match(no.said, /This session does not say in which folder it ran, so phd cannot tell its project, and nothing was sent\. Ask for it in the folder of its project\.$/);
    const yes = await ask(way, sessionId, at("blog"));
    assert.deepEqual([yes.refused, yes.project], [false, "p_blog"], yes.said);
  });

  test(`${way}: a session that a hook noted goes where the hook would have sent it, also when its folder is gone since`, async () => {
    const root = at("shop-merged"), { sessionId, file } = wrote(root);       // a second working copy beside the repository, removed after the merge
    assert.equal((await ask(way, sessionId)).refused, true, "nobody noted it");
    expectUpload(box.env, { url: fake.url, deviceId: DEVICE }, { sessionId, file, cwd: root, root, projectId: "p_shop", ended: true });
    const r = await ask(way, sessionId);
    assert.deepEqual([r.refused, r.project, fake.sessions.get(sessionId)?.status], [false, "p_shop", "ended"], r.said);
  });

  test(`${way}: a session that was sent before goes on to the same project when its worktree is gone since, as long as that project is linked here`, async () => {
    const { root, sessionId, file } = inWorktree(`fix-${way.length}`);
    assert.equal((await ask(way, sessionId)).project, "p_shop");
    git(shop, box.env, "worktree", "remove", "--force", root);
    appendLines(file, { cwd: root, sessionId });
    const r = await ask(way, sessionId);
    assert.deepEqual([r.refused, r.project], [false, "p_shop"], r.said);
    updateState((s) => { s.sessions[sessionId].projectId = "p_elsewhere"; }, box.env);
    fake.sessions.delete(sessionId);
    const no = await ask(way, sessionId);
    assert.deepEqual([no.refused, no.project, no.sent], [true, undefined, 0], no.said);
    assert.match(no.said, /That folder is not there any more, so phd cannot tell its project, and nothing was sent\./);
  });

  test(`${way}: a session from another computer belongs to the folder that phd pull put it in`, async () => {
    const sessionId = randomUUID(), file = transcriptPath(box.claudeDir, at("blog"), sessionId);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, line(0, { cwd: "/Users/alex/blog", sessionId }));
    updateState((s) => { s.sessions[sessionId] = { file, pulledCwd: at("blog") }; }, box.env);
    const r = await ask(way, sessionId);
    assert.deepEqual([r.refused, r.project], [false, "p_blog"], r.said);
  });
}

test("the way out that is said works: phd link in the folder of the session, then the same command again", async () => {
  for (const name of ["later", "taken-over"]) {
    const root = makeRepo(at(name), box.env, name === "later" ? undefined : linkFile("p_theirs", OTHER)), { sessionId } = wrote(root);
    assert.equal((await ask("phd sync --session", sessionId)).refused, true);
    const link = await runCli(["link", "--project", "p_blog"], { env: box.env, cwd: root });
    assert.equal(link.code, 0, link.stdout + link.stderr);
    const r = await ask("phd sync --session", sessionId);
    assert.deepEqual([r.refused, r.project], [false, "p_blog"], r.said);
  }
});

test("what phd sync prints for a session that diverged works when its worktree is gone since", async () => {
  // the person deletes the dashboard's copy first, so a refusal after that would leave the session nowhere but here
  const { root, sessionId, file } = inWorktree("diverged");
  await ask("phd sync --session", sessionId);
  const there = fake.sessions.get(sessionId);
  there.raw += '{"type":"user","elsewhere":true}\n'.repeat(9); there.byteCount = Buffer.byteLength(there.raw);
  appendLines(file, { cwd: root, sessionId });
  expectUpload(box.env, { url: fake.url, deviceId: DEVICE }, { sessionId, file, cwd: root, root, projectId: "p_shop", ended: true });
  git(shop, box.env, "worktree", "remove", "--force", root);
  const { stdout } = await runCli(["sync", "--no-files"], { env: box.env, cwd: shop });
  assert.match(stdout, new RegExp(`diverged: [^]*Delete session, then {2}phd sync --session ${sessionId}\n`), stdout);
  fake.sessions.delete(sessionId);      // the person does what the line says
  const r = await ask("phd sync --session", sessionId);
  assert.deepEqual([r.refused, r.project], [false, "p_shop"], r.said);
});

test("a session is found by its id from a folder without a link too, and one that is not here is said as before", async () => {
  const { sessionId } = wrote(at("blog")), away = randomUUID();
  assert.equal((await ask("phd sync --session", sessionId, box.home)).project, "p_blog");
  assert.match((await ask("phd sync --session", away)).said, new RegExp(`no transcript for session ${away} on this machine$`));
  rmSync(path.join(box.claudeDir, "projects"), { recursive: true });
  assert.match((await ask("phd_sync_session", away)).said, /is not on this computer, so nothing was sent\./);
});

test("two folders with one name for Claude Code: the conversation of the one without a link stays here, also behind a picture", async () => {
  // `lone-api` and `lone/api` are both `…-lone-api` below ~/.claude/projects
  const linked = makeRepo(at("lone-api"), box.env, linkFile("p_blog")), other = at("lone/api"), sessionId = randomUUID(), file = transcriptPath(box.claudeDir, other, sessionId);
  mkdirSync(other, { recursive: true });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, behind("private ".repeat(50_000), { cwd: other, sessionId }));
  assert.equal(file, transcriptPath(box.claudeDir, linked, sessionId));
  const { stdout } = await runCli(["sync", "--no-files"], { env: box.env, cwd: linked });
  assert.equal(fake.sessions.has(sessionId), false, stdout);
});

test("a service that is renamed or moved away does not give its sessions to the product around it: phd sync, its id, or a hook", async () => {
  const phd = async (...args) => { const r = await runCli(args, { env: box.env, cwd: shop }); return r.code === 0 ? r.stdout : assert.fail(r.stdout + r.stderr); };
  // what this computer knows of each: a session went to its project, phd linked it, and the code index left out the folder of a client
  const paid = makeRepo(path.join(shop, "paid"), box.env, linkFile("p_backend")), stock = makeRepo(path.join(shop, "stock"), box.env), client = makeRepo(path.join(shop, "client"), box.env, linkFile("p_shop", OTHER));
  const sent = wrote(paid);
  assert.equal((await ask("phd sync --session", sent.sessionId)).project, "p_backend");
  assert.equal((await runCli(["link", "--project", "p_backend"], { env: box.env, cwd: stock })).code, 0);
  await phd("index");
  const left = [stock, client].map((dir) => ({ dir, ...wrote(dir) }));
  appendLines(sent.file, { cwd: paid, sessionId: sent.sessionId });
  for (const dir of [paid, stock, client]) renameSync(dir, `${dir}-new`);
  await phd("index");      // SKILL.md tells Claude to, after a folder has moved
  fake.reset();
  const stdout = await phd("sync", "--no-files");
  for (const { sessionId } of left) assert.equal(fake.sessions.has(sessionId), false, stdout);
  assert.equal(fake.calls("/api/claude/sync").filter((q) => q.body.sessionId === sent.sessionId).length, 0, "nor is one moved that was in its project already");
  for (const { dir, sessionId, file } of [...left, { dir: paid, ...sent }]) {
    for (const way of Object.keys(ways)) {
      const r = await ask(way, sessionId);
      assert.notEqual(r.project, "p_shop", `${way}: ${r.said}`);
      // the one that was sent goes on to its own project, which is linked here
      if (dir !== paid) assert.match(r.said, /That folder is not there any more, so phd cannot tell its project, and nothing was sent\./);
    }
    // Claude still runs in the folder that had this name
    const input = JSON.stringify({ session_id: sessionId, transcript_path: file, cwd: dir, hook_event_name: "SessionStart", source: "resume" });
    const hook = await runCli(["hook", "SessionStart"], { env: { ...box.env, CLAUDE_PROJECT_DIR: dir }, cwd: shop, input });
    assert.deepEqual([hook.code, hook.stdout], [0, ""], `a hook takes ${dir} for the product`);
  }
});

test("a merged worktree goes along when its folder is linked to another project", async () => {
  const repo = makeRepo(at("relinked"), box.env, linkFile("p_backend")), tree = path.join(repo, ".claude", "worktrees", "merged"), { sessionId, file } = wrote(tree);
  const sync = () => runCli(["sync", "--no-files"], { env: box.env, cwd: repo });
  await sync();
  assert.equal(fake.calls("/api/claude/sync").at(-1).body.projectId, "p_backend");
  appendLines(file, { cwd: tree, sessionId });      // its last words were not sent before the merge
  writeFileSync(path.join(repo, ".phd.json"), linkFile("p_blog")[".phd.json"]);
  fake.reset();
  const { stdout } = await sync();
  assert.deepEqual(fake.calls("/api/claude/sync").map((q) => [q.body.sessionId, q.body.projectId]), [[sessionId, "p_blog"]], stdout);
});

/** A question as Claude Code writes it: its text comes before the folder. */
const behind = (text, { cwd, sessionId }) => JSON.stringify({ type: "user", message: { role: "user", content: text }, cwd, sessionId }) + "\n";

/** A session in a second working copy beside the repository, which goes away after the merge. */
function inWorktree(branch) {
  const root = at(`shop-${branch}`);
  git(shop, box.env, "worktree", "add", "-q", "-b", branch, root);
  return { root, ...wrote(root) };
}

function wrote(cwd) {
  const sessionId = randomUUID();
  return { sessionId, ...writeTranscript(box.claudeDir, { cwd, sessionId, count: 2 }) };
}
