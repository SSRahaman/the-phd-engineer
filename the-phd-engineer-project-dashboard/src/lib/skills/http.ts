import "server-only";
import { BodyError, caller, fail, json } from "../api";
import { hasScope, type Principal } from "../auth/principal";
import { SkillError, skillError } from "./contract";
import type { Viewer, Who } from "./service";

/**
 * What every skills route shares: who is asking, what they may see, and how an error is answered.
 * Kept here so the routes stay a few lines each and cannot disagree with one another.
 */

/** What this caller may see and do. A token never publishes, whatever its permissions. */
export function viewerOf(p: Principal): Viewer {
  const canWrite = hasScope(p, "write");
  return { canWrite, canPublish: canWrite && p.kind !== "token" };
}

/** Who is acting, for the record: "ai" for anything that presents a token, "you" for a person. */
export function whoOf(p: Principal): Who {
  return { by: p.kind === "token" ? "ai" : "you", name: p.name, userId: p.userId };
}

/** The key an upload session is owned by: this token, this person, or the local owner. */
export function ownerKey(p: Principal): string {
  if (p.kind === "token") return `t:${p.tokenId ?? "unknown"}`;
  return p.userId ? `u:${p.userId}` : "local";
}

/**
 * A person signed in at the dashboard with write permission — or the Response to send back.
 * >>> RULE: publishing, rejecting, deleting, restoring and the per-skill settings are a person's
 * decisions. A token gets 403 `person_required`, and is told its change is safe and waiting.
 */
export async function personCaller(req: Request): Promise<Principal | Response> {
  const p = await caller(req, "write");
  if (p instanceof Response) return p;
  if (p.kind === "token") {
    return json({ error: "Only a person signed in at the dashboard can do this. A change sent with a token is saved and waits for them.", code: "person_required" }, 403);
  }
  return p;
}

/** Run a handler; a SkillError or a refused body becomes its proper 4xx with a plain message. */
export async function skillRoute(fn: () => Promise<Response>): Promise<Response> {
  try { return await fn(); } catch (e) {
    if (e instanceof SkillError) return json(e.body(), e.status);
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}

/** A whole number from the query string, or undefined when it is not given. */
export function intParam(url: URL, key: string, min = 0): number | undefined {
  const raw = url.searchParams.get(key);
  if (raw === null || raw === "") return undefined;
  const n = Number(raw);
  if (!/^\d{1,15}$/.test(raw) || !Number.isSafeInteger(n) || n < min) throw skillError("bad_request", `${key} is a whole number${min > 0 ? ` from ${min}` : ""}.`);
  return n;
}

/** `{ seq }` from a JSON body. */
export function seqOf(body: unknown): number {
  const seq = typeof body === "object" && body !== null ? (body as Record<string, unknown>).seq : undefined;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) throw skillError("bad_request", 'Send the version to act on as { "seq": <number> }.');
  return seq;
}

export const ETAG_HEADERS = { "cache-control": "private, no-cache" } as const;

/** Does the request already hold this version? (`If-None-Match` against a strong ETag) */
export function notModified(req: Request, etag: string): boolean {
  const have = req.headers.get("if-none-match");
  return Boolean(have && have.split(",").some((t) => t.trim().replace(/^W\//, "") === etag));
}
