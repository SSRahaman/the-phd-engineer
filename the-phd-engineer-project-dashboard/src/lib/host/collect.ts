import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import { loadConfig } from "../config";
import {
  cpuPercent, labelFor, macMemory, parseLsofCwd, parseLsofListen, parseMeminfo, parseProcNetTcp, parsePs, parsePsArgs,
  parseVmStat, shortFolder, type CpuTimes, type Memory, type ProcLabel, type ProcListen,
} from "./parse";
import type { HostClaude, HostDisk, HostPoint, HostPort, HostProgram, HostSnapshot } from "./types";

/**
 * What this machine is doing — read from the operating system, for the machine the dashboard
 * itself runs on (the owner's Mac mini, or a server of their own).
 *
 * >>> WHY it is here and not in the `phd` agent: the owner asked to watch the machine that HOSTS
 * the dashboard, from a phone. The dashboard is already running there, already behind sign-in.
 *
 * >>> RULE: every command is a fixed program with fixed arguments, started WITHOUT a shell, with
 * a time limit, an output limit and a search path of system folders only. Nothing a visitor
 * sends reaches a command line — the only values that vary are process ids that `ps` itself
 * printed, and those are checked to be numbers.
 * >>> RULE: this file reads; it never stops, starts or changes a program. A view that only reads
 * is safe to open from a phone in a way a remote terminal is not.
 * >>> RESTRICTION: command-line arguments are read (`ps -o args=`) only to pick a label from a
 * fixed list (`labelFor`). They are not returned, kept between calls, or logged.
 */

/** How many programs the list shows unless the caller asks for another number. */
export const TOP_PROGRAMS = 12;
/** At most this many Claude Code programs are listed (and asked for their folder). */
export const CLAUDE_MAX = 20;
/** History kept in memory: 240 points, one every 30 seconds, is two hours. */
export const HISTORY_MAX = 240;
export const SAMPLE_EVERY_MS = 30_000;
/** A reading closer than this to the one before does not add a history point. */
const HISTORY_GAP_MS = 10_000;

/**
 * Finding who owns a socket means reading other programs' open files: stop after this many
 * programs, and this many open files in each. The dashboard itself is always asked first.
 */
export const OWNER_PIDS = 400;
export const OWNER_FDS = 1024;
/** A port the kernel lists whose program this account may not look at. */
export const OTHER_ACCOUNT = "Another account's program";
/** A port the kernel lists whose program was not found among the ones looked at. */
export const OWNER_UNKNOWN = "Program not identified";

const RUN_MS = 4000;
const RUN_BYTES = 4 * 1024 * 1024;
/** System folders only: a `ps` planted in a writable folder on PATH is never the one started. */
const TOOL_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** Everything the collector asks the outside world for, so a test can stand in for a Mac. */
export interface Sources {
  platform: string;
  pid: number;
  /** The account the dashboard runs as. Null where the system has no such number. */
  uid: number | null;
  /** How this machine stores a 32-bit number; the kernel prints addresses that way. */
  littleEndian: boolean;
  dataDir: string;
  home: string;
  now(): number;
  /** Run a system command. Null: it is not installed, was not allowed, or took too long. */
  run(cmd: string, args: string[]): Promise<string | null>;
  readText(file: string): Promise<string | null>;
  readLink(file: string): Promise<string | null>;
  /** The names in a folder. Null: it does not exist or may not be read. */
  listDir(dir: string): Promise<string[] | null>;
  disk(folder: string): Promise<{ totalBytes: number; freeBytes: number; dev: number } | null>;
  hostname(): string;
  release(): string;
  arch(): string;
  cpus(): CpuTimes[];
  loadavg(): number[];
  totalmem(): number;
  uptime(): number;
}

/** What is kept between readings, in this process only. Nothing is written to disk. */
export interface HostState {
  prevCpu: CpuTimes[] | null;
  history: HostPoint[];
  timer: ReturnType<typeof setInterval> | null;
  /** A full reading under way (`readHost`): whoever asks meanwhile waits for the same one. */
  inflight?: Promise<HostSnapshot> | null;
  /** The newest full reading and when it was made (`readHost`). */
  last?: { at: number; snap: HostSnapshot } | null;
}

