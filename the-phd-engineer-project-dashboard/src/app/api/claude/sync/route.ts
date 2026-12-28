import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { MAX_UPLOAD_BODY } from "@/lib/auth/policy";
import { applySync, type SyncInput } from "@/lib/claude/sync";

/**
 * Receive the next piece of a Claude Code transcript from a device (see lib/claude/sync.ts).
 *
 *   200 { ok, byteCount, turnCount, projectId, added }
 *   403                             the device, or the session, belongs to someone else
 *   423                             the device is marked offline in Devices
 *   413                             the session has reached MAX_SESSION_BYTES
 *   409 { expectedOffset, busy? }   the piece does not start where the stored copy ends —
 *                                   continue from `expectedOffset` (`busy`: it is being stored
 *                                   by another request right now; stop and try on the next run)
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    // The caller, not a name: a piece is only accepted from its device's own token or from that device's owner.
    const r = await applySync(await readJson<SyncInput>(req, "any", MAX_UPLOAD_BODY), p);
    if (r.ok) return json(r);
    if (r.status === 409) return json({ error: "offset mismatch", expectedOffset: r.expectedOffset, ...(r.busy ? { busy: true } : {}) }, 409);
    return r.code ? json({ error: r.error, code: r.code }, r.status) : fail(r.error, r.status);
  });
}
