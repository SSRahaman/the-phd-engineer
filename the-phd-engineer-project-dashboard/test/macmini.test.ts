import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

/*
  The Mac mini kit (deploy/macmini/) held to the app it runs. The kit's own harness
  (deploy/macmini/test/run.sh) proves the script's logic on macOS against stubs; it
  runs separately from the fast checks below.

  - every setting the app's wrapper hands over is read by the app (a key nobody reads is a typo that
    would silently do nothing), and every secret it hands over too;
  - the settings file the kit writes holds only settings the wrapper passes, and no secret;
  - the client-address header the kit trusts for each proxy is one the app accepts, and Caddy is
    told to overwrite it;
  - the pinned downloads are https with a SHA-256 each, and Node and PostgreSQL are the lines the kit is
    built for; the kit never downgrades, keeps a ledger of what it found, and backs up before a purge;
  - the launchd templates hold no secret and no "--" inside a comment (launchd refuses the file);
  - the setup wizard (wizard/): its answers become flags with no secret in them, the line setup.sh
    prints to ask for a secret is the one the server listens for, the page's fields are the ones
    flags.mjs reads, and the .command file Finder runs is executable and valid bash;
  - the commands of the guide can be pasted into the Mac's own Terminal, and each part of it that a message names is there.
*/

const ROOT = path.resolve(import.meta.dirname, "..");
const KIT = path.join(ROOT, "deploy/macmini");
const read = (p: string) => fs.readFileSync(path.join(KIT, p), "utf8");

function srcText(): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|cjs|mjs)$/.test(e.name)) out.push(fs.readFileSync(p, "utf8"));
    }
  };
  walk(path.join(ROOT, "src")); walk(path.join(ROOT, "server"));
  return out.join("\n");
}
const SRC = srcText();

/** A quoted, space-separated list assigned in a shell script: NAME="A B C" (may span lines). */
function shellList(text: string, name: string): string[] {
  const m = new RegExp(`^${name}="([^"]*)"`, "m").exec(text);
  assert.ok(m, `${name} is not in the script`);
  return m[1].split(/\s+/).filter(Boolean);
}

const START = read("bin/phd-start.sh");
const APP_KEYS = shellList(START, "APP_KEYS");
const SECRETS = [...shellList(START, "REQUIRED_SECRETS"), ...shellList(START, "OPTIONAL_SECRETS")];
/** Read by Node or by Next's own server.js, not by this app's code. */
const READ_BY_RUNTIME = new Set(["HOSTNAME", "PORT", "KEEP_ALIVE_TIMEOUT", "NODE_ENV", "NEXT_TELEMETRY_DISABLED", "TZ"]);

test("every setting and secret the wrapper hands to the app is read by the app", () => {
  for (const k of APP_KEYS) {
    if (READ_BY_RUNTIME.has(k)) continue;
    assert.ok(new RegExp(`\\b${k}\\b`).test(SRC), `${k} is passed to the app, but nothing in src/ or server/ reads it`);
  }
  for (const k of SECRETS) assert.ok(new RegExp(`\\b${k}\\b`).test(SRC), `the secret ${k} is passed to the app, but nothing reads it`);
  // What the wrapper finds out by itself, such as a database elsewhere.
  const found = [...START.matchAll(/\bexport (PHD_[A-Z_]+)=/g)].map((m) => m[1]);
  assert.deepEqual(found, ["PHD_DATABASE_ELSEWHERE"]);
  for (const k of found) assert.ok(new RegExp(`\\b${k}\\b`).test(SRC), `${k} is passed to the app, but nothing reads it`);
});

