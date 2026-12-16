/**
 * Reading what the operating system prints — pure functions, no process is started here.
 *
 * >>> WHY parsers and not a package: the dashboard adds no dependency for this (a monitoring
 * package is thousands of lines that run as the owner's user). `ps`, `vm_stat` and `lsof` are
 * part of macOS; `ps`, `lsof` and `/proc` are on Linux. Their text is small and stable.
 *
 * >>> RULE: a program's command-line ARGUMENTS never leave this file. They can hold a password
 * (`--password=…`, a database address, an API key). `labelFor` reads them and returns one of a
 * fixed list of names (`LABELS`) or null — never a piece of what it read.
 *
 * >>> RULE: a parser never throws on odd input. A line it cannot read is skipped; a whole text
 * it cannot read gives null or an empty list, and the screen says "not available".
 */

/** One program, as `ps` listed it. `name` is the executable's own name, never its arguments. */
export interface ProcRow {
  pid: number;
  ppid: number;
  /** Processor share as `ps` reports it (a percentage of ONE core; can pass 100). */
  cpu: number;
  /** Share of the machine's memory, a percentage. */
  mem: number;
  /** Memory in use, bytes (`rss`, which `ps` prints in units of 1024 bytes). */
  rssBytes: number;
  /** Seconds since the program started; null when `ps` printed something unreadable. */
  elapsedSec: number | null;
  name: string;
}

/** The longest program name kept. Longer names are cut: a name is a label, not a payload. */
export const NAME_MAX = 64;

/** Make a name safe to show: no control characters, no surrounding space, a bounded length. */
export function cleanName(raw: string): string {
  const s = raw.replace(/[\x00-\x1f\x7f]/g, "").trim();
  return s.length > NAME_MAX ? s.slice(0, NAME_MAX) : s;
}

/**
 * The executable's own name from what `ps -o comm=` printed.
 *
 * >>> WHY only for a path: macOS prints the full path of the executable (which can contain the
 * owner's account name), so the folder is dropped. Linux prints a short name that is never a
 * path but may contain a slash (`kworker/0:1`), and that one is kept whole.
 */
export function programName(comm: string): string {
  const c = comm.trim();
  if (c.startsWith("/")) {
    const cut = c.replace(/\/+$/, "");
    return cleanName(cut.slice(cut.lastIndexOf("/") + 1));
  }
  return cleanName(c);
}

/** `[[dd-]hh:]mm:ss` (what `ps -o etime=` prints on macOS and Linux) → seconds. */
export function parseEtime(text: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return null;
  const [days, hours, mins, secs] = [m[1], m[2], m[3], m[4]].map((x) => (x === undefined ? 0 : Number(x)));
  if (mins > 59 && m[2] !== undefined) return null;
  if (secs > 59) return null;
  return days * 86400 + hours * 3600 + mins * 60 + secs;
}

/**
 * `ps -axo pid=,ppid=,pcpu=,pmem=,rss=,etime=,comm=`
 *
 * `comm` is the LAST column on purpose: on macOS it is a path and a path can contain spaces
 * (`/Applications/Google Chrome.app/…`), so everything after the sixth field is the name.
 */
export function parsePs(text: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+(?:[.,]\d+)?)\s+(\d+(?:[.,]\d+)?)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue; // a header line, an empty line, a line cut short
    const name = programName(m[7]);
    if (!name) continue;
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      cpu: Number(m[3].replace(",", ".")),
      mem: Number(m[4].replace(",", ".")),
      rssBytes: Number(m[5]) * 1024,
      elapsedSec: parseEtime(m[6]),
      name,
    });
  }
  return rows;
}

/**
 * `ps -axo pid=,args=` → the full command line of each program, by pid.
 *
 * >>> RESTRICTION: the result is for `labelFor` only. It is never stored, logged or returned to
 * a caller outside `src/lib/host/` (`test/host.test.ts` plants a secret and looks for it).
 */
export function parsePsArgs(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]);
  }
  return out;
}

/**
 * Every label the machine view can show beside a program. A fixed list: whatever a command line
 * holds, the screen can only ever show one of these.
 */
