import "server-only";
import { fail, json, notText, tooLong } from "./api";
import { accountsInUse } from "./appAccounts";
import { firebaseGithubClient } from "./auth/providers";
import { detectedRepository } from "./autoRepository";
import { canReadGithubPulls, forgeUser, githubGrantError, PUBLIC_API_ORIGIN } from "./forge";
import { sameGithubAccount, sealForgeToken } from "./forgeAuth";
import { rememberVerified } from "./githubHealth";
import { tokenTail } from "./secret";
import { getStore } from "./store";

const apiOrigin = PUBLIC_API_ORIGIN.github;
function githubSlug(repo: unknown) {
  const target = detectedRepository(repo);
  if (target?.host !== "github" || target.origin !== apiOrigin || !/^[\w-]+$/.test(target.owner)
    || !/^[\w.-]+$/.test(target.repo) || /^\.+$/.test(target.repo)) return null;
  return target.owner + "/" + target.repo;
}

type Input = { id?: string; token: unknown; method: unknown; label?: unknown; checkOnly?: boolean; repo?: unknown };

/** Validate before changing anything. The old token may have already expired. */
export async function saveGithubCredential({ id, token: raw, method, label, checkOnly, repo }: Input) {
  if (method !== "classic" && method !== "fine-grained" && method !== "oauth") return fail("tokenType must be one of: fine-grained, classic, oauth. Nothing was saved.");
  if (method === "oauth" && !firebaseGithubClient()) return fail("GitHub OAuth is unavailable.", 409);
  const words = { label: label as string | undefined }, wrong = notText(words, "label") ?? tooLong("The name", words.label?.trim(), 80); if (wrong) return wrong;
  const token = typeof raw === "string" ? raw.trim() : "";
  if (!/^[a-zA-Z0-9_.-]{8,1024}$/.test(token)) return fail("Enter a valid GitHub token or authorize GitHub again.");
  const target = repo !== undefined ? githubSlug(repo) : null;
  if (repo !== undefined && !target) return fail("Enter a GitHub repository address first.");
  const store = await getStore();
  if (id !== undefined && !/^[\w-]{1,128}$/.test(id)) return fail("Invalid saved account.");
  const current = id ? await store.getForgeCredential(id) : null;
  if (id && current?.host !== "github") return fail("Saved GitHub account not found.", 404);

  let identity;
  try {
    identity = await forgeUser("github", { apiOrigin, token });
  } catch {
    return fail("GitHub is unavailable. Try again later.", 502);
  }
  const { accountId, username } = identity;
  if (!identity.ok || !accountId || typeof username !== "string" || !username)
    return fail("GitHub could not verify this account. Check the token or authorize again.");
  if (identity.expiresAt && Date.parse(identity.expiresAt) <= Date.now()) return fail("This GitHub token has expired. Choose a new token.");
  if (current && !sameGithubAccount(current, accountId, username))
    return fail("This is a different GitHub account. Use the account shown on this row. Saved access is unchanged.", 409);

  const scopes = identity.scopes?.split(/,\s*/) ?? [];
  if (method === "oauth" && !target && !scopes.some(s => s === "public_repo" || s === "repo"))
    return fail("Authorize GitHub with repository access.", 403);
  try {
    if (target) {
      const error = await githubGrantError(target, token);
      if (error) return fail(error, 403);
    }
    if (current) {
      const checked = new Set<string>();
      // The repositories of single apps count too: the new token takes the place of the old one everywhere.
      const uses = (await store.listProjects()).flatMap(project => accountsInUse(project).map(use => ({ ...use, name: use.app ? `${project.name}, ${use.app}` : project.name })));
      for (const { repoUrl, forgeCredentialId, name } of uses) {
        if (forgeCredentialId !== current.id) continue;
        const slug = githubSlug(repoUrl);
        if (!slug) return fail(`Check the repository address for ${name} before updating access.`, 409);
        if (checked.has(slug)) continue;
        if ((method === "oauth" && await githubGrantError(slug, token)) || !await canReadGithubPulls(slug, token))
          return fail(`GitHub could not read pull requests for ${slug}. Check repository permissions. Saved access is unchanged.`, 403);
        checked.add(slug);
      }
    }
  } catch {
    return fail("Could not check the repository with GitHub. Saved access is unchanged.", 502);
  }
  if (checkOnly) return json({ ok: true, host: "github", tokenType: method, username, apiOrigin, expiresAt: identity.expiresAt });
  if (!current) {
    const duplicate = (await store.listForgeCredentials()).find(c =>
      c.host === "github" && c.username?.toLowerCase() === username.toLowerCase());
    if (duplicate) return fail(`@${username} is already saved. Select it on the project or choose Update access in Settings → Git credentials.`, 409);
  }

  const fields = {
    label: words.label?.trim() || current?.label || "GitHub · @" + username,
    username, tokenType: method, tokenEnc: sealForgeToken(token, apiOrigin, accountId), tokenTail: tokenTail(token),
  };
  const saved = current
    ? await store.updateForgeCredential(current.id, fields)
    : await store.createForgeCredential({ ...fields, host: "github" });
  if (!saved) return fail("This saved account has been removed. Load the page again.", 409);
  await rememberVerified(saved.id, fields.tokenEnc, identity.expiresAt).catch(() => undefined);
  if (method === "oauth") return json({ id: saved.id, username }, current ? 200 : 201);
  return json({ ...saved, apiOrigin }, current ? 200 : 201);
}