/*
  The nightly copy holds the database phd behind the Mac's own socket and no other one. Which address that is decides what
  the page promises and what is copied, so each way to write it is held here, in the Mac's own bash. The app's driver is asked
  as well: where the two did not agree, the app used the Mac's own database and no copy held it (#card2012).
*/
test("own_database knows the Mac's own PostgreSQL by its address, in each way to write it, as the app's driver does", async () => {
  const { default: pg } = await import("pg"), RUN = "/opt/phd/run";
  const kit = (url: string) => {
    const r = spawnSync("/bin/bash", ["-c", `PHD_HOME=/opt/phd; . "$1"; own_database "$2"`, "_", path.join(KIT, "lib/secrets.sh"), url], { encoding: "utf8" });
    assert.equal(r.stdout + r.stderr, "", "nothing is printed: an address can hold a password");
    return r.status === 0;
  };
  // An address that the driver refuses leads to no database. A client that does not connect asks nobody.
  const driver = (url: string) => { try { const c = new pg.Client({ connectionString: url }); return c.host.replace(/\/$/, "") === RUN && c.database === "phd"; } catch { return false; } };
  for (const url of [`postgresql://_phd@/phd?host=${RUN}`, `postgresql:///phd?user=_phd&host=${RUN}`, "postgresql://_phd@%2Fopt%2Fphd%2Frun/phd", "postgres://_phd@/phd?host=%2fopt%2fphd%2frun",
    `postgresql:///phd?host=${RUN}/&port=5432`, `socket:${RUN}?db=phd`,
    // With a port, with a user before a socket, with a letter written as % and its number, and the driver's short form (#card2012).
    "postgresql://_phd@%2Fopt%2Fphd%2Frun:5432/phd", "postgresql://%2fopt%2fphd%2frun:5432/phd?user=_phd", `socket://_phd@${RUN}?db=phd`, `socket://_phd:x@${RUN}?db=phd`, `socket://${RUN}?db=phd`, `socket://localhost${RUN}?encoding=utf8&db=phd`,
    `postgresql://_phd@/%70hd?host=${RUN}`, "postgresql://_phd@/phd?host=/opt/%70hd/run", "socket:/opt/%70hd/run?db=%70hd", `${RUN} phd`]) assert.deepEqual({ kit: kit(url), driver: driver(url) }, { kit: true, driver: true }, url);
  for (const url of ["postgresql://phd:pw@db.example.test:5432/phd?sslmode=require", "postgresql://phd:pw@127.0.0.1/phd", "postgresql:///phd?host=/tmp", `postgresql://_phd@/other?host=${RUN}`, "",
    // Another server, with a file of this Mac in its address (#card1919).
    `postgresql://phd:pw@db.example.test/phd?sslrootcert=${RUN}/ca.pem`, `postgresql:///phd?host=db.example.test&sslrootcert=${RUN}/ca.pem`,
    "postgresql:///phd?host=/opt/phd/runtime", `socket:${RUN}?db=other`, `${RUN} other`, "/tmp phd",
    // Another server, with the folder of the socket where it means nothing: in the password, in an option, with a socket elsewhere.
    "postgresql://phd:p%3Fhost%3D%2Fopt%2Fphd%2Frun@db.example.test/phd", "postgresql://phd:pw@db.example.test/phd?options=%26host%3D%2Fopt%2Fphd%2Frun", `postgresql:///phd?host=${RUN}&host=db.example.test`,
    `socket:/tmp?host=${RUN}&db=phd`, "socket://_phd@/tmp?db=phd", `postgresql://phd:pw@db.example.test:5432${RUN}/phd`, "postgresql://phd:pw@[::1]:5432/phd", "postgresql://phd:50%off@db.example.test/phd"]) assert.deepEqual({ kit: kit(url), driver: driver(url) }, { kit: false, driver: false }, url || "(empty)");
});

test("the settings file holds only passed settings, no secret, loopback and hosted", () => {
  const env = read("etc/phd.env.in");
  const keys = env.split("\n").map((l) => /^([A-Z_][A-Z0-9_]*)=/.exec(l)?.[1]).filter((k): k is string => Boolean(k));
  for (const k of keys) {
    if (k === "PHD_SECRET_STORE") continue; // read by the wrapper itself (lib/secrets.sh), not passed on
    assert.ok(APP_KEYS.includes(k), `${k} is written to phd.env but the wrapper never passes it`);
  }
  for (const s of [...SECRETS, "CLOUDFLARE_TUNNEL_TOKEN"]) assert.ok(!new RegExp(`^${s}=`, "m").test(env), `${s} must never be in phd.env`);
  assert.match(env, /^HOSTNAME=127\.0\.0\.1$/m);
  assert.match(env, /^PHD_MODE=hosted$/m);
  assert.match(env, /^PHD_PLATFORM=macmini$/m);
  assert.match(env, /^PHD_DISK_DURABLE=1$/m);
});

test("the client-address header for each proxy is one the app accepts, and Caddy overwrites it", async () => {
  const { CLIENT_IP_HEADERS } = await import("../src/lib/auth/clientAddress");
  const setup = read("setup.sh");
  const picked = [...setup.matchAll(/CLIENT_IP_HEADER=([a-z-]+)/g)].map((m) => m[1]);
  assert.deepEqual(picked.sort(), ["cf-connecting-ip", "x-real-ip"]);
  for (const h of picked) assert.ok(CLIENT_IP_HEADERS.has(h), h);
  assert.match(setup, /tailscale\) CLIENT_IP_HEADER="" ;;/, "Tailscale sets X-Forwarded-For itself: no header is trusted");
  assert.match(read("etc/Caddyfile.in"), /header_up X-Real-IP \{remote_host\}/);
});

