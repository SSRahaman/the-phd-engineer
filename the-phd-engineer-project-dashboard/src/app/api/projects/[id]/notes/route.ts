import { getStore } from "@/lib/store";
import { sanitizeHtml } from "@/lib/sanitize";
import { newPageId } from "@/lib/noteDoc";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** A project's notes. `?app=` scopes them to one app of a Frappe bench (like docs/memory). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  return json(await (await getStore()).listNotes(id, app));
}

/** Write a note. Body: { title, content (markdown/rich text), app? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ title?: string; content?: string; app?: string; format?: string; tags?: string[] }>(req);
  if (!b.title?.trim()) return fail("title is required");
  // >>> `format` is fixed HERE, at creation, and can never be patched later (a doc and a markdown
  // note are different documents — silently converting one into the other would lose structure).
  const format = b.format === "doc" ? "doc" : "md";
  /*
    >>> Only a DOC's body is HTML. A markdown note's `content` is markdown SOURCE, and running it
    through the HTML allowlist silently eats every `<word…>` token in it — `Vec<u8>`, a fenced
    `<section>` sample, an autolink like <https://…> — permanently, behind a success toast. The md
    render path already escapes and sanitizes its own output (lib/markdown.ts), so the source never
    reaches innerHTML raw and there is nothing to defend against here.
  */
  const content = format === "doc" ? sanitizeHtml(b.content || "") : String(b.content || "");
  const note = await (await getStore()).createNote({
    projectId: id, title: b.title.slice(0, 200),
    content: content.slice(0, 200_000),
    appRef: b.app ?? null,
    format,
    doc: format === "doc" ? { tabs: [{ id: "t1", title: "Tab 1", pages: [{ id: newPageId(), html: sanitizeHtml(b.content || "") }] }] } : null,
    tags: Array.isArray(b.tags) ? b.tags.slice(0, 20).map((t) => String(t).slice(0, 40)) : [],
  });
  return json(note, 201);
}
