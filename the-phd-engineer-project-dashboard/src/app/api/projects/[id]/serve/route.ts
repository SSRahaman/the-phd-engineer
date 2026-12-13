import { getStore } from "@/lib/store";
import { startBench, stopBench, restartBench, freeAndStart, benchState } from "@/lib/benchProcess";
import { benchRoot } from "@/lib/projectPaths";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/*
  Supervise a project's dev server (Frappe `bench start`).
    GET  → current state (running/stopped/exited, pid, recent output)
    POST { action: "start" | "restart" | "stop" }

  >>> RULE: start/restart change the machine and stop kills a process, so they are guarded like
  every mutating call. But this is NOT the fire-and-forget /run runner — a dev server has a
  lifecycle (up until stopped), so it lives in its own supervised registry (lib/benchProcess).
  Start/restart run `bench start` in the process's OWN group so stop can free the port.
*/

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(benchState(id) ?? { status: "idle" });
}

export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  const bench = benchRoot(p);
  if (!bench) return fail("this project has no bench folder");

  const b = await readJson<{ action?: string }>(req);
  switch (b.action) {
    case "start": return json(await startBench(id, bench), 202);
    case "restart": return json(await restartBench(id, bench), 202);
    case "free-start": return json(await freeAndStart(id, bench), 202); // kills whatever holds the ports, then starts
    case "stop": {
      const stopped = stopBench(id);
      return json({ ok: stopped, ...(benchState(id) ?? { status: "idle" }) });
    }
    default: return fail('action must be "start", "free-start", "restart" or "stop"');
  }
}
