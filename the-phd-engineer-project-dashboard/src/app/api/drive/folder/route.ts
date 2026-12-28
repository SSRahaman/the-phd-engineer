import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, readJson, intoFolder, notText, withBody } from "@/lib/api";
import { asSeen, short } from "@/lib/fileName";

const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Create a folder. Body: { parentId?, name, color? }. */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; color?: string }>(req);
  const wrong = notText(b, "name", "parentId", "color"); if (wrong) return wrong;
  const name = short(asSeen(b.name || ""), 120);
  if (!name) return fail("a folder name is required");
  const color = b.color && HEX.test(b.color) ? b.color : null;
  const { by: addedBy, personId } = doneBy(req);
  const store = await getStore(), folder = await intoFolder(() => store.createDriveFolder({ parentId: b.parentId ?? null, name, color, addedBy, personId }));
  return folder instanceof Response ? folder : json(folder, 201);
}
