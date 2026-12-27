import { refused } from "@/lib/liveConnection";

/*
  The board's calls to the card API. One helper so every call sends JSON the same way and no
  caller has to remember that a failed fetch throws while a failed request does not.
*/

import { PROJECT_GONE } from "@/lib/projectGone";

/** When to stop waiting: a line that hangs gives no error of its own. The server's slowest start is about 10 seconds. */
export const LIMIT_MS = 30_000;

export interface Reply<T = unknown> { ok: boolean; status: number; data: T | null; error: string | null }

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
  } catch {
    return { ok: false, status: 0, data: null, error: null };
  }
}

/** What to tell the person when a request did not go through: what happened, then what to do. */
export function failure(what: string, reply: Reply): string {
  if (reply.error === PROJECT_GONE) return PROJECT_GONE;
  if (reply.status === 0) return `${what} The server could not be reached. Check the connection and try again.`;
  if (reply.status === 401) return `${what} Your sign-in has ended. Sign in again.`;
  if (reply.status === 403) return `${what} You do not have permission for this.`;
  if (reply.status === 404) return `${what} This was deleted meanwhile. Copy any text you need, then load the page again.`;
  if (reply.status === 409) return `${what} Someone changed it after you began. Choose which text to keep.`;
  if (reply.status === 413) return `${what} It is too large to save. Shorten it or remove an image.`;
  return `${what} Try again.`;
}
