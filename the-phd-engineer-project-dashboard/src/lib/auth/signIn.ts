import "server-only";
import { isHosted } from "../runtime";
import { audit } from "./audit";
import { MAX_PASSWORD, MIN_PASSWORD, hashPassword, safeEqual, verifyPassword } from "./crypto";
import {
  firebaseKeepsPasswords, firebasePasswordSignIn, firebaseReady, firebaseSignUp, type FirebaseError, type FirebaseIdentity, type FirebaseSettings,
} from "./firebase";
import { clientIp } from "./http";
import { deleteInvite, findInviteByCode, findInviteByEmail } from "./invites";
import type { ProviderIdentity } from "./providers";
import { methodSwitchedOff } from "./signInSettings";
import {
  claimWorkspace, cleanName, createUser, emailAllowed, findUserByEmail, findUserByProvider, isClaimed, NAME_TAKEN, nameTaken, normalizeEmail,
  patchUser, type User, type UserDoc,
} from "./users";

/**
 * WHO MAY COME IN — every way a person becomes a signed-in user, decided in one file.
 *
 *   1. the one-time OWNER CLAIM of a fresh workspace (password, or Google/GitHub)
 *   2. email + password of an existing account
 *   3. Google/GitHub for an existing account (matched by provider id, then by VERIFIED email)
 *   4. an INVITATION — by provider sign-in with the invited address, or by its link + a password
 *   5. the allow-list (`PHD_ALLOWED_EMAILS`) — provider sign-in creates a member
 * Anything else is refused.
 *
 * WHEN FIREBASE KEEPS THE PASSWORDS (`PHD_IDENTITY=firebase`, lib/auth/firebase.ts), the same five
 * ways in, with Firebase checking the password and Google going through Firebase:
 *   - 1, 2 and 4 send the password to Firebase (sign-in, or sign-up for a new account) and believe
 *     only the ID token that comes back. No password and no hash is kept in this app's database.
 *   - Google is `signInWithProvider` with what Firebase's token says (`firebaseGoogleIdentity`).
 *   - An account is found by its Firebase uid first, then by its email ONLY when Firebase says
 *     that email is verified, or when the password Firebase just checked belongs to that address.
 * >>> WHY not "the email matches" alone: a Firebase project can be shared with other apps, where
 * anyone may sign up with any address. A stranger who signed up there with the owner's address,
 * unverified, would otherwise walk in as the owner.
 *
 * >>> RULE: these functions decide and record; they never set a cookie. The route starts the
 * session only after getting a User back, so there is no path that signs someone in "by accident".
 * >>> RULE: every refusal that depends on whether an account exists answers the same way
 * (`bad_credentials`) — the login form must not be a tool for finding out who has an account.
 * >>> RULE: a way in the owner switched off (Access → Sign-in, lib/auth/signInSettings.ts) is
 * refused here, first, whoever is asking (`method_off`). The routes refuse it earlier too, so no
 * provider is contacted and no attempt is counted; this is the second lock.
 */

export type SignInError =
  | "bad_credentials" | "disabled" | "not_invited" | "email_unverified" | "already_claimed" | "setup_code"
  | "weak_password" | "invalid_email" | "name_taken" | "invite_invalid" | "exists" | "method_off"
  | "firebase_throttled" | "firebase_off" | "firebase_weak" | "provider_unreachable" | "firebase_other";

export type SignInResult = { ok: true; user: User; created: boolean } | { ok: false; error: SignInError };

const refuse = (error: SignInError): SignInResult => ({ ok: false, error });

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters`;
  if (password.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters`;
  return null;
}

/**
 * Is a setup code needed to claim this workspace, and is `given` it?
 *
 * >>> WHY a code at all: a freshly deployed service has a public URL and no owner. Without a
 * second factor, whoever finds the URL first owns the workspace. The deploy creates a random
 * `PHD_SETUP_CODE` and shows it to the person who ran the deploy — nobody else has it.
 * >>> Hosted REQUIRES it: with no code configured the claim is closed, not open. A local
 * dashboard that opted into sign-in needs it only if one is set.
 */
export function setupCodeRequired(): boolean {
  return isHosted() || Boolean((process.env.PHD_SETUP_CODE || "").trim());
}
export function setupCodeOk(given: unknown): boolean {
  const want = (process.env.PHD_SETUP_CODE || "").trim();
  if (!want) return !isHosted();
  return typeof given === "string" && safeEqual(given.trim(), want);
}

