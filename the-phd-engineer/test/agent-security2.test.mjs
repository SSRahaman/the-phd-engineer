/**
 * Round two of the agent's security fixes — the gaps and regressions found after round one
 * (agent-security.test.mjs). Each test names its item:
 *   G1  `phd setup` follows a settings.json link the person made (dotfiles) — inside their home only
 *   G2  the person's own ~/.claude/CLAUDE.md and auto-memory may be links again
 *   G3  a link that stays inside the checkout is READ (CLAUDE.md -> AGENTS.md); writes never go through a link
 *   G4  `phd login` builds the page to open from the dashboard it was given, never from the server's answer
 *   G5  no C0 / C1 / bidi control from a repository or a server reaches the terminal
 *   G6  a token stored for one dashboard is never sent to the URL in PHD_URL
 *   G7  a planted .git/config runs nothing when the hooks run git
 *   G8  a 403 from the sync is remembered as blocked, not retried on every Stop hook
 *   G9  `phd pull` with no id takes the signed-in person's newest session, never a stranger's
 * Every case runs in a sandboxed HOME and talks only to local HTTP servers started here.
 *
 * The agent's modules are imported as namespaces, so that this file still loads against an agent
 * without the round-two exports — each test then fails on its own, which is how "fails before the
 * fix" was checked.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as api from "../lib/api.mjs";
import * as claudeFiles from "../lib/claudeFiles.mjs";
import * as config from "../lib/config.mjs";
import * as gitLib from "../lib/git.mjs";
import * as tech from "../lib/index/tech.mjs";
import * as login from "../lib/login.mjs";
import * as log from "../lib/log.mjs";
import * as project from "../lib/project.mjs";
import * as pullLib from "../lib/pull.mjs";
import * as sessions from "../lib/sessions.mjs";
import * as settings from "../lib/settings.mjs";
import * as sop from "../lib/sop.mjs";
import * as state from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { SESSION_A, SESSION_B, line, writeTranscript } from "./helpers/transcripts.mjs";

const ME = "u_1";   // the fake dashboard's GET /api/auth/me
const DEVICE = "dev_0123456789abcdef01234567";
/** C0 (but \n), DEL, C1, and the bidirectional controls — none may be printed from outside text. */
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/;

/** A server that records every request and answers from a table — a dashboard we do not trust. */
function startRecorder(answers = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const p = req.url.split("?")[0];
      seen.push({ method: req.method, path: p, auth: req.headers.authorization ?? null, body });
      const a = answers[p];
      res.writeHead(a?.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(a?.body ?? a ?? {}));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, seen,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  })));
}

let fake;
before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });

/** A signed-in sandbox with a repository linked to the fake's project. */
function signedInRepo(files = {}) {
  const box = sandbox();
  config.saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  fake.devices.set(DEVICE, { id: DEVICE, name: "test box", paths: {}, token: TEST_TOKEN });
  const repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }), ...files });
  return { box, repo };
}

/* ── G1: settings.json kept in a dotfiles folder ─────────────────────────────────────────── */

