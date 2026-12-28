import "server-only";
import { getDocStore } from "../store";
import type { DocRow } from "../store/docs";
import { INVITES } from "../store/collections";
import { randomHex, sha256hex } from "./crypto";
import type { Role } from "./users";

/**
 * Invitations — how a second person gets in.
 *
 * An invitation names an EMAIL and a role. It can be used two ways:
 *   - the person signs in with Google/GitHub using that (verified) address, or
 *   - they open the invitation link and choose a password.
 * The link carries a one-time code; only its SHA-256 is stored, like every other secret here.
 *
 * >>> WHY the id is derived from the email: one live invitation per address. Inviting the same
 * address again replaces the old invitation (and its link) instead of leaving two valid ones.
 * >>> The app sends no email: the owner copies the link and sends it however they like.
 */

const INVITE_DAYS = 14;

export interface InviteDoc {
  email: string;
  role: Role;
  invitedBy: string;
  codeHash: string;
  createdAt: string;
  expiresAt: string;
  expireAt: string;
}
export type Invite = DocRow<InviteDoc>;

export function inviteIdFor(email: string): string {
  return sha256hex(email.toLowerCase()).slice(0, 40);
}

const live = (i: Invite | null): Invite | null => (i && i.expiresAt > new Date().toISOString() ? i : null);

export async function createInvite(email: string, role: Role, invitedBy: string): Promise<{ invite: Invite; code: string }> {
  const code = randomHex(24);
  const now = Date.now();
  const expires = new Date(now + INVITE_DAYS * 86_400_000).toISOString();
  const doc: InviteDoc = { email, role, invitedBy, codeHash: sha256hex(code), createdAt: new Date(now).toISOString(), expiresAt: expires, expireAt: expires };
  const id = inviteIdFor(email);
  await (await getDocStore()).set(INVITES, id, { ...doc });
  return { invite: { ...doc, id }, code };
}

export async function findInviteByEmail(email: string): Promise<Invite | null> {
  return live(await (await getDocStore()).get<InviteDoc>(INVITES, inviteIdFor(email)));
}

export async function findInviteByCode(code: string): Promise<Invite | null> {
  if (!/^[0-9a-f]{48}$/.test(code)) return null;
  const rows = await (await getDocStore()).query<InviteDoc>(INVITES, { where: [["codeHash", "==", sha256hex(code)]], limit: 1 });
  return live(rows[0] ?? null);
}

export async function listInvites(): Promise<Invite[]> {
  const now = new Date().toISOString();
  const rows = await (await getDocStore()).query<InviteDoc>(INVITES, { limit: 500 });
  return rows.filter((i) => i.expiresAt > now).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** False: there is none with this id. */
export async function deleteInvite(id: string): Promise<boolean> {
  const docs = await getDocStore();
  if (!await docs.get(INVITES, id)) return false;
  await docs.delete(INVITES, id);
  return true;
}
