import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

/*
  Nobody joins a workspace before its owner has claimed it.

  >>> WHY: invitations and `PHD_ALLOWED_EMAILS` admit people INTO a workspace that someone owns.
  Before the claim, an allow-listed Google/GitHub sign-in used to create a member — and because
  "claimed" meant "any user exists", the deployer's setup code then answered "already has an
  owner" for good: a workspace with members and no owner, which nothing in the app can repair.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-auth-claim";
process.env.PHD_AUTH = "required";
process.env.PHD_SETUP_CODE = "AAAA-BBBB-CCCC-DDDD";
process.env.PHD_ALLOWED_EMAILS = "@company.example";

const { signInWithProvider, claimWithPassword } = await import("../src/lib/auth/signIn");
const { createUser, isClaimed, listUsers } = await import("../src/lib/auth/users");
const { createInvite } = await import("../src/lib/auth/invites");
const { claimSession } = await import("../src/lib/claude/sync");
const { resetStores } = await import("../src/lib/store");

const fresh = () => {
  resetStores();
  delete (globalThis as { __phdClaimed?: boolean }).__phdClaimed;
};
beforeEach(fresh);
after(() => resetStores());

const req = () => new Request("https://phd.example.com/api/auth/google/callback");
const owners = async () => (await listUsers()).filter((u) => u.role === "owner").length;

test("before the claim, an allow-listed provider sign-in is refused and the owner claim still works", async () => {
  assert.equal(await isClaimed(), false);
  const early = await signInWithProvider(req(), { provider: "google", subject: "s1", email: "colleague@company.example", name: "C" }, { claim: false });
  assert.deepEqual(early, { ok: false, error: "not_invited" });
  assert.equal((await listUsers()).length, 0, "no member was created");
  assert.equal(await isClaimed(), false);

  const claim = await claimWithPassword(req(), { setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", email: "owner@company.example", password: "a-long-enough-password" });
  assert.ok(claim.ok && claim.user.role === "owner", JSON.stringify(claim));
  assert.equal(await isClaimed(), true);

  const later = await signInWithProvider(req(), { provider: "google", subject: "s1", email: "colleague@company.example", name: "C" }, { claim: false });
  assert.ok(later.ok && later.user.role === "member", "once there is an owner, the allow-list admits members again");
});

test("a question that was asked before sign-in was turned on makes nobody the owner (#card2000)", async () => {
  // The open local dashboard: the prompt hook holds the id of the session.
  await claimSession("5e55feed-0000-4000-8000-000000000000", { kind: "local", userId: null, name: "Local", email: null, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
  assert.equal(await isClaimed(), false);
  const claim = await claimWithPassword(req(), { setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", email: "owner@company.example", password: "a-long-enough-password" });
  assert.ok(claim.ok && claim.user.role === "owner", JSON.stringify(claim));
});

test("before the claim, an invitation does not admit anyone either", async () => {
  // An invitation needs an owner to write it; one left over from an earlier life of the database must still not count.
  await createInvite("pat@team.example", "owner", "nobody");
  const r = await signInWithProvider(req(), { provider: "github", subject: "gh-1", email: "pat@team.example", name: "Pat" }, { claim: false });
  assert.deepEqual(r, { ok: false, error: "not_invited" });
  assert.equal(await owners(), 0);
  assert.equal(await isClaimed(), false);
});

test("the owner claim through a provider (setup code checked at start) still makes an owner", async () => {
  const r = await signInWithProvider(req(), { provider: "google", subject: "s-owner", email: "owner@company.example", name: "Owner" }, { claim: true });
  assert.ok(r.ok && r.created && r.user.role === "owner", JSON.stringify(r));
  assert.equal(await isClaimed(), true);
  const second = await claimWithPassword(req(), { setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Late", email: "late@company.example", password: "a-long-enough-password" });
  assert.deepEqual(second, { ok: false, error: "already_claimed" });
});

test("a workspace that has members but no owner (left by the old rule) can still be claimed", async () => {
  await createUser({ email: "colleague@company.example", name: "C", role: "member", googleSub: "s1" });
  assert.equal(await isClaimed(), false, "members alone do not make a workspace claimed");
  const sameEmail = await claimWithPassword(req(), { setupCode: "AAAA-BBBB-CCCC-DDDD", name: "C", email: "colleague@company.example", password: "a-long-enough-password" });
  assert.deepEqual(sameEmail, { ok: false, error: "exists" }, "an address that already has an account cannot become the owner by the setup form");
  assert.equal(await isClaimed(), false, "that refusal did not use the claim up");
  const claim = await claimWithPassword(req(), { setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", email: "owner@company.example", password: "a-long-enough-password" });
  assert.ok(claim.ok && claim.user.role === "owner", JSON.stringify(claim));
  assert.equal(await owners(), 1);
});