/*
  >>> globalThis, not a module variable: route handlers can be compiled into separate bundles
  that would each get their own copy (the same reason as `lib/live.ts`).
*/
const g = globalThis as unknown as { __phdHost?: HostState };
export function hostState(): HostState {
  return (g.__phdHost ??= { prevCpu: null, history: [], timer: null });
}

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: RUN_MS, maxBuffer: RUN_BYTES, env: { PATH: TOOL_PATH, LC_ALL: "C" } as unknown as NodeJS.ProcessEnv, windowsHide: true }, (err, stdout) => {
      if (!err) return resolve(String(stdout));
      const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
      // A text code (ENOENT, EACCES) means it never ran; killed or a signal means it ran too long.
      if (typeof e.code === "string" || e.killed || e.signal) return resolve(null);
      // A number is the program's own exit code. `lsof` exits 1 when it has nothing to list, or
      // when one of the processes asked about has gone, and still prints what it found.
      resolve(String(stdout ?? ""));
    });
  });
}

export function realSources(): Sources {
  return {
    platform: os.platform(),
    pid: process.pid,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    littleEndian: os.endianness() === "LE",
    dataDir: loadConfig().dataDir,
    home: os.homedir(),
    now: () => Date.now(),
    run,
    readText: (file) => fs.readFile(file, "utf8").catch(() => null),
    readLink: (file) => fs.readlink(file).catch(() => null),
    listDir: (dir) => fs.readdir(dir).catch(() => null),
    disk: async (folder) => {
      try {
        const [s, st] = await Promise.all([fs.statfs(folder), fs.stat(folder)]);
        return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize, dev: st.dev };
      } catch { return null; }
    },
    hostname: () => os.hostname(),
    release: () => os.release(),
    arch: () => os.arch(),
    cpus: () => os.cpus().map((c) => c.times),
    loadavg: () => os.loadavg(),
    totalmem: () => os.totalmem(),
    uptime: () => os.uptime(),
  };
}

export { hostViewAvailable } from "./available";

/** The helper programs this file itself starts; they are not part of the machine's activity. */
const OWN_TOOLS = new Set(["ps", "lsof", "vm_stat"]);

async function memoryOf(src: Sources): Promise<Memory | null> {
  if (src.platform === "darwin") {
    const out = await src.run("vm_stat", []);
    const vm = out ? parseVmStat(out) : null;
    return vm ? macMemory(vm, src.totalmem()) : null;
  }
  if (src.platform === "linux") {
    const text = await src.readText("/proc/meminfo");
    return text ? parseMeminfo(text) : null;
  }
  return null;
}

async function foldersOf(src: Sources, pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length) return out;
  if (src.platform === "linux") {
    await Promise.all(pids.map(async (pid) => {
      const dir = await src.readLink(`/proc/${pid}/cwd`);
      if (dir && dir.startsWith("/")) out.set(pid, dir);
    }));
    return out;
  }
  const text = await src.run("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-F", "pn"]);
  return text ? parseLsofCwd(text) : out;
}

/** Every listening socket the Linux kernel knows of. Null: not Linux, or the table is unreadable. */
async function kernelListen(src: Sources): Promise<ProcListen[] | null> {
  if (src.platform !== "linux") return null;
  const [v4, v6] = await Promise.all([src.readText("/proc/net/tcp"), src.readText("/proc/net/tcp6")]);
  if (v4 === null && v6 === null) return null;
  return [...parseProcNetTcp(v4 ?? "", src.littleEndian), ...parseProcNetTcp(v6 ?? "", src.littleEndian)];
}

/**
 * Which program holds each of these sockets: look through the open files of `pids`, in that
 * order, for a link that reads `socket:[<inode>]`. Stops as soon as every socket has an owner.
 *
 * >>> RULE: this reads only the NAME of each open file's link, never a file's content.
 */
async function socketOwners(src: Sources, inodes: Set<number>, pids: number[]): Promise<Map<number, number>> {
  const found = new Map<number, number>();
  for (const pid of pids.slice(0, OWNER_PIDS)) {
    if (found.size >= inodes.size) break;
    const names = await src.listDir(`/proc/${pid}/fd`);
    if (!names) continue;
    const links = await Promise.all(names.filter((n) => /^\d+$/.test(n)).slice(0, OWNER_FDS).map((n) => src.readLink(`/proc/${pid}/fd/${n}`)));
    for (const link of links) {
      const m = link ? /^socket:\[(\d+)\]$/.exec(link) : null;
      const inode = m ? Number(m[1]) : 0;
      if (inode && inodes.has(inode) && !found.has(inode)) found.set(inode, pid);
    }
  }
  return found;
}

interface Known { pid: number; name: string }

