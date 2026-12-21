import "server-only";

/**
 * GitHub / GitLab REST — pure calls: parse a remote into owner/repo, and list /
 * create / merge pull requests. The TOKEN is passed in (resolved by the caller
 * from a project's assigned credential, else env — see forgeAuth.ts); this file
 * never reads a secret itself, so it stays a thin, testable REST boundary.
 *
 * >>> RULE (security review: a write caller pointed a project at its own "gitlab." host and the
 * owner's token was sent there): a token travels with the ONE API origin it is bound to
 * (`ForgeAuth`), and `call` compares every request's origin with it before the token is put on
 * the request. A repository URL or a device's report decides which repository is asked for,
 * never where a token goes.
 */

export interface Pr { number: number; title: string; state: string; author: string; url: string; head: string; base: string; draft?: boolean; createdAt?: string }
export interface ForgeInfo { host: "github" | "gitlab" | null; owner: string | null; repo: string | null }

/** Where a token for each provider goes unless an admin bound it to their own GitLab server. */
export const PUBLIC_API_ORIGIN = { github: "https://api.github.com", gitlab: "https://gitlab.com" } as const;

/** A token and the one API origin it may be sent to. Built only by forgeAuth.ts, never from a repository URL. */
export interface ForgeAuth { token: string; apiOrigin: string }

/*
  >>> RESTRICTION: owner and repo become PATH SEGMENTS of an authenticated call. A `..`, `?` or `#`
  in them moves that call to another endpoint of the same API — a merge becomes "add a
  collaborator" — so anything but a plain name is not a repository here.
*/
const plainSegment = (s: string) => /^[A-Za-z0-9_.-]+$/.test(s) && !/^\.+$/.test(s);

/** owner/repo from a browsable URL like https://host/owner/repo(.git). */
function ownerRepo(webUrl: string | null | undefined): { owner: string | null; repo: string | null } {
  const none = { owner: null, repo: null };
  if (!webUrl) return none;
  const m = /^https?:\/\/[^/]+\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(webUrl);
  if (!m) return none;
  const owner = m[1], repo = m[2].replace(/\/$/, "");
  return plainSegment(owner) && repo.split("/").every(plainSegment) ? { owner, repo } : none;
}

export function forgeInfo(host: string | null | undefined, webUrl: string | null | undefined): ForgeInfo {
  const h = host === "github" || host === "gitlab" ? host : null;
  const { owner, repo } = ownerRepo(webUrl);
  // GitHub has no sub-groups: anything past owner/repo is a page of the repository, not part of its name.
  if (h === "github" && repo?.includes("/")) return { host: h, owner: null, repo: null };
  return { host: h, owner, repo };
}

/**
 * The API origin a request for this repository would go to: api.github.com for a repository on
 * github.com, the repository's own origin for GitLab (gitlab.com or a self-hosted server). Null when
 * there is nothing this app can call.
 * >>> Only where the request WOULD go — whether a token may go with it is `call`'s comparison.
 */
export function repoApiOrigin(host: string | null | undefined, webUrl: string | null | undefined): string | null {
  let u: URL;
  try { u = new URL(webUrl ?? ""); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (host === "github") return /^(?:www\.|ssh\.)?github\.com$/i.test(u.hostname) && !u.port ? PUBLIC_API_ORIGIN.github : null;
  if (host === "gitlab") return u.origin;
  return null;
}

const apiBase = (host: "github" | "gitlab", apiOrigin: string) => (host === "github" ? apiOrigin : `${apiOrigin}/api/v4`);
const ghHeaders = (t: string) => ({ Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "content-type": "application/json" });
const glHeaders = (t: string) => ({ "PRIVATE-TOKEN": t, "content-type": "application/json" });
const errText = (data: unknown, status: number) =>
  (data && typeof data === "object" && "message" in data ? String((data as { message: unknown }).message) : `HTTP ${status}`);
const MAX_REDIRECTS = 5;

/**
 * The ONE place a forge token is put on a request.
 *
 * >>> RULE: the request's origin is compared with `auth.apiOrigin` BEFORE the token is attached —
 * on the first request and on every redirect. Redirects are followed here, by hand, and only within
 * that origin: fetch's own following would carry `PRIVATE-TOKEN` (a custom header it does not strip)
 * to wherever a `Location` points. A same-origin redirect is still followed, because GitHub answers
 * a renamed repository with one.
 */
async function call(host: "github" | "gitlab", url: string, auth: ForgeAuth, init: { method?: string; body?: string } = {}): Promise<{ ok: boolean; status: number; data: unknown; scopes?: string; expiresAt?: string }> {
  let target: URL;
  try { target = new URL(url); } catch { return { ok: false, status: 0, data: { message: "The repository address could not be turned into an API address." } }; }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (target.origin !== auth.apiOrigin) {
      return { ok: false, status: 0, data: { message: `This credential is only sent to ${auth.apiOrigin}, and the request was for ${target.origin}, so it was not sent.` } };
    }
    const res = await fetch(target.href, { ...init, headers: host === "github" ? ghHeaders(auth.token) : glHeaders(auth.token), redirect: "manual", signal: AbortSignal.timeout(20000) });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return {
      ok: res.ok, status: res.status, data: await res.json().catch(() => null),
      scopes: res.headers.get("x-oauth-scopes") ?? undefined,
      expiresAt: host === "github" ? githubExpiry(res.headers.get("github-authentication-token-expiration")) : undefined,
    };
    await res.body?.cancel().catch(() => undefined);
    try { target = new URL(location, target); } catch { return { ok: false, status: res.status, data: { message: "The forge answered with a redirect that is not a valid address." } }; }
  }
  return { ok: false, status: 0, data: { message: "The forge redirected too many times. Nothing more was sent." } };
}