async function stampLogin(user: User, req: Request, how: string): Promise<void> {
  await patchUser(user.id, { lastLoginAt: new Date().toISOString() }).catch(() => {});
  audit("login.ok", { actor: user.name, userId: user.id, detail: how, ip: clientIp(req) });
}

/* ── Firebase keeps the passwords ─────────────────────────────────────────────────────────── */

/**
 * Who checks a password right now: this app (`"app"`), Firebase (its settings), or nobody
 * (`"broken"`: Firebase was chosen and is not set up).
 * >>> RULE: fails closed. With `PHD_IDENTITY=firebase` and no key, a password is refused
 * (`firebase_off`), never checked against this app's own hashes instead: the owner chose Firebase,
 * and an old hash left in the database must not open the door they meant Firebase to keep.
 */
export function passwordKeeper(): FirebaseSettings | "app" | "broken" {
  if (!firebaseKeepsPasswords()) return "app";
  return firebaseReady() ?? "broken";
}

/** Firebase's refusal in this file's words (the routes then answer as they do for the app's own). */
function fromFirebase(e: FirebaseError): SignInError {
  // >>> Firebase's own password policy is not this app's "10 characters": its refusal gets its own words.
  if (e === "weak_password") return "firebase_weak";
  return e === "bad_credentials" || e === "disabled" || e === "exists" || e === "firebase_throttled"
    || e === "firebase_off" || e === "provider_unreachable" ? e : "firebase_other";
}

/**
 * The fields that say a person signs in through Firebase, for a new account or a link.
 * `viaPassword`: Firebase just checked a password for them, so it holds one.
 */
function firebaseFields(who: FirebaseIdentity, viaPassword: boolean): Partial<UserDoc> {
  return { firebaseUid: who.uid, ...(viaPassword ? { firebasePassword: true } : {}), ...(who.googleId ? { googleSub: who.googleId } : {}) };
}

/**
 * A password Firebase knows: sign in to Firebase, or — when `create` — make the Firebase account,
 * and if Firebase already has one for this address, sign in to it with the same password (the
 * person may have made it earlier, for this or another app of the same project).
 * >>> The password itself is never stored here: `passwordHash` stays null.
 */
async function firebasePassword(s: FirebaseSettings, email: string, password: string, name: string, create: boolean): Promise<FirebaseIdentity | SignInError> {
  if (create) {
    const made = await firebaseSignUp(s, email, password, name);
    if (!("error" in made)) return made.who;
    if (made.error !== "exists") return fromFirebase(made.error);
  }
  const signed = await firebasePasswordSignIn(s, email, password);
  if ("error" in signed) return create && signed.error === "bad_credentials" ? "exists" : fromFirebase(signed.error);
  // >>> The token's own email must be the address typed. Firebase answers for the account the
  // password opened; a mismatch is not a sign-in to the account this form named.
  if (signed.who.email !== email) return "bad_credentials";
  return signed.who;
}

/**
 * What a NEW account stores about its password: this app's own scrypt hash, or — when Firebase
 * keeps the passwords — no hash, and the Firebase account the password was given to.
 */
async function newPasswordFields(email: string, password: string, name: string): Promise<Partial<UserDoc> | SignInError> {
  const k = passwordKeeper();
  if (k === "broken") return "firebase_off";
  if (k === "app") return { passwordHash: await hashPassword(password) };
  const who = await firebasePassword(k, email, password, name, true);
  return typeof who === "string" ? who : { passwordHash: null, ...firebaseFields(who, true) };
}

/** 1 — claim a fresh workspace with a password. */
export async function claimWithPassword(req: Request, input: { setupCode?: unknown; name?: unknown; email?: unknown; password?: unknown }): Promise<SignInResult> {
  if (await isClaimed()) return refuse("already_claimed");
  if (await methodSwitchedOff("password")) return refuse("method_off");
  if (!setupCodeOk(input.setupCode)) return refuse("setup_code");
  const email = normalizeEmail(input.email);
  if (!email) return refuse("invalid_email");
  if (passwordProblem(input.password)) return refuse("weak_password");
  if (nameTaken(cleanName(input.name))) return refuse("name_taken");
  // >>> Checked BEFORE taking the one-time claim: an address that already has an account (a member
  // left from before there was an owner) would fail `createUser` after the lock is held, and leave
  // a claimed workspace with no owner.
  if (await findUserByEmail(email)) return refuse("exists");
  const fields = await newPasswordFields(email, input.password as string, cleanName(input.name));
  if (typeof fields === "string") return refuse(fields);
  if (!(await claimWorkspace(email))) return refuse("already_claimed");
  const user = await createUser({ email, name: cleanName(input.name), role: "owner", ...fields });
  if (!user) return refuse("already_claimed");
  audit("workspace.claim", { actor: user.name, userId: user.id, detail: `owner ${email} (${fields.firebaseUid ? "password, kept by Firebase" : "password"})`, ip: clientIp(req) });
  await stampLogin(user, req, "password");
  return { ok: true, user, created: true };
}

