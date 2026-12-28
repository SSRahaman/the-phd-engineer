import "server-only";
import { authRequired } from "./runtime";
import { bearerOf, principalForToken } from "./auth/authenticate";
import { hasScope, localPrincipal, readPrincipal, type Principal, type Scope } from "./auth/principal";
import { DEVICE_HEADER, DEVICE_PAUSED, MAX_JSON_BODY, maxBodyFor, pausedStatus, sizeLabel } from "./auth/policy";
import { loadConfig } from "./config";
import { PROJECT_GONE } from "./projectGone";
import { textWords } from "./sanitize";
import { cut, unstorable } from "./search/text";
import { getStore } from "./store";
import { isMissingRow, isStaleDoc } from "./store/rows";
import type { Card, DoneBy } from "./store/types";

/**
 * Shared Route-Handler helpers.
 *
 * >>> RULE: the REST API is the ONE surface the `the-phd-engineer` skill + MCP
 * server talk to (local or hosted), so every mutating route authorises with
 * `guard()` and validates its body. Treat every request as untrusted / public.
 */

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function fail(message: string, status = 400): Response {
  return json({ error: message }, status);
}

/**
 * Did somebody save another text after this edit began? `was` is the text it began from, `now` the stored one and
 * `next` the new one. The same words sent again are no conflict: the answer to the first save was lost.
 *
 * >>> WHY this is asked before the write and not inside it, as for a card, a note or a page: product notes and Drive
 * files are kept as whole objects without a transaction, and two people saving one of these texts within the same
 * moment is rare. An edit that was open for an hour is not.
 */
export const savedSince = (was: unknown, now: string, next: string): boolean => typeof was === "string" && was !== now && next !== now;

/**
 * The answer to an own id for a new page or note that has not the form of one (`Edit.id` in components/useDraft.ts), or null.
 * >>> WHY it chooses one: the answer to a save can be late or lost. The person presses Save again, and there were two
 * pages (#card1574). A second save under the same id is answered with the page that is there, or refused when that
 * one holds other words.
 */
export const wrongId = (id: unknown): Response | null =>
  id == null || (typeof id === "string" && /^new-[0-9a-f]{24}$/.test(id)) ? null : fail('id must be "new-" and 24 characters of 0 to 9 and a to f. Leave it out, and one is made. Nothing was saved.');

/**
 * Authorise a request. Returns null if allowed, a 401/403 Response otherwise.
 *
 * TWO POSTURES, chosen by `authRequired()` (lib/runtime.ts):
 *
 * A. Sign-in required (hosted, or local with PHD_AUTH=required). `src/proxy.ts` has ALREADY
 *    authenticated the request — session cookie or `Authorization: Bearer` — and attached a signed
 *    principal. This function verifies that signature and checks the caller holds `need`
 *    (admin ⊃ write ⊃ read). It is the second lock, not the first: the proxy refuses an
 *    unauthenticated request before any handler runs.
 *
 * B. Open local dashboard (the original posture). Two ways in:
 *    1. The dashboard's OWN browser UI — a same-origin fetch — is trusted (the owner is sitting
 *       at the machine). This is what lets the owner mint the very first key with no
 *       chicken-and-egg.
 *    2. Any external caller (the CLI, the MCP server, another origin) must present a valid API
 *       key: `Authorization: Bearer <key>`.
 *
 * >>> RESTRICTION: same-origin trust exists ONLY in posture B. `Sec-Fetch-Site` is a header any
 * non-browser client can send, so it must never substitute for a signed-in user on a machine
 * other people can reach — which is exactly why hosted mode never consults it.
 */
export async function guard(req: Request, need: Scope = "write"): Promise<Response | null> {
  if (authRequired()) {
    const p = readPrincipal(req);
    if (!p) return fail("unauthorized — sign in, or send an access token as 'Authorization: Bearer <token>'", 401);
    return refusal(req, p, need);
  }
  if (req.headers.get("sec-fetch-site") === "same-origin" && !req.headers.get("authorization")) return null;
  const raw = bearerOf(req.headers.get("authorization"));
  const p = raw ? await principalForToken(raw, req.headers.get(DEVICE_HEADER)) : null;
  if (!p) return fail("unauthorized — run `phd login`, or create a token in the dashboard (Access) and send it as 'Authorization: Bearer <token>'", 401);
  return refusal(req, p, need);
}

