/*
  A repository URL, understood without touching a repository.

  >>> WHY this is its own file: the server never runs `git` — the machine a project lives on is the
  user's, not the server's (ARCHITECTURE "device data"). What the server still needs is to turn the
  URL a person typed, or the remote a device reported, into a host and a browsable link. That is
  string work, so it lives here with no `node:` import and can run anywhere.

  >>> RESTRICTION: a remote may carry a credential (`https://user:token@host/…`). `webUrl` is always
  rebuilt from host + path, so the credential can never reach a response or a page.
  >>> RESTRICTION (security review, round two): the user part ends at the LAST `@` before the path
  (a password may hold a raw `@`), the host is a plain host name, and a `?query` or `#fragment` is
  cut off — a token can ride in any of those, and none of them names a repository.
*/

export type RepoHost = "github" | "gitlab" | "bitbucket" | "other";

export function normalizeRepoUrl(url: string | null | undefined): { host: RepoHost | null; webUrl: string | null } {
  const raw = (url ?? "").trim();
  if (!raw) return { host: null, webUrl: null };
  const ssh = /^(?:ssh:\/\/)?git@([A-Za-z0-9.-]+)[:/]([^?#]+?)(?:\.git)?\/?(?:[?#].*)?$/.exec(raw);
  const https = /^https?:\/\/(?:[^/?#]*@)?([A-Za-z0-9.-]+(?::\d+)?)\/([^?#]+?)(?:\.git)?\/?(?:[?#].*)?$/.exec(raw);
  const host = ssh?.[1] ?? https?.[1];
  const path = ssh?.[2] ?? https?.[2];
  if (!host || !path) return { host: "other", webUrl: null };
  const kind: RepoHost = /github\./i.test(host) ? "github" : /gitlab\./i.test(host) ? "gitlab" : /bitbucket\./i.test(host) ? "bitbucket" : "other";
  return { host: kind, webUrl: `https://${host}/${path}` };
}

/** `owner/repo` (lower-cased) — how two spellings of the same remote are recognised as one. */
export function repoSlug(url: string | null | undefined): string | null {
  const { webUrl } = normalizeRepoUrl(url);
  if (!webUrl) return null;
  return webUrl.replace(/^https:\/\//, "").toLowerCase();
}
