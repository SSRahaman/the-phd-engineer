import { caller, fail } from "@/lib/api";
import { rawTranscript } from "@/lib/claude/sync";

/**
 * The transcript exactly as the device sent it (JSONL) — for download, or for `phd` to restore
 * a session on another machine.
 * >>> Served as an attachment with `nosniff`: it is text the model and the tools produced, and
 * a browser must never be invited to render it.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const text = await rawTranscript(id);
  if (text === null) return fail("no such session", 404);
  return new Response(text, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "content-disposition": `attachment; filename="${id.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl"`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
}