/** Check a popup grant before it can enter the credential vault. */
export async function githubGrantError(slug: string, token: string): Promise<string | null> {
  const apiOrigin = PUBLIC_API_ORIGIN.github;
  const r = await call("github", apiOrigin + "/repos/" + slug, { token, apiOrigin });
  if (!r.ok) return "GitHub could not open this repository. Check the address, account and organization permissions.";
  const repo = r.data as { full_name?: string; private?: boolean } | null;
  if (repo?.full_name?.toLowerCase() !== slug.toLowerCase()) return "Check the repository address. GitHub returned a different repository.";
  const scopes = r.scopes?.split(/,\s*/) ?? [];
  if (scopes.includes("repo") || (repo.private === false && scopes.includes("public_repo"))) return null;
  return "GitHub did not grant repository access. Review permissions or use a fine-grained token.";
}

// GitHub returns dates like "2027-01-07 12:00:00 UTC". An absent header gives no deadline.
export function githubExpiry(value: string | null) {
  if (!value) return undefined;
  const iso = value.trim().replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC$/, "$1T$2Z");
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(iso)) return undefined;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

/** Who a token belongs to, asked of the origin it is (about to be) bound to. */
export async function forgeUser(host: "github" | "gitlab", auth: ForgeAuth): Promise<{ ok: boolean; status: number; username?: string; accountId?: string; scopes?: string; expiresAt?: string; error?: string }> {
  const r = await call(host, `${apiBase(host, auth.apiOrigin)}/user`, auth);
  if (!r.ok) return { ok: false, status: r.status, expiresAt: r.expiresAt, error: errText(r.data, r.status) };
  const d = (r.data ?? {}) as { id?: number; login?: string; username?: string };
  return { ok: true, status: r.status, username: host === "github" ? d.login : d.username,
    accountId: typeof d.id === "number" && Number.isSafeInteger(d.id) && d.id > 0 ? String(d.id) : undefined, scopes: r.scopes, expiresAt: r.expiresAt };
}

/** Verify read access without changing a pull request or exposing repository data. */
export async function canReadGithubPulls(slug: string, token: string) {
  const apiOrigin = PUBLIC_API_ORIGIN.github;
  const r = await call("github", apiOrigin + "/repos/" + slug + "/pulls?state=open&per_page=1", { token, apiOrigin });
  return r.ok && Array.isArray(r.data);
}

/** The repository's API base, or null when there is no repository this app can call. */
function repoBase(info: ForgeInfo, webUrl: string | null | undefined): string | null {
  if (!info.host || !info.owner || !info.repo) return null;
  const origin = repoApiOrigin(info.host, webUrl);
  if (!origin) return null;
  return info.host === "github"
    ? `${origin}/repos/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}`
    : `${apiBase("gitlab", origin)}/projects/${encodeURIComponent(`${info.owner}/${info.repo}`)}`;
}
const NOT_A_REPO = "Not a GitHub/GitLab repo.";

