import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, readJson, intoFolder, notText, withBody, tooLong } from "@/lib/api";
import { asSeen } from "@/lib/fileName";

const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Create a folder. Body: { parentId?, name, color? }. */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; color?: string }>(req, { parentId: 1, name: 1, color: 1 });
  const wrong = notText(b, "name", "parentId", "color"); if (wrong) return wrong;
  const name = asSeen(b.name || ""), long = tooLong("The name", name, 160); if (long) return long;      // the same number for every name in the Drive
  if (!name) return fail("The name is empty. Nothing was saved.");
  const color = b.color || null;
  if (color && !HEX.test(color)) return fail("color must be written like #2f6fed. Nothing was saved.");
  const { by: addedBy, personId } = doneBy(req);
  const store = await getStore(), folder = await intoFolder(() => store.createDriveFolder({ parentId: b.parentId ?? null, name, color, addedBy, personId }));
  return folder instanceof Response ? folder : json(folder, 201);
}
