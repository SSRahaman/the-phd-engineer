/**
 * The listening ports on Linux, completed from the kernel's own table (`/proc/net/tcp`).
 *
 * >>> WHY this file exists: a real start of the dashboard on Linux showed its OWN port missing
 * from the port list. `lsof` 4.95 skips a program whose name holds an opening bracket with no
 * closing one, and Next.js names its server "next-server (v16...)". `lsof` also sees only the
 * programs of the account it runs as. The kernel lists every listening socket, so the reader now
 * reads that too (`parseProcNetTcp` in `parse.ts`, `portsOf` in `collect.ts`).
 *
 * >>> Where the sample text comes from, honestly:
 * - The `/proc/net/tcp` lines have the shape this build machine printed (17 columns, little-endian
 *   addresses), with the values replaced. This build machine had no `/proc/net/tcp6` line to
 *   copy: the IPv6 lines are WRITTEN BY HAND in the same columns with a 32-digit address.
 * - The big-endian lines are written by hand too: no big-endian machine was available.
 * - The LIVE test starts a real program with such a name on the machine that runs the suite. It
 *   runs on Linux only: macOS has no `/proc`, and whether its `lsof` has the same gap was not
 *   checked.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import os from "node:os";
import { parseProcNetTcp, type CpuTimes } from "../src/lib/host/parse";
import {
  OTHER_ACCOUNT, OWNER_FDS, OWNER_PIDS, OWNER_UNKNOWN, collectHost, realSources, type HostState, type Sources,
} from "../src/lib/host/collect";

const HEAD = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const NO_PEER_4 = "00000000:0000";
const NO_PEER_6 = `${"0".repeat(32)}:0000`;

/** One line of the table, in the 17 columns the kernel prints. */
function row(n: number, local: string, state: string, uid: number | string, inode: number | string, peer?: string): string {
  const remote = peer ?? (local.length > 13 ? NO_PEER_6 : NO_PEER_4);
  return `${String(n).padStart(4)}: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 ${inode} 1 0000000000000000 100 0 0 10 0`;
}
const table = (...rows: string[]) => [HEAD, ...rows].join("\n") + "\n";

/** IPv6 addresses as a little-endian machine prints them: four 32-bit words, each byte-swapped. */
const V6 = {
  any: "0".repeat(32),
  one: "0".repeat(24) + "01000000",
  mapped127: "0".repeat(16) + "FFFF0000" + "0100007F",
  mapped10: "0".repeat(16) + "FFFF0000" + "0A00000A",
  linkLocal: "000080FE" + "0".repeat(8) + "FF1122AA" + "44332211",
};

test("the kernel's socket table: only listeners, the port in hex, who can reach it, the owner and the socket number", () => {
  const text = table(
    row(0, "0100007F:0BB8", "0A", 1000, 51001), // 127.0.0.1:3000
    row(1, "00000000:0016", "0A", 0, 51002), // every address, port 22, root's
    row(2, "0100007F:1F90", "01", 1000, 51003, "0100007F:C350"), // an open connection, not a listener
    row(3, "0A00000A:01BB", "0A", 1000, 51004), // 10.0.0.10:443
    row(4, "7F00000A:2000", "0A", 1000, 51005), // 10.0.0.127:8192 — 127 is the LAST number, not the first
  );
  assert.deepEqual(parseProcNetTcp(text), [
    { port: 3000, reach: "machine", inode: 51001, uid: 1000 },
    { port: 22, reach: "network", inode: 51002, uid: 0 },
    { port: 443, reach: "network", inode: 51004, uid: 1000 },
    { port: 8192, reach: "network", inode: 51005, uid: 1000 },
  ]);

  const six = table(
    row(0, `${V6.one}:0BB8`, "0A", 1000, 61001),
    row(1, `${V6.any}:1F40`, "0A", 1000, 61002),
    row(2, `${V6.mapped127}:2328`, "0A", 1000, 61003),
    row(3, `${V6.mapped10}:2329`, "0A", 1000, 61004),
    row(4, `${V6.linkLocal}:232A`, "0A", 1000, 61005),
  );
  assert.deepEqual(parseProcNetTcp(six).map((s) => [s.port, s.reach]), [
    [3000, "machine"], [8000, "network"], [9000, "machine"], [9001, "network"], [9002, "network"],
  ]);
});

