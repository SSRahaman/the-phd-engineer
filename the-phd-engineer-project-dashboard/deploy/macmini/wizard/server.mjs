// deploy/macmini/wizard/server.mjs — the Mac mini setup wizard: setup.sh's questions in a browser.
//
//   node deploy/macmini/wizard/server.mjs --setup deploy/macmini/setup.sh [--open]
//
// Started by `setup.sh wizard` (what "Setup PhD Engineer.command" runs), as YOU, after your password
// was typed into sudo in the Terminal window. It serves one page on 127.0.0.1, turns your answers into
// setup.sh's flags (flags.mjs), shows the exact command, and runs `setup.sh install --yes
// --secrets-on-stdin <flags>`; the output appears on the page as it is written. No package: node:
// built-ins only, so it runs on the pinned Node that setup.sh installs anyway.
//
// >>> RULE (who may talk to it): only a request that carries the one-time key AND names this server
// exactly as 127.0.0.1:<port> in Host, and, when it sends one, in Origin. The key keeps out other
// programs and other users of this Mac; Host and Origin keep out a web page that points a name of its
// own at 127.0.0.1 (DNS rebinding), the same rule as localRequestOk in src/lib/auth/policy.ts, made
// stricter: one exact name, because this server can change the Mac.
// >>> RESTRICTION (secrets): a value typed on the page lives only in this process's memory, from the
// run's request until setup.sh asks for it by name on its output (SECRET_REQUEST), then it is written
// once to setup.sh's stdin and dropped. Never in argv, an environment, a file, the page's output or a log.
// >>> RULE (lifetime): it stops when an install has finished without error, when you press Close, on
// Ctrl-C, or after PHD_WIZARD_IDLE_SECONDS (1800) with no request and nothing running.

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildPlan, commandLine, PASSPHRASE, TYPED_SECRETS } from "./flags.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const SETUP = (() => { const i = argv.indexOf("--setup"); return i >= 0 ? path.resolve(argv[i + 1] ?? "") : path.join(HERE, "..", "setup.sh"); })();
const OPEN = argv.includes("--open");
const IDLE_MS = Math.max(1, Number(process.env.PHD_WIZARD_IDLE_SECONDS) || 1800) * 1000;
const TOKEN = crypto.randomBytes(32).toString("base64url");
const MAX_BODY = 64 * 1024;
const MAX_OUTPUT = 4 * 1024 * 1024;
/** setup.sh's ask, one line on its output (setup.sh secret_from_tty). >>> RULE: change both together. */
const SECRET_REQUEST = /^secret wanted: ([A-Z][A-Z0-9_]*) \(from the setup wizard\)$/;

let port = 0;
let lastActivity = Date.now();
/** The one run at a time: its output so far (the page reads it from an offset), and how it ended. */
let run = null; // { dry, output, code, child, secrets, waiters }
let closing = false;
let openerDir = "";

const log = (line) => process.stdout.write(`${line}\n`);

