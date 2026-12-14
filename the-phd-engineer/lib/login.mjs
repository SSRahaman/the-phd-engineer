/**
 * `phd login` — the OAuth 2.0 device authorization grant (RFC 8628, cloud-contract §3.2).
 *
 *   POST /api/oauth/device/code  → a short code to show and an address to open
 *   the person approves in a browser, on ANY device
 *   POST /api/oauth/token        → polled until it answers with the `phd_dev_…` token
 *
 * >>> WHY this grant: the machine running Claude Code is often a server over SSH with no browser.
 * The code is typed (or the link opened) wherever the person happens to be signed in, and no
 * secret is ever pasted into a terminal — so none lands in shell history.
 *
 * >>> RESTRICTION: the token this returns is handed straight to `saveConfig` by the caller. It is
 * never printed, and nothing here logs a response body.
 *
 * >>> RESTRICTION (the address to open): `verification_uri_complete` is whatever the server sent.
 * A hostile or compromised dashboard — or one a cloned repository suggested — could send
 * `https://evil/a&calc`, a `file:` URL, or a custom protocol. So the agent opens it by itself
 * ONLY when it is exactly the dashboard's own `/activate` page (`openableVerificationUrl`), and
 * on Windows never through `cmd.exe`, whose parser treats `&` `|` `^` as commands even inside a
 * URL: `rundll32 url.dll,FileProtocolHandler` takes the URL as one plain argument. Anything else
 * is only printed, with terminal control characters removed (`printable`).
 */
import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { ApiError } from "./api.mjs";
import { Fail } from "./log.mjs";

const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const USER_CODE_QUERY = /^\?code=[A-Za-z0-9-]{1,32}$/;

/** A string from the server, safe to print: no escape sequences that could restyle or relink the terminal. */
export const printable = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "");

/**
 * `uri` when it is the sign-in page of the dashboard being logged in to — http(s), the same
 * origin, the path `/activate` (under the dashboard's base path, if it has one), at most a
 * `?code=…` — and null for anything else.
 */
export function openableVerificationUrl(uri, dashboardUrl) {
  let u, d;
  try { u = new URL(String(uri ?? "")); d = new URL(String(dashboardUrl ?? "")); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.origin !== d.origin || u.username || u.password || u.hash) return null;
  const base = d.pathname.replace(/\/+$/, "");
  if (u.pathname !== "/activate" && u.pathname !== `${base}/activate`) return null;
  if (u.search && !USER_CODE_QUERY.test(u.search)) return null;
  return u.href;
}

/** The program that opens a URL on this platform, and its arguments. Never a shell. */
export function browserCommand(url, platform = process.platform) {
  if (platform === "darwin") return ["open", [url]];
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return ["xdg-open", [url]];
}

/**
 * Best-effort: open the dashboard's sign-in page in the default browser. Never throws, never
 * waits. → false (and nothing is started) when `url` is not that page: the caller prints it instead.
 */
export function openBrowser(url, dashboardUrl) {
  const safe = openableVerificationUrl(url, dashboardUrl);
  if (!safe) return false;
  try {
    const [cmd, args] = browserCommand(safe);
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch { return false; }
}

/**
 * @param {object} o
 * @param {ReturnType<import("./api.mjs").createApi>} o.api   a client for the dashboard (no token needed)
 * @param {(info: { userCode: string, uri: string, uriComplete: string, expiresIn: number }) => void} o.onCode
 * @param {(ms: number) => Promise<void>} [o.sleep]   injectable for tests
 * @param {() => number} [o.now]
 * @returns {Promise<{ token: string, scope: string, deviceName: string }>}
 */
export async function deviceLogin({ api, onCode, sleep = realSleep, now = Date.now }) {
  let start;
  try {
    start = await api.post("/api/oauth/device/code", { client_name: `phd on ${hostname()}`.slice(0, 80), scope: "read write" }, { auth: false });
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) throw new Fail("too many sign-in attempts from this address", { fix: `wait ${e.retryAfter ? `${Math.ceil(e.retryAfter / 60)} min` : "a while"}, then run: phd login` });
    if (e instanceof ApiError && e.status === 404) throw new Fail(`${api.url} does not look like a PhD Engineer dashboard (no /api/oauth/device/code)`, { fix: "phd login --url https://<your dashboard>" });
    throw e;
  }
  if (!start?.device_code || !start?.user_code) throw new Fail("the dashboard did not return a device code");
  onCode({ userCode: start.user_code, uri: start.verification_uri, uriComplete: start.verification_uri_complete || start.verification_uri, expiresIn: Number(start.expires_in) || 900 });

  // RFC 8628 §3.5: honour `interval`; never poll faster than once a second whatever a server says.
  let interval = Math.max(1, Number(start.interval) || 5);
  const deadline = now() + (Number(start.expires_in) || 900) * 1000;
  let networkFailures = 0;

  while (now() < deadline) {
    await sleep(interval * 1000);
    try {
      const r = await api.request("POST", "/api/oauth/token", { form: { grant_type: GRANT, device_code: start.device_code }, auth: false });
      // `device_name`: the name the approver typed in the browser, when they typed one.
      if (typeof r?.access_token === "string" && r.access_token) return { token: r.access_token, scope: typeof r.scope === "string" ? r.scope : "", deviceName: typeof r.device_name === "string" ? r.device_name.trim().slice(0, 120) : "" };
      throw new Fail("the dashboard answered without a token");
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.code === "authorization_pending") continue;
      if (e.code === "slow_down") { interval += 5; if (e.retryAfter) await sleep(Math.min(e.retryAfter, 60) * 1000); continue; }
      if (e.code === "expired_token") throw new Fail("the code expired before it was approved", { fix: "phd login" });
      if (e.code === "access_denied") throw new Fail("the sign-in was declined in the browser", { fix: "phd login" });
      if (e.code === "invalid_grant") throw new Fail("the dashboard no longer recognises this sign-in attempt", { fix: "phd login" });
      if ((e.code === "network" || e.code === "timeout" || e.status >= 500) && ++networkFailures <= 5) continue;   // a blip while waiting is not a failed login
      throw e;
    }
  }
  throw new Fail("the code expired before it was approved", { fix: "phd login" });
}
