import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { Principal } from "../src/lib/auth/principal";

/*
  Two boundaries around the Access and Devices APIs:
   - a person changes or removes only THEIR OWN devices (an owner may manage any); a device token
     only the device it belongs to. Removing a device revokes its token, so "any member can remove
     any device" was "any member can sign the owner's laptop out".
   - what is under /api/access (browser sessions with their addresses, the token inventory,
     connected apps, people, the audit trail) is for a person at the dashboard — a token, even a
     read-only one, is refused there, for reading as well as for changing.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-auth-devices";
process.env.PHD_AUTH = "required";

const deviceRoute = await import("../src/app/api/devices/[id]/route");
const sessionsRoute = await import("../src/app/api/access/sessions/route");
const tokensRoute = await import("../src/app/api/access/tokens/route");
const clientsRoute = await import("../src/app/api/access/clients/route");
const usersRoute = await import("../src/app/api/access/users/route");
const auditRoute = await import("../src/app/api/access/audit/route");
const invitesRoute = await import("../src/app/api/access/invites/route");
const { registerDevice, getDevice } = await import("../src/lib/devices");
const { mintToken } = await import("../src/lib/auth/tokens");
const { createUser } = await import("../src/lib/auth/users");
const { principalForToken } = await import("../src/lib/auth/authenticate");
const { evictAllCredentials } = await import("../src/lib/auth/credentialCache");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { resetStores } = await import("../src/lib/store");
after(() => resetStores());

const SITE = "https://phd.example.com";
const ownerUser = (await createUser({ email: "owner@example.com", name: "Owner", role: "owner", passwordHash: null }))!;
const memberUser = (await createUser({ email: "member@example.com", name: "Member", role: "member", passwordHash: null }))!;
const owner: Principal = { kind: "user", userId: ownerUser.id, name: "Owner", email: ownerUser.email, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null };
const member: Principal = { kind: "user", userId: memberUser.id, name: "Member", email: memberUser.email, role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null };
const as = (p: Principal) => ({ [PRINCIPAL_HEADER]: signPrincipal(p) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const patch = (id: string, p: Principal, body: unknown) =>
  deviceRoute.PATCH(new Request(`${SITE}/api/devices/${id}`, { method: "PATCH", headers: { "content-type": "application/json", ...as(p) }, body: JSON.stringify(body) }), ctx(id));
const del = (id: string, p: Principal) => deviceRoute.DELETE(new Request(`${SITE}/api/devices/${id}`, { method: "DELETE", headers: as(p) }), ctx(id));

/** A machine that ran `phd login` as `who`: a device token, bound to the device it registered. */
async function loggedInDevice(who: Principal, id: string) {
  const { raw, token } = await mintToken({ kind: "device", name: id, userId: who.userId, scopes: ["read", "write"] });
  const asToken: Principal = { ...who, kind: "token", name: id, scopes: ["read", "write"], tokenId: token.tid, deviceId: null };
  const d = await registerDevice({ id, name: id }, asToken);
  assert.ok(!("error" in d));
  return { raw, principal: { ...asToken, deviceId: id } as Principal };
}

test("a member cannot rename, re-path or remove another person's device — nor sign it out", async () => {
  const laptop = await loggedInDevice(owner, "owner-laptop");
  const rename = await patch("owner-laptop", member, { name: "pwned", paths: { p1: "/tmp/evil" } });
  assert.equal(rename.status, 403, await rename.clone().text());
  const remove = await del("owner-laptop", member);
  assert.equal(remove.status, 403, await remove.clone().text());
  assert.match((await remove.json()).error, /someone else/);

  const d = await getDevice("owner-laptop");
  assert.equal(d?.name, "owner-laptop", "the name did not change");
  assert.deepEqual(d?.paths, {}, "the paths did not change");
  evictAllCredentials();
  assert.ok(await principalForToken(laptop.raw), "the owner's device token still works");
});

