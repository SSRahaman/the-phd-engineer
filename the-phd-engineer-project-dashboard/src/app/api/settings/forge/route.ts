import { getStore } from "@/lib/store";
import { encryptSecret, tokenTail } from "@/lib/secret";
import { validateForgeToken, envToken } from "@/lib/forgeAuth";
import { json, fail, guard, readJson } from "@/lib/api";

/** List the token vault (masked — never the token itself) + which hosts have an env fallback. */
export async function GET() {
  const credentials = await (await getStore()).listForgeCredentials();
  const env = { github: !!envToken("github"), gitlab: !!envToken("gitlab") };
  return json({ credentials, env });
}

/**
 * Add a credential to the vault. Body: { label, host, tokenType, token }.
 * The token is VALIDATED against the provider (to confirm it works + capture the
 * username), then AES-256-GCM encrypted before storage. The raw token is never
 * returned. `tokenType` = fine-grained | classic (GitHub) | pat (GitLab).
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ label?: string; host?: string; tokenType?: string; token?: string; action?: string }>(req);
  const host = b.host === "gitlab" ? "gitlab" : b.host === "github" ? "github" : null;
  if (!host) return fail("host must be github or gitlab");
  if (!b.token || b.token.trim().length < 8) return fail("a valid token is required");
  const label = (b.label || "").trim().slice(0, 80) || `${host} token`;
  const tokenType = ["fine-grained", "classic", "pat"].includes(b.tokenType || "") ? b.tokenType! : (host === "gitlab" ? "pat" : "fine-grained");

  const check = await validateForgeToken(host, b.token.trim());
  if (!check.ok) return json({ error: check.error || "The provider rejected this token." }, 400);

  /*
    A CONNECTION CHECK, run before committing anything.
    >>> RULE: `test` must NEVER store the token — it only asks the provider "does this work,
    and as whom?". That's why it returns here, before the encrypt+insert below. It exists so a
    token can be tried (classic or fine-grained) without leaving a credential behind on failure.
  */
  if (b.action === "test") return json({ ok: true, host, tokenType, username: check.username ?? null });

  const cred = await (await getStore()).createForgeCredential({
    label, host, tokenType, tokenEnc: encryptSecret(b.token.trim()), tokenTail: tokenTail(b.token.trim()), username: check.username ?? null,
  });
  return json(cred, 201);
}
