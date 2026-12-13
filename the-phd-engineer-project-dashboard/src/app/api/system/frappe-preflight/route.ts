import { preflight, buildPlan, LATEST_STABLE, type BootstrapOpts } from "@/lib/frappeBootstrap";
import { json, fail, guard, readJson } from "@/lib/api";

/**
 * Frappe bootstrap — the READ-ONLY / preview half (safe, no install).
 *   GET  → `preflight`: which prerequisites (MariaDB, Redis, node, …) are already installed,
 *          with plain-language install hints for the missing ones + which need a password.
 *   POST → `{ plan }`: the exact ordered setup steps for the chosen options (a dry-run preview
 *          the layman can read before committing). Runs nothing.
 * The actual (destructive) install runs elsewhere, behind an explicit confirmation.
 */
export async function GET() {
  return json({ ...(await preflight()), latestStable: LATEST_STABLE });
}

export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<BootstrapOpts>(req);
  if (!b?.benchDir?.trim()) return fail("benchDir is required");
  return json({ plan: buildPlan(b), latestStable: LATEST_STABLE });
}
