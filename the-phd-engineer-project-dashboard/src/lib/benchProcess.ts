import "server-only";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const run = promisify(execFile);

/*
  A SUPERVISED long-running dev server per project — the thing the fire-and-forget commandJob
  can't do. `bench start` runs honcho in the FOREGROUND, so to stop or restart it later we must
  keep a handle. This is a tiny module-level registry: one running process per project.

  >>> WHY a process GROUP kill, not process.kill(pid): honcho spawns children (web, socketio,
  redis, workers…). Killing only the parent orphans them and the port stays held. We start the
  child with `detached: true` (its own process group) and signal the whole group with -pid.

  >>> WHY the PORT PREFLIGHT (#bug72): if a bench is ALREADY running (its redis/web holding the
  ports), a second `bench start` just crashes into it — honcho prints "Address already in use"
  and tears everything down. startBench only knows the processes IT spawned, so it can't see the
  other bench. So before spawning we check the bench's own ports; if any are held we DON'T start,
  we report the conflict, and offer `freeBenchPorts` (kill the holders) as an explicit fix.
*/

export interface PortHolder { port: number; pids: number[] }
export interface BenchProc {
  projectId: string;
  pid: number;
  status: "running" | "stopped" | "exited" | "conflict";
  startedAt: string;
  exitCode?: number | null;
  /** When status === "conflict": the bench ports already in use, and by whom. */
  conflicts?: PortHolder[];
  /** When status === "conflict": a copy-paste terminal command that frees those ports, so the
   *  user can do it themselves instead of (or as well as) pressing "Free the ports & start". */
  freeCommand?: string;
  message?: string;
  lines: string[];
}

/** The exact terminal command that frees these ports — mirrors what freeBenchPorts does (a
 *  SIGTERM to whatever holds them). `-9` is the escalation if a holder ignores it. */
function freeCommandFor(ports: number[]): string {
  const filters = ports.map((p) => `-iTCP:${p}`).join(" ");
  return `lsof -nP ${filters} -sTCP:LISTEN -t | xargs kill`;
}

const MAX_LINES = 400;
const procs = new Map<string, { child?: ChildProcess; info: BenchProc }>();

const push = (info: BenchProc, line: string) => {
  info.lines.push(line);
  if (info.lines.length > MAX_LINES) info.lines.splice(0, info.lines.length - MAX_LINES);
};

/*
  The bench's own ports — read from its config, Frappe defaults as fallback.
  >>> RESTRICTION: only the two REDIS ports count as the conflict signal, and only they may be
  freed. They are distinctive to a Frappe bench (13000/11000) and are exactly what honcho aborts
  on. The web (8000) and socketio (9000) ports are commonly used by OTHER things — the dashboard's
  own MinIO sits on 9000 — so treating those as "a bench" would false-positive, and freeing them
  could kill an unrelated process (e.g. MinIO, breaking this very app). Redis-only keeps it safe.
*/
async function benchPorts(bench: string): Promise<number[]> {
  const d = { cache: 13000, queue: 11000 };
  let cfg: Record<string, unknown> = {};
  try { cfg = JSON.parse(await readFile(join(bench, "sites", "common_site_config.json"), "utf8")); } catch { /* defaults */ }
  const num = (v: unknown, dflt: number) => {
    if (typeof v === "number") return v;
    if (typeof v === "string") { const m = v.match(/(\d+)\s*$/); if (m) return Number(m[1]); }
    return dflt;
  };
  return [num(cfg.redis_cache, d.cache), num(cfg.redis_queue, d.queue)];
}

/** pids listening on a TCP port (via lsof). Empty if the port is free or lsof is unavailable. */
async function pidsOnPort(port: number): Promise<number[]> {
  try {
    const { stdout } = await run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { timeout: 5000 });
    return [...new Set(stdout.split("\n").map((l) => Number(l.trim())).filter((n) => n > 0))];
  } catch { return []; }
}

/** Which of the bench's ports are already held, and by whom. */
export async function benchConflicts(bench: string): Promise<PortHolder[]> {
  const held: PortHolder[] = [];
  for (const p of await benchPorts(bench)) {
    const pids = await pidsOnPort(p);
    if (pids.length) held.push({ port: p, pids });
  }
  return held;
}

/** The current state for a project (safe to serialise — no child handle). */
export function benchState(projectId: string): BenchProc | null {
  return procs.get(projectId)?.info ?? null;
}

/**
 * Start `bench start` in `bench`, supervised — UNLESS a bench is already running there.
 * On a port conflict it returns a `status:"conflict"` state and spawns nothing.
 */
export async function startBench(projectId: string, bench: string): Promise<BenchProc> {
  const existing = procs.get(projectId);
  if (existing && existing.info.status === "running") return existing.info;

  const conflicts = await benchConflicts(bench);
  if (conflicts.length > 0) {
    const info: BenchProc = {
      projectId, pid: -1, status: "conflict", startedAt: new Date().toISOString(),
      conflicts,
      freeCommand: freeCommandFor(conflicts.map((c) => c.port)),
      message: `A bench already seems to be running here — ${conflicts.map((c) => `port ${c.port}`).join(", ")} in use. Free the ports to start a fresh one, or that bench is already up.`,
      lines: [`Not started: ${conflicts.map((c) => `port ${c.port} (pid ${c.pids.join(",")})`).join(", ")} already in use.`],
    };
    procs.set(projectId, { info });
    return info;
  }

  const child = spawn("bench", ["start"], { cwd: bench, shell: false, detached: true, env: { ...process.env } });
  const info: BenchProc = { projectId, pid: child.pid ?? -1, status: "running", startedAt: new Date().toISOString(), lines: [] };
  const onData = (b: Buffer) => { for (const l of b.toString().split("\n")) if (l.trim()) push(info, l); };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);
  child.on("exit", (code) => { info.status = "exited"; info.exitCode = code; });
  child.unref();
  procs.set(projectId, { child, info });
  return info;
}

/** Kill whatever is holding the bench ports (SIGTERM, then SIGKILL). The explicit "fix it". */
export async function freeBenchPorts(bench: string): Promise<{ freed: PortHolder[] }> {
  const held = await benchConflicts(bench);
  const pids = [...new Set(held.flatMap((h) => h.pids))];
  for (const pid of pids) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 2500));
  for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 500));
  return { freed: held };
}

/** Free the ports first (if a foreign bench is holding them), then start fresh. */
export async function freeAndStart(projectId: string, bench: string): Promise<BenchProc> {
  await freeBenchPorts(bench);
  procs.delete(projectId);
  return startBench(projectId, bench);
}

/** Stop the whole process group. Returns false if nothing WE started was running. */
export function stopBench(projectId: string): boolean {
  const rec = procs.get(projectId);
  if (!rec?.child || rec.info.status !== "running" || rec.info.pid <= 0) return false;
  try {
    process.kill(-rec.info.pid, "SIGTERM");
    setTimeout(() => { try { process.kill(-rec.info.pid, "SIGKILL"); } catch { /* gone */ } }, 4000);
  } catch { /* group already gone */ }
  rec.info.status = "stopped";
  return true;
}

/** Stop (if running) then start again in the same bench. */
export async function restartBench(projectId: string, bench: string): Promise<BenchProc> {
  stopBench(projectId);
  procs.delete(projectId);
  return startBench(projectId, bench);
}
