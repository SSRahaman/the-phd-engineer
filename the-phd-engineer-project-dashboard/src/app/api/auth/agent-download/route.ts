import { readFile } from "node:fs/promises";
import { agentPath, validDownloadTicket } from "@/lib/agentDownload";

export const dynamic = "force-dynamic";

// /api/auth is reachable before sign-in. Authenticate only the short-lived
// download ticket, never accept a file name or path from the request.
export async function GET(req: Request) {
  const headers = new Headers({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  if (!validDownloadTicket(req.headers.get("x-phd-download"))) {
    return new Response("Reload Connect and copy a fresh install command.", { status: 401, headers });
  }
  const file = await readFile(agentPath).catch(() => null);
  if (!file) return new Response("Agent package unavailable.", { status: 503, headers });
  headers.set("Content-Type", "application/gzip");
  headers.set("Content-Disposition", 'attachment; filename="phd-agent.tgz"');
  return new Response(new Uint8Array(file), { headers });
}
