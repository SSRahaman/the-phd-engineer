import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  clean-mac.sh (the repository root): removes what this project put on a Mac, and nothing else.

  The REAL script runs here, copied into a sandbox that looks like this repository, with a sandboxed
  home folder, temporary folder and "/" (PHD_MACMINI_ROOT, the Mac mini kit's own convention). The
  programs it hands work to are stubs that write down how they were called:
    node     `bin/cli.mjs logout` / `setup --remove` (a `node -e` check runs the real node)
    npm      `ls -g` says the-phd-engineer is installed; `uninstall -g` is written down
    setup.sh the Mac mini kit's uninstall

  >>> WHY a sandbox and not this Mac: the script deletes. Nothing here may reach the real home
  folder, the real temporary folder or the real /tmp — every path it can see is inside SANDBOX.
*/

const SCRIPT = path.resolve(import.meta.dirname, "../../clean-mac.sh");
const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "phd-cleanmac-")));
after(() => fs.rmSync(SANDBOX, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;

interface World {
  repo: string; dash: string; agent: string; home: string; tmp: string; root: string; calls: string;
  env: NodeJS.ProcessEnv;
}

let n = 0;
function world(): World {
  const base = path.join(SANDBOX, `w${++n}`);
  const repo = path.join(base, "repo"), dash = path.join(repo, "the-phd-engineer-project-dashboard"), agent = path.join(repo, "the-phd-engineer");
  const home = path.join(base, "home"), tmp = path.join(base, "T"), root = path.join(base, "root"), stubs = path.join(base, "stubs");
  const calls = path.join(base, "calls.log");
  const put = (p: string, body = "x") => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };

  // the repository: source, its .gitignore files, and what npm, a build, the tests and the owner made
  fs.mkdirSync(repo, { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(repo, "clean-mac.sh"));
  put(path.join(dash, ".gitignore"), fs.readFileSync(path.resolve(import.meta.dirname, "../.gitignore"), "utf8"));
  put(path.join(agent, ".gitignore"), fs.readFileSync(path.resolve(import.meta.dirname, "../../the-phd-engineer/.gitignore"), "utf8"));
  put(path.join(dash, "src/app.ts"), "export {};\n");
  put(path.join(agent, "bin/cli.mjs"), "// the agent\n");
  put(path.join(dash, "node_modules/pkg/index.js"), "x".repeat(64 * 1024));
  put(path.join(dash, ".next/server/page.js"));
  put(path.join(dash, ".next-verify/out.js"));
  put(path.join(dash, "tsconfig.tsbuildinfo"));
  put(path.join(dash, "next-env.d.ts"));
  put(path.join(dash, "firestore-debug.log"));
  put(path.join(agent, "node_modules/x/index.js"));
  put(path.join(dash, "data/store.sqlite"), "the owner's local data");
  put(path.join(dash, "phd.config.json"), "{}");
  put(path.join(dash, ".env.local"), "PHD_SECRET=local\n");
  put(path.join(dash, "out/tracked.txt"), "a file someone added with git add -f");
  // the owner's own skills at the root: ignored by git (the root .gitignore), and never this script's to delete
  put(path.join(repo, ".gitignore"), fs.readFileSync(path.resolve(import.meta.dirname, "../../.gitignore"), "utf8"));
  put(path.join(repo, "skills/my-skill/SKILL.md"), "# the owner's skill\n");
  // the Mac mini kit's uninstall, as a stub that writes down its arguments
  put(path.join(dash, "deploy/macmini/setup.sh"), `printf 'setup.sh %s\\n' "$*" >> '${calls}'\n`);
  if (hasGit) {
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd: repo, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    git("init", "-q");
    git("add", "clean-mac.sh", "the-phd-engineer-project-dashboard/.gitignore", "the-phd-engineer/.gitignore", "the-phd-engineer-project-dashboard/src/app.ts",
      "the-phd-engineer/bin/cli.mjs", "the-phd-engineer-project-dashboard/deploy/macmini/setup.sh");
    git("add", "-f", "the-phd-engineer-project-dashboard/out/tracked.txt");
    git("commit", "-q", "-m", "sandbox");
  }

  // the home folder: phd's own folder and its Claude Code setup, your skills, shared caches
  put(path.join(home, ".config/phd/config.json"), JSON.stringify({ url: "http://127.0.0.1:9", token: "phd_dev_example" }));
  put(path.join(home, ".config/phd/cache/imports-1.json"), "{}");
  put(path.join(home, ".claude/settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "node cli.mjs hook Stop --phd-managed" }] }] } }));
  put(path.join(home, ".claude.json"), JSON.stringify({ projects: { [repo]: {} }, mcpServers: { phd: { command: "phd" } } }));
  put(path.join(home, ".claude/skills/the-phd-engineer/SKILL.md"), "# your skill\n");
  put(path.join(home, "Library/Logs/PhDEngineer/setup-1.log"));
  put(path.join(home, ".cache/firebase/emulators/cloud-firestore-emulator.jar"));
  put(path.join(home, ".npm/_npx/abc123/package.json"), JSON.stringify({ dependencies: { "firebase-tools": "^14" } }));
  put(path.join(home, ".npm/_npx/def456/package.json"), JSON.stringify({ dependencies: { "create-next-app": "^16" } }));
  put(path.join(home, ".npm/_cacache/index"));

  // the temporary folders: what tests left, and someone else's
  put(path.join(tmp, "phd-self-cfg-AAAAAA/store.sqlite"));
  put(path.join(tmp, "phd-host-BBBBBB/x"));
  put(path.join(tmp, "someone-else/x"));
  put(path.join(root, "tmp/phd-setup.CCCCCC/x"));
  put(path.join(root, "opt/phd/data/x"), "the kit's data");

  // stubs
  const realNode = process.execPath;
  put(path.join(stubs, "node"), `#!/bin/bash
if [ "$1" = "-e" ]; then exec '${realNode}' "$@"; fi
if [ -f '${home}/.config/phd/config.json' ]; then signed=with-config; else signed=without-config; fi
printf 'node %s (%s)\\n' "$*" "$signed" >> '${calls}'
`);
  put(path.join(stubs, "npm"), `#!/bin/bash
case "$1 $2" in
  "ls -g") printf '%s\\n' '${base}/global/lib/node_modules/the-phd-engineer' ;;
  "uninstall -g") printf 'npm %s\\n' "$*" >> '${calls}' ;;
esac
`);
  for (const s of ["node", "npm"]) fs.chmodSync(path.join(stubs, s), 0o755);

  // Built from nothing, never from process.env: the real HOME or TMPDIR must not reach the script.
  const env: NodeJS.ProcessEnv = {
    PATH: `${stubs}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home, TMPDIR: tmp, PHD_MACMINI_ROOT: root, LANG: "C", NODE_ENV: "test",
  };
  return { repo, dash, agent, home, tmp, root, calls, env };
}

const run = (w: World, ...args: string[]) => {
  const r = spawnSync("bash", [path.join(w.repo, "clean-mac.sh"), ...args], { cwd: w.repo, env: w.env, encoding: "utf8", input: "" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const exists = (p: string) => fs.existsSync(p);
const calls = (w: World) => (exists(w.calls) ? fs.readFileSync(w.calls, "utf8").trim().split("\n") : []);

test("--dry-run lists every group with its size and deletes nothing", () => {
  const w = world();
  const r = run(w, "--dry-run");
  assert.equal(r.code, 0, r.out);
  for (const said of [/Built and downloaded/, /the-phd-engineer-project-dashboard\/node_modules/, /2 folder\(s\) named phd-\* in .*\/T\b/,
    /Your local data and settings/, /the-phd-engineer-project-dashboard\/data/, /\.env\.local/, /phd logout/, /phd setup --remove/,
    /npm uninstall -g the-phd-engineer/, /The Mac mini kit is installed/, /Total: /, /your skills/, /Dry run: nothing was deleted/]) {
    assert.match(r.out, said);
  }
  for (const p of [path.join(w.dash, "node_modules"), path.join(w.dash, "data/store.sqlite"), path.join(w.home, ".config/phd"), path.join(w.tmp, "phd-host-BBBBBB")]) {
    assert.ok(exists(p), `${p} is still there`);
  }
  assert.deepEqual(calls(w), [], "no program was asked to change anything");
});

test("without a terminal and without --yes it asks nobody and deletes nothing", () => {
  const w = world();
  const r = run(w);
  assert.equal(r.code, 1);
  assert.match(r.out, /no terminal to ask in/);
  assert.ok(exists(path.join(w.dash, "node_modules")));
  assert.deepEqual(calls(w), []);
});

test("--keep-data --yes frees only what can be made again; data, settings, sign-in, the kit and the phd command stay", () => {
  const w = world();
  const r = run(w, "--keep-data", "--yes");
  assert.equal(r.code, 0, r.out);
  for (const gone of ["node_modules", ".next", ".next-verify", "tsconfig.tsbuildinfo", "next-env.d.ts", "firestore-debug.log"]) {
    assert.ok(!exists(path.join(w.dash, gone)), `${gone} was deleted`);
  }
  assert.ok(!exists(path.join(w.agent, "node_modules")));
  assert.ok(!exists(path.join(w.tmp, "phd-self-cfg-AAAAAA")) && !exists(path.join(w.tmp, "phd-host-BBBBBB")));
  assert.ok(!exists(path.join(w.root, "tmp/phd-setup.CCCCCC")), "a phd-* folder in /tmp goes too");
  assert.ok(!exists(path.join(w.home, "Library/Logs/PhDEngineer")));
  for (const kept of [path.join(w.dash, "data/store.sqlite"), path.join(w.dash, "phd.config.json"), path.join(w.dash, ".env.local"),
    path.join(w.home, ".config/phd/config.json"), path.join(w.root, "opt/phd/data/x"), path.join(w.tmp, "someone-else/x"),
    path.join(w.dash, "src/app.ts"), path.join(w.home, ".claude/skills/the-phd-engineer/SKILL.md")]) {
    assert.ok(exists(kept), `${kept} is kept`);
  }
  assert.deepEqual(calls(w), [], "phd, npm and the kit were left alone");
  assert.match(r.out, /Done: .* freed/);
});

test("--yes removes everything of this project: phd signs out first, then its setup, the command, its folder, the kit, the data", () => {
  const w = world();
  const r = run(w, "--yes");
  assert.equal(r.code, 0, r.out);
  const log = calls(w);
  assert.ok(log.some((l) => /^node .*\/the-phd-engineer\/bin\/cli\.mjs logout \(with-config\)$/.test(l)), `logout ran while the token was still there: ${log.join(" | ")}`);
  assert.ok(log.some((l) => /bin\/cli\.mjs setup --remove/.test(l)), "phd setup --remove ran");
  assert.ok(log.includes("npm uninstall -g the-phd-engineer"));
  assert.ok(log.includes("setup.sh uninstall --purge-data"), "the kit uninstalled itself, with its own prompts");
  for (const gone of [path.join(w.dash, "data"), path.join(w.dash, "phd.config.json"), path.join(w.dash, ".env.local"), path.join(w.home, ".config/phd"),
    path.join(w.dash, "node_modules"), path.join(w.tmp, "phd-host-BBBBBB")]) {
    assert.ok(!exists(gone), `${gone} was deleted`);
  }
  for (const kept of [path.join(w.dash, "src/app.ts"), path.join(w.agent, "bin/cli.mjs"), path.join(w.home, ".claude/skills/the-phd-engineer/SKILL.md"),
    path.join(w.repo, "skills/my-skill/SKILL.md"),
    path.join(w.home, ".cache/firebase/emulators/cloud-firestore-emulator.jar"), path.join(w.home, ".npm/_npx/abc123"), path.join(w.home, ".npm/_cacache/index"),
    path.join(w.tmp, "someone-else/x")]) {
    assert.ok(exists(kept), `${kept} is kept`);
  }
  assert.match(r.out, /phd link/, "the repositories linked with phd link are left for the owner, and said so");
});

test("a file git tracks is never deleted, even inside a folder git ignores", { skip: !hasGit && "git is not installed" }, () => {
  const w = world();
  const r = run(w, "--yes", "--keep-data");
  assert.equal(r.code, 0, r.out);
  assert.ok(exists(path.join(w.dash, "out/tracked.txt")), "out/ holds a tracked file, so it stays");
  assert.match(r.out, /out \(git keeps a file in it, or does not ignore it\)/);
});

test("--include-shared also removes the Firestore emulator and npx's firebase-tools, and only those", () => {
  const w = world();
  const r = run(w, "--include-shared", "--keep-data", "--yes");
  assert.equal(r.code, 0, r.out);
  assert.ok(!exists(path.join(w.home, ".cache/firebase/emulators")));
  assert.ok(!exists(path.join(w.home, ".npm/_npx/abc123")));
  assert.ok(exists(path.join(w.home, ".npm/_npx/def456/package.json")), "another tool's npx copy stays");
  assert.ok(exists(path.join(w.home, ".npm/_cacache/index")), "npm's cache stays");
});

test("nothing is deleted while a program runs from the repository", async () => {
  const w = world();
  const busy = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", path.join(w.dash, "node_modules/.bin/next")], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const r = run(w, "--yes");
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /these programs use this folder/);
    assert.match(r.out, new RegExp(String(busy.pid)));
    assert.ok(exists(path.join(w.dash, "node_modules")));
    assert.deepEqual(calls(w), []);
  } finally {
    busy.kill();
  }
});

test("a machine with nothing of this project says so and exits 0", () => {
  const w = world();
  for (const p of [w.home, w.tmp, w.root]) fs.rmSync(p, { recursive: true, force: true });
  for (const p of ["node_modules", ".next", ".next-verify", "tsconfig.tsbuildinfo", "next-env.d.ts", "firestore-debug.log", "data", "phd.config.json", ".env.local", "out"]) {
    fs.rmSync(path.join(w.dash, p), { recursive: true, force: true });
  }
  fs.rmSync(path.join(w.agent, "node_modules"), { recursive: true, force: true });
  fs.mkdirSync(w.home, { recursive: true });
  fs.mkdirSync(w.tmp, { recursive: true });
  fs.writeFileSync(path.join(path.dirname(w.repo), "stubs/npm"), "#!/bin/bash\nexit 0\n");   // npm knows no global phd here
  const r = run(w);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Nothing of The PhD Engineer is on this Mac/);
});
