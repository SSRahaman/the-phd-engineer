import "server-only";

/**
 * Authenticated GitHub / GitLab operations (list / create / merge pull requests).
 *
 * >>> RESTRICTION (security): the API token is read ONLY from the dashboard's
 * ENVIRONMENT (`GITHUB_TOKEN`/`GH_TOKEN`, `GITLAB_TOKEN`) — it is never stored in
 * the DB, never accepted from a request body, and never echoed back. This keeps
 * Pass-11's "no credential stored" posture: the operator controls the token via
 * their shell, exactly like CI. If no token is set we degrade to a hint, never a
 * plaintext-token input field.
 */

export interface Pr { number: number; title: string; state: string; author: string; url: string; head: string; base: string; draft?: boolean; createdAt?: string }
export interface ForgeInfo {
  host: "github" | "gitlab" | null;
  owner: string | null;
  repo: string | null;
  configured: boolean;   // host recognised + owner/repo parsed + token present
  hint?: string;         // why it's not configured (shown to the user)
}

function tokenFor(host: string | null): string | null {
  if (host === "gitlab") return process.env.GITLAB_TOKEN || null;
  if (host === "github") return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  return null;
}

/** owner/repo from a browsable URL like https://host/owner/repo(.git). */
function ownerRepo(webUrl: string | null): { owner: string | null; repo: string | null } {
  if (!webUrl) return { owner: null, repo: null };
  const m = /^https?:\/\/[^/]+\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(webUrl);
  return m ? { owner: m[1], repo: m[2].replace(/\/$/, "") } : { owner: null, repo: null };
}

export function forgeInfo(host: string | null | undefined, webUrl: string | null | undefined): ForgeInfo {
  const h = host === "github" || host === "gitlab" ? host : null;
  const { owner, repo } = ownerRepo(webUrl ?? null);
  const token = tokenFor(h);
  const configured = !!(h && owner && repo && token);
  const hint = !h ? "Pull requests are available for GitHub / GitLab remotes."
    : !owner || !repo ? "Couldn't parse owner/repo from the remote URL."
    : !token ? `Set ${h === "gitlab" ? "GITLAB_TOKEN" : "GITHUB_TOKEN"} in the dashboard's environment to enable pull requests (it's read from the env, never stored).`
    : undefined;
  return { host: h, owner, repo, configured, hint };
}

// GitHub uses api.github.com; GitLab uses <origin>/api/v4 (works for self-hosted too).
function apiBase(host: "github" | "gitlab", webUrl: string | null | undefined): string {
  if (host === "github") return "https://api.github.com";
  try { return `${new URL(webUrl!).origin}/api/v4`; } catch { return "https://gitlab.com/api/v4"; }
}

async function call(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; data: unknown }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}
const ghHeaders = (t: string) => ({ Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "content-type": "application/json" });
const glHeaders = (t: string) => ({ "PRIVATE-TOKEN": t, "content-type": "application/json" });
const errText = (data: unknown, status: number) =>
  (data && typeof data === "object" && "message" in data ? String((data as { message: unknown }).message) : `HTTP ${status}`);

/** List open pull/merge requests. */
export async function listPRs(webUrl: string | null | undefined, info: ForgeInfo): Promise<{ ok: boolean; prs?: Pr[]; error?: string }> {
  if (!info.configured) return { ok: false, error: info.hint };
  const token = tokenFor(info.host)!;
  if (info.host === "github") {
    const r = await call(`${apiBase("github", webUrl)}/repos/${info.owner}/${info.repo}/pulls?state=open&per_page=30`, { headers: ghHeaders(token) });
    if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
    const prs = (r.data as GhPr[]).map((p) => ({ number: p.number, title: p.title, state: p.state, author: p.user?.login ?? "?", url: p.html_url, head: p.head?.ref ?? "", base: p.base?.ref ?? "", draft: p.draft, createdAt: p.created_at }));
    return { ok: true, prs };
  }
  const pid = encodeURIComponent(`${info.owner}/${info.repo}`);
  const r = await call(`${apiBase("gitlab", webUrl)}/projects/${pid}/merge_requests?state=opened&per_page=30`, { headers: glHeaders(token) });
  if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
  const prs = (r.data as GlMr[]).map((m) => ({ number: m.iid, title: m.title, state: m.state, author: m.author?.username ?? "?", url: m.web_url, head: m.source_branch, base: m.target_branch, draft: m.draft, createdAt: m.created_at }));
  return { ok: true, prs };
}

/** Open a pull/merge request from `head` into `base`. */
export async function createPR(webUrl: string | null | undefined, info: ForgeInfo, p: { title: string; body?: string; base: string; head: string }): Promise<{ ok: boolean; pr?: Pr; error?: string }> {
  if (!info.configured) return { ok: false, error: info.hint };
  const token = tokenFor(info.host)!;
  if (info.host === "github") {
    const r = await call(`${apiBase("github", webUrl)}/repos/${info.owner}/${info.repo}/pulls`, { method: "POST", headers: ghHeaders(token), body: JSON.stringify({ title: p.title, head: p.head, base: p.base, body: p.body || "" }) });
    if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
    const d = r.data as GhPr;
    return { ok: true, pr: { number: d.number, title: d.title, state: d.state, author: d.user?.login ?? "?", url: d.html_url, head: d.head?.ref ?? p.head, base: d.base?.ref ?? p.base } };
  }
  const pid = encodeURIComponent(`${info.owner}/${info.repo}`);
  const r = await call(`${apiBase("gitlab", webUrl)}/projects/${pid}/merge_requests`, { method: "POST", headers: glHeaders(token), body: JSON.stringify({ title: p.title, description: p.body || "", source_branch: p.head, target_branch: p.base }) });
  if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
  const d = r.data as GlMr;
  return { ok: true, pr: { number: d.iid, title: d.title, state: d.state, author: d.author?.username ?? "?", url: d.web_url, head: d.source_branch, base: d.target_branch } };
}

/** Merge a pull/merge request. `method` = merge | squash | rebase (GitHub). */
export async function mergePR(webUrl: string | null | undefined, info: ForgeInfo, number: number, method: "merge" | "squash" | "rebase" = "squash"): Promise<{ ok: boolean; error?: string }> {
  if (!info.configured) return { ok: false, error: info.hint };
  const token = tokenFor(info.host)!;
  if (info.host === "github") {
    const r = await call(`${apiBase("github", webUrl)}/repos/${info.owner}/${info.repo}/pulls/${number}/merge`, { method: "PUT", headers: ghHeaders(token), body: JSON.stringify({ merge_method: method }) });
    return r.ok ? { ok: true } : { ok: false, error: errText(r.data, r.status) };
  }
  const pid = encodeURIComponent(`${info.owner}/${info.repo}`);
  const r = await call(`${apiBase("gitlab", webUrl)}/projects/${pid}/merge_requests/${number}/merge`, { method: "PUT", headers: glHeaders(token), body: JSON.stringify(method === "squash" ? { squash: true } : {}) });
  return r.ok ? { ok: true } : { ok: false, error: errText(r.data, r.status) };
}

// Minimal shapes of the API responses we read.
interface GhPr { number: number; title: string; state: string; html_url: string; draft?: boolean; created_at?: string; user?: { login: string }; head?: { ref: string }; base?: { ref: string } }
interface GlMr { iid: number; title: string; state: string; web_url: string; draft?: boolean; created_at?: string; author?: { username: string }; source_branch: string; target_branch: string }
