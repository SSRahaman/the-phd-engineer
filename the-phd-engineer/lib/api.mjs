/**
 * The HTTPS client every command and hook uses to reach the dashboard.
 *
 * >>> RULE: EVERY request has a timeout. A hook that waits on a dead socket freezes Claude Code;
 * a CLI command that never returns is no better. A caller with a hard budget passes `deadline`
 * (epoch ms) and each request is given only what is left of it.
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
  /** @param {number} status HTTP status, or 0 when no response arrived (`code` says why). */
  constructor(message, { status = 0, code = "http", body = null, retryAfter = 0 } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

/**
 * @param {{ url: string, token?: string, timeoutMs?: number, deadline?: number }} opts
 */
export function createApi({ url, token = "", timeoutMs = 20_000, deadline = 0 }) {
  const base = String(url || "").replace(/\/+$/, "");

  async function request(method, endpoint, { body, bytes, form, query, timeoutMs: t, headers = {}, raw = false, auth = true } = {}) {
    if (!base) throw new ApiError("no dashboard URL configured", { code: "config" });
    let budget = t ?? timeoutMs;
    if (deadline) budget = Math.min(budget, deadline - Date.now());
    if (budget <= 0) throw new ApiError(`${method} ${endpoint}: out of time`, { code: "timeout" });

    const qs = query ? "?" + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])) : "";
    const h = { accept: "application/json", "user-agent": `phd-agent/${agentVersion()} (node ${process.versions.node}; ${process.platform})`, ...headers };
    if (auth && token) h.authorization = `Bearer ${token}`;
    let payload;
    if (form) { h["content-type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form).toString(); }
    else if (bytes !== undefined) { h["content-type"] = "application/octet-stream"; payload = bytes; }     // a Buffer, sent as it is
    else if (body !== undefined) { h["content-type"] = "application/json"; payload = JSON.stringify(body); }

    let res;
    try {
      res = await fetch(base + endpoint + qs, { method, headers: h, body: payload, signal: AbortSignal.timeout(Math.max(1, budget)), redirect: "follow" });
    } catch (e) {
      const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
      const why = timedOut ? `no answer within ${Math.round(budget)} ms` : (e?.cause?.code || e?.cause?.message || e?.message || "network error");
      throw new ApiError(`${method} ${endpoint}: ${why}`, { code: timedOut ? "timeout" : "network" });
    }
    if (raw) return res;
    const text = await res.text().catch(() => "");
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    if (!res.ok) {
      const said = data && typeof data === "object" ? (data.error_description || data.error || data.message) : null;
      // `code`: the server's own machine code (`unauthorized`, `forbidden`), or an OAuth error word
      // (`authorization_pending`, `slow_down`, …) — never a free-text message.
      const code = typeof data?.code === "string" ? data.code : typeof data?.error === "string" && /^[a-z_]{3,40}$/.test(data.error) ? data.error : "http";
      throw new ApiError(`${method} ${endpoint} → ${res.status}${said ? `: ${printable(said).slice(0, 300)}` : ""}`, { status: res.status, code, body: data, retryAfter: Number(res.headers.get("retry-after")) || 0 });
    }
    return data;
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
    /** A copy bound to a hard deadline (hooks). */
    withDeadline: (d) => createApi({ url: base, token, timeoutMs, deadline: d }),
  };
}

/** Turn any failure into one short, token-free sentence with the next step. */
export function explain(e) {
  if (!(e instanceof ApiError)) return e?.message || String(e);
  if (e.status === 401) return "the dashboard did not accept this machine's token — run `phd login`";
  // >>> WHY before the general 403: a paused device is refused whatever its token may do. Told to
  // sign in again, a person would do so and be refused again; only Resume in Devices helps.
  if (e.status === 403 && /^device is offline\b/i.test(e.body?.error ?? "")) return printable(e.body.error).slice(0, 300);
  if (e.status === 403) return `${printable(e.body?.error).slice(0, 300) || "this token is not allowed to do that"} — sign in again with \`phd login\` (it asks for read + write)`;
  if (e.status === 404 && /unknown device/i.test(e.body?.error ?? "")) return "the dashboard does not know this device — run `phd login`";
  if (e.code === "network" || e.code === "timeout") return `cannot reach the dashboard (${e.message}) — check the URL with \`phd doctor\``;
  return e.message;
}