export const LABELS = [
  "Claude Code",
  "Frappe",
  "Redis",
  "MariaDB or MySQL",
  "PostgreSQL",
  "Next.js",
  "Vite",
  "nginx",
  "Caddy",
  "Docker",
  "Tailscale",
  "Cloudflare Tunnel",
  "phd agent",
  "This dashboard",
] as const;
export type ProcLabel = (typeof LABELS)[number];

/** How many words of a command line are looked at. The program and its script are in the first few. */
const WORDS_READ = 8;

const BY_NAME: Record<string, ProcLabel> = {
  "claude": "Claude Code",
  "bench": "Frappe",
  "redis-server": "Redis",
  "mariadbd": "MariaDB or MySQL",
  "mysqld": "MariaDB or MySQL",
  "postgres": "PostgreSQL",
  "next-server": "Next.js",
  "nginx": "nginx",
  "caddy": "Caddy",
  "dockerd": "Docker",
  "com.docker.backend": "Docker",
  "tailscaled": "Tailscale",
  "cloudflared": "Cloudflare Tunnel",
};

/** Programs that only RUN something else: for these the first words of the command line decide. */
const RUNTIME = /^(node|nodejs|bun|deno|python[\d.]*|ruby|gunicorn|uv|npm|npx|pnpm|yarn|sh|bash|zsh)$/;

const base = (word: string) => word.slice(word.lastIndexOf("/") + 1).toLowerCase();

/**
 * What a program IS, from its name and — only for a general-purpose runtime, or to recognise
 * Claude Code under a versioned file name — the first words of its command line.
 *
 * >>> WHY the command line is read at all: Claude Code and a Frappe bench both run as `node` or
 * `python`, so the name alone says nothing. The answer is a constant from `LABELS`, or null.
 * >>> WHY only for a runtime: `vim claude.md` is an editor, not Claude Code. A word of a command
 * line means "this is the program" only when the process is something that runs programs.
 */
export function labelFor(name: string, args: string | undefined): ProcLabel | null {
  // `next-server (v16.5.2)` is the title Next.js gives its own process: the first word decides.
  const first = name.toLowerCase().split(/\s+/)[0] ?? "";
  const byName = BY_NAME[name.toLowerCase()] ?? BY_NAME[first];
  if (byName) return byName;
  if (!args) return null;
  const words = args.split(/\s+/).filter(Boolean).slice(0, WORDS_READ);
  // The program file itself: Claude Code's own installer keeps it under `…/claude/versions/<n>`,
  // where the file's name is a version number (as far as is known; not checked on a Mac here).
  const argv0 = words[0] ?? "";
  if (base(argv0) === "claude" || argv0.includes("/claude/versions/")) return "Claude Code";
  if (!RUNTIME.test(first)) return null;
  const names = words.map(base);
  if (names.includes("claude") || words.some((w) => w.includes("/@anthropic-ai/claude-code/"))) return "Claude Code";
  if (names.includes("bench") || words.some((w) => /^frappe(\.|$)/.test(w) || w.includes("/apps/frappe/"))) return "Frappe";
  for (const n of names) {
    const hit = BY_NAME[n];
    if (hit) return hit;
  }
  if (names.includes("next")) return "Next.js";
  if (names.includes("vite")) return "Vite";
  if (names.includes("phd") || words.some((w) => w.endsWith("/the-phd-engineer/bin/cli.mjs"))) return "phd agent";
  return null;
}

/** What `vm_stat` says, in pages. Only the fields the memory figure needs. */
export interface VmStat {
  pageSize: number;
  free: number;
  active: number;
  inactive: number;
  speculative: number;
  wired: number;
  compressed: number;
}

/**
 * macOS `vm_stat`: a first line that names the page size, then `Name:   number.` lines.
 * The field names are the ones in the `vm_stat(1)` manual page.
 */
export function parseVmStat(text: string): VmStat | null {
  const size = /page size of (\d+) bytes/.exec(text);
  if (!size) return null;
  const pages = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^"?([^":]+)"?:\s+(\d+)\.?\s*$/.exec(line);
    if (m) pages.set(m[1].trim().toLowerCase(), Number(m[2]));
  }
  const need = (k: string) => pages.get(k);
  const free = need("pages free"), active = need("pages active"), inactive = need("pages inactive"), wired = need("pages wired down");
  if (free === undefined || active === undefined || inactive === undefined || wired === undefined) return null;
  return {
    pageSize: Number(size[1]),
    free, active, inactive, wired,
    speculative: need("pages speculative") ?? 0,
    compressed: need("pages occupied by compressor") ?? 0,
  };
}

