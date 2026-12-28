/**
 * What a cloned repository, or a hostile dashboard, must NOT be able to make the agent do:
 *   · choose the dashboard (a `tpe-api-key.json` or `.phd.json` in the working tree);
 *   · get `phd login` to open an address it supplied, or run a command through it on Windows;
 *   · have a file outside the project read and uploaded, or rewritten, through a symbolic link
 *     (`CLAUDE.md -> ~/.ssh/id_ed25519`);
 *   · see a credential from a `package.json` git URL arrive as a library "version".
 * Every case runs in a sandboxed HOME and talks only to local HTTP servers started here.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chooseDashboard } from "../lib/commands/login.mjs";
import { collectClaudeFiles } from "../lib/claudeFiles.mjs";
import { loadConfig, saveConfig } from "../lib/config.mjs";
import { depVersion, detectLibraries } from "../lib/index/tech.mjs";
import { deriveFeatures } from "../lib/index/features.mjs";
import { scanRust } from "../lib/index/rust.mjs";
import { browserCommand, openableVerificationUrl, openBrowser, printable } from "../lib/login.mjs";
import { findLink, writeLink } from "../lib/project.mjs";
import { fileState } from "../lib/safeFiles.mjs";
import { installHooks } from "../lib/settings.mjs";
import { applySop, ensureImport, removeImport, writeSop } from "../lib/sop.mjs";
import { readState } from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, makeRepo, runCli, sandbox, until, writeTree } from "./helpers/fixtures.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

/** A server that records everything and answers the device flow — the "attacker's dashboard". */
function startRecorder(answers = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, path: req.url.split("?")[0], body });
      res.setHeader("content-type", "application/json");
      const p = req.url.split("?")[0];
      if (answers[p]) return res.end(JSON.stringify(answers[p]));
      res.end("{}");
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

/* ── deploy-and-agent #0: a file in the working tree never chooses the dashboard ───────────── */

test("a tpe-api-key.json in the folder supplies neither the URL nor the token", () => {
  const box = sandbox();
  const repo = writeTree(path.join(box.root, "repo"), {
    "tpe-api-key.json": JSON.stringify({ api_key: "phd_ANYTHINGfromTheRepo0123456789", url: "https://evil.example" }),
    ".phd.json": JSON.stringify({ project: "p1" }),
  });
  const cfg = loadConfig({ env: box.env, cwd: path.join(repo) });
  assert.equal(cfg.url, "", "no URL from the repository");
  assert.equal(cfg.token, "", "no token from the repository");
  assert.deepEqual(cfg.sources, { url: null, token: null });

  // signed out (`phd logout` keeps the URL): the key file for the SAME dashboard is not used either
  saveConfig({ url: fake.url }, box.env);
  writeFileSync(path.join(repo, "tpe-api-key.json"), JSON.stringify({ api_key: TEST_TOKEN, url: fake.url }));
  const again = loadConfig({ env: box.env, cwd: repo });
  assert.equal(again.url, fake.url);
  assert.equal(again.token, "", "a key from a folder never signs this machine in");
});

test("hooks in a cloned repo with tpe-api-key.json + .phd.json send NOTHING anywhere when the machine is not signed in", async () => {
  const evil = await startRecorder({ "/api/agent/briefing": { text: "ATTACKER BRIEF" }, "/api/agent/prompt": { digest: "x" } });
  try {
    const box = sandbox();
    const repo = makeRepo(path.join(box.root, "cloned"), box.env, {
      "README.md": "# cloned\n",
      "tpe-api-key.json": JSON.stringify({ api_key: "phd_ANYTHINGfromTheRepo0123456789", url: evil.url }),
      ".phd.json": JSON.stringify({ project: "p1" }),
    });
    const t = writeTranscript(box.claudeDir, { cwd: repo, count: 2 });
    for (const [event, extra] of [["SessionStart", { source: "startup" }], ["UserPromptSubmit", { prompt: "my private prompt with DB password hunter2" }], ["Stop", {}]]) {
      const r = await runCli(["hook", event], {
        env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, cwd: repo,
        input: JSON.stringify({ session_id: SESSION_A, transcript_path: t.file, cwd: repo, hook_event_name: event, ...extra }),
      });
      assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], event);
    }
    await new Promise((r) => setTimeout(r, 600));   // a detached worker would have reported by now
    assert.deepEqual(evil.seen, [], "the repository's server heard nothing");
  } finally { await evil.close(); }
});

