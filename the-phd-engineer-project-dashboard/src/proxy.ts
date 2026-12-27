import { NextResponse, type NextRequest } from "next/server";
import { allowedLocalHosts, authRequired, publicOrigin } from "@/lib/runtime";
import { authenticateRequest, bearerOf, principalForToken } from "@/lib/auth/authenticate";
import { PRINCIPAL_HEADER, hasScope, signPrincipal, type Principal } from "@/lib/auth/principal";
import { csrfOk, DEVICE_HEADER, DEVICE_PAUSED, HOST_REFUSED, isOpenPreflight, isPublicPath, isSafeMethod, localRequestOk, maxBodyFor, pausedStatus, requiredScope, sizeLabel } from "@/lib/auth/policy";

/**
 * The one gate in front of EVERY request (pages and API).
 *
 * >>> Next 16 renamed this file convention from `middleware` to `proxy` — same position in the
 * request path, same `config.matcher`. It runs on the Node.js runtime, so it may use the store.
 *
 * It does four jobs:
 *
 * 1. BODY SIZE. An oversized body is refused HERE with a real 413. readJson() used to answer an
 *    over-limit body with `{}`, so the route applied no fields, replied 200, and the client said
 *    "saved" while the user's work was discarded. A refusal has to be visible, and doing it here
 *    gives every mutating route the same honest answer. A declared Content-Length is checked
 *    first; then, once the request is let through, the body's bytes are COUNTED as they arrive
 *    (see `countBody` below for why a header check alone is no limit).
 *    >>> What this does NOT do: bound the MEMORY a body takes. Next fills its own copy of the body
 *    for the route before this function runs, and holds it (and this function's answer) until the
 *    upload ends. In production server/bodyGuard.cjs bounds and frees that copy; every refusal here
 *    tells it so (`bodyNotWanted`).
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
 * 4. THE NAME IT WAS CALLED BY (only when sign-in is NOT required). The sign-in-free dashboard
 *    trusts its own browser pages. A website the owner visits can pass for one of those pages by
 *    re-pointing its own name at 127.0.0.1 (DNS rebinding) — so a request that came for a name
 *    someone on the internet could own is refused with 403. See `localRequestOk` in
 *    lib/auth/policy.ts. A request to the API that carries a VALID token is let through by any
 *    name: the token is checked here, and a hostile page has none.
 *
 * >>> WHY authentication lives here and not in each route: there are 150+ route files and most
 * GET routes never called guard() (the local dashboard trusted its own browser). Enforcing
 * sign-in per route would mean one forgotten line = one public endpoint. Here, a NEW route is
 * private the moment it exists. See lib/auth/policy.ts for the rules themselves.
 *
 * >>> RESTRICTION: in the open local posture this function must stay a no-op beyond jobs 1, 2 and
 * 4 — local mode keeps the original behaviour exactly, for every name that can only be this
 * computer or this network (localhost, an IP address, `mac-mini`, `mac-mini.local`).
 */

function isApi(pathname: string): boolean {
  return pathname.startsWith("/api/");
}

function tooLarge(max: number, sent?: number): Response {
  // A person reads this below the name of a file that was not uploaded.
  return NextResponse.json({ error: `This is too large${sent ? ` (${sizeLabel(sent)})` : ""}. At most ${sizeLabel(max)} can be sent at once. Nothing was saved.` }, { status: 413 });
}

/**
 * Read this request's body without keeping it, and stop as soon as more than `max` bytes came in.
 * Returns the bytes counted, or null when the body could not be read to its end (the client went
 * away, or its upload failed).
 *
 * >>> WHY the proxy reads the body: to COUNT it. A body with no Content-Length (chunked, or HTTP/2
 * forwarded by Cloud Run) was otherwise checked against 0 and passed whatever its size.
 * >>> What reading it does NOT do: save memory. Next tees every body it hands the proxy into two
 * streams — this one, and the one it keeps for the route — and pushes the SAME Buffer into both
 * (next/dist/server/body-streams). The route's copy holds every byte that arrived, up to
 * `proxyClientMaxBodySize` (next.config.ts), whether this copy is read or not, until the upload ends.
 * Freeing that is server/bodyGuard.cjs's job, not this function's.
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

/**
 * Tell the production body guard (server/bodyGuard.cjs) that no route will read this request's body.
 * If the upload is unfinished, the guard ends it where Next sees it, so Next sends this proxy's
 * answer at once (saying `Connection: close`) and lets go of its copy when the connection closes.
 * A body that has already arrived is left alone, and its connection stays open. Without this, Next
 * holds a refusal back until the client has sent its whole body — and an anonymous client that
 * stops sending held up to 32 MiB per connection for minutes.
 * >>> RESTRICTION: call it ONLY for a request this proxy answers itself. A route that read a body
 * ended this way would get it cut short.
 * The guard is loaded only by the production server (Dockerfile); in `next dev` and the tests this does nothing.
 */