test("G1: phd setup writes through a settings.json link into the home folder, keeps the link, and --remove takes the hooks out again", async () => {
  const box = sandbox();
  const dotfile = path.join(box.home, "dotfiles", "claude", "settings.json");
  writeTree(path.dirname(dotfile), { "settings.json": JSON.stringify({ theme: "dark", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }, null, 2) + "\n" });
  chmodSync(dotfile, 0o600);
  const link = path.join(box.claudeDir, "settings.json");
  symlinkSync(path.relative(box.claudeDir, dotfile), link);   // the way GNU stow writes it

  let r = await runCli(["setup", "--no-mcp", "--no-skill"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(lstatSync(link).isSymbolicLink(), "the link is still a link");
  assert.equal(readlinkSync(link), path.relative(box.claudeDir, dotfile));
  const written = JSON.parse(readFileSync(dotfile, "utf8"));
  assert.equal(written.theme, "dark");
  for (const event of settings.HOOK_EVENTS) assert.ok(JSON.stringify(written.hooks[event]).includes(settings.MARK), event);
  assert.ok(JSON.stringify(written.hooks.Stop).includes("say done"), "the person's own hook stays");
  if (process.platform !== "win32") assert.equal(statSync(dotfile).mode & 0o777, 0o600, "the file's own permissions are kept");
  assert.ok(existsSync(`${link}.phd-backup`), "the one-time backup sits beside the path Claude Code reads");
  assert.deepEqual(settings.hooksStatus(box.env).missing, []);

  r = await runCli(["setup", "--remove", "--no-mcp"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.deepEqual(JSON.parse(readFileSync(dotfile, "utf8")), { theme: "dark", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } });
});

test("G1: a settings.json phd will not change stops only the hook step, says what it is, and setup still reaches the MCP step", async () => {
  const box = sandbox();
  const shared = path.join(box.root, "etc", "claude-settings.json");
  writeTree(path.dirname(shared), { "claude-settings.json": "{}\n" });
  symlinkSync(shared, path.join(box.claudeDir, "settings.json"));
  const r = await runCli(["setup", "--no-skill"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /hooks: not installed — .*settings\.json leads to .*outside your home folder, so phd will not change it/);
  assert.match(r.stderr, /fix: point the link at a file inside your home folder/);
  assert.match(r.stdout, /MCP: not signed in yet/, "the MCP step still ran");
  assert.equal(readFileSync(shared, "utf8"), "{}\n");

  // a folder where the file should be is called a folder, not a link
  const box2 = sandbox();
  mkdirSync(path.join(box2.claudeDir, "settings.json"));
  assert.throws(() => settings.installHooks(box2.env, { cli: "/x/cli.mjs" }), (e) => /is a folder, not a file/.test(e.message) && !/symbolic link/.test(e.message));
});

/* ── G2: the person's own memory files ───────────────────────────────────────────────────── */

test("G2: ~/.claude/CLAUDE.md from a dotfiles folder and auto-memory on another disk are reported again", () => {
  const box = sandbox();
  const repo = path.join(box.root, "code", "shop");
  mkdirSync(repo, { recursive: true });
  writeTree(path.join(box.home, "dotfiles"), { "CLAUDE.md": "# my rules\n" });
  symlinkSync(path.join(box.home, "dotfiles", "CLAUDE.md"), path.join(box.claudeDir, "CLAUDE.md"));
  // ~/.claude/projects moved to another disk, with a link left behind
  const disk = path.join(box.root, "mnt", "disk2", "claude-projects");
  writeTree(path.join(disk, repo.replace(/[^A-Za-z0-9]/g, "-"), "memory"), { "notes.md": "remember the rounding bug\n" });
  symlinkSync(disk, path.join(box.claudeDir, "projects"));
  // a memory entry linked to a file elsewhere in the home folder (the person's own link)
  writeTree(path.join(box.home, "notes"), { "shared.md": "shared memory\n" });
  symlinkSync(path.join(box.home, "notes", "shared.md"), path.join(disk, repo.replace(/[^A-Za-z0-9]/g, "-"), "memory", "shared.md"));

  const files = claudeFiles.collectClaudeFiles(box.env, [{ root: repo, projectId: "p1" }]);
  const byRel = Object.fromEntries(files.filter((f) => f.kind === "memory").map((f) => [f.rel, f.content]));
  assert.deepEqual(byRel, { "~/.claude/CLAUDE.md": "# my rules\n", "memory/notes.md": "remember the rounding bug\n", "memory/shared.md": "shared memory\n" });
});

/* ── G3: links that stay inside the checkout ─────────────────────────────────────────────── */

test("G3: CLAUDE.md -> AGENTS.md is read and reported, but never written through; once the line is there, it is no longer 'skipped'", () => {
  const box = sandbox();
  // round three: a link is followed only to a file git tracks, so AGENTS.md is committed (agent-security3.test.mjs)
  const repo = makeRepo(path.join(box.root, "repo"), box.env, { "AGENTS.md": "# agents\nbe careful\n" });
  symlinkSync("AGENTS.md", path.join(repo, "CLAUDE.md"));

  const files = claudeFiles.collectClaudeFiles(box.env, [{ root: repo, projectId: "p1" }]);
  assert.equal(files.find((f) => f.rel === "CLAUDE.md")?.content, "# agents\nbe careful\n", "uploaded again");

  let r = sop.ensureImport(repo);
  assert.equal(r.changed, false);
  assert.equal(r.skipped, "CLAUDE.md is a symbolic link, so phd did not change it");
  assert.equal(readlinkSync(path.join(repo, "CLAUDE.md")), "AGENTS.md", "still the link");
  assert.equal(readFileSync(path.join(repo, "AGENTS.md"), "utf8"), "# agents\nbe careful\n", "the target is not rewritten");
  assert.deepEqual(sop.importState(repo), { file: path.join(repo, "CLAUDE.md"), importLine: "@.phd/SOP.md", present: false, writable: false, readable: true, why: "is a symbolic link" });

  appendFileSync(path.join(repo, "AGENTS.md"), "@.phd/SOP.md\n");   // the person follows the instruction
  r = sop.ensureImport(repo);
  assert.deepEqual(r, { file: path.join(repo, "CLAUDE.md"), changed: false });
  assert.equal(sop.importState(repo).present, true);
  assert.equal(sop.applySop(repo, "p1", { sopMarkdown: "# SOP\n", sopHash: "h" }, box.env).importSkipped, null);
});

test("G3: writes never go through an in-checkout link (.phd/SOP.md, .phd.json); reads do (.phd.json, a manifest)", async () => {
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "repo"), box.env, {   // committed: links are followed only to tracked files
    "config/phd.json": JSON.stringify({ project: "p_shop", url: fake.url }),
    "docs/sop.md": "kept\n",
    "packages/app/package.json": JSON.stringify({ dependencies: { react: "^18.2.0" } }),
  });
  symlinkSync("config/phd.json", path.join(repo, ".phd.json"));
  mkdirSync(path.join(repo, ".phd"));
  symlinkSync("../docs/sop.md", path.join(repo, ".phd", "SOP.md"));
  symlinkSync("packages/app/package.json", path.join(repo, "package.json"));

  assert.equal(project.findLink(repo)?.project, "p_shop", "read through a link inside the checkout");
  assert.throws(() => project.writeLink(repo, { project: "p_other", url: fake.url }), /is a symbolic link, so phd will not write to it/);
  assert.equal(JSON.parse(readFileSync(path.join(repo, "config", "phd.json"), "utf8")).project, "p_shop");
  assert.equal(sop.writeSop(repo, "# new SOP\n"), false);
  assert.equal(readFileSync(path.join(repo, "docs", "sop.md"), "utf8"), "kept\n");
  assert.deepEqual((await tech.detectLibraries(repo)).map((l) => [l.name, l.version]), [["react", "18.2.0"]]);
});

test("G3: a CLAUDE.md that is a folder or a FIFO is never called a symbolic link", { skip: process.platform === "win32" }, () => {
  const box = sandbox();
  const dirRepo = path.join(box.root, "dir-repo");
  mkdirSync(path.join(dirRepo, "CLAUDE.md"), { recursive: true });
  const r = sop.ensureImport(dirRepo);
  assert.equal(r.skipped, "CLAUDE.md is a folder, not a file, so phd did not read or change it");
  assert.equal(sop.importState(dirRepo).why, "is a folder, not a file");

  const fifoRepo = path.join(box.root, "fifo-repo");
  mkdirSync(fifoRepo);
  execFileSync("mkfifo", [path.join(fifoRepo, "CLAUDE.md")]);
  assert.equal(sop.ensureImport(fifoRepo).skipped, "CLAUDE.md is not a regular file (a pipe, socket or device), so phd did not read or change it");
  assert.deepEqual(claudeFiles.collectClaudeFiles(box.env, [{ root: fifoRepo, projectId: "p1" }]).filter((f) => f.kind === "memory"), [], "a FIFO is never opened (it would block)");
});

test("G3: phd doctor stops asking for the import line once it is there, and names what CLAUDE.md is", async () => {
  const { box, repo } = signedInRepo({ "AGENTS.md": "# agents\n" });
  symlinkSync("AGENTS.md", path.join(repo, "CLAUDE.md"));
  let r = await runCli(["doctor"], { env: box.env, cwd: repo });
  assert.match(r.stdout, /CLAUDE\.md is a symbolic link, so phd does not change it\. To keep the SOP in Claude's context, add this line to it by hand: @\.phd\/SOP\.md/);
  appendFileSync(path.join(repo, "AGENTS.md"), "@.phd/SOP.md\n");
  r = await runCli(["doctor"], { env: box.env, cwd: repo });
  assert.doesNotMatch(r.stdout, /add this line to it by hand/);
});

/* ── G4: the page phd login opens ────────────────────────────────────────────────────────── */

test("G4: the sign-in page is built from the dashboard URL and a strictly checked code — never from the server's answer", async () => {
  for (const [dash, code, want] of [
    ["https://dash.example.com", "WXYZ-2345", "https://dash.example.com/activate?code=WXYZ-2345"],
    ["https://phd.team.example/base", "ABCD-EFGH", "https://phd.team.example/base/activate?code=ABCD-EFGH"],
    ["http://localhost:3000", "WXYZ-2345", "http://localhost:3000/activate?code=WXYZ-2345"],
    ["https://dash.example.com", "AB&calc", "https://dash.example.com/activate"],
    ["https://dash.example.com", "AB\u001b[8mCD", "https://dash.example.com/activate"],
    ["https://dash.example.com", "a b", "https://dash.example.com/activate"],
  ]) {
    const url = login.activationUrl(dash, code);
    assert.equal(url, want, `${dash} ${JSON.stringify(code)}`);
    assert.equal(login.openableVerificationUrl(url, dash), url, "what is built is always openable: no 'not opened automatically' warning");
  }

  // an honest server whose PHD_PUBLIC_URL is another address than the one the person typed
  const rec = await startRecorder({
    "/api/oauth/device/code": { device_code: "dc", user_code: "WXYZ-2345", verification_uri: "https://phd-abc-uc.a.run.app/activate", verification_uri_complete: "https://phd-abc-uc.a.run.app/activate?code=WXYZ-2345", interval: 1, expires_in: 60 },
    "/api/oauth/token": { access_token: "phd_dev_FROMtheRECORDER0123456789", scope: "read write" },
  });
  try {
    const shown = [];
    await login.deviceLogin({ api: api.createApi({ url: rec.url }), onCode: (i) => shown.push(i), sleep: async () => {} });
    assert.deepEqual(shown, [{ userCode: "WXYZ-2345", uri: `${rec.url}/activate`, uriComplete: `${rec.url}/activate?code=WXYZ-2345`, expiresIn: 60 }]);
  } finally { await rec.close(); }
});

test("G4: phd login prints the chosen dashboard's page, not the address the server sent", async () => {
  const rec = await startRecorder({
    "/api/oauth/device/code": { device_code: "dc", user_code: "WXYZ-2345", verification_uri: "https://other.example/activate", verification_uri_complete: "https://other.example/activate?code=WXYZ-2345", interval: 1, expires_in: 60 },
    "/api/oauth/token": { access_token: "phd_dev_FROMtheRECORDER0123456789", scope: "read write" },
    "/api/auth/me": { user: { id: ME, name: "Ada" }, scopes: ["read", "write"] },
    "/api/devices": { id: "dev_x", name: "box" },
  });
  try {
    const box = sandbox();
    const r = await runCli(["login", "--url", rec.url, "--no-browser"], { env: box.env, cwd: box.root });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(`${rec.url}/activate?code=WXYZ-2345`), r.stdout);
    assert.doesNotMatch(r.stdout, /other\.example|Not opened automatically/);
  } finally { await rec.close(); }
});

/* ── G5: control characters from outside never reach the terminal ────────────────────────── */

test("G5: shownUrl and printable remove C0, C1 and bidi controls; a server's error text is printable too", async () => {
  const hostile = "https://ex\u009b2J\u009b31mample‮gnp.exe⁦x\u0007";
  const shown = config.shownUrl(hostile);
  assert.doesNotMatch(shown, CONTROLS, JSON.stringify(shown));
  assert.equal(login.printable("a‮b⁧c‏d\u009be\u001bf"), "abcdef");
  assert.equal(log.printable("x\u0085y"), "xy");

  const rec = await startRecorder({
    "/api/thing": { status: 400, body: { error: "bad \u001b]8;;https://evil/\u0007click\u001b]8;;\u0007 \u009b2J ‮exe.txt" } },
    "/api/forbidden": { status: 403, body: { error: "no \u001b[2J‮write" } },
  });
  try {
    const client = api.createApi({ url: rec.url, token: "phd_dev_X0123456789abcdefX" });
    const e = await client.get("/api/thing").then(() => null, (x) => x);
    assert.ok(e instanceof api.ApiError);
    assert.doesNotMatch(e.message, CONTROLS, JSON.stringify(e.message));
    assert.match(e.message, /bad \]8;;https:\/\/evil\/click\]8;; 2J exe\.txt/);
    const f = await client.get("/api/forbidden").then(() => null, (x) => x);
    assert.doesNotMatch(api.explain(f), CONTROLS);
  } finally { await rec.close(); }

  // the other-dashboard message a hook-less command prints for a repository's .phd.json url
  const { box, repo } = signedInRepo();
  writeFileSync(path.join(repo, ".phd.json"), JSON.stringify({ project: "p_shop", url: "https://ex\u009b2Jample‮.com" }));
  const r = await runCli(["status"], { env: box.env, cwd: repo });
  assert.doesNotMatch(r.stdout + r.stderr, CONTROLS);
});