/** Null when this caller holds `need`; if not, why. */
function refusal(req: Request, p: Principal, need: Scope): Response | null {
  if (p.paused) return json(DEVICE_PAUSED, pausedStatus(new URL(req.url).pathname));
  return hasScope(p, need) ? null : json({ error: `forbidden — this needs the "${need}" permission`, code: "forbidden" }, 403);
}

/**
 * WHO is calling — for attribution ("moved by …"), per-user data and ownership checks.
 *
 * Sign-in required → the verified principal, or null when there is none (a handler that needs
 * one should have called `guard()` first). Open local dashboard → the local owner, or a token
 * principal when the caller presented an API key.
 */
export async function principalOf(req: Request): Promise<Principal | null> {
  if (authRequired()) return readPrincipal(req);
  const raw = bearerOf(req.headers.get("authorization"));
  if (raw) return principalForToken(raw, req.headers.get(DEVICE_HEADER));
  return req.headers.get("sec-fetch-site") === "same-origin" ? localPrincipal() : null;
}

/**
 * Authorise AND identify in one call — for handlers that need to know who is asking.
 * Returns the principal, or the Response to send back.
 */
export async function caller(req: Request, need: Scope = "write"): Promise<Principal | Response> {
  const denied = await guard(req, need);
  if (denied) return denied;
  const p = await principalOf(req);
  return p ?? fail("unauthorized", 401);
}

/**
 * For the Access portal: the caller must be a PERSON at the dashboard, never a token.
 *
 * >>> RULE: tokens cannot mint tokens, approve a device, grant an OAuth consent, or change who
 * has access. If a leaked API key could create another key, revoking the leaked one would not end
 * the incident. Every `/api/access/*` route goes through this, reads included: who has access,
 * which tokens and sessions exist, and the audit log are not for a token to list either.
 */
export async function person(req: Request, need: Scope = "write"): Promise<Principal | Response> {
  const p = await caller(req, need);
  if (p instanceof Response) return p;
  if (p.kind === "token") return json({ error: "this needs a person signed in at the dashboard — a token cannot manage access", code: "person_required" }, 403);
  return p;
}

/**
 * Who is acting, in the two-word vocabulary the history uses: "ai" for anything that presents a
 * token (Claude over MCP, the CLI, a hook) and "you" for a person signed in at the dashboard.
 * >>> A card's history and the human→AI feedback channel both key on this, so it must be derived
 * from HOW the request authenticated, never taken from the request body.
 */
export function actorOf(req: Request): "ai" | "you" {
  if (authRequired()) return readPrincipal(req)?.kind === "token" ? "ai" : "you";
  return req.headers.get("authorization") ? "ai" : "you";
}

/**
 * The account of the person behind this request: who is signed in, or whose token it is. An entry that a person did keeps it, so
 * that the pages can say which of them it was (lib/whoDidIt.ts, #card1676). Null on a dashboard without sign-in.
 */
export function personOf(req: Request): string | null {
  return authRequired() ? readPrincipal(req)?.userId ?? null : null;
}

/** Both, as the store takes them. >>> RULE: `by` alone says whether a person or Claude did it, and the store keeps no account beside "ai". */
export const doneBy = (req: Request): DoneBy => ({ by: actorOf(req), personId: personOf(req) });

export class BodyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.name = "BodyError"; this.status = status; }
}

/** The route's limit: the same one src/proxy.ts enforces for this path. */
function bodyLimit(req: Request): number {
  try { return maxBodyFor(new URL(req.url).pathname); } catch { return MAX_JSON_BODY; }
}

/**
 * The request body as text, reading at most `max` bytes of it (default: the path's limit from
 * lib/auth/policy.ts — 64 KB on a public endpoint, 8 MB on a JSON route, 32 MB on an upload).
 * Throws a 413 BodyError as soon as more has arrived; decodes UTF-8 exactly like `req.text()`.
 *
 * >>> WHY count what is READ and not trust Content-Length: a chunked request (and an HTTP/2 request
 * Cloud Run forwards) has no Content-Length, so a header check compares the body against 0 and
 * `req.json()` then reads the whole thing. The proxy counts too; this is the route's own lock, so a
 * route is never only as safe as the proxy in front of it.
 */