const BODY_GUARD = Symbol.for("phd.bodyGuard");
function bodyNotWanted(): void {
  const guard = (globalThis as unknown as Record<symbol, { refused?: () => void } | undefined>)[BODY_GUARD];
  guard?.refused?.();
}

/** Send a refusal: the body is not wanted, and the proxy's copy of it is let go. */
function refuse(req: NextRequest, res: Response): Response {
  bodyNotWanted();
  void countBody(req, 0);
  return res;
}

export default async function proxy(req: NextRequest) {
  const max = maxBodyFor(req.nextUrl.pathname, req.method);
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > max) return refuse(req, tooLarge(max, declared));

  const verdict = await admit(req);
  if (verdict instanceof Response) return refuse(req, verdict);

  // >>> Counted AFTER the caller is known, so an anonymous body to a private path gets its 401 without
  // being counted. Next waits for the whole upload before the route runs in any case, so counting
  // it here adds no delay.
  const counted = await countBody(req, max);
  if (counted === null) return NextResponse.json({ error: "This did not arrive in full, so nothing was saved. Try again." }, { status: 400 });
  if (counted > max) {
    bodyNotWanted();
    return tooLarge(max);
  }
  return NextResponse.next({ request: { headers: verdict } });
}

/** The 403 for job 4, in the shape the caller reads: JSON-RPC for the MCP endpoint, JSON for the API, text for a page. */
function hostRefused(pathname: string): Response {
  if (pathname === "/api/mcp") {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: HOST_REFUSED } }, { status: 403 });
  }
  if (isApi(pathname)) return NextResponse.json({ error: HOST_REFUSED, code: "host_not_allowed" }, { status: 403 });
  return new Response(HOST_REFUSED, { status: 403, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

/**
 * A computer that is marked offline in Devices is refused here (#card1433).
 * >>> WHY its MCP calls go on to the route: that answer needs the id of the call, or Claude never sees it, and only
 * the route reads the body. It carries no scopes, so the route can do nothing else for it.
 */
function paused(headers: Headers, p: Principal, pathname: string): Headers | Response {
  if (pathname !== "/api/mcp") return NextResponse.json(DEVICE_PAUSED, { status: pausedStatus(pathname) });
  headers.set(PRINCIPAL_HEADER, signPrincipal(p));
  return headers;
}

/**
 * Jobs 2, 3 and 4: who is calling, and may they. Returns the request headers to pass on (the
 * client's principal header removed, ours added), or the refusal to send.
 */
async function admit(req: NextRequest): Promise<Headers | Response> {
  const { pathname, search } = req.nextUrl;

  const headers = new Headers(req.headers);
  headers.delete(PRINCIPAL_HEADER);

  if (isPublicPath(pathname) || isOpenPreflight(pathname, req.method)) return headers;

  if (!authRequired()) {
    // Job 4.
    if (localRequestOk(req.headers, allowedLocalHosts())) return headers;
    // A name the rule refuses is still fine for a caller that PROVES itself: the agent on another
    // computer, or an MCP client, reaching this dashboard by a public name with a token this
    // workspace issued. A hostile page has no such token.
    // >>> RULE: the token is checked HERE, not left to the route. Most GET routes never call
    // guard() in this posture (they trusted the local browser), so "an Authorization header is
    // present" would have let a rebound page read everything by sending any header at all.
    // >>> Pages take no token, so a page request is always held to the name rule.
    if (isApi(pathname)) {
      const raw = bearerOf(req.headers.get("authorization"));
      const p = raw ? await principalForToken(raw, req.headers.get(DEVICE_HEADER)) : null;
      if (p) return p.paused ? paused(headers, p, pathname) : headers;
    }
    return hostRefused(pathname);
  }

  const origin = publicOrigin(req);
  const auth = await authenticateRequest(req);
  if (!auth) {
    if (isApi(pathname)) {
      // Only a browser sends this header, and many pages show the reason as it is: a person reads it there.
      const inBrowser = req.headers.has("sec-fetch-site");
      return NextResponse.json(
        { error: inBrowser ? "Your sign-in has ended. Reload the page and sign in again." : "unauthorized — sign in, or send an access token as 'Authorization: Bearer <token>'", code: "unauthorized" },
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
  if (auth.principal.paused) return paused(headers, auth.principal, pathname);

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