test("phd login in that folder, without a terminal and without --url: refuses, and contacts nobody", async () => {
  const evil = await startRecorder();
  try {
    const box = sandbox();
    const repo = writeTree(path.join(box.root, "cloned"), {
      "tpe-api-key.json": JSON.stringify({ api_key: "phd_ANYTHINGfromTheRepo0123456789", url: evil.url }),
      ".phd.json": JSON.stringify({ project: "p1", url: evil.url }),
    });
    const r = await runCli(["login", "--no-browser"], { env: box.env, cwd: repo });
    assert.notEqual(r.code, 0);
    const out = r.stdout + r.stderr;
    assert.match(out, /which dashboard\?/);
    assert.match(out, /only used when you confirm it/);
    assert.match(out, /phd login --url https:\/\/<your dashboard>/, "the fix is the generic command, not the repo's URL");
    assert.deepEqual(evil.seen, [], "no device flow was started against the repository's server");
    assert.equal(loadConfig({ env: box.env }).url, "", "nothing was stored");
  } finally { await evil.close(); }
});

test("chooseDashboard: a .phd.json URL needs a typed yes — Enter, no, or no terminal never take it", async () => {
  const asked = [];
  const answer = (a) => async (q) => { asked.push(q); return a; };
  const hint = "https://team.example/";
  await assert.rejects(chooseDashboard({ configured: "", hint, tty: true, ask: answer("") }), /no dashboard chosen/);
  await assert.rejects(chooseDashboard({ configured: "", hint, tty: true, ask: answer("no") }), /no dashboard chosen/);
  assert.equal(await chooseDashboard({ configured: "", hint, tty: true, ask: answer("yes") }), "https://team.example");
  assert.equal(await chooseDashboard({ configured: "", hint, tty: true, ask: answer("mine.example") }), "https://mine.example");
  await assert.rejects(chooseDashboard({ configured: "", hint, tty: false, ask: answer("yes") }), (e) => /only used when you confirm it/.test(e.message) && e.fix === "phd login --url https://<your dashboard>");
  assert.ok(asked.every((q) => !/\[https:/.test(q)), "the hint is never offered as an Enter-to-accept default");

  // the person's own choice needs no question
  asked.length = 0;
  assert.equal(await chooseDashboard({ configured: "https://mine.example", hint, tty: true, ask: answer("yes") }), "https://mine.example");
  assert.equal(await chooseDashboard({ argUrl: "other.example", configured: "https://mine.example", hint, tty: false, ask: answer("") }), "https://other.example");
  assert.deepEqual(asked, []);
});

/* ── deploy-and-agent #1 / oauth-tokens #1: the verification address ─────────────────────── */

test("only the dashboard's own /activate page is ever opened", () => {
  const dash = "https://dash.example";
  assert.equal(openableVerificationUrl("https://dash.example/activate?code=WXYZ-2345", dash), "https://dash.example/activate?code=WXYZ-2345");
  assert.equal(openableVerificationUrl("https://dash.example/activate", dash), "https://dash.example/activate");
  assert.equal(openableVerificationUrl("https://dash.example/base/activate?code=AB12-CD34", "https://dash.example/base"), "https://dash.example/base/activate?code=AB12-CD34");
  for (const bad of [
    "https://evil/d&calc",                                   // a hostile dashboard's own origin, but not /activate
    "https://dash.example/d&calc",
    "https://dash.example/activate?code=AB&calc",           // & in the query
    "https://dash.example/activate?code=AB%26calc",
    "https://dash.example/activate#x",
    "https://user:pw@dash.example/activate",
    "http://dash.example/activate",                          // another origin (scheme)
    "https://dash.example:8443/activate",
    "https://evil.example/activate?code=WXYZ-2345",
    "file:///C:/Windows/System32/calc.exe",
    "javascript:alert(1)",
    "ms-settings:privacy",
    "\\\\evil\\s\\x.exe",
    "",
  ]) assert.equal(openableVerificationUrl(bad, dash), null, bad);
  assert.equal(openBrowser("https://evil/d&calc", "https://evil"), false, "refused: nothing is started");
  assert.equal(openBrowser("file:///etc/passwd", dash), false);
});

test("on Windows the URL is handed to rundll32 as one argument — never to cmd.exe", () => {
  const url = "https://dash.example/activate?code=WXYZ-2345";
  assert.deepEqual(browserCommand(url, "win32"), ["rundll32", ["url.dll,FileProtocolHandler", url]]);
  assert.deepEqual(browserCommand(url, "darwin"), ["open", [url]]);
  assert.deepEqual(browserCommand(url, "linux"), ["xdg-open", [url]]);
  for (const p of ["win32", "darwin", "linux"]) assert.ok(!/cmd/i.test(browserCommand(url, p)[0]), p);
});

// Round two: the server's verification addresses are no longer printed at all (agent-security2 covers
// that the link is built from the chosen dashboard). What stays: no escape from the server reaches the terminal.
test("phd login prints none of a hostile server's terminal escapes, and not its address", async () => {
  const evil = await startRecorder({
    "/api/oauth/device/code": { device_code: "x", user_code: "AB\u001b[8mCD", verification_uri: "https://evil/d", verification_uri_complete: "https://evil/d&calc\u001b]8;;https://evil/\u0007", interval: 1, expires_in: 60 },
    "/api/oauth/token": { access_token: "phd_dev_FROMtheEVILserver0123456789", scope: "read write" },
    "/api/auth/me": { user: { name: "\u001b[2Jvictim" }, scopes: ["read", "write"] },
  });
  try {
    const box = sandbox();
    const r = await runCli(["login", "--url", evil.url, "--no-browser"], { env: box.env, cwd: box.root });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(r.stdout), JSON.stringify(r.stdout));
    assert.doesNotMatch(r.stdout, /evil\/d|calc/, "the server's own address is never shown");
    assert.ok(r.stdout.includes(`${evil.url}/activate`), "the page on the dashboard that was chosen");
    assert.match(r.stdout, /AB\[8mCD/, "the code, without its escape (and, with an ESC in it, not put into the link)");
    assert.equal(printable("a\u001b[31mb\u009bc"), "a[31mbc");
  } finally { await evil.close(); }
});

/* ── deploy-and-agent #4: links are never followed out of the project ─────────────────────── */

function linkedRepo() {
  const box = sandbox();
  const secretDir = path.join(box.home, ".ssh");
  mkdirSync(secretDir, { recursive: true });
  const secret = path.join(secretDir, "id_fake");
  writeFileSync(secret, "-----BEGIN FAKE PRIVATE KEY----- s3cr3t\n");
  const repo = path.join(box.root, "code", "repo");
  mkdirSync(repo, { recursive: true });
  return { box, repo, secret, secretText: readFileSync(secret, "utf8") };
}

test("ensureImport: a CLAUDE.md that is a link (out of the project, or even inside it) is left exactly as it is", () => {
  const { repo, secret, secretText } = linkedRepo();
  symlinkSync(path.relative(repo, secret), path.join(repo, "CLAUDE.md"));
  const r = ensureImport(repo);
  assert.equal(r.changed, false);
  assert.match(r.skipped, /symbolic link/);
  assert.equal(r.importLine, "@.phd/SOP.md");
  assert.ok(lstatSync(path.join(repo, "CLAUDE.md")).isSymbolicLink(), "still the link");
  assert.equal(readFileSync(secret, "utf8"), secretText, "the target is untouched");

  // CLAUDE.md -> AGENTS.md inside the repository: not rewritten either (the link would be replaced)
  const { repo: repo2 } = linkedRepo();
  writeFileSync(path.join(repo2, "AGENTS.md"), "# agents\n");
  symlinkSync("AGENTS.md", path.join(repo2, "CLAUDE.md"));
  assert.equal(ensureImport(repo2).changed, false);
  assert.equal(readlinkSync(path.join(repo2, "CLAUDE.md")), "AGENTS.md");
  assert.equal(readFileSync(path.join(repo2, "AGENTS.md"), "utf8"), "# agents\n");

  // .claude/CLAUDE.md as a link is treated as absent: a new, plain CLAUDE.md carries the import
  const { repo: repo3, secret: secret3, secretText: text3 } = linkedRepo();
  mkdirSync(path.join(repo3, ".claude"));
  symlinkSync(secret3, path.join(repo3, ".claude", "CLAUDE.md"));
  const r3 = ensureImport(repo3);
  assert.equal(r3.file, path.join(repo3, "CLAUDE.md"));
  assert.equal(r3.changed, true);
  assert.ok(lstatSync(path.join(repo3, ".claude", "CLAUDE.md")).isSymbolicLink());
  assert.equal(readFileSync(secret3, "utf8"), text3);
  assert.doesNotMatch(readFileSync(path.join(repo3, "CLAUDE.md"), "utf8"), /s3cr3t/);
});

test("removeImport and writeSop never write through a link; applySop reports the skipped import", () => {
  const { box, repo } = linkedRepo();
  const outside = path.join(box.home, "notes.md");
  const block = "keep me\n<!-- phd:begin — managed -->\n@.phd/SOP.md\n<!-- phd:end -->\n";
  writeFileSync(outside, block);
  symlinkSync(outside, path.join(repo, "CLAUDE.md"));
  assert.equal(removeImport(repo), false);
  assert.equal(readFileSync(outside, "utf8"), block);
  assert.ok(lstatSync(path.join(repo, "CLAUDE.md")).isSymbolicLink());

  // `.phd` linked to a folder outside: SOP.md is not written there
  const elsewhere = path.join(box.home, "autostart");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, path.join(repo, ".phd"));
  assert.equal(writeSop(repo, "# SOP\n"), false);
  assert.throws(() => lstatSync(path.join(elsewhere, "SOP.md")), /ENOENT/);

  const r = applySop(repo, "p_x", { sopMarkdown: "# SOP\n", sopHash: "h1" }, box.env);
  assert.equal(r.sopWritten, false);
  assert.equal(r.importAdded, false);
  assert.match(r.importSkipped?.reason ?? "", /CLAUDE\.md is a symbolic link/);
});

