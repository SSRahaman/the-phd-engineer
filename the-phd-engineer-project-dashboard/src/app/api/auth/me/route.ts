import { fail, json } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { authenticateRequest } from "@/lib/auth/authenticate";
import { DEVICE_PAUSED } from "@/lib/auth/policy";
import { localPrincipal } from "@/lib/auth/principal";

/**
 * Who am I, and what may I do? Works for a browser session AND for a token — the CLI calls it
 * to check that the token it holds is still good (`phd status`, `phd doctor`).
 * >>> Under a public prefix, so it authenticates the request itself.
 */
export async function GET(req: Request) {
  const p = authRequired() ? (await authenticateRequest(req))?.principal : localPrincipal();
  if (!p) return fail("unauthorized", 401);
  if (p.paused) return json(DEVICE_PAUSED, 403);
  return json({
    user: p.userId ? { id: p.userId, name: p.kind === "user" ? p.name : null, email: p.email, role: p.role } : null,
    kind: p.kind,
    name: p.name,
    scopes: p.scopes,
    tokenId: p.tokenId,
    deviceId: p.deviceId,
  });
}
