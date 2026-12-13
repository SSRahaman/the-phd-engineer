import "server-only";

/**
 * GitHub / GitLab REST — pure calls: parse a remote into owner/repo, and list /
 * create / merge pull requests. The TOKEN is passed in (resolved by the caller
 * from a project's assigned credential, else env — see forgeAuth.ts); this file
 * never reads a secret itself, so it stays a thin, testable REST boundary.
 */

export interface Pr { number: number; title: string; state: string; author: string; url: string; head: string; base: string; draft?: boolean; createdAt?: string }
export interface ForgeInfo { host: "github" | "gitlab" | null; owner: string | null; repo: string | null }

/** owner/repo from a browsable URL like https://host/owner/repo(.git). */
function ownerRepo(webUrl: string | null | undefined): { owner: string | null; repo: string | null } {
  if (!webUrl) return { owner: null, repo: null };
  const m = /^https?:\/\/[^/]+\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(webUrl);
  return m ? { owner: m[1], repo: m[2].replace(/\/$/, "") } : { owner: null, repo: null };
}

export function forgeInfo(host: string | null | undefined, webUrl: string | null | undefined): ForgeInfo {
  const h = host === "github" || host === "gitlab" ? host : null;
  const { owner, repo } = ownerRepo(webUrl);
  return { host: h, owner, repo };
}

/** GitHub → api.github.com; GitLab → <origin>/api/v4 (self-hosted friendly). */
export function apiBaseFor(host: "github" | "gitlab", webUrl: string | null | undefined): string {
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

export async function listPRs(info: ForgeInfo, webUrl: string | null | undefined, token: string): Promise<{ ok: boolean; prs?: Pr[]; error?: string }> {
  if (!info.host || !info.owner || !info.repo) return { ok: false, error: "Not a GitHub/GitLab repo." };
  if (info.host === "github") {
    const r = await call(`${apiBaseFor("github", webUrl)}/repos/${info.owner}/${info.repo}/pulls?state=open&per_page=30`, { headers: ghHeaders(token) });
    if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
    return { ok: true, prs: (r.data as GhPr[]).map((p) => ({ number: p.number, title: p.title, state: p.state, author: p.user?.login ?? "?", url: p.html_url, head: p.head?.ref ?? "", base: p.base?.ref ?? "", draft: p.draft, createdAt: p.created_at })) };
  }
  const pid = encodeURIComponent(`${info.owner}/${info.repo}`);
  const r = await call(`${apiBaseFor("gitlab", webUrl)}/projects/${pid}/merge_requests?state=opened&per_page=30`, { headers: glHeaders(token) });
  if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
  return { ok: true, prs: (r.data as GlMr[]).map((m) => ({ number: m.iid, title: m.title, state: m.state, author: m.author?.username ?? "?", url: m.web_url, head: m.source_branch, base: m.target_branch, draft: m.draft, createdAt: m.created_at })) };
}

export async function createPR(info: ForgeInfo, webUrl: string | null | undefined, token: string, p: { title: string; body?: string; base: string; head: string }): Promise<{ ok: boolean; pr?: Pr; error?: string }> {
  if (!info.host || !info.owner || !info.repo) return { ok: false, error: "Not a GitHub/GitLab repo." };
  if (info.host === "github") {
    const r = await call(`${apiBaseFor("github", webUrl)}/repos/${info.owner}/${info.repo}/pulls`, { method: "POST", headers: ghHeaders(token), body: JSON.stringify({ title: p.title, head: p.head, base: p.base, body: p.body || "" }) });
    if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
    const d = r.data as GhPr;
    return { ok: true, pr: { number: d.number, title: d.title, state: d.state, author: d.user?.login ?? "?", url: d.html_url, head: d.head?.ref ?? p.head, base: d.base?.ref ?? p.base } };
  }
  const pid = encodeURIComponent(`${info.owner}/${info.repo}`);
  const r = await call(`${apiBaseFor("gitlab", webUrl)}/projects/${pid}/merge_requests`, { method: "POST", headers: glHeaders(token), body: JSON.stringify({ title: p.title, description: p.body || "", source_branch: p.head, target_branch: p.base }) });
  if (!r.ok) return { ok: false, error: errText(r.data, r.status) };
  const d = r.data as GlMr;
  return { ok: true, pr: { number: d.iid, title: d.title, state: d.state, author: d.author?.username ?? "?", url: d.web_url, head: d.source_branch, base: d.target_branch } };
}

export async function mergePR(info: ForgeInfo, webUrl: string | null | undefined, token: string, number: number, method: "merge" | "squash" | "rebase" = "squash"): Promise<{ ok: boolean; error?: string }> {
  if (!info.host || !info.owner || !info.repo) return { ok: false, error: "Not a GitHub/GitLab repo." };
  if (info.host === "github") {
    const r = await call(`${apiBaseFor("github", webUrl)}/repos/${info.owner}/${info.repo}/pulls/${number}/merge`, { method: "PUT", headers: ghHeaders(token), body: JSON.stringify({ merge_method: method }) });
    return r.ok ? { ok: true } : { ok: false, error: errText(r.data, r.status) };
  }
  const pid = encodeURIComponent(`${info.owner}/${info.repo}`);
  const r = await call(`${apiBaseFor("gitlab", webUrl)}/projects/${pid}/merge_requests/${number}/merge`, { method: "PUT", headers: glHeaders(token), body: JSON.stringify(method === "squash" ? { squash: true } : {}) });
  return r.ok ? { ok: true } : { ok: false, error: errText(r.data, r.status) };
}

interface GhPr { number: number; title: string; state: string; html_url: string; draft?: boolean; created_at?: string; user?: { login: string }; head?: { ref: string }; base?: { ref: string } }
interface GlMr { iid: number; title: string; state: string; web_url: string; draft?: boolean; created_at?: string; author?: { username: string }; source_branch: string; target_branch: string }