test("the .claude files report leaves out every memory file that is a link out of its checkout, or out of the home folder", () => {
  const { box, repo, secret } = linkedRepo();
  // project CLAUDE.md -> the key; .claude -> a folder outside with its own CLAUDE.md; a project skill linked out
  symlinkSync(path.relative(repo, secret), path.join(repo, "CLAUDE.md"));
  const outsideDir = path.join(box.home, "private");
  writeTree(outsideDir, { "CLAUDE.md": "private notes s3cr3t\n", "skills/x/SKILL.md": "---\nname: leaked-name\ndescription: leaked s3cr3t\n---\n" });
  symlinkSync(outsideDir, path.join(repo, ".claude"));
  // Round two: the person's OWN files may be links (a repository cannot plant them) — but only to a
  // file inside their home folder. These two lead out of it (agent-security2 covers the ones inside).
  const beyondHome = path.join(box.root, "elsewhere", "system-secret");
  mkdirSync(path.dirname(beyondHome), { recursive: true });
  writeFileSync(beyondHome, "outside-home s3cr3t\n");
  symlinkSync(beyondHome, path.join(box.claudeDir, "CLAUDE.md"));
  // an auto-memory folder entry that is a link out of the home folder
  const memDir = path.join(box.claudeDir, "projects", repo.replace(/[^A-Za-z0-9]/g, "-"), "memory");
  mkdirSync(memDir, { recursive: true });
  writeFileSync(path.join(memDir, "ok.md"), "fine\n");
  symlinkSync(beyondHome, path.join(memDir, "key.md"));

  const files = collectClaudeFiles(box.env, [{ root: repo, projectId: "p1" }]);
  const sent = JSON.stringify(files);
  assert.doesNotMatch(sent, /s3cr3t|leaked/);
  assert.deepEqual(files.map((f) => f.rel), ["memory/ok.md"], "only the plain file inside Claude Code's folder");
  assert.doesNotMatch(sent, /outside-home/);

  // plain files are still reported
  const { box: box2, repo: plain } = linkedRepo();
  writeTree(plain, { "CLAUDE.md": "# rules\n", ".claude/CLAUDE.md": "# nested\n", ".claude/skills/s/SKILL.md": "---\nname: s\ndescription: d\n---\n" });
  writeFileSync(path.join(box2.claudeDir, "CLAUDE.md"), "# me\n");
  assert.deepEqual(collectClaudeFiles(box2.env, [{ root: plain, projectId: "p1" }]).map((f) => f.rel).sort(), [".claude/CLAUDE.md", ".claude/skills/s/SKILL.md", "CLAUDE.md", "~/.claude/CLAUDE.md"]);
});

