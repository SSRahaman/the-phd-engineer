import { getStore } from "@/lib/store";
import { newPageId } from "@/lib/noteDoc";
import { noteFields, type NoteBody } from "@/lib/noteFields";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** A project's notes. `?app=` scopes them to one app of a Frappe bench (like docs/memory). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  return json(await (await getStore()).listNotes(id, app));
}

/**
 * Write a note. Body: { title, content?, format?, tags?, app?, doc?, header?, footer?, pageNumbers? }.
 * A document comes with its tabs and pages (`doc`). Without them it gets one page, which holds `content`.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<NoteBody & { app?: string; format?: string }>(req);
  if (!b.title?.trim()) return fail("title is required");
  // >>> `format` is fixed HERE, at creation, and can never be patched later (a doc and a markdown
  // note are different documents — silently converting one into the other would lose structure).
  const format = b.format === "doc" ? "doc" : "md";
  const { title = "", content = "", doc, header, footer, pageNumbers, tags = [] } = noteFields(b, format);
  const note = await (await getStore()).createNote({
    projectId: id, appRef: b.app ?? null, format, title, content, tags, header, footer, pageNumbers,
    doc: format === "doc" ? doc ?? { tabs: [{ id: "t1", title: "Tab 1", pages: [{ id: newPageId(), html: content }] }] } : null,
  });
  return json(note, 201);
}