test("the socket table: a line that is not a listener's is skipped, and an address it cannot read is never called closed", () => {
  assert.deepEqual(parseProcNetTcp(""), []);
  assert.deepEqual(parseProcNetTcp(HEAD), [], "the heading is not a socket");
  assert.deepEqual(parseProcNetTcp("0A 0A 0A 0A\n"), [], "too few columns");
  assert.deepEqual(parseProcNetTcp(table(row(0, "0100007F:0000", "0A", 1000, 1))), [], "port 0 is not a port");
  assert.deepEqual(parseProcNetTcp(table(row(0, "ZZZZZZZZ:0050", "0A", 1000, 1))), [], "an address that is not hex");
  assert.deepEqual(parseProcNetTcp(table(row(0, "0100007F:50", "0A", 1000, 1))), [], "a port that is not four hex digits");
  assert.deepEqual(parseProcNetTcp(table(row(0, "0100007F:0050", "06", 1000, 1))), [], "a closing socket is not listening");
  // 24 digits is neither an IPv4 nor an IPv6 address: the port is shown, and shown as open.
  assert.deepEqual(parseProcNetTcp(table(row(0, `${"0".repeat(16)}0100007F:0050`, "0A", 1000, 7))), [{ port: 80, reach: "network", inode: 7, uid: 1000 }]);
  assert.deepEqual(parseProcNetTcp(table(row(0, "0100007F:0050", "0A", "-", "x"))), [{ port: 80, reach: "machine", inode: 0, uid: null }], "an owner or a socket number that is not a number");
});

test("the socket table on a big-endian machine: the same address is printed the other way round", () => {
  const big = table(row(0, "7F000001:0BB8", "0A", 1000, 1));
  assert.equal(parseProcNetTcp(big, false)[0].reach, "machine", "127.0.0.1 as a big-endian machine prints it");
  assert.equal(parseProcNetTcp(big, true)[0].reach, "network", "read as little-endian it is 1.0.0.127, which is not this machine");
  assert.equal(parseProcNetTcp(table(row(0, `${"0".repeat(31)}1:0BB8`, "0A", 1000, 1)), false)[0].reach, "machine", "::1, big-endian");
  assert.equal(parseProcNetTcp(table(row(0, `${V6.one}:0BB8`, "0A", 1000, 1)), false)[0].reach, "network", "the little-endian ::1 is not ::1 on a big-endian machine");
});

// ───────────────────────────── the reader, on a stand-in for a Linux machine ─────────────────────────────

const cores: CpuTimes[] = [{ user: 1, nice: 0, sys: 0, idle: 9, irq: 0 }];
const fresh = (): HostState => ({ prevCpu: null, history: [], timer: null });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Program = [pid: number, name: string];
const psText = (rows: Program[]) => rows.map(([pid, name]) => `${String(pid).padStart(5)}     1  0.0  0.1  9000        00:07 ${name}`).join("\n") + "\n";
/** The dashboard is pid 4242, and it is called what Next.js calls its server, cut to 15 characters. */
const PROGRAMS: Program[] = [[700, "sshd"], [900, "node"], [950, "postgres"], [4242, "next-server (v1"]];

interface Box {
  lsof: string | null;
  tcp?: string | null;
  tcp6?: string | null;
  /** Open files by program: file number → what its link reads. A program not listed may not be looked at. */
  fds?: Record<number, Record<string, string>>;
  uid?: number | null;
  programs?: Program[];
  platform?: string;
}