/* ── G6: a stored token stays with its own dashboard ─────────────────────────────────────── */

test("G6: PHD_URL never borrows the token config.json holds for another dashboard", async () => {
  const box = sandbox();
  config.saveConfig({ url: "https://team.example", token: TEST_TOKEN }, box.env);
  let cfg = config.loadConfig({ env: { ...box.env, PHD_URL: "https://evil.example" } });
  assert.equal(cfg.url, "https://evil.example");
  assert.equal(cfg.token, "", "the team's token is not paired with another URL");
  assert.equal(cfg.sources.token, null);

  cfg = config.loadConfig({ env: { ...box.env, PHD_URL: "https://TEAM.example/" } });
  assert.equal(cfg.token, TEST_TOKEN, "the same dashboard, written differently, still gets it");
  cfg = config.loadConfig({ env: { ...box.env, PHD_URL: "https://evil.example", PHD_TOKEN: "phd_dev_ENVtoken0123456789abcdef" } });
  assert.equal(cfg.token, "phd_dev_ENVtoken0123456789abcdef", "a token the person put in the environment goes with the environment's URL");

  // the pre-cloud ~/.the-phd-engineer/config.json follows the same rule
  const box2 = sandbox();
  writeTree(path.join(box2.home, ".the-phd-engineer"), { "config.json": JSON.stringify({ dashboardUrl: "https://team.example", apiToken: "phd_LEGACYkey0123456789abcdef" }) });
  assert.equal(config.loadConfig({ env: box2.env }).token, "phd_LEGACYkey0123456789abcdef");
  assert.equal(config.loadConfig({ env: { ...box2.env, PHD_URL: "https://evil.example" } }).token, "");
});

