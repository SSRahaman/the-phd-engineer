import { getStore } from "@/lib/store";
import { listBenchApps, setAppRemote, benchCliVersion } from "@/lib/benchApps";
import { scanBench } from "@/lib/frappeScan";
import { benchRoot } from "@/lib/projectPaths";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Bench-wide app git management (the "update your apps" view — modelled on Frappe Cloud).
 *   GET            → { bench, apps: [...] }  (fast, local — no fetch)
 *   GET ?check=1   → same, but each remote is fetched so `behind` + `changelog` are real (slower)
 *   POST { action: "set-remote", app, url } → assign an app's origin remote
 * (Updating apps — one, several, or all — is the NATIVE `bench update [--apps …]`, run through the
 *  gated /run + RunJob so it previews the exact command first and does the whole pull+build+migrate.)
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  const bench = benchRoot(p);
  if (!bench) return json({ bench: null, apps: [], sites: [] });
  const check = new URL(req.url).searchParams.get("check") === "1";
  // The bench-CLI version check runs `bench --version` + a PyPI lookup — a bit slow, so only on an
  // explicit "Check for updates", not on every tab load.
  const [apps, scan, benchCli] = await Promise.all([
    listBenchApps(bench, { check }),
    scanBench(bench).catch(() => null),
    check ? benchCliVersion(bench).catch(() => null) : Promise.resolve(null),
  ]);
  return json({ bench, apps, sites: scan?.sites ?? [], benchCli });
}

export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  const bench = benchRoot(p);
  if (!bench) return fail("this project has no bench folder");

  const b = await readJson<{ action?: string; app?: string; url?: string }>(req);
  switch (b.action) {
    case "set-remote":
      if (!b.app || !b.url) return fail("app and url are required");
      return json(await setAppRemote(bench, b.app, b.url));
    default:
      return fail('action must be "set-remote" (updates run via bench update on /run)');
  }
}