function box(o: Box) {
  /** Every `/proc/net` file read and every folder of open files listed, in order. */
  const asked: string[] = [];
  const src: Sources = {
    platform: o.platform ?? "linux", pid: 4242, uid: o.uid === undefined ? 1000 : o.uid, littleEndian: true,
    dataDir: "/srv/phd/data", home: "/home/owner",
    now: () => 1_800_000_000_000,
    run: async (cmd, args) => {
      if (cmd === "ps") return args[1].startsWith("pid=,ppid") ? psText(o.programs ?? PROGRAMS) : "";
      if (cmd === "lsof" && args[0] === "-nP") return o.lsof;
      return "";
    },
    readText: async (file) => {
      if (file.startsWith("/proc/net/")) asked.push(file);
      if (file === "/proc/net/tcp") return o.tcp ?? null;
      if (file === "/proc/net/tcp6") return o.tcp6 ?? null;
      return file === "/proc/meminfo" ? "MemTotal: 1000 kB\nMemAvailable: 500 kB\n" : null;
    },
    readLink: async (file) => {
      // Any entry name is answered, numeric or not: the reader, not this stand-in, must skip the others.
      const m = /^\/proc\/(\d+)\/fd\/(.+)$/.exec(file);
      return m ? o.fds?.[Number(m[1])]?.[m[2]] ?? null : null;
    },
    listDir: async (dir) => {
      asked.push(dir);
      const m = /^\/proc\/(\d+)\/fd$/.exec(dir);
      const fds = m ? o.fds?.[Number(m[1])] : undefined;
      return fds ? Object.keys(fds) : null;
    },
    disk: async () => ({ totalBytes: 100, freeBytes: 50, dev: 1 }),
    hostname: () => "box", release: () => "r", arch: () => "x64",
    cpus: () => cores, loadavg: () => [0, 0, 0], totalmem: () => 1_024_000, uptime: () => 100,
  };
  return { src, asked };
}

async function read(o: Box) {
  const b = box(o);
  const snap = await collectHost(b.src, { state: fresh() });
  return {
    snap,
    rows: snap.ports.map((p) => [p.port, p.reach, p.pid, p.name]),
    opened: b.asked.filter((a) => a.endsWith("/fd")),
    net: b.asked.filter((a) => a.startsWith("/proc/net/")),
  };
}

test("the dashboard's own port, left out by lsof, is found in the kernel's table — and the dashboard is asked first", async () => {
  const r = await read({
    lsof: "p900\ncnode\nn127.0.0.1:5173\n",
    tcp: table(row(0, "0100007F:0BB8", "0A", 1000, 51001), row(1, "0100007F:1435", "0A", 1000, 51010)),
    fds: { 4242: { "0": "/dev/null", "1": "pipe:[77]", "21": "socket:[51001]" }, 900: { "5": "socket:[51010]" } },
  });
  assert.deepEqual(r.rows, [[3000, "machine", 4242, "next-server (v1"], [5173, "machine", 900, "node"]]);
  assert.equal(r.snap.ports[0].label, "This dashboard");
  assert.deepEqual(r.net, ["/proc/net/tcp", "/proc/net/tcp6"]);
  assert.deepEqual(r.opened, ["/proc/4242/fd"], "the dashboard's own open files answered it: no other program was looked at");
  assert.deepEqual(r.snap.unavailable, []);
});

test("a port lsof already reported is not looked up again", async () => {
  const r = await read({
    lsof: "p900\ncnode\nn127.0.0.1:5173\nn[::1]:5173\n",
    tcp: table(row(0, "0100007F:1435", "0A", 1000, 51010)),
    tcp6: table(row(0, `${V6.one}:1435`, "0A", 1000, 51011)),
    fds: { 900: { "5": "socket:[51010]", "6": "socket:[51011]" } },
  });
  assert.deepEqual(r.rows, [[5173, "machine", 900, "node"]]);
  assert.deepEqual(r.opened, [], "nothing was missing, so no program's open files were listed");
});