test("a device token changes or removes only its own device", async () => {
  await loggedInDevice(owner, "owner-desktop");
  const memberBox = await loggedInDevice(member, "member-box");
  assert.equal((await patch("owner-desktop", memberBox.principal, { name: "pwned" })).status, 403);
  assert.equal((await del("owner-desktop", memberBox.principal)).status, 403);
  // even a token of the device's own person may not act on a device it is not
  const ownerOther = await loggedInDevice(owner, "owner-server");
  assert.equal((await patch("owner-desktop", ownerOther.principal, { name: "x" })).status, 403);

  const self = await patch("member-box", memberBox.principal, { name: "Member box" });
  assert.equal(self.status, 200, await self.clone().text());
  assert.equal((await del("member-box", memberBox.principal)).status, 200, "a device may remove itself");
});

test("a person manages their own devices; an owner (admin) manages anyone's", async () => {
  const mine = await loggedInDevice(member, "member-laptop");
  assert.equal((await patch("member-laptop", member, { name: "My laptop" })).status, 200);
  await loggedInDevice(member, "member-tablet");
  assert.equal((await patch("member-tablet", owner, { name: "Member tablet" })).status, 200, "an admin may rename anyone's device");
  assert.equal((await del("member-tablet", owner)).status, 200, "an admin may remove anyone's device");
  assert.equal((await del("member-laptop", member)).status, 200);
  evictAllCredentials();
  assert.equal(await principalForToken(mine.raw), null, "removing a device still signs it out");
  assert.equal((await del("no-such-device", member)).status, 404);
});

test("removing a computer that shares an access key says who still comes in with it, or who is signed out too", async () => {
  // A key belongs to the first computer that signed in with it. Before, the page said "removed and signed out" of the second one too,
  // and nothing of the others when the first one took the key along.
  const { raw, token } = await mintToken({ kind: "api", name: "My computers", userId: memberUser.id, scopes: ["read", "write"] });
  const withKey: Principal = { ...member, kind: "token", name: token.name, tokenId: token.tid, deviceId: null };
  for (const id of ["key-office", "key-lost", "key-server"]) assert.ok(!("error" in await registerDevice({ id, name: id }, withKey)));
  await loggedInDevice(member, "own-sign-in");
  const removed = await del("key-lost", member);
  assert.equal(removed.status, 200);
  evictAllCredentials();
  assert.ok(await principalForToken(raw), "the other computers are not signed out");
  assert.deepEqual(await removed.json(), { ok: true, openKey: "My computers", alsoOut: [] });
  const first = await del("key-office", member);
  evictAllCredentials();
  assert.equal(await principalForToken(raw), null, "the computer the key belongs to takes it along");
  assert.deepEqual(await first.json(), { ok: true, openKey: null, alsoOut: ["key-server"] });
  assert.deepEqual(await (await del("own-sign-in", member)).json(), { ok: true, openKey: null, alsoOut: [] });
});

test("Access data is for a person: a token is refused when reading it, however wide its scope", async () => {
  const readToken: Principal = { ...member, kind: "token", name: "read-only key", scopes: ["read"], tokenId: "tok_read" };
  const adminToken: Principal = { ...owner, kind: "token", name: "admin key", scopes: ["read", "write", "admin"], tokenId: "tok_admin" };
  const get = (path: string, p: Principal) => new Request(`${SITE}${path}`, { headers: as(p) });
  const reads: Array<[string, (r: Request) => Promise<Response>]> = [
    ["/api/access/sessions", sessionsRoute.GET],
    ["/api/access/tokens", tokensRoute.GET],
    ["/api/access/clients", clientsRoute.GET],
  ];
  for (const [path, handler] of reads) {
    const r = await handler(get(path, readToken));
    assert.equal(r.status, 403, `${path} answered a read token with ${r.status}`);
    assert.equal((await r.json()).code, "person_required", path);
    assert.equal((await handler(get(path, member))).status, 200, `${path} still answers the person`);
  }
  const adminReads: Array<[string, (r: Request) => Promise<Response>]> = [
    ["/api/access/users", usersRoute.GET],
    ["/api/access/audit", auditRoute.GET],
    ["/api/access/invites", invitesRoute.GET],
  ];
  for (const [path, handler] of adminReads) {
    const r = await handler(get(path, adminToken));
    assert.equal(r.status, 403, `${path} answered an admin token with ${r.status}`);
    assert.equal((await handler(get(path, owner))).status, 200, `${path} still answers the owner`);
  }
});
