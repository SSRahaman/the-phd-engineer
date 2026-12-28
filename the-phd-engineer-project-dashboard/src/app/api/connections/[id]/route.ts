import { getStore } from "@/lib/store";
import { isStaleDoc } from "@/lib/store/rows";
import { cleanText } from "@/lib/sanitize";
import { doneBy, json, fail, guard, readJson, notSwitch, notText, withBody, tooLong, wrongWas } from "@/lib/api";
import { MAX_APP_NOTE } from "@/lib/connections";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Edit what a connection IS (role) or what the two share (note). Body: subset of { role, note, was }.
 * `was` holds the words the edit started from: 409, and nothing saved, when one is another by now (#card1673).
 * `inbound`, as the list says it of the row: the edit is made on the page of the connected project, and the role is the app's.
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ role?: unknown; note?: unknown; inbound?: unknown; was?: { role?: string | null; note?: string | null } | null }>(req, { role: 1, note: 1, inbound: 1, was: 1 });
  const wrong = notText(b, "role", "note") ?? wrongWas(b.was, "role", "note") ?? notSwitch("inbound", b.inbound); if (wrong) return wrong;
  const note = cleanText(b.note);
  const role = cleanText(b.role).trim(), long = tooLong("The note", note, MAX_APP_NOTE) ?? tooLong("The role", role, 200); if (long) return long;
  try {
    const c = await (await getStore()).updateAppConnection(id, {
      ...(b.role !== undefined ? { role: role || null } : {}),
      ...(b.note !== undefined ? { note: note.trim() ? note : null } : {}),
    }, {
      ...(b.was?.role != null ? { role: b.was.role } : {}),
      ...(b.was?.note != null ? { note: b.was.note } : {}),
    }, b.inbound === true);
    return c ? json(c) : fail("connection not found", 404);
  } catch (e) {
    if (isStaleDoc(e)) return fail("This connection has changed. Keep your text and open the latest version.", 409);
    throw e;
  }
}

/** Disconnect — it goes to the BIN, restorable like everything else. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteAppConnection(id, doneBy(req)))) return fail("There is no such connection. Nothing was deleted.", 404);
  return json({ ok: true, binned: true });
}
