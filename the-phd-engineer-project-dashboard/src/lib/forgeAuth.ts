import "server-only";
import { getStore } from "./store";
import type { ForgeCredential, ForgeCredentialFull } from "./store/types";
import { decryptSecret, encryptSecret } from "./secret";
import { forgeInfo, repoApiOrigin, forgeUser, PUBLIC_API_ORIGIN, type ForgeAuth } from "./forge";
import { normalizeRepoUrl, repoSlug, type RepoHost } from "./repoUrl";

/**
 * Resolve + validate forge tokens. Kept out of `forge.ts` (which is pure REST) so
 * the DB/decrypt dependency lives in one place.
 *
 * >>> RESTRICTION: a decrypted token is a live credential — it exists only inside
 * a single server call and is never returned to the browser or logged.
 *
 * >>> RULE: every token here leaves as a `ForgeAuth` — the token AND the one API origin it is
 * bound to. A stored credential is bound when an admin saves it; the environment tokens are bound
 * to their provider's public API. Nothing a project or a device says can rebind one.
 */

type Kind = "github" | "gitlab";
const kindOf = (h: string | null | undefined): Kind | null => (h === "github" || h === "gitlab" ? h : null);
const NAME: Record<Kind, string> = { github: "GitHub", gitlab: "GitLab" };

/**
 * The API origin a NEW credential is bound to, from what the admin entered. GitHub: always
 * api.github.com. GitLab: gitlab.com when left empty, else the admin's own server.
 * >>> RESTRICTION: https only (the token would otherwise cross the network readable), no user or
 * password in the address, and nothing after the host but an optional `/api/v4` — only the origin
 * is kept, and the token is checked against it before it is stored.
 */
export function bindingOrigin(host: Kind, entered: string | null | undefined): { origin: string } | { error: string } {
  const raw = (entered ?? "").trim();
  if (!raw) return { origin: PUBLIC_API_ORIGIN[host] };
  let u: URL;
  try { u = new URL(raw); } catch { return { error: "The server address must be a full address, like https://gitlab.example.com." }; }
  if (host === "github") {
    return u.origin === "https://github.com" || u.origin === PUBLIC_API_ORIGIN.github
      ? { origin: PUBLIC_API_ORIGIN.github }
      : { error: "A GitHub credential is always used with github.com. Leave the server address empty." };
  }
  if (u.protocol !== "https:") return { error: "The GitLab server address must start with https://, so the token is never sent unencrypted." };
  if (u.username || u.password || u.search || u.hash || !/^\/(?:api\/v4\/?)?$/.test(u.pathname)) {
    return { error: "Give only the GitLab server's address, like https://gitlab.example.com, with no path or sign-in details." };
  }
  return { origin: u.origin };
}

/*
  >>> WHY the origin is sealed INSIDE the encrypted token instead of beside it: the two must never
  come apart. AES-GCM authenticates the pair, so whoever can edit a stored row but does not hold
  PHD_SECRET still cannot send the token somewhere new.
*/
export function sealForgeToken(token: string, apiOrigin: string, accountId?: string): string {
  return encryptSecret(JSON.stringify({ v: 2, apiOrigin, token, accountId }));
}

/** Legacy entries only recorded a verified username. New entries pin the GitHub account ID too. */
export function sameGithubAccount(cred: ForgeCredentialFull, accountId: string, username: string) {
  if (cred.host !== "github" || openCredential(cred)?.apiOrigin !== PUBLIC_API_ORIGIN.github) return false;
  const plain = decryptSecret(cred.tokenEnc);
  if (!plain) return false;
  if (plain.startsWith("{")) {
    try {
      const saved = JSON.parse(plain);
      if (saved.accountId !== undefined) return saved.accountId === accountId;
    } catch { return false; }
  }
  return !!cred.username && cred.username.toLowerCase() === username.toLowerCase();
}

/**
 * A stored credential's token and bound origin. One saved before origins were kept holds the bare
 * token: it is bound to its provider's public API, which is the only place it was ever checked.
 */
export function openCredential(cred: ForgeCredentialFull): ForgeAuth | null {
  const kind = kindOf(cred.host);
  const plain = decryptSecret(cred.tokenEnc);
  if (!kind || !plain) return null;
  if (plain.startsWith("{")) {
    try {
      const s = JSON.parse(plain) as { v?: unknown; apiOrigin?: unknown; token?: unknown };
      if (s.v === 2 && typeof s.token === "string" && typeof s.apiOrigin === "string") {
        // A GitHub token has exactly one home, whatever the blob says.
        if (kind === "github" && s.apiOrigin !== PUBLIC_API_ORIGIN.github) return null;
        return { token: s.token, apiOrigin: s.apiOrigin };
      }
    } catch { /* a bare token that happens to start with "{" */ }
  }
  return { token: plain, apiOrigin: PUBLIC_API_ORIGIN[kind] };
}