/**
 * 2 with Firebase — the password goes to Firebase; the account is the one Firebase's token names.
 *
 * Which account:
 *   - the one linked to this Firebase uid;
 *   - else the account of the address typed, which is then linked — but ONLY when Firebase says
 *     the address is verified, or the password typed is also that account's own password here
 *     (the account was made before Firebase kept the passwords). See the header: a Firebase
 *     project shared with another app lets anyone sign up there with anyone's address.
 *   - Firebase has no account for the address yet, and the account here has its own password,
 *     and that password was typed: the account MOVES to Firebase. Firebase gets the same password
 *     (sign-up), the account is linked, and the hash here is cleared — from then on Firebase alone
 *     keeps it. Nobody has to choose a new password on the day the owner switches to Firebase.
 * >>> Every other case is `bad_credentials`, the same words as a wrong password: the form must not
 * tell anyone who has an account. An account linked to ANOTHER Firebase uid is refused too (the
 * address was deleted and made again in Firebase); the owner unlinks it (Access → People).
 * >>> Timing: a refusal by Firebase always runs one scrypt check (against the account's hash, or
 * the decoy), so an address with an old hash here answers as slowly as one without.
 */
async function signInWithFirebasePassword(req: Request, s: FirebaseSettings, email: string | null, password: unknown): Promise<SignInResult> {
  const typed = typeof password === "string" ? password : "";
  const fail = (why: string): SignInResult => {
    audit("login.fail", { detail: `${email ?? "invalid address"}${why ? ` (${why})` : ""}`, ip: clientIp(req) });
    return refuse("bad_credentials");
  };
  if (!email || !typed) return fail("");

  const who = await firebasePassword(s, email, typed, "", false);
  if (typeof who === "string") {
    if (who !== "bad_credentials" && who !== "disabled") return refuse(who);
    // Firebase does not know this password for this address. Perhaps the account here is one
    // that has not moved to Firebase yet: its own hash decides.
    const local = await findUserByEmail(email);
    const own = await verifyPassword(typed, local?.passwordHash ?? null);
    if (who === "disabled" || !local || !own || local.firebaseUid) return fail(who === "disabled" ? "turned off in Firebase" : "refused by Firebase");
    if (local.disabled) return refuse("disabled");
    const made = await firebaseSignUp(s, email, typed, local.name);
    // >>> Firebase already has an account for this address, with another password: someone made it
    // (perhaps the person, for another app). Not linked: the person uses "Forgot password", which
    // proves the address to Firebase, and signs in with the password they choose there.
    if ("error" in made) return made.error === "exists" ? fail("a Firebase account with another password already has this address: use Forgot password") : refuse(fromFirebase(made.error));
    await patchUser(local.id, { passwordHash: null, ...firebaseFields(made.who, true) });
    audit("user.link", { actor: local.name, userId: local.id, detail: "password moved to Firebase", ip: clientIp(req) });
    await stampLogin(local, req, "password (moved to Firebase)");
    return { ok: true, user: { ...local, passwordHash: null, ...firebaseFields(made.who, true) }, created: false };
  }

  const linked = await findUserByProvider("firebase", who.uid);
  const user = linked ?? (await findUserByEmail(email));
  if (!user) return fail("a Firebase account with no person here");
  if (user.firebaseUid && user.firebaseUid !== who.uid) return fail("linked to another Firebase account");
  if (!linked) {
    const own = Boolean(user.passwordHash) && (await verifyPassword(typed, user.passwordHash));
    if (!who.emailVerified && !own) return fail("its address is not verified in Firebase");
  }
  if (user.disabled) return refuse("disabled");
  // The hash here goes once Firebase keeps this person's password: two copies would differ the day
  // one of them changes, and the old one would come back to life if the owner ever switched back.
  const link: Partial<UserDoc> = { ...firebaseFields(who, true), ...(user.passwordHash ? { passwordHash: null } : {}) };
  if (!linked || !user.firebasePassword || user.passwordHash) {
    await patchUser(user.id, link);
    if (!linked) audit("user.link", { actor: user.name, userId: user.id, detail: "Firebase account linked (password)", ip: clientIp(req) });
  }
  await stampLogin(user, req, "password (Firebase)");
  return { ok: true, user: { ...user, ...link }, created: false };
}

