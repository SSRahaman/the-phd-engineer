import { fail, notOneOf, person, readJson, withBody } from "@/lib/api";
import { fromOurPages } from "@/lib/auth/http";
import { saveGithubCredential } from "@/lib/githubCredentials";

/** New OAuth connection from a project or the Git credentials panel. */
export async function POST(req: Request) {
  const actor = await person(req, "admin");
  if (actor instanceof Response) return actor;
  if (!fromOurPages(req)) return fail("Cross-site request refused.", 403);
  return withBody(async () => {
    const body = await readJson(req, { accessToken: 1, label: 1, source: 1, repo: 1 }, 8192);
    // The panel of the accounts names no repository. One that is named is always checked.
    return notOneOf("source", body.source, ["settings"]) ?? saveGithubCredential({ token: body.accessToken, method: "oauth", label: body.label,
      repo: body.repo ?? (body.source === "settings" ? undefined : null) });
  });
}