test("pinned downloads are https with a SHA-256 each, Node is the 26 LTS line, PostgreSQL is postgresql@19", () => {
  const v = read("versions.env");
  const kv = Object.fromEntries(v.split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  for (const name of ["NODE", "CLOUDFLARED", "CADDY"]) {
    assert.match(kv[`${name}_URL`], /^https:\/\//, `${name}_URL`);
    assert.match(kv[`${name}_SHA256`], /^[0-9a-f]{64}$/, `${name}_SHA256`);
    assert.ok(kv[`${name}_URL`].includes(kv[`${name}_VERSION`]), `${name}_URL names ${name}_VERSION`);
  }
  // The owner, 20 Dec 2026: "always use latest LTS services". Node 26 "Lithium" is Active LTS since
  // 2026-10-28 (github.com/nodejs/Release schedule.json); PostgreSQL's newest major is 19 (no LTS line:
  // every major gets 5 years, postgresql.org/versions.json). A move to a newer line changes these on purpose.
  assert.match(kv.NODE_VERSION, /^26\./);
  assert.match(kv.NODE_URL, /darwin-arm64\.tar\.xz$/);
  assert.equal(kv.POSTGRES_MAJOR, "19");
  // Homebrew's installer (only with --db postgres): one fixed commit, its file checked by SHA-256 before it runs.
  assert.match(kv.HOMEBREW_INSTALL_COMMIT, /^[0-9a-f]{40}$/);
  assert.equal(kv.HOMEBREW_INSTALL_URL, `https://raw.githubusercontent.com/Homebrew/install/${kv.HOMEBREW_INSTALL_COMMIT}/install.sh`);
  assert.match(kv.HOMEBREW_INSTALL_SHA256, /^[0-9a-f]{64}$/);
  assert.equal(kv.POSTGRES_FORMULA, `postgresql@${kv.POSTGRES_MAJOR}`);
});

test("never downgrade: version_gt compares part by part as numbers, in the Mac's bash 3.2 way", () => {
  // The function from lib/common.sh, run by bash (the Mac harness checks the rest, as root).
  const cases: [string, string, boolean][] = [
    ["26.15.1", "24.24.0", true], ["26.15.1", "26.9.0", true], ["26.9.0", "26.15.1", false], ["26.15.1", "26.15.1", false],
    ["2026.12.2", "2026.12.0", true], ["2026.12.10", "2026.12.2", true], ["2027.1.0", "2026.12.2", true],
    ["26.15", "26.15.0", false], ["26.15.0.1", "26.15", true], ["19", "17", true], ["17", "19", false], ["08", "7", true],
  ];
  const script = `. "$1"; shift; while [ $# -gt 0 ]; do if version_gt "$1" "$2"; then echo y; else echo n; fi; shift 2; done`;
  const r = spawnSync("bash", ["-c", script, "_", path.join(KIT, "lib/common.sh"), ...cases.flatMap(([a, b]) => [a, b])], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), cases.map(([, , gt]) => (gt ? "y" : "n")));
  const code = read("lib/common.sh").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  assert.ok(!/sort -V/.test(code), "macOS's sort has no -V");
});

test("phdctl check prints each line of the self-check with its way out, for an answer of any length (#card1918)", () => {
  // The function from bin/phd-cron.sh, run by bash with this computer's own Node. The Mac harness runs the whole program.
  const print = /^print_checks\(\) \{\n[^]*?^\}$/m.exec(read("bin/phd-cron.sh"))![0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phd-check-")), out = path.join(dir, "answer");
  fs.mkdirSync(path.join(dir, "runtime/node/bin"), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(dir, "runtime/node/bin/node"));
  const say = (answer: string) => {
    fs.writeFileSync(out, answer);
    const r = spawnSync("bash", ["-c", `sudo() { shift 4; "$@"; }\n${print}\nprint_checks`], { encoding: "utf8", env: { ...process.env, PHD_HOME: dir, SERVICE_USER: "phd", out } });
    return [r.status, r.stdout, r.stderr];
  };
  try {
    // As the app sends it: the table of folders comes first and is longer than the 2,000 bytes that were printed.
    const bucket = { folders: Array.from({ length: 30 }, (_, i) => ({ prefix: `folder-${i}/`, label: `Folder ${i}`, note: "What is kept in it, in one sentence.", present: true })) };
    const checks = [
      { id: "db", label: "Database", state: "ok", detail: "Reached the SQLite file in 1 ms." },
      { id: "signing", label: "Big files", state: "warn", detail: "Slower than it could be.", fix: "Open this page again." },
      { id: "url", label: "Public address", state: "fail", detail: "It is \u001b[31mhalf\n of an address.", fix: "Set PHD_PUBLIC_URL to the address people use." },
      { id: "backup", label: "Nightly backup", state: "ok", detail: "The first backup is made in the coming night.", fix: "is not shown for a line that is right" },
    ];
    assert.deepEqual(say(JSON.stringify({ ok: false, bucket, checks })), [0, [
      "  ✓ Database: Reached the SQLite file in 1 ms.",
      "  ! Big files: Slower than it could be.", "      → Open this page again.",
      "  ✗ Public address: It is  [31mhalf  of an address.", "      → Set PHD_PUBLIC_URL to the address people use.",
      "  ✓ Nightly backup: The first backup is made in the coming night.", "",
    ].join("\n"), ""], "nothing in the answer reaches the terminal as a command to it");
    for (const other of ["", "<html>502</html>", "null", '{"error":"unauthorized"}', '{"checks":[]}']) assert.deepEqual(say(other), [1, "", ""], other);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the kit's rules of 20 Dec 2026: no downgrade, a ledger, a final backup, your own Node untouched", () => {
  const setup = read("setup.sh");
  // A newer runtime link is kept; a PostgreSQL cluster keeps its major; the kit never upgrades with brew.
  assert.match(setup, /version_gt "\$have" "\$version"/, "install_runtime keeps a newer runtime");
  assert.match(setup, /PG_FORMULA="postgresql@\$PG_MAJOR"/, "an existing cluster runs on its own major");
  assert.ok(!/"\$brew" upgrade/.test(setup), "the kit never runs brew upgrade");
  // brew uninstall only in purge_formula, which checks the ledger and `brew uses --installed`.
  const uninstalls = [...setup.matchAll(/"\$brew" uninstall/g)];
  assert.equal(uninstalls.length, 1, "brew uninstall in exactly one place");
  const pf = /purge_formula\(\) \{[\s\S]*?\n\}/.exec(setup)?.[0] ?? "";
  assert.match(pf, /\[ "\$st" != installed \]/);
  assert.match(pf, /uses --installed/);
  assert.match(pf, /"\$brew" uninstall/);
  // The ledger: written once per key, root 644, and the purge reads it.
  assert.match(setup, /PROGRAMS_ENV="\$PHD_HOME\/etc\/programs\.env"/);
  assert.match(setup, /ledger_set HOMEBREW "\$brew_state"/);
  assert.match(setup, /ledger_set POSTGRES_FORMULA "\$formula" POSTGRES_FORMULA_STATE "\$formula_state"/);
  assert.match(setup, /install_content "\$PROGRAMS_ENV" root "\$ROOT_GROUP" 644/);
  // The purge: the final backup before the first deletion, clean-mac.sh's interface, the last line.
  const un = /cmd_uninstall\(\) \{[\s\S]*?\n\}/.exec(setup)?.[0] ?? "";
  assert.ok(un.indexOf("final_backup") > 0 && un.indexOf("final_backup") < un.indexOf("launchd_remove"), "the final backup comes before anything is removed");
  assert.match(setup, /--save-backup-to\) need "\$@"; SAVE_BACKUP_TO="\$2"/);
  assert.match(setup, /--no-backup\) NO_BACKUP=1/);
  assert.match(un, /printf '\\nFinal backup: %s\\n' "\$FINAL_BACKUP"/);
  assert.match(setup, /shasum -a 256 -c SHA256SUMS/);
  // Your own Node is never used: the kit runs only its own copy in /opt/phd/runtime.
  assert.match(setup, /a Node you installed yourself \(Homebrew's node, nvm, the nodejs\.org installer\) is never used,/);
  assert.match(read("README.md"), /Your own Node is never touched/);
  for (const f of ["bin/phd-start.sh", "bin/phd-cron.sh", "bin/phdctl"]) assert.ok(!/opt\/homebrew\/bin\/node|\.nvm/.test(read(f)), `${f} must not run a Node of yours`);
});

test("launchd templates: no secret, no '--' inside a comment, the app job starts as root", () => {
  const dir = path.join(KIT, "launchd");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".plist.in"));
  assert.deepEqual(files.sort(), ["app", "caddy", "drive-backup", "housekeeping", "postgres", "store-backup", "tunnel"].map((n) => `com.phdengineer.${n}.plist.in`));
  for (const f of files) {
    const t = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of t.matchAll(/<!--([\s\S]*?)-->/g)) assert.ok(!m[1].includes("--"), `${f}: "--" inside a comment`);
    for (const s of [...SECRETS, "CLOUDFLARE_TUNNEL_TOKEN", "TUNNEL_TOKEN"]) assert.ok(!t.includes(`<key>${s}</key>`), `${f} names the secret ${s}`);
  }
  const app = fs.readFileSync(path.join(dir, "com.phdengineer.app.plist.in"), "utf8");
  assert.ok(!app.includes("<key>UserName</key>"), "the app job must start as root: only root reads the secrets");
  assert.ok(!app.includes("<key>EnvironmentVariables</key>"));
});