export async function readText(req: Request, max = bodyLimit(req)): Promise<string> {
  // A declared oversize is refused before a single byte is read.
  if (Number(req.headers.get("content-length") || 0) > max) throw tooLargeBody(max);
  if (!req.body) return "";
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let n = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    n += value.byteLength;
    if (n > max) {
      void reader.cancel().catch(() => {});
      throw tooLargeBody(max);
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * The request body as bytes, reading at most `max` of them. The same lock as `readText`, for a
 * route whose body is a file (or one part of one): it counts what is READ, so a chunked request
 * cannot pass a limit that a Content-Length check would have enforced.
 */
export async function readBytes(req: Request, max = bodyLimit(req)): Promise<Buffer> {
  if (Number(req.headers.get("content-length") || 0) > max) throw tooLargeBody(max);
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, n);
    n += value.byteLength;
    if (n > max) {
      void reader.cancel().catch(() => {});
      throw tooLargeBody(max);
    }
    chunks.push(value);
  }
}

function tooLargeBody(max: number): BodyError {
  return new BodyError(413, `This is too large. At most ${sizeLabel(max)} can be sent at once. Nothing was saved.`);
}

/** The names of the fields that a route takes. The compiler says which one of `T` is missing here. */
export type Takes<T> = { readonly [K in keyof T & string]-?: 1 };

/** `phd` sent this. Its version can be older or newer than the server's, so it may send a name that the server does not know. */
const fromPhd = (req: Request) => !!req.headers.get("user-agent")?.startsWith("phd-agent/");
const unknownName = (name: string, takes: string[]) =>
  `This address does not know ${/^[\w.-]{1,60}$/.test(name) ? `\`${name}\`` : "one of the names"}. It takes ${takes.join(", ") || "none"}. Nothing was done.`;

/**
 * The body of a request, a JSON object. `takes`: the names of all fields that this route knows.
 * >>> RULE: another name is refused, and never left out without a word (#card1797). `projectId` in place of `project` deleted the
 * unused pictures of every project for good, and a key that was asked for with `scopes: ["read"]` could write. A field that is
 * null says nothing, so nothing is lost with it. `"any"` is for what only a computer's `phd` sends (`fromPhd`).
 * >>> RULE: a sign that the database cannot hold is refused as well. It ended in an empty error 500. What `phd` sends is cleaned (`storable`).
 */
export async function readJson<T extends object = Record<string, unknown>>(req: Request, takes: NoInfer<Takes<T>> | "any", max = bodyLimit(req)): Promise<T> {
  // >>> Reject an oversized body BEFORE buffering it — a multi-hundred-MB payload would otherwise be
  // read fully into memory before any per-field slice() cap applies. The limit is the path's (see
  // readText); the transcript sync passes its own, larger one.
  let body: unknown, sent = "";
  try { body = JSON.parse(sent = await readText(req, max)); } catch (e) {
    if (e instanceof BodyError) throw e;
    throw new BodyError(400, "The request is not valid JSON. Nothing was saved.");
  }
  // Every route reads fields. `null` has none, and to a list or a number they all look left out (#card1720).
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BodyError(400, "The request must be a JSON object. Nothing was saved.");
  if (takes === "any" || fromPhd(req)) return body as T;
  const fields = Object.entries(body), strange = fields.find(([name, value]) => value != null && !Object.hasOwn(takes, name));
  if (strange) throw new BodyError(400, unknownName(strange[0], Object.keys(takes)));
  const { backend } = loadConfig().db, sign = unstorable(sent, backend);
  if (sign) {
    const at = fields.find(([, value]) => typeof value === "string" && unstorable(JSON.stringify(value), backend))?.[0];
    throw new BodyError(400, `The text ${at ? `in \`${at}\` ` : ""}holds ${sign}, which cannot be stored. Take it out and send the text again. Nothing was saved.`);
  }
  return body as T;
}

/**
 * The answer to a part of the address that is not known or empty, or null: `?userId=` in place of `?user=`. `parent=` in `takes`
 * says that this one may be empty.
 * >>> RULE: whatever deletes or changes only what its address names asks this first. Left out, the narrower wish became the wider
 * one: the own browsers were signed out, and the prompt of the whole project was gone (#card1797).
 */
export function wrongQuery(req: Request, ...takes: string[]): Response | null {
  if (fromPhd(req)) return null;
  const names = takes.map((name) => name.replace("=", ""));
  for (const [name, value] of new URL(req.url).searchParams) {
    if (!names.includes(name)) return fail(unknownName(name, names));
    if (!value.trim() && !takes.includes(`${name}=`)) return fail(`\`${name}\` has no value. Nothing was done.`);
  }
  return null;
}

