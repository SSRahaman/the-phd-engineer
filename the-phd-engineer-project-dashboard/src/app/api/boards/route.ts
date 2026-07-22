import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

/** List boards (optionally ?projectId=). */
export async function GET(req: Request) {
  const store = await getStore();
  const projectId = new URL(req.url).searchParams.get("projectId") || undefined;
  return json(await store.listBoards(projectId));
}

/** Create a board (seeded with To do / In progress / Done). Body: { title, projectId? }. */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const body = await readJson<{ title?: string; projectId?: string }>(req);
  if (!body.title) return fail("title is required");
  const board = await (await getStore()).createBoard({ title: body.title.slice(0, 200), projectId: body.projectId ?? null });
  return json(board, 201);
}
