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

/*
  >>> RULE (security review, round three: the round-two host rule also refused real hosts, so their
  link was lost): a host is a name of letters in any script, digits, dots, hyphens and underscores,
  or an IPv6 address in brackets. Anything that can make a browser read ANOTHER host than the one
  written — a backslash, `%`, `@`, a space, `<` — still gives no link, and the host must also be
  one `new URL` accepts.
*/
const HOST = String.raw`\[[0-9A-Fa-f:.]+\]|[\p{L}\p{M}\p{N}._-]+`;
/** A number after `ssh://git@host:` is the port of SSH, which the web page does not have. After `git@host:` it is the owner. */
const SSH = new RegExp(String.raw`^(?:ssh:\/\/git@(${HOST}):\d+\/|(?:ssh:\/\/)?git@(${HOST})[:/])([^?#]+?)(?:\.git)?\/?(?:[?#].*)?$`, "u");
const HTTPS = new RegExp(String.raw`^https?:\/\/(?:[^/?#]*@)?((?:${HOST})(?::\d+)?)\/([^?#]+?)(?:\.git)?\/?(?:[?#].*)?$`, "u");
const parsesAsHost = (host: string) => { try { return !!new URL(`https://${host}/`).hostname; } catch { return false; } };

export function normalizeRepoUrl(url: string | null | undefined): { host: RepoHost | null; webUrl: string | null } {
  const raw = (url ?? "").trim();
  if (!raw) return { host: null, webUrl: null };
  const ssh = SSH.exec(raw);
  const https = HTTPS.exec(raw);
  const host = ssh?.[1] ?? ssh?.[2] ?? https?.[1];
  const path = ssh?.[3] ?? https?.[2];
  if (!host || !path || !parsesAsHost(host)) return { host: "other", webUrl: null };
  const kind: RepoHost = /github\./i.test(host) ? "github" : /gitlab\./i.test(host) ? "gitlab" : /bitbucket\./i.test(host) ? "bitbucket" : "other";
  return { host: kind, webUrl: `https://${host}/${path}` };
}

/** `owner/repo` (lower-cased) — how two spellings of the same remote are recognised as one. */
export function repoSlug(url: string | null | undefined): string | null {
  const { webUrl } = normalizeRepoUrl(url);
  if (!webUrl) return null;
  return webUrl.replace(/^https:\/\//, "").toLowerCase();
}

/**
 * A repository address as it is stored and served: what was entered, without the parts that can
 * carry a secret — the user part of an http(s) address, the password of an ssh one, any `?query`
 * and `#fragment`. An scp-style `git@host:path` keeps its login name, which is not a secret.
 *
 * >>> RESTRICTION (security review, round three: `https://user:TOKEN@host/o/r` pasted into the
 * repository field was served as typed to everyone who can read the project): the project routes
 * store this, and serve it again for a value stored before.
 */
export function withoutSecrets(url: string | null | undefined): string | null {
  const raw = (url ?? "").trim();
  if (!raw) return null;
  const out = raw
    .replace(/^(https?:\/\/)[^/]*@/i, "$1")                                                   // through the LAST @ before the path
    .replace(/^((?:ssh|git\+ssh):\/\/)([^/]*)@/i, (_m, scheme: string, user: string) => `${scheme}${user.split(":")[0]}@`)
    .replace(/[?#].*$/s, "");
  return out || null;
}
