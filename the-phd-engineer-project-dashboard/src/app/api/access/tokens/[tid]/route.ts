import { fail, json, person } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { hasScope } from "@/lib/auth/principal";
import { findTokenByTid, revokeToken, revokeTokensWhere } from "@/lib/auth/tokens";

const GONE = "There is no such token, or it was revoked already. Nothing was done.";

/** Revoke a token — your own, or anyone's with the admin permission. Takes effect within 30 s everywhere. */
export async function DELETE(req: Request, ctx: { params: Promise<{ tid: string }> }) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const { tid } = await ctx.params;

  if (tid.startsWith("legacy_")) {
    if (!hasScope(p, "admin")) return fail('forbidden — this needs the "admin" permission', 403);
    if (!(await (await getStore()).revokeApiKey(tid.slice("legacy_".length)))) return fail(GONE, 404);
    audit("token.revoke", { actor: p.name, userId: p.userId, detail: "legacy API key" });
    return json({ ok: true });
  }
  const t = await findTokenByTid(tid);
  if (!t || t.revokedAt) return fail(GONE, 404);
  if (t.userId !== p.userId && !hasScope(p, "admin")) return fail("that token belongs to someone else", 403);
  // The token that was clicked goes first, whatever else happens. An OAuth access token is one half
  // of a grant: revoking it alone would be undone by the next refresh, so its whole family goes too.
  await revokeToken(t);
  if (t.family) await revokeTokensWhere("family", t.family);
  audit("token.revoke", { actor: p.name, userId: p.userId, detail: t.name });
  publish({ area: "access", action: "delete", projectId: null, entityId: t.tid, by: p.name });
  return json({ ok: true });
}