/** The GitHub account number sealed with a token. The credentials file takes it along (lib/backup): without it, a new dashboard would know the account by its name only. */
export function sealedAccountId(cred: ForgeCredentialFull): string | null {
  try {
    const { accountId } = JSON.parse(decryptSecret(cred.tokenEnc) ?? "") as { accountId?: unknown };
    return typeof accountId === "string" ? accountId : null;
  } catch { return null; }   // a bare token, from before anything was sealed with it
}

/** Check the account against the repository before saving the two together. No provider calls. */
export async function assignmentError(id: string, url: string | null | undefined): Promise<string | null> {
  const cred = await (await getStore()).getForgeCredential(id);
  if (!cred) return "There is no git credential with that id. Add one under Settings, Git credentials, then choose it.";
  const { host, webUrl } = normalizeRepoUrl(url);
  const info = forgeInfo(host, webUrl);
  if (!info.owner || !info.repo) return "Enter the repository address, including its owner and name, before choosing an account.";
  const origin = repoApiOrigin(host, webUrl);
  if (!origin || cred.host !== host || openCredential(cred)?.apiOrigin !== origin) {
    return "Choose a connected account for this repository’s provider and server, or clear the account.";
  }
  return null;
}

/** The vault, masked, with each credential's bound origin — the token is decrypted and dropped here. */
export async function credentialsWithOrigin(): Promise<(ForgeCredential & { apiOrigin: string | null })[]> {
  const store = await getStore();
  const all = await store.listForgeCredentials();
  return Promise.all(all.map(async (c) => {
    const full = await store.getForgeCredential(c.id);
    return { ...c, apiOrigin: full ? openCredential(full)?.apiOrigin ?? null : null };
  }));
}

/** Call the provider's /user endpoint at the origin the token is to be bound to: confirms it works + gets the username. */
export async function validateForgeToken(host: string, token: string, apiOrigin: string): Promise<{ ok: boolean; username?: string; error?: string }> {
  const kind = kindOf(host);
  if (!kind) return { ok: false, error: "Unsupported host." };
  try {
    const r = await forgeUser(kind, { token, apiOrigin });
    if (r.ok) return { ok: true, username: r.username };
    if (!r.status) return { ok: false, error: r.error };
    return { ok: false, error: kind === "github" ? `GitHub rejected the token (HTTP ${r.status}). Check its scopes / repository access.` : `GitLab at ${apiOrigin} rejected the token (HTTP ${r.status}).` };
  } catch (e) { return { ok: false, error: (e as Error).message.split("\n")[0] }; }
}

/** Env fallback token when a project has no credential assigned. */
export function envToken(host: string | null | undefined): string | null {
  if (host === "gitlab") return process.env.GITLAB_TOKEN || null;
  if (host === "github") return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  return null;
}

/**
 * The repository a project's pull-request calls are about: its own URL, or — only when it has NO
 * credential — the remote its latest device reported (`reported`, which `?app=` may pick). `app` is
 * that `?app=`, the bench app the call is for.
 *
 * >>> RULE (security review, round two: any write caller sent a git snapshot naming another
 * repository, and the owner's credential listed, opened and merged pull requests there): with a
 * credential assigned, the repository is the project's own URL and nothing else. An admin chose the
 * credential FOR that repository (the Git tab pins the repository shown when it is chosen); a device
 * report is any write caller's word. With no URL there is nothing an admin chose, so `refused`.
 */
