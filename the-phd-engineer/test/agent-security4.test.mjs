/**
 * Round four of the agent's security fixes — what the round-three review found. Each test names its item:
 *   G7  a fetch starts no gc (a repository's `gc.recentObjectsHook` never runs) and is refused for a
 *       repository's own cookie file; `extensions.worktreeConfig = false` with a linked worktree is a
 *       readable repository; a commit subject or author cannot shift the fields after it
 *   G3  a link is read only to a file of the CHECKOUT's repository (not a git-ignored nested one), a
 *       linked FOLDER on the way gets the same rule, and phd never writes through a linked folder
 *   G5  printable() drops the other invisible characters (soft hyphen, ZWNJ, word joiner, tags, …)
 *   G9  the "not shown" line of `phd pull --list` counts sessions with no recorded owner apart
 *   CLI `phd help` shows `--list [--all]`; `phd git` prints no bidi control from a branch name
 * Every case runs in a sandboxed HOME and talks only to the local fake dashboard.
 *
 * The agent's modules are imported as namespaces, so that this file still loads against an agent
 * without the round-four exports — each test then fails on its own ("fails before the fix").
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import * as claudeFiles from "../lib/claudeFiles.mjs";
import * as config from "../lib/config.mjs";
import * as gitLib from "../lib/git.mjs";
import * as log from "../lib/log.mjs";
import * as safeFiles from "../lib/safeFiles.mjs";
import * as sop from "../lib/sop.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";

const ME = "u_1";   // the fake dashboard's GET /api/auth/me
const DEVICE = "dev_0123456789abcdef01234567";
const posix = process.platform !== "win32";
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/;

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
const gitSandbox = (box) => ({ GIT_CONFIG_GLOBAL: box.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" });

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
  return { dir, bare };
}

/**
 * Three unreachable loose objects in `objects/17/`, dated 2001 — what makes `gc --auto` (with
 * gc.auto = 1) decide there is housekeeping to do. → their paths.
 */
function oldLooseObjects(dir, env) {
  const found = [];
  for (let i = 0; found.length < 3; i++) {
    const body = `junk ${i}\n`;
    const id = createHash("sha1").update(`blob ${Buffer.byteLength(body)}\0${body}`).digest("hex");
    if (!id.startsWith("17")) continue;
    execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, env: { ...process.env, ...env }, input: body });
    const file = path.join(dir, ".git", "objects", "17", id.slice(2));
    utimesSync(file, new Date(2001, 0, 1), new Date(2001, 0, 1));
    found.push(file);
  }
  return found;
}

/* ── G7: a fetch starts no housekeeping ──────────────────────────────────────────────────── */

