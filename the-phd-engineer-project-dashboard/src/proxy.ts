import { NextResponse } from "next/server";

/**
 * One gate in front of every /api route: an oversized body is refused HERE, with a real 413.
 *
 * >>> Next 16 renamed this file convention from `middleware` to `proxy` — same position in the
 * request path, same `config.matcher`. The old name still works but warns on every boot.
 *
 * >>> WHY not in each route: readJson() used to answer an over-limit body with `{}`, so the route
 * applied no fields, replied 200, and the client cheerfully said "saved" while the user's work was
 * discarded. A refusal has to be visible. Doing it in middleware means all 100+ mutating routes get
 * the same honest answer without each one growing its own check (and drifting).
 *
 * The limit matches readJson()'s: 8 MB clears every legitimate JSON body this API accepts.
 */
const MAX_BODY = 8_000_000;

export default function proxy(req: Request) {
  const len = Number(new Headers(req.headers).get("content-length") || 0);
  if (len > MAX_BODY) {
    return NextResponse.json(
      { error: `body too large — nothing was saved (${(len / 1e6).toFixed(1)} MB, limit ${MAX_BODY / 1e6} MB)` },
      { status: 413 },
    );
  }
  return NextResponse.next();
}

export const config = { matcher: "/api/:path*" };