// ── who may talk to it ───────────────────────────────────────────────────────────────────────────────
function sameToken(given) {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
/** Checked on every request before anything else is read or done. */
function allowed(req, url) {
  const self = `127.0.0.1:${port}`;
  if (req.headers.host !== self) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${self}`) return false;
  if (req.headers["x-forwarded-host"] !== undefined) return false; // nothing sits in front of this server
  // An API call comes from the page itself. (The first page load may come from the file `open` gave the
  // browser, which counts as another site, so this applies to /api only.)
  const site = req.headers["sec-fetch-site"];
  if (url.pathname.startsWith("/api/") && site !== undefined && site !== "same-origin") return false;
  return sameToken(url.searchParams.get("t") ?? req.headers["x-phd-wizard-key"]);
}

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};
function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { ...BASE_HEADERS, "Content-Type": type, ...extra });
  res.end(body);
}
const json = (res, status, value) => send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
const REFUSED = "This page opens only from the address the setup wizard gave when it started (Setup PhD Engineer.command).\n";

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return reject(new Error("expected JSON"));
    let size = 0;
    const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { reject(new Error("not JSON")); } });
    req.on("error", reject);
  });
}

// ── what setup.sh knows about this Mac (`setup.sh facts`) ────────────────────────────────────────────
function facts() {
  return new Promise((resolve) => {
    execFile("/bin/bash", [SETUP, "facts"], { timeout: 30_000, maxBuffer: 1024 * 1024, env: process.env }, (_err, stdout) => {
      const f = { disks: [], tailscale: "", sshKeys: false, remoteLogin: "unknown", screenSharing: "off", previous: {} };
      for (const line of String(stdout ?? "").split("\n")) {
        const [kind, a = "", b = "", c = ""] = line.split("\t");
        if (kind === "disk" && a) f.disks.push({ path: a, name: path.basename(a), label: b, problem: c });
        else if (kind === "tailscale") f.tailscale = a;
        else if (kind === "ssh-keys") f.sshKeys = a === "yes";
        else if (kind === "remote-login") f.remoteLogin = a;
        else if (kind === "screen-sharing") f.screenSharing = a;
        else if (kind === "previous" && /^[A-Z0-9_]+$/.test(a)) f.previous[a] = b;
      }
      resolve(f);
    });
  });
}
const planFor = (form, f) => buildPlan(form ?? {}, { disks: f.disks.filter((d) => !d.problem).map((d) => d.path), previous: f.previous });

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────
function append(text) {
  if (!run) return;
  run.output += text;
  if (run.output.length > MAX_OUTPUT) run.output = run.output.slice(-MAX_OUTPUT); // offsets stay monotonic below
  run.total += text.length;
  lastActivity = Date.now();
  for (const w of run.waiters.splice(0)) w();
}
function startRun(plan, dry) {
  const args = [SETUP, "install", ...plan.args, "--yes", "--secrets-on-stdin", ...(dry ? ["--dry-run"] : [])];
  const child = spawn("/bin/bash", args, { stdio: ["pipe", "pipe", "pipe"], env: process.env });
  run = { dry, output: "", total: 0, code: null, child, secrets: dry ? {} : { ...plan.secrets }, waiters: [] };
  const header = `$ ${commandLine([...plan.args, "--yes", "--secrets-on-stdin", ...(dry ? ["--dry-run"] : [])])}\n`;
  append(header);
  log(header.trimEnd());
  for (const stream of [child.stdout, child.stderr]) {
    let partial = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      partial += chunk;
      let nl;
      while ((nl = partial.indexOf("\n")) >= 0) {
        const line = partial.slice(0, nl);
        partial = partial.slice(nl + 1);
        onLine(line);
      }
    });
    stream.on("end", () => { if (partial) onLine(partial); partial = ""; });
  }
  child.stdin.on("error", () => {}); // setup.sh may stop before it asks for anything
  child.on("close", (code) => {
    const r = run;
    r.code = code ?? 1;
    r.secrets = {};          // anything never asked for is dropped now
    try { r.child.stdin.end(); } catch { /* closed */ }
    r.child = null;
    append(`\nsetup.sh ${r.dry ? "(dry run) " : ""}finished with exit code ${r.code}\n`);
    log(`setup.sh ${r.dry ? "(dry run) " : ""}finished with exit code ${r.code}`);
    if (!r.dry && r.code === 0) setTimeout(() => shutdown("the setup has finished"), 15_000);
  });
}
function onLine(line) {
  const m = SECRET_REQUEST.exec(line);
  if (m && run?.child) {
    const name = m[1];
    const value = (name === PASSPHRASE || TYPED_SECRETS.includes(name)) ? (run.secrets[name] ?? "") : "";
    delete run.secrets[name];
    run.child.stdin.write(`${value}\n`);
    line = `${line}: ${value ? "sent" : "not given here"}`;
  }
  append(`${line}\n`);
  log(line);
}

// ── the page ─────────────────────────────────────────────────────────────────────────────────────────
function page() {
  const nonce = crypto.randomBytes(16).toString("base64");
  const html = fs.readFileSync(path.join(HERE, "page.html"), "utf8")
    .replace("/*@@CSS@@*/", () => fs.readFileSync(path.join(HERE, "page.css"), "utf8"))
    .replace("/*@@JS@@*/", () => fs.readFileSync(path.join(HERE, "page.js"), "utf8"))
    .replaceAll("@@NONCE@@", nonce);
  const csp = [
    "default-src 'none'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}'`, "connect-src 'self'",
    "img-src 'self' data:", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'",
  ].join("; ");
  return { html, csp };
}