export async function listPRs(info: ForgeInfo, webUrl: string | null | undefined, auth: ForgeAuth): Promise<{ ok: boolean; prs?: Pr[]; error?: string }> {
  const base = repoBase(info, webUrl);
  if (!base) return { ok: false, error: NOT_A_REPO };
  if (info.host === "github") {
    const r = await call("github", `${base}/pulls?state=open&per_page=30`, auth);
    if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
    return { ok: true, prs: (r.data as GhPr[]).map((p) => ({ number: p.number, title: p.title, state: p.state, author: p.user?.login ?? "?", url: p.html_url, head: p.head?.ref ?? "", base: p.base?.ref ?? "", draft: p.draft, createdAt: p.created_at })) };
  }
  const r = await call("gitlab", `${base}/merge_requests?state=opened&per_page=30`, auth);
  if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
  return { ok: true, prs: (r.data as GlMr[]).map((m) => ({ number: m.iid, title: m.title, state: m.state, author: m.author?.username ?? "?", url: m.web_url, head: m.source_branch, base: m.target_branch, draft: m.draft, createdAt: m.created_at })) };
}

export async function createPR(info: ForgeInfo, webUrl: string | null | undefined, auth: ForgeAuth, p: { title: string; body?: string; base: string; head: string }): Promise<{ ok: boolean; pr?: Pr; error?: string }> {
  const base = repoBase(info, webUrl);
  if (!base) return { ok: false, error: NOT_A_REPO };
  if (info.host === "github") {
    const r = await call("github", `${base}/pulls`, auth, { method: "POST", body: JSON.stringify({ title: p.title, head: p.head, base: p.base, body: p.body || "" }) });
    if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
    const d = r.data as GhPr;
    return { ok: true, pr: { number: d.number, title: d.title, state: d.state, author: d.user?.login ?? "?", url: d.html_url, head: d.head?.ref ?? p.head, base: d.base?.ref ?? p.base } };
  }
  const r = await call("gitlab", `${base}/merge_requests`, auth, { method: "POST", body: JSON.stringify({ title: p.title, description: p.body || "", source_branch: p.head, target_branch: p.base }) });
  if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
  const d = r.data as GlMr;
  return { ok: true, pr: { number: d.iid, title: d.title, state: d.state, author: d.author?.username ?? "?", url: d.web_url, head: d.source_branch, base: d.target_branch } };
}

export async function mergePR(info: ForgeInfo, webUrl: string | null | undefined, auth: ForgeAuth, number: number, method: "merge" | "squash" | "rebase" = "squash"): Promise<{ ok: boolean; error?: string }> {
  const base = repoBase(info, webUrl);
  if (!base) return { ok: false, error: NOT_A_REPO };
  // The number is a path segment too (see `plainSegment`).
  if (!Number.isSafeInteger(number) || number < 1) return { ok: false, error: "The pull request number must be a whole number, like 12." };
  if (info.host === "github") {
    const r = await call("github", `${base}/pulls/${number}/merge`, auth, { method: "PUT", body: JSON.stringify({ merge_method: method }) });
    return r.ok ? { ok: true } : { ok: false, error: errText(r.data, r.status) };
  }
  const r = await call("gitlab", `${base}/merge_requests/${number}/merge`, auth, { method: "PUT", body: JSON.stringify(method === "squash" ? { squash: true } : {}) });
  return r.ok ? { ok: true } : { ok: false, error: errText(r.data, r.status) };
}

interface GhPr { number: number; title: string; state: string; html_url: string; draft?: boolean; created_at?: string; user?: { login: string }; head?: { ref: string }; base?: { ref: string } }
interface GlMr { iid: number; title: string; state: string; web_url: string; draft?: boolean; created_at?: string; author?: { username: string }; source_branch: string; target_branch: string }

/** Read only the saved repository. Public GitHub reads never use a fallback token. */
export async function githubReport(webUrl: string, auth: ForgeAuth | null, branch?: string) {
  const base = repoBase(forgeInfo("github", webUrl), webUrl);
  if (!base) return null;
  if (branch !== undefined && (!branch || branch.length > 250 || branch.split("/").some(s => !s || /^\.+$/.test(s)) || /[\x00-\x20?#%\\]/.test(branch))) return null;
  const url = base + (branch === undefined ? "/languages" : "/branches/" + encodeURIComponent(branch));
  if (auth) return call("github", url, auth);
  const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000) });
  return { ok: response.ok, status: response.status, data: await response.json().catch(() => null) as unknown };
}
