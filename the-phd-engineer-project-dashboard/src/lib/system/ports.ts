import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir, userInfo } from "node:os";

const run = promisify(execFile);

/*
  The machine's LISTENING localhost ports — an inventory the user can use to spot and kill a
  stray dev server, without opening a terminal. Read via `lsof`; distinct from benchProcess.ts
  (which SUPERVISES one bench it spawned) — this observes every listener on the box.

  >>> RULE (user directive, load-bearing SAFETY): only a server the USER HOSTS may be killed;
  SYSTEM ports must be clearly identified and the kill DISABLED for them. "User-hosted" is the
  conjunction of three checks — owned by the current user, working directory under $HOME, and NOT
  a known infrastructure/OS process. Anything failing any check is `protected` and cannot be
  killed. The classification is computed HERE (one source of truth) and the kill endpoint re-checks
  it server-side, so the guarantee doesn't depend on the UI hiding a button (defense in depth).
  When unsure, a port is PROTECTED — we would rather refuse a legitimate kill than end a DB or a
  system daemon and corrupt data or destabilise the machine.
*/

// Databases, caches, and OS/system daemons — never killable from here even if owned by the user,
// because killing them mid-write corrupts data or takes the desktop down. Matched on the command.
const CRITICAL = /^(mariadbd|mysqld?|postgres|postmaster|mongod|redis-server|memcached|etcd|mdnsresponder|launchd|systemd|syslogd|cupsd|controlce|rapportd|coreaudiod|bluetoothd|sharingd|nsurlsessiond|trustd|apsd|windowserver|loginwindow|distnoted|securityd|configd|powerd|nfsd|smbd|sshd|docker|dockerd|com\.docker)/i;

export interface OpenPort {
  port: number;
  pid: number;
  command: string;        // process/command name (lsof truncates to ~9 chars, kept as-is)
  user: string;           // owning login
  cwd: string | null;     // the process's working directory
  purpose: string;        // best-guess of what it is, in plain words
  protected: boolean;     // true → a system/infra port: NOT killable
  reason: string;         // why it's protected, or "" when it's your own dev server
}

/** A plain-language guess at what a listener is, from its command and port. */
function purposeOf(command: string, port: number): string {
  const c = command.toLowerCase();
  const byCmd: [RegExp, string][] = [
    [/mariadb|mysql/, "MariaDB database"], [/postgres|postmaster/, "PostgreSQL database"],
    [/redis/, "Redis (cache / queue)"], [/mongod/, "MongoDB database"], [/minio/, "MinIO object storage"],
    [/next-server|next/, "Next.js dev server"], [/node/, "Node.js server"], [/python/, "Python server"],
    [/ruby|puma|rails/, "Ruby / Rails server"], [/java/, "Java server"], [/adb/, "Android Debug Bridge"],
    [/controlce/, "macOS AirPlay Receiver (Control Center)"], [/rapportd/, "Apple Continuity / Handoff"],
    [/anydesk/, "AnyDesk remote desktop"], [/docker/, "Docker"], [/nginx|httpd|apache/, "Web server"],
  ];
  for (const [re, label] of byCmd) if (re.test(c)) return label;
  const byPort: Record<number, string> = { 3306: "MariaDB database", 5432: "PostgreSQL", 6379: "Redis", 27017: "MongoDB", 9000: "MinIO / web", 5000: "macOS AirPlay Receiver", 7000: "macOS AirPlay Receiver", 8000: "web/dev server", 3000: "web/dev server" };
  return byPort[port] ?? "listening service";
}

/** cwd of a pid via lsof, or null. Cached per call so a multi-port process is looked up once. */
async function cwdOf(pid: number): Promise<string | null> {
  try {
    const { stdout } = await run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { timeout: 5000 });
    const line = stdout.split("\n").find((l) => l.startsWith("n"));
    return line ? line.slice(1) : null;
  } catch { return null; }
}

/**
 * Every LISTENING TCP port, each classified `protected` (system/infra — not killable) or not
 * (a dev server the current user hosts). Sorted by port. Empty if lsof is unavailable.
 */
export async function listPorts(): Promise<OpenPort[]> {
  const me = userInfo().username;
  const home = homedir().replace(/\/+$/, "");
  let stdout = "";
  try { ({ stdout } = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-FpcnL"], { timeout: 8000 })); }
  catch { return []; }

  // Parse lsof -F: a `p<pid>` starts a process record; `c<command>`, `L<login>` describe it;
  // each `n<addr:port>` is one listening socket under the current process.
  type Rec = { pid: number; command: string; user: string; ports: Set<number> };
  const recs: Rec[] = [];
  let cur: Rec | null = null;
  for (const raw of stdout.split("\n")) {
    if (!raw) continue;
    const tag = raw[0], val = raw.slice(1);
    if (tag === "p") { cur = { pid: Number(val) || 0, command: "", user: "", ports: new Set() }; recs.push(cur); }
    else if (!cur) continue;
    else if (tag === "c") cur.command = val;
    else if (tag === "L") cur.user = val;
    else if (tag === "n") { const m = val.match(/:(\d+)$/); if (m) cur.ports.add(Number(m[1])); }
  }

  const cwdCache = new Map<number, string | null>();
  const rows: OpenPort[] = [];
  for (const r of recs) {
    if (!r.pid || r.ports.size === 0) continue;
    if (!cwdCache.has(r.pid)) cwdCache.set(r.pid, await cwdOf(r.pid));
    const cwd = cwdCache.get(r.pid) ?? null;

    // The one place the "killable?" question is answered — mirrored by the kill endpoint.
    const critical = CRITICAL.test(r.command);
    const notMine = !!r.user && r.user !== me;
    const outsideHome = !cwd || !(cwd === home || cwd.startsWith(home + "/"));
    const isProtected = critical || notMine || outsideHome;
    const reason = critical ? "Infrastructure / system service — protected"
      : notMine ? `Runs as another user (${r.user}) — system`
      : outsideHome ? "Runs outside your home folder — system"
      : "";

    for (const port of r.ports) {
      rows.push({ port, pid: r.pid, command: r.command, user: r.user || "?", cwd, purpose: purposeOf(r.command, port), protected: isProtected, reason });
    }
  }
  return rows.sort((a, b) => a.port - b.port);
}

/**
 * Kill whatever the CURRENT USER hosts on `port` — SIGTERM, then SIGKILL if it lingers.
 * >>> RESTRICTION: refuses any port that `listPorts` classifies `protected`. This is the
 * server-side half of the safety guarantee: even a hand-crafted request cannot end a DB or a
 * system process through this endpoint.
 */
export async function killPort(port: number): Promise<{ ok: boolean; killed?: OpenPort; error?: string }> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return { ok: false, error: "Not a valid port." };
  const holder = (await listPorts()).find((p) => p.port === port);
  if (!holder) return { ok: false, error: `Nothing is listening on port ${port}.` };
  if (holder.protected) return { ok: false, error: `Port ${port} is a system port (${holder.reason || holder.purpose}) — it can't be killed from here.` };

  try {
    process.kill(holder.pid, "SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    // Still there? escalate. `listPorts` again so we don't SIGKILL a pid the OS already recycled.
    if ((await listPorts()).some((p) => p.pid === holder.pid && p.port === port)) {
      try { process.kill(holder.pid, "SIGKILL"); } catch { /* already gone */ }
    }
    return { ok: true, killed: holder };
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "ESRCH") return { ok: true, killed: holder };          // already exited — fine
    if (err.code === "EPERM") return { ok: false, error: `No permission to kill port ${port} — it isn't yours.` };
    return { ok: false, error: err.message };
  }
}