/** 2 — email + password. */
export async function signInWithPassword(req: Request, input: { email?: unknown; password?: unknown }): Promise<SignInResult> {
  if (await methodSwitchedOff("password")) return refuse("method_off");
  const email = normalizeEmail(input.email);
  const keeper = passwordKeeper();
  if (keeper === "broken") return refuse("firebase_off");
  if (keeper !== "app") return signInWithFirebasePassword(req, keeper, email, input.password);
  const user = email ? await findUserByEmail(email) : null;
  // Always run the (slow) verification — against a decoy when there is no such account — so the
  // response time says nothing about whether the address is registered.
  const ok = await verifyPassword(typeof input.password === "string" ? input.password : "", user?.passwordHash ?? null);
  if (!user || !ok) {
    audit("login.fail", { detail: email ?? "invalid address", ip: clientIp(req) });
    return refuse("bad_credentials");
  }
  if (user.disabled) return refuse("disabled");
  await stampLogin(user, req, "password");
  return { ok: true, user, created: false };
}

/**
 * Google through Firebase (`PHD_IDENTITY=firebase` with Google turned on there): the identity
 * Firebase's checked token gives, handed to the same rules as a Google sign-in of the app's own.
 * >>> The subject is GOOGLE's account id (the token's `firebase.identities["google.com"]`), not the
 * Firebase uid: it is the value `googleSub` already holds for anyone who signed in with Google
 * before, so they are the same person after the switch. The Firebase uid is stored beside it.
 * >>> The email counts only when Firebase marks it verified (Google's are).
 */
export async function signInWithFirebaseGoogle(req: Request, who: FirebaseIdentity, opts: { claim: boolean }): Promise<SignInResult> {
  if (!who.googleId) return refuse("provider_unreachable");
  const identity: ProviderIdentity = {
    provider: "google", subject: who.googleId, email: who.emailVerified ? who.email : null, name: who.name || (who.email ?? "").split("@")[0],
  };
  return signInWithProvider(req, identity, { ...opts, extra: { firebaseUid: who.uid } });
}

/**
 * 3, 4, 5 (and 1 when `claim`) — a Google/GitHub identity arrives.
 * `extra`: more to remember about the person on this sign-in (the Firebase uid, for Google through
 * Firebase); written when the account is made or linked, or when it does not hold it yet.
 */
export async function signInWithProvider(req: Request, who: ProviderIdentity, opts: { claim: boolean; extra?: Partial<UserDoc> }): Promise<SignInResult> {
  if (await methodSwitchedOff(who.provider)) return refuse("method_off");
  const field = who.provider === "google" ? "googleSub" : "githubId";
  const how = who.provider;
  const extra = opts.extra ?? {};
  // Only what the account does not hold yet: a Firebase uid is never replaced by another one here.
  const missing = (u: User): Partial<UserDoc> => (extra.firebaseUid && !u.firebaseUid ? { firebaseUid: extra.firebaseUid } : {});

  const linked = await findUserByProvider(who.provider, who.subject);
  if (linked) {
    if (linked.disabled) return refuse("disabled");
    const add = missing(linked);
    if (Object.keys(add).length) await patchUser(linked.id, add);
    await stampLogin(linked, req, how);
    return { ok: true, user: { ...linked, ...add }, created: false };
  }
  if (!who.email) return refuse("email_unverified");

  const byEmail = await findUserByEmail(who.email);
  if (byEmail) {
    if (byEmail.disabled) return refuse("disabled");
    const add = { [field]: who.subject, ...missing(byEmail) };
    await patchUser(byEmail.id, add);
    audit("user.link", { actor: byEmail.name, userId: byEmail.id, detail: `${how} linked`, ip: clientIp(req) });
    await stampLogin(byEmail, req, how);
    return { ok: true, user: { ...byEmail, ...add }, created: false };
  }

  const make = async (role: "owner" | "member", why: string): Promise<SignInResult> => {
    const user = await createUser({ email: who.email as string, name: cleanName(who.name), role, [field]: who.subject, ...extra });
    if (!user) return refuse("exists");
    audit("user.create", { actor: user.name, userId: user.id, detail: `${role} ${user.email} (${why})`, ip: clientIp(req) });
    await stampLogin(user, req, how);
    return { ok: true, user, created: true };
  };

  if (opts.claim && !(await isClaimed())) {
    if (!(await claimWorkspace(who.email))) return refuse("already_claimed");
    return make("owner", `claimed with ${how}`);
  }
  // >>> RULE: an invitation or the allow-list admits someone INTO a workspace that has an owner.
  // Before the claim nobody is let in this way — a member created first would leave the workspace
  // without anyone who can administer it.
  if (!(await isClaimed())) {
    audit("login.refused", { detail: `${who.email} (${how}) — the workspace has no owner yet`, ip: clientIp(req) });
    return refuse("not_invited");
  }
  const invite = await findInviteByEmail(who.email);
  if (invite) {
    const made = await make(invite.role, "invited");
    if (made.ok) await deleteInvite(invite.id).catch(() => {});
    return made;
  }
  if (emailAllowed(who.email)) return make("member", "allow-list");
  audit("login.refused", { detail: `${who.email} (${how}) — not invited`, ip: clientIp(req) });
  return refuse("not_invited");
}

