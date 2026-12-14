import { BodyError, fail, json, person, readJson } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { audit, reserveAttempts, tooMany } from "@/lib/auth/audit";
import { hasScope } from "@/lib/auth/principal";
import { capScopes, listLiveTokens, mintToken, publicToken, usableApiKeys, type PublicToken } from "@/lib/auth/tokens";
import { listUsers } from "@/lib/auth/users";

/**
 * API keys and device tokens.
 * GET            the caller's own live tokens; `?all=1` (admin) everyone's, plus keys carried
 *                over from an old local workspace (`legacy: true`). Every live row is read;
 *                `complete: false` only past the listing bound in lib/auth/tokens.ts.
 * POST           create an API key. The secret is in THIS response and nowhere else, ever.
 *
 * >>> RESTRICTION: per person, at most 20 new keys an hour and 100 working keys at once. Every key
 * is a row each listing reads (`liveTokens` walks them all) and every creation reloads the open
 * Access pages, so without a bound one member could make any number of them and the workspace
 * would pay for reading them on every view. A person who scripts against the API needs a handful.
 * The hour's slot is RESERVED before the key is written, so a parallel burst cannot pass it (and
 * can pass the 100 by at most that burst); a missing name, a permission the person does not hold
 * or an error gives it back.
 * >>> RULE: the 409 at 100 KEEPS its slot. It reads all the person's keys to count them, so if it
 * gave the slot back, someone at the cap could ask again and again, each time for those reads.
 */
const WINDOW = 60 * 60;
const NEW_PER_HOUR = 20;
const MAX_KEYS = 100;
export async function GET(req: Request) {
  const p = await person(req, "read");
  if (p instanceof Response) return p;
  const all = new URL(req.url).searchParams.get("all") === "1";
  if (all && !hasScope(p, "admin")) return fail('forbidden — this needs the "admin" permission', 403);

  const { tokens: rows, complete } = await listLiveTokens(all ? { all: true } : { userId: p.userId });
  const names = new Map((all || p.userId ? await listUsers() : []).map((u) => [u.id, u.name]));
  const tokens: PublicToken[] = rows.map((t) => publicToken(t, t.userId ? names.get(t.userId) ?? null : null));

  // Old keys have no owner, so they are shown to whoever administers the workspace.
  if (hasScope(p, "admin")) {
    for (const k of await (await getStore()).listApiKeys()) {
      tokens.push({ tid: `legacy_${k.id}`, kind: "legacy", name: k.name, prefix: k.prefix, scopes: ["read", "write"], deviceId: null, clientId: null, userId: null, userName: null, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, expiresAt: null, legacy: true });
    }
  }
  return json({ tokens, complete });
}

export async function POST(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const hold = await reserveAttempts(WINDOW, [[`apikey:${p.userId ?? "local"}`, NEW_PER_HOUR]]);
  if (!hold.granted) return tooMany(WINDOW, "You have tried to create too many API tokens in the last hour");
  try {
    const body = await readJson<{ name?: unknown; scope?: unknown; expiresInDays?: unknown }>(req);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) { await hold.release(); return fail("give the token a name, so you can tell it apart later"); }
    const scope = body.scope === "read" || body.scope === "admin" ? body.scope : "write";
    // A key can never do more than the person who made it.
    const scopes = capScopes([scope], p.scopes);
    if (!scopes.includes(scope)) { await hold.release(); return fail(`you cannot create a token with the "${scope}" permission`, 403); }
    if ((await usableApiKeys(p.userId)) >= MAX_KEYS) {
      return fail(`You already have ${MAX_KEYS} API tokens. Revoke the ones you no longer use, then create this one.`, 409);
    }
    const days = Number(body.expiresInDays);
    const ttlMs = Number.isFinite(days) && days > 0 ? Math.min(days, 3650) * 86_400_000 : null;
    const { raw, token } = await mintToken({ kind: "api", name, userId: p.userId, scopes, ttlMs });
    audit("token.create", { actor: p.name, userId: p.userId, detail: `${token.name} (${scopes.join(", ")})` });
    publish({ area: "access", action: "create", projectId: null, entityId: token.tid, by: p.name });
    return json({ token: publicToken(token, p.kind === "user" ? p.name : null), secret: raw }, 201);
  } catch (e) {
    await hold.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
