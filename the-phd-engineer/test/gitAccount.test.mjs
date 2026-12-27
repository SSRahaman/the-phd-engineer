/**
 * Which account does Git use in a folder? Compared with real Git, set for one repository only, and never a key.
 *
 * >>> RULE: nothing here leaves the computer. Every push goes to a server on 127.0.0.1, through a proxy setting that
 * holds for every address, and no program of the developer that hands out keys is known to Git (`GIT_CONFIG_NOSYSTEM`).
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import tls from "node:tls";
import { accountNote, addressParts, askAccounts, chosenFor, isLogin, knownAccounts, readAccount, setAccount } from "../lib/gitAccount.mjs";
import { readState } from "../lib/state.mjs";
import { cleanup, git, makeRepo, sandbox, tempDir } from "./helpers/fixtures.mjs";

const box = sandbox();
// lib/gitAccount.mjs runs Git with the process environment: the made-up home for the whole file, and no way out
for (const key of Object.keys(process.env)) if (/^(GIT_|https?_proxy$|all_proxy$|no_proxy$)/i.test(key)) delete process.env[key];
Object.assign(process.env, { HOME: box.home, USERPROFILE: box.home, XDG_CONFIG_HOME: box.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: box.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" });
const env = box.env;
const GLOBAL = box.env.GIT_CONFIG_GLOBAL;

let proxy, port, template;
/** A certificate made for this run. Without `openssl` the addresses with https are asked over http, where the same settings decide. */
let secure = null;
before(async () => {
  const dir = tempDir("phd-cert-"), file = (n) => path.join(dir, n);
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", file("key"), "-out", file("cert")]);
  if (made.status === 0) secure = tls.createSecureContext({ key: readFileSync(file("key")), cert: readFileSync(file("cert")) });
  const refuse = (_req, res) => { res.writeHead(401, { "www-authenticate": 'Basic realm="test"' }); res.end(); };
  proxy = http.createServer(refuse);
  proxy.on("connect", (_req, socket) => {
    socket.on("error", () => {});
    socket.write("HTTP/1.1 200 OK\r\n\r\n");
    const inner = new tls.TLSSocket(socket, { isServer: true, secureContext: secure });
    inner.on("error", () => {});
    proxy.emit("connection", inner);
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  port = proxy.address().port;
  writeFileSync(GLOBAL, "[push]\n\tdefault = current\n[http]\n\tsslVerify = false\n");
  template = makeRepo(path.join(tempDir("phd-template-"), "repo"), env);
});
after(async () => { proxy.closeAllConnections(); await new Promise((r) => proxy.close(r)); cleanup(); });

/** `remote.origin.url` as Git writes it. Written here, because one more run of Git for each line made this file slow. */
const asLines = ([key, value]) => { const [, section, sub, name] = /^(\w+)(?:\.(.*))?\.(\w+)$/.exec(key); return `[${section}${sub ? ` "${sub}"` : ""}]\n\t${name} = ${value}\n`; };
/** A repository with these settings: `[key, value]`, or `["--global", key, value]` in a home of its own. */
function repo(name, settings) {
  const dir = path.join(tempDir("phd-acc-"), name), general = settings.filter((s) => s[0] === "--global").map((s) => s.slice(1));
  const global = general.length ? path.join(path.dirname(dir), "gitconfig") : GLOBAL;
  cpSync(template, dir, { recursive: true });
  if (general.length) cpSync(GLOBAL, global);
  appendFileSync(global, general.map(asLines).join(""));
  appendFileSync(path.join(dir, ".git", "config"), settings.filter((s) => s[0] !== "--global").map(asLines).join(""));
  return { dir, global };
}
/** What phd says, with the general settings of this repository's home. */
async function readIn({ dir, global }, args = []) {
  process.env.GIT_CONFIG_GLOBAL = global;
  try { return await readAccount(dir, { remote: args[0] ?? null }); } finally { process.env.GIT_CONFIG_GLOBAL = GLOBAL; }
}

/** Let real Git push, and say for whom it asked: the name, "" for nobody in particular, null when it used SSH. */
function askedByGit({ dir, global }, args) {
  const log = path.join(path.dirname(dir), "asked"), helper = path.join(path.dirname(dir), "helper.sh"), ssh = path.join(path.dirname(dir), "ssh.sh");
  writeFileSync(helper, `#!/bin/sh\necho "[$1]" >> "${log}"\ncat >> "${log}"\n`);
  writeFileSync(ssh, `#!/bin/sh\necho "[ssh] $*" >> "${log}"\nexit 1\n`);
  for (const f of [helper, ssh]) chmodSync(f, 0o755);
  const at = `http://127.0.0.1:${port}`;
  return new Promise((resolve) => execFile("git", ["-c", `credential.helper=${helper}`, "push", ...args], {
    cwd: dir, env: { ...env, GIT_CONFIG_GLOBAL: global, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: ssh, http_proxy: at, https_proxy: at, all_proxy: at },
  }, (_e, _out, stderr) => {
    const said = existsSync(log) ? readFileSync(log, "utf8") : "";
    if (said.startsWith("[ssh]")) return resolve(null);
    assert.match(said, /^\[get\]\n/, `Git asked for a name (${stderr})`);
    resolve(/^username=(.*)$/m.exec(said)?.[1] ?? "");
  }));
}

const BACKEND = "https://github.com/demo-work/backend.git", LAB = "https://gitlab.example.com:8443/demo/tools.git";
const origin = (url) => ["remote.origin.url", url];
/** what it shows, the settings, what `git push` is told, and the name */
const CASES = [
  ["the name in the address", [origin("https://demo-work@github.com/demo-work/backend.git")], [], "demo-work"],
  ["a name written with %", [origin("https://demo%2Dwork@github.com/demo-work/backend.git")], [], "demo-work"],
  ["the setting for the host", [origin(BACKEND), ["credential.https://github.com.username", "demo-shop"]], [], "demo-shop"],
  ["both: the address wins", [origin("https://demo-work@github.com/demo-work/backend.git"), ["credential.https://github.com.username", "demo-shop"]], [], "demo-work"],
  ["none", [origin(BACKEND)], [], ""],
  ["one for another host only", [origin(BACKEND), ["credential.https://gitlab.com.username", "demo-shop"]], [], ""],
  ["the general settings", [origin(BACKEND), ["--global", "credential.https://github.com.username", "sam-private"]], [], "sam-private"],
  ["this repository before the general settings", [origin(BACKEND), ["--global", "credential.https://github.com.username", "sam-private"], ["credential.https://github.com.username", "demo-work"]], [], "demo-work"],
  ["one for every host, which stands last", [origin(BACKEND), ["credential.https://github.com.username", "demo-work"], ["credential.username", "demo-last"]], [], "demo-last"],
  ["one for a part of the host", [origin(BACKEND), ["credential.https://github.com/demo-work.username", "demo-path"], ["credential.https://github.com/other.username", "demo-other"]], [], "demo-path"],
  ["one for every host of a company", [origin("https://git.example.com/x/y.git"), ["credential.https://*.example.com.username", "demo-star"]], [], "demo-star"],
  ["insteadOf", [origin("gh:demo-work/backend.git"), ["url.https://github.com/.insteadOf", "gh:"], ["credential.https://github.com.username", "demo-work"]], [], "demo-work"],
  ["insteadOf with a name in it", [origin(BACKEND), ["--global", "url.https://demo-shop@github.com/demo-work/.insteadOf", "https://github.com/demo-work/"]], [], "demo-shop"],
  ["insteadOf that makes it SSH", [origin(BACKEND), ["url.git@github.com:.pushInsteadOf", "https://github.com/"], ["credential.https://github.com.username", "demo-work"]], [], null],
  ["another address for pushes", [origin(BACKEND), ["remote.origin.pushurl", "https://demo-push@github.com/demo-work/backend.git"]], [], "demo-push"],
  ["git@", [origin("git@github.com:demo-work/backend.git"), ["credential.https://github.com.username", "demo-work"]], [], null],
  ["ssh://", [origin("ssh://git@github.com/demo-work/backend.git")], [], null],
  ["a host from ~/.ssh/config", [origin("github-work:demo-work/backend.git")], [], null],
  ["GitLab", [origin("https://gitlab.com/demo/tools.git"), ["credential.https://gitlab.com.username", "demo-lab"]], [], "demo-lab"],
  ["a port", [origin(LAB), ["credential.https://gitlab.example.com:8443.username", "demo-lab"]], [], "demo-lab"],
  ["a port, and a setting without it", [origin(LAB), ["credential.https://gitlab.example.com.username", "demo-lab"]], [], ""],
  ["http", [origin("http://git.example.com:3000/x/y.git"), ["credential.http://git.example.com:3000.username", "demo-plain"]], [], "demo-plain"],
  ["a remote that is named", [origin(BACKEND), ["remote.lab.url", "https://demo-lab@gitlab.com/demo/tools.git"]], ["lab"], "demo-lab"],
  ["an address that is typed", [origin(BACKEND), ["credential.https://gitlab.com.username", "demo-lab"]], ["https://gitlab.com/demo/tools.git", "main"], "demo-lab"],
  ["an address that is typed in short", [origin(BACKEND), ["url.https://demo-shop@github.com/.insteadOf", "gh:"]], ["gh:demo-shop/website.git", "main"], "demo-shop"],
  ["the remote for pushes of all branches", [origin(BACKEND), ["remote.mine.url", "https://demo-fork@github.com/demo-fork/backend.git"], ["remote.pushDefault", "mine"]], [], "demo-fork"],
  ["the remote for pushes of this branch", [origin(BACKEND), ["remote.mine.url", "https://demo-fork@github.com/demo-fork/backend.git"], ["branch.main.pushRemote", "mine"], ["remote.pushDefault", "origin"]], [], "demo-fork"],
  ["the remote of this branch", [["remote.a.url", BACKEND], ["remote.b.url", "https://demo-b@github.com/demo-b/x.git"], ["branch.main.remote", "b"]], [], "demo-b"],
  ["the only remote, whatever its name", [["remote.upstream.url", "https://demo-up@github.com/demo-up/x.git"]], [], "demo-up"],
  ["a shortcut of one's own, with another remote beside it", [origin("work/x.git"), ["url.https://demo-work@github.com/demo-work/.insteadOf", "work/"], ["remote.upstream.url", "https://demo-shop@github.com/demo-shop/x.git"]], [], "demo-work"],
  ["origin before another one", [["remote.a.url", "https://demo-a@github.com/demo-a/x.git"], origin("https://demo-work@github.com/demo-work/x.git")], [], "demo-work"],
];

test("the account is the one real Git asks for", async (t) => {
  if (!secure) t.diagnostic("no openssl here: asked over http");
  const plain = (s) => (secure ? s : s.replaceAll("https://", "http://"));
  const rows = CASES.map(([what, settings, args, want], n) => ({ what, want, args: args.map(plain), r: repo(`case ${n}`, settings.map((s) => s.map(plain))) }));
  const [asked, read] = await Promise.all([
    Promise.all(rows.map(({ r, args }) => askedByGit(r, args))),
    // those with the same general settings side by side, the others one after the other
    Promise.all(rows.map(({ r, args }) => (r.global === GLOBAL ? readAccount(r.dir, { remote: args[0] ?? null }) : null))),
  ]);
  for (const [n, { what, want, r, args }] of rows.entries()) {
    assert.equal(asked[n], want, `Git itself: ${what}`);
    assert.equal((read[n] ?? await readIn(r, args)).login, want || null, what);
  }
});

/** Two addresses, as in an app from `bench get-app` whose developer added a second one. */
const TWO = [["remote.mine.url", "https://demo-work@github.com/demo-work/x.git"], ["remote.upstream.url", "https://demo-shop@github.com/demo-shop/x.git"]];

test("where Git itself has no address to push to, phd takes one and knows that it did", async () => {
  const at = async (what, settings) => { const { remote, guessed, remotes, login } = await readAccount(repo(what, settings).dir); return [remote, guessed, remotes.length, login]; };
  const { dir } = repo("two", TWO);
  assert.match(spawnSync("git", ["push"], { cwd: dir, env, encoding: "utf8" }).stderr, /^fatal: /, "Git stops here");
  assert.deepEqual(await at("two", TWO), ["upstream", true, 2, "demo-shop"], "as phd git and the dashboard take it");
  assert.deepEqual(await at("neither", [["remote.work.url", "https://demo-b@github.com/demo-b/x.git"], ["remote.mine.url", "https://demo-a@github.com/demo-a/x.git"]]), ["mine", true, 2, "demo-a"]);
  assert.deepEqual(await at("origin is a folder", [origin("/srv/git/x.git"), TWO[0]]), ["mine", true, 2, "demo-work"]);
  assert.deepEqual(await at("the branch follows one of this repository", [TWO[1], ["branch.main.remote", "."]]), ["upstream", true, 1, "demo-shop"]);
  assert.deepEqual(await at("the branch says which", [...TWO, ["branch.main.remote", "mine"]]), ["mine", false, 2, "demo-work"]);
  assert.deepEqual(await at("only a folder", [origin("/srv/git/x.git")]), ["origin", false, 1, null]);
  assert.deepEqual(await at("none", []), ["origin", false, 0, null]);
});

// ---------------------------------------------------------------- names and keys

/** What else stands there: names that tools write beside a key, and an e-mail address. None is a key, and none says whose account it is. */
const NOBODY = ["git", "token", "oauth2", "x-access-token", "x-token-auth", "sam.office%40example.com", "sam.office@example.com"];
/** Made up: each looks like a real one, and none is. */
const KEYS = ["ghp_MADEUPmadeup0123456789", "gho_MADEUP0123456789", "github_pat_11MADEUP_0123456789abcdef", "glpat-MADEUP0123456789", "0123456789abcdef0123456789abcdef01234567"];

test("a login name is told from a key", () => {
  for (const name of ["demo-work", "sam", "Demo_Work", "_sam", "sam.office", "a", "x1", "glass-demo", "ghost", "github-fan", "git-fan", "tokens"]) assert.ok(isLogin(name), name);
  for (const no of [...KEYS, ...NOBODY, "", null, undefined, 7, "-demo", "demo work", "sam.office@example.com", "a".repeat(40), "demo\nwork", "demo\u001b[2J"]) assert.ok(!isLogin(no), String(no));
});

test("an address is taken apart, and what may be a key is not repeated", () => {
  const short = (url) => { const { kind, login, host, path: p } = addressParts(url); return [kind, login, host, p]; };
  assert.deepEqual(short("https://demo-work@GitHub.com/demo-work/backend.git"), ["https", "demo-work", "github.com", "/demo-work/backend.git"]);
  assert.deepEqual(short("https://gitlab.example.com:8443/a/b/c.git"), ["https", null, "gitlab.example.com:8443", "/a/b/c.git"]);
  for (const url of ["git@github.com:a/b.git", "ssh://git@github.com:22/a/b.git", "ssh://git:pa55@github.com/a/b.git"]) assert.deepEqual(short(url), ["ssh", null, "github.com", "/a/b.git"], url);
  assert.deepEqual(short("github-work:a/b.git"), ["ssh", null, "github-work", "/a/b.git"]);
  for (const local of ["/srv/git/x.git", "../x", "file:///srv/x.git", "C:/repos/x", ".", "origin", "", null]) assert.equal(addressParts(local).kind, "other", String(local));
  for (const before of [...KEYS, ...KEYS.map((k) => `x-access-token:${k}`), "user:password", "user:", ":password", "oauth2:abc", "a@b"]) {
    const parts = addressParts(`https://${before}@github.com/a/b.git`);
    assert.deepEqual([parts.kind, parts.login, parts.host], ["key", null, "github.com"], before);
    assert.ok(!JSON.stringify(parts).includes(before), before);
  }
});

test("a name in the address that is nobody's and no key: Git asks for it, the account is not known, and it is changed like any other", async () => {
  const url = "http://git@github.com/demo-work/backend.git";
  assert.equal(await askedByGit(repo("as Git does it", [origin(url), ["credential.http://github.com.username", "demo-shop"]]), []), "git", "the address wins, so the setting must not be told");
  for (const name of NOBODY) {
    const { dir } = repo("nobody", [origin(`https://${name}@github.com/demo-work/backend.git`), ["credential.https://github.com.username", "demo-shop"]]), read = await readAccount(dir);
    assert.deepEqual([read.login, read.addresses[0].kind, read.addresses[0].repository], [null, "https", "github.com/demo-work/backend"], name);
    assert.ok(!JSON.stringify(read).includes(`${name}@`), name);
    const { set, now } = await setAccount(dir, { login: "demo-work" });
    assert.deepEqual([set, now.login, local(dir, "remote.origin.url")], [true, "demo-work", "https://demo-work@github.com/demo-work/backend.git"], name);
  }
});

test("an address that was put together wrongly, with a key in the middle of it, is not read out at all", async () => {
  for (const key of ["ghp_MADEUPmadeup0123456789", "made/up?password"]) for (const url of [`x-access-token:${key}@github.com:a/b.git`, `https:${key}@github.com/a/b.git`, `https:/${key}@github.com/a/b.git`, `https://github.com/${key}@github.com/a/b.git`, `https://sam:x/${key}@github.com/a/b.git`]) {
    assert.deepEqual(addressParts(url), { kind: "other", login: null, protocol: null, host: null, path: null }, url);
    const read = await readAccount(repo("wrong", [origin(url)]).dir);
    assert.ok(!JSON.stringify(read).includes(key), url);
  }
});

test("an address with a key: nothing of it is read out, and it is not changed", async () => {
  for (const before of [...KEYS, "x-access-token:ghp_MADEUPmadeup0123456789", "sam:made-up-password"]) {
    const url = `https://${before}@github.com/demo-work/backend.git`, { dir } = repo("with a key", [origin(url), ["url.https://github.com/.insteadOf", "gh:"]]);
    const file = path.join(dir, ".git", "config"), was = readFileSync(file, "utf8");
    const read = await readAccount(dir);
    assert.deepEqual([read.login, read.addresses[0].kind, read.addresses[0].repository], [null, "key", "github.com/demo-work/backend"]);
    assert.ok(!JSON.stringify(read).includes(before));
    const { set } = await setAccount(dir, { login: "demo-work" });
    assert.equal(set, false);
    assert.equal(readFileSync(file, "utf8"), was, before);
    // typed as the address of a push
    assert.equal((await readAccount(dir, { remote: url })).login, null);
  }
});

// ---------------------------------------------------------------- setting it, for this repository only

const local = (dir, key, ...scope) => { try { return git(dir, env, "config", ...(scope.length ? scope : ["--local"]), "--get-all", key); } catch { return null; } };

test("the name goes into the address when one stands there, else into a setting of this repository", async () => {
  const general = `${readFileSync(GLOBAL, "utf8")}[user]\n\tname = Sam Private\n\temail = sam.private@example.com\n[credential "https://github.com"]\n\tusername = sam-private\n`;
  const kept = readFileSync(GLOBAL, "utf8");
  writeFileSync(GLOBAL, general);
  try {
    const { dir } = repo("backend", [origin(BACKEND)]);
    let r = await setAccount(dir, { login: "demo-work", name: "Sam Office", email: "sam.office@example.com" });
    assert.deepEqual([r.set, r.now.login, r.now.name, r.now.email], [true, "demo-work", "Sam Office", "sam.office@example.com"]);
    assert.equal(local(dir, "remote.origin.url"), BACKEND, "an address without a name stays as it is");
    assert.equal(local(dir, "credential.https://github.com.username"), "demo-work");
    // what is not named stays, and a second run changes the same line
    r = await setAccount(dir, { login: "demo-shop" });
    assert.deepEqual([r.now.login, r.now.name, r.now.email], ["demo-shop", "Sam Office", "sam.office@example.com"]);
    assert.equal(local(dir, "credential.https://github.com.username"), "demo-shop");
    r = await setAccount(dir, { email: "other@example.com" });
    assert.deepEqual([r.set, r.now.login, r.now.name, r.now.email], [false, "demo-shop", "Sam Office", "other@example.com"]);

    const named = repo("website", [origin("https://sam-private@github.com/demo-shop/website.git"), ["remote.origin.pushurl", "https://sam-private@github.com/demo-shop/website.git"], ["remote.lab.url", "https://sam-lab@gitlab.com/demo/x.git"]]).dir;
    r = await setAccount(named, { login: "demo-shop" });
    assert.equal(r.now.login, "demo-shop");
    assert.deepEqual([local(named, "remote.origin.url"), local(named, "remote.origin.pushurl")], Array(2).fill("https://demo-shop@github.com/demo-shop/website.git"));
    assert.equal(local(named, "remote.lab.url"), "https://sam-lab@gitlab.com/demo/x.git", "another remote is another account");
    assert.equal(local(named, "credential.https://github.com.username"), null);

    const port = repo("tools", [origin(LAB)]).dir;
    await setAccount(port, { login: "demo-lab" });
    assert.equal(local(port, "credential.https://gitlab.example.com:8443.username"), "demo-lab");
    const rule = repo("by a rule", [origin(BACKEND), ["url.https://sam-private@github.com/demo-work/.insteadOf", "https://github.com/demo-work/"]]).dir;
    assert.equal((await setAccount(rule, { login: "demo-work" })).now.login, "demo-work", "a rule that writes a name into the address does not win");

    assert.equal(readFileSync(GLOBAL, "utf8"), general, "the general settings are the same, byte for byte");
  } finally { writeFileSync(GLOBAL, kept); }
});

test("a setting that comes later and wins is not passed over in silence", async () => {
  const { dir } = repo("backend", [origin(BACKEND), ["credential.https://github.com.username", "demo-shop"], ["credential.username", "demo-last"]]);
  await assert.rejects(setAccount(dir, { login: "demo-work" }), (e) => /Git still uses demo-last here/.test(e.message) && /--local/.test(e.fix));
});

test("SSH and a folder without an address: only the name and the address on commits are set", async () => {
  for (const settings of [[origin("git@github.com:demo-work/backend.git")], []]) {
    const { dir } = repo("app", settings), r = await setAccount(dir, { login: "demo-work", name: "Sam Office", email: "sam.office@example.com" });
    assert.deepEqual([r.set, r.now.login, r.now.name], [false, null, "Sam Office"]);
    assert.equal(local(dir, "remote.origin.url"), settings[0]?.[1] ?? null);
    assert.doesNotMatch(readFileSync(path.join(dir, ".git", "config"), "utf8"), /credential|demo-work@/);
  }
});

test("working copies of one repository share the account, and a setting that a copy has for itself is changed there", async () => {
  const { dir } = repo("main copy", [origin(BACKEND)]), copy = path.join(path.dirname(dir), "second copy"), own = path.join(path.dirname(dir), "own copy");
  for (const [n, d] of [copy, own].entries()) git(dir, env, "worktree", "add", "-q", "-b", `b${n}`, d);
  git(dir, env, "config", "extensions.worktreeConfig", "true");
  git(own, env, "config", "--worktree", "credential.https://github.com.username", "demo-own");
  git(own, env, "config", "--worktree", "user.name", "Sam Own");
  const general = readFileSync(GLOBAL, "utf8");

  await setAccount(copy, { login: "demo-work", name: "Sam Office" });
  assert.deepEqual(await Promise.all([dir, copy, own].map(async (d) => { const a = await readAccount(d); return [a.login, a.name]; })), [["demo-work", "Sam Office"], ["demo-work", "Sam Office"], ["demo-own", "Sam Own"]]);
  assert.ok(!existsSync(path.join(dir, ".git", "worktrees", "second copy", "config.worktree")));

  const r = await setAccount(own, { login: "demo-shop", name: "Sam Shop", email: "sam.shop@example.com" });
  assert.deepEqual([r.now.login, r.now.name], ["demo-shop", "Sam Shop"]);
  assert.deepEqual([local(own, "credential.https://github.com.username", "--worktree"), local(own, "user.name", "--worktree")], ["demo-shop", "Sam Shop"]);
  assert.equal((await readAccount(dir)).login, "demo-work", "the other copies keep theirs");
  assert.equal(readFileSync(GLOBAL, "utf8"), general);
});

// ---------------------------------------------------------------- the line for Claude

test("a brief that names the account and not its repository: the dashboard is asked, and only when another account is used here", async () => {
  const { dir } = repo("backend", [origin("https://sam-private@github.com/demo-work/backend.git")]);
  let asked = 0;
  const note = (gitAccount, repository) => accountNote({ api: { get: async () => { asked++; return { project: { account: gitAccount, repository } }; } }, env, root: dir, projectId: "p_1", project: { gitAccount } });
  assert.match(await note("demo-work", "github.com/demo-work/backend"), /goes out as sam-private, but this project uses demo-work/);
  assert.equal(await note("demo-work", "github.com/demo-work/website"), "", "chosen for another repository");
  assert.equal(await note("demo-work", null), "", "and for one that nobody knows");
  assert.equal(asked, 3);
  assert.equal(await note("sam-private", "github.com/demo-work/backend"), "");
  assert.equal(await note(null, null), "");
  assert.equal(asked, 3);
});

test("the last answer stays when the next one does not come, and an older dashboard's 404 is an answer", async () => {
  const answer = (value) => askAccounts({ api: { get: async () => { if (value.status) throw value; return value; } }, env, projectId: "p_2" });
  const said = async () => { const k = knownAccounts(readState(env), "p_2"); return [k?.answered, chosenFor(k)?.account, chosenFor(k, "crm")?.account]; };
  await answer({ project: { account: "demo-work", repository: "https://github.com/demo-work/backend.git" }, apps: { crm: { account: "demo-shop", repository: null }, hr: { account: null }, odd: { account: "ghp_MADEUP0123456789" } } });
  assert.deepEqual(await said(), [true, "demo-work", "demo-shop"]);
  assert.deepEqual(knownAccounts(readState(env), "p_2").project, { account: "demo-work", repository: "github.com/demo-work/backend" });
  assert.deepEqual(knownAccounts(readState(env), "p_2").apps, { crm: { account: "demo-shop", repository: null }, hr: null, odd: null }, "what looks like a key is not kept");
  for (const status of [401, 403, 429, 500, 0]) await assert.rejects(answer({ status: status || -1 }));
  assert.deepEqual(await said(), [true, "demo-work", "demo-shop"]);
  await answer({ status: 404 });
  assert.deepEqual(await said(), [false, undefined, undefined]);
});
