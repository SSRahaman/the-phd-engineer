import "server-only";
import { actorOf, BodyError, caller, fail, json } from "../api";
import { hasScope, type Principal } from "../auth/principal";
import { SkillError, skillError } from "./contract";
import type { Viewer, Who } from "./service";

/**
 * What every skills route shares: who is asking, what they may see, and how an error is answered.
 * Kept here so the routes stay a few lines each and cannot disagree with one another.
 */

/**
 * Is this the workspace's owner, signed in at the dashboard?
 * A dashboard with no sign-in has one user, the person at the machine, and they are its owner
 * (`localPrincipal`). A token is never the owner, even one the owner made.
 */
export function isOwnerPerson(p: Principal): boolean {
  return p.kind !== "token" && p.role === "owner";
}

/** What this caller may see and do. Only the owner publishes: never a member, never a token. */
export function viewerOf(p: Principal): Viewer {
  const canWrite = hasScope(p, "write");
  return { canWrite, canPublish: canWrite && isOwnerPerson(p) };
}

/**
 * What this caller may see ON THIS REQUEST. `?published=1` narrows any caller to what a read-only
 * one sees: the published version, or nothing.
 *
 * >>> WHY: a caller who may write can also read a version that still waits for the owner — that is
 * how a change is reviewed. But a version nobody approved must never be FOLLOWED: it may have come
 * from a leaked token. So everything that hands a skill to Claude as instructions (the MCP read
 * tools, the CLI's install and update) asks with `published=1`, whatever its own permissions.
 * >>> RULE: the flag only ever narrows. There is no flag that widens what a caller sees.
 */
export function viewerFor(p: Principal, req: Request): Viewer {
  if (new URL(req.url).searchParams.get("published") === "1") return { canWrite: false, canPublish: false };
  return viewerOf(p);
}

/** Who is acting, for the record: "ai" for anything that presents a token, "you" for a person. */
export function whoOf(p: Principal): Who {
  return { by: p.kind === "token" ? "ai" : "you", name: p.name, userId: p.userId, owner: isOwnerPerson(p) };
}

/**
 * Who is SENDING a version on this request — the same as `whoOf`, except that two more things make
 * it Claude's: a token presented to an open local dashboard (`actorOf`, the rule the card history
 * already uses), and `?ai=1`, which the MCP tool always sends.
 *
 * >>> WHY `?ai=1`: on a local dashboard with no sign-in, a call from Claude over MCP arrives as
 * the machine's owner. Without the flag, a skill Claude wrote would publish itself — the one thing
 * this library promises never happens.
 * >>> RULE: like `published=1`, the flag only narrows. Nothing a request says can make it a person's.
 */
export function whoFor(p: Principal, req: Request): Who {
  const ai = p.kind === "token" || actorOf(req) === "ai" || new URL(req.url).searchParams.get("ai") === "1";
  return { by: ai ? "ai" : "you", name: p.name, userId: p.userId, owner: !ai && isOwnerPerson(p) };
}

/** The key an upload session is owned by: this token, this person, or the local owner. */
export function ownerKey(p: Principal): string {
  if (p.kind === "token") return `t:${p.tokenId ?? "unknown"}`;
  return p.userId ? `u:${p.userId}` : "local";
}

/**
 * The owner, signed in at the dashboard — or the Response to send back.
 * >>> RULE (the owner, 19 Dec 2026): publishing, rejecting, deleting, restoring and a skill's
 * settings are the OWNER's decisions. A token gets 403 `person_required` (as before); a team
 * member gets 403 `owner_required`. Both are told their change is safe and waiting, because it is.
 */
export async function ownerCaller(req: Request): Promise<Principal | Response> {
  const p = await caller(req, "write");
  if (p instanceof Response) return p;
  if (p.kind === "token" || actorOf(req) === "ai") {
    return json({ error: "Only the owner, signed in at the dashboard, can do this. A change sent with a token is saved and waits for them.", code: "person_required" }, 403);
  }
  if (!isOwnerPerson(p)) {
    return json({ error: "Only the owner can do this. A change you send is saved as a request and waits for them.", code: "owner_required" }, 403);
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
