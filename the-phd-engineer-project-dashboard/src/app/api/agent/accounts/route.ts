import { caller, fail, json } from "@/lib/api";
import { agentAccounts } from "@/lib/services";

/**
 * Which account works on which repository, for `phd git account` and the word before a push. `?project=<id>`
 * → `{ frappeApp, project: { repository, account }, apps: { "<app>": { repository, account } } }`.
 * `frappeApp` is the project app of a bench: a computer whose sessions run in the folder of a product hears of it here.
 * `account` is a login name, or null when none is chosen. >>> Never an id, a name from the vault or a key (lib/services.ts).
 */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const accounts = await agentAccounts(new URL(req.url).searchParams.get("project") || "");
  return accounts ? json(accounts) : fail("no such project", 404);
}
