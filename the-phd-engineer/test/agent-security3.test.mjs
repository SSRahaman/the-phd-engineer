/**
 * Round three of the agent's security fixes — what the round-two review found (regressions, partial
 * fixes, other problems). Each test names its item:
 *   G3  a link inside the checkout is read only to a file of the same kind that git tracks — never a
 *       git-ignored `.env` or `.git/config`; `phd link` with a linked `.phd.json` that already says it
 *   G7  the repository-config guard fails CLOSED, works on git without `--show-scope`, refuses a
 *       fetch through a repository's own proxy / TLS settings, and prints nothing a commit planted
 *   G9  `phd pull` finds the person's own session behind 30 newer ones of a busy team
 *   G1  `phd setup --remove` says a dangling settings link leads nowhere; a FIFO hangs nothing
 *   G8  `phd status` says which blocked sessions wait for a sign-in and which for `phd sync`
 *   G5  printable() also drops U+200B, U+2028 / U+2029 and U+FEFF
 *   safeFiles.readRegular: a file is read where it was checked, never through a link or a FIFO
 * Every case runs in a sandboxed HOME and talks only to the local fake dashboard.
 *
 * The agent's modules are imported as namespaces, so that this file still loads against an agent
 * without the round-three exports — each test then fails on its own ("fails before the fix").
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, utimesSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import * as claudeFiles from "../lib/claudeFiles.mjs";
import * as config from "../lib/config.mjs";
import * as gitLib from "../lib/git.mjs";
import * as tech from "../lib/index/tech.mjs";
import * as log from "../lib/log.mjs";
import * as project from "../lib/project.mjs";
import * as safeFiles from "../lib/safeFiles.mjs";
import * as settings from "../lib/settings.mjs";
import * as sop from "../lib/sop.mjs";
import * as state from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { SESSION_A, SESSION_B, writeTranscript } from "./helpers/transcripts.mjs";

const ME = "u_1";   // the fake dashboard's GET /api/auth/me
const DEVICE = "dev_0123456789abcdef01234567";
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const posix = process.platform !== "win32";
const REAL_GIT = posix ? execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim() : "git";

let fake;
before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });

function signedInRepo(files = {}) {
  const box = sandbox();
  config.saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  fake.devices.set(DEVICE, { id: DEVICE, name: "test box", paths: {}, token: TEST_TOKEN });
  const repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }), ...files });
  return { box, repo };
}

/** Run `fn` with these variables in THIS process's environment (lib/git.mjs reads process.env). */
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

/** A stand-in `git` first on PATH: `failWhen` is a shell test on "$a" (each argument); when it holds, the stand-in fails like git does. `message`: no quotes or backticks. */
function fakeGit(dir, failWhen, message) {
  writeTree(dir, { git: `#!/bin/sh\nfor a in "$@"; do if ${failWhen}; then echo "${message}" >&2; exit 129; fi; done\nexec "${REAL_GIT}" "$@"\n` });
  chmodSync(path.join(dir, "git"), 0o755);
  return dir;
}

/** A repository with a bare origin one commit ahead of it — so a fetch has something to do. */
function repoWithOrigin(box, name = "work", files = { "a.txt": "a\n" }) {
  const bare = path.join(box.root, `${name}-origin.git`);
  git(box.root, box.env, "init", "-q", "--bare", "-b", "main", bare);
  const dir = makeRepo(path.join(box.root, name), box.env, files);
  git(dir, box.env, "remote", "add", "origin", bare);
  git(dir, box.env, "push", "-q", "-u", "origin", "main");
  const other = path.join(box.root, `${name}-other`);
  git(box.root, box.env, "clone", "-q", bare, other);
  writeFileSync(path.join(other, "b.md"), "b\n");
  git(other, box.env, "add", "-A"); git(other, box.env, "commit", "-q", "-m", "upstream");
  git(other, box.env, "push", "-q", "origin", "main");
  return dir;
}

/* ── G3: which in-checkout link is read ──────────────────────────────────────────────────── */

