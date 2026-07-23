import { getStore } from "@/lib/store";
import { gitStatus } from "@/lib/git";
import { forgeInfo, listPRs } from "@/lib/forge";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Open pull/merge requests for a project's remote. Returns `forge` (host + whether
 * it's configured, with a hint if not) and `prs` when configured. Token is read
 * from the environment (see lib/forge) — never stored, never in a request.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  const st = await gitStatus(p.rootPath);
  const info = forgeInfo(st.host, st.webUrl);
  const forge = { host: info.host, owner: info.owner, repo: info.repo, configured: info.configured, hint: info.hint, currentBranch: st.branch ?? null, webUrl: st.webUrl ?? null };
  if (!info.configured) return json({ forge, prs: [] });
  const res = await listPRs(st.webUrl, info);
  return json({ forge, prs: res.prs ?? [], error: res.error });
}
