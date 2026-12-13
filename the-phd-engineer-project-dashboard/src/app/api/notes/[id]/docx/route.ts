import { getStore } from "@/lib/store";
import { noteToDocx } from "@/lib/docx";
import { pageHtml } from "@/lib/noteDoc";
import { fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Download one note as a Word .docx (built in-process — no external service, no upload). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  // There's no getNote(); find it among its project's notes via the trash-free listing path.
  const note = await store.findNote(id);
  if (!note) return fail("note not found", 404);
  const buf = noteToDocx({
    title: note.title,
    content: note.content,
    // >>> Index pages are RESOLVED here, not read from storage — the exported table always shows
    // the tab names, page numbers and headings the document has right now.
    tabs: note.format === "doc" && note.doc?.tabs?.length
      ? note.doc.tabs.map((t) => ({ title: t.title, pages: t.pages.map((p) => pageHtml(note.doc!, p)) }))
      : undefined,
    header: note.header, footer: note.footer, pageNumbers: note.pageNumbers,
  });
  const name = (note.title || "note").replace(/[^\w\s.-]/g, "").trim().slice(0, 80) || "note";
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "content-disposition": `attachment; filename="${name}.docx"`,
    },
  });
}