export interface Memory { totalBytes: number; usedBytes: number; availableBytes: number }

/**
 * Memory on macOS from `vm_stat` and the machine's total.
 *
 * >>> WHY not `os.freemem()`: on macOS it counts only pages that are completely unused. A healthy
 * Mac keeps most of its memory as file cache it will hand back at once, so that figure makes
 * every Mac look 95% full. Here "available" is free + inactive + speculative pages — what the
 * system can give a program without swapping — and "used" is the rest.
 * >>> It is not the same sum as Activity Monitor's "Memory Used", and may differ from it.
 */
export function macMemory(vm: VmStat, totalBytes: number): Memory | null {
  if (!(totalBytes > 0) || !(vm.pageSize > 0)) return null;
  const available = Math.min(totalBytes, (vm.free + vm.inactive + vm.speculative) * vm.pageSize);
  return { totalBytes, availableBytes: available, usedBytes: totalBytes - available };
}

/** Linux `/proc/meminfo`: `MemTotal` and `MemAvailable`, which the kernel prints in kB. */
export function parseMeminfo(text: string): Memory | null {
  const kb = (k: string) => {
    const m = new RegExp(`^${k}:\\s+(\\d+) kB`, "m").exec(text);
    return m ? Number(m[1]) * 1024 : undefined;
  };
  const total = kb("MemTotal"), available = kb("MemAvailable");
  if (total === undefined || available === undefined || !(total > 0)) return null;
  const avail = Math.min(total, available);
  return { totalBytes: total, availableBytes: avail, usedBytes: total - avail };
}

/** A port a program is listening on. */
export interface ListenRow {
  pid: number;
  /** The program's name as `lsof` printed it (the label is added by the collector). */
  name: string;
  port: number;
  /**
   * Who can connect. `machine`: only programs on this machine (127.0.0.1, ::1). `network`: other
   * devices that can reach this machine (every address, or one of its network addresses).
   */
  reach: "machine" | "network";
}

