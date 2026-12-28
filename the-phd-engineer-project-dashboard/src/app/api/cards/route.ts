import { wrongApp } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { json, fail, guard, readJson, actorOf, doneBy, laneGone, notText, withBody, tooLong, wrongTags, longCardText, notOneOf } from "@/lib/api";
import { cardText } from "@/lib/sanitize";
import { tell } from "@/lib/live";
import { backlogLane } from "@/lib/boardLanes";
import { CARD_KINDS, CARD_PRIORITIES, type Card, type CardKind } from "@/lib/store/types";

/**
 * Create a card — the ONE way work is filed (there is no separate task or bug list).
 *
 * Body: `{ title, body?, kind?, tags?, priority?, app? }` plus WHERE it goes, either
 *   · `columnId` — an exact lane, or
 *   · `projectId` (or `boardId`) and optionally `lane` (a lane title) — the project's board;
 *     no `lane` means the backlog.
 * `kind` is "task" | "bug" (omit for an untyped card). `body` is rich text (sanitized).
 * `app` is the Frappe bench app the work belongs to ("" / omitted = the project itself).
 *
 * >>> WHY the second form: a caller filing a bug knows the PROJECT, not a lane id. Making it
 * fetch the board first to copy an id out of it is a round trip that only ever goes wrong.
 */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ columnId?: string; boardId?: string; projectId?: string; lane?: string; title?: string; body?: string; tags?: string[]; app?: string; kind?: string | null; priority?: string }>(req, { columnId: 1, boardId: 1, projectId: 1, lane: 1, title: 1, body: 1, tags: 1, app: 1, kind: 1, priority: 1 });
  const wrong = notText(b, "columnId", "boardId", "projectId", "lane", "title", "body", "app"); if (wrong) return wrong;
  const title = (b.title ?? "").trim();
  if (!title) return fail("title is required");
  // >>> RESTRICTION: card body is rich text from an untrusted caller — HTML is sanitized on store (keeps <img> refs).
  const body = b.body ? cardText(b.body) : null;
  const long = tooLong("The title", title, 300) ?? longCardText("The description", body) ?? wrongTags(b.tags, 20, 60)
    ?? notOneOf("kind", b.kind, CARD_KINDS, true) ?? notOneOf("priority", b.priority, CARD_PRIORITIES, true); if (long) return long;
  const store = await getStore();

  let columnId = b.columnId?.trim() || "", projectId = b.projectId?.trim() || null;
  const askedBoard = b.boardId?.trim() || "", app = (b.app ?? "").trim() || null;
  // >>> RULE: every place that was named holds, or the card is refused (#card1797). One in the lane Done stood in To do, one for a project on the board of another.
  if (columnId) {
    if (b.lane?.trim()) return fail("Send columnId or lane, and not both. Nothing was saved.");
    const at = projectId || askedBoard || app ? await store.laneAt(columnId) : null;      // null also when the lane is gone: `laneGone` says so
    if (at && askedBoard && at.boardId !== askedBoard) return fail("That lane is not on this board. Nothing was saved.");
    if (at && projectId && at.projectId !== projectId) return fail("That lane is not in this project. Nothing was saved.");
    projectId = at ? at.projectId : projectId;
  } else {
    if (!projectId && !askedBoard) return fail("Say where the card goes: columnId, or projectId (with the title of a lane, if you want another one than the first). Nothing was saved.");
    const boards = projectId ? await store.listBoards(projectId) : null, boardId = askedBoard || boards?.[0]?.id;
    if (!boardId) return fail("That project has no board. Nothing was saved.");
    if (boards && !boards.some((x) => x.id === boardId)) return fail("That board is not in this project. Nothing was saved.");
    const board = boards ? { projectId, columns: await store.listColumns(boardId) } : await store.getBoardInfo(boardId, () => []);      // without a card
    if (!board) return fail("There is no such board. Nothing was saved.", 404);
    projectId = board.projectId;
    const lanes = board.columns, want = b.lane?.trim().toLowerCase();
    const lane = want ? lanes.find((c) => c.title.trim().toLowerCase() === want) : backlogLane(lanes);
    if (!lane) return fail(`${want ? `That board has no lane with this title. Its lanes are: ${lanes.map((c) => c.title).join(", ")}` : "That board has no lanes"}. Nothing was saved.`);
    columnId = lane.id;
  }

  // >>> The app becomes a PATH segment (`<bench>/apps/<app>`) in the briefing a card hands back,
  // so it is format-checked here exactly like every other route that names an app.
  const strange = await wrongApp(projectId, app); if (strange) return strange;
  const kind = (b.kind || null) as CardKind | null;
  const actor = actorOf(req);
  let card!: Card;
  const gone = await laneGone(async () => card = await store.createCard({
    columnId, title, body, tags: b.tags ?? [], appRef: app, kind, priority: b.priority || null, ...doneBy(req),
  }));
  if (gone) return gone;
  const where = card.ref ? await store.resolveRef(card.ref).catch(() => null) : null;
  tell({
    by: actor, area: "cards", projectId: where?.type === "card" ? where.projectId : null,
    text: `${actor === "ai" ? "Claude" : "You"} added ${kind === "bug" ? "a bug" : kind === "task" ? "a task" : "a card"}: ${card.title}`,
  });
  return json(card, 201);
}
