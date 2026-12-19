import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/*
  The Mac mini kit (deploy/macmini/) held to the app it runs. The kit's own harness
  (deploy/macmini/test/run.sh) proves the script's logic on Linux against stubs; it needs root, so it
  runs here only when PHD_TEST_MACMINI=1. What is held here needs neither:

  - every setting the app's wrapper hands over is read by the app (a key nobody reads is a typo that
    would silently do nothing), and every secret it hands over too;
  - the settings file the kit writes holds only settings the wrapper passes, and no secret;
  - the client-address header the kit trusts for each proxy is one the app accepts, and Caddy is
    told to overwrite it;
  - the pinned downloads are https with a SHA-256 each, and Node is the line the kit is built for;
  - the launchd templates hold no secret and no "--" inside a comment (launchd refuses the file).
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

test("pinned downloads are https with a SHA-256 each, and Node is the 24 line", () => {
  const v = read("versions.env");
  const kv = Object.fromEntries(v.split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  for (const name of ["NODE", "CLOUDFLARED", "CADDY"]) {
    assert.match(kv[`${name}_URL`], /^https:\/\//, `${name}_URL`);
    assert.match(kv[`${name}_SHA256`], /^[0-9a-f]{64}$/, `${name}_SHA256`);
    assert.ok(kv[`${name}_URL`].includes(kv[`${name}_VERSION`]), `${name}_URL names ${name}_VERSION`);
  }
  assert.match(kv.NODE_VERSION, /^24\./);
  assert.match(kv.NODE_URL, /darwin-arm64\.tar\.xz$/);
});

test("launchd templates: no secret, no '--' inside a comment, the app job starts as root", () => {
  const dir = path.join(KIT, "launchd");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".plist.in"));
  assert.deepEqual(files.sort(), ["app", "caddy", "drive-backup", "housekeeping", "store-backup", "tunnel"].map((n) => `com.phdengineer.${n}.plist.in`));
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
  const scripts = ["setup.sh", "update.sh", ...fs.readdirSync(path.join(KIT, "bin")).map((f) => `bin/${f}`), ...fs.readdirSync(path.join(KIT, "lib")).map((f) => `lib/${f}`)];
  for (const s of scripts) {
    const r = spawnSync("bash", ["-n", path.join(KIT, s)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${s}: ${r.stderr}`);
  }
});

test("the Linux harness (needs root): PHD_TEST_MACMINI=1 npm test", { skip: process.env.PHD_TEST_MACMINI === "1" ? false : "set PHD_TEST_MACMINI=1 and run as root" }, () => {
  const r = spawnSync("bash", [path.join(KIT, "test/run.sh")], { encoding: "utf8", timeout: 15 * 60_000 });
  assert.equal(r.status, 0, r.stdout.split("\n").filter((l) => l.includes("FAIL")).join("\n") || r.stderr);
  assert.match(r.stdout, /macmini harness: \d+ passed, 0 failed/);
});
