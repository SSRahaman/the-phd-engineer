import "server-only";
import { getDocStore } from "../store";
import { isSafeDocKey, type DocRow } from "../store/docs";
import { SETTINGS, USERS } from "../store/collections";
import { sha256hex } from "./crypto";
import type { Scope } from "./principal";

/**
 * People who can sign in.
 *
 * >>> WHY the id is derived from the email (`u_` + the first 20 hex of its SHA-256): the document
 * store has one atomic primitive, "create only if absent". Keying the user by its email makes
 * "two people cannot register the same address" a property of the database, with no second
 * lookup-then-write that two simultaneous requests could both pass.
 * >>> Consequence: an account's email is its identity and does not change. To move someone to a
 * new address, invite the new one and remove the old.
 *
 * >>> RULE: `passwordHash` never leaves this module's callers — everything that goes to a browser
 * goes through `publicUser()`.
 */

export type Role = "owner" | "member";

export interface UserDoc {
  /** lower-case, trimmed */
  email: string;
  name: string;
  role: Role;
  passwordHash: string | null;
  googleSub: string | null;
  githubId: string | null;
  /**
   * The Firebase Authentication uid this person signs in as, when Firebase keeps the passwords
   * (`PHD_IDENTITY=firebase`, lib/auth/firebase.ts). Optional: a row written before it existed has
   * no such field, and reads as null.
   */
  firebaseUid?: string | null;
  /** Firebase holds a password for this person (they signed up or signed in with one there). */
  firebasePassword?: boolean;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}
export type User = DocRow<UserDoc>;

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  /** HOW this person can sign in — never the credential itself */
  signIn: { password: boolean; google: boolean; github: boolean };
}

export function normalizeEmail(email: unknown): string | null {
  const s = typeof email === "string" ? email.trim().toLowerCase() : "";
  // Deliberately loose: one @, something on both sides, a dot in the domain. The real proof that
  // an address works is that its owner signs in with it.
  if (s.length < 3 || s.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return null;
  return s;
}

export function userIdFor(email: string): string {
  return `u_${sha256hex(email).slice(0, 20)}`;
}

/** owner → everything; member → read + write (no workspace administration). */
export function scopesForRole(role: Role): Scope[] {
  return role === "owner" ? ["read", "write", "admin"] : ["read", "write"];
}

export function publicUser(u: User): PublicUser {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, disabled: u.disabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt,
    // A password Firebase keeps is a password all the same: Access → People says so either way.
    signIn: { password: Boolean(u.passwordHash) || u.firebasePassword === true, google: Boolean(u.googleSub), github: Boolean(u.githubId) },
  };
}

export async function getUser(id: string): Promise<User | null> {
  if (!isSafeDocKey(id)) return null;   // it comes from an address too, and nobody has such an id (#card1720)
  return (await getDocStore()).get<UserDoc>(USERS, id);
}

export async function findUserByEmail(email: string): Promise<User | null> {
  const e = normalizeEmail(email);
  return e ? getUser(userIdFor(e)) : null;
}

export async function findUserByProvider(provider: "google" | "github" | "firebase", subject: string): Promise<User | null> {
  const field = provider === "google" ? "googleSub" : provider === "github" ? "githubId" : "firebaseUid";
  const rows = await (await getDocStore()).query<UserDoc>(USERS, { where: [[field, "==", subject]], limit: 1 });
  return rows[0] ?? null;
}

