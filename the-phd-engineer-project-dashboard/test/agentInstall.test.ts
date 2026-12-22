import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { agentUpdateAvailable, desktopInstall, repositoryInstall, skillInstall, terminalInstall } from "../src/lib/agentInstall";

// Run the exact commands shown by Connect against a tiny local package. Use an
// isolated npm prefix and no network, even when the developer already has phd.
test("Connect installs the private agent from a different working directory or a custom clone", {
  skip: process.platform === "win32",
}, (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "phd connect "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const desktop of [true, false]) {
    const home = path.join(root, desktop ? "default" : "custom");
    const repo = path.join(home, desktop ? "Desktop" : "source code", "the-phd-engineer");
    const agent = path.join(repo, "the-phd-engineer");
    const cwd = desktop ? path.join(home, "unrelated folder") : repo;
    mkdirSync(agent, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(path.join(agent, "package.json"), JSON.stringify({
      name: "the-phd-engineer", version: "0.0.1", private: true, bin: { phd: "cli.js" },
      scripts: { postinstall: "exit 1" },
    }));
    writeFileSync(path.join(agent, "cli.js"), '#!/usr/bin/env node\nconsole.log("test-agent", ...process.argv.slice(2));\n', { mode: 0o755 });
    const result = spawnSync("/bin/sh", ["-c", desktop ? desktopInstall : repositoryInstall], {
      cwd, encoding: "utf8", timeout: 30000,
      env: { NODE_ENV: "test", HOME: home, PATH: process.env.PATH, npm_config_offline: "true", npm_config_cache: path.join(home, ".npm") },
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    assert.match(result.stdout, /test-agent --version\ntest-agent setup --update\n$/, "the version, then the skill copy is refreshed");
  }
});

test("Connect's skill-only command puts the skill where Claude Code loads it, and never writes through a link", {
  skip: process.platform === "win32",
}, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "phd skill "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // the layout and the fixed date of an npm archive
  const pkg = path.join(root, "package");
  const plugin = [".claude-plugin/plugin.json", ".mcp.json", "hooks/hooks.json"];
  for (const file of ["SKILL.md", "references/a.md", "lib/hooks/keep.mjs", ...plugin]) {
    mkdirSync(path.dirname(path.join(pkg, file)), { recursive: true });
    writeFileSync(path.join(pkg, file), "new");
    utimesSync(path.join(pkg, file), 499162500, 499162500);
  }
  assert.equal(spawnSync("tar", ["-czf", path.join(root, "agent.tgz"), "-C", root, "package"]).status, 0);
  const tickets: unknown[] = [];
  const server = createServer((req, res) => { tickets.push(req.headers["x-phd-download"]); res.end(readFileSync(path.join(root, "agent.tgz"))); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const cmd = skillInstall(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "ticket")!;
  const run = (home: string, extra = {}) => new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn("/bin/sh", ["-c", cmd], { cwd: root, env: { NODE_ENV: "test", HOME: home, PATH: process.env.PATH, ...extra } });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => { out += d; });
    child.on("close", (code) => done({ code, out }));
  });

  const home = path.join(root, "home");
  const skill = path.join(home, ".claude", "skills", "the-phd-engineer");
  mkdirSync(skill, { recursive: true });
  writeFileSync(path.join(skill, "SKILL.md"), "old");
  writeFileSync(path.join(skill, "my-notes.md"), "mine");
  const first = await run(home);
  assert.equal(first.code, 0, first.out);
  assert.ok(first.out.includes(`Skill installed in ${skill}. Restart Claude Code.`));
  assert.deepEqual(tickets, ["ticket"]);
  assert.equal(readFileSync(path.join(skill, "SKILL.md"), "utf8"), "new");
  assert.equal(readFileSync(path.join(skill, "references/a.md"), "utf8"), "new");
  assert.equal(readFileSync(path.join(skill, "my-notes.md"), "utf8"), "mine");
  // with these, Claude Code loads the folder as a plugin and its hooks send sessions to the dashboard
  for (const file of plugin) assert.ok(!existsSync(path.join(skill, file)), `${file} turns the skill into the agent`);
  assert.ok(existsSync(path.join(skill, "lib/hooks/keep.mjs")), "only the top-level folder is left out");
  assert.ok(statSync(path.join(skill, "SKILL.md")).mtimeMs > 1e12, "today's date, so a later setup does not skip a changed file");

  const elsewhere = path.join(root, "claude config");
  assert.equal((await run(home, { CLAUDE_CONFIG_DIR: elsewhere })).code, 0);
  assert.ok(existsSync(path.join(elsewhere, "skills", "the-phd-engineer", "SKILL.md")), "Claude Code's own folder setting is followed");

  const linked = path.join(root, "linked"), own = path.join(root, "own");
  mkdirSync(path.join(linked, ".claude", "skills"), { recursive: true });
  mkdirSync(own);
  symlinkSync(own, path.join(linked, ".claude", "skills", "the-phd-engineer"));
  const refused = await run(linked);
  assert.notEqual(refused.code, 0);
  assert.match(refused.out, /is a link\. Update the folder it leads to\./);
  assert.ok(!existsSync(path.join(own, "SKILL.md")));
});

