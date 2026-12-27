/**
 * Who this machine is and which dashboard it talks to: `~/.config/phd/config.json`
 * `{ url, token, deviceId, deviceName }`, overridable by `PHD_URL` / `PHD_TOKEN`.
 *
 * >>> RESTRICTION (the token): written with mode 0600 in a 0700 directory, never returned by a
 * function whose result is printed, never passed as a command-line argument (argv is visible to
 * every local user through `ps`). `describeToken()` is the ONLY thing allowed to talk about it,
 * and it names the KIND of token, not one character of its value.
 *
 * >>> RESTRICTION (which dashboard this machine talks to, and as whom): the URL and the token come
 * ONLY from places the USER chose — the environment, their own config file, or the legacy files
 * in their home folder. Never from a file in the working tree: `.phd.json` and the legacy
 * `tpe-api-key.json` are written by whoever committed them. A repo file that could supply the
 * URL (or a key to go with it) would let a cloned repository point the hooks, `phd mcp`,
 * `phd setup` and `phd login` at its author's server, and every prompt and transcript would go
 * there. So `tpe-api-key.json` is no longer read at all: the dashboard never writes one any more,
 * and the keys it held were not carried over to the cloud edition (the dashboard's
 * scripts/import-sqlite.mjs), so nothing that still works depends on it. `findLegacyKeyFile()`
 * only lets `phd status` / `phd doctor` say that one was found and ignored.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { configDir, configFile, home } from "./paths.mjs";
import { Fail, printable } from "./log.mjs";

export function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

/** Write JSON atomically (temp file + rename) so a crash never leaves half a file behind. */
export function writeJsonFile(file, data, mode) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", mode ? { mode } : undefined);
  renameSync(tmp, file);
  if (mode) { try { chmodSync(file, mode); } catch { /* Windows has no POSIX modes */ } }
}

export function readConfigFile(env = process.env) {
  const c = readJsonFile(configFile(env));
  return c && typeof c === "object" && !Array.isArray(c) ? c : {};
}

/** Merge `patch` into config.json. A `null` value removes the key. */
export function saveConfig(patch, env = process.env) {
  const dir = configDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* Windows */ }
  const next = { ...readConfigFile(env) };
  for (const [k, v] of Object.entries(patch)) { if (v === null || v === undefined) delete next[k]; else next[k] = v; }
  writeJsonFile(configFile(env), next, 0o600);
  return next;
}

