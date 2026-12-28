import { getStore } from "@/lib/store";
import { json, guard, fail, person, readJson, withBody } from "@/lib/api";
import { fromOurPages } from "@/lib/auth/http";
import { forgetGithubStatus } from "@/lib/githubHealth";
import { saveGithubCredential } from "@/lib/githubCredentials";

type Ctx = { params: Promise<{ id: string }> };

/** Renew a specific account. The host and identity come from the vault and GitHub. */
export async function PATCH(req: Request, ctx: Ctx) {
  const actor = await person(req, "admin");
  if (actor instanceof Response) return actor;
  if (!fromOurPages(req)) return fail("Cross-site request refused.", 403);
  const { id } = await ctx.params;
  return withBody(async () => {
    const body = await readJson(req, { host: 1, serverUrl: 1, label: 1, tokenType: 1, token: 1, action: 1 }, 8192);
    if (body?.host !== undefined && body.host !== "github") return fail("Choose a GitHub account.");
    return saveGithubCredential({ id, method: body?.tokenType, token: body?.token,
      label: body?.label, checkOnly: body?.action === "test" });
  });
}

/** Remove a credential from the vault (projects assigned to it fall back to unassigned). Admin only, like the rest of the vault. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req, "admin"); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteForgeCredential(id);
  await forgetGithubStatus(id).catch(() => undefined);
  return json({ ok: true });
}
