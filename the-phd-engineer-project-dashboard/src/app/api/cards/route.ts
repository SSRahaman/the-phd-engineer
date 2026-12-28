import { getStore } from "@/lib/store";
import { json, fail, guard, readJson, actorOf, doneBy, laneGone, notText, withBody, tooLong, wrongTags, longApp, longCardText } from "@/lib/api";
import { cardText } from "@/lib/sanitize";
import { tell } from "@/lib/live";
import { backlogLane } from "@/lib/boardLanes";
import { CARD_KINDS, type Card, type CardKind } from "@/lib/store/types";

const PRIORITIES = new Set(["high", "medium", "low"]);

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
  const b = await readJson<{ columnId?: string; boardId?: string; projectId?: string; lane?: string; title?: string; body?: string; tags?: string[]; app?: string; kind?: string | null; priority?: string }>(req);
  const wrong = notText(b, "columnId", "boardId", "projectId", "lane", "title", "body", "app"); if (wrong) return wrong;
  const title = (b.title ?? "").trim();
  if (!title) return fail("title is required");
  // >>> RESTRICTION: card body is rich text from an untrusted caller — HTML is sanitized on store (keeps <img> refs).
  const body = b.body ? cardText(b.body) : null;
  const long = tooLong("The title", title, 300) ?? longCardText("The description", body) ?? wrongTags(b.tags, 20, 60) ?? longApp(b.app?.trim()); if (long) return long;
  if (b.priority && !PRIORITIES.has(b.priority)) return fail("priority must be one of: high, medium, low. Nothing was saved.");
  const store = await getStore();

  let columnId = b.columnId?.trim() || "";
  if (!columnId) {
    const boardId = b.boardId?.trim() || (b.projectId ? (await store.listBoards(b.projectId.trim()))[0]?.id : "");
    if (!boardId) return fail(b.projectId ? "that project has no board" : "say where the card goes: columnId, or projectId (optionally with lane)");
    const lanes = await store.listColumns(boardId);
    if (!lanes.length && !(await store.listBoards()).some((x) => x.id === boardId)) return fail("board not found", 404);
    const want = b.lane?.trim().toLowerCase();
    const lane = want ? lanes.find((c) => c.title.toLowerCase() === want) : backlogLane(lanes);
    if (!lane) return fail(want ? `no lane called "${b.lane}" — lanes are: ${lanes.map((c) => c.title).join(", ")}` : "that board has no lanes");
    columnId = lane.id;
  }

  // >>> The app becomes a PATH segment (`<bench>/apps/<app>`) in the briefing a card hands back,
  // so it is format-checked here exactly like every other route that names an app.
  const app = (b.app ?? "").trim() || null;
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  if (b.kind != null && b.kind !== "" && !CARD_KINDS.includes(b.kind as CardKind)) return fail(`kind must be one of: ${CARD_KINDS.join(", ")}`);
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