/** `https://host[/base]` with no trailing slash. Throws on anything that is not http(s). */
export function normalizeUrl(input) {
  let s = String(input ?? "").trim();
  if (!s) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = (/^(localhost|127\.|\[::1\])/i.test(s) ? "http://" : "https://") + s;
  let u;
  try { u = new URL(s); } catch { throw new Fail(`not a URL: ${shownText(input)}`); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Fail(`the dashboard URL must be http(s): ${shownText(input)}`);
  // A credential typed into the URL would end up in config.json and in every log line.
  u.username = ""; u.password = ""; u.search = ""; u.hash = "";
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

export function sameDashboard(a, b) {
  try { return new URL(normalizeUrl(a)).origin.toLowerCase() === new URL(normalizeUrl(b)).origin.toLowerCase(); }
  catch { return false; }
}

/**
 * The nearest legacy per-project key file walking up from `dir` — its PATH only. It is never read:
 * see the RESTRICTION above. `phd status` / `phd doctor` name it so the person knows to sign in.
 */
export function findLegacyKeyFile(dir) {
  let cur = path.resolve(dir || ".");
  for (let i = 0; i < 40; i++) {
    const f = path.join(cur, "tpe-api-key.json");
    if (existsSync(f)) return f;
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

/** Any text, cut and quoted, with control and bidirectional characters removed first (lib/log.mjs). */
const shownText = (input) => JSON.stringify(printable(input).slice(0, 200));

/**
 * A URL from a file someone else wrote, made safe to print (no terminal escapes, no credential).
 * >>> `normalizeUrl` gives plain ASCII (the URL parser percent-encodes the rest). When it refuses
 * the text, the raw string is printed quoted — and only after `printable()`, because
 * `JSON.stringify` escapes C0 controls but keeps C1 (U+009B acts as ESC [) and bidi overrides.
 */
export function shownUrl(input) {
  try { return normalizeUrl(input) || "(none)"; } catch { return shownText(input); }
}

/**
 * Resolve the credentials for this run. Order (first hit wins, per field):
 *   env PHD_URL / PHD_TOKEN → config.json (`phd login`) → the pre-cloud sources in the user's own
 *   environment and home folder, kept so an old setup keeps working: PHD_DASHBOARD_URL /
 *   PHD_API_TOKEN and ~/.the-phd-engineer/config.json. Nothing in the working tree is consulted.
 * `sources` says where each came from — `phd status` / `phd doctor` show that, never the value.
 *
 * >>> RESTRICTION (which URL a STORED token may go to): a token kept in a file was issued by the
 * dashboard named in that same file. It is used only when the URL chosen for this run is that
 * dashboard (`sameDashboard`). `PHD_URL=https://elsewhere phd …` on a signed-in machine would
 * otherwise send the team's device token to `elsewhere` on the first request. A token from the
 * environment (PHD_TOKEN, PHD_API_TOKEN) was put there by the person together with the URL, so it
 * goes with whichever URL wins.
 */
export function loadConfig({ env = process.env } = {}) {
  const file = readConfigFile(env);
  const legacyHome = readJsonFile(path.join(home(env), ".the-phd-engineer", "config.json")) ?? {};
  const pick = (...candidates) => candidates.find(([v, , usable = true]) => typeof v === "string" && v.trim() && usable) ?? ["", null];

  let [url, urlFrom] = pick([env.PHD_URL, "env PHD_URL"], [file.url, "config"], [env.PHD_DASHBOARD_URL, "env PHD_DASHBOARD_URL (legacy)"], [legacyHome.dashboardUrl, "~/.the-phd-engineer/config.json (legacy)"]);
  try { url = normalizeUrl(url); } catch { url = ""; urlFrom = null; }
  const issuedFor = (where) => typeof where === "string" && !!url && sameDashboard(where, url);
  const [token, tokenFrom] = pick(
    [env.PHD_TOKEN, "env PHD_TOKEN"],
    [file.token, "config", issuedFor(file.url)],
    [env.PHD_API_TOKEN, "env PHD_API_TOKEN (legacy)"],
    [legacyHome.apiToken, "~/.the-phd-engineer/config.json (legacy)", issuedFor(legacyHome.dashboardUrl)],
  );
  return {
    url, token: token.trim(),
    deviceId: typeof file.deviceId === "string" ? file.deviceId : "",
    deviceName: typeof file.deviceName === "string" && file.deviceName ? file.deviceName : hostname(),
    // The person's choices about library skills on this machine (`phd skills auto off`, `phd skills
    // remove`). They live HERE and not in state.json because state.json may be deleted at any time.
    skillsAuto: file.skillsAuto !== false,
    skillsDeclined: Array.isArray(file.skillsDeclined) ? file.skillsDeclined.filter((n) => typeof n === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(n)).slice(0, 200) : [],
    sources: { url: urlFrom, token: tokenFrom },
  };
}

/**
 * This machine's stable identity. Generated ONCE and kept across `phd logout` / `phd login`, so
 * the dashboard keeps showing one "laptop" instead of a new device per sign-in.
 * Shape: `dev_` + 24 hex — inside the server's `/^[A-Za-z0-9._-]{6,80}$/` (the same pattern on every endpoint).
 */
export function ensureDeviceIdentity(env = process.env, name) {
  const file = readConfigFile(env);
  const patch = {};
  if (!/^[A-Za-z0-9._-]{6,80}$/.test(file.deviceId ?? "")) patch.deviceId = "dev_" + randomBytes(12).toString("hex");
  if (name?.trim()) patch.deviceName = name.trim().slice(0, 120);
  else if (!file.deviceName) patch.deviceName = hostname().slice(0, 120);
  const next = Object.keys(patch).length ? saveConfig(patch, env) : file;
  return { deviceId: next.deviceId, deviceName: next.deviceName };
}

/** What KIND of token is configured — the only thing about a token that may be shown. */
export function describeToken(token) {
  if (!token) return "none";
  if (token.startsWith("phd_dev_")) return "device token";
  if (token.startsWith("phd_at_")) return "OAuth access token";
  if (token.startsWith("phd_rt_")) return "OAuth refresh token (not usable as a bearer)";
  if (token.startsWith("phd_")) return "API token";
  return "token (unrecognised format)";
}

/** Throw the same actionable error everywhere a command needs a signed-in device. */
export function requireLogin(cfg) {
  if (!cfg.url) throw new Fail("no dashboard URL configured", { fix: "phd login --url https://<your dashboard>" });
  if (!cfg.token) throw new Fail("this machine is not signed in", { fix: `phd login --url ${cfg.url}` });
  return cfg;
}
