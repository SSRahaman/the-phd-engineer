import { saveGithubCredential } from "@/lib/githubCredentials";
import { firebaseGithubClient } from "@/lib/auth/providers";
import { accountsInUse } from "@/lib/appAccounts";
import { getStore } from "@/lib/store";
import { tokenTail } from "@/lib/secret";
import { validateForgeToken, envToken, bindingOrigin, sealForgeToken, credentialsWithOrigin } from "@/lib/forgeAuth";
import { json, fail, guard, readJson, withBody, notOneOf, notText, tooLong } from "@/lib/api";

/*
  >>> RULE: the vault is an admin's. The proxy already holds /api/settings to admin when sign-in is
  required; each handler checks again (the second lock) so the open local dashboard, where a key
  can call in directly, holds to the same rule.
*/

/** List the token vault (masked — never the token itself, with the origin each one is bound to) + which hosts have an env fallback. */
export async function GET(req: Request) {
  const denied = await guard(req, "admin"); if (denied) return denied;
  const credentials = await credentialsWithOrigin();
  const env = { github: !!envToken("github"), gitlab: !!envToken("gitlab") };
  if (new URL(req.url).searchParams.get("projects") === "1") {
    // An app of a bench can have an account of its own: one line for each, with the app's name.
    const projects = (await (await getStore()).listProjects()).flatMap(p => accountsInUse(p).map(({ app, forgeCredentialId }) =>
      ({ id: p.id, name: app ? `${p.name}, ${app}` : p.name, app: app ?? undefined, credentialId: forgeCredentialId })));
    return json({ credentials, env, projects, githubClient: firebaseGithubClient() ?? undefined });
  }
  return json({ credentials, env, githubClient: firebaseGithubClient() ?? undefined });
}

/**
 * Add a credential to the vault. Body: { label, host, tokenType, token, serverUrl? }.
 * `serverUrl` is the admin's own GitLab server (empty = gitlab.com). The token is VALIDATED there
 * (to confirm it works + capture the username), then AES-256-GCM encrypted together with that
 * origin — the only place it will ever be sent. The raw token is never returned.
 * `tokenType` = fine-grained | classic (GitHub) | pat (GitLab).
 * `action: "test"` only checks the token. >>> RULE: any other word there is refused. "Test" was meant as a check, and the token
 * was saved (#card1797).
 */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req, "admin"); if (denied) return denied;
  const b = await readJson<{ label?: string; host?: string; tokenType?: string; token?: string; action?: string; serverUrl?: string }>(req, { label: 1, host: 1, tokenType: 1, token: 1, action: 1, serverUrl: 1 });
  const wrong = notText(b, "label", "serverUrl") ?? tooLong("The name", b.label?.trim(), 80) ?? notOneOf("host", b.host ?? null, ["github", "gitlab"])
    ?? (b.host === "gitlab" ? notOneOf("tokenType", b.tokenType, ["pat"]) : null) ?? notOneOf("action", b.action, ["test"]);
  if (wrong) return wrong;
  const host = b.host as "github" | "gitlab";
  if (typeof b.token !== "string" || b.token.trim().length < 8) return fail("Enter a valid token. Nothing was saved.");
  const bound = bindingOrigin(host, b.serverUrl);
  if ("error" in bound) return fail(`${bound.error} Nothing was saved.`);
  if (host === "github" && b.tokenType === "oauth") return fail("Use Connect GitHub for OAuth.");
  if (host === "github") return saveGithubCredential({
    token: b.token, method: b.tokenType ?? "fine-grained", label: b.label, checkOnly: b.action === "test",
  });
  const label = b.label?.trim() || `${host} token`;
  const tokenType = "pat";

  const check = await validateForgeToken(host, b.token.trim(), bound.origin);
  if (!check.ok) return json({ error: check.error || "The provider rejected this token." }, 400);

  /*
    A CONNECTION CHECK, run before committing anything.
    >>> RULE: `test` must NEVER store the token — it only asks the provider "does this work,
    and as whom?". That's why it returns here, before the encrypt+insert below. It exists so a
    token can be tried (classic or fine-grained) without leaving a credential behind on failure.
  */
  if (b.action === "test") return json({ ok: true, host, tokenType, apiOrigin: bound.origin, username: check.username ?? null });

  const cred = await (await getStore()).createForgeCredential({
    label, host, tokenType, tokenEnc: sealForgeToken(b.token.trim(), bound.origin), tokenTail: tokenTail(b.token.trim()), username: check.username ?? null,
  });
  return json({ ...cred, apiOrigin: bound.origin }, 201);
}