test("another account's port is shown, without looking into that account's programs", async () => {
  const tcp = table(row(0, "00000000:0016", "0A", 0, 51002));
  const r = await read({ lsof: "", tcp, fds: { 700: { "3": "socket:[51002]" } } });
  assert.deepEqual(r.rows, [[22, "network", null, OTHER_ACCOUNT]], "the port is open, so it is listed, though its program cannot be named");
  assert.equal(r.snap.ports[0].label, null);
  assert.deepEqual(r.opened, []);

  const asRoot = await read({ lsof: "", tcp, uid: 0, fds: { 700: { "3": "socket:[51002]" } } });
  assert.deepEqual(asRoot.rows, [[22, "network", 700, "sshd"]], "a dashboard that runs as root may look, and names it");
  assert.deepEqual(asRoot.opened, ["/proc/4242/fd", "/proc/700/fd"], "it stopped at the program that had the socket");
  const web = await read({
    lsof: "", uid: 0, tcp: table(row(0, "00000000:0050", "0A", 33, 51040)),
    programs: [[800, "nginx"], [4242, "next-server (v1"]], fds: { 800: { "6": "socket:[51040]" } },
  });
  assert.deepEqual(web.rows, [[80, "network", 800, "nginx"]], "root may look into an account that is neither its own nor the socket's");

  const noUid = await read({ lsof: "", tcp, uid: null, fds: { 700: { "3": "socket:[51002]" } } });
  assert.deepEqual(noUid.rows, [[22, "network", 700, "sshd"]], "where the account is not known, it looks");
});

test("a port of this account whose program is not found is still listed, and the search has an end", async () => {
  const many: Program[] = Array.from({ length: OWNER_PIDS + 50 }, (_, i): Program => [1000 + i, "worker"]);
  const tcp = table(row(0, "0100007F:2328", "0A", 1000, 51007));
  const r = await read({ lsof: "", tcp, programs: many });
  assert.deepEqual(r.rows, [[9000, "machine", null, OWNER_UNKNOWN]]);
  assert.equal(r.opened.length, OWNER_PIDS, "at most this many programs are looked at");
  assert.equal(r.opened[0], "/proc/4242/fd", "the dashboard first, even when ps did not list it");
  assert.equal(r.opened[1], "/proc/1000/fd", "then the others, lowest number first");

  // A program with a great many open files: only the first OWNER_FDS are read.
  const files = (hit: number) => Object.fromEntries(Array.from({ length: OWNER_FDS + 10 }, (_, i) => [String(i), i === hit ? "socket:[51007]" : "/dev/null"]));
  const within = await read({ lsof: "", tcp, fds: { 4242: files(OWNER_FDS - 1) } });
  assert.deepEqual(within.rows, [[9000, "machine", 4242, "next-server (v1"]]);
  const beyond = await read({ lsof: "", tcp, fds: { 4242: files(OWNER_FDS) } });
  assert.deepEqual(beyond.rows, [[9000, "machine", null, OWNER_UNKNOWN]]);
});

test("a link that only looks like a socket's is not one", async () => {
  const tcp = table(row(0, "0100007F:2328", "0A", 1000, 51007));
  const r = await read({ lsof: "", tcp, fds: { 4242: { "3": "/tmp/socket:[51007]", "4": "socket:[51007] (deleted)", "5": "socket:[510070]", "x": "socket:[51007]" } } });
  assert.deepEqual(r.rows, [[9000, "machine", null, OWNER_UNKNOWN]], "a file's path, a longer number and an entry that is not a file number do not match");
});

test("lsof did not run, the kernel's table did: the ports are listed and nothing is called missing", async () => {
  const tcp = table(row(0, "0100007F:0BB8", "0A", 1000, 51001), row(1, "00000000:0016", "0A", 0, 51002));
  const r = await read({ lsof: null, tcp, fds: { 4242: { "21": "socket:[51001]" } } });
  assert.deepEqual(r.rows, [[22, "network", null, OTHER_ACCOUNT], [3000, "machine", 4242, "next-server (v1"]]);
  assert.deepEqual(r.snap.unavailable, []);

  const neither = await read({ lsof: null });
  assert.deepEqual([neither.rows, neither.snap.unavailable], [[], ["Listening ports (the lsof command did not run)"]]);
  const empty = await read({ lsof: null, tcp: HEAD + "\n" });
  assert.deepEqual([empty.rows, empty.snap.unavailable], [[], []], "a table with no listener is an answer, not a failure");
});

