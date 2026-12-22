import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { agentUpdateAvailable, desktopInstall, repositoryInstall, terminalInstall } from "../src/lib/agentInstall";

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
    writeFileSync(path.join(agent, "cli.js"), '#!/usr/bin/env node\nconsole.log("test-agent", process.argv[2]);\n', { mode: 0o755 });
    const result = spawnSync("/bin/sh", ["-c", desktop ? desktopInstall : repositoryInstall], {
      cwd, encoding: "utf8", timeout: 30000,
      env: { NODE_ENV: "test", HOME: home, PATH: process.env.PATH, npm_config_offline: "true", npm_config_cache: path.join(home, ".npm") },
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    assert.match(result.stdout, /test-agent --version/);
  }
});

test("the terminal download command never interpolates shell expressions or insecure hosts", () => {
  for (const url of ["http://example.org", "https://test;id", "https://test/path", "https://test$(id)", "http://localhost:3000'"]) {
    assert.equal(terminalInstall(url, "safe"), null);
  }
  assert.equal(terminalInstall("https://example.org", "test'"), null);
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