async function handle(req, res) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (!allowed(req, url)) return send(res, 403, "text/plain; charset=utf-8", REFUSED);
  lastActivity = Date.now();
  const route = `${req.method} ${url.pathname}`;
  try {
    switch (route) {
      case "GET /": {
        const { html, csp } = page();
        return send(res, 200, "text/html; charset=utf-8", html, { "Content-Security-Policy": csp });
      }
      case "GET /api/state":
        return json(res, 200, { ...(await facts()), running: Boolean(run?.child) });
      case "POST /api/plan": {
        const body = await readJson(req);
        const plan = planFor(body.form, await facts());
        return json(res, 200, { args: plan.args, command: commandLine(plan.args), secretNames: Object.keys(plan.secrets), errors: plan.errors });
      }
      case "POST /api/run": {
        const body = await readJson(req);
        if (run?.child) return json(res, 409, { error: "A run is already going. Wait for it to finish." });
        const plan = planFor(body.form, await facts());
        if (plan.errors.length) return json(res, 422, { errors: plan.errors });
        startRun(plan, body.dryRun === true);
        return json(res, 202, { started: true, dryRun: run.dry });
      }
      case "GET /api/output": {
        // Long poll: answers at once when there is output past `from`, or when the run has ended;
        // otherwise waits up to 15 s for more.
        const from = Math.max(0, Number(url.searchParams.get("from")) || 0);
        if (!run) return json(res, 200, { text: "", next: 0, done: true, code: null });
        const reply = () => {
          const start = run.total - run.output.length;
          const text = run.output.slice(Math.max(0, from - start));
          json(res, 200, { text, next: run.total, done: run.code !== null, code: run.code, dryRun: run.dry });
        };
        if (run.total > from || run.code !== null) return reply();
        const timer = setTimeout(() => { run.waiters = run.waiters.filter((w) => w !== wake); reply(); }, 15_000);
        const wake = () => { clearTimeout(timer); reply(); };
        run.waiters.push(wake);
        return;
      }
      case "POST /api/close":
        if (run?.child) return json(res, 409, { error: "A run is going; it stops when it has finished." });
        json(res, 200, { closed: true });
        return shutdown("closed from the page");
      default:
        return send(res, 404, "text/plain; charset=utf-8", "Not found.\n");
    }
  } catch (err) {
    return json(res, 400, { error: err instanceof Error ? err.message : "bad request" });
  }
}

// ── opening the browser without putting the key in a command line ────────────────────────────────────
// >>> WHY a file: `open http://…?t=KEY` would put the key in `open`'s arguments, which every user of this
// Mac can read with `ps` for that moment. The key goes into a file only you can read, in your own
// temporary folder, and `open` gets the file's name; the browser follows it to the address.
function openInBrowser(address) {
  openerDir = fs.mkdtempSync(path.join(os.tmpdir(), "phd-wizard-"));
  fs.chmodSync(openerDir, 0o700);
  const file = path.join(openerDir, "Open the setup wizard.html");
  const href = address.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${href}"><title>PhD Engineer setup</title><p><a href="${href}">Open the setup wizard</a></p>\n`, { mode: 0o600 });
  const child = spawn("open", [file], { stdio: "ignore", env: process.env });
  child.on("error", () => log("Could not start the browser by itself."));
  log(`If no browser window opened, open this file in Safari or Chrome: ${file}`);
  setTimeout(() => { try { fs.rmSync(openerDir, { recursive: true, force: true }); } catch { /* gone */ } }, 120_000).unref();
}

function shutdown(why) {
  if (closing) return;
  closing = true;
  log(`The setup wizard is closing: ${why}.`);
  if (openerDir) { try { fs.rmSync(openerDir, { recursive: true, force: true }); } catch { /* gone */ } }
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
  setTimeout(() => process.exit(0), 2000).unref();
}

const server = http.createServer((req, res) => { handle(req, res).catch(() => { try { send(res, 500, "text/plain", "error\n"); } catch { /* sent */ } }); });
server.requestTimeout = 60_000;
server.headersTimeout = 20_000;
server.listen(0, "127.0.0.1", () => {
  port = server.address().port;
  const address = `http://127.0.0.1:${port}/?t=${TOKEN}`;
  log(`The setup wizard listens on 127.0.0.1:${port} (this Mac only).`);
  if (OPEN) openInBrowser(address);
});
setInterval(() => {
  if (!run?.child && Date.now() - lastActivity > IDLE_MS) shutdown("nothing happened for a while");
}, Math.min(10_000, IDLE_MS / 2)).unref();
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => shutdown("stopped"));
