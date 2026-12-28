import { publicOrigin } from "@/lib/runtime";
import { countAttempt, retryAfter } from "@/lib/auth/audit";
import { clientIp, throttleAddress } from "@/lib/auth/http";
import { oauthJson, preflight, readParams } from "@/lib/auth/oauthHttp";
import { startDeviceFlow } from "@/lib/auth/oauthServer";

/** `phd login` starts here (RFC 8628): returns the code to show and the address to open. */
const WINDOW = 3600;

export const OPTIONS = preflight;

export async function POST(req: Request) {
  const ip = clientIp(req);
  const key = `devflow:${throttleAddress(ip)}`; // an IPv6 caller is counted by its /64
  // Counted first, then compared: the increment is atomic, so a parallel burst cannot all pass a read-only check.
  if ((await countAttempt(key, WINDOW)) > 30) return oauthJson({ error: "slow_down", error_description: "too many sign-in attempts from this address" }, 429, { "retry-after": String(retryAfter(WINDOW)) });
  const p = await readParams(req);
  if (!p) return oauthJson({ error: "invalid_request", error_description: "The request cannot be read. Nothing was done." }, 400);
  const begun = await startDeviceFlow({ clientName: p.client_name, scope: p.scope, origin: publicOrigin(req), ip });
  return oauthJson(begun, begun.error ? 400 : 200);
}
