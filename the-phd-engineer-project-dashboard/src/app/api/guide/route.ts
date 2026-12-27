import { GUIDE, guideMarkdown, guideWords } from "@/lib/guide";
import { json } from "@/lib/api";

/**
 * The Guide book, for Claude. `?format=md` returns one combined markdown document
 * (handy to read the whole thing); otherwise the structured sections. This is how
 * Claude — in the CLI, Desktop, or Chrome — re-reads how to work here so it never
 * loses the setup/SOP context. Open (read-only).
 */
export function GET(req: Request) {
  const fmt = new URL(req.url).searchParams.get("format");
  if (fmt === "md") return new Response(guideMarkdown(), { headers: { "content-type": "text/markdown; charset=utf-8" } });
  return json({ sections: GUIDE.map((s) => ({ ...s, body: guideWords(s.body) })) });
}
