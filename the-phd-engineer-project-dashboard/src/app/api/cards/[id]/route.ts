import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { sanitizeHtml } from "@/lib/sanitize";
import { recordActivity } from "@/lib/activity";
import { briefingForCard } from "@/lib/briefing";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Update a card OR move it (the drag-and-drop primitive).
 * Body for edit: { title?, body?, tags?, priority?, app? } — priority ∈ high|medium|low|"" (none);
 * `app` is the Frappe bench app this card's work belongs to ("" = the bench itself).
 * Body for move: { toColumnId, toPosition, note? } — a cross-column move records
 * a history entry carrying `note` (the purpose/remarks) and who moved it.
 *
 * >>> `app` means a different thing in each branch, deliberately: EDITING a card sets which app
 * it belongs to; MOVING one only scopes the briefing that comes back — and it now defaults to the
 * card's own app, so a caller that passes nothing gets the right mission anyway.
 */
const PRIORITIES = new Set(["high", "medium", "low"]);
/** An app name that will become a `<bench>/apps/<app>` path segment — same guard as every app route. */
const APP_NAME = /^[a-z][a-z0-9_]*$/i;

export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const b = await readJson<{ title?: string; body?: string; tags?: string[]; priority?: string; toColumnId?: string; toPosition?: number; note?: string; app?: string }>(req);
  if (b.toColumnId !== undefined) {
    const by = req.headers.get("authorization") ? "ai" : "you";
    const note = b.note ? sanitizeHtml(b.note).slice(0, 40000) : null;
    const card = await store.getCard(id);
    await store.moveCard(id, b.toColumnId, Number(b.toPosition) || 0, { note, by });
    if (card) recordActivity({ actor: by, action: `${by === "ai" ? "Claude" : "You"} moved #${card.ref || card.id.slice(0, 8)} — ${card.title}`, kind: "board" });
    /*
      >>> The MISSION rides along with picking work up (user directive): a move returns the SOP,
      the connected projects' real paths and §1/§3, so the AI that just claimed this card cannot be
      working without them. Composed live, so it is today's SOP and today's connections.
      Only for an AI caller — the browser already has all of this on screen.
    */
    const briefing = by === "ai" ? await briefingForCard(id, b.app ?? null).catch(() => null) : null;
    return json({ ok: true, ...(briefing ? { briefing } : {}) });
  }
  const patch: { title?: string; body?: string | null; tags?: string[]; priority?: string | null; appRef?: string | null } = {};
  if (b.title !== undefined) patch.title = b.title.slice(0, 300);
  if (b.body !== undefined) patch.body = b.body ? sanitizeHtml(b.body).slice(0, 40000) : null;
  if (Array.isArray(b.tags)) patch.tags = b.tags.slice(0, 20).map((t) => String(t).slice(0, 60));
  if (b.priority !== undefined) patch.priority = PRIORITIES.has(b.priority) ? b.priority : null; // anything else clears it
  if (b.app !== undefined) {
    const app = b.app.trim() || null;                                  // "" clears it — back to the bench itself
    if (app && !APP_NAME.test(app)) return fail("invalid app name", 400);
    patch.appRef = app;
  }
  const editedBy = req.headers.get("authorization") ? "ai" : "you";
  const card = await store.updateCard(id, patch, editedBy);
  return card ? json(card) : fail("card not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteCard(id);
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