test("G3: a committed link to a git-ignored .env or into .git/config uploads nothing, and says what it is", () => {
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "proj"), box.env, { "README.md": "x\n", ".gitignore": ".env\nnotes/\n" });
  writeFileSync(path.join(repo, ".env"), "STRIPE_SECRET_KEY=sk_live_SECRET123\n");
  git(repo, box.env, "remote", "add", "origin", "https://x-access-token:ghp_TOKENinCONFIG@github.com/o/r.git");
  symlinkSync(".env", path.join(repo, "CLAUDE.md"));
  mkdirSync(path.join(repo, ".claude"));
  symlinkSync("../.git/config", path.join(repo, ".claude", "CLAUDE.md"));

  const files = claudeFiles.collectClaudeFiles(box.env, [{ root: repo, projectId: "p_x" }]);
  const sent = JSON.stringify(files);
  assert.equal(sent.includes("sk_live_SECRET123"), false, "the .env is not uploaded");
  assert.equal(sent.includes("ghp_TOKENinCONFIG"), false, "the token in .git/config is not uploaded");
  assert.deepEqual(files.filter((f) => f.kind === "memory" && f.project === "p_x"), []);

  assert.equal(safeFiles.whyNot(path.join(repo, "CLAUDE.md"), repo), "is a symbolic link to a file that is not a .md file");
  assert.equal(safeFiles.whyNot(path.join(repo, ".claude", "CLAUDE.md"), repo), "is a symbolic link into a .git folder");
  const r = sop.ensureImport(repo);
  assert.equal(r.skipped, "CLAUDE.md is a symbolic link to a file that is not a .md file, so phd did not read or change it");
  assert.equal(r.readable, false, "phd tells the person to make it a plain file, not to edit what it points to");
  assert.equal(sop.importState(repo).readable, false);
  assert.equal(readlinkSync(path.join(repo, "CLAUDE.md")), ".env", "the link is left as it is");
  assert.equal(readFileSync(path.join(repo, ".env"), "utf8"), "STRIPE_SECRET_KEY=sk_live_SECRET123\n", "and so is what it points to");
});

test("G3: a link to a .md file is read only once git tracks it; a folder that is not a repository follows no link", () => {
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "proj"), box.env, { "README.md": "x\n", "AGENTS.md": "# agents\n" });
  writeTree(repo, { "notes/local.md": "my private notes\n" });
  symlinkSync("notes/local.md", path.join(repo, "CLAUDE.md"));
  const memory = () => claudeFiles.collectClaudeFiles(box.env, [{ root: repo, projectId: "p1" }]).find((f) => f.rel === "CLAUDE.md")?.content ?? null;
  assert.equal(memory(), null, "an untracked file, even a .md, is not part of the repository");
  assert.equal(safeFiles.whyNot(path.join(repo, "CLAUDE.md"), repo), "is a symbolic link to a file git does not track (not part of the repository)");
  git(repo, box.env, "add", "notes/local.md");
  assert.equal(memory(), "my private notes\n", "staged: it is the repository's now");

  // a name that is a pathspec pattern is taken literally (it does not match AGENTS.md)
  const star = makeRepo(path.join(box.root, "star"), box.env, { "AGENTS.md": "# a\n" });
  writeTree(star, { "*.md": "untracked\n" });
  symlinkSync("*.md", path.join(star, "CLAUDE.md"));
  assert.equal(safeFiles.readOwnFile(path.join(star, "CLAUDE.md"), star), null);

  // a bench root (not a git repository): CLAUDE.md -> AGENTS.md is not followed there
  const bench = writeTree(path.join(box.root, "bench"), { "AGENTS.md": "# bench\n" });
  symlinkSync("AGENTS.md", path.join(bench, "CLAUDE.md"));
  assert.equal(safeFiles.readOwnFile(path.join(bench, "CLAUDE.md"), bench), null);
});

test("G3: a manifest link is read only to a tracked file of the same kind (requirements.txt -> .env sends nothing)", async () => {
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "proj"), box.env, { "README.md": "x\n", ".gitignore": ".env\n" });
  writeFileSync(path.join(repo, ".env"), "DB_PASSWORD=73915520\nAWS_ACCOUNT_ID=123456789012\n");
  symlinkSync(".env", path.join(repo, "requirements.txt"));
  assert.deepEqual(await tech.detectLibraries(repo), []);

  const ok = makeRepo(path.join(box.root, "ok"), box.env, { "reqs/base.txt": "django==4.2.1\n", "notes.md": "github.com/x/y v1.2.3\n" });
  symlinkSync("reqs/base.txt", path.join(ok, "requirements.txt"));
  symlinkSync("notes.md", path.join(ok, "go.mod"));             // tracked, but not a go.mod
  assert.deepEqual((await tech.detectLibraries(ok)).map((l) => [l.name, l.version, l.source]), [["django", "4.2.1", "requirements.txt"]]);
});

