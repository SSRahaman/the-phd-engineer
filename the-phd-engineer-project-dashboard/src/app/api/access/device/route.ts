import { fail, json, person } from "@/lib/api";
import { attempts, countAttempt, tooMany } from "@/lib/auth/audit";
import { describeDeviceRequest } from "@/lib/auth/oauthServer";

/**
 * Look up a device code typed at /activate: what is asking, and for what.
 * >>> Throttled per person: the code is short enough to read off a terminal, so guessing other
 * people's pending codes must be bounded (10 misses per 15 minutes).
 */
const WINDOW = 15 * 60;

export async function GET(req: Request) {
  const p = await person(req, "read");
  if (p instanceof Response) return p;
  const key = `devcode:${p.userId ?? "local"}`;
  if ((await attempts(key, WINDOW)) >= 10) return tooMany(WINDOW);
  const view = await describeDeviceRequest(new URL(req.url).searchParams.get("code") || "");
  if (!view) { await countAttempt(key, WINDOW); return fail("That code is not waiting for approval. Check it, or run `phd login` again.", 404); }
  return json({ request: view });
}
