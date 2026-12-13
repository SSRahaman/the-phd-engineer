import { NextResponse, type NextRequest } from "next/server";
import { authRequired, publicOrigin } from "@/lib/runtime";
import { authenticateRequest } from "@/lib/auth/authenticate";
import { PRINCIPAL_HEADER, hasScope, signPrincipal } from "@/lib/auth/principal";
import { csrfOk, isOpenPreflight, isPublicPath, isSafeMethod, maxBodyFor, requiredScope } from "@/lib/auth/policy";

/**
 * The one gate in front of EVERY request (pages and API).
 *
 * >>> Next 16 renamed this file convention from `middleware` to `proxy` — same position in the
 * request path, same `config.matcher`. It runs on the Node.js runtime, so it may use the store.
 *
 * It does three jobs, in this order:
 *
 * 1. BODY SIZE. An oversized body is refused HERE with a real 413. readJson() used to answer an
 *    over-limit body with `{}`, so the route applied no fields, replied 200, and the client said
 *    "saved" while the user's work was discarded. A refusal has to be visible, and doing it here
 *    gives every mutating route the same honest answer.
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

export default async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  if (isApi(pathname)) {
    const len = Number(req.headers.get("content-length") || 0);
    const max = maxBodyFor(pathname);
    if (len > max) {
      return NextResponse.json(
        { error: `body too large — nothing was saved (${(len / 1e6).toFixed(1)} MB, limit ${max / 1e6} MB)` },
        { status: 413 },
      );
    }
  }

  const headers = new Headers(req.headers);
  headers.delete(PRINCIPAL_HEADER);
  const pass = () => NextResponse.next({ request: { headers } });

  if (!authRequired() || isPublicPath(pathname) || isOpenPreflight(pathname, req.method)) return pass();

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
  return pass();
}

/*
  Everything except Next's own static output and the favicon. Static chunks carry no workspace
  data and are requested before sign-in (the login page needs its CSS and JS).
*/
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
