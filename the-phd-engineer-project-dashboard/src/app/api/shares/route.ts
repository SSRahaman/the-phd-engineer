import { audit } from "@/lib/auth/audit";
import { randomUUID } from "node:crypto";
import { fail, json, person, readJson, withBody, wrongQuery } from "@/lib/api";
import { getDocStore, getStore } from "@/lib/store";
import { SHARES } from "@/lib/store/collections";
import { googleEnabled, grantId, grantInput, grantTitle, type Grant } from "@/lib/sharing";

export async function GET(req: Request) {
  const who = await person(req, "admin");
  if (who instanceof Response) return who;
  const q = new URL(req.url).searchParams;
  const target = q.get("targetId");
  const grants = await (await getDocStore()).query<Grant>(SHARES, target ? { where: [["targetId","==",target]] } : {});
  const rows = grants.filter(g => !q.has("type") || g.type === q.get("type")).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  const store = await getStore();
  const labels = new Map<string, string>();
  if (!target) {
    for (const g of rows) {
      if (g.type !== "docs" || labels.has(g.targetId)) continue;
      labels.set(g.targetId, (await store.getProjectInfo(g.targetId))?.name || "Missing project");
    }
  }
  const out = json({ enabled: await googleEnabled(), grants: rows.map(g => ({ ...g, project: labels.get(g.targetId) })) });
  out.headers.set("cache-control", "private, no-store");
  return out;
}

export async function POST(req: Request) {
  const who = await person(req, "admin");
  if (who instanceof Response) return who;
  return withBody(async () => {
    if (!await googleEnabled()) return fail("Enable Google sign-in before sharing.", 409);
    const input = grantInput.safeParse(await readJson(req, { type: 1, targetId: 1, email: 1, audience: 1, app: 1, pageId: 1, download: 1 }, 4096));
    if (!input.success) return fail("Check the Google email address and selection.");
    const title = await grantTitle(input.data);
    if (!title) return fail("Select an existing item that contains documentation or a valid project or folder.", 404);
    const g = input.data;
    const existing = await (await getDocStore()).query<Grant>(SHARES, { where: [["targetId", "==", g.targetId]] });
    if (existing.some(row => row.type === g.type && row.email === g.email && row.pageId === g.pageId && row.app === g.app && row.audience === g.audience))
      return fail("This email already has this link. Revoke it before changing download access.",409);
    const id = randomUUID().replaceAll("-", "");
    const grant = { ...input.data, title, createdAt: new Date().toISOString() };
    await (await getDocStore()).create(SHARES, id, grant);
    audit("guest.grant", { actor: who.name, userId: who.userId, detail: g.email + " · " + g.type + " · " + title });
    return json({ ...grant, id }, 201);
  });
}

export async function DELETE(req: Request) {
  const who = await person(req, "admin");
  if (who instanceof Response) return who;
  const id = grantId.safeParse(new URL(req.url).searchParams.get("id")), strange = wrongQuery(req, "id"); if (strange) return strange;
  if (!id.success) return fail("id must be the id of an access to documentation. Nothing was revoked.");
  const docs = await getDocStore();
  const old = await docs.get<Grant>(SHARES, id.data);
  if (!old) return fail("This access was revoked already. Load the page again.", 404);
  await docs.delete(SHARES, id.data);
  audit("guest.revoke", { actor: who.name, userId: who.userId, detail: old.email + " · " + old.type + " · " + old.title });
  return json({ revoked: true });
}