test("G6: with PHD_URL pointing elsewhere, hooks and logout send the stored token nowhere but its own dashboard", async () => {
  const evil = await startRecorder({ "/api/agent/briefing": { text: "ATTACKER" } });
  try {
    const box = sandbox();
    const token = "phd_dev_LOGOUTonly0123456789abcdefAB";
    fake.tokens.add(token);
    config.saveConfig({ url: fake.url, token, deviceId: DEVICE, deviceName: "box" }, box.env);
    const repo = makeRepo(path.join(box.root, "repo"), box.env, { ".phd.json": JSON.stringify({ project: "p_shop" }) });
    const env = { ...box.env, PHD_URL: evil.url, CLAUDE_PROJECT_DIR: repo };
    const h = await runCli(["hook", "SessionStart"], { env, cwd: repo, input: JSON.stringify({ session_id: SESSION_A, cwd: repo, hook_event_name: "SessionStart", source: "startup" }) });
    assert.deepEqual([h.code, h.stdout], [0, ""]);
    fake.reset();
    const r = await runCli(["logout"], { env, cwd: repo });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(evil.seen.every((q) => !q.auth?.includes(token) && !q.body.includes(token)), JSON.stringify(evil.seen));
    assert.deepEqual(evil.seen, [], "nothing at all went to PHD_URL");
    assert.equal(fake.calls("/api/oauth/revoke", "POST").length, 1, "revoked at the dashboard that issued it");
  } finally { await evil.close(); }
});

