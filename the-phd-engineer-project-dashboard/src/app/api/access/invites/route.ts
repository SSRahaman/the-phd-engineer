import { BodyError, fail, json, person, readJson, notOneOf } from "@/lib/api";
import { publicOrigin } from "@/lib/runtime";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { createInvite, listInvites } from "@/lib/auth/invites";
import { findUserByEmail, normalizeEmail } from "@/lib/auth/users";

/**
 * Invitations (admin). POST returns the invitation LINK once — the app sends no email; the owner
 * passes the link on. The invited person can also just sign in with Google/GitHub using that address.
 */
export async function GET(req: Request) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  const invites = (await listInvites()).map((i) => ({ id: i.id, email: i.email, role: i.role, invitedBy: i.invitedBy, createdAt: i.createdAt, expiresAt: i.expiresAt }));
  return json({ invites });
}

export async function POST(req: Request) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  try {
    const body = await readJson<{ email?: unknown; role?: unknown }>(req, { email: 1, role: 1 });
    const email = normalizeEmail(body.email);
    if (!email) return fail("enter a valid email address");
    if (await findUserByEmail(email)) return fail("that person already has an account", 409);
    const wrong = notOneOf("role", body.role, ["owner", "member"]); if (wrong) return wrong;
    const role = (body.role ?? "member") as "owner" | "member";
    const { invite, code } = await createInvite(email, role, p.name);
    audit("invite.create", { actor: p.name, userId: p.userId, detail: `${email} as ${role}` });
    publish({ area: "access", action: "create", projectId: null, entityId: invite.id, by: p.name });
    return json({
      invite: { id: invite.id, email, role, invitedBy: invite.invitedBy, createdAt: invite.createdAt, expiresAt: invite.expiresAt },
      link: `${publicOrigin(req)}/setup?invite=${code}`,
    }, 201);
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
