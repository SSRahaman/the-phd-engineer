import { test } from "node:test";
import assert from "node:assert/strict";
import { csrfOk, isPublicPath, maxBodyFor, requiredScope, MAX_JSON_BODY, MAX_UPLOAD_BODY } from "../src/lib/auth/policy";
import { expandScopes, hasScope, localPrincipal, readPrincipal, signPrincipal, PRINCIPAL_HEADER, type Principal } from "../src/lib/auth/principal";

/*
  Tests for the two pure halves of request authentication.

  >>> WHY these: `policy.ts` decides which paths answer without sign-in and which scope a request
  needs; `principal.ts` is the signature that lets a route handler trust what the proxy says about
  the caller. A mistake in either is not a bug the UI shows — it is a public endpoint, or a header
  anyone can forge. They are pure functions precisely so they can be pinned down here.
*/

process.env.PHD_SECRET = "test-secret-for-auth-policy";

test("policy: a path is private unless it is listed", () => {
  for (const p of ["/login", "/setup", "/api/health", "/api/auth/login", "/api/oauth/token", "/.well-known/oauth-authorization-server", "/api/cron/housekeeping"]) {
    assert.equal(isPublicPath(p), true, p);
  }
  for (const p of ["/", "/projects", "/api/projects", "/api/mcp", "/api/access/tokens", "/api/authx", "/loginx", "/api/healthz", "/oauth/authorize", "/activate"]) {
    assert.equal(isPublicPath(p), false, p);
  }
});

test("policy: safe methods read, everything else writes, admin areas are admin for every method", () => {
  assert.equal(requiredScope("/api/projects", "GET"), "read");
  assert.equal(requiredScope("/api/projects", "head"), "read");
  assert.equal(requiredScope("/api/projects", "POST"), "write");
  assert.equal(requiredScope("/api/cards/abc", "DELETE"), "write");
  assert.equal(requiredScope("/api/mcp", "POST"), "read", "the MCP endpoint checks each tool itself");
  assert.equal(requiredScope("/api/settings/forge", "GET"), "admin");
  assert.equal(requiredScope("/api/settings", "PUT"), "admin");
  assert.equal(requiredScope("/api/settingsx", "GET"), "read", "a prefix match must stop at a path boundary");
});

test("policy: uploads get the larger body limit, JSON routes the smaller", () => {
  assert.equal(maxBodyFor("/api/uploads"), MAX_UPLOAD_BODY);
  assert.equal(maxBodyFor("/api/drive/upload"), MAX_UPLOAD_BODY);
  assert.equal(maxBodyFor("/api/projects/p1/assets"), MAX_UPLOAD_BODY);
  assert.equal(maxBodyFor("/api/projects/p1/sop"), MAX_JSON_BODY);
  assert.equal(maxBodyFor("/api/uploads/x.png"), MAX_JSON_BODY);
});

test("csrf: only our own origin may send a cookie-authenticated write", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  const own = ["https://phd.example.com"];
  assert.equal(csrfOk(h({ origin: "https://phd.example.com" }), own), true);
  assert.equal(csrfOk(h({ origin: "https://PHD.example.com/" }), own), true);
  assert.equal(csrfOk(h({ origin: "https://evil.example.com" }), own), false);
  assert.equal(csrfOk(h({ origin: "https://phd.example.com.evil.io" }), own), false);
  assert.equal(csrfOk(h({ origin: "null" }), own), false, "a sandboxed/opaque origin is not ours");
  assert.equal(csrfOk(h({ origin: "null", "sec-fetch-site": "same-origin" }), own), true);
  assert.equal(csrfOk(h({ "sec-fetch-site": "same-origin" }), own), true);
  assert.equal(csrfOk(h({ "sec-fetch-site": "cross-site" }), own), false);
  assert.equal(csrfOk(h({}), own), false, "no proof at all is a refusal");
});

const alice: Principal = { kind: "user", userId: "u_1", name: "Alice", email: "a@example.com", role: "owner", scopes: expandScopes(["admin"]), tokenId: null, deviceId: null };

test("principal: scopes nest — admin ⊃ write ⊃ read", () => {
  assert.deepEqual(expandScopes(["admin"]), ["read", "write", "admin"]);
  assert.deepEqual(expandScopes(["write"]), ["read", "write"]);
  assert.deepEqual(expandScopes(["read"]), ["read"]);
  assert.deepEqual(expandScopes(["nonsense"]), []);
  assert.equal(hasScope(alice, "admin"), true);
  assert.equal(hasScope({ ...alice, scopes: expandScopes(["read"]) }, "write"), false);
  assert.equal(hasScope(null, "read"), false);
  assert.equal(hasScope(localPrincipal(), "admin"), true);
});

test("principal: a signed header round-trips; a forged, edited or expired one does not", () => {
  const now = 1_800_000_000_000;
  const signed = signPrincipal(alice, now);
  const req = (v: string) => ({ headers: new Headers({ [PRINCIPAL_HEADER]: v }) });
  assert.deepEqual(readPrincipal(req(signed), now + 1000), alice);
  assert.equal(readPrincipal(req(signed), now + 61_000), null, "expired after a minute");
  // an attacker who knows the format but not the key
  const forgedPayload = Buffer.from(JSON.stringify({ p: { ...alice, name: "Mallory" }, exp: now + 60_000 })).toString("base64url");
  assert.equal(readPrincipal(req(`${forgedPayload}.${signed.split(".")[1]}`), now), null, "payload swapped under a real signature");
  assert.equal(readPrincipal(req(`${forgedPayload}.`), now), null);
  assert.equal(readPrincipal(req(JSON.stringify(alice)), now), null, "a raw JSON principal is never trusted");
  assert.equal(readPrincipal({ headers: new Headers() }, now), null);
});
