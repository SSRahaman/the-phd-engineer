import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  clean-mac.sh (the repository root): removes what this project put on a Mac, and nothing else.

  The REAL script runs here, copied into a sandbox that looks like this repository, with a sandboxed
  home folder, temporary folder and "/" (PHD_MACMINI_ROOT, the Mac mini kit's own convention). The
  programs it hands work to are stubs that write down how they were called:
    node     `bin/cli.mjs logout` / `setup --remove` (a `node -e` check runs the real node)
    npm      `ls -g` says the-phd-engineer is installed; every other call is written down
    brew     written down: the script must never call it
    setup.sh the Mac mini kit's uninstall; with --save-backup-to DIR it makes DIR/<time>-macmini, as
             the real kit does (its own tests cover the real backup)
  The dashboard's data folder holds a REAL SQLite database made with /usr/bin/sqlite3, whose last
  write is still in the -wal file, so the backup is checked on the case a plain copy gets wrong.

  >>> WHY a sandbox and not this Mac: the script deletes. Nothing here may reach the real home
  folder, the real temporary folder or the real /tmp — every path it can see is inside SANDBOX,
  and the default backup folder is the SANDBOX home's PhDEngineer-backups.
*/

const SCRIPT = path.resolve(import.meta.dirname, "../../clean-mac.sh");
const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "phd-cleanmac-")));
after(() => fs.rmSync(SANDBOX, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;
const SQLITE3 = "/usr/bin/sqlite3";
const hasSqlite = fs.existsSync(SQLITE3) && spawnSync(SQLITE3, ["-version"]).status === 0;
const noSqlite = !hasSqlite && "/usr/bin/sqlite3 is not on this machine (macOS ships it): the backup cannot be checked here";
const sql = (file: string, script: string) => {
  const r = spawnSync(SQLITE3, ["-batch", "-init", "/dev/null", file], { input: script, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

interface World {
  repo: string; dash: string; agent: string; home: string; tmp: string; root: string; calls: string; stubs: string;
  backups: string; env: NodeJS.ProcessEnv;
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
  // the local dashboard's data folder: its database (a real one, below), its files and its key
  put(path.join(dash, "data/objects/p1/report.md"), "# the owner's uploaded file\n");
  put(path.join(dash, "data/objects/p1/.tmp-upload-1"), "an upload that never finished");
  put(path.join(dash, "data/forge.key"), "0".repeat(64));
  put(path.join(dash, "phd.config.json"), "{}");
  put(path.join(dash, ".env.local"), "PHD_SECRET=local\n");
  put(path.join(dash, "out/tracked.txt"), "a file someone added with git add -f");
  // the owner's own skills at the root: ignored by git (the root .gitignore), and never this script's to delete
  put(path.join(repo, ".gitignore"), fs.readFileSync(path.resolve(import.meta.dirname, "../../.gitignore"), "utf8"));
  put(path.join(repo, "skills/my-skill/SKILL.md"), "# the owner's skill\n");
  // the Mac mini kit's uninstall, as a stub that writes down its arguments, and makes the folder the real
  // kit makes in --save-backup-to DIR (KIT_FAIL=1: it stops, as the real one does when its backup fails)
  put(path.join(dash, "deploy/macmini/setup.sh"), `printf 'setup.sh %s\\n' "$*" >> '${calls}'
[ -z "\${KIT_FAIL:-}" ] || { echo "Stopped: the kit's final backup failed" >&2; exit 1; }
while [ $# -gt 0 ]; do
  if [ "$1" = --save-backup-to ]; then mkdir -p "$2/20261220T000000Z-macmini" && echo "the kit's backup" > "$2/20261220T000000Z-macmini/phd-store.sqlite"; fi
  shift
done
`);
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
  *) printf 'npm %s\\n' "$*" >> '${calls}' ;;
esac
`);
  put(path.join(stubs, "brew"), `#!/bin/bash\nprintf 'brew %s\\n' "$*" >> '${calls}'\n`);
  // Isolate global setup detection from other clones. Still inspect real processes in this fixture.
  put(path.join(stubs, "pgrep"), `#!/bin/bash
case "$*" in *deploy/macmini/setup*) [ -f '${base}/setup-running' ] && echo 987654 ;; *) exec /usr/bin/pgrep "$@" ;; esac
`);
  for (const s of ["node", "npm", "brew", "pgrep"]) fs.chmodSync(path.join(stubs, s), 0o755);

  // The database: a real SQLite file in WAL mode whose LAST write is still in the -wal file (no
  // checkpoint on close), the case where copying the main file alone would lose it.
  if (hasSqlite) {
    const db = path.join(dash, "data/phd-store.sqlite");
    sql(db, "PRAGMA journal_mode=WAL;\nCREATE TABLE r_projects(id TEXT PRIMARY KEY, data TEXT);\nINSERT INTO r_projects VALUES ('p1', '{\"name\":\"first\"}');\n");
    sql(db, ".dbconfig no_ckpt_on_close on\nINSERT INTO r_projects VALUES ('p2', '{\"name\":\"only in the wal\"}');\n");
    assert.ok(fs.statSync(`${db}-wal`).size > 0, "the last write is still in the -wal file");
  } else {
    put(path.join(dash, "data/phd-store.sqlite"), "no sqlite3 here: a stand-in");
  }

  // Built from nothing, never from process.env: the real HOME or TMPDIR must not reach the script.
  const env: NodeJS.ProcessEnv = {
    PATH: `${stubs}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home, TMPDIR: tmp, PHD_MACMINI_ROOT: root, LANG: "C", NODE_ENV: "test",
  };
  return { repo, dash, agent, home, tmp, root, calls, stubs, backups: path.join(home, "PhDEngineer-backups"), env };
}
// The folders the script made in a backup folder, by kind.
const backupsIn = (dir: string, kind = "") => (exists(dir) ? fs.readdirSync(dir).filter((d) => d.endsWith(kind)).sort() : []);

const run = (w: World, ...args: string[]) => {
  const r = spawnSync("bash", [path.join(w.repo, "clean-mac.sh"), ...args], { cwd: w.repo, env: w.env, encoding: "utf8", input: "" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const exists = (p: string) => fs.existsSync(p);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  for (const p of [path.join(w.dash, "node_modules"), path.join(w.dash, "data/phd-store.sqlite"), path.join(w.home, ".config/phd"), path.join(w.tmp, "phd-host-BBBBBB")]) {
    assert.ok(exists(p), `${p} is still there`);
  }
  assert.deepEqual(calls(w), [], "no program was asked to change anything");
});

test("--dry-run says where the backup would go and what it would hold, and writes no backup folder", () => {
  const w = world();
  const r = run(w, "--dry-run");
  assert.equal(r.code, 0, r.out);
  const where = esc(w.backups);
  for (const said of [new RegExp(`Backed up first, before anything is deleted, into ${where}`), /\d{8}T\d{6}Z-dashboard-data\//,
    /phd-store\.sqlite: sqlite3's own copy/, /files\.tar\.gz: .*objects/, /SHA256SUMS/, /-macmini\/: the Mac mini kit's own last backup/,
    new RegExp(`setup\\.sh uninstall --purge-data --save-backup-to ${where}`), /not copied: .*\.env\.local/, /not copied: phd's sign-in/,
    /no backup was written/]) {
    assert.match(r.out, said);
  }
  assert.ok(!exists(w.backups), "no backup folder was made");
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
  assert.ok(!exists(w.backups), "--keep-data deletes no data, so it makes no backup");
  for (const kept of [path.join(w.dash, "data/phd-store.sqlite"), path.join(w.dash, "phd.config.json"), path.join(w.dash, ".env.local"),
    path.join(w.home, ".config/phd/config.json"), path.join(w.root, "opt/phd/data/x"), path.join(w.tmp, "someone-else/x"),
    path.join(w.dash, "src/app.ts"), path.join(w.home, ".claude/skills/the-phd-engineer/SKILL.md")]) {
    assert.ok(exists(kept), `${kept} is kept`);
  }
  assert.deepEqual(calls(w), [], "phd, npm and the kit were left alone");
  assert.match(r.out, /Done: .* freed/);
});

test("--yes removes everything of this project: phd signs out first, then the kit, its setup, the command, its folder, the data", { skip: noSqlite }, () => {
  const w = world();
  const r = run(w, "--yes");
  assert.equal(r.code, 0, r.out);
  const log = calls(w);
  assert.ok(log.some((l) => /^node .*\/the-phd-engineer\/bin\/cli\.mjs logout \(with-config\)$/.test(l)), `logout ran while the token was still there: ${log.join(" | ")}`);
  assert.ok(log.some((l) => /bin\/cli\.mjs setup --remove/.test(l)), "phd setup --remove ran");
  assert.ok(log.includes("npm uninstall -g the-phd-engineer"));
  assert.ok(log.includes(`setup.sh uninstall --purge-data --save-backup-to ${w.backups}`), `the kit uninstalled itself, its own backup into the backup folder: ${log.join(" | ")}`);
  assert.ok(log.findIndex((l) => / logout /.test(l)) < log.findIndex((l) => l.startsWith("setup.sh")), "signed out while the kit's dashboard still answered");
  for (const gone of [path.join(w.dash, "data"), path.join(w.dash, "phd.config.json"), path.join(w.dash, ".env.local"), path.join(w.home, ".config/phd"),
    path.join(w.dash, "node_modules"), path.join(w.tmp, "phd-host-BBBBBB")]) {
    assert.ok(!exists(gone), `${gone} was deleted`);
  }
  for (const kept of [path.join(w.dash, "src/app.ts"), path.join(w.agent, "bin/cli.mjs"), path.join(w.home, ".claude/skills/the-phd-engineer/SKILL.md"),
    path.join(w.repo, "skills/my-skill/SKILL.md"),
    path.join(w.home, ".cache/firebase/emulators/cloud-firestore-emulator.jar"), path.join(w.home, ".npm/_npx/abc123"), path.join(w.home, ".npm/_cacache/index"),
    path.join(w.tmp, "someone-else/x"), path.join(w.stubs, "node"), path.join(w.stubs, "npm"), path.join(w.stubs, "brew")]) {
    assert.ok(exists(kept), `${kept} is kept`);
  }
  assert.match(r.out, /phd link/, "the repositories linked with phd link are left for the owner, and said so");
  // only what this project added: no brew at all, and npm changes nothing but the phd command
  assert.deepEqual(log.filter((l) => l.startsWith("brew")), [], "brew was never called");
  assert.deepEqual(log.filter((l) => l.startsWith("npm")), ["npm uninstall -g the-phd-engineer"], "the only npm change is the phd command");
  assert.match(r.out, new RegExp(`Node\\.js v[0-9.]+ at ${esc(w.stubs)}/node, and its npm \\(yours: never removed, never changed\\)`));
  assert.match(r.out, /Homebrew \(.*\/brew\) and every program it installed \(yours: never removed, never changed; this script never runs brew\)/);
  // both backups are listed at the end, and kept
  assert.deepEqual(backupsIn(w.backups, "-macmini"), ["20261220T000000Z-macmini"]);
  assert.equal(backupsIn(w.backups, "-dashboard-data").length, 1);
  assert.match(r.out, /Your backups \(kept: this script never deletes them\)[\s\S]*-dashboard-data[\s\S]*20261220T000000Z-macmini/);
});

test("the data folder is backed up before it is deleted: the database (with its last write), the files, SHA256SUMS, private modes", { skip: noSqlite }, () => {
  const w = world();
  const before = sql(path.join(w.dash, "data/phd-store.sqlite"), ".mode list\nSELECT id, data FROM r_projects ORDER BY id;");
  assert.match(before, /only in the wal/);
  const r = run(w, "--yes");
  assert.equal(r.code, 0, r.out);
  assert.ok(!exists(path.join(w.dash, "data")), "the data folder was deleted, after the backup");
  assert.ok(w.backups.startsWith(w.home), "the default backup folder is in the sandbox's home, never the real one");
  const [name, ...more] = backupsIn(w.backups, "-dashboard-data");
  assert.equal(more.length, 0);
  assert.match(name, /^\d{8}T\d{6}Z-dashboard-data$/);
  assert.deepEqual(backupsIn(w.backups, ".partial"), [], "no unfinished folder is left");
  const b = path.join(w.backups, name);
  assert.deepEqual(fs.readdirSync(b).sort(), ["SHA256SUMS", "files.tar.gz", "phd-store.sqlite"], "one file per database, no -wal beside it");
  // private: the folders 700, the files 600
  for (const d of [w.backups, b]) assert.equal(fs.statSync(d).mode & 0o777, 0o700, `${d} is 700`);
  for (const f of fs.readdirSync(b)) assert.equal(fs.statSync(path.join(b, f)).mode & 0o777, 0o600, `${f} is 600`);
  // the fingerprints hold
  const sums = spawnSync("shasum", ["-a", "256", "-c", "SHA256SUMS"], { cwd: b, encoding: "utf8" });
  assert.equal(sums.status, 0, sums.stdout + sums.stderr);
  assert.match(sums.stdout, /phd-store\.sqlite: OK/);
  assert.match(sums.stdout, /files\.tar\.gz: OK/);
  // restored, the database holds what it held, the write that was still in the -wal file too
  const restored = path.join(path.dirname(w.repo), "restored");
  fs.mkdirSync(restored);
  fs.copyFileSync(path.join(b, "phd-store.sqlite"), path.join(restored, "phd-store.sqlite"));
  assert.equal(sql(path.join(restored, "phd-store.sqlite"), ".mode list\nSELECT id, data FROM r_projects ORDER BY id;"), before);
  assert.equal(sql(path.join(restored, "phd-store.sqlite"), "PRAGMA integrity_check;"), "ok");
  // the files: everything else in the folder, but not the database again, nor an unfinished upload
  const tar = spawnSync("tar", ["-xzf", path.join(b, "files.tar.gz"), "-C", restored], { encoding: "utf8" });
  assert.equal(tar.status, 0, tar.stderr);
  assert.equal(fs.readFileSync(path.join(restored, "objects/p1/report.md"), "utf8"), "# the owner's uploaded file\n");
  assert.equal(fs.readFileSync(path.join(restored, "forge.key"), "utf8"), "0".repeat(64));
  const listed = spawnSync("tar", ["-tzf", path.join(b, "files.tar.gz")], { encoding: "utf8" }).stdout;
  assert.doesNotMatch(listed, /phd-store\.sqlite|\.tmp-upload|\._/);
  // never the phd sign-in, which holds a token
  assert.equal(spawnSync("grep", ["-r", "-l", "phd_dev_example", w.backups], { encoding: "utf8" }).stdout, "", "the token is in no backup");
  assert.match(r.out, new RegExp(`backed up the data folder: ${esc(b)}`));
});

test("the guide's way back puts that backup where the app reads it, and never over other data", { skip: noSqlite }, () => {
  const guide = fs.readFileSync(path.resolve(import.meta.dirname, "../../GUIDE.md"), "utf8");
  const block = guide.match(/^```sh\n(B=~\/PhDEngineer-backups\/DATE-dashboard-data[^]*?)^```$/m)?.[1];
  assert.ok(block, "the guide gives the command");
  const w = world(), data = path.join(w.dash, "data"), file = path.join(data, "phd-store.sqlite"), rows = ".mode list\nSELECT id, data FROM r_projects ORDER BY id;";
  const before = sql(file, rows);
  assert.equal(run(w, "--yes").code, 0);
  const [name] = backupsIn(w.backups, "-dashboard-data");
  // The Mac's own Terminal runs zsh. The bash of macOS is an old one.
  for (const shell of ["/bin/zsh", "/bin/bash"].filter(exists)) {
    const back = (): SpawnSyncReturns<string> => spawnSync(shell, [...(shell.endsWith("zsh") ? ["-f"] : []), "-c", block.replace("DATE-dashboard-data", name)], { cwd: w.repo, env: w.env, encoding: "utf8" });
    // A damaged backup is found before anything is made.
    const kept = fs.readFileSync(path.join(w.backups, name, "files.tar.gz"));
    fs.appendFileSync(path.join(w.backups, name, "files.tar.gz"), "x");
    assert.notEqual(back().status, 0, shell);
    assert.ok(!exists(data), `${shell}: nothing is put back from a damaged backup`);
    fs.writeFileSync(path.join(w.backups, name, "files.tar.gz"), kept);

    const r = back();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sql(file, rows), before, `${shell}: the database, with its last write`);
    assert.equal(fs.readFileSync(path.join(data, "objects/p1/report.md"), "utf8"), "# the owner's uploaded file\n");
    assert.equal(fs.statSync(data).mode & 0o777, 0o700, "only the owner of the computer opens it, as when the app makes it");

    // The app was started again meanwhile: its data stays, and the person reads why.
    sql(file, "INSERT INTO r_projects VALUES ('p3', '{\"name\":\"made after the clean-up\"}');");
    const again = back();
    assert.notEqual(again.status, 0, shell);
    assert.match(again.stderr, /File exists/);
    assert.match(sql(file, rows), /made after the clean-up/, `${shell}: the newer data is untouched`);
    fs.rmSync(data, { recursive: true });
  }
});

// What a stopped run must leave: everything, and no program asked to change anything.
const assertNothingDeleted = (x: World) => {
  for (const kept of [path.join(x.dash, "data/phd-store.sqlite"), path.join(x.dash, "data/objects/p1/report.md"), path.join(x.dash, "node_modules"),
    path.join(x.dash, ".env.local"), path.join(x.home, ".config/phd/config.json"), path.join(x.tmp, "phd-host-BBBBBB"), path.join(x.root, "opt/phd/data/x")]) {
    assert.ok(exists(kept), `${kept} is still there`);
  }
  assert.deepEqual(calls(x), [], "no program was asked to change anything: not phd, not npm, not the kit");
};

test("a backup that fails deletes nothing: a damaged database", { skip: noSqlite }, () => {
  // pages zeroed in the middle: sqlite3 may copy the file, but PRAGMA integrity_check refuses the copy
  const w = world();
  const db = path.join(w.dash, "data/phd-store.sqlite");
  sql(db, "CREATE TABLE big(id INTEGER PRIMARY KEY, v TEXT);\nCREATE INDEX big_v ON big(v);\n"
    + "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO big SELECT i, hex(randomblob(40)) FROM n;\nPRAGMA wal_checkpoint(TRUNCATE);\n");
  const fd = fs.openSync(db, "r+");
  fs.writeSync(fd, Buffer.alloc(4096 * 20), 0, 4096 * 20, 4096 * 10);
  fs.closeSync(fd);
  const r = run(w, "--yes");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the backup of .*data failed: .*phd-store\.sqlite/);
  assert.match(r.out, /Nothing was deleted, and your data is where it was/);
  assertNothingDeleted(w);
  assert.deepEqual(backupsIn(w.backups), [], "the failed copy is not left to be taken for a backup");
});

test("a backup that fails deletes nothing: a sqlite3 that fails", () => {
  // through the kit's own test convention (PHD_MACMINI_TEST + PHD_SQLITE3), as in phd-store-backup.sh
  const w = world();
  const stub = path.join(w.stubs, "sqlite3-fails");
  fs.writeFileSync(stub, "#!/bin/bash\necho 'Error: disk I/O error' >&2\nexit 1\n", { mode: 0o755 });
  Object.assign(w.env, { PHD_MACMINI_TEST: "1", PHD_SQLITE3: stub });
  const r = run(w, "--yes");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /sqlite3 could not copy phd-store\.sqlite/);
  assertNothingDeleted(w);
  assert.deepEqual(backupsIn(w.backups), [], "the failed copy is not left to be taken for a backup");
  // and with no sqlite3 at all, it stops before it asks
  Object.assign(w.env, { PHD_SQLITE3: path.join(w.stubs, "no-such-sqlite3") });
  const r2 = run(w, "--yes");
  assert.equal(r2.code, 1, r2.out);
  assert.match(r2.out, /is not on this Mac, so the database cannot be backed up safely\. Nothing was deleted/);
  assertNothingDeleted(w);
});

test("when the Mac mini kit stops (its own backup failed), nothing else is deleted", { skip: noSqlite }, () => {
  const w = world();
  w.env.KIT_FAIL = "1";
  const r = run(w, "--yes");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the Mac mini kit's uninstall stopped/);
  for (const kept of [path.join(w.dash, "data/phd-store.sqlite"), path.join(w.dash, "node_modules"), path.join(w.home, ".config/phd")]) {
    assert.ok(exists(kept), `${kept} is still there`);
  }
  assert.equal(backupsIn(w.backups, "-dashboard-data").length, 1, "the data folder's backup, made first, is kept");
  assert.ok(!calls(w).some((l) => l.startsWith("npm")), "the phd command was not uninstalled");
});

test("--no-backup deletes the data without a backup, and says so", () => {
  const w = world();
  const r = run(w, "--no-backup", "--yes");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /No backup \(--no-backup\): your data is deleted without a copy/);
  assert.ok(!exists(path.join(w.dash, "data")), "the data folder was deleted");
  assert.ok(!exists(w.backups), "no backup folder was made");
  assert.ok(calls(w).includes("setup.sh uninstall --purge-data --no-backup"), "the kit is told to make no backup either");
});

test("--backup-dir chooses the folder (a name with a space is fine)", { skip: noSqlite }, () => {
  const w = world();
  const mine = path.join(path.dirname(w.repo), "my backups");
  const r = run(w, "--backup-dir", mine, "--yes");
  assert.equal(r.code, 0, r.out);
  assert.equal(backupsIn(mine, "-dashboard-data").length, 1);
  assert.ok(calls(w).includes(`setup.sh uninstall --purge-data --save-backup-to ${mine}`), calls(w).join(" | "));
  assert.ok(!exists(w.backups), "nothing went to the default folder");
});

test("--backup-dir refuses a folder inside the repository, a temporary folder or a place that is cleaned, and deletes nothing", () => {
  const w = world();
  const link = path.join(path.dirname(w.repo), "sneaky");
  fs.symlinkSync(w.dash, link);                                   // the repository, by another name
  for (const bad of [path.join(w.repo, "backups"), path.join(w.dash, "data/backups"), path.join(link, "backups"), path.join(w.tmp, "backups"),
    path.join(w.home, ".config/phd/backups"), path.join(w.root, "opt/phd/backups"), path.dirname(w.repo), "relative/folder"]) {
    const r = run(w, "--backup-dir", bad, "--yes");
    assert.equal(r.code, 1, `${bad} must be refused: ${r.out}`);
    assert.match(r.out, /Nothing was deleted/);
    assertNothingDeleted(w);
  }
  assert.ok(!exists(path.join(w.repo, "backups")) && !exists(path.join(w.tmp, "backups")), "no refused folder was made");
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

test("cleanup refuses to delete anything while Mac setup is running", () => {
  const w = world();
  fs.writeFileSync(path.join(w.repo, "..", "setup-running"), "yes");
  const r = run(w, "--yes");
  assert.notEqual(r.code, 0);
  assert.match(r.out, /these programs use this folder/);
  assert.ok(exists(path.join(w.dash, "node_modules/pkg/index.js")));
});
