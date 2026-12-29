import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

/*
  The name of a person: who may change it, and which names nobody can have (#card1719).

  >>> WHY two names are refused: the pages say "Claude" for what Claude did and "You" for whoever reads. Somebody with one of
  these names could not be told from them in the history of a card, in the log and in the Bin.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-names";
process.env.PHD_AUTH = "required";
process.env.PHD_SETUP_CODE = "AAAA-BBBB";
process.env.PHD_ALLOWED_EMAILS = "@example.com";

const { claimWithPassword, joinWithInvite, signInWithProvider, SIGN_IN_MESSAGE } = await import("../src/lib/auth/signIn");
const { cleanName, createUser, getUser, isClaimed, nameTaken, patchUser, scopesForRole } = await import("../src/lib/auth/users");
const { createInvite } = await import("../src/lib/auth/invites");
const { listAudit } = await import("../src/lib/auth/audit");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { resetStores } = await import("../src/lib/store");
const { PATCH } = await import("../src/app/api/access/users/[id]/route");
type User = NonNullable<Awaited<ReturnType<typeof createUser>>>;

beforeEach(() => { resetStores(); delete (globalThis as { __phdClaimed?: boolean }).__phdClaimed; });
after(() => resetStores());

const PASSWORD = "a long made-up password", req = () => new Request("https://phd.example.com/setup");
const claim = (name: string) => claimWithPassword(req(), { setupCode: "AAAA-BBBB", name, email: "alex@example.com", password: PASSWORD });
const person = async (name: string, role: "owner" | "member" = "member") => (await createUser({ email: `${name.toLowerCase()}@example.com`, name, role }))!;

test("Claude and You are refused in any letters and with anything around them, and a longer name is somebody's", () => {
  for (const name of ["Claude", "claude", " CLAUDE ", "You", "yOU", "Y\u200bou", "“You”", "(Claude)", "C l a u d e", "Ｃｌａｕｄｅ", "Claude."]) assert.ok(nameTaken(name), name);
  for (const name of ["Claude Monet", "Claudette", "Youssef", "Young", "Kim", ""]) assert.ok(!nameTaken(name), name);
});

test("a name has no e-mail address in it", () => {
  for (const [typed, kept] of [["Mia (mia@example.com)", "Mia"], ["Mia Berg <mia@example.com>", "Mia Berg"], ["Mia (at mia@example.com)", "Mia"], ["Mia mia@example.com", "Mia"], ["mia@example.com", "mia"], ["(mia@example.com)", ""], ["Mia (Team A)", "Mia (Team A)"], ["  Mia \n Berg ", "Mia Berg"]])
    assert.equal(cleanName(typed), kept, typed);
  assert.equal(cleanName("(".repeat(60_000)).length, 80, "a very long one costs no time");
});

test("signs that nobody sees make no name, and turn none around", async () => {
  // U+202E shows the letters behind it from right to left: this one read "Claude" on every page.
  assert.equal(cleanName("\u202eedualC"), "edualC");
  for (const typed of ["\u200b", "\u2060 \u200d\ufeff", "\u00ad"]) assert.equal(cleanName(typed), "", JSON.stringify(typed));
  for (const name of ["\u0995\u09cd\u200d\u09b7", "\u0645\u06cc\u200c\u0646\u0627", "Zoë \u{1f469}\u200d\u{1f33e}"]) assert.equal(cleanName(name), name, "Bengali, Persian and a picture need the signs that join");
  const kim = await person("Kim");
  assert.deepEqual(await change(signedIn(kim), kim.id, { name: "\u200b" }), { status: 400, error: "Enter a name." });
});

test("the first owner and an invited person cannot take these names, and can try again with another one", async () => {
  assert.deepEqual(await claim(" claude "), { ok: false, error: "name_taken" });
  assert.equal(await isClaimed(), false, "the workspace still waits for its owner");
  assert.match(SIGN_IN_MESSAGE.name_taken, /Claude and You/);
  const first = await claim("Alex Moreau");
  assert.ok(first.ok);

  const { code } = await createInvite("kim@example.com", "member", "Alex Moreau");
  assert.deepEqual(await joinWithInvite(req(), { code, name: "YOU", password: PASSWORD }), { ok: false, error: "name_taken" });
  const kim = await joinWithInvite(req(), { code, name: "Kim (kim@example.com)", password: PASSWORD });
  assert.deepEqual(kim.ok && kim.user.name, "Kim");
});

test("a provider that brings one of these names gets the part before the @, or a plain name", async () => {
  await claim("Alex Moreau");
  const via = async (name: string, email: string) => { const r = await signInWithProvider(req(), { provider: "google", subject: email, email, name }, { claim: false }); return r.ok && r.user.name; };
  assert.equal(await via("You", "ravi@example.com"), "ravi");
  assert.equal(await via("Claude", "claude@example.com"), "New person");
  assert.equal(await via("Mia Berg", "mia@example.com"), "Mia Berg");
});

/* ── changing it ── */
const signedIn = (u: User, kind: "user" | "token" = "user") => ({ "content-type": "application/json", [PRINCIPAL_HEADER]: signPrincipal({ kind, userId: u.id, name: u.name, email: u.email, role: u.role, scopes: scopesForRole(u.role), tokenId: kind === "token" ? "tok_1" : null, deviceId: null }) });
async function change(who: Record<string, string>, id: string, body: unknown): Promise<{ status: number; error?: string }> {
  const res = await PATCH(new Request("https://phd.example.com/api/access/users/x", { method: "PATCH", headers: who, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, ...(await res.json()) };
}

test("an owner changes everybody's name, and each person their own and nothing else", async () => {
  const asha = await person("Asha", "owner"), ravi = await person("Ravi"), kim = await person("Kim"), nameOf = async (u: User) => (await getUser(u.id))!.name;
  assert.equal((await change(signedIn(asha), ravi.id, { name: "Ravi Nair" })).status, 200);
  assert.equal((await change(signedIn(kim), kim.id, { name: "Kim Larsen (kim@example.com)" })).status, 200);
  assert.deepEqual([await nameOf(ravi), await nameOf(kim)], ["Ravi Nair", "Kim Larsen"]);
  // The answer does not wait for this list to be written (`audit`), so on a busy computer the second line can still be on its way.
  const heard = async () => (await listAudit()).filter((e) => e.event === "user.update").map((e) => [e.actor, e.detail]);
  let said = await heard();
  for (const until = Date.now() + 5000; said.length < 2 && Date.now() < until;) { await new Promise((r) => setTimeout(r, 10)); said = await heard(); }
  assert.deepEqual(said.sort(), [["Asha", "ravi@example.com: called Ravi Nair now"], ["Kim", "kim@example.com: called Kim Larsen now"]]);

  for (const [who, id, body] of [[signedIn(kim), ravi.id, { name: "Kimmy" }], [signedIn(kim), "u_nobody", { name: "Kimmy" }], [signedIn(kim), kim.id, { role: "owner" }], [signedIn(kim), kim.id, { name: "Kimmy", role: "owner" }], [signedIn(kim), kim.id, { name: "Kimmy", disabled: false }], [signedIn(kim, "token"), kim.id, { name: "Kimmy" }]] as const)
    assert.equal((await change(who, id, body)).status, 403, JSON.stringify(body));
  for (const name of ["Claude", " you "]) assert.deepEqual(await change(signedIn(asha), ravi.id, { name }), { status: 400, error: SIGN_IN_MESSAGE.name_taken });
  assert.equal((await change(signedIn(asha), ravi.id, { name: "(ravi@example.com)" })).status, 400);
  assert.deepEqual([await nameOf(ravi), await nameOf(kim), (await getUser(kim.id))!.role], ["Ravi Nair", "Kim Larsen", "member"]);
});

test("a name from before with an address in brackets is cut where it is read", async () => {
  const { withNames } = await import("../src/lib/whoDidIt");
  const asha = await person("Asha", "owner"), mia = await person("Mia");
  await patchUser(mia.id, { name: "Mia (mia@example.com)" });
  assert.deepEqual((await withNames({ userId: asha.id }, [{ personId: mia.id, by: "you" }], (e) => [e.by, "2027-01-01"])).map((e) => (e as { person?: string }).person), ["Mia"]);
});