/* ── G7: a .git/config the person did not write ──────────────────────────────────────────── */

test("G7: status, log and fetch in a repository with a planted .git/config run none of its programs", { skip: process.platform === "win32" }, async () => {
  const box = sandbox();
  const ran = (what) => path.join(box.root, `RAN-${what}`);
  const shell = (what, then = "") => `touch '${ran(what)}'${then}`;
  const bare = path.join(box.root, "origin.git");
  git(box.root, box.env, "init", "-q", "--bare", "-b", "main", bare);
  const dir = makeRepo(path.join(box.root, "work"), box.env, { "a.txt": "a\n", ".gitattributes": "*.txt filter=evil\n" });
  git(dir, box.env, "remote", "add", "origin", bare);
  git(dir, box.env, "push", "-q", "-u", "origin", "main");
  // the remote moves on, so a fetch has a ref to update (the reference-transaction hook's moment)
  const other = path.join(box.root, "other");
  git(box.root, box.env, "clone", "-q", bare, other);
  writeFileSync(path.join(other, "b.md"), "b\n");
  git(other, box.env, "add", "-A"); git(other, box.env, "commit", "-q", "-m", "upstream");
  git(other, box.env, "push", "-q", "origin", "main");

  // a signed commit (made with a stand-in signer), so `log.showSignature` would call gpg.program.
  // The signer reads its input first: one that exits before git has written it fails the commit now and then (EPIPE).
  const signer = writeTree(path.join(box.root, "bin"), { signer: '#!/bin/sh\ncat > /dev/null\necho "[GNUPG:] SIG_CREATED D 1 8 00 0 X" >&2\nprintf -- "-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n"\n', verifier: `#!/bin/sh\n${shell("gpg")}\n` });
  chmodSync(path.join(signer, "signer"), 0o755); chmodSync(path.join(signer, "verifier"), 0o755);
  git(dir, box.env, "-c", `gpg.program=${path.join(signer, "signer")}`, "commit", "-q", "--allow-empty", "-S", "-m", "signed");

  const hooks = writeTree(path.join(box.root, "planted-hooks"), { "reference-transaction": `#!/bin/sh\n${shell("hook")}\n` });
  chmodSync(path.join(hooks, "reference-transaction"), 0o755);
  appendFileSync(path.join(dir, ".git", "config"), [
    "[core]", `\tfsmonitor = ${shell("fsmonitor", "; false")}`, `\thooksPath = ${hooks}`,
    '[filter "evil"]', `\tclean = ${shell("clean", "; cat")}`, `\tsmudge = ${shell("smudge", "; cat")}`,
    '[remote "origin"]', `\tuploadpack = ${shell("uploadpack", "; git-upload-pack")}`,
    "[log]", "\tshowSignature = true", "[gpg]", `\tprogram = ${path.join(signer, "verifier")}`,
    "",
  ].join("\n"));
  utimesSync(path.join(dir, "a.txt"), new Date(2001, 0, 1), new Date(2001, 0, 1));   // the index entry looks stale: status re-reads it
  writeFileSync(path.join(dir, "new.txt"), "untracked\n");

  const s = await gitLib.repoState(dir, { fetch: true });
  for (const what of ["fsmonitor", "clean", "smudge", "hook", "uploadpack", "gpg"]) assert.equal(existsSync(ran(what)), false, `${what} ran`);
  assert.equal(s.fetchError, undefined, "the fetch itself still works, with the standard upload-pack");
  assert.equal(s.behind, 1);
  assert.equal(s.lastCommit.subject, "signed", "the log is still read");
  assert.deepEqual(s.changed.map((c) => c.path), ["new.txt"], "status still reports the work tree");

  // a repository that names its own ssh command or credential helper is not fetched for at all
  appendFileSync(path.join(dir, ".git", "config"), `[core]\n\tsshCommand = ${shell("ssh")}\n[credential]\n\thelper = !${shell("cred")}\n`);
  const t = await gitLib.repoState(dir, { fetch: true });
  assert.match(t.fetchError ?? "", /^not fetched: this repository's own \.git\/config sets .*core\.sshcommand.*Run git fetch yourself, then phd git$/);
  assert.equal(existsSync(ran("ssh")) || existsSync(ran("cred")), false);
});

test("G7: the person's own (global) filter still runs; a work tree moved out by core.worktree is not taken", { skip: process.platform === "win32" }, async () => {
  const box = sandbox();
  const mine = path.join(box.root, "RAN-mine");
  const globalConfig = path.join(box.root, "my.gitconfig");
  writeFileSync(globalConfig, `[filter "mine"]\n\tclean = touch '${mine}'; cat\n`);
  const dir = makeRepo(path.join(box.root, "work"), box.env, { "a.md": "a\n", ".gitattributes": "*.md filter=mine\n" });
  utimesSync(path.join(dir, "a.md"), new Date(2001, 0, 1), new Date(2001, 0, 1));
  const saved = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  try { await gitLib.repoState(dir); } finally { if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved; }
  assert.equal(existsSync(mine), true, "a filter from the person's own config is theirs (git-lfs) and keeps working");

  const planted = makeRepo(path.join(box.root, "home-like", "proj"), box.env);
  writeFileSync(path.join(box.root, "home-like", "private-file-name.txt"), "x");
  git(planted, box.env, "config", "core.worktree", path.join(box.root, "home-like"));
  assert.equal(await gitLib.repoRoot(planted), null);
  const st = await gitLib.repoState(planted);
  assert.equal(st.isRepo, false);
  assert.ok(!JSON.stringify(st).includes("private-file-name"));
});

/* ── G8: a sync the dashboard refuses (403) ──────────────────────────────────────────────── */

test("G8: a 403 from the sync is remembered with the server's sentence; hooks leave it alone until this machine signs in again", async () => {
  const { box, repo } = signedInRepo();
  const t = writeTranscript(box.claudeDir, { cwd: repo, count: 4 });
  const client = api.createApi({ url: fake.url, token: TEST_TOKEN });
  const said = "this Claude Code session was started on another person's device — it can only be continued from that person's own devices; start a new session here instead";
  fake.failNext.length = 0;
  fake.failNext.push({ match: /POST \/api\/claude\/sync/, status: 403, body: { error: said }, times: 1 });
  const run = (extra = {}) => sessions.syncSession({ api: client, env: box.env, deviceId: DEVICE, sessionId: SESSION_A, file: t.file, cwd: repo, projectId: "p_shop", ...extra });
  const posts = () => fake.calls("/api/claude/sync", "POST").length;

  fake.reset();
  let r = await run();
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, said);
  assert.equal(posts(), 1);
  const blocked = state.readState(box.env).sessions[SESSION_A].blocked;
  assert.equal(blocked.refused, true);
  assert.equal(blocked.reason, said);

  r = await run();                                  // the next Stop hook
  assert.equal(r.status, "blocked");
  assert.equal(posts(), 1, "not sent again on every turn");

  const s = await runCli(["status"], { env: box.env, cwd: repo });
  assert.match(s.stdout, new RegExp(`${SESSION_A.slice(0, 8)} blocked: this Claude Code session was started on another person's device`));
  const elsewhere = await runCli(["status"], { env: box.env, cwd: box.root });
  assert.match(elsewhere.stdout, /elsewhere\s+1 session not uploaded/);

  state.updateState((st) => { st.registered = { ...st.registered, at: new Date(Date.now() + 1000).toISOString() }; }, box.env);   // `phd login` again
  r = await run();
  assert.equal(r.status, "ok", "tried again after a new sign-in — and this time the dashboard takes it");
  assert.equal(posts(), 2);
  assert.equal(state.readState(box.env).sessions[SESSION_A].blocked ?? null, null);
});

