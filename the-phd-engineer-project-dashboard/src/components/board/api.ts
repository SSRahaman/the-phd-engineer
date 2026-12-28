import { MAX_UPLOAD_BODY, tooLargeText } from "@/lib/auth/policy";
import { refused } from "@/lib/liveConnection";

/*
  The board's calls to the card API. One helper so every call sends JSON the same way and no
  caller has to remember that a failed fetch throws while a failed request does not.
*/

import { PROJECT_GONE } from "@/lib/projectGone";

/** When to stop waiting: a line that hangs gives no error of its own. The server's slowest start is about 10 seconds. */
export const LIMIT_MS = 30_000;

/** The same for what the server works on for long: a project with all that is in it, the whole Bin. */
export const LONG_MS = 5 * 60_000;

/** `late`: nobody had answered when the time was over. Without it, status 0 means that the line broke off, often at once. */
export interface Reply<T = unknown> { ok: boolean; status: number; data: T | null; error: string | null; late?: boolean }

/** `limit`: longer where the server has much to do first. Given up too early, a delete is called failed and happens all the same. */
export async function send<T = unknown>(method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown, limit = LIMIT_MS): Promise<Reply<T>> {
  try {
    const res = await fetch(url, {
      method,
      // A short request goes on when the page is closed in that moment. The browser takes 64 KB of these together, no more.
      keepalive: JSON.stringify(body ?? "").length < 15_000,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(limit),
    });
    if (res.status === 401) refused();
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    return { ok: res.ok, status: res.status, data: res.ok ? data : null, error: res.ok ? null : data?.error ?? null };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: null, late: e instanceof DOMException && e.name === "TimeoutError" };
  }
}

/**
 * Sends one file as it is. No time limit: a large one takes minutes on a slow line. One over the limit is not sent: the
 * host in front of the dashboard refuses it with a page of its own, and nobody would learn the limit (#card1655).
 */
export async function sendFile<T = unknown>(url: string, file: File, type = file.type || "application/octet-stream"): Promise<Reply<T>> {
  if (file.size > MAX_UPLOAD_BODY) return { ok: false, status: 413, data: null, error: tooLargeText(MAX_UPLOAD_BODY, file.size) };
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": type }, body: file });
    if (res.status === 401) refused();
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    return { ok: res.ok, status: res.status, data: res.ok ? data : null, error: res.ok ? null : data?.error ?? null };
  } catch { return { ok: false, status: 0, data: null, error: null }; }
}

/** A reason for a person is a whole sentence ("This folder was deleted meanwhile. Choose another folder."). "card not found" is for programs. */
const forPerson = (reason: string | null): reason is string => !!reason && /^[A-Z].*\.$/.test(reason);

/**
 * `failure`, or the server's own reason alone where it has one: a name is taken, the folder was deleted. What it says of an ended
 * sign-in is meant for programs, and so are most of its answers "not allowed" and "not found".
 */
export const refusal = (what: string, reply: Reply): string =>
  reply.error && reply.status !== 401 && (![403, 404].includes(reply.status) || forPerson(reply.error)) ? reply.error : failure(what, reply);

/**
 * What to tell the person when a request did not go through: what happened, then what to do.
 * >>> RULE: what the server refused as it stands is told in its own words (#card1796). They name the text and say by how much it is
 * too long. "It is too large" left the person guessing which of ten fields to shorten.
 */
export function failure(what: string, reply: Reply): string {
  if (reply.error === PROJECT_GONE) return PROJECT_GONE;
  if (reply.status === 0) return `${what} The server could not be reached. Check the connection and try again.`;
  if (reply.status === 401) return `${what} Your sign-in has ended. Sign in again.`;
  if (reply.status === 403) return `${what} You do not have permission for this.`;
  if (reply.status === 404) return `${what} This was deleted meanwhile. Copy any text you need, then load the page again.`;
  if (reply.status === 409) return `${what} Someone changed it after you began. Choose which text to keep.`;
  // `what` has said already that nothing was saved.
  if ([400, 413].includes(reply.status) && forPerson(reply.error)) return `${what} ${reply.error.replace(" Nothing was saved.", "")}`;
  if (reply.status === 413) return `${what} It is too large to save. Shorten it or remove an image.`;
  return `${what} Try again.`;
}