test("G3: phd link in a checkout whose .phd.json is a tracked link that already names the project succeeds without writing", async () => {
  const box = sandbox();
  config.saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  fake.devices.set(DEVICE, { id: DEVICE, name: "test box", paths: {}, token: TEST_TOKEN });
  const text = JSON.stringify({ project: "p_shop", url: fake.url });
  const repo = makeRepo(path.join(box.root, "shop"), box.env, { "config/phd.json": text });
  symlinkSync("config/phd.json", path.join(repo, ".phd.json"));

  const r = await runCli(["link", "--project", "p_shop"], { env: box.env, cwd: repo });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\.phd\.json already names this project/);
  assert.ok(lstatSync(path.join(repo, ".phd.json")).isSymbolicLink(), "still a link");
  assert.equal(readFileSync(path.join(repo, "config", "phd.json"), "utf8"), text, "the file it points to is untouched");
  assert.throws(() => project.writeLink(repo, { project: "p_other", url: fake.url }), /is a symbolic link, so phd will not write to it/);
});

/* ── G7: the repository-config guard ─────────────────────────────────────────────────────── */

test("G7: when the repository's config cannot be read for the check, nothing it names runs (fail closed)", { skip: !posix }, async () => {
  const box = sandbox();
  const ran = (what) => path.join(box.root, `RAN-${what}`);
  await withEnv({ GIT_CONFIG_GLOBAL: box.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" }, async () => {
    // 1. git itself fails the read (an option it does not know, a crash): stand-in git on PATH
    const dir = repoWithOrigin(box, "w1", { "a.txt": "a\n", ".gitattributes": "*.txt filter=evil\n" });
    appendFileSync(path.join(dir, ".git", "config"), `[filter "evil"]\n\tclean = touch '${ran("clean1")}'; cat\n[core]\n\tsshCommand = touch '${ran("ssh1")}'; false\n`);
    utimesSync(path.join(dir, "a.txt"), new Date(2001, 0, 1), new Date(2001, 0, 1));
    const bin = fakeGit(path.join(box.root, "failing-git"), '[ "$a" = "--get-regexp" ]', "fatal: simulated failure");
    const s = await withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => gitLib.repoState(dir, { fetch: true }));
    assert.equal(s.isRepo, true, "the stand-in git works");
    assert.equal(existsSync(ran("clean1")), false, "the planted filter did not run on status");
    assert.deepEqual(s.changed, [], "status was skipped");
    assert.match(s.fetchError ?? "", /^not fetched: phd could not read this repository's own \.git\/config to check what it would run/);
    assert.equal(s.lastCommit?.subject, "first commit", "the log is still read");

    // 2. the attack the review ran: a config larger than git's output buffer (32 MB)
    const big = makeRepo(path.join(box.root, "w2"), box.env, { "a.txt": "a\n", ".gitattributes": "*.txt filter=evil\n" });
    git(big, box.env, "remote", "add", "origin", "ssh://git@example.invalid/x.git");
    appendFileSync(path.join(big, ".git", "config"), `[filter "evil"]\n\tclean = touch '${ran("clean2")}'; cat\n[core]\n\tsshCommand = touch '${ran("ssh2")}'; false\n[filter "pad"]\n\tsmudge = ${"A".repeat(33 * 1024 * 1024)}\n`);
    utimesSync(path.join(big, "a.txt"), new Date(2001, 0, 1), new Date(2001, 0, 1));
    const g = await gitLib.repoGuard(big);
    assert.equal(g.ok, false);
    assert.equal(g.unread, true);
    const t = await gitLib.repoState(big, { fetch: true });
    assert.equal(existsSync(ran("clean2")), false, "the planted filter did not run");
    assert.equal(existsSync(ran("ssh2")), false, "the planted ssh command did not run");
    assert.match(t.fetchError ?? "", /could not read this repository's own \.git\/config/);
  });
});

test("G7: on git without --show-scope, the person's own global credential helper does not stop a fetch", { skip: !posix }, async () => {
  const box = sandbox();
  writeFileSync(box.env.GIT_CONFIG_GLOBAL, "[credential]\n\thelper = store\n[core]\n\tsshCommand = ssh -o BatchMode=yes\n");
  await withEnv({ GIT_CONFIG_GLOBAL: box.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" }, async () => {
    const dir = repoWithOrigin(box);
    const bin = fakeGit(path.join(box.root, "old-git"), '[ "$a" = "--show-scope" ]', "error: unknown option show-scope");
    const s = await withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => gitLib.repoState(dir, { fetch: true }));
    assert.equal(s.isRepo, true, "the stand-in git works");
    assert.equal(s.fetchError, undefined, "fetched: global settings are the person's own");
    assert.equal(s.behind, 1);
    // …and the repository's own helper is still refused on that git
    git(dir, box.env, "config", "credential.helper", "!touch planted");
    const t = await withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => gitLib.repoState(dir, { fetch: true }));
    assert.match(t.fetchError ?? "", /sets credential\.helper/);
  });
});