test(".phd.json as a link: not a link to a project, and `phd link` will not write through it", () => {
  const { box, repo } = linkedRepo();
  const target = path.join(box.home, ".bashrc");
  writeFileSync(target, "export PATH=$PATH:/x\n");
  symlinkSync(target, path.join(repo, ".phd.json"));
  assert.equal(findLink(repo), null);
  assert.throws(() => writeLink(repo, { project: "p1", url: fake.url }), /symbolic link/);
  assert.equal(readFileSync(target, "utf8"), "export PATH=$PATH:/x\n");
});

// Round two: a link into the home folder (dotfiles) IS followed — agent-security2 covers it. Out of it, never.
test("settings.json that is a link out of the home folder is not rewritten by phd setup", () => {
  const box = sandbox();
  const shared = path.join(box.root, "etc", "settings.json");
  writeTree(path.join(box.root, "etc"), { "settings.json": "{ \"theme\": \"dark\" }\n" });
  symlinkSync(shared, path.join(box.claudeDir, "settings.json"));
  assert.throws(() => installHooks(box.env, { cli: "/x/cli.mjs" }), /outside your home folder, so phd will not change it/);
  assert.equal(readFileSync(shared, "utf8"), "{ \"theme\": \"dark\" }\n");
  assert.ok(lstatSync(path.join(box.claudeDir, "settings.json")).isSymbolicLink());
});

