import { test } from "node:test";
import assert from "node:assert/strict";

/*
  `?next=` after sign-in must stay on this site, however the value is spelled.

  >>> WHY these inputs: a browser does NOT follow the string safeNext returns — it follows what the
  WHATWG URL parser makes of it. That parser strips tab / CR / LF anywhere, reads `\` as `/`, and
  resolves dot segments, so `/<TAB>/evil.example` is `//evil.example` (another site) by the time
  `window.location.assign()` or a 302 acts on it. The property pinned here is the one that matters:
  resolved against our own origin, the answer is still our own origin.
*/

process.env.PHD_SECRET = "test-secret-for-sec-auth-next";

const { safeNext } = await import("../src/lib/auth/http");

const SITE = "https://phd.example.com";
const landsOn = (next: string) => new URL(next, `${SITE}/login`).origin;

test("safeNext: control characters, backslashes and dot segments cannot turn a path into another site", () => {
  const attacks = [
    "/\t/evil.example",
    "/\t\\evil.example",
    "/\\\tevil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\u0000/evil.example",
    "/\u001f/evil.example",
    "/\u007f/evil.example",
    "/x\\..\\..\\/evil.example",
    "/.//evil.example",
    "/%2e//evil.example",
    "/a/..//evil.example",
    "/x/../../..//evil.example",
    "//evil.example",
    "/\\evil.example",
    "https://evil.example",
    "javascript:alert(1)",
  ];
  for (const bad of attacks) {
    const out = safeNext(bad);
    assert.equal(landsOn(out), SITE, `${JSON.stringify(bad)} → ${JSON.stringify(out)} leaves the site`);
    assert.ok(out.startsWith("/") && !out.startsWith("//"), `${JSON.stringify(bad)} → ${JSON.stringify(out)} is not a plain path`);
    assert.ok(!/[\u0000-\u001f\u007f\\]/.test(out), `${JSON.stringify(bad)} → ${JSON.stringify(out)} still carries a control character or backslash`);
  }
  assert.equal(safeNext("/\t/evil.example"), "/", "a tab is refused outright, not cleaned up");
});

test("safeNext: the real places sign-in sends people back to are kept exactly", () => {
  const keep = [
    "/",
    "/access",
    "/projects/p1?tab=git",
    "/projects/p1?tab=git#history",
    "/activate?code=BCDF-GHJK",
    // the MCP OAuth consent screen: /oauth/authorize redirects here with its whole query in `next`
    "/oauth/authorize?" + new URLSearchParams({
      client_id: "phdc_abcdefgh12345678",
      redirect_uri: "http://localhost:7777/callback",
      response_type: "code",
      state: "st-1 'quoted' & more",
      scope: "read write",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: "https://phd.example.com/api/mcp",
    }).toString(),
  ];
  for (const ok of keep) assert.equal(safeNext(ok), ok, ok);
  for (const v of [null, undefined, 7, "", "evil.example", "/" + "a".repeat(2100)]) assert.equal(safeNext(v), "/");
});