/** 4 — an invitation link + a chosen password. */
export async function joinWithInvite(req: Request, input: { code?: unknown; name?: unknown; password?: unknown }): Promise<SignInResult> {
  // A password made here could not be used to sign in again; an invited address can still come in
  // through a provider that is on.
  if (await methodSwitchedOff("password")) return refuse("method_off");
  const invite = typeof input.code === "string" ? await findInviteByCode(input.code) : null;
  if (!invite) return refuse("invite_invalid");
  if (passwordProblem(input.password)) return refuse("weak_password");
  // >>> Checked before Firebase is asked to make an account: a refusal here must not leave one there.
  if (nameTaken(cleanName(input.name))) return refuse("name_taken");
  if (await findUserByEmail(invite.email)) return refuse("exists");
  const fields = await newPasswordFields(invite.email, input.password as string, cleanName(input.name));
  if (typeof fields === "string") return refuse(fields);
  const user = await createUser({ email: invite.email, name: cleanName(input.name), role: invite.role, ...fields });
  if (!user) return refuse("exists");
  await deleteInvite(invite.id).catch(() => {});
  audit("user.create", { actor: user.name, userId: user.id, detail: `${invite.role} ${user.email} (invitation link${fields.firebaseUid ? ", password kept by Firebase" : ""})`, ip: clientIp(req) });
  await stampLogin(user, req, "password");
  return { ok: true, user, created: true };
}

/** What to tell a person for each refusal. One place, so the wording is consistent everywhere. */
export const SIGN_IN_MESSAGE: Record<SignInError | string, string> = {
  bad_credentials: "That email and password do not match.",
  disabled: "This account has been turned off. Ask the workspace owner.",
  not_invited: "That account has not been invited to this workspace.",
  email_unverified: "Your provider has no verified email for that account.",
  already_claimed: "This workspace already has an owner. Sign in instead.",
  setup_code: "That setup code is not right.",
  // Also for one that is too long: "at least 10" was the answer to 300 characters (#card1796).
  weak_password: `Use a password of ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.`,
  invalid_email: "Enter a valid email address.",
  name_taken: NAME_TAKEN,
  invite_invalid: "That invitation link is not valid any more. Ask for a new one.",
  exists: "An account with that email already exists. Sign in instead.",
  provider_off: "That sign-in method is not set up.",
  method_off: "That way of signing in is turned off for this workspace. Use another one, or ask the workspace owner.",
  provider_state: "The sign-in took too long or was started in another browser. Try again.",
  provider_exchange: "The provider did not confirm the sign-in. Try again.",
  provider_profile: "The provider did not return a profile. Try again.",
  provider_unreachable: "The provider could not be reached. Try again.",
  provider_denied: "The sign-in was cancelled.",
  // Firebase Authentication keeps the passwords (PHD_IDENTITY=firebase)
  firebase_throttled: "Firebase is pausing sign-ins from here after too many attempts. Wait a few minutes and try again.",
  firebase_off: "Sign-in through Firebase is not working on this dashboard. Tell the workspace owner: Settings → Cloud says what to fix.",
  firebase_weak: "Firebase's password rules for this workspace refused that password. Try a longer one that mixes letters, digits and symbols.",
  firebase_other: "Firebase did not accept that. Try again.",
};

/**
 * The HTTP status of a refusal that only Firebase gives. Null for every other refusal: each route
 * keeps its own answer for those, as before.
 */
export function firebaseRefusalStatus(e: SignInError): number | null {
  if (e === "firebase_off") return 503;
  if (e === "firebase_throttled") return 429;
  if (e === "provider_unreachable" || e === "firebase_other") return 502;
  return null;
}
