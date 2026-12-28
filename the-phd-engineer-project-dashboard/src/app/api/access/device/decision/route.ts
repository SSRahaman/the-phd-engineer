import { BodyError, fail, json, notSwitch, notText, person, readJson, tooLong } from "@/lib/api";
import { publish } from "@/lib/live";
import { reserveAttempts, tooMany, type Reservation } from "@/lib/auth/audit";
import { decideDevice } from "@/lib/auth/oauthServer";
import { usableDeviceTokens } from "@/lib/auth/tokens";

/**
 * Approve or decline a `phd login` request. The CLI's next poll gets its token (or the refusal).
 * Shares the per-person budget of misses with the lookup (api/access/device), reserved before the code is checked.
 *
 * >>> RESTRICTION: per person, at most 20 approvals an hour and 100 working device tokens at once.
 * Each approval becomes a device token that lives a year, and every token is a row that each
 * Access listing reads (`liveTokens` walks them all). Without a bound, one member with a few
 * addresses could approve codes by the thousand. A person approves one per computer they use.
 * The hour's slot is RESERVED before the code is checked, and an approval KEEPS it; a decline, a
 * code that is not waiting and an error give it back. The 409 at 100 keeps it too: it reads all
 * the person's device tokens, so asking again and again must not be free.
 * >>> RULE: only `true` approves and only `false` declines. "true" in quotes declined, and used the code up (#card1797).
 */
const WINDOW = 15 * 60;
const APPROVE_WINDOW = 60 * 60;
const APPROVALS_PER_HOUR = 20;
const MAX_DEVICES = 100;

export async function POST(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const hold = await reserveAttempts(WINDOW, [[`devcode:${p.userId ?? "local"}`, 10]]);
  if (!hold.granted) return tooMany(WINDOW);
  let approval: Reservation | null = null;
  try {
    const body = await readJson<{ user_code?: string; approve?: unknown; name?: string }>(req, { user_code: 1, approve: 1, name: 1 });
    const wrong = notSwitch("approve", body.approve ?? null) ?? notText(body, "user_code", "name") ?? tooLong("The name", body.name?.trim(), 80);
    if (wrong) { await hold.release(); return wrong; }
    const approve = body.approve === true;
    if (approve) {
      approval = await reserveAttempts(APPROVE_WINDOW, [[`devapprove:${p.userId ?? "local"}`, APPROVALS_PER_HOUR]]);
      if (!approval.granted) {
        await hold.release();
        return tooMany(APPROVE_WINDOW, "You have tried to approve too many devices in the last hour");
      }
      if ((await usableDeviceTokens(p.userId)) >= MAX_DEVICES) {
        await hold.release();
        return fail(`You already have ${MAX_DEVICES} devices signed in with phd login. Revoke the ones you no longer use in Access → Devices, then approve this one.`, 409);
      }
    }
    const ok = await decideDevice(body.user_code ?? "", p, approve, body.name);
    if (!ok) {
      await approval?.release(); // nothing was approved; the miss stays counted in `hold`
      return fail("That code is not waiting for approval. Check it, or run `phd login` again.", 404);
    }
    await hold.release();
    publish({ area: "access", action: "create", projectId: null, entityId: null, by: p.name });
    return json({ ok: true, approved: approve });
  } catch (e) {
    await hold.release();
    await approval?.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
