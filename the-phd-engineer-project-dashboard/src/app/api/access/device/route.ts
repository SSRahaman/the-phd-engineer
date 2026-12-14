import { fail, json, person } from "@/lib/api";
import { reserveAttempts, tooMany } from "@/lib/auth/audit";
import { describeDeviceRequest } from "@/lib/auth/oauthServer";

/**
 * Look up a device code typed at /activate: what is asking, and for what.
 * >>> Throttled per person: the code is short enough to read off a terminal, so guessing other
 * people's pending codes must be bounded (10 misses per 15 minutes). The attempt is reserved
 * before the lookup, so a parallel burst gets no more tries than that; a code that is found gives it back.
 */
const WINDOW = 15 * 60;

export async function GET(req: Request) {
  const p = await person(req, "read");
  if (p instanceof Response) return p;
  const hold = await reserveAttempts(WINDOW, [[`devcode:${p.userId ?? "local"}`, 10]]);
  if (!hold.granted) return tooMany(WINDOW);
  const view = await describeDeviceRequest(new URL(req.url).searchParams.get("code") || "");
  if (!view) return fail("That code is not waiting for approval. Check it, or run `phd login` again.", 404);
  await hold.release();
  return json({ request: view });
}