export function forgeRepo(
  p: { repoUrl: string | null; forgeCredentialId: string | null; frappeApp?: string | null },
  reported: { host: RepoHost | null; webUrl: string | null } | null,
  app?: string | null,
): { host: RepoHost | null; webUrl: string | null; refused?: string } {
  if (p.forgeCredentialId && !p.repoUrl) {
    return { host: null, webUrl: null, refused: "This project has a git credential but no repository address, so the credential was not used. Set the project's repository first: an admin can enter it in the project's settings, or use the credential on the repository the Git tab shows." };
  }
  const repo = p.repoUrl ? normalizeRepoUrl(p.repoUrl) : { host: reported?.host ?? null, webUrl: reported?.webUrl ?? null };
  /*
    >>> RULE (security review, round three: on a Frappe bench, `?app=zz` listed the project's pull
    requests under app zz, and opened one there from zz's branch): when `app` names ANOTHER app of
    the bench than the project's own, and its device reported it in another repository, nothing is
    listed, opened or merged for it here. The project's own app may sit in a fork on a device, so it
    is not compared.
  */
  const want = app?.trim() || null;
  if (want && want !== (p.frappeApp ?? null) && reported?.webUrl && repo.webUrl && repoSlug(reported.webUrl) !== repoSlug(repo.webUrl)) {
    const bare = (u: string) => u.replace(/^https:\/\//, "");
    return { host: null, webUrl: null, refused: `Pull requests here are for the project's repository, ${bare(repo.webUrl)}. This app is in another repository, ${bare(reported.webUrl)}, so its pull requests are not listed, opened or merged here.` };
  }
  return repo;
}

/*
  >>> RULE (security review, round two: "confused deputy"): the environment's GITHUB_TOKEN / GH_TOKEN /
  GITLAB_TOKEN reaches every repository it was given, and on a project with no credential any
  write caller chooses the repository (its URL, or a device report). So with the environment token
  anyone who can read the project may LIST pull requests, but OPENING or MERGING one acts as the
  deployment on that repository, and needs an admin. A credential an admin assigned to a project is
  that admin's decision for its repository, so with one, members open and merge as before.
*/
export function mayChangePrs(source: ProjectAuth["source"], admin: boolean): boolean {
  return source === "credential" || admin;
}
export const ENV_TOKEN_NEEDS_ADMIN = "Opening or merging a pull request with the server's own GitHub/GitLab token needs an admin, because that token can reach every repository it was given. Ask an admin to choose a git credential for this project on the Git tab; then you can open and merge pull requests here.";

export interface ProjectAuth {
  auth: ForgeAuth | null;
  source: "credential" | "env" | null;
  label?: string;
  username?: string | null;
  /** Why a token that exists was NOT used for this repository — a sentence anyone who can read the project may see. */
  refused?: string;
  /**
   * The same, naming the server the credential is bound to — for an admin only.
   * >>> RESTRICTION: a self-hosted GitLab's address is part of the vault, which is an admin's.
   */
  refusedDetail?: string;
}

/**
 * The token to use for a project's forge ops: its ASSIGNED credential (decrypted)
 * if set and valid, else the env fallback. Returns the source for the UI.
 *
 * `target` is the API origin the request would go to (`repoApiOrigin`). A token is handed out only
 * when its bound origin IS that target; otherwise `refused` says why. `forge.ts` compares again on
 * every request, so this is the explanation, not the only lock.
 */
export async function tokenForProject(forgeCredentialId: string | null, host: string | null | undefined, target: string | null): Promise<ProjectAuth> {
  const kind = kindOf(host);
  if (forgeCredentialId) {
    const store = await getStore();
    const cred = await store.getForgeCredential(forgeCredentialId);
    const sealed = cred ? openCredential(cred) : null;
    if (cred && sealed) {
      const named = { source: "credential" as const, label: cred.label, username: cred.username };
      if (cred.host !== kind) {
        return { auth: null, ...named, refused: `The credential "${cred.label}" is for ${NAME[cred.host as Kind] ?? cred.host}, and this repository is ${kind ? `on ${NAME[kind]}` : "not on GitHub or GitLab"}. Choose a credential for its provider.` };
      }
      if (sealed.apiOrigin !== target) {
        return {
          auth: null, ...named,
          refused: `The credential "${cred.label}" is for another server than this repository's, so it was not used. An admin can choose a credential for this repository's server on the Git tab.`,
          refusedDetail: `The credential "${cred.label}" is only sent to ${sealed.apiOrigin}, and this repository is ${target ? `served by ${target}` : "not on a server this app can reach"}, so it was not used. An admin can add a credential for that server under Settings, Git credentials.`,
        };
      }
      await store.touchForgeCredential(cred.id);
      return { auth: sealed, ...named };
    }
    // An unavailable explicit choice must never silently change the acting identity.
    return { auth: null, source: null, refused: "The saved account is unavailable. Choose a different account for this project." };
  }
  const token = envToken(kind);
  if (!kind || !token) return { auth: null, source: null };
  const apiOrigin = PUBLIC_API_ORIGIN[kind];
  if (apiOrigin !== target) {
    return { auth: null, source: "env", refused: `The ${NAME[kind]} token set in the environment is only sent to ${apiOrigin}, and this repository is elsewhere. An admin can add a credential for its server under Settings, Git credentials.` };
  }
  return { auth: { token, apiOrigin }, source: "env" };
}