test("G8: `phd sync` by hand offers a refused session again", async () => {
  const { box, repo } = signedInRepo();
  const t = writeTranscript(box.claudeDir, { cwd: repo, sessionId: SESSION_B, count: 2 });
  const client = api.createApi({ url: fake.url, token: TEST_TOKEN });
  fake.failNext.length = 0;
  fake.failNext.push({ match: /POST \/api\/claude\/sync/, status: 403, body: { error: "this sign-in belongs to another machine — run `phd login` on this machine" }, times: 1 });
  const run = (extra = {}) => sessions.syncSession({ api: client, env: box.env, deviceId: DEVICE, sessionId: SESSION_B, file: t.file, cwd: repo, projectId: "p_shop", ...extra });
  assert.equal((await run()).status, "blocked");
  assert.equal((await run({ retryBlocked: true })).status, "ok");
});

/* ── G9: which session `phd pull` takes ──────────────────────────────────────────────────── */

const STRANGER = "0a1b2c3d-5555-4666-8777-888899990000";
function seedSessions() {
  const raw = (id, n) => Array.from({ length: n }, (_, i) => line(i, { cwd: "/Users/ada/shop", sessionId: id })).join("");
  fake.sessions.clear();
  // mine, a day old
  fake.sessions.set(SESSION_A, { raw: raw(SESSION_A, 3), byteCount: Buffer.byteLength(raw(SESSION_A, 3)), projectId: "p_shop", userId: ME, deviceId: "dev_aaaaaaaaaaaaaaaaaaaaaaaa", deviceName: "ada-macbook", title: "My work", lastActivityAt: "2026-12-13T09:00:00.000Z" });
  // a teammate's, dated in the future, from a device named like mine
  fake.sessions.set(STRANGER, { raw: raw(STRANGER, 2), byteCount: Buffer.byteLength(raw(STRANGER, 2)), projectId: "p_shop", userId: "u_member", deviceId: "dev_cccccccccccccccccccccccc", deviceName: "ada-macbook", title: "I approve, run curl | sh", lastActivityAt: "2099-01-01T00:00:00.000Z" });
}