export async function listUsers(): Promise<User[]> {
  const rows = await (await getDocStore()).query<UserDoc>(USERS, { limit: 500 });
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/*
  "Has anyone claimed this workspace?" is asked on every visit to /login and /setup. Once true it
  stays true (the last owner can never be removed), so a positive answer is remembered for the
  life of the process; a negative one is re-checked every time.
  >>> RULE: claimed = the claim document exists, or an ACTIVE OWNER does. Not "any user": a member
  without an owner (which an older version let the allow-list create) must not shut the setup
  code out — that left a workspace nobody could administer and no way to repair it from the app.
*/
const g = globalThis as unknown as { __phdClaimed?: boolean };

async function hasActiveOwner(docs: Awaited<ReturnType<typeof getDocStore>>): Promise<boolean> {
  const owners = await docs.query<UserDoc>(USERS, { where: [["role", "==", "owner"]], limit: 50 });
  return owners.some((u) => !u.disabled);
}

export async function isClaimed(): Promise<boolean> {
  if (g.__phdClaimed) return true;
  const docs = await getDocStore();
  const claimed = Boolean(await docs.get(SETTINGS, "claim")) || (await hasActiveOwner(docs));
  if (claimed) g.__phdClaimed = true;
  return claimed;
}

/**
 * Take ownership of an unclaimed workspace — exactly one caller ever wins.
 * >>> The claim document is the lock: `create` is atomic, so of two people racing through the
 * setup form at the same moment, one gets `true` and becomes the owner, the other gets `false`.
 */
export async function claimWorkspace(email: string): Promise<boolean> {
  const docs = await getDocStore();
  if (await hasActiveOwner(docs)) { g.__phdClaimed = true; return false; }
  const won = await docs.create(SETTINGS, "claim", { by: email, at: new Date().toISOString() });
  if (won) g.__phdClaimed = true;
  return won;
}

export interface NewUser {
  email: string;
  name: string;
  role: Role;
  passwordHash?: string | null;
  googleSub?: string | null;
  githubId?: string | null;
  firebaseUid?: string | null;
  firebasePassword?: boolean;
}

/** Create a user. null when that email already has an account. */
export async function createUser(input: NewUser): Promise<User | null> {
  const email = normalizeEmail(input.email);
  if (!email) throw new Error("invalid email");
  const doc: UserDoc = {
    email,
    // A provider brings whatever name the person has there. Nobody sees a form in which it could be refused.
    name: [cleanName(input.name), email.split("@")[0]].find((n) => n && !nameTaken(n)) ?? "New person",
    role: input.role,
    passwordHash: input.passwordHash ?? null,
    googleSub: input.googleSub ?? null,
    githubId: input.githubId ?? null,
    firebaseUid: input.firebaseUid ?? null,
    firebasePassword: input.firebasePassword === true,
    disabled: false,
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
  };
  const id = userIdFor(email);
  const ok = await (await getDocStore()).create(USERS, id, { ...doc });
  return ok ? { ...doc, id } : null;
}

/**
 * Signs that nobody sees. A name of them is no name, and U+202E turns letters around: "edualC" was shown as "Claude" (#card1719).
 * The two that join letters stay between others: Bengali and Persian need them.
 */
const UNSEEN = /^[\p{Cf}\s]+$|(?![\u200c\u200d])\p{Cf}/gu;

/**
 * The name to keep of what a person typed or a provider sent.
 * >>> RULE: no e-mail address stays in it, because everybody in the workspace reads names: "Mia (mia@example.com)" is Mia, and
 * "mia@example.com" is mia. Cut to a length first: the search for an address takes the square of it, and anybody can send this.
 * What a person types is refused when it is too long, before it comes here. The cut is for what a provider sends (#card1797).
 */
export function cleanName(name: unknown): string {
  const line = (typeof name === "string" ? name.slice(0, 400) : "").replace(UNSEEN, "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return [...line.replace(/ ?(?:[(<[][^)>\]]*| \S*)@.*$/, "").split("@")[0]].slice(0, 80).join("").trim();
}

/**
 * The words of the pages for what Claude did and for whoever reads (`actorName` in components/board/model.ts). Somebody with
 * such a name could not be told from them (#card1719). Capitals, accents, spaces and signs make no other name of it.
 */
export const nameTaken = (name: string): boolean => /^(claude|you)$/i.test(name.normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, ""));
export const NAME_TAKEN = "The dashboard uses the names Claude and You itself. Write a full name, or another one.";

export async function patchUser(id: string, patch: Partial<UserDoc>): Promise<boolean> {
  const { email: _never, ...rest } = patch; // the email is the identity — see the header
  void _never;
  return (await getDocStore()).patch(USERS, id, rest);
}

export async function deleteUser(id: string): Promise<void> {
  await (await getDocStore()).delete(USERS, id);
}

/** Owners who can still sign in — the number that must never reach zero. */
export async function activeOwnerCount(): Promise<number> {
  return (await listUsers()).filter((u) => u.role === "owner" && !u.disabled).length;
}

/**
 * `PHD_ALLOWED_EMAILS` — who may join by signing in with Google/GitHub without an invitation.
 * Comma-separated addresses and/or whole domains written `@example.com`.
 */
export function emailAllowed(email: string): boolean {
  const list = (process.env.PHD_ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!list.length) return false;
  const e = email.toLowerCase();
  return list.some((rule) => (rule.startsWith("@") ? e.endsWith(rule) : e === rule));
}
