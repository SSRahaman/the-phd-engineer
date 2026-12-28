import { BodyError, fail, json, person, readJson, notOneOf, notSwitch, notText, tooLong } from "@/lib/api";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { evictAllCredentials } from "@/lib/auth/credentialCache";
import { endAllSessions } from "@/lib/auth/sessions";
import { revokeTokensWhere } from "@/lib/auth/tokens";
import { activeOwnerCount, cleanName, deleteUser, getUser, NAME_TAKEN, nameTaken, patchUser, publicUser, type UserDoc } from "@/lib/auth/users";
import { keepName } from "@/lib/whoDidIt";

/**
 * Change or remove a person (admin). A person without that permission changes one thing: the name of their own account.
 *
 * >>> RULE: the last active owner cannot be demoted, disabled or removed. Without an owner nobody
 * could invite, promote or repair access again — and there is no way in from outside the app.
 * >>> Disabling or removing someone ends their sessions and revokes their tokens in the same
 * request: "turned off" must mean every door, not only the login form.
 */
async function lastOwner(id: string): Promise<boolean> {
  const u = await getUser(id);
  return Boolean(u && u.role === "owner" && !u.disabled && (await activeOwnerCount()) <= 1);
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  try {
    const body = await readJson<{ role?: unknown; disabled?: unknown; name?: string }>(req, { role: 1, disabled: 1, name: 1 });
    // >>> RULE: with anything else beside the name it is an owner's to decide, and nobody hears here who has an account.
    const denied = p.userId === id && Object.keys(body ?? {}).join() === "name" ? null : await person(req, "admin");
    if (denied instanceof Response) return denied;
    const user = await getUser(id);
    if (!user) return fail("This person has no account any more. Nothing was saved.", 404);
    const wrong = notOneOf("role", body.role, ["owner", "member"]) ?? notSwitch("disabled", body.disabled) ?? notText(body, "name") ?? tooLong("The name", body.name?.trim(), 80);
    if (wrong) return wrong;
    const patch: Partial<UserDoc> = {};
    if (body.role) patch.role = body.role as UserDoc["role"];
    if (body.disabled !== undefined) patch.disabled = body.disabled as boolean;
    if (typeof body.name === "string") {
      patch.name = cleanName(body.name);
      if (!patch.name) return fail("Enter a name.");
      if (nameTaken(patch.name)) return fail(NAME_TAKEN);
    }
    if (!Object.keys(patch).length) return fail("nothing to change");

    const losesOwner = (patch.role === "member" && user.role === "owner") || (patch.disabled === true && !user.disabled);
    if (losesOwner && (await lastOwner(id))) return fail("this is the only owner — make someone else an owner first", 409);

    await patchUser(id, patch);
    if (patch.disabled === true) {
      await endAllSessions(id);
      await revokeTokensWhere("userId", id);
    }
    evictAllCredentials(); // their role/name is baked into cached principals
    const what = [
      patch.role && (patch.role === "owner" ? "an owner now" : "a member now"),
      patch.disabled !== undefined && (patch.disabled ? "turned off" : "turned on"),
      patch.name && `called ${patch.name} now`,
    ].filter(Boolean).join(", ");
    audit("user.update", { actor: p.name, userId: p.userId, detail: `${user.email}: ${what}` });
    publish({ area: "access", action: "update", projectId: null, entityId: id, by: p.name });
    return json({ user: publicUser({ ...user, ...patch }) });
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const user = await getUser(id);
  if (!user) return fail("This person has no account any more. Nothing was deleted.", 404);
  if (await lastOwner(id)) return fail("this is the only owner — make someone else an owner first", 409);
  await endAllSessions(id);
  await revokeTokensWhere("userId", id);
  await keepName(user);
  await deleteUser(id);
  evictAllCredentials();
  audit("user.delete", { actor: p.name, userId: p.userId, detail: user.email });
  publish({ area: "access", action: "delete", projectId: null, entityId: id, by: p.name });
  return json({ ok: true });
}
