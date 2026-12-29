import { fail, json } from "@/lib/api";
import { safeEqual } from "@/lib/auth/crypto";
import { bearerOf } from "@/lib/auth/authenticate";
import { cloudStatus, noteScheduled } from "@/lib/cloudStatus";

/**
 * The deploy script's last step: create the bucket's folders and prove the service can reach
 * its database and its bucket. Answers 200 when nothing failed and 503 when something did, so
 * the script can stop with the reason on screen.
 *
 * >>> Authenticated like the other /api/cron routes: `PHD_CRON_SECRET` as a bearer token. No
 * secret configured means closed, never open. It changes nothing except creating empty folder
 * markers, and it is safe to call any number of times. `?scheduled=1`: the script has just set up
 * the daily call of the clean-up, so the line about it waits for the coming night (`noteScheduled`).
 */
export async function POST(req: Request) {
  const secret = (process.env.PHD_CRON_SECRET || "").trim();
  const given = bearerOf(req.headers.get("authorization"));
  if (!secret || !given || !safeEqual(given, secret)) return fail("unauthorized", 401);
  // The database may be what is wrong. The check says so, and this note is not worth more than its answer.
  if (new URL(req.url).searchParams.get("scheduled") === "1") await noteScheduled().catch(() => {});
  const status = await cloudStatus({ repair: true, req });
  return json(status, status.ok ? 200 : 503);
}