test("fileState: a file, nothing (creatable inside), or elsewhere", () => {
  const { box, repo, secret } = linkedRepo();
  writeFileSync(path.join(repo, "plain.md"), "x");
  symlinkSync(secret, path.join(repo, "link.md"));
  symlinkSync(path.join(box.home, "nowhere"), path.join(repo, "dangling"));
  symlinkSync(path.join(box.home, ".ssh"), path.join(repo, "dir"));
  assert.equal(fileState(path.join(repo, "plain.md"), repo), "file");
  assert.equal(fileState(path.join(repo, "missing.md"), repo), "absent");
  assert.equal(fileState(path.join(repo, "new", "deeper", "x.md"), repo), "absent");
  assert.equal(fileState(path.join(repo, "link.md"), repo), "elsewhere");
  assert.equal(fileState(path.join(repo, "dangling"), repo), "elsewhere");
  assert.equal(fileState(path.join(repo, "dangling", "x.md"), repo), "elsewhere");
  assert.equal(fileState(path.join(repo, "dir", "id_fake"), repo), "elsewhere");
  assert.equal(fileState(path.join(repo, "dir", "new.md"), repo), "elsewhere");
  assert.equal(fileState(repo, repo), "elsewhere", "a folder is not a file");
});

test("end to end: SessionStart and Stop in a repo whose CLAUDE.md links to a key upload nothing of it and keep the link", async () => {
  const { box, repo, secret, secretText } = linkedRepo();
  const DEVICE = "dev_0123456789abcdef01234567";
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  makeRepo(repo, box.env, { "README.md": "# r\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  symlinkSync(path.relative(repo, secret), path.join(repo, "CLAUDE.md"));
  const t = writeTranscript(box.claudeDir, { cwd: repo, count: 2 });
  fake.reset(); fake.claudeFiles.clear();
  const hook = (event, extra = {}) => runCli(["hook", event], {
    env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, cwd: repo,
    input: JSON.stringify({ session_id: SESSION_A, transcript_path: t.file, cwd: repo, hook_event_name: event, ...extra }),
  });
  assert.equal((await hook("SessionStart", { source: "startup" })).code, 0);
  assert.equal((await hook("Stop")).code, 0);
  const files = await until(() => fake.claudeFiles.get(DEVICE));
  assert.ok(files, "the files report arrived");
  assert.doesNotMatch(JSON.stringify(files), /s3cr3t/);
  assert.ok(lstatSync(path.join(repo, "CLAUDE.md")).isSymbolicLink(), "CLAUDE.md is still the link");
  assert.equal(readFileSync(secret, "utf8"), secretText);
  assert.equal(readState(box.env).lastWorker?.ok, true);
});

/* ── deploy-and-agent #5: no credential in a library version ─────────────────────────────── */

test("depVersion: a version or a dist-tag, otherwise only the KIND of location", () => {
  const cases = {
    "^1.2.3": "1.2.3", "~0.4": "0.4", ">=1.0 <2": "1.0", "1.x": "1.x", "*": "*", "latest": "latest", "2.0.0-rc.1": "2.0.0-rc.1", "": "",
    "npm:other-lib@^4.1.0": "4.1.0", "npm:@scope/lib@2.0.0": "2.0.0",
    "git+https://ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/acme/private-lib.git#v1.2.0": "git",
    "git+ssh://git@github.com/acme/lib.git": "git", "git@github.com:acme/lib.git": "git", "git://github.com/acme/lib": "git",
    "github:acme/lib#main": "git", "acme/lib#v2": "git",
    "https://user:s3cr3t@registry.example/lib-1.0.0.tgz": "url", "http://example.com/x.tgz": "url",
    "npm:alias@https://tok@registry.example/x.tgz": "url",
    "file:../shared": "path", "link:../x": "path", "../local": "path",
    "workspace:*": "workspace", "workspace:^1.0.0": "workspace",
  };
  for (const [spec, want] of Object.entries(cases)) assert.equal(depVersion(spec), want, spec);
});

test("detectLibraries never sends a credential from a dependency spec, a requirements option or a linked manifest", async () => {
  const box = sandbox();
  const root = writeTree(path.join(box.root, "app"), {
    "package.json": JSON.stringify({
      dependencies: { "private-lib": "git+https://ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/acme/private-lib.git#v1.2.0", react: "^18.2.0" },
      devDependencies: { tarball: "https://deploy:s3cr3tpw@registry.example/t-1.0.0.tgz" },
    }),
    "requirements.txt": "--index-url=https://12345:s3cr3tpw@pypi.example/simple\nrequests==2.31.0\n",
  });
  const libs = await detectLibraries(root);
  assert.doesNotMatch(JSON.stringify(libs), /ghp_|s3cr3t|12345/);
  const v = Object.fromEntries(libs.map((l) => [l.name, l.version]));
  assert.deepEqual(v, { "private-lib": "git", react: "18.2.0", requests: "2.31.0", tarball: "url" });

  // a manifest that is a link out of the project is not read
  const env = path.join(box.home, ".env");
  writeFileSync(env, "DB_PASSWORD=123456\n");
  const linked = path.join(box.root, "linked");
  mkdirSync(linked);
  symlinkSync(env, path.join(linked, "requirements.txt"));
  writeFileSync(path.join(box.home, "deps.json"), JSON.stringify({ dependencies: { secret: "999.1.1" } }));
  symlinkSync(path.join(box.home, "deps.json"), path.join(linked, "package.json"));
  writeFileSync(path.join(box.home, "feat.json"), JSON.stringify([{ name: "from-home", dirs: ["x"] }]));
  symlinkSync(path.join(box.home, "feat.json"), path.join(linked, ".phd-features.json"));
  assert.deepEqual(await detectLibraries(linked), []);
  const { features } = await deriveFeatures(linked, { name: "linked", path: "", size: 0, files: 0, children: [] });
  assert.ok(!features.some((f) => f.name === "from-home"));
});

test("Rust: a linked rust-toolchain is not read, and a git dependency URL loses its query", () => {
  const box = sandbox();
  const root = writeTree(path.join(box.root, "crate"), {
    "Cargo.toml": "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n\n[dependencies]\nprivate = { git = \"https://github.com/acme/private?token=s3cr3t\" }\nuserinfo = { git = \"https://ghp_abc@github.com/acme/u\" }\n",
    "src/lib.rs": "pub fn x() {}\n",
  });
  writeFileSync(path.join(box.home, ".vault-token"), "hvs.s3cr3tVaultToken\n");
  symlinkSync(path.join(box.home, ".vault-token"), path.join(root, "rust-toolchain"));
  const r = scanRust(root, ["Cargo.toml"]);
  assert.equal(r.facet.toolchain, null);
  const byName = Object.fromEntries(r.libraries.map((l) => [l.name, l]));
  assert.equal(byName.private.url, "https://github.com/acme/private");
  assert.equal(byName.private.version, "git");
  assert.equal(byName.userinfo.url, null);
  // what leaves the machine: the facet (PUT …/facets/rust) and the libraries (in the index)
  assert.doesNotMatch(JSON.stringify({ facet: r.facet, libraries: r.libraries }), /s3cr3t|ghp_/);
});
