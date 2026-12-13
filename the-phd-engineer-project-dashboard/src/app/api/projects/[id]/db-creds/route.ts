import { getDbCreds, saveDbCreds, clearDbCreds } from "@/lib/dbCreds";
import { json, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A project's remembered MariaDB super-user credentials for restores.
 *   GET            → { user, hasPassword }         (the password is NOT included)
 *   GET ?reveal=1  → { user, hasPassword, password } (explicit "show" — the decrypted value)
 *   PUT  { user, password } → save (password encrypted at rest; empty password clears it)
 *   DELETE         → forget them
 *
 * >>> Gated by guard() even for the read, because the decrypted password can be returned. The
 * restore runner reads these server-side, so the secret need never round-trip to the browser.
 */
export async function GET(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const reveal = new URL(req.url).searchParams.get("reveal") === "1";
  const c = await getDbCreds(id);
  return json({ user: c.user, hasPassword: c.hasPassword, ...(reveal ? { password: c.password ?? "" } : {}) });
}

export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ user?: string; password?: string }>(req);
  await saveDbCreds(id, String(b.user ?? "root").slice(0, 120), String(b.password ?? "").slice(0, 500));
  return json({ ok: true });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await clearDbCreds(id);
  return json({ ok: true });
}