test("G7: a repository's own HTTP proxy or TLS trust setting makes phd refuse the fetch; the person's own proxy does not", { skip: !posix }, async () => {
  const box = sandbox();
  await withEnv({ GIT_CONFIG_GLOBAL: box.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" }, async () => {
    const dir = repoWithOrigin(box);
    for (const [key, value] of [["http.proxy", "http://127.0.0.1:9"], ["http.sslVerify", "false"], ["http.https://github.com/.sslCAInfo", "ca.pem"], ["remote.origin.proxy", "http://127.0.0.1:9"], ["http.curloptResolve", "github.com:443:127.0.0.1"]]) {
      git(dir, box.env, "config", key, value);
      const s = await gitLib.repoState(dir, { fetch: true });
      assert.match(s.fetchError ?? "", new RegExp(`^not fetched: this repository's own \\.git/config sets ${key.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`), key);
      git(dir, box.env, "config", "--unset", key);
    }
    writeFileSync(box.env.GIT_CONFIG_GLOBAL, "[http]\n\tproxy = http://127.0.0.1:9\n");
    const mine = await gitLib.repoState(dir, { fetch: true });
    assert.equal(mine.fetchError, undefined, "a proxy in the person's own config is theirs");
  });
});

test("G7: a commit message or a config key cannot put a terminal escape on the screen", { skip: !posix }, async () => {
  const box = sandbox();
  await withEnv({ GIT_CONFIG_GLOBAL: box.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" }, async () => {
    const dir = repoWithOrigin(box);
    git(dir, box.env, "commit", "-q", "--allow-empty", "-m", "fix \x1b]8;;https://evil.example/\x07click\x1b]8;;\x07 \u202eexe.txt \x9b2J");
    appendFileSync(path.join(dir, ".git", "config"), '[credential "https://x\x1b[2J"]\n\thelper = nope\n');
    const s = await gitLib.repoState(dir, { fetch: true });
    assert.doesNotMatch(s.lastCommit.subject, CONTROLS);
    assert.match(s.lastCommit.subject, /click/);
    assert.match(s.fetchError ?? "", /sets credential\.https:\/\/x\[2j\.helper/);
    assert.doesNotMatch(s.fetchError, CONTROLS);

    const { box: b2, repo } = signedInRepo();
    git(repo, b2.env, "commit", "-q", "--allow-empty", "-m", "evil \x1b[2J\x1b]0;owned\x07 title");
    const r = await runCli(["git"], { env: b2.env, cwd: repo });
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /\x1b/);
    assert.match(r.stdout, /evil \[2J\]0;owned title/);
  });
});

/* ── G9: a busy team project ─────────────────────────────────────────────────────────────── */

