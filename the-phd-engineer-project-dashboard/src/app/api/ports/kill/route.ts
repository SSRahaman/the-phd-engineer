import { killPort } from "@/lib/system/ports";
import { json, fail, guard, readJson } from "@/lib/api";

/**
 * Kill the user-hosted process on a port. Body: { port } (a number, or extracted from a
 * `http://127.0.0.1:PORT/…` URL by the caller). Guarded like every other write.
 * >>> RESTRICTION: killPort refuses any port classified `protected` (system/infra), so this
 * endpoint can only ever end a dev server the current user hosts.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ port?: number | string }>(req);
  const port = typeof b.port === "string" ? Number(b.port) : b.port;
  if (!port || !Number.isInteger(port)) return fail("a numeric port is required");
  const res = await killPort(port);
  if (!res.ok) return fail(res.error ?? "could not kill that port", 400);
  return json(res);
}
