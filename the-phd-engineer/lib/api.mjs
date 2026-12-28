/**
 * The HTTPS client every command and hook uses to reach the dashboard.
 *
 * >>> RULE: EVERY request has a timeout. A hook that waits on a dead socket freezes Claude Code;
 * a CLI command that never returns is no better. A caller with a hard budget passes `deadline`
 * (epoch ms) and each request is given only what is left of it.
 *
 * >>> RULE: an answer that breaks off is a failed request, never an empty answer. Read as an empty one it
 * said "done, and nothing to tell": Claude got no brief, and a sync stopped with a TypeError (#card1410).
 * Only a request that is safe to repeat is sent again by itself: a read, or what the caller marks `repeat`.
 *
 * >>> RESTRICTION: the bearer token goes in the Authorization header and nowhere else — not in
 * a URL, not in an error. `ApiError.message` is built from the server's own `{ error }` text and
 * the path, never from request headers.
 *
 * >>> RESTRICTION: the server's text is printed by the CLI, so it goes through `printable()` first
 * (lib/log.mjs): a dashboard — even the one the person chose — never gets to put terminal escapes
 * or bidirectional overrides on their screen.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { printable } from "./log.mjs";
import { PACKAGE_ROOT } from "./paths.mjs";

let cachedVersion;
export function agentVersion() {
  if (cachedVersion) return cachedVersion;
  try { cachedVersion = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")).version || "0.0.0"; }
  catch { cachedVersion = "0.0.0"; }
  return cachedVersion;
}

export class ApiError extends Error {
  /**
   * @param {number} status HTTP status, or 0 when no whole answer arrived (`code` says why).
   * @param {boolean} neverLeft  sure that the dashboard has not seen it. Otherwise it may have carried it out.
   */
  constructor(message, { status = 0, code = "http", body = null, retryAfter = 0, neverLeft = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
    this.neverLeft = neverLeft;
  }
}

/** No network, no such address, nobody there, or a certificate this computer does not accept. */
const NEVER_LEFT = /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ENETDOWN|UND_ERR_CONNECT_TIMEOUT)$|CERT/;

/** The failure of a `fetch`, as an ApiError. `what` says which request it was. */
function noAnswer(e, what) {
  const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError", cause = e?.cause?.code || "";
  const why = timedOut ? "no answer in time" : cause || e?.cause?.message || e?.message || "network error";
  return new ApiError(`${what}: ${why}`, { code: timedOut ? "timeout" : "network", neverLeft: NEVER_LEFT.test(cause) });
}

/** The failure of reading an answer that had begun: cut on the way, too slow, or not the dashboard's (the sign-in page of a hotel's Wi-Fi). */
export function brokeOff(e, what) {
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return noAnswer(e, what);
  return new ApiError(`${what}: ${e instanceof SyntaxError ? "the answer was cut, or was not the dashboard's" : "the answer broke off"}`, { code: "network" });
}

/**
 * With this computer's sign-in use `clientFor` (lib/client.mjs), which says what follows when it is refused.
 * `device`: the id of this computer. An access key does not say where it is used, so without it "Mark offline" in Devices does not stop this computer (#card1569).
 * @param {{ url: string, token?: string, device?: string, timeoutMs?: number, deadline?: number, refused?: () => void }} opts
 */
export function createApi({ url, token = "", device = "", timeoutMs = 20_000, deadline = 0, refused = () => {} }) {
  const base = String(url || "").replace(/\/+$/, "");

  /**
   * `raw`: hand the answer over as it is, also a refusal. `"text"` and `"bytes"` read it whole
   * (→ `{ ok, status, headers, body }`), `true` leaves the reading to the caller.
   */
  async function once(method, endpoint, { body, bytes, form, query, timeoutMs: t, deadline: until = deadline, headers = {}, raw = false, auth = true } = {}) {
    if (!base) throw new ApiError("no dashboard URL configured", { code: "config" });
    let budget = t ?? timeoutMs;
    if (until) budget = Math.min(budget, until - Date.now());
    if (budget <= 0) throw new ApiError(`${method} ${endpoint}: out of time`, { code: "timeout", neverLeft: true });

    const qs = query ? "?" + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])) : "";
    const h = { accept: "application/json", "user-agent": `phd-agent/${agentVersion()} (node ${process.versions.node}; ${process.platform})`, ...headers };
    if (auth && token) { h.authorization = `Bearer ${token}`; if (device) h["x-phd-device"] = device; }
    let payload;
    if (form) { h["content-type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form).toString(); }
    else if (bytes !== undefined) { h["content-type"] = "application/octet-stream"; payload = bytes; }     // a Buffer, sent as it is
    else if (body !== undefined) { h["content-type"] = "application/json"; payload = JSON.stringify(body); }

    let res;
    try {
      res = await fetch(base + endpoint + qs, { method, headers: h, body: payload, signal: AbortSignal.timeout(Math.max(1, budget)), redirect: "follow" });
    } catch (e) { throw noAnswer(e, `${method} ${endpoint}`); }
    if (res.status === 401 && token && auth) refused();
    if (raw === true) return res;
    let data = null;
    try {
      data = raw === "bytes" ? Buffer.from(await res.arrayBuffer()) : await res.text();
      if (!raw) data = res.status === 204 ? null : JSON.parse(data);
    } catch (e) {
      // A refusal is one also in words that are not JSON (a proxy's page). But cut on the way it is no answer: only
      // its words say what comes next (409: from where to go on, 400: not approved yet, 403: merely paused).
      if (res.ok || !(e instanceof SyntaxError)) throw brokeOff(e, `${method} ${endpoint}`);
      data = null;
    }
    if (raw) return { ok: res.ok, status: res.status, headers: res.headers, body: data };
    if (!res.ok) {
      const said = data && typeof data === "object" ? (data.error_description || data.error || data.message) : null;
      // `code`: the server's own machine code (`unauthorized`, `forbidden`), or an OAuth error word
      // (`authorization_pending`, `slow_down`, …) — never a free-text message.
      const code = typeof data?.code === "string" ? data.code : typeof data?.error === "string" && /^[a-z_]{3,40}$/.test(data.error) ? data.error : "http";
      throw new ApiError(`${method} ${endpoint} → ${res.status}${said ? `: ${printable(said).slice(0, 300)}` : ""}`, { status: res.status, code, body: data, retryAfter: Number(res.headers.get("retry-after")) || 0 });
    }
    return data;
  }

  async function request(method, endpoint, { repeat = method === "GET", ...how } = {}) {
    try { return await once(method, endpoint, how); }
    catch (e) {
      // a line that broke is tried once more, at once; a computer without a network, or a silent dashboard, is not
      if (!repeat || e.code !== "network" || e.neverLeft) throw e;
      return await once(method, endpoint, how);
    }
  }

  return {
    url: base,
    hasToken: !!token,
    request,
    get: (p, o) => request("GET", p, o),
    post: (p, body, o) => request("POST", p, { ...o, body }),
    put: (p, body, o) => request("PUT", p, { ...o, body }),
    patch: (p, body, o) => request("PATCH", p, { ...o, body }),
    del: (p, o) => request("DELETE", p, o),
  };
}