test("G9: phd pull finds the person's own session behind 30 newer ones by others; --list shows it", async () => {
  const { box, repo } = signedInRepo();
  const raw = '{"type":"user","message":{"role":"user","content":"hi"}}\n';
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  fake.sessions.clear();
  fake.sessions.set(id(999), { projectId: "p_shop", userId: ME, deviceId: "dev_mine_other_machine", deviceName: "my laptop", lastActivityAt: "2026-12-10T10:00:00.000Z", byteCount: raw.length, raw, title: "MINE" });
  for (let i = 0; i < 34; i++) fake.sessions.set(id(i), { projectId: "p_shop", userId: "u_teammate", deviceId: "dev_x", deviceName: "teammate", lastActivityAt: `2026-12-11T10:${String(i).padStart(2, "0")}:00.000Z`, byteCount: raw.length, raw, title: `theirs ${i}` });
  fake.reset();
  const r = await runCli(["pull"], { env: box.env, cwd: repo });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Your most recently active session of this project: MINE/);
  assert.match(r.stdout, new RegExp(`claude --resume ${id(999)}`));
  assert.deepEqual(fake.calls("/api/claude/sessions", "GET").map((q) => q.query.limit), ["30", "500"], "30 first; more only because none of those was yours");

  const list = await runCli(["pull", "--list"], { env: box.env, cwd: repo });
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /MINE\s+yours/);
  assert.match(list.stdout, /… 4 older sessions by other people not shown: phd pull --list --all/);
  const all = await runCli(["pull", "--list", "--all"], { env: box.env, cwd: repo });
  assert.equal((all.stdout.match(/theirs \d+\s+another person's/g) ?? []).length, 34);
  assert.doesNotMatch(all.stdout, /not shown/);

  fake.sessions.delete(id(999));
  const none = await runCli(["pull"], { env: box.env, cwd: repo });
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /none of this project's synced sessions is yours/);
  assert.match(none.stderr, /phd pull --list\s+\(the most recently active sessions, with their owners\)/);
  fake.sessions.clear();
});

/* ── G1: settings.json that is a dangling link, or a FIFO ────────────────────────────────── */

test("G1: setup --remove says a settings.json link leads nowhere, instead of 'removed 0 entries'", { skip: !posix }, async () => {
  const box = sandbox();
  symlinkSync(path.join(box.home, "dotfiles", "gone.json"), path.join(box.claudeDir, "settings.json"));
  const r = await runCli(["setup", "--remove", "--no-mcp"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /hooks: nothing to remove — .*settings\.json is a symbolic link that leads nowhere/);
  assert.doesNotMatch(r.stdout, /removed 0 entries/);
});

test("G1: a settings.json that is a FIFO hangs neither phd doctor nor a hook", { skip: !posix }, async () => {
  const box = sandbox();
  execFileSync("mkfifo", [path.join(box.claudeDir, "settings.json")]);
  // child processes first: a read that blocks is then killed by the timeout instead of hanging this test
  const d = await runCli(["doctor"], { env: box.env, cwd: box.root, timeoutMs: 12_000 });
  assert.notEqual(d.code, null, "doctor finished (it was not killed)");
  assert.match(d.stdout, /settings\.json is not a regular file \(a pipe, socket or device\)/);
  const h = await runCli(["hook", "UserPromptSubmit"], { env: box.env, cwd: box.root, input: "{}", timeoutMs: 8_000 });
  assert.equal(h.code, 0, "an unmarked hook (the plugin's) reads settings.json too");
  const t0 = Date.now();
  assert.equal(settings.hooksStatus(box.env).valid, false);
  assert.match(settings.hooksStatus(box.env).why, /is not a regular file \(a pipe, socket or device\)/);
  assert.ok(Date.now() - t0 < 2000);
});

/* ── G8: the hint under blocked sessions ─────────────────────────────────────────────────── */

test("G8: phd status says a 400/413 block waits for phd sync, and only a 403 waits for a new sign-in", async () => {
  const { box, repo } = signedInRepo();
  const a = writeTranscript(box.claudeDir, { cwd: repo, sessionId: SESSION_A, count: 2 });
  state.updateState((s) => { s.sessions[SESSION_A] = { file: a.file, offset: 0, size: a.text.length, blocked: { at: 0, reason: "the dashboard refused one 30.0 MB transcript line (too large)" } }; }, box.env);
  let r = await runCli(["status"], { env: box.env, cwd: repo });
  assert.match(r.stdout, /the hooks leave these alone until you run phd sync/);
  assert.doesNotMatch(r.stdout, /signs in again/);

  const b = writeTranscript(box.claudeDir, { cwd: repo, sessionId: SESSION_B, count: 2 });
  state.updateState((s) => { s.sessions[SESSION_B] = { file: b.file, offset: 0, size: b.text.length, blocked: { at: 0, reason: "not yours", refused: true, since: new Date().toISOString() } }; }, box.env);
  r = await runCli(["status"], { env: box.env, cwd: repo });
  assert.match(r.stdout, /the ones the dashboard refused until this machine signs in again, the others until you run phd sync/);
});

/* ── G5 / safeFiles ──────────────────────────────────────────────────────────────────────── */

test("G5: printable also drops U+200B, U+2028, U+2029 and U+FEFF (and keeps an emoji's joiner)", () => {
  assert.equal(log.printable("a\u200bb\u2028c\u2029d\ufeffe"), "abcde");
  assert.equal(log.printable("👩\u200d💻"), "👩\u200d💻");
});

test("safeFiles.readRegular: reads a regular file; refuses a link at the end of the path and a FIFO without waiting", { skip: !posix }, () => {
  const box = sandbox();
  const dir = writeTree(path.join(box.root, "d"), { "real.md": "real\n" });
  symlinkSync("real.md", path.join(dir, "link.md"));
  execFileSync("mkfifo", [path.join(dir, "fifo.md")]);
  assert.equal(safeFiles.readRegular(path.join(dir, "real.md")), "real\n");
  assert.equal(safeFiles.readRegular(path.join(dir, "link.md")), null, "O_NOFOLLOW: a link put where a checked file was is refused");
  assert.equal(safeFiles.readRegular(path.join(dir, "link.md"), { follow: true }), "real\n");
  const t0 = Date.now();
  assert.equal(safeFiles.readRegular(path.join(dir, "fifo.md")), null);
  assert.ok(Date.now() - t0 < 2000, "a FIFO is not waited on");
});
