import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { sanitizeHtml } from "@/lib/sanitize";
import { recordActivity } from "@/lib/activity";

/**
 * Create a card. Body: { columnId, title, body?, tags?, app? }. `body` is rich text (sanitized).
 * `app` is the Frappe bench app the work belongs to ("" / omitted = the bench itself).
 * A same-origin browser call is a person adding their own card (attributed "you"); a keyed
 * caller is Claude ("ai").
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ columnId?: string; title?: string; body?: string; tags?: string[]; app?: string }>(req);
  if (!b.columnId || !b.title) return fail("columnId and title are required");
  // >>> The app becomes a PATH segment (`<bench>/apps/<app>`) in the briefing a card hands back,
  // so it is format-checked here exactly like every other route that resolves an app to a folder.
  const app = (b.app ?? "").trim() || null;
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const tags = Array.isArray(b.tags) ? b.tags.slice(0, 20).map((t) => String(t).slice(0, 60)) : [];
  // >>> RESTRICTION: card body is rich text from an untrusted caller — sanitize on store (keeps <img> refs).
  const body = b.body ? sanitizeHtml(b.body).slice(0, 40000) : null;
  const actor = req.headers.get("authorization") ? "ai" : "you";
  const card = await (await getStore()).createCard({ columnId: b.columnId, title: b.title.slice(0, 300), body, tags, appRef: app, by: actor });
  recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} added a card: ${card.title}`, kind: "board" });
  return json(card, 201);
}
