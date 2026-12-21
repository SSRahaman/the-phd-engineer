import { caller, fail } from "@/lib/api";
import { getDevice } from "@/lib/devices";
import { githubStatuses } from "@/lib/githubHealth";
import { deadline } from "@/lib/githubStatus";

// A paired owner device can ask for upcoming dates only. Vault records, token tails,
// account names and the manual check remain available only at the dashboard.
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  if (p.kind !== "token" || !p.deviceId || !p.tokenId || !p.userId || p.role !== "owner")
    return fail("An owner's connected device is required.", 403);
  const device = await getDevice(p.deviceId);
  if (!device || device.offline || device.userId !== p.userId || device.tokenId !== p.tokenId)
    return fail("Device unavailable.", 403);
  const statuses = await githubStatuses();
  const now = Date.now();
  const upcoming = statuses.flatMap(s => s.expiresAt && deadline(s, now).due ? [s.expiresAt] : []).sort();
  return Response.json({ upcoming }, { headers: { "Cache-Control": "private, no-store" } });
}
