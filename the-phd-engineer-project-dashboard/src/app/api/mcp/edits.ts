import "server-only";
import { createHash } from "node:crypto";
import { getStore } from "@/lib/store";
import { ToolError, need, opt, optText, short, whole } from "@/lib/mcp/rpc";
import { doneLane } from "@/lib/boardLanes";
import { fmtRelative } from "@/lib/fmt";
import { cardText } from "@/lib/sanitize";
import type { BoardColumn, Card } from "@/lib/store/types";
import { PATCH as patchCard } from "@/app/api/cards/[id]/route";
import { POST as cardFeedback } from "@/app/api/cards/[id]/feedback/route";
import type { Call } from "./tools";

/**
 * Moves and edits that name what they started from (#card1409).
 *
 * >>> WHY: a call can arrive late, and Claude can hold an old text. A move that came a second time pulled a
 * finished card back to Testing. A description Claude had begun from an older text replaced what a person had
 * just written. Claude was told that both had worked, and nobody was told what was lost.
 *
 * >>> RULE: looking here is not enough, because someone can write between this look and the write. The route
 * compares once more as it writes (`fromColumnId`, `bodyWas`, `textWas`). Its 409 means: look again.
 */
const LOOKS = 5;
/** The largest place in a lane that the route takes. Whoever names a larger one means the end. */
const MAX_PLACE = 100_000;
const isStale = (e: unknown): boolean => e instanceof ToolError && e.status === 409;

/* ── moves ────────────────────────────────────────────────────────────────────────────── */

/**
 * A card as it is now, and the lanes of its board in order. No lanes: it is on no board, and the route says
 * what is wrong with that.
 * >>> RULE: read the lanes, never the board. This runs on every move Claude makes, and with the
 * cards each one cost 4,000 billed reads on a large board (#card1354).
 * >>> RULE: a failed read stops the move. It used to pass the title on as if it were an id.
 */
async function onItsBoard(id: string): Promise<{ card: Card; lanes: BoardColumn[] }> {
  const store = await getStore();
  const card = await store.getCard(id);
  if (!card) throw new ToolError("card not found");
  const where = card.ref ? await store.resolveRef(card.ref) : null;
  return where?.type === "card" && where.boardId ? { card: where.entity, lanes: await store.listColumns(where.boardId) } : { card, lanes: [] };
}

/** Do these words name this lane: its title ("Working on it") or its column id? */
const isLane = (lane: BoardColumn, words: string): boolean => lane.id === words || lane.title.trim().toLowerCase() === words.trim().toLowerCase();

/** Why a card stays where it is: the lane it is in, and who moved it last. The history is read only here. */
async function staysThere(card: Card, here: BoardColumn | undefined, from: string | undefined): Promise<ToolError> {
  const last = (await (await getStore()).listCardMoves(card.id)).find((m) => m.kind === "move");
  return new ToolError([
    `Nothing was moved. #${card.ref} is in ${here ? `"${here.title}"` : "another lane"}${from === undefined ? "" : `, not in "${short(from)}"`}.`,
    last && `${last.by === "ai" ? "Claude" : "A person"} moved it from "${last.fromCol}" to "${last.toCol}" ${fmtRelative(last.createdAt)}.`,
    from === undefined && "A call takes a card out of the last lane only when it names that lane in `from`.",
  ].filter(Boolean).join(" "));
}

/**
 * Moves a card out of the lane Claude saw it in, `from`.
 * - It is in another lane by now: it stays there, and the answer says where that is and who moved it.
 * - It is in the new lane already, because the call came twice or a person moved it: that is no fault. The
 *   note is kept once, and the order of the lane stays as it is.
 * - Without `from`, as an older client calls: it moves as before, but never out of the last lane.
 */
export async function moveCard(call: Call, id: string, args: Record<string, unknown>): Promise<void> {
  const lane = need(args, "lane"), from = opt(args, "from"), said = optText(args, "note"), place = whole(args, "position") ?? 0;
  for (let look = 1; ; look++) {
    const { card, lanes } = await onItsBoard(id);
    const here = lanes.find((l) => l.id === card.columnId);
    const to = lanes.find((l) => l.id === lane) ?? lanes.find((l) => isLane(l, lane));
    if (lanes.length && !to) throw new ToolError(`No lane "${short(lane)}" on that board. Lanes are: ${lanes.map((l) => l.title).join(", ")}.`);
    const elsewhere = from !== undefined && lanes.length > 0 && !(here && isLane(here, from));
    let note = said;
    if (to && to === here) {
      if (said && (await (await getStore()).listCardMoves(id)).some((m) => m.note === cardText(said))) note = undefined;
      if (elsewhere || args.position == null) {
        if (note) await call(cardFeedback, "POST", `/api/cards/${id}/feedback`, { params: { id }, body: { note } });
        return;
      }
    } else if (elsewhere || (from === undefined && here && here === doneLane(lanes))) throw await staysThere(card, here, from);
    try {
      await call(patchCard, "PATCH", `/api/cards/${id}`, {
        params: { id }, body: { toColumnId: to?.id ?? lane, fromColumnId: card.columnId, toPosition: place > MAX_PLACE ? "end" : place, note, brief: false },
      });
      return;
    } catch (e) { if (!isStale(e) || look === LOOKS) throw e; }
  }
}

/* ── texts ────────────────────────────────────────────────────────────────────────────── */

/** Which text this is, in twelve characters. It comes with every text that Claude can replace. */
export const textVersion = (text: string | null): string => createHash("sha256").update(text ?? "").digest("hex").slice(0, 12);

/** One text that Claude replaces as a whole: a card's description, an SOP step, a cheatsheet. */
export interface TextEdit<T> {
  /** what it is, as a sentence begins with it: "The description" */
  what: string;
  /** the argument that names the version Claude read, and what the call gave for it */
  field: string;
  version: string | undefined;
  /** the new text, as it will be stored */
  next: string;
  /** Nobody has written what this call replaces. Left out: the present text is empty. */
  free?: boolean;
  present(): Promise<string>;
  /** hands `was` to the route, which compares it once more */
  save(was: string): Promise<T>;
}

/**
 * Saves the new text when it began with the present one. If not, nothing is saved, and the answer brings the present text.
 * An empty place asks for no version, because nothing can be lost there. One that a person has emptied since Claude read it is said back.
 */
export async function replaceText<T>(edit: TextEdit<T>): Promise<T> {
  for (let look = 1; ; look++) {
    const text = await edit.present(), version = textVersion(text);
    const free = !edit.version && (edit.free ?? !text);
    // The new text can be there already, when the call came twice. That is no fault.
    if (edit.version !== version && text !== edit.next && !free) {
      const why = edit.version ? `${edit.what} is another one by now.` : `Say in \`${edit.field}\` which text you began with.`;
      throw new ToolError(`Nothing was saved. ${why} The present text is below, ${edit.field} "${version}". Put your change into it and send the call again with that version.\n\n${text || "(empty)"}`);
    }
    try { return await edit.save(text); } catch (e) { if (!isStale(e) || look === LOOKS) throw e; }
  }
}