/**
 * Run a handler body; a refused request body becomes its proper 4xx instead of a 500.
 * >>> RULE: a route that calls `readJson` runs inside this, one of the skills inside `skillRoute`. Left out, the caller gets an
 * empty 500 for a typing mistake (#card1720). `test/unreadableBody.test.ts` goes through all of them.
 */
export async function withBody(fn: () => Promise<Response>): Promise<Response> {
  try { return await fn(); } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}

/**
 * The answer to a body with something else than a text in one of these fields, or null. A field may be missing or null.
 * >>> WHY: JSON carries any type. A script sent a list as the text of a memory entry. It was stored, and the page of that
 * project did not open any more (#card1675).
 * >>> RULE: whatever stores a text of the body asks this first (`test/listForText.test.ts` has a line for each).
 */
export function notText<T extends object>(body: T, ...fields: (keyof T & string)[]): Response | null {
  const wrong = fields.find((f) => body?.[f] != null && typeof body[f] !== "string");
  return wrong ? fail(`${wrong} must be a text. Nothing was saved.`) : null;
}

/**
 * The answer to a word that is none of `allowed`, or null. Left out is no word, and with `clears` neither are null and "".
 * >>> RULE: a value that cannot be used is refused, and never replaced or left out without a word (#card1797). A key with the
 * permission "readonly" could write, and the priority "critical" took away the one that was there. `test/wrongValues.test.ts`.
 */
export function notOneOf(field: string, value: unknown, allowed: readonly string[], clears = false): Response | null {
  if (value === undefined || allowed.includes(value as string) || (clears && (value === null || value === ""))) return null;
  return fail(`${field} must be one of: ${allowed.join(", ")}${clears ? " (or empty for none)" : ""}. Nothing was saved.`);
}

/** The answer to a switch that is neither true nor false, or null. Left out is left out. "false" in quotes counted as true. */
export const notSwitch = (field: string, value: unknown): Response | null =>
  value === undefined || typeof value === "boolean" ? null : fail(`${field} must be true or false. Nothing was saved.`);

/**
 * The answer to a `was` that is no object with texts under names of `fields`, or null. It holds what somebody read before they wrote.
 * >>> RULE: one that cannot be used is refused. It passed for none, and the words that a colleague had saved meanwhile were gone (#card1409).
 */
export function wrongWas(was: unknown, ...fields: string[]): Response | null {
  if (was == null) return null;
  const right = typeof was === "object" && !Array.isArray(was) && Object.entries(was).every(([name, value]) => fields.includes(name) && (value === null || typeof value === "string"));
  return right ? null : fail(`was must hold what you read before, as texts: ${fields.join(", ")}. Nothing was saved.`);
}

/** The answer to anything but a whole number of `from` to `to`, or null. Digits in quotes are one. Left out is left out. */
export function notWhole(field: string, value: unknown, from: number, to: number, end = "Nothing was saved."): Response | null {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (value === undefined || (Number.isInteger(n) && (n as number) >= from && (n as number) <= to)) return null;
  return fail(`${field} must be a whole number from ${from} to ${to.toLocaleString("en")}. ${end}`);
}

/**
 * The answer to a text that is longer than its place, or null. `what` begins the sentence: "The title". `tip` says what helps.
 * >>> RULE: a text is stored whole or not at all (#card1796). The end of a long one was thrown away and the answer was "ok", so
 * Claude told the person that everything is saved. Whatever stores a text of the body asks this as well (`test/tooLong.test.ts`).
 */
