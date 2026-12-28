/**
 * A git remote URL, made safe to send.
 *
 * >>> RESTRICTION: a remote may carry a credential — `https://user:token@host/…`,
 * `https://ghp_XXXX@github.com/…` (bench writes these), `ssh://user:pass@host/…`. NOTHING that
 * leaves the machine may contain one. `sanitizeRemote()` is the single gate: every remote the
 * agent reports (git snapshots, the Frappe facet, `/api/agent/resolve`) passes through it. The
 * server strips again (`src/lib/repoUrl.ts`); this is so the secret never crosses the wire at all.
 *
 * A local-path remote (`/srv/git/x.git`, `file://…`, `../x`) is reported as null: it identifies
 * nothing outside this machine and would only leak another folder name.
 */

/** What stands where a login name belongs and is a key of GitHub, GitLab or Bitbucket. */
export const KEY = /^(?:gh[opsur]_|github_pat_|gl(?:pat|oas|dt|rt|cbt|ptt|ft|imt|agent|wt|soat|ffct)-|ATBB|ATATT|(?:x-access-token|x-token-auth|x-oauth-basic|oauth2|private-token)$|[0-9a-f]{40}$)/i;
const login = (name) => (name && !KEY.test(name) ? `${name}@` : "");

/**
 * → a credential-free URL, or null when there is nothing safe / meaningful to report.
 * >>> RULE: the credential ends at the LAST `@` before the path, as Git's own transport reads it: in
 * `https://sam@example.com:password@github.com/…` the name is an e-mail address. An `@` further on means that the address
 * was put together wrongly, and nobody can say which part of it is a password. Then nothing is reported.
 */
export function sanitizeRemote(url) {
  const raw = withoutAlias(String(url ?? "").trim());
  if (!raw) return null;
  const pathOf = (rest) => /^(?:\/[^?#\s]*)?/.exec(rest)[0];

  const http = /^(https?):\/\/(?:[^/\s?#]*@)?([^/\s?#@]+)(.*)$/i.exec(raw);
  if (http) return http[3].includes("@") ? null : `${http[1].toLowerCase()}://${http[2]}${pathOf(http[3])}`;

  // ssh://[user[:password]@]host[:port]/path  ·  git://host/path
  const ssh = /^(ssh|git|git\+ssh):\/\/(?:([^@/\s?#:]*)[^/\s?#]*@)?([^/\s?#@]+)(.*)$/i.exec(raw);
  if (ssh) return ssh[4].includes("@") ? null : `${ssh[1].toLowerCase()}://${login(ssh[2])}${ssh[3]}${pathOf(ssh[4])}`;

  // scp-like: [user@]host:org/repo(.git) — the user here is a login name (almost always `git`), not a secret
  const scp = /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9.-]+\.[A-Za-z]{2,}|[A-Za-z0-9-]+):(?!\/\/)([^\s?#@]+)$/.exec(raw);
  if (scp && !/^[A-Za-z]$/.test(scp[2])) return `${login(scp[1])}${scp[2]}:${scp[3]}`;   // (a single letter is a Windows drive)

  return null;
}

/**
 * >>> WHY: with a second account on one computer, GitHub gets a second name in the settings of SSH: `git@github.com-work:org/repo.git`. That
 * name means something on this computer only. Read as it stands, the repository had no address, and `phd link --all` made a second
 * project for it. A name with a dot behind it could be a server of its own, so that one stays what it is.
 */
export function withoutAlias(url) {
  return url.replace(/^((?:ssh:\/\/)?(?:[^@/\s]*@)?(?:github\.com|gitlab\.com|bitbucket\.org))-[\w-]+(?=[:/])/i, "$1");
}

/**
 * Host kind + browsable URL — the same reduction the server does (`normalizeRepoUrl`), so a
 * snapshot is already in its stored shape when it arrives. A number after `ssh://git@host:` is the
 * port of SSH, which the web page does not have. After `git@host:` it is the owner.
 */
export function describeRemote(url) {
  const raw = sanitizeRemote(url);
  if (!raw) return { host: null, webUrl: null };
  const ssh = /^(?:ssh:\/\/[A-Za-z0-9._-]+@([^:/]+):\d+\/|(?:ssh:\/\/)?[A-Za-z0-9._-]+@([^:/]+)[:/])(.+?)(?:\.git)?\/?$/.exec(raw);
  const https = /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(raw);
  const host = ssh?.[1] ?? ssh?.[2] ?? https?.[1];
  const repoPath = ssh?.[3] ?? https?.[2];
  if (!host || !repoPath) return { host: "other", webUrl: null };
  const kind = /github\./i.test(host) ? "github" : /gitlab\./i.test(host) ? "gitlab" : /bitbucket\./i.test(host) ? "bitbucket" : "other";
  return { host: kind, webUrl: `https://${host}/${repoPath}` };
}
