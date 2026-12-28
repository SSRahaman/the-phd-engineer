import { getStore } from "@/lib/store";
import { json, fail, guard, laneGone, readJson, actorOf, doneBy, notText, withBody, tooLong, wrongTags, longApp, longCardText } from "@/lib/api";
import { cardText } from "@/lib/sanitize";
import { tell } from "@/lib/live";
import { briefingForCard } from "@/lib/briefing";
import { isStaleDoc } from "@/lib/store/rows";
import { CARD_KINDS, type CardKind, type CardPatch } from "@/lib/store/types";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Update a card OR move it (the drag-and-drop primitive).
 * Body for edit: { title?, body?, tags?, kind?, priority?, app?, titleWas?, bodyWas?, tagsWas? } — kind ∈ task|bug|null (untyped);
 * priority ∈ high|medium|low|"" (none);
 * `app` is the Frappe bench app this card's work belongs to ("" or null = the bench itself).
 * `titleWas`, `bodyWas` and `tagsWas` are what the edit started from: 409, and nothing saved, when the card holds something else by now.
 * Body for move: { toColumnId, toPosition, note?, fromColumnId? } — `toPosition` is a place in the lane
 * (0 = top) or "end". `fromColumnId` is the lane the caller saw the card in: 409, and nothing moved, when
 * it is in another one by now. A cross-column move records a history entry carrying `note` (the purpose/remarks) and
 * who moved it. When the card is in that lane already, the note is kept as feedback.
 * An AI caller gets the project's brief back, unless `brief` is false: `phd_move_card` reads the card
 * next, which brings the same brief, and composing it twice cost 55 billed reads a move.
 *
 * >>> `app` means a different thing in each branch, deliberately: EDITING a card sets which app
 * it belongs to; MOVING one only scopes the briefing that comes back — and it now defaults to the
 * card's own app, so a caller that passes nothing gets the right mission anyway.
 */
const PRIORITIES = new Set(["high", "medium", "low"]);
/** An app name that will become a `<bench>/apps/<app>` path segment — same guard as every app route. */
const APP_NAME = /^[a-z][a-z0-9_]*$/i;

export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const b = await readJson<{ title?: string | null; titleWas?: string; body?: string; bodyWas?: string; tags?: string[]; tagsWas?: string[]; kind?: string | null; priority?: string; toColumnId?: string; toPosition?: number | "end"; fromColumnId?: string; note?: string; app?: string; brief?: boolean }>(req);
  const wrong = notText(b, "title", "body", "app", "toColumnId", "note"); if (wrong) return wrong;
  if (b.toColumnId !== undefined) {
    const by = actorOf(req);
    const note = b.note ? cardText(b.note) : null;
    const long = longCardText("The note", note, "The card was not moved."); if (long) return long;
    const card = await store.getCard(id);
    if (!card) return fail("card not found", 404);
    const gone = await laneGone(() => store.moveCard(id, b.toColumnId!, b.toPosition === "end" ? "end" : Number(b.toPosition) || 0, { note, ...doneBy(req), from: b.fromColumnId }));
    if (gone) return gone;
    const where = card.ref ? await store.resolveRef(card.ref).catch(() => null) : null;
    const lane = where?.type === "card" ? where.lane : null;
    tell({
      by, area: "cards", projectId: where?.type === "card" ? where.projectId : null,
      text: `${by === "ai" ? "Claude" : "You"} moved #${card.ref || card.id.slice(0, 8)}${lane ? ` to ${lane}` : ""} — ${card.title}`,
    });
    /*
      >>> The MISSION rides along with picking work up (user directive): a move returns the SOP,
      the connected projects' real paths and §1/§3, so the AI that just claimed this card cannot be
      working without them. Composed live, so it is today's SOP and today's connections.
      Only for an AI caller — the browser already has all of this on screen.
    */
    const briefing = by === "ai" && b.brief !== false ? await briefingForCard(id, b.app ?? null).catch(() => null) : null;
    return json({ ok: true, ...(briefing ? { briefing } : {}) });
  }
  const patch: CardPatch = {};
  if (b.title !== undefined) {
    if (!b.title?.trim()) return fail("title cannot be empty");
    patch.title = b.title;
  }
  if (b.body !== undefined) patch.body = b.body ? cardText(b.body) : null;
  if (b.tags) patch.tags = b.tags;
  const long = tooLong("The title", patch.title, 300) ?? longCardText("The description", patch.body) ?? wrongTags(b.tags, 20, 60) ?? longApp(b.app?.trim()); if (long) return long;
  if (b.kind !== undefined) {
    if (b.kind !== null && b.kind !== "" && !CARD_KINDS.includes(b.kind as CardKind)) return fail(`kind must be one of: ${CARD_KINDS.join(", ")} (or null)`);
    patch.kind = (b.kind || null) as CardKind | null;
  }
  if (b.priority !== undefined) {
    if (b.priority && !PRIORITIES.has(b.priority)) return fail("priority must be one of: high, medium, low (or empty for none). Nothing was saved.");
    patch.priority = b.priority || null;
  }
  if (b.app !== undefined) {
    const app = b.app?.trim() || null;                                 // "" or null clears it — back to the bench itself
    if (app && !APP_NAME.test(app)) return fail("invalid app name", 400);
    patch.appRef = app;
  }
  try {
    const card = await store.updateCard(id, patch, doneBy(req), { title: b.titleWas, body: b.bodyWas, tags: b.tagsWas });
    return card ? json(card) : fail("card not found", 404);
  } catch (e) {
    if (isStaleDoc(e)) return fail("The card has changed. Keep your text and open the latest version.", 409);
    throw e;
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteCard(id, doneBy(req));
  return json({ ok: true });
}

/**
 * One card, WITH its mission — the SOP, connected project paths and §1/§3 for the project the
 * card belongs to, scoped to the CARD'S OWN app when it has one. `?app=` overrides that scope.
 *
 * >>> Fetching a task and moving one both hand back the same briefing, so there is no order of
 * operations in which the AI ends up holding the work without the rules that govern it.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const card = await (await getStore()).getCard(id);
  if (!card) return fail("card not found", 404);
  const app = new URL(req.url).searchParams.get("app");
  const briefing = await briefingForCard(id, app).catch(() => null);
  return json({ ...card, briefing });
}