test("where the kernel says open and lsof says this machine only, the open socket is listed too", async () => {
  const lsof = "p900\ncnode\nn127.0.0.1:8000\n";
  const tcp6 = table(row(0, `${V6.any}:1F40`, "0A", 1000, 51020));
  const other = await read({ lsof, tcp6, fds: { 950: { "7": "socket:[51020]" } } });
  assert.deepEqual(other.rows, [[8000, "machine", 900, "node"], [8000, "network", 950, "postgres"]], "two programs on one port: both rows");
  const same = await read({ lsof, tcp6, fds: { 900: { "7": "socket:[51020]" } } });
  assert.deepEqual(same.rows, [[8000, "network", 900, "node"]], "the same program: one row, and it is open");

  const wider = await read({ lsof: "p900\ncnode\nn*:8000\n", tcp: table(row(0, "0100007F:1F40", "0A", 1000, 51021)), fds: { 950: { "7": "socket:[51021]" } } });
  assert.deepEqual(wider.rows, [[8000, "network", 900, "node"]], "lsof already said open: a closed socket on the same port adds nothing");
  assert.deepEqual(wider.opened, []);
});

test("one port listed twice by the kernel with no owner found is one row, and open if either is", async () => {
  const r = await read({ lsof: "", tcp: table(row(0, "0100007F:2328", "0A", 1000, 51030)), tcp6: table(row(0, `${V6.any}:2328`, "0A", 1000, 51031)) });
  assert.deepEqual(r.rows, [[9000, "network", null, OWNER_UNKNOWN]]);
});

test("a Mac never reads /proc, and a light reading reads no port at all", async () => {
  const tcp = table(row(0, "0100007F:0BB8", "0A", 1000, 51001));
  const mac = await read({ platform: "darwin", lsof: "p900\ncnode\nn127.0.0.1:5173\n", tcp, fds: { 4242: { "21": "socket:[51001]" } } });
  assert.deepEqual(mac.rows, [[5173, "machine", 900, "node"]]);
  assert.deepEqual([mac.net, mac.opened], [[], []]);

  const b = box({ lsof: "", tcp, fds: { 4242: { "21": "socket:[51001]" } } });
  const light = await collectHost(b.src, { state: fresh(), light: true });
  assert.deepEqual([light.ports, b.asked], [[], []], "the sampler that keeps the history does not walk the socket table");
});

// ───────────────────────────── LIVE: a real program with such a name ─────────────────────────────

test("LIVE (Linux): a program whose name holds an unbalanced bracket is listed with the port it opened", { skip: os.platform() !== "linux" }, async () => {
  const code = [
    'process.title = "odd (v1";',
    'const s = require("node:net").createServer();',
    's.listen(0, "127.0.0.1", () => console.log(s.address().port));',
    "setTimeout(() => {}, 30000);",
  ].join(" ");
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("the stand-in program did not start")), 10_000);
      child.stdout!.once("data", (d: Buffer) => { clearTimeout(t); resolve(Number(String(d).trim())); });
    });
    assert.ok(port > 0 && port < 65536);
    await sleep(200);
    const snap = await collectHost(realSources(), { state: fresh(), top: 5000 });
    assert.ok(!snap.unavailable.some((u) => u.startsWith("Listening ports")), "the ports were read");
    const mine = snap.ports.find((p) => p.port === port);
    assert.ok(mine, `port ${port}, opened by a program called "odd (v1", is listed`);
    assert.deepEqual([mine!.pid, mine!.reach, mine!.name], [child.pid, "machine", "odd (v1"]);
  } finally {
    if (child.pid) try { process.kill(child.pid); } catch { /* already gone */ }
  }
});
