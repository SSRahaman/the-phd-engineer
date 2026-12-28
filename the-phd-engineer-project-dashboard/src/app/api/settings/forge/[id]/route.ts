import { getStore } from "@/lib/store";
import { json, guard, fail, person, readJson, withBody, notOneOf, notText } from "@/lib/api";
import { fromOurPages } from "@/lib/auth/http";
import { bindingOrigin } from "@/lib/forgeAuth";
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
    const body = await readJson<{ host?: unknown; serverUrl?: string; label?: unknown; tokenType?: unknown; token?: unknown; action?: unknown }>(req, { host: 1, serverUrl: 1, label: 1, tokenType: 1, token: 1, action: 1 }, 8192);
    const wrong = notOneOf("host", body.host, ["github"]) ?? notText(body, "serverUrl") ?? notOneOf("action", body.action, ["test"]);
    if (wrong) return wrong;
    const bound = bindingOrigin("github", body.serverUrl);
    if ("error" in bound) return fail(`${bound.error} Nothing was saved.`);
    return saveGithubCredential({ id, method: body.tokenType, token: body.token, label: body.label, checkOnly: body.action === "test" });
  });
}

/** Remove a credential from the vault (projects assigned to it fall back to unassigned). Admin only, like the rest of the vault. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req, "admin"); if (denied) return denied;
  const { id } = await ctx.params, store = await getStore();
  if (!await store.getForgeCredential(id)) return fail("This account is not saved any more. Nothing was deleted.", 404);
  await store.deleteForgeCredential(id);
  await forgetGithubStatus(id).catch(() => undefined);
  return json({ ok: true });
}
