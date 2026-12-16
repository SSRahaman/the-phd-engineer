import { person } from "@/lib/api";
import { hostAnswer } from "@/lib/host/service";

export const dynamic = "force-dynamic";

/**
 * The machine this dashboard is hosted on: load, memory, disk, busiest programs, listening ports
 * and running Claude Code programs (`lib/host/`).
 *
 * >>> RULE: a PERSON with the admin permission, never a token. The answer is a map of the machine
 * (what runs on it, which ports are open). An API key is carried by scripts and by Claude, and
 * a leaked one must not be able to draw that map. `lib/host/service.ts` adds the second rule:
 * nothing is read at all unless sign-in is required on this dashboard.
 *
 * >>> RULE: `no-store`. The dashboard may sit behind a tunnel or a proxy that caches; a reading
 * of the machine must never be kept by one, or handed to the next person who asks.
 */
export async function GET(req: Request) {
  const who = await person(req, "admin");
  if (who instanceof Response) return who;
  return new Response(JSON.stringify(await hostAnswer()), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