/**
 * The listening ports: what `lsof` reported, completed on Linux from the kernel's own table.
 * Null: neither could be read.
 *
 * >>> WHY both: `lsof` names the program directly and is the only source on a Mac. On Linux it
 * leaves out programs of other accounts and any program with an unbalanced bracket in its name
 * (see `parseProcNetTcp`), the dashboard's own server among them.
 * >>> RULE: a port the kernel lists is shown even when its program cannot be named. A list of
 * open ports that hides the ones it cannot explain would be the wrong way round.
 */
async function portsOf(src: Sources, lsofOut: string | null, rows: Known[], labels: Map<number, ProcLabel | null>): Promise<HostPort[] | null> {
  const kernel = await kernelListen(src);
  if (lsofOut === null && kernel === null) return null;
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const merged = new Map<string, HostPort>();
  const add = (p: HostPort) => {
    const key = `${p.pid ?? "?"}:${p.port}`;
    const had = merged.get(key);
    if (!had) merged.set(key, p);
    else if (p.reach === "network") had.reach = "network";
  };
  const listed = lsofOut === null ? [] : parseLsofListen(lsofOut);
  for (const p of listed) add({ port: p.port, reach: p.reach, pid: p.pid, name: byPid.get(p.pid)?.name ?? p.name, label: labels.get(p.pid) ?? null });

  // Left out by lsof: no row for the port at all, or the kernel says open where lsof says closed.
  const missing = (kernel ?? []).filter((s) => {
    const same = listed.filter((r) => r.port === s.port);
    return !same.length || (s.reach === "network" && same.every((r) => r.reach === "machine"));
  });
  if (missing.length) {
    // Another account's open files cannot be read unless the dashboard runs as root: do not look.
    const mine = (s: ProcListen) => src.uid === 0 || src.uid === null || s.uid === null || s.uid === src.uid;
    const wanted = new Set(missing.filter((s) => s.inode > 0 && mine(s)).map((s) => s.inode));
    const order = [src.pid, ...rows.map((r) => r.pid).filter((p) => p !== src.pid).sort((a, b) => a - b)];
    const owners = wanted.size ? await socketOwners(src, wanted, order) : new Map<number, number>();
    for (const s of missing) {
      const pid = owners.get(s.inode) ?? null;
      add({
        port: s.port, reach: s.reach, pid,
        name: pid !== null ? byPid.get(pid)?.name ?? `Program ${pid}` : mine(s) ? OWNER_UNKNOWN : OTHER_ACCOUNT,
        label: pid !== null ? labels.get(pid) ?? null : null,
      });
    }
  }
  return [...merged.values()].sort((a, b) => a.port - b.port || (a.pid ?? Infinity) - (b.pid ?? Infinity));
}

async function disksOf(src: Sources): Promise<HostDisk[]> {
  const [data, home] = await Promise.all([src.disk(src.dataDir), src.disk(src.home)]);
  const disks: HostDisk[] = [];
  if (data) disks.push({ what: "Dashboard data", totalBytes: data.totalBytes, freeBytes: data.freeBytes });
  // The same disk is shown once: on most machines the data folder is on the home folder's disk.
  if (home && (!data || home.dev !== data.dev)) disks.push({ what: "Home folder", totalBytes: home.totalBytes, freeBytes: home.freeBytes });
  return disks;
}

export interface CollectOptions {
  /** How many programs to list (default `TOP_PROGRAMS`). */
  top?: number;
  /** Only what the history needs: skips ports, folders and disks. Used by the sampler. */
  light?: boolean;
  /** Where readings are remembered (default: this process's own). */
  state?: HostState;
}

