import { fail, json } from "@/lib/api";
import { safeEqual } from "@/lib/auth/crypto";
import { bearerOf } from "@/lib/auth/authenticate";
import { runHousekeeping } from "@/lib/files";

/**
 * The daily tidy-up, called by Cloud Scheduler (the deploy creates the job).
 *
 * >>> Under a public prefix (a scheduler has no session), so it authenticates ITSELF: the caller
 * must present `PHD_CRON_SECRET` as a bearer token. With no secret configured the route is
 * closed — never open. It takes no parameters and only ever removes what the retention settings
 * already say may be removed.
 */
export async function POST(req: Request) {
  const secret = (process.env.PHD_CRON_SECRET || "").trim();
  const given = bearerOf(req.headers.get("authorization"));
  if (!secret || !given || !safeEqual(given, secret)) return fail("unauthorized", 401);
  return json({ ok: true, ...(await runHousekeeping()) });
}
