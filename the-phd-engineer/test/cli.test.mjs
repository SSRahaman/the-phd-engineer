/** The commands a person types, against the fake dashboard: login → link → index → git → sync → status → doctor → logout. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { ApiError, createApi, explain } from "../lib/api.mjs";
import { parseArgs } from "../lib/args.mjs";
import { normalizeUrl, readConfigFile, saveConfig } from "../lib/config.mjs";
import { deviceLogin } from "../lib/login.mjs";
import { detectFramework } from "../lib/project.mjs";
import { CLI, cleanup, git, makeRepo, runCli, sandbox, talkToCli, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

let fake;
before(async () => { fake = await startFakeDashboard({ interval: 1, approveAfterPolls: 1 }); });
after(async () => { await fake.close(); cleanup(); });

test("skills status exits cleanly when a short reader closes the pipe", async () => {
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN });
  const options = { cwd: box.root, env: box.env };
  const child = spawn(process.execPath, [CLI, "skills", "status"], options);
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.stdout.destroy();
  const [code, signal] = await once(child, "close");
  assert.equal(code, 0, stderr);
  assert.equal(signal, null);
  assert.equal(stderr, "");

  const full = await runCli(["skills", "status"], options);
  assert.equal(full.code, 0, full.stderr);
  assert.match(full.stdout, /No skill from the library/);
  assert.match(full.stdout, /session start/);
});

const noSleep = (log) => async (ms) => { log.push(ms); };

test("device-code login: honours interval, slow_down (+5 s) and authorization_pending; the token never appears in what is shown", async () => {
  const slept = [], shown = [];
  fake.interval = 5; fake.approveAfterPolls = 2; fake.slowDownOnce = true;
  const r = await deviceLogin({ api: createApi({ url: fake.url }), onCode: (c) => shown.push(c), sleep: noSleep(slept) });
  assert.match(r.token, /^phd_dev_/);
  assert.equal(r.scope, "read write");
  assert.deepEqual(shown, [{ userCode: "WXYZ-2345", uri: `${fake.url}/activate`, uriComplete: `${fake.url}/activate?code=WXYZ-2345`, expiresIn: 900 }]);
  assert.deepEqual(slept, [5000, 10000, 10000], "5 s, then slow_down adds 5 s for every later poll (slow_down → pending → token)");
  const start = fake.calls("/api/oauth/device/code")[0];
  assert.equal(start.auth, null, "no bearer on the public endpoints");
  assert.equal(start.body.scope, "read write");
  const poll = fake.calls("/api/oauth/token")[0];
  assert.match(poll.type, /x-www-form-urlencoded/);
  assert.equal(poll.body.grant_type, "urn:ietf:params:oauth:grant-type:device_code");
  fake.interval = 1; fake.approveAfterPolls = 1;
});

test("device-code login: access_denied and expired_token end with a clear message and the command to run", async () => {
  for (const [status, re] of [["denied", /declined in the browser/], ["expired", /expired before it was approved/]]) {
    const api = createApi({ url: fake.url });
    await assert.rejects(deviceLogin({ api, onCode: () => { for (const f of fake.deviceFlow.values()) f.status = status; }, sleep: async () => {} }), (e) => re.test(e.message) && e.fix === "phd login");
    fake.deviceFlow.clear();
  }
  // the code simply runs out
  let t = 0;
  await assert.rejects(deviceLogin({ api: createApi({ url: fake.url }), onCode: () => { fake.approveAfterPolls = 1e9; }, sleep: async (ms) => { t += ms; }, now: () => t }), /expired before it was approved/);
  fake.approveAfterPolls = 1; fake.deviceFlow.clear();
  assert.equal(normalizeUrl("localhost:4319/"), "http://localhost:4319");
  assert.equal(normalizeUrl("https://u:p@x.example/base/?a=1"), "https://x.example/base");
});

test("login → link → index → git → sync → status → doctor → logout", async () => {
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "acme"), box.env, {
    "Cargo.toml": `[package]\nname = "acme"\nversion = "0.4.0"\nedition = "2021"\n\n[features]\ndefault = []\nfast = []\n\n[dependencies]\ntokio = "1"\n`,
    "src/main.rs": `mod engine;\nfn main() { crate::engine::run() }\n`,
    "src/engine/mod.rs": `pub fn run() {}\n`,
    "README.md": "# acme\n",
  });
  git(repo, box.env, "remote", "add", "origin", "https://ghp_SECRETinREMOTE12345@github.com/acme/acme.git");
  const run = (args, opts = {}) => runCli(args, { env: box.env, cwd: repo, ...opts });
  fake.reset();

  // ── login (device code; approved after one poll) ──
  let r = await run(["login", "--url", fake.url, "--no-browser", "--name", "Test laptop"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /activate\?code=WXYZ-2345/);
  assert.match(r.stdout, /Signed in to http:\/\/127\.0\.0\.1:\d+ as Test Person/);
  assert.match(r.stdout, /This device: Test laptop/);
  const cfg = readConfigFile(box.env);
  assert.match(cfg.token, /^phd_dev_/);
  assert.match(cfg.deviceId, /^dev_[0-9a-f]{24}$/);
  assert.equal(cfg.url, fake.url);
  assert.ok(!(r.stdout + r.stderr).includes(cfg.token), "the token is never printed");
  assert.equal(statSync(path.join(box.configDir, "config.json")).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(cfg).sort(), ["deviceId", "deviceName", "token", "url"]);
  const dev = fake.devices.get(cfg.deviceId);
  assert.deepEqual([dev.name, dev.platform, dev.agentVersion], ["Test laptop", process.platform, "0.3.10"]);

  // a token as an ARGUMENT is refused outright
  r = await run(["login", "--token", "phd_dev_whatever"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /must never be a command-line argument/);

  // ── link: nothing matches → non-interactive run says exactly what to type ──
  r = await run(["link"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /phd link --project <ref>     one of: #proj1 Shop/);
  assert.match(r.stderr, /phd link --create "acme"/);
  const resolve = fake.calls("/api/agent/resolve")[0].body;
  assert.deepEqual(resolve, { cwd: repo, deviceId: cfg.deviceId, remoteUrl: "https://github.com/acme/acme.git" });
  assert.ok(!JSON.stringify(fake.requests).includes("ghp_SECRET"), "the credential in the remote never left the machine");

  r = await run(["link", "--create", "Acme Engine"], { cwd: path.join(repo, "src", "engine") });   // from a sub-folder: the repo root is linked
  assert.equal(r.code, 0, r.stderr);
  const created = fake.projects.find((p) => p.name === "Acme Engine");
  assert.deepEqual([created.framework, created.rootPath, created.repoUrl], ["rust", repo, "https://github.com/acme/acme.git"]);
  assert.deepEqual(JSON.parse(readFileSync(path.join(repo, ".phd.json"), "utf8")), { project: created.id, url: fake.url });
  assert.deepEqual(fake.links.at(-1), { deviceId: cfg.deviceId, projectId: created.id, path: repo });
  assert.match(readFileSync(path.join(repo, ".phd", "SOP.md"), "utf8"), /Standing operating procedure — Acme Engine/);
  assert.match(readFileSync(path.join(repo, "CLAUDE.md"), "utf8"), /@\.phd\/SOP\.md/);

  // linking again resolves through the device's own link; --project by ref also works
  r = await run(["link"]);
  assert.match(r.stdout, /already linked on this device/);
  r = await run(["link", "--project", `#${created.ref}`]);
  assert.equal(r.code, 0, r.stderr);
  r = await run(["link", "--create", "Acme Engine"]);
  assert.match(r.stderr, /already exists[\s\S]*phd link --project "Acme Engine"/);

  // ── index (+ the Rust facet) ──
  r = await run(["index"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Rust: 1 crate · edition 2021 · 1 dependency\n/);
  const sent = fake.index.get(created.id);
  assert.deepEqual([sent.deviceId, sent.deviceName, sent.root], [cfg.deviceId, "Test laptop", repo]);
  assert.ok(sent.index.techStack.some((t) => t.name === "Rust"));
  assert.ok(sent.index.features.some((f) => f.name === "engine"));
  const rust = fake.facets.get(`${created.id}:rust`);
  assert.deepEqual(rust.data.crates[0], { name: "acme", version: "0.4.0", path: ".", kinds: ["bin"], edition: "2021", features: ["default", "fast"], uses: [], binaries: ["acme"] });
  assert.equal(rust.deviceId, cfg.deviceId);

  // ── git ──
  writeFileSync(path.join(repo, "src", "main.rs"), "fn main() {}\n");
  r = await run(["git"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /main.*\(no upstream\)/);
  assert.match(r.stdout, /local state only \(no fetch/);
  const snap = fake.git.get(created.id).at(-1);
  assert.equal(snap.deviceId, cfg.deviceId);
  const repoState = snap.repos[0];
  assert.deepEqual([repoState.branch, repoState.remoteUrl, repoState.webUrl, repoState.dirty], ["main", "https://github.com/acme/acme.git", "https://github.com/acme/acme", true]);
  assert.ok(repoState.changed.some((c) => c.path === "src/main.rs" && c.code === "M"));
  assert.ok(!("fetchError" in repoState));

  // ── sync ──
  const t = writeTranscript(box.claudeDir, { cwd: repo, count: 5 });
  writeTranscript(box.claudeDir, { cwd: path.join(box.root, "private-elsewhere"), sessionId: "ffffffff-0000-4000-8000-000000000009", count: 2 });
  r = await run(["sync"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /1 session checked/);
  assert.equal(fake.sessions.get(SESSION_A).raw, t.text);
  assert.equal(fake.sessions.get(SESSION_A).projectId, created.id);
  assert.equal(fake.sessions.size, 1, "a session from a folder that is not linked stays on the machine");
  const files = fake.claudeFiles.get(cfg.deviceId);
  assert.ok(files.some((f) => f.kind === "memory" && f.project === created.id && f.rel === "CLAUDE.md"));
  r = await run(["sync", "--session", SESSION_A]);
  assert.match(r.stdout, /up to date/);
  r = await run(["sync", "--all", "--no-files"]);
  assert.match(r.stdout, /1 session checked · 0 B uploaded/);

  // ── status / doctor ──
  r = await run(["status"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /signed in\s+yes — Test Person/);
  assert.match(r.stdout, /this folder Acme Engine #proj2/);
  assert.match(r.stdout, /sessions\s+1 on this machine, 1 fully uploaded/);
  assert.ok(!r.stdout.includes(cfg.token));

  r = await run(["doctor"], { env: { ...box.env, PATH: `/usr/bin${path.delimiter}/bin` } });
  assert.match(r.stdout, /✓ the dashboard answers \(HTTP 200\)/);
  assert.match(r.stdout, /✓ the token is valid \(device token; person@example\.invalid; read \+ write\)/);
  assert.match(r.stdout, /✗ hooks missing in .*settings\.json: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, Stop, SessionEnd\n\s+fix: phd setup/);
  assert.match(r.stdout, /✓ this folder is linked to project Acme Engine/);
  assert.equal(r.code, 1, "problems → exit 1");
  assert.ok(!r.stdout.includes(cfg.token));

  // ── PHD_TOKEN / --token-stdin, a rejected token, logout ──
  const other = sandbox();
  r = await runCli(["login", "--url", fake.url, "--token-stdin"], { env: other.env, cwd: other.root, input: TEST_TOKEN + "\n" });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readConfigFile(other.env).token, TEST_TOKEN);
  r = await runCli(["login", "--url", fake.url], { env: { ...other.env, PHD_TOKEN: "phd_dev_NOTvalidNOTvalid00000000" }, cwd: other.root });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /that token was not accepted/);
  assert.equal(readConfigFile(other.env).token, TEST_TOKEN, "a bad token does not replace a working sign-in");
  assert.ok(!r.stderr.includes("NOTvalid"));

  // A token made in Access goes on working, perhaps on other computers too. The person has to know.
  const key = "phd_" + "0a1b2c3d".repeat(6);
  fake.tokens.add(key);
  r = await runCli(["login", "--url", fake.url, "--token-stdin"], { env: other.env, cwd: other.root, input: key });
  assert.equal(r.code, 0, r.stderr);
  r = await runCli(["logout"], { env: other.env, cwd: other.root });
  assert.equal(fake.tokens.has(key), true);
  assert.equal(readConfigFile(other.env).token, undefined);
  assert.match(r.stdout, /Signed out on this computer\.[\s\S]*The token itself still works[\s\S]*\/access\?tab=tokens/);
  assert.doesNotMatch(r.stdout, /was revoked/);
  assert.ok(!(r.stdout + r.stderr).includes(key));

  r = await run(["logout"]);
  assert.match(r.stdout, /Signed out — the token was revoked/);
  assert.equal(fake.tokens.has(cfg.token), false);
  assert.equal(readConfigFile(box.env).token, undefined);
  assert.equal(readConfigFile(box.env).deviceId, cfg.deviceId, "the device id survives a sign-out");
  r = await run(["git"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not signed in[\s\S]*phd login --url/);
  r = await run(["frobnicate"]);
  assert.match(r.stderr, /unknown command: frobnicate/);
  r = await run(["sync", "--al"]);
  assert.match(r.stderr, /unknown option --al/);
  assert.ok(existsSync(path.join(repo, ".phd.json")));
});

test("a Frappe bench: link at the bench root, per-app git, the frappe facet, the project's app indexed", async () => {
  const box = sandbox();
  const bench = path.join(box.root, "bench");
  writeTree(bench, { "Procfile": "web: bench serve\n", "sites/apps.txt": "frappe\nshop\n", "sites/shop.local/site_config.json": "{}" });
  git(bench, box.env, "init", "-q");
  makeRepo(path.join(bench, "apps", "frappe"), box.env, { "frappe/__init__.py": `__version__ = "15.0.0"\n`, "frappe/hooks.py": "" });
  git(path.join(bench, "apps", "frappe"), box.env, "remote", "add", "upstream", "https://github.com/frappe/frappe.git");
  makeRepo(path.join(bench, "apps", "shop"), box.env, { "shop/__init__.py": `__version__ = "0.1.0"\n`, "shop/hooks.py": "", "shop/api/orders.py": "import frappe\n" });
  const env = { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN };   // no `phd login` on this machine: the token comes from the environment
  const run = (args, cwd = bench) => runCli(args, { env, cwd });

  assert.equal(await detectFramework(bench), "frappe");
  let r = await run(["link", "--create", "Shop bench"]);
  assert.equal(r.code, 0, r.stderr);
  const p = fake.projects.find((x) => x.name === "Shop bench");
  assert.deepEqual([p.framework, p.benchPath, p.rootPath], ["frappe", bench, bench]);
  assert.ok(existsSync(path.join(bench, ".phd.json")), "a bench is not a git repo — the link file sits at the bench root");
  const deviceId = readConfigFile(box.env).deviceId;
  assert.ok(fake.devices.has(deviceId), "the device registered itself without a login");

  r = await run(["git"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fake.git.get(p.id).at(-1).repos.map((g) => g.app), ["frappe", "shop"]);

  r = await run(["index"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, / 1 feature · .*\n.*Frappe bench: 2 apps \(1 core, read-only\) · 1 site · indexed app: shop/);
  const facet = fake.facets.get(`${p.id}:frappe`).data;
  assert.deepEqual(facet.apps.map((a) => [a.name, a.core, a.version]), [["frappe", true, "15.0.0"], ["shop", false, "0.1.0"]]);
  assert.equal(fake.index.get(p.id).root, path.join(bench, "apps", "shop"), "the one app that is the team's own is what gets indexed");
});

test("inside a repository, phd link never moves all of it to another project", async () => {
  // A backend and a website in one repository: `phd link --create` in each folder moved the whole of it to the newest project (#card1578).
  const box = sandbox();
  const top = makeRepo(path.join(box.root, "My product"), box.env, { "backend/src/index.js": "", "website/package.json": "{}", "README.md": "# My product\n" });
  const backend = path.join(top, "backend"), website = path.join(top, "website"), linked = () => JSON.parse(readFileSync(path.join(top, ".phd.json"), "utf8")).project;
  const run = (args, cwd) => runCli(args, { env: { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }, cwd });
  fake.reset();
  const named = (name) => fake.projects.find((p) => p.name === name);

  // the first link from a folder inside is for the whole repository, and says so
  let r = await run(["link", "--create", "My product"], backend);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /The whole repository is linked: backend has no Git repository of its own/);
  const mine = named("My product").id, shop = fake.projects.find((p) => p.id !== mine);
  assert.equal(linked(), mine);

  for (const [args, cwd] of [[["link", "--create", "My product website"], website], [["link", "--project", `#${shop.ref}`], path.join(backend, "src")]]) {
    r = await run(args, cwd);
    assert.equal(r.code, 1, `${args.join(" ")}: ${r.stdout}`);
    assert.match(r.stderr, /has no Git repository of its own[\s\S]*My product is linked to My product #proj\d+/);
    assert.match(r.stderr, /git init[\s\S]*Several services in one folder/, "how the folder gets a project of its own");
    assert.ok(r.stderr.includes(`run the same command in ${top}`), "and how all of it is moved on purpose");
    assert.equal(linked(), mine, "the link stays");
  }
  assert.equal(named("My product website"), undefined, "no project is made for a link that is not written");

  // the same project again, and no project at all, are only a refresh
  for (const args of [["link"], ["link", "--project", `#${named("My product").ref}`]]) assert.equal((await run(args, website)).code, 0, args.join(" "));
  // with a repository of its own the folder gets its own project, and the one around it keeps its link
  git(website, box.env, "init", "-q");
  r = await run(["link", "--create", "My product website"], website);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /The whole repository/);
  assert.deepEqual([linked(), JSON.parse(readFileSync(path.join(website, ".phd.json"), "utf8")).project], [mine, named("My product website").id]);
  // in its top folder the repository can still be moved on purpose
  r = await run(["link", "--project", `#${shop.ref}`], top);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(linked(), shop.id);
});

test("an option that needs a value does not take the next option for it (#card1717)", async () => {
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }), here = makeRepo(path.join(box.root, "shop"), box.env), before = fake.projects.length;
  const phd = (...args) => runCli(args, { env: box.env, cwd: here });
  for (const [args, name] of [
    [["link", "--create", "--yes"], "create"], [["link", "--create", "Shop", "--framework", "--unlink"], "framework"], [["link", "--project", "--create=Shop"], "project"],
    [["login", "--url", "--no-browser"], "url"], [["index", "--app", "--"], "app"], [["sync", "--session", "--all"], "session"],
    [["git", "account", "demo", "--name", "--email", "demo@example.com"], "name"], [["skills", "push", "notes", "--note", "--check"], "note"], [["skills", "sync", "notes", "--note", "--check"], "note"],
  ]) {
    const r = await phd(...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, new RegExp(`✗ --${name} needs a value`), args.join(" "));
  }
  assert.deepEqual([fake.projects.length, existsSync(path.join(here, ".phd.json"))], [before, false]);

  // what is no option goes on as before: a number below zero, "-" alone, and a text of more than one word
  const spec = { string: ["note"], boolean: ["check"] }, note = (...argv) => parseArgs(argv, spec).note;
  for (const text of ["-1", "-", "-- see the list", "--- a = b", "--check says more now", ""]) assert.equal(note("--note", text), text);
  assert.deepEqual([note("--note=--odd"), note("--note=--check"), note("--note=")], ["--odd", "--check", ""]);
  assert.equal((await phd("link", "--create=--odd")).code, 0);
  assert.equal(fake.projects.at(-1).name, "--odd");
});

test("a folder's name can be longer than a project's: phd link offers a shorter one and says so, and what a person typed is not cut (#card1797)", async () => {
  const long = `${"Orders and deliveries ".repeat(9)}a\u{1F6D2} and the rest of a long name`, short = `${"Orders and deliveries ".repeat(9)}a`;      // the 200th character is the first half of the emoji
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }), here = makeRepo(path.join(box.root, long), box.env), before = fake.projects.length;
  const said = "200 characters is the most for a name, so the end of this folder's name is left out";
  const o = { env: box.env, cwd: here };

  let r = await runCli(["link"], o);
  assert.equal(r.code, 1);
  assert.ok(r.stderr.includes(`phd link --create "${short}"     ${said}\n`), r.stderr);
  const typed = "Shop number ".repeat(18).trim();
  r = await runCli(["link", "--create", typed], o);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /The name is too long: 215 characters, and 200 is the most\. Nothing was saved\./);
  assert.deepEqual([fake.projects.length, existsSync(path.join(here, ".phd.json"))], [before, false]);

  r = await talkToCli(["link"], { ...o, answers: ["n", ""] });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`  ${said}\n  Name [${short}]: `), r.stdout);
  assert.equal(fake.projects.at(-1).name, short);
});

test("one of a kind is said as one: the counts of phd index, phd sync and phd pull --list (#card1797)", async () => {
  const own = await startFakeDashboard(), box = sandbox({ PHD_URL: own.url, PHD_TOKEN: TEST_TOKEN });
  try {
    const cwd = makeRepo(path.join(box.root, "single"), box.env, { ".phd.json": JSON.stringify({ project: "p_shop", url: own.url }) });
    const phd = async (...args) => { const r = await runCli(args, { env: box.env, cwd }); assert.equal(r.code, 0, r.stderr); return r.stdout; };
    assert.match(await phd("index"), /\n {4}1 file · .*\n {4}0 features · 0 libraries · 0 dependency edges from 0 source files\n/);
    writeTree(cwd, { "package.json": '{"dependencies":{"left-pad":"1.3.0"}}', "src/cart/add.js": 'import "../money/sum.js";\n' });
    assert.match(await phd("index"), /\n {4}3 files · .*\n {4}1 feature · 1 library · 1 dependency edge from 1 source file\n/);
    writeTranscript(box.claudeDir, { cwd, count: 1 });
    assert.match(await phd("sync", "--no-files"), / total · 1 turn\n/);
    assert.match(await phd("pull", "--list"), / · 1 turn · main/);
  } finally { await own.close(); }
});

test("the package and the Claude Code plugin name the same version", () => {
  // The plugin's file was forgotten at 0.2.0 while the package went on to 0.3.4.
  const version = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")).version;
  assert.equal(version("../.claude-plugin/plugin.json"), version("../package.json"));
});

test("a paused device is told to resume, not to sign in again", () => {
  const refused = (error) => explain(new ApiError("POST /api/skills/uploads → 403", { status: 403, body: { error } }));
  assert.equal(refused("Device is offline. Resume it in Devices."), "Device is offline. Resume it in Devices.");
  assert.match(refused("write permission needed"), /^write permission needed — sign in again with `phd login`/);
});

test("a refusal because the dashboard has another folder for the project, or none, names phd link and not the sign-in (#card1717)", async () => {
  const box = sandbox();
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test" }, box.env);
  const repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  // the words of both refusals (src/app/api/projects/[id]/docs/sync/route.ts there)
  for (const error of ["Link the project on this device.", "Link this checkout on this device with phd link."]) {
    const refusal = { match: /^GET \/api\/projects\/p_shop\/docs\/sync/, status: 403, times: 1, body: { error } };
    fake.failNext.push(refusal);
    const r = await runCli(["docs", "sync"], { env: box.env, cwd: repo });
    refusal.times = 0;
    assert.equal(r.code, 1, r.stdout);
    assert.ok((r.stdout + r.stderr).includes(`the dashboard does not know the folder ${repo} for the project — run \`phd link\` in it\n`), r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /phd login|sign in/);
  }
});

test("every command of a computer that is marked offline says how it comes back, and none says to sign in", async () => {
  const box = sandbox();
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test" }, box.env);
  const repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  // what the dashboard answers then: 423 where an older phd would keep a 403 for good (src/lib/auth/policy.ts there)
  const refusal = (match, status) => ({ match, status, times: 999, body: { error: "Device is offline. Resume it in Devices.", code: "device_paused" } });
  const refusals = [refusal(/^POST \/api\/(devices|claude\/sync)$/, 423), refusal(/^\w+ \/api\/(?!health)/, 403)];
  fake.failNext.push(...refusals);
  try {
    for (const args of [["status"], ["doctor"], ["login", "--token-stdin"], ["sync"], ["git"], ["index"], ["docs", "sync"], ["skills", "list"], ["pull"]]) {
      const r = await runCli(args, { env: box.env, cwd: repo, input: `${TEST_TOKEN}\n` });
      assert.match(r.stdout + r.stderr, /Device is offline\. Resume it in Devices\./, args[0]);
      assert.doesNotMatch(r.stdout + r.stderr, /phd login|sign in|not accepted/i, args[0]);
    }
    // Claude starts there without the brief, so the person reads why.
    const start = await runCli(["hook", "SessionStart"], { env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, cwd: repo, input: JSON.stringify({ session_id: SESSION_A, cwd: repo, hook_event_name: "SessionStart", source: "startup" }) });
    assert.deepEqual([start.code, JSON.parse(start.stdout || "{}")], [0, { systemMessage: "PhD Engineer: Device is offline. Resume it in Devices." }]);
  } finally { for (const f of refusals) f.times = 0; }
});

test("doctor says All good only where the folder is linked, and names the next step elsewhere (#card1662)", async () => {
  const box = sandbox();
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test" }, box.env);
  // No `claude` on this PATH, so its registration is a note and no problem.
  const env = { ...box.env, PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter) };
  assert.equal((await runCli(["setup", "--no-mcp"], { env, cwd: box.root })).code, 0);
  const project = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n" });
  await runCli(["link", "--project", "p_shop"], { env, cwd: project });
  const linked = await runCli(["doctor"], { env, cwd: project }), elsewhere = await runCli(["doctor"], { env, cwd: box.root });
  assert.equal(elsewhere.code, 0, elsewhere.stdout);
  assert.doesNotMatch(elsewhere.stdout, /All good/);
  assert.match(elsewhere.stdout, /This computer is ready\. This folder is not linked to a project of this dashboard\. In the folder of your project: phd link\n/);
  assert.equal(linked.code, 0, linked.stdout);
  assert.match(linked.stdout, /All good\./);
});
