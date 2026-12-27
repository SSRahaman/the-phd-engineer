/*
  The sign-in and Access pages' calls to the server. One helper, so every call sends JSON the same
  way, a failed fetch and a refused request come back in one shape, and the wording of a refusal
  is decided in one place.
*/

import { refused } from "@/lib/liveConnection";

export interface Reply<T = unknown> {
  ok: boolean;
  /** 0 = the server was not reached */
  status: number;
  data: T | null;
  /** the server's own message for a refusal */
  error: string | null;
  code: string | null;
  /** seconds until a throttled request may be tried again (429 only) */
  retryAfter: number | null;
}

export async function request<T = unknown>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<Reply<T>> {
  try {
    const res = await fetch(url, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as (T & { error?: unknown; code?: unknown }) | null;
    const wait = Number(res.headers.get("retry-after"));
    const code = !res.ok && typeof data?.code === "string" ? data.code : null;
    if (code === "unauthorized") refused();   // by the code, not by the 401: a wrong password is one too
    return {
      ok: res.ok,
      status: res.status,
      data: res.ok ? data : null,
      error: !res.ok && typeof data?.error === "string" ? data.error : null,
      code,
      retryAfter: res.status === 429 && Number.isFinite(wait) && wait > 0 ? wait : null,
    };
  } catch {
    return { ok: false, status: 0, data: null, error: null, code: null, retryAfter: null };
  }
}

/** The server's words as one sentence: a capital first letter and a full stop, nothing else changed. */
export function sentence(text: string): string {
  const s = text.trim();
  if (!s) return s;
  const head = s.charAt(0).toUpperCase() + s.slice(1);
  return /[.!?]$/.test(head) ? head : `${head}.`;
}

const clock = (d: Date): string => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/**
 * What to tell the person when a request did not go through: what happened, then what to do.
 *
 * >>> RULE: a refusal from the sign-in routes is shown in the server's words. They are written so
 * that "no such account" and "wrong password" read the same; rewording them here could undo that.
 * >>> A throttled request (429) also says WHEN to come back, from `Retry-After` — "in 12 min"
 * alone makes the person do the arithmetic.
 */
export function explain(reply: Reply, what: string): string {
  if (reply.status === 0) return `${what} The server could not be reached. Check the connection and try again.`;
  if (reply.status === 429) {
    const head = (reply.error ?? "Too many attempts").split(" — ")[0].trim();
    if (!reply.retryAfter) return reply.error ? sentence(reply.error) : `${head}. Try again later.`;
    const mins = Math.ceil(reply.retryAfter / 60);
    return `${head}. Try again in ${mins} min, at ${clock(new Date(Date.now() + reply.retryAfter * 1000))}.`;
  }
  // The proxy's 401 is written for a program ("send an access token as…"); a person needs the other half.
  if (reply.code === "unauthorized") return "Your sign-in has ended. Reload the page and sign in again.";
  if (reply.code === "csrf") return `${what} The request did not come from this page. Reload it and try again.`;
  if (reply.error) return sentence(reply.error);
  return `${what} Try again.`;
}
