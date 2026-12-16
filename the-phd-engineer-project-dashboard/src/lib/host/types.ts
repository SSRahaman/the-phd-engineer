/**
 * What the machine view sends to the browser. Types only: a client component may import this
 * file; it must not import `collect.ts` (which starts processes).
 *
 * >>> RULE: nothing here can carry a program's command-line arguments. A program is a name, an
 * optional label from the fixed list in `parse.ts` (`LABELS`), and figures.
 */
import type { Memory, ProcLabel } from "./parse";

export interface HostProgram {
  pid: number;
  name: string;
  label: ProcLabel | null;
  /** Processor share as `ps` reports it: a percentage of ONE core, so it can pass 100. */
  cpu: number;
  /** Share of the machine's memory, a percentage. */
  mem: number;
  rssBytes: number;
  /** Seconds since it started; null when the system printed something unreadable. */
  elapsedSec: number | null;
}

export interface HostPort {
  port: number;
  /** `machine`: only programs on this machine can connect. `network`: other devices can. */
  reach: "machine" | "network";
  /** The program that listens. Null: the port is open but its program could not be read (another account's). */
  pid: number | null;
  name: string;
  label: ProcLabel | null;
}

export interface HostClaude {
  pid: number;
  cpu: number;
  rssBytes: number;
  elapsedSec: number | null;
  /** The folder it is working in, with the home folder written as `~`. Null when unreadable. */
  folder: string | null;
}

export interface HostDisk {
  /** Which folder's disk this is, in the screen's words. */
  what: "Dashboard data" | "Home folder";
  totalBytes: number;
  freeBytes: number;
}

/** One point of the short history kept in memory. */
export interface HostPoint {
  /** Milliseconds since 1970. */
  at: number;
  /** Load average over one minute. */
  load: number;
  /** Processor use since the point before, 0 to 100 across all cores; null for the first point. */
  cpu: number | null;
  /** Memory in use, 0 to 100; null when the system's figures could not be read. */
  mem: number | null;
  /** How many Claude Code programs were running. */
  claude: number;
}

export interface HostSnapshot {
  /** ISO time the figures were read. */
  at: string;
  machine: {
    hostname: string;
    /** `darwin` (macOS) or `linux`. */
    platform: string;
    /** The system's own version text (`os.release()`), e.g. a Darwin or Linux kernel version. */
    release: string;
    arch: string;
    cores: number;
    uptimeSec: number;
  };
  cpu: {
    /** Load averages over 1, 5 and 15 minutes. */
    load: [number, number, number];
    /** Use since the reading before this one, 0 to 100 across all cores; null on the first. */
    percent: number | null;
  };
  memory: Memory | null;
  disks: HostDisk[];
  /** The busiest programs, by processor share and then by memory. */
  programs: HostProgram[];
  /** How many programs are running in all. */
  programCount: number;
  ports: HostPort[];
  claude: HostClaude[];
  history: HostPoint[];
  /** Which parts could not be read on this machine, in plain words. Empty when all were. */
  unavailable: string[];
}

/** The latest stored session in the folder a running Claude Code program works in (`link.ts`). */
export interface HostSessionLink {
  id: string;
  title: string;
  status: "active" | "idle" | "ended";
  lastActivityAt: string;
}

/** What `GET /api/host` answers. */
export type HostAnswer =
  | { available: false; reason: "platform" | "sign-in"; message: string }
  | { available: true; snapshot: HostSnapshot; /** by process id */ sessions: Record<string, HostSessionLink> };
