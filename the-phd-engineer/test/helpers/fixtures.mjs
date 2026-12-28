/**
 * Test scaffolding: throw-away folders, a sandboxed environment, and a way to run the real CLI.
 *
 * >>> RULE: a test never touches the developer's real `~/.config/phd`, `~/.claude` or any real
 * repository. `sandbox()` builds an environment whose HOME, XDG_CONFIG_HOME and CLAUDE_CONFIG_DIR
 * all point into a temp dir, and every helper takes that env explicitly.
 *
 * >>> WHY fixtures are WRITTEN at test time instead of being checked in: on Node 18/20
 * `node --test test/` runs every `.js`/`.mjs` under `test/` as a test file, so a checked-in
 * `fixture/src/index.js` would be executed. Generated trees live in the OS temp dir instead.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CLI = path.join(PACKAGE_ROOT, "bin", "cli.mjs");

const made = [];
/** A fresh temp dir (real path — macOS's /tmp is a symlink, and git reports real paths). */
export function tempDir(prefix = "phd-test-") {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}
export function cleanup() {
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
}

/** `{ "a/b.txt": "text" }` → files under `root`. */
export function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

/**
 * An isolated machine: its own home, config dir and Claude Code dir.
 * @returns {{ root: string, home: string, env: NodeJS.ProcessEnv, configDir: string, claudeDir: string }}
 */
export function sandbox(extraEnv = {}) {
  const root = tempDir("phd-box-");
  const home = path.join(root, "home");
  const claudeDir = path.join(home, ".claude");
  const configDir = path.join(home, ".config", "phd");
  mkdirSync(claudeDir, { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"), APPDATA: path.join(home, ".config"),
    CLAUDE_CONFIG_DIR: claudeDir,
    NO_COLOR: "1",
    // git must not read the developer's identity or signing setup
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
    ...extraEnv,
  };
  return { root, home, env, configDir, claudeDir };
}

export function git(cwd, env, ...args) {
  return execFileSync("git", args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A repository with one commit on `main`. */
export function makeRepo(dir, env, files = { "README.md": "# fixture\n" }) {
  mkdirSync(dir, { recursive: true });
  git(dir, env, "init", "-q", "-b", "main");
  writeTree(dir, files);
  git(dir, env, "add", "-A");
  git(dir, env, "commit", "-q", "-m", "first commit");
  return dir;
}

/**
 * Run the real CLI as a child process.
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, ms: number }>}
 */
export function runCli(args, { env, cwd, input = null, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, ms: Date.now() - started }); });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

const TERMINAL = new URL("terminal.mjs", import.meta.url).href;
/**
 * Run the real CLI with a person at the terminal: each question gets the next of `answers` once it is asked. `null` is Ctrl+D, `"\x03"` Ctrl+C.
 * → like `runCli`, without the codes that move the cursor
 */
export function talkToCli(args, { env, cwd, answers = [], timeoutMs = 30_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...env, NODE_OPTIONS: `--import=${TERMINAL}` }, stdio: ["pipe", "pipe", "pipe"] });
    const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
    const left = [...answers];
    let stdout = "", stderr = "", heard = 0;
    child.stdout.on("data", (d) => {
      stdout += d;
      if (!/(: |\] )$/.test(plain(stdout.slice(heard))) || !left.length) return;
      heard = stdout.length;
      const answer = left.shift();
      if (answer !== null) child.stdin.write(`${answer}\n`);
      if (answer === null || !left.length) child.stdin.end();      // a pipe that stays open keeps the program from ending; a terminal does not
    });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout: plain(stdout), stderr: plain(stderr), unasked: left.length }); });
    child.stdin.on("error", () => {});
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll until `fn()` is truthy (a detached worker finishing, a file appearing). */
export async function until(fn, { timeoutMs = 8000, everyMs = 40 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(everyMs);
  }
}
