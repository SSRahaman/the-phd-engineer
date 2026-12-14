import { caller, fail } from "@/lib/api";
import { openTranscript } from "@/lib/claude/sync";

/**
 * The transcript exactly as the device sent it (JSONL) — for download, or for `phd` to restore
 * a session on another machine.
 * >>> Served as an attachment with `nosniff`: it is text the model and the tools produced, and
 * a browser must never be invited to render it.
 * >>> Streamed piece by piece with its exact length: a long session is hundreds of MB, and a copy
 * that fails half-way must end as a broken download, never as a shorter file that looks whole.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const t = await openTranscript(id);
  if (!t) return fail("no such session", 404);
  return new Response(t.stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "content-length": String(t.bytes),
      "content-disposition": `attachment; filename="${id.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl"`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
}
