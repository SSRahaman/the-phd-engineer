import "server-only";
import { getStore } from "./store";
import { decryptSecret } from "./secret";
import { apiBaseFor } from "./forge";

/**
 * Resolve + validate forge tokens. Kept out of `forge.ts` (which is pure REST) so
 * the DB/decrypt dependency lives in one place.
 *
 * >>> RESTRICTION: a decrypted token is a live credential — it exists only inside
 * a single server call and is never returned to the browser or logged.
 */

/** Call the provider's /user endpoint to confirm a token works + get the username. */
export async function validateForgeToken(host: string, token: string, webUrl?: string | null): Promise<{ ok: boolean; username?: string; error?: string }> {
  try {
    if (host === "github") {
      const res = await fetch(`${apiBaseFor("github", webUrl)}/user`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) return { ok: false, error: `GitHub rejected the token (HTTP ${res.status}). Check its scopes / repository access.` };
      const d = await res.json().catch(() => ({}));
      return { ok: true, username: d.login };
    }
    if (host === "gitlab") {
      const res = await fetch(`${apiBaseFor("gitlab", webUrl)}/user`, { headers: { "PRIVATE-TOKEN": token }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) return { ok: false, error: `GitLab rejected the token (HTTP ${res.status}).` };
      const d = await res.json().catch(() => ({}));
      return { ok: true, username: d.username };
    }
    return { ok: false, error: "Unsupported host." };
  } catch (e) { return { ok: false, error: (e as Error).message.split("\n")[0] }; }
}

/** Env fallback token when a project has no credential assigned. */
export function envToken(host: string | null | undefined): string | null {
  if (host === "gitlab") return process.env.GITLAB_TOKEN || null;
  if (host === "github") return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  return null;
}

/**
 * The token to use for a project's forge ops: its ASSIGNED credential (decrypted)
 * if set and valid, else the env fallback. Returns the source for the UI.
 */
export async function tokenForProject(forgeCredentialId: string | null, host: string | null | undefined): Promise<{ token: string | null; source: "credential" | "env" | null; label?: string; username?: string | null }> {
  if (forgeCredentialId) {
    const cred = await (await getStore()).getForgeCredential(forgeCredentialId);
    if (cred) {
      const token = decryptSecret(cred.tokenEnc);
      if (token) { await (await getStore()).touchForgeCredential(cred.id); return { token, source: "credential", label: cred.label, username: cred.username }; }
    }
  }
  const env = envToken(host);
  return env ? { token: env, source: "env" } : { token: null, source: null };
}
