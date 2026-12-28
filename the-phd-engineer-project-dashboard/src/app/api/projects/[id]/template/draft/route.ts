import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fail, person, readJson, withBody, wrongQuery } from "@/lib/api";
import { draftKey } from "@/lib/promptTemplate";
import { getDocStore, getStore } from "@/lib/store";
import { PROMPT_DRAFTS } from "@/lib/store/collections";

type Context = { params: Promise<{ id: string }> };
const input = z.strictObject({ text: z.string().max(120_000), revision: z.uuid().nullable() });
type Draft = z.infer<typeof input>;

async function scope(req: Request, ctx: Context) {
  const who = await person(req, req.method === "GET" ? "read" : "write");
  if (who instanceof Response) return who;
  // >>> WHY: an old tab may still have a pending save after a different person signs in.
  const owner = who.kind === "local" ? "local" : who.userId;
  if (!owner || req.headers.get("x-phd-draft-owner") !== owner) return fail("Reload after signing in.", 403);
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app")?.trim() || "";
  if (app.length > 160) return fail("Invalid app.");
  if (!await (await getStore()).getProjectInfo(id)) return fail("Project not found.", 404);
  return { projectId: id, key: draftKey(who.kind, owner, id, app) };
}

function reply(row: Draft | null, status = 200) {
  return Response.json({ text: row?.text ?? "", revision: row?.revision ?? null },
    { status, headers: { "cache-control": "private, no-store" } });
}

export async function GET(req: Request, ctx: Context) {
  const at = await scope(req, ctx);
  if (at instanceof Response) return at;
  return reply(await (await getDocStore()).get<Draft>(PROMPT_DRAFTS, at.key));
}

export async function PUT(req: Request, ctx: Context) {
  const at = wrongQuery(req, "app=") ?? await scope(req, ctx);
  if (at instanceof Response) return at;
  const { key, projectId } = at;
  return withBody(async () => {
    const parsed = input.safeParse(await readJson(req, { text: 1, revision: 1 }));
    if (!parsed.success) return fail("Invalid draft or more than 120,000 characters.");
    const { text, revision } = parsed.data;
    const store = await getDocStore();
    // Even clearing the field advances the revision. An offline writer must not revive it.
    // `projectId` is for lib/bin.ts: a project deleted for good takes its drafts along, and the key is a hash.
    const next = { text, revision: randomUUID(), projectId };
    const saved = revision === null ? await store.create(PROMPT_DRAFTS, key, next)
      : await store.patch(PROMPT_DRAFTS, key, next, revision);
    if (saved) return reply(next);
    const latest = await store.get<Draft>(PROMPT_DRAFTS, key);
    return reply(latest, latest?.text === text ? 200 : 409);
  });
}
