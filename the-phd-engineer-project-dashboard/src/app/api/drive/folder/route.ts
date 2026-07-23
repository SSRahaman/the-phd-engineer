import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Create a folder. Body: { parentId?, name, color? }. */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; color?: string }>(req);
  const name = (b.name || "").trim().slice(0, 120);
  if (!name) return fail("a folder name is required");
  const color = b.color && HEX.test(b.color) ? b.color : null;
  const addedBy = req.headers.get("authorization") ? "ai" : "you";
  return json(await (await getStore()).createDriveFolder({ parentId: b.parentId ?? null, name, color, addedBy }), 201);
}
