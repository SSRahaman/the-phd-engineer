import { NextResponse, type NextRequest } from "next/server";
import { authRequired, publicOrigin } from "@/lib/runtime";
import { authenticateRequest } from "@/lib/auth/authenticate";
import { PRINCIPAL_HEADER, hasScope, signPrincipal } from "@/lib/auth/principal";
import { csrfOk, isOpenPreflight, isPublicPath, isSafeMethod, maxBodyFor, requiredScope, sizeLabel } from "@/lib/auth/policy";

/**
 * The one gate in front of EVERY request (pages and API).
 *
 * >>> Next 16 renamed this file convention from `middleware` to `proxy` — same position in the
 * request path, same `config.matcher`. It runs on the Node.js runtime, so it may use the store.
 *
 * It does three jobs:
 *
 * 1. BODY SIZE. An oversized body is refused HERE with a real 413. readJson() used to answer an
 *    over-limit body with `{}`, so the route applied no fields, replied 200, and the client said
 *    "saved" while the user's work was discarded. A refusal has to be visible, and doing it here
 *    gives every mutating route the same honest answer. A declared Content-Length is checked
 *    first; then, once the request is let through, the body's bytes are COUNTED as they arrive
 *    (see `countBody` below for why a header check alone is no limit).
 *
 * 2. THE PRINCIPAL HEADER IS OURS. Whatever `x-phd-principal` a client sent is deleted — always,
 *    in every mode — before anything else looks at the request.
 *
 * 3. AUTHENTICATION (only when sign-in is required: hosted, or local with PHD_AUTH=required).
 *    Every non-public path needs a valid session cookie or bearer token. Then, still here:
 *    the CSRF origin check for cookie-authenticated writes, and the coarse scope check
 *    (safe method → read, anything else → write, a few areas → admin). The verified principal is
 *    signed and handed to the handler.
 *
 * >>> WHY authentication lives here and not in each route: there are 150+ route files and most
 * GET routes never called guard() (the local dashboard trusted its own browser). Enforcing
 * sign-in per route would mean one forgotten line = one public endpoint. Here, a NEW route is
 * private the moment it exists. See lib/auth/policy.ts for the rules themselves.
 *
 * >>> RESTRICTION: in the open local posture this function must stay a no-op beyond jobs 1 and 2 —
 * local mode keeps the original behaviour exactly.
 */

function isApi(pathname: string): boolean {
  return pathname.startsWith("/api/");
}

function tooLarge(max: number, sent?: number): Response {
  const what = sent ? `${sizeLabel(sent)}, limit ${sizeLabel(max)}` : `limit ${sizeLabel(max)}`;
  return NextResponse.json({ error: `body too large — nothing was saved (${what})` }, { status: 413 });
}

/**
 * Read this request's body without keeping it, and stop as soon as more than `max` bytes came in.
 * Returns the bytes counted, or null when the body could not be read to its end (the client went
 * away, or its upload failed).
 *
 * >>> WHY the proxy must read the body at all: Next copies every request body it hands the proxy
 * into TWO streams — this one, and the one it keeps for the route — and fills both as the bytes
 * arrive (next/dist/server/body-streams). A proxy that leaves its copy unread leaves a second whole
 * copy in memory until the upload ends; and without counting, a body with no Content-Length (chunked,
 * or HTTP/2 forwarded by Cloud Run) was checked against 0 and passed whatever its size.
 * >>> RESTRICTION: cancelling a copy that was never read does NOT stop Next filling it — the read
 * has to have started (test/secLimits.test.ts pins this down). Hence `refuse` reads, then cancels.
 */
async function countBody(req: NextRequest, max: number): Promise<number | null> {
  if (!req.body) return 0;
  const reader = req.body.getReader();
  let failed = false;
  const stop = () => { failed = true; void reader.cancel().catch(() => {}); };
  // A client that stops sending and disconnects never ends the stream: without this the proxy would wait forever.
  req.signal.addEventListener("abort", stop, { once: true });
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return failed ? null : n;
      n += value.byteLength;
      if (n > max) { void reader.cancel().catch(() => {}); return n; }
    }
  } catch {
    return null;
  } finally {
    req.signal.removeEventListener("abort", stop);
  }
}

/** Send a refusal, and let go of the proxy's copy of a body nobody will read. */
function refuse(req: NextRequest, res: Response): Response {
  void countBody(req, 0);
  return res;
}

export default async function proxy(req: NextRequest) {
  const max = maxBodyFor(req.nextUrl.pathname);
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > max) return refuse(req, tooLarge(max, declared));

  const verdict = await admit(req);
  if (verdict instanceof Response) return refuse(req, verdict);

  // >>> Counted AFTER the caller is known, so an anonymous body to a private path gets its 401 without
  // being counted. Next waits for the whole upload before the route runs in any case, so counting
  // it here adds no delay.
  const counted = await countBody(req, max);
  if (counted === null) return NextResponse.json({ error: "the request body did not arrive in full — nothing was saved" }, { status: 400 });
  if (counted > max) return tooLarge(max);
  return NextResponse.next({ request: { headers: verdict } });
}

/**
 * Jobs 2 and 3: who is calling, and may they. Returns the request headers to pass on (the
 * client's principal header removed, ours added), or the refusal to send.
 */
async function admit(req: NextRequest): Promise<Headers | Response> {
  const { pathname, search } = req.nextUrl;

  const headers = new Headers(req.headers);
  headers.delete(PRINCIPAL_HEADER);

  if (!authRequired() || isPublicPath(pathname) || isOpenPreflight(pathname, req.method)) return headers;

  const origin = publicOrigin(req);
  const auth = await authenticateRequest(req);
  if (!auth) {
    if (isApi(pathname)) {
      return NextResponse.json(
        { error: "unauthorized — sign in, or send an access token as 'Authorization: Bearer <token>'", code: "unauthorized" },
        {
          status: 401,
          // RFC 9728: tells an MCP client where to discover how to get a token for this server.
          headers: { "www-authenticate": `Bearer realm="phd", resource_metadata="${origin}/.well-known/oauth-protected-resource"` },
        },
      );
    }
    const next = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(`${origin}/login${next}`);
  }

  if (auth.via === "cookie" && !isSafeMethod(req.method)) {
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
    const own = [origin, ...(host ? [`https://${host}`, `http://${host}`] : [])];
    if (!csrfOk(req.headers, own)) {
      return NextResponse.json({ error: "cross-site request refused", code: "csrf" }, { status: 403 });
    }
  }

  const need = requiredScope(pathname, req.method);
  if (!hasScope(auth.principal, need)) {
    if (isApi(pathname)) {
      return NextResponse.json({ error: `forbidden — this needs the "${need}" permission`, code: "forbidden" }, { status: 403 });
    }
    return NextResponse.redirect(`${origin}/?denied=${encodeURIComponent(pathname)}`);
  }

  headers.set(PRINCIPAL_HEADER, signPrincipal(auth.principal));
  return headers;
}

/*
  Everything except Next's own static output and the favicon. Static chunks carry no workspace
  data and are requested before sign-in (the login page needs its CSS and JS).
*/
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