/**
 * Somebody marked this computer offline in Devices. It passes: nothing about the computer or its sessions is wrong.
 * The status says nothing: 403, or 423 where an older phd would keep a 403 for good (`pausedStatus` in the dashboard's
 * policy.ts). Until December 2026 the dashboard sent the sentence alone, without the code.
 */
export const isPaused = (e) => e?.code === "device_paused" || (e?.status === 403 && /^device is offline\b/i.test(e.body?.error ?? ""));
/** With one of these there is no use in asking for the next folder. */
export const hopeless = (e) => e?.status === 401 || isPaused(e) || e?.neverLeft === true;

/**
 * What the disk of this computer answers, in words. Node says "EACCES: permission denied, open '…'". A Mac answers EPERM as well when the
 * person has not allowed the terminal to open Desktop, Documents or Downloads.
 */
const LOCKED = "The folder belongs to another user of this computer, or it is locked";
const DISK = {
  EACCES: LOCKED, EROFS: "This disk can only be read", ENOSPC: "The disk of this computer is full",
  EPERM: process.platform === "darwin" ? "It is locked, or your terminal may not open it. To allow that, open System Settings, Privacy & Security, Files & Folders" : LOCKED,
};
/** A program that does not start and a port that is taken have the same codes. */
export const fromDisk = (e) => !(e instanceof ApiError) && Object.hasOwn(DISK, e?.code ?? "") && !/^(spawn|connect|listen|bind)/.test(e.syscall ?? "spawn");

/** The project that `.phd.json` names is in the Bin, or was removed for good. `phd link --all` says the same of a service. A 404 without these words is a dashboard that does not know the question. */
export const isGone = (e) => e instanceof ApiError && e.status === 404 && /^(project not found|no such project)$/i.test(e.body?.error ?? "");
export const GONE = { what: "the project of this folder is not in the dashboard any more", way: 'take it back from the Bin there. For another one: phd link --project <ref>, or phd link --create "<name>". If the link was a mistake: phd unlink' };

/** The dashboard takes pages only from the folder that is linked on this computer. Its sentences for a computer without one, and for another folder (docs/sync/route.ts there). */
export const notLinkedHere = (e) => e.status === 403 && /^link (the project|this checkout) on this device\b/i.test(e.body?.error ?? "");

/** Turn any failure into one short, token-free sentence with the next step. */
export function explain(e) {
  if (fromDisk(e)) return `phd cannot use ${e.path ? printable(e.path) : "a file"}. ${DISK[e.code]}`;
  if (!(e instanceof ApiError)) return e?.message || String(e);
  if (e.status === 401) return "the dashboard did not accept this machine's token — run `phd login`";
  // >>> WHY before the general 403: a paused device is refused whatever its token may do. Told to
  // sign in again, a person would do so and be refused again; only Resume in Devices helps.
  if (isPaused(e)) return printable(e.body.error).slice(0, 300);
  if (notLinkedHere(e)) return `the dashboard does not know ${e.folder ? `the folder ${printable(e.folder)}` : "this folder"} for the project — run \`phd link\` in it`;
  if (e.status === 403) return `${printable(e.body?.error).slice(0, 300) || "this token is not allowed to do that"} — sign in again with \`phd login\` (it asks for read + write)`;
  if (e.status === 404 && /unknown device/i.test(e.body?.error ?? "")) return "the dashboard does not know this device — run `phd login`";
  if (isGone(e)) return `${GONE.what} — ${GONE.way}`;
  if (e.neverLeft) return `cannot reach the dashboard (${e.message}) — check the URL with \`phd doctor\``;
  if (e.code === "network" || e.code === "timeout") return `the dashboard's answer did not arrive (${e.message}) — try again; \`phd doctor\` checks the connection`;
  return e.message;
}
