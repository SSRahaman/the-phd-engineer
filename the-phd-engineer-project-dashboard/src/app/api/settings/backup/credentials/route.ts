import { json, person, readJson, withBody } from "@/lib/api";
import { audit } from "@/lib/auth/audit";
import { clientIp, fromOurPages } from "@/lib/auth/http";
import { credentialsFile, passphraseProblem } from "@/lib/backup/credentials";
import { publicOrigin } from "@/lib/runtime";

/*
  The credentials file (#card1352): POST { passphrase } → { name, file, holds, unreadable }, for the owner.

  >>> RULE: the passphrase comes in the body and goes nowhere else: not into an address, a log, an error or
  the audit log, which says only that the file was made. No answer of this route is kept by a cache.
*/
export async function POST(req: Request) {
  const res = await answer(req);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

async function answer(req: Request): Promise<Response> {
  const actor = await person(req, "admin");
  if (actor instanceof Response) return actor;
  if (!fromOurPages(req)) return json({ error: "Cross-site request refused." }, 403);
  return withBody(async () => {
    const { passphrase } = (await readJson<{ passphrase?: unknown }>(req, { passphrase: 1 }, 4096)) ?? {};
    const problem = passphraseProblem(passphrase);
    if (problem) return json({ error: problem, code: "weak_passphrase" }, 400);
    const made = await credentialsFile(passphrase as string, publicOrigin(req));
    audit("backup.credentials", { actor: actor.name, userId: actor.userId, ip: clientIp(req) });
    return json(made);
  });
}