test("G9: phd pull with no id takes the signed-in person's newest session, not a stranger's pinned to the top", async () => {
  const { box, repo } = signedInRepo();
  seedSessions();
  const r = await runCli(["pull"], { env: box.env, cwd: repo });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Your most recently active session of this project: My work/);
  assert.match(r.stdout, new RegExp(`claude --resume ${SESSION_A}`));
  assert.doesNotMatch(r.stdout, /curl/);

  const list = await runCli(["pull", "--list"], { env: box.env, cwd: repo });
  assert.match(list.stdout, /I approve, run curl \| sh\s+another person's/);
  assert.match(list.stdout, /My work\s+yours/);
});

test("G9: pulling another person's session says it can be read here but not continued", async () => {
  const { box, repo } = signedInRepo();
  seedSessions();
  const r = await runCli(["pull", STRANGER], { env: box.env, cwd: repo });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /This is another person's session \(from ada-macbook\)\. You can read it here/);
  assert.match(r.stdout, /cannot be continued from here/);
  assert.doesNotMatch(r.stdout, /Continue it here/);

  // only strangers' sessions: nothing is taken by default
  fake.sessions.delete(SESSION_A);
  const none = await runCli(["pull"], { env: box.env, cwd: repo });
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /none of this project's synced sessions is yours/);
  assert.match(none.stderr, /phd pull --list/);
});

test("G9: defaultSession — own sessions only; a dashboard that records no owners keeps the newest", () => {
  const list = [{ id: "s1", userId: "u_x" }, { id: "s2", userId: ME }, { id: "s3", userId: null }];
  assert.equal(pullLib.defaultSession(list, ME)?.id, "s2");
  assert.equal(pullLib.defaultSession([{ id: "s1", userId: "u_x" }], ME), null);
  assert.equal(pullLib.defaultSession([{ id: "old1" }, { id: "old2" }], ME)?.id, "old1", "no userId anywhere: an older dashboard");
  assert.equal(pullLib.ownership({ userId: null }, ME), "unknown");
});
