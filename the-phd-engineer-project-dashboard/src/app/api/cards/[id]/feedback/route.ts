import { getStore } from "@/lib/store";
import { tell } from "@/lib/live";
import { json, fail, guard, laneGone, readJson, doneBy, notSwitch, notText, withBody, longCardText } from "@/lib/api";
import { cardText } from "@/lib/sanitize";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Leave UAT feedback on a card — and optionally request rework.
 *
 * >>> RULE (human carve-out): the board is otherwise AI-only, but a person may
 * act on the UAT lane. Body: { note (rich-text HTML), rework?, toColumnId? }.
 * `rework` + `toColumnId` moves the card back instead, with the note as the reason of the move:
 * one entry in the history, so Claude is told it once. Fires an activity so the owner's/AI's ring twinkles.
 */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const b = await readJson<{ note?: string; rework?: boolean; toColumnId?: string }>(req, { note: 1, rework: 1, toColumnId: 1 });
  const wrong = notText(b, "note", "toColumnId") ?? notSwitch("rework", b.rework); if (wrong) return wrong;
  const note = b.note ? cardText(b.note) : "";
  if (!note.trim()) return fail("note is required");
  const long = longCardText("The feedback", note); if (long) return long;
  const who = doneBy(req);

  if (b.rework && !b.toColumnId) return fail("toColumnId is required to request rework");
  if (b.toColumnId && !b.rework) return fail("toColumnId goes with rework. Nothing was saved.");
  // The panel empties its field on success, so an answer that nothing was stored must not be one.
  const feedback = b.rework ? undefined : await store.addCardFeedback({ cardId: id, note, ...who });
  if (feedback === null) return fail("card not found", 404);
  const gone = b.rework && await laneGone(() => store.moveCard(id, b.toColumnId!, 0, { note, ...who }));
  if (gone) return gone;
  tell({ by: who.by, text: b.rework ? "requested rework on a UAT card" : "left UAT feedback on a card", area: "cards" });
  return json({ ok: true, feedback }, 201);
}