test("the kit's scripts are valid bash", () => {
  const scripts = ["setup.sh", "update.sh", "Setup PhD Engineer.command", ...fs.readdirSync(path.join(KIT, "bin")).map((f) => `bin/${f}`), ...fs.readdirSync(path.join(KIT, "lib")).filter((f) => f.endsWith(".sh")).map((f) => `lib/${f}`)];
  for (const s of scripts) {
    const r = spawnSync("bash", ["-n", path.join(KIT, s)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${s}: ${r.stderr}`);
  }
});

test("Mac harness with simulated users", { skip: process.env.PHD_TEST_MACMINI === "1" ? false : "run deploy/macmini/test/run.sh on macOS" }, () => {
  const r = spawnSync("/bin/bash", [path.join(KIT, "test/run.sh"), "--user"], {
    env: { ...process.env, PHD_WIZARD_NODE: process.execPath }, encoding: "utf8", timeout: 15 * 60_000,
  });
  assert.equal(r.status, 0, r.stdout.split("\n").filter((l) => l.includes("FAIL")).join("\n") || r.stderr);
  assert.match(r.stdout, /macmini harness: \d+ passed, 0 failed/);
});

test("test mode can only select its own Tailscale stub, even with an explicit CLI", () => {
  const fn = /tailscale_cli\(\) \{[\s\S]*?\n\}/.exec(read("setup.sh"))?.[0];
  assert.ok(fn);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "phd-ts-"));
  try {
    const stubs = path.join(temp, "stubs");
    fs.mkdirSync(stubs);
    const fake = path.join(stubs, "tailscale");
    const other = path.join(temp, "tailscale");
    fs.writeFileSync(other, "exit 1", { mode: 0o755 });
    const select = () => spawnSync("/bin/bash", ["-c", fn + "\ntailscale_cli"], {
      env: { NODE_ENV: "test", PATH: temp, PHD_MACMINI_TEST: "1", PHD_MACMINI_STUBS: stubs, TAILSCALE_CLI: other }, encoding: "utf8",
    });
    const missing = select();
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, "");
    fs.writeFileSync(fake, "exit 0", { mode: 0o755 });
    const found = select();
    assert.equal(found.status, 0);
    assert.equal(found.stdout.trim(), fake);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("the Mac mini kit has no Docker or other container runtime", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (!entry.name.endsWith(".md")) files.push(file);
    }
  };
  walk(KIT);
  for (const file of files) {
    // Shell globs like bin/* are executable code. Only strip block comments in web assets.
    const raw = fs.readFileSync(file, "utf8");
    const code = /\.(?:m?js|css)$/.test(file)
      ? raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
      : raw.replace(/<!--[\s\S]*?-->/g, "").replace(/^\s*#.*$/gm, "");
    assert.doesNotMatch(code, /\b(?:docker|podman|colima|compose)\b/i, path.relative(KIT, file));
  }
  assert.match(read("README.md"), /No Docker/i);
});

// ── the setup wizard ──────────────────────────────────────────────────────────────────────────────────
type Plan = { args: string[]; secrets: Record<string, string>; errors: { field: string; message: string }[] };
type Flags = { buildPlan: (form: Record<string, unknown>, facts: { disks: string[]; previous?: Record<string, string> }) => Plan; commandLine: (a: string[]) => string; TYPED_SECRETS: string[]; PASSPHRASE: string };
// A path in a variable: the module is plain JavaScript run by the Mac's pinned Node, not part of the app.
const flagsPath = path.join(KIT, "wizard/flags.mjs");
const flags = () => import(flagsPath) as Promise<Flags>;

test("wizard: every typed secret goes to `secrets`, never into the command", async () => {
  const { buildPlan, commandLine, TYPED_SECRETS } = await flags();
  const form = {
    google_on: "on", google_client_id: "id-1.apps.googleusercontent.com", google_client_secret: "g-SECRET-1",
    github_on: "on", github_client_id: "Iv1.abc", github_client_secret: "gh-SECRET-2",
    objects: "s3", s3_bucket: "b", s3_region: "eu-west-1", s3_access_key_id: "AKIA-SECRET-3", s3_secret_access_key: "s3-SECRET-4",
    proxy: "tunnel", domain: "phd.example.com", tunnel_token: "tunnel-SECRET-5",
  };
  const p = buildPlan(form, { disks: [] });
  assert.deepEqual(p.errors, []);
  assert.deepEqual(Object.keys(p.secrets).sort(), [...TYPED_SECRETS].sort());
  const cmd = commandLine(p.args);
  for (const v of Object.values(p.secrets)) assert.ok(!p.args.includes(v) && !cmd.includes(v), "a secret reached the command line");
  assert.ok(p.args.includes("--tunnel-token-stdin"));
  const known = shellList(read("lib/secrets.sh"), "SECRET_NAMES_KNOWN");
  for (const n of TYPED_SECRETS) assert.ok(known.includes(n), `${n} is not a name the store knows`);
});

test("wizard: an unknown database, a changed database, an unlisted disk, a moved disk and a key with options are refused", async () => {
  const { buildPlan } = await flags();
  const fields = (form: Record<string, unknown>, previous: Record<string, string> = {}) =>
    buildPlan(form, { disks: ["/Volumes/T7"], previous }).errors.map((e) => e.field);
  assert.deepEqual(fields({ db: "postgres" }), [], "PostgreSQL is offered (the owner approved pg on 19 Dec 2026)");
  assert.deepEqual(fields({ db: "mysql" }), ["db"]);
  assert.deepEqual(fields({ db: "postgres" }, { DB: "sqlite" }), ["db"], "the database is fixed after the first install, as setup.sh fixes it");
  assert.deepEqual(fields({ db: "sqlite" }, { DB: "sqlite" }), []);
  const pg = buildPlan({ db: "postgres" }, { disks: [] }).args;
  assert.deepEqual(pg.slice(pg.indexOf("--db"), pg.indexOf("--db") + 2), ["--db", "postgres"]);
  assert.deepEqual(buildPlan({}, { disks: [] }).args.slice(0, 2), ["--db", "postgres"], "new Mac installs use PostgreSQL");
  assert.deepEqual(buildPlan({}, { disks: [], previous: { DB: "sqlite" } }).args.slice(0, 2), ["--db", "sqlite"]);
  assert.match(read("wizard/page.html"), /name="db" value="postgres" checked/);
  assert.doesNotMatch(read("wizard/page.html"), /name="db" value="sqlite" checked/);
  assert.deepEqual(fields({ files_disk: "/Volumes/ELSEWHERE" }), ["files_disk"]);
  assert.deepEqual(fields({ db_disk: "/Volumes/T7" }, { DB_DISK: "mac" }), ["db_disk"]);
  assert.deepEqual(fields({ secrets: "file" }, { SECRETS: "keychain" }), ["secrets"]);
  assert.deepEqual(fields({ remote_login: "on", authorized_key: 'command="sh" ssh-ed25519 AAAA x' }), ["authorized_key"]);
  assert.deepEqual(fields({ google_client_secret: "has space", google_on: "on", google_client_id: "x" }), ["google_client_secret"]);
  const ok = buildPlan({ remote_login: "on", authorized_key: "ssh-ed25519 AAAAC3Nza phone", screen_sharing: "on" }, { disks: [] });
  assert.deepEqual(ok.errors, []);
  for (const f of ["--remote-login", "--authorized-key", "--screen-sharing"]) assert.ok(ok.args.includes(f), f);
  assert.ok(!buildPlan({}, { disks: [] }).args.includes("--remote-login"), "remote control is left alone unless chosen");
});

test("wizard: a downloaded backup, its credentials file and a clear yes on a Mac that has data", async () => {
  const { buildPlan, commandLine, PASSPHRASE } = await flags();
  const plan = (form: Record<string, unknown>, previous: Record<string, string> = {}) => buildPlan({ start_with: "backup", ...form }, { disks: [], previous });
  const restore = (args: string[]) => args.slice(0, args.indexOf("--db"));
  const alone = plan({ restore_from: "phd-backup-2026-12-27.tar.gz" });
  assert.deepEqual([restore(alone.args), alone.errors, alone.secrets], [["--restore-from", "~/Downloads/phd-backup-2026-12-27.tar.gz"], [], {}], "a name alone is one in Downloads");

  const words = " müde Lampe, 47 Stufen ";
  const both = plan({ restore_from: "/Volumes/T7/My backup.tar.gz", restore_credentials: "~/c.txt", restore_passphrase: words, restore_google: "on", restore_emails: "on" });
  assert.deepEqual([restore(both.args), both.errors], [["--restore-from", "/Volumes/T7/My backup.tar.gz", "--restore-credentials", "~/c.txt", "--restore-settings", "google,emails"], []]);
  assert.deepEqual(both.secrets, { [PASSPHRASE]: words }, "as it was typed, spaces too");
  assert.ok(!commandLine(both.args).includes("Lampe") && commandLine(both.args).includes("'/Volumes/T7/My backup.tar.gz'"));

  const wrong = (form: Record<string, unknown>, previous?: Record<string, string>) => plan(form, previous).errors.map((e) => e.field);
  assert.deepEqual(wrong({}), ["restore_from"]);
  assert.deepEqual(wrong({ restore_from: "relative/x.tar.gz" }), ["restore_from"]);
  assert.deepEqual(wrong({ restore_from: "x.tar.gz", restore_credentials: "c.txt" }), ["restore_passphrase"]);
  assert.deepEqual(wrong({ restore_from: "x.tar.gz", restore_credentials: "c.txt", restore_passphrase: "w", restore_google: "on", google_on: "on", google_client_id: "id" }), ["google_client_id"], "one Google sign-in, not two");
  for (const replace_data of [undefined, "", "yes"]) assert.deepEqual(wrong({ restore_from: "x.tar.gz", replace_data }, { DB: "sqlite" }), ["replace_data"]);
  assert.deepEqual(plan({ restore_from: "x.tar.gz", replace_data: " Replace " }, { DB: "sqlite" }).args.slice(2, 3), ["--replace-data"]);
  assert.ok(!alone.args.includes("--replace-data"), "a new Mac has nothing to replace");
  assert.deepEqual(restore(buildPlan({ start_with: "new", restore_from: "x.tar.gz", replace_data: "replace" }, { disks: [] }).args), [], "a file that was typed and then not chosen is left out");
});

test("wizard: setup.sh's request for a secret is the line the server answers", async () => {
  const setup = read("setup.sh");
  const fmt = /printf '(secret wanted: %s \(from the setup wizard\))\\n' "\$name"/.exec(setup);
  assert.ok(fmt, "setup.sh no longer prints the secret request line");
  const server = read("wizard/server.mjs");
  const re = /const SECRET_REQUEST = (\/.+\/);/.exec(server);
  assert.ok(re, "server.mjs has no SECRET_REQUEST");
  const regex = new Function(`return ${re[1]}`)() as RegExp;
  const m = regex.exec(fmt[1].replace("%s", "GOOGLE_OAUTH_CLIENT_SECRET"));
  assert.equal(m?.[1], "GOOGLE_OAUTH_CLIENT_SECRET");
  const asked = /printf '(secret wanted: PHD_RESTORE_PASSPHRASE [^']*)\\n'/.exec(setup);
  assert.equal(asked && regex.exec(asked[1])?.[1], (await flags()).PASSPHRASE, "the passphrase of a credentials file is asked for in the same way");
});

test("wizard: the page's fields are exactly the ones flags.mjs reads", () => {
  const page = read("wizard/page.html");
  const onPage = new Set([...page.matchAll(/<(?:input|textarea)\b[^>]*\bname="([a-z0-9_]+)"/g)].map((m) => m[1]));
  const src = read("wizard/flags.mjs");
  const read_ = new Set([...src.matchAll(/\bf\(`?"?([a-z0-9_]+)"?`?\)/g)].map((m) => m[1]));
  for (const p of ["google", "github"]) for (const k of ["on", "client_id", "client_secret"]) read_.add(`${p}_${k}`);
  for (const k of ["db_disk", "files_disk", "backups_disk"]) read_.add(k);           // read in a loop
  for (const k of ["s3_access_key_id", "s3_secret_access_key", "tunnel_token", "restore_passphrase"]) read_.add(k); // read by secret(), or as it was typed
  for (const k of ["restore_google", "restore_github", "restore_emails"]) read_.add(k);
  read_.delete("field"); // f(field): the loop and secret() above
  for (const k of onPage) assert.ok(read_.has(k), `the page has a field ${k} that flags.mjs never reads`);
  for (const k of read_) if (!["db_disk", "files_disk", "backups_disk"].includes(k)) assert.ok(onPage.has(k), `flags.mjs reads ${k}, which the page does not have`);
});

test("wizard: the .command file is executable in git, and runs setup.sh wizard", () => {
  const r = spawnSync("git", ["ls-files", "-s", "--", "deploy/macmini/Setup PhD Engineer.command"], { cwd: ROOT, encoding: "utf8" });
  if (r.stdout.trim()) assert.match(r.stdout, /^100755 /, "git must keep the .command file executable, or Finder will not run it");
  assert.match(read("Setup PhD Engineer.command"), /\/bin\/bash \.\/setup\.sh wizard/);
});

test("Mac wizard routes file storage independently of PostgreSQL", async () => {
  const { buildPlan, commandLine } = await flags();
  const facts = { disks: ["/Volumes/Research SSD"] };
  const plan = (form: Record<string, string>) => buildPlan(form, facts);
  const local = plan({ objects: "fs" });
  assert.deepEqual(local.args.slice(0, 2), ["--db", "postgres"]);
  assert.ok(commandLine(local.args).includes("--files-disk mac"));
  const ssd = plan({ objects: "ssd", files_disk: facts.disks[0] });
  assert.deepEqual(ssd.errors, []);
  assert.ok(commandLine(ssd.args).includes("--files-disk '/Volumes/Research SSD'"));
  assert.ok(plan({ objects: "ssd" }).errors.some((e) => e.field === "files_disk"));
  const gcs = { objects: "gcs", gcs_bucket: "phd-files", gcs_credentials: "/private/keys/Google ADC.json" };
  const google = plan(gcs);
  assert.deepEqual(google.errors, []);
  assert.ok(commandLine(google.args).includes("--objects gcs --gcs-bucket phd-files --gcs-credentials '/private/keys/Google ADC.json'"));
  assert.ok(!google.args.includes("--files-disk"));
  assert.ok(plan({ ...gcs, gcs_credentials: "credentials.json" }).errors.length);
  assert.ok(plan({ ...gcs, gcs_bucket: "gs://bucket/path" }).errors.length);
  const previous = { OBJECTS: "gcs", GCS_BUCKET: gcs.gcs_bucket };
  assert.deepEqual(buildPlan({ ...gcs, gcs_credentials: "" }, { ...facts, previous }).errors, []);
  assert.ok(buildPlan({ ...gcs, gcs_bucket: "another" }, { ...facts, previous }).errors.length);
  const utho = plan({ objects: "utho", s3_bucket: "phd-files", s3_endpoint: "https://ignored.test",
    s3_access_key_id: "test-id", s3_secret_access_key: "test-secret" });
  assert.deepEqual(utho.errors, []);
  assert.deepEqual(utho.secrets, { AWS_ACCESS_KEY_ID: "test-id", AWS_SECRET_ACCESS_KEY: "test-secret" });
  assert.ok(commandLine(utho.args).includes("--objects s3 --s3-bucket phd-files --s3-endpoint https://innoida.utho.io"));
  assert.doesNotMatch(commandLine(utho.args), /test-id|test-secret|ignored|--files-disk/);
});

test("each part of the guide that a message names is one of its headings", () => {
  const headings = [...read("README.md").matchAll(/^#+ (.*)$/gm)].map((m) => m[1].toLowerCase());
  const files = ["setup.sh", "update.sh", "Setup PhD Engineer.command", ...["bin", "lib"].flatMap((d) => fs.readdirSync(path.join(KIT, d)).map((f) => `${d}/${f}`))];
  const named = new Set(files.flatMap((f) => [...read(f).matchAll(/README(?:\.md)? \\?"([^"\\$]+)/g)].map((m) => m[1])));
  for (const m of read("wizard/flags.mjs").matchAll(/readme = "([^"]+)"|"(Move [^"]+)"\)/g)) named.add(m[1] ?? m[2]);
  assert.ok(named.size > 6, [...named].join(", "));
  for (const part of named) assert.ok(headings.some((h) => h.includes(part.toLowerCase())), `the guide has no part "${part}"`);
});

test("each block of commands in the guide is one that can be pasted into the Mac's own Terminal", () => {
  const blocks = [...read("README.md").matchAll(/^( *)```sh\n([\s\S]*?)^\1```$/gm)].map((m) => m[2]);
  assert.ok(blocks.length > 8, `${blocks.length} blocks`);
  for (const block of blocks) {
    // zsh knows no remark in a line that is typed or pasted: the words behind # go to the command, and an apostrophe among them leaves it waiting.
    assert.doesNotMatch(block, /(^|\s)#(\s|$)/m, `a remark in:\n${block}`);
    // Pasted lines run one after the other, also when one of them fails. Steps of one job are joined, and what is not one job is a table.
    const lines = block.trimEnd().split("\n");
    for (const line of lines.slice(0, -1)) assert.match(line, /(&&|\\)$/, `not joined to the next line:\n${block}`);
    assert.doesNotMatch(block, /launchctl bootout/, "it does not wait for the end, and a second time it is an error. phdctl stop does both");
    assert.equal(spawnSync("/bin/bash", ["-n"], { input: block }).status, 0, `no valid command:\n${block}`);
  }
});
