import "server-only";
import { isHosted } from "../runtime";
import { audit } from "./audit";
import { MAX_PASSWORD, MIN_PASSWORD, hashPassword, safeEqual, verifyPassword } from "./crypto";
import { clientIp } from "./http";
import { deleteInvite, findInviteByCode, findInviteByEmail } from "./invites";
import type { ProviderIdentity } from "./providers";
import { methodSwitchedOff } from "./signInSettings";
import {
  claimWorkspace, cleanName, createUser, emailAllowed, findUserByEmail, findUserByProvider, isClaimed, normalizeEmail, patchUser,
  type User,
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
  | "weak_password" | "invalid_email" | "invite_invalid" | "exists" | "method_off";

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

/** 1 — claim a fresh workspace with a password. */
export async function claimWithPassword(req: Request, input: { setupCode?: unknown; name?: unknown; email?: unknown; password?: unknown }): Promise<SignInResult> {
  if (await isClaimed()) return refuse("already_claimed");
  if (await methodSwitchedOff("password")) return refuse("method_off");
  if (!setupCodeOk(input.setupCode)) return refuse("setup_code");
  const email = normalizeEmail(input.email);
  if (!email) return refuse("invalid_email");
  if (passwordProblem(input.password)) return refuse("weak_password");
  // >>> Checked BEFORE taking the one-time claim: an address that already has an account (a member
  // left from before there was an owner) would fail `createUser` after the lock is held, and leave
  // a claimed workspace with no owner.
  if (await findUserByEmail(email)) return refuse("exists");
  const passwordHash = await hashPassword(input.password as string);
  if (!(await claimWorkspace(email))) return refuse("already_claimed");
  const user = await createUser({ email, name: cleanName(input.name), role: "owner", passwordHash });
  if (!user) return refuse("already_claimed");
  audit("workspace.claim", { actor: user.name, userId: user.id, detail: `owner ${email} (password)`, ip: clientIp(req) });
  await stampLogin(user, req, "password");
  return { ok: true, user, created: true };
}

/** 2 — email + password. */
export async function signInWithPassword(req: Request, input: { email?: unknown; password?: unknown }): Promise<SignInResult> {
  if (await methodSwitchedOff("password")) return refuse("method_off");
  const email = normalizeEmail(input.email);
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

/** 3, 4, 5 (and 1 when `claim`) — a Google/GitHub identity arrives. */
export async function signInWithProvider(req: Request, who: ProviderIdentity, opts: { claim: boolean }): Promise<SignInResult> {
  if (await methodSwitchedOff(who.provider)) return refuse("method_off");
  const field = who.provider === "google" ? "googleSub" : "githubId";
  const how = who.provider;

  const linked = await findUserByProvider(who.provider, who.subject);
  if (linked) {
    if (linked.disabled) return refuse("disabled");
    await stampLogin(linked, req, how);
    return { ok: true, user: linked, created: false };
  }
  if (!who.email) return refuse("email_unverified");

  const byEmail = await findUserByEmail(who.email);
  if (byEmail) {
    if (byEmail.disabled) return refuse("disabled");
    await patchUser(byEmail.id, { [field]: who.subject });
    audit("user.link", { actor: byEmail.name, userId: byEmail.id, detail: `${how} linked`, ip: clientIp(req) });
    await stampLogin(byEmail, req, how);
    return { ok: true, user: { ...byEmail, [field]: who.subject }, created: false };
  }

  const make = async (role: "owner" | "member", why: string): Promise<SignInResult> => {
    const user = await createUser({ email: who.email as string, name: cleanName(who.name), role, [field]: who.subject });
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
  const passwordHash = await hashPassword(input.password as string);
  const user = await createUser({ email: invite.email, name: cleanName(input.name), role: invite.role, passwordHash });
  if (!user) return refuse("exists");
  await deleteInvite(invite.id).catch(() => {});
  audit("user.create", { actor: user.name, userId: user.id, detail: `${invite.role} ${user.email} (invitation link)`, ip: clientIp(req) });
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
  weak_password: `Use a password of at least ${MIN_PASSWORD} characters.`,
  invalid_email: "Enter a valid email address.",
  invite_invalid: "That invitation link is not valid any more. Ask for a new one.",
  exists: "An account with that email already exists. Sign in instead.",
  provider_off: "That sign-in method is not set up.",
  method_off: "That way of signing in is turned off for this workspace. Use another one, or ask the workspace owner.",
  provider_state: "The sign-in took too long or was started in another browser. Try again.",
  provider_exchange: "The provider did not confirm the sign-in. Try again.",
  provider_profile: "The provider did not return a profile. Try again.",
  provider_unreachable: "The provider could not be reached. Try again.",
  provider_denied: "The sign-in was cancelled.",
};