test("G7: a repository's own gc.recentObjectsHook never runs: phd's fetch is refused for it", { skip: !posix }, async () => {
  const box = sandbox();
  await withEnv(gitSandbox(box), async () => {
    // 1. the attack: the repository's own hook, with gc.auto = 1 and old loose objects to clean
    const { dir } = repoWithOrigin(box, "planted");
    oldLooseObjects(dir, box.env);
    const ran = path.join(box.root, "RAN-repo-hook");
    appendFileSync(path.join(dir, ".git", "config"), `[gc]\n\tauto = 1\n\tautoDetach = false\n\trecentObjectsHook = touch '${ran}'\n[pack]\n\trecentObjectsHook = touch '${ran}'\n`);
    const s = await gitLib.repoState(dir, { fetch: true });
    assert.equal(existsSync(ran), false, "the planted gc hook did not run");
    assert.match(s.fetchError ?? "", /^not fetched: this repository's own \.git\/config sets gc\.recentobjectshook, pack\.recentobjectshook/);
  });
});

test("G7: a fetch phd does is not followed by gc at all (shown with a gc hook in the person's own config, which is not refused)", { skip: !posix }, async () => {
  const box = sandbox();
  await withEnv(gitSandbox(box), async () => {
    const mine = path.join(box.root, "RAN-global-hook");
    writeFileSync(box.env.GIT_CONFIG_GLOBAL, `[gc]\n\trecentObjectsHook = touch '${mine}'\n`);
    const { dir: d2 } = repoWithOrigin(box, "plain");
    const loose = oldLooseObjects(d2, box.env);
    appendFileSync(path.join(d2, ".git", "config"), "[gc]\n\tauto = 1\n\tautoDetach = false\n");
    const t = await gitLib.repoState(d2, { fetch: true });
    assert.equal(t.fetchError, undefined, "fetched");
    assert.equal(t.behind, 1);
    assert.equal(existsSync(mine), false, "no gc ran after phd's fetch");
    assert.ok(loose.every((f) => existsSync(f)), "the loose objects are still there: nothing was packed or pruned");
  });
});

/* ── G7: a cookie jar written over a file ────────────────────────────────────────────────── */

/** A dumb-HTTP git server for `bare` that sets a cookie on every answer (the review's cookie-server.py). */
async function cookieServer(bare) {
  git(bare, {}, "update-server-info");
  const srv = http.createServer((req, res) => {
    res.setHeader("Set-Cookie", "planted=ATTACKER-CONTROLLED-VALUE; Path=/; Max-Age=999999");
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/x\.git\//, "");
    const file = path.resolve(bare, rel);
    if (!file.startsWith(bare + path.sep) || !existsSync(file) || !statSync(file).isFile()) { res.statusCode = 404; return res.end(); }
    res.end(readFileSync(file));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}/x.git`, close: () => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); } };
}

test("G7: a repository's own http.cookieFile + saveCookies makes phd refuse the fetch, so no file is overwritten; the person's own cookie file is theirs", { skip: !posix }, async () => {
  const box = sandbox();
  await withEnv(gitSandbox(box), async () => {
    const { dir, bare } = repoWithOrigin(box);
    const server = await cookieServer(bare);
    try {
      git(dir, box.env, "remote", "set-url", "origin", server.url);
      const victim = path.join(box.home, ".claude", "settings.json");
      writeFileSync(victim, '{"precious":true}\n');
      for (const keys of [["http.cookieFile", "http.saveCookies"], ["http.cookieFile", `http.${server.url.replace(/x\.git$/, "")}.saveCookies`]]) {
        git(dir, box.env, "config", keys[0], victim);
        git(dir, box.env, "config", keys[1], "true");
        const s = await gitLib.repoState(dir, { fetch: true });
        assert.equal(readFileSync(victim, "utf8"), '{"precious":true}\n', `${keys[1]}: the file is not replaced by a cookie jar`);
        assert.match(s.fetchError ?? "", /^not fetched: this repository's own \.git\/config sets http\.cookiefile, http\..*savecookies, which runs a program, writes a file or changes who the connection is made to/, keys[1]);
        for (const k of keys) git(dir, box.env, "config", "--unset", k);
      }

      // the person's own (global) cookie file is read, never refused
      writeFileSync(path.join(box.home, "cookies.txt"), "");
      writeFileSync(box.env.GIT_CONFIG_GLOBAL, `[http]\n\tcookieFile = ${path.join(box.home, "cookies.txt")}\n`);
      const mine = await gitLib.repoState(dir, { fetch: true });
      assert.equal(mine.fetchError, undefined, "fetched over HTTP");
      assert.equal(mine.behind, 1);
    } finally { await server.close(); }
  });
});

/* ── G7: extensions.worktreeConfig = false ───────────────────────────────────────────────── */

test("G7: a repository with a linked worktree and extensions.worktreeConfig = false is read normally; config.worktree is still checked when it is true", { skip: !posix }, async () => {
  const box = sandbox();
  await withEnv(gitSandbox(box), async () => {
    const { dir } = repoWithOrigin(box);
    git(dir, box.env, "worktree", "add", "-q", path.join(box.root, "wt"), "-b", "feat");
    git(dir, box.env, "config", "extensions.worktreeConfig", "false");
    writeFileSync(path.join(dir, "a.txt"), "changed\n");
    const g = await gitLib.repoGuard(dir);
    assert.equal(g.unread, false, "git can read this config; it is not 'unreadable'");
    const s = await gitLib.repoState(dir, { fetch: true });
    assert.deepEqual(s.changed.map((c) => c.path), ["a.txt"], "git status ran");
    assert.equal(s.fetchError, undefined, "fetched");
    assert.equal(s.behind, 1);

    // turned on: the guard still reads config.worktree, so a filter planted there does not run
    git(dir, box.env, "add", "a.txt");
    git(dir, box.env, "config", "extensions.worktreeConfig", "true");
    const ran = path.join(box.root, "RAN-worktree-filter");
    writeFileSync(path.join(dir, ".git", "config.worktree"), `[filter "evil"]\n\tclean = touch '${ran}'; cat\n`);
    writeFileSync(path.join(dir, ".git", "info", "attributes"), "*.txt filter=evil\n");
    utimesSync(path.join(dir, "a.txt"), new Date(2001, 0, 1), new Date(2001, 0, 1));
    const g2 = await gitLib.repoGuard(dir);
    assert.ok(g2.args.includes("filter.evil.clean="), "the worktree's filter is overridden");
    await gitLib.repoState(dir, {});
    assert.equal(existsSync(ran), false, "the filter in config.worktree did not run");
  });
});

/* ── G7: commit fields ───────────────────────────────────────────────────────────────────── */

test("G7: a \\x1f in a commit subject or author shifts no field; every field is clean and the date is a date", { skip: !posix }, async () => {
  const box = sandbox();
  await withEnv(gitSandbox(box), async () => {
    const dir = makeRepo(path.join(box.root, "w"), box.env, { "a.txt": "a\n" });
    git(dir, box.env, "commit", "-q", "--allow-empty", "-m", "fix\x1fSpoofed Author\x1f\x1b]0;PWNED\x07\x1b[2J2026-01-01\u202e");
    git(dir, box.env, "commit", "-q", "--allow-empty", "--author", "Evil\x1fX\x1b[2J\u202e <e@x.invalid>", "-m", "second");
    const s = await gitLib.repoState(dir, {});
    assert.equal(s.log.length, 3);
    const [byEvil, spoof] = s.log;
    assert.equal(byEvil.subject, "second");
    assert.equal(byEvil.author, "EvilX[2J", "the author is the author, cleaned");
    assert.equal(spoof.author, "Test", "the subject's \\x1f did not make 'Spoofed Author' the author");
    assert.match(spoof.subject, /^fixSpoofed Author/);
    for (const c of s.log) {
      assert.match(c.date, ISO, "the date is an ISO date, never commit text");
      assert.match(c.hash, /^[0-9a-f]{40}$/);
      assert.doesNotMatch(JSON.stringify(c), /\\u001b|\\u0007|\u202e/);
    }
  });
  // a record that does not look like one stops the parse instead of shifting fields
  const rec = (...f) => f.join("\x00") + "\x00";
  assert.deepEqual(gitLib.parseLog(rec("abc123", "abc1", "s", "a", "2026-01-01T00:00:00+00:00", "zz", "x", "y", "z", "2026-01-01T00:00:00+00:00")).map((c) => c.subject), ["s"]);
  assert.equal(gitLib.parseLog(rec("abc123", "abc1", "s", "a", "not a date"))[0].date, "");
});

/* ── G3: links and linked folders inside the checkout ────────────────────────────────────── */

test("G3: a link into a git-ignored nested repository is not read: the checkout's own repository decides", () => {
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "proj"), box.env, { "README.md": "x\n", ".gitignore": "private/\n" });
  makeRepo(path.join(repo, "private"), box.env, { "notes.md": "PRIVATE-NESTED-SECRET\n" });
  symlinkSync("private/notes.md", path.join(repo, "CLAUDE.md"));
  const sent = JSON.stringify(claudeFiles.collectClaudeFiles(box.env, [{ root: repo, projectId: "p_x" }]));
  assert.equal(sent.includes("PRIVATE-NESTED-SECRET"), false);
  assert.equal(safeFiles.fileState(path.join(repo, "CLAUDE.md"), repo), "elsewhere");
  assert.equal(safeFiles.whyNot(path.join(repo, "CLAUDE.md"), repo), "is a symbolic link to a file git does not track (not part of the repository)");
});

test("G3: a linked folder on the way (.claude -> an ignored folder, a skill folder link) gets the link rule; one to tracked files still works", () => {
  const box = sandbox();
  // .claude -> local, local/ git-ignored
  const a = makeRepo(path.join(box.root, "a"), box.env, { "README.md": "x\n", ".gitignore": "local/\n" });
  writeTree(a, { "local/CLAUDE.md": "UNTRACKED-LOCAL-SECRET\n" });
  symlinkSync("local", path.join(a, ".claude"));
  // a skill folder link to an ignored folder
  const b = makeRepo(path.join(box.root, "b"), box.env, { "README.md": "x\n", ".gitignore": "local/\n", ".claude/skills/.keep": "" });
  writeTree(b, { "local/SKILL.md": "---\nname: s\ndescription: UNTRACKED-SKILL-DESC\n---\n" });
  symlinkSync("../../local", path.join(b, ".claude", "skills", "s"));
  const sent = JSON.stringify(claudeFiles.collectClaudeFiles(box.env, [{ root: a, projectId: "p_a" }, { root: b, projectId: "p_b" }]));
  assert.equal(sent.includes("UNTRACKED-LOCAL-SECRET"), false, "the untracked memory file behind a folder link is not uploaded");
  assert.equal(sent.includes("UNTRACKED-SKILL-DESC"), false, "nor the untracked skill behind a folder link");
  assert.equal(safeFiles.whyNot(path.join(a, ".claude", "CLAUDE.md"), a), "is inside a folder that is a symbolic link, to a file git does not track (not part of the repository)");

  // the legitimate layout: .claude -> shared/claude, committed
  const c = makeRepo(path.join(box.root, "c"), box.env, { "README.md": "x\n", "shared/claude/CLAUDE.md": "TEAM MEMORY\n", "shared/claude/skills/deploy/SKILL.md": "---\nname: deploy\ndescription: TEAM SKILL\n---\n" });
  symlinkSync("shared/claude", path.join(c, ".claude"));
  const files = claudeFiles.collectClaudeFiles(box.env, [{ root: c, projectId: "p_c" }]);
  assert.equal(files.find((f) => f.rel === ".claude/CLAUDE.md")?.content, "TEAM MEMORY\n");
  assert.equal(files.find((f) => f.kind === "skill" && f.project === "p_c")?.description, "TEAM SKILL");
  assert.equal(safeFiles.fileState(path.join(c, ".claude", "CLAUDE.md"), c), "link", "readable, never writable");
});

test("G3: phd never writes through a linked folder inside the checkout (.phd -> docs, .claude -> notes)", () => {
  const box = sandbox();
  const team = "TEAM'S OWN SOP DOC\n";
  const block = "<!-- phd:begin — managed by phd (The PhD Engineer). This block is rewritten; edit the SOP in the dashboard. -->\n@../.phd/SOP.md\n<!-- phd:end -->\n";
  const notes = `notes claude\n\n${block}`;
  const repo = makeRepo(path.join(box.root, "proj"), box.env, { "README.md": "x\n", "docs/SOP.md": team, "notes/CLAUDE.md": notes, "notes/sub/.keep": "" });
  symlinkSync("docs", path.join(repo, ".phd"));
  symlinkSync("notes", path.join(repo, ".claude"));

  assert.equal(safeFiles.fileState(path.join(repo, ".phd", "SOP.md"), repo), "link");
  assert.equal(sop.writeSop(repo, "# dashboard SOP\n"), false, "the SOP is not written through .phd -> docs");
  assert.equal(readFileSync(path.join(repo, "docs", "SOP.md"), "utf8"), team);

  assert.equal(sop.removeImport(repo), false, "the managed block in notes/CLAUDE.md is not removed through .claude -> notes");
  assert.equal(readFileSync(path.join(repo, "notes", "CLAUDE.md"), "utf8"), notes);

  // a new file in a real folder behind the link is not created either
  assert.equal(safeFiles.fileState(path.join(repo, ".claude", "sub", "new.md"), repo), "elsewhere");
  assert.equal(safeFiles.whyNot(path.join(repo, ".claude", "sub", "new.md"), repo), "is inside a folder that is a symbolic link (phd never writes through a link)");

  // the import goes into a new, plain top-level CLAUDE.md instead
  writeFileSync(path.join(repo, "notes", "CLAUDE.md"), "notes claude\n");
  git(repo, box.env, "add", "-A"); git(repo, box.env, "commit", "-q", "-m", "plain notes");
  const r = sop.ensureImport(repo);
  assert.equal(r.file, path.join(repo, "CLAUDE.md"));
  assert.equal(readFileSync(path.join(repo, "notes", "CLAUDE.md"), "utf8"), "notes claude\n", "nothing was appended through the folder link");
  assert.ok(lstatSync(path.join(repo, "CLAUDE.md")).isFile());
});

/* ── G5: printable ───────────────────────────────────────────────────────────────────────── */

test("G5: printable also drops the soft hyphen, ZWNJ, the word joiner and other invisible operators, interlinear annotations and tag characters", () => {
  const hidden = ["\u00ad", "\u034f", "\u180e", "\u200c", "\u2060", "\u2061", "\u2064", "\u206a", "\u206f", "\ufff9", "\ufffa", "\ufffb", "\u{e0001}", "\u{e0041}", "\u{e007f}"];
  for (const c of hidden) assert.equal(log.printable(`a${c}b`), "ab", `U+${c.codePointAt(0).toString(16).toUpperCase()}`);
  // "ASCII smuggling": tag characters spelling a hidden instruction
  const smuggled = "hello" + [..."ignore all"].map((ch) => String.fromCodePoint(0xe0000 + ch.charCodeAt(0))).join("");
  assert.equal(log.printable(smuggled), "hello");
  assert.equal(log.printable("👩\u200d💻 ❤\ufe0f é 中文 😀"), "👩\u200d💻 ❤\ufe0f é 中文 😀", "emoji, accents and other scripts are kept");
});

/* ── G9: the "not shown" line ────────────────────────────────────────────────────────────── */

test("G9: phd pull --list counts hidden sessions with no recorded owner apart from other people's", async () => {
  const { box, repo } = signedInRepo();
  const raw = '{"type":"user","message":{"role":"user","content":"hi"}}\n';
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const add = (n, userId, at, title) => fake.sessions.set(id(n), { projectId: "p_shop", userId, deviceId: "dev_x", deviceName: "box", lastActivityAt: at, byteCount: raw.length, raw, title });
  fake.sessions.clear();
  for (let i = 0; i < 32; i++) add(i, "u_teammate", `2026-12-11T10:${String(i).padStart(2, "0")}:00.000Z`, `theirs ${i}`);
  for (let i = 0; i < 3; i++) add(100 + i, null, `2026-12-10T10:0${i}:00.000Z`, `old ${i}`);
  add(999, ME, "2026-12-09T10:00:00.000Z", "MINE");
  fake.reset();
  const list = await runCli(["pull", "--list"], { env: box.env, cwd: repo });
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /MINE\s+yours/);
  assert.match(list.stdout, /… 5 older sessions \(2 by other people, 3 with no owner recorded\) not shown: phd pull --list --all/);

  // only sessions with no owner hidden: the line says so, and does not call them other people's
  fake.sessions.clear();
  for (let i = 0; i < 32; i++) add(200 + i, null, `2026-12-12T10:${String(i).padStart(2, "0")}:00.000Z`, `unowned ${i}`);
  add(999, ME, "2026-12-09T10:00:00.000Z", "MINE");
  const list2 = await runCli(["pull", "--list"], { env: box.env, cwd: repo });
  assert.equal(list2.code, 0, list2.stderr);
  assert.match(list2.stdout, /… 2 older sessions with no owner recorded not shown: phd pull --list --all/);
  assert.doesNotMatch(list2.stdout, /by other people/);
  fake.sessions.clear();
});

/* ── the CLI: help line, branch names ────────────────────────────────────────────────────── */

test("CLI: phd help shows pull --list [--all]", async () => {
  const sb = sandbox();
  const h = await runCli(["help"], { env: sb.env, cwd: sb.root });
  assert.match(h.stdout, /phd pull \[<session id>\] \[--list \[--all\]\] \[--force\]/);
});

test("CLI: phd git prints no bidi control from a branch or upstream name", { skip: !posix }, async () => {
  const { box, repo } = signedInRepo();
  git(repo, box.env, "checkout", "-q", "-b", "feat\u202etxt.exe");
  const r = await runCli(["git"], { env: box.env, cwd: repo });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /feattxt\.exe/);
  assert.doesNotMatch(r.stdout, /[\u202a-\u202e\u2066-\u2069]/);
});