/** Read the machine once. Never throws: a part that cannot be read is named in `unavailable`. */
export async function collectHost(src: Sources = realSources(), opts: CollectOptions = {}): Promise<HostSnapshot> {
  const state = opts.state ?? hostState();
  const unavailable: string[] = [];
  const at = src.now();

  const [psOut, argsOut, memory] = await Promise.all([
    src.run("ps", ["-axo", "pid=,ppid=,pcpu=,pmem=,rss=,etime=,comm="]),
    src.run("ps", ["-axo", "pid=,args="]),
    memoryOf(src),
  ]);
  const rows = psOut ? parsePs(psOut).filter((r) => !(r.ppid === src.pid && OWN_TOOLS.has(r.name))) : [];
  if (!rows.length) unavailable.push("The list of programs");
  if (!memory) unavailable.push("Memory figures");
  // The arguments stay inside this block: only the label chosen from them goes on.
  const labels = new Map<number, ProcLabel | null>();
  {
    const args = argsOut ? parsePsArgs(argsOut) : new Map<number, string>();
    for (const r of rows) labels.set(r.pid, r.pid === src.pid ? "This dashboard" : labelFor(r.name, args.get(r.pid)));
  }
  const program = (r: (typeof rows)[number]): HostProgram => ({
    pid: r.pid, name: r.name, label: labels.get(r.pid) ?? null, cpu: r.cpu, mem: r.mem, rssBytes: r.rssBytes, elapsedSec: r.elapsedSec,
  });
  const top = Math.max(1, Math.min(opts.top ?? TOP_PROGRAMS, 5000));
  const programs = [...rows].sort((a, b) => b.cpu - a.cpu || b.rssBytes - a.rssBytes || a.pid - b.pid).slice(0, top).map(program);
  const claudeRows = rows.filter((r) => labels.get(r.pid) === "Claude Code").sort((a, b) => a.pid - b.pid).slice(0, CLAUDE_MAX);

  let ports: HostPort[] = [];
  let claude: HostClaude[] = claudeRows.map((r) => ({ pid: r.pid, cpu: r.cpu, rssBytes: r.rssBytes, elapsedSec: r.elapsedSec, folder: null }));
  let disks: HostDisk[] = [];
  if (!opts.light) {
    const [lsofOut, folders, d] = await Promise.all([
      src.run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]),
      foldersOf(src, claudeRows.map((r) => r.pid)),
      disksOf(src),
    ]);
    disks = d;
    if (!disks.length) unavailable.push("Disk space");
    const found = await portsOf(src, lsofOut, rows, labels);
    if (found === null) unavailable.push("Listening ports (the lsof command did not run)");
    else ports = found;
    claude = claude.map((c) => {
      const dir = folders.get(c.pid);
      return { ...c, folder: dir ? shortFolder(dir, src.home) : null };
    });
  }

  const cpusNow = src.cpus();
  const percent = cpuPercent(state.prevCpu, cpusNow);
  state.prevCpu = cpusNow;
  const load = src.loadavg();
  const last = state.history[state.history.length - 1];
  if (!last || at - last.at >= HISTORY_GAP_MS) {
    state.history.push({
      at, load: load[0] ?? 0, cpu: percent,
      mem: memory ? Math.round((memory.usedBytes / memory.totalBytes) * 1000) / 10 : null,
      claude: claudeRows.length,
    });
    if (state.history.length > HISTORY_MAX) state.history.splice(0, state.history.length - HISTORY_MAX);
  }

  return {
    at: new Date(at).toISOString(),
    machine: { hostname: src.hostname(), platform: src.platform, release: src.release(), arch: src.arch(), cores: cpusNow.length, uptimeSec: Math.floor(src.uptime()) },
    cpu: { load: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0], percent },
    memory,
    disks,
    programs,
    programCount: rows.length,
    ports,
    claude,
    history: [...state.history],
    unavailable,
  };
}

/**
 * Keep the history going while nobody has the screen open: one light reading every 30 seconds.
 * Starting twice is the same as starting once. The timer never keeps the process alive.
 *
 * >>> WHY light: the owner opens the screen from a phone after hours away and wants to see what
 * happened meanwhile. The sampler reads the program list and the memory figure only (three
 * short-lived system commands on a Mac), never the ports, folders or disks.
 */
export function startHostSampler(everyMs: number = SAMPLE_EVERY_MS, src: () => Sources = realSources, state: HostState = hostState()): void {
  if (state.timer) return;
  state.timer = setInterval(() => { void collectHost(src(), { light: true, state }).catch(() => {}); }, everyMs);
  state.timer.unref?.();
}

export function stopHostSampler(state: HostState = hostState()): void {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
}

/** A full reading younger than this is handed out again instead of reading the machine once more. */
export const REUSE_MS = 2000;

/**
 * The reading the screen asks for: one at a time, and not more often than every two seconds.
 *
 * >>> WHY: the screen asks every few seconds, from every tab and phone that has it open, and a
 * full reading starts four system commands. Without this, five open tabs would start twenty
 * commands every few seconds on the very machine being watched. With it the cost is the same for
 * one viewer or ten.
 */
export function readHost(src: Sources = realSources(), state: HostState = hostState()): Promise<HostSnapshot> {
  const now = src.now();
  if (state.last && now - state.last.at >= 0 && now - state.last.at < REUSE_MS) return Promise.resolve(state.last.snap);
  if (state.inflight) return state.inflight;
  const reading = collectHost(src, { state })
    .then((snap) => { state.last = { at: src.now(), snap }; return snap; })
    .finally(() => { state.inflight = null; });
  state.inflight = reading;
  return reading;
}