export function tooLong(what: string, text: string | null | undefined, most: number, tip = ""): Response | null {
  if (!text || text.length <= most) return null;
  const length = text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);   // an emoji is one, and two in `text.length`
  if (length <= most) return null;
  return fail(`${what} is too long: ${length.toLocaleString("en")} characters, and ${most.toLocaleString("en")} is the most. Nothing was saved.${tip && ` ${tip}`}`, 413);
}

const MAX_CARD_TEXT = 40_000, MAX_CARD_HTML = 400_000;
/**
 * The same for a text on a card, as `cardText` made it. Only its words count.
 * >>> WHY: a description by Claude is Markdown, and HTML once a person has saved it. One of 36,000 characters became 62,000, all
 * of it tags, and a limit on those would let Claude write what no person can edit.
 */
export const longCardText = (what: string, text: string | null | undefined, tip = ""): Response | null =>
  text ? tooLong(what, textWords(text, ""), MAX_CARD_TEXT, tip) ?? tooLong(`${what}, with its formatting,`, text, MAX_CARD_HTML, tip) : null;

/** The same for the name of an app. */
export const longApp = (app: string | null | undefined): Response | null => tooLong("The name of the app", app, 120);

/** The answer to a list with more in it than its place holds, or null. `of` says what is counted: "tags". */
export const tooMany = (of: string, count: number, most: number): Response | null =>
  count > most ? fail(`These are ${count.toLocaleString("en")} ${of}, and ${most.toLocaleString("en")} is the most. Nothing was saved.`, 413) : null;

/** The answer to tags that cannot be kept as they are, or null: no list, too many, or one that is no text or too long. */
export function wrongTags(tags: unknown, most: number, each: number): Response | null {
  if (tags == null) return null;
  if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) return fail("tags must be a list of texts. Nothing was saved.");
  if (tags.some((t: string) => !t.trim())) return fail("A tag is empty. To take all tags away, send an empty list. Nothing was saved.");
  return tooMany("tags", tags.length, most) ?? tags.map((t: string) => tooLong(`The tag "${cut(t, 20)}…"`, t, each)).find(Boolean) ?? null;
}

/**
 * The answer to a save for a project that was deleted for good, or null. A page can still be open on it, and what it
 * saved stayed for ever where nobody sees it (#card1576). One in the Bin still takes it, because it can come back.
 * >>> RULE: whatever adds something to a project asks this, or for the project itself, before it stores anything.
 */
export async function projectGone(id: string): Promise<Response | null> {
  if (!(await (await getStore()).projectGone(id))) return null;
  return fail(PROJECT_GONE, 404);
}

/** Moves or adds a card; null when it is done. If not, the answer to give: the card or its new lane was deleted, or it is not in the lane the caller saw it in. */
export async function laneGone(move: () => Promise<Card | null>): Promise<Response | null> {
  try { return await move() ? null : fail("card not found", 404); }
  catch (e) {
    if (/on another board/.test(String(e))) return fail("That lane is on another board. Nothing was saved.");
    if (/FOREIGN KEY/.test(String(e))) return fail("That lane no longer exists. Open the board again.", 404);
    if (isStaleDoc(e)) return fail("The card is in another lane by now. Open the board again.", 409);
    throw e;
  }
}

/**
 * Stores something under its name: an icon, a cheatsheet, an abbreviation. If what has that name is deleted in that moment, the
 * answer to give (#card1567). Another try finds nothing there and stores it as new.
 */
export async function unlessDeleted<T>(save: () => Promise<T>): Promise<T | Response> {
  try { return await save(); } catch (e) {
    if (isMissingRow(e)) return fail("This was deleted meanwhile. Save it again to keep your version.", 404);
    throw e;
  }
}

/** Puts something into a folder of the Drive. If the folder is not there, the answer to give: a file in a deleted folder is on no page (#card1581). */
export async function intoFolder<T>(put: () => Promise<T>): Promise<T | Response> {
  try { return await put(); } catch (e) {
    if (/FOREIGN KEY constraint failed: drive_nodes/.test(String(e))) return fail("This folder was deleted meanwhile. Choose another folder.", 404);
    throw e;
  }
}