test("the terminal download command never interpolates shell expressions or insecure hosts", () => {
  for (const url of ["http://example.org", "https://test;id", "https://test/path", "https://test$(id)", "http://localhost:3000'"]) {
    assert.equal(terminalInstall(url, "safe"), null);
    assert.equal(skillInstall(url, "safe"), null);
  }
  assert.equal(terminalInstall("https://example.org", "test'"), null);
  assert.equal(skillInstall("https://example.org", "test'"), null);
  const cmd = terminalInstall("https://example.org", "ticket")!;
  assert.match(cmd, /X-PhD-Download: ticket/);
  assert.ok(cmd.includes("https://example.org/api/auth/agent-download"));
  assert.ok(cmd.includes("--ignore-scripts"));
  assert.ok(!cmd.includes("sudo"));
  assert.ok(terminalInstall("http://127.0.0.1:4444", "ticket"));
});

test("agent archive requires an unexpired download ticket and refuses a corrupted one", async () => {
  process.env.PHD_SECRET = "standalone-download-test";
  const { downloadTicket, validDownloadTicket } = await import("../src/lib/agentDownload");
  const { GET } = await import("../src/app/api/auth/agent-download/route");
  const now = Date.now();
  const t = downloadTicket(now);
  assert.equal(validDownloadTicket(t, now), true);
  assert.equal(validDownloadTicket(t, now + 900000), false);
  for (const bad of ["", "invalid", t + "a", t.replace(/^./, "0"), downloadTicket(now - 910000)]) {
    assert.equal((await GET(new Request("https://example.org/api/auth/agent-download", { headers: { "X-PhD-Download": bad } }))).status, 401);
  }
});

test("agent updates compare stable versions numerically and never offer a downgrade", () => {
  assert.ok(agentUpdateAvailable("0.3.9", "0.3.10"));
  assert.ok(agentUpdateAvailable("0.3.10", "0.4.0"));
  for (const installed of [null, "unknown", "0.3.2", "0.4.0", "0.3.2-beta.1"]) {
    assert.equal(agentUpdateAvailable(installed, "0.3.2"), false);
  }
  assert.equal(agentUpdateAvailable("0.3.1", null), false);
});

test("only advertise the version of the actual Connect download", async t => {
  const { readPackageVersion } = await import("../src/lib/agentDownload");
  const root = mkdtempSync(path.join(tmpdir(), "phd-package-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "agent.tgz");
  writeFileSync(file, "agent");
  assert.equal(await readPackageVersion(file), null);
  const sha256 = createHash("sha256").update("agent").digest("hex");
  writeFileSync(file + ".json", JSON.stringify({ version: "0.3.2", sha256 }));
  assert.equal(await readPackageVersion(file), "0.3.2");
  writeFileSync(file, "different");
  assert.equal(await readPackageVersion(file), null);
});