/** `lsof` prints a space inside a command name as `\x20`; put the character back. */
function unescapeLsof(s: string): string {
  return s.replace(/\\x([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** Is this the address of the machine itself only? */
export function isLoopback(address: string): boolean {
  const a = address.replace(/^\[|\]$/g, "").toLowerCase();
  return a === "localhost" || a === "::1" || /^127\.\d+\.\d+\.\d+$/.test(a) || a === "::ffff:127.0.0.1";
}

/**
 * `lsof -nP -iTCP -sTCP:LISTEN -F pcn` — field output, made for programs to read:
 * `p<pid>` starts a program, `c<name>` names it, each `n<address>:<port>` is one listening socket.
 *
 * A program that listens on the same port for IPv4 and IPv6 is listed once; if either of the
 * two is open to the network, the port is.
 */
export function parseLsofListen(text: string): ListenRow[] {
  const byKey = new Map<string, ListenRow>();
  let pid = 0, name = "";
  for (const line of text.split("\n")) {
    const tag = line[0], rest = line.slice(1);
    if (tag === "p") { pid = /^\d+$/.test(rest) ? Number(rest) : 0; name = ""; }
    else if (tag === "c") name = cleanName(unescapeLsof(rest));
    else if (tag === "n" && pid) {
      const m = /^(.*):(\d+)$/.exec(rest.replace(/\s+\(LISTEN\)\s*$/, "").trim());
      if (!m) continue;
      const port = Number(m[2]);
      if (!(port > 0 && port < 65536)) continue;
      const reach: ListenRow["reach"] = isLoopback(m[1]) ? "machine" : "network";
      const key = `${pid}:${port}`;
      const had = byKey.get(key);
      if (!had) byKey.set(key, { pid, name, port, reach });
      else if (reach === "network") had.reach = "network";
    }
  }
  return [...byKey.values()].sort((a, b) => a.port - b.port || a.pid - b.pid);
}

/** A listening socket as the Linux kernel lists it in `/proc/net/tcp` and `/proc/net/tcp6`. */
export interface ProcListen {
  port: number;
  reach: ListenRow["reach"];
  /** The socket's number: a link under `/proc/<pid>/fd` reads `socket:[<inode>]`. 0: not given. */
  inode: number;
  /** The account that owns the socket. Null: the column was not a number. */
  uid: number | null;
}

/** 8 hex digits are one 32-bit word, printed as the machine's own integer: put its bytes back in network order. */
function addressBytes(hex: string, littleEndian: boolean): number[] {
  const out: number[] = [];
  for (let w = 0; w < hex.length; w += 8) {
    const word = [0, 2, 4, 6].map((i) => parseInt(hex.slice(w + i, w + i + 2), 16));
    out.push(...(littleEndian ? word.reverse() : word));
  }
  return out;
}

function loopbackBytes(b: number[]): boolean {
  if (b.length === 4) return b[0] === 127;
  if (b.length !== 16) return false;
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 15) && b[15] === 1) return true; // ::1
  return zero(0, 10) && b[10] === 0xff && b[11] === 0xff && b[12] === 127; // ::ffff:127.x.x.x
}

/**
 * `/proc/net/tcp` and `/proc/net/tcp6`: one line per TCP socket. Column 2 is the local address
 * and port in hex, column 4 the state (`0A` is listening), column 8 the owner's account number,
 * column 10 the socket's inode.
 *
 * >>> WHY this exists beside `lsof`: on Linux, `lsof` (4.95) finds a program's name between the
 * brackets of `/proc/<pid>/stat` and SKIPS a program whose own name holds an opening bracket with
 * no closing one. Next.js names its server "next-server (v16...)", which the kernel cuts to 15
 * characters, so the dashboard's own port was missing from its own list. `lsof` also sees only
 * the programs of the account it runs as. The kernel's table has every listening socket.
 * >>> RULE: an address this cannot read as "this machine only" is `network`. Calling an open
 * port closed is the dangerous mistake; calling a closed one open is only a question to answer.
 */
export function parseProcNetTcp(text: string, littleEndian = true): ProcListen[] {
  const out: ProcListen[] = [];
  for (const line of text.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || f[3] !== "0A") continue;
    const m = /^((?:[0-9A-Fa-f]{8}){1,4}):([0-9A-Fa-f]{4})$/.exec(f[1]);
    if (!m) continue;
    const port = parseInt(m[2], 16);
    if (!(port > 0 && port < 65536)) continue;
    out.push({
      port,
      reach: loopbackBytes(addressBytes(m[1], littleEndian)) ? "machine" : "network",
      inode: /^\d{1,15}$/.test(f[9]) ? Number(f[9]) : 0,
      uid: /^\d{1,10}$/.test(f[7]) ? Number(f[7]) : null,
    });
  }
  return out;
}

/** `lsof -a -d cwd -p <pids> -F pn` → the folder each program is working in, by pid. */
export function parseLsofCwd(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid = 0;
  for (const line of text.split("\n")) {
    const tag = line[0], rest = line.slice(1);
    if (tag === "p") pid = /^\d+$/.test(rest) ? Number(rest) : 0;
    else if (tag === "n" && pid && rest.startsWith("/")) out.set(pid, rest);
  }
  return out;
}

/** One core's counters, as `os.cpus()[i].times` gives them. */
export interface CpuTimes { user: number; nice: number; sys: number; idle: number; irq: number }

/**
 * How busy the processors were BETWEEN two readings, 0 to 100 across all cores.
 * Null when there is no earlier reading, the core count changed, or no time passed.
 */
export function cpuPercent(prev: CpuTimes[] | null, next: CpuTimes[]): number | null {
  if (!prev || prev.length !== next.length || !next.length) return null;
  let busy = 0, all = 0;
  for (let i = 0; i < next.length; i++) {
    const a = prev[i], b = next[i];
    const idle = b.idle - a.idle;
    const total = (b.user - a.user) + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + idle;
    if (total < 0 || idle < 0) return null; // counters went backwards: the machine slept or restarted
    busy += total - idle; all += total;
  }
  if (!(all > 0)) return null;
  return Math.round((busy / all) * 1000) / 10;
}

/** Show a folder without the owner's home path in front of it. */
export function shortFolder(folder: string, home: string): string {
  const h = home.replace(/\/+$/, "");
  if (h && h !== "/" && (folder === h || folder.startsWith(h + "/"))) return "~" + folder.slice(h.length);
  return folder;
}
