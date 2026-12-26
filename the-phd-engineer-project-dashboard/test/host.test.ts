/**
 * The machine view's reader (`src/lib/host/`): what the system prints, what is shown, and what
 * is never shown.
 *
 * >>> Where the sample text comes from, honestly:
 * - LINUX samples have the shape this build machine printed (`ps`, `lsof -F`, `/proc/meminfo`),
 *   with the values replaced.
 * - macOS samples are WRITTEN BY HAND in the format of the macOS manual pages (`vm_stat(1)`'s
 *   field names; `ps` with the executable's full path as its last column). They were not
 *   captured on a Mac: no Mac was available to this build.
 * - The tests marked LIVE run the real commands on whatever machine runs the suite. On the
 *   owner's Mac, `npm test` is therefore the first real check of the macOS side.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  LABELS, NAME_MAX, cleanName, cpuPercent, isLoopback, labelFor, macMemory, parseEtime, parseLsofCwd, parseLsofListen,
  parseMeminfo, parsePs, parsePsArgs, parseVmStat, programName, shortFolder, type CpuTimes,
} from "../src/lib/host/parse";
import {
  CLAUDE_MAX, HISTORY_MAX, collectHost, hostViewAvailable, realSources, startHostSampler, stopHostSampler,
  type HostState, type Sources,
} from "../src/lib/host/collect";

// A value that looks like a password, built at run time so no file in the repository holds one.
const SECRET = ["hunter", "2", "-", "not", "-", "a", "-", "real", "-", "pw", String(Date.now() % 1000)].join("");

const PS_LINUX = `
    1     0  0.2  0.0 10144    08:36:12 process_api
    2     0  0.0  0.0     0    08:36:12 kthreadd
   44     2  0.0  0.0     0    08:36:11 kworker/0:1H-kblockd
  406     1  3.1  2.4 402312    02:11:09 claude
 1290   406 12.5  1.0 165000       05:12 node
 1302     1  0.4  0.3  51200  3-02:01:05 redis-server
 1400     1  0.0  0.1  9000        00:07 python3
`;

const PS_MAC = `
    1     0   0.0  0.1  14320 12-03:44:10 /sbin/launchd
  512     1   1.2  0.9 152000 12-03:40:02 /System/Library/CoreServices/Finder.app/Contents/MacOS/Finder
 7001   512  42.0  3.5 590000    01:10:33 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
 7100     1   8.5  2.2 371000    03:22:10 /Users/owner/.local/share/claude/versions/2.4.1
 7200  7100   0.5  0.4  66000       45:02 /opt/homebrew/Frameworks/Python.framework/Versions/3.11/Resources/Python.app/Contents/MacOS/Python
 7300     1   0.2  0.1  20000    03:22:00 /opt/homebrew/opt/redis/bin/redis-server
 7400     1   0.1  0.6  91000    00:40:00 /opt/homebrew/bin/node
 9001  4242   0.0  0.0   1200       00:00 /bin/ps
`;

const ARGS_MAC = `
    1 /sbin/launchd
 7001 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --flag
 7100 /Users/owner/.local/share/claude/versions/2.4.1 --resume
 7200 /opt/homebrew/Frameworks/Python.framework/Versions/3.11/Resources/Python.app/Contents/MacOS/Python -m frappe.utils.bench_helper frappe serve --port 8000 --db-password=${SECRET}
 7300 /opt/homebrew/opt/redis/bin/redis-server 127.0.0.1:13000
 7400 /opt/homebrew/bin/node /Users/owner/site/server.js --api-key=${SECRET}
`;

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               51234.
Pages active:                            402118.
Pages inactive:                          380540.
Pages speculative:                         8120.
Pages throttled:                              0.
Pages wired down:                        120331.
Pages purgeable:                           9012.
"Translation faults":                 912345678.
Pages copy-on-write:                   12345678.
Pages zero filled:                    456789012.
Pages reactivated:                      1234567.
Pages purged:                            234567.
File-backed pages:                       300100.
Anonymous pages:                         490678.
Pages stored in compressor:              140200.
Pages occupied by compressor:             60210.
Decompressions:                          900100.
Compressions:                           1200300.
Pageins:                                4500600.
Pageouts:                                 12000.
Swapins:                                      0.
Swapouts:                                     0.
`;
const MAC_TOTAL = 16 * 1024 ** 3;

const LSOF_MAC = [
  "p7200", "cPython", "n*:8000",
  "p7300", "credis-server", "n127.0.0.1:13000", "n[::1]:13000",
  "p7001", "cGoogle\\x20Chrome", "n127.0.0.1:9222",
  "p7400", "cnode", "n127.0.0.1:3000", "n[::]:3000",
  "p8000", "cbroken", "nno-port-here", "n*:99999",
].join("\n");

const LSOF_CWD_MAC = ["p7100", "fcwd", "n/Users/owner/frappe-bench/apps/erp", "p7999", "fcwd", "nnot a path"].join("\n");

const MEMINFO = `MemTotal:       16473152 kB
MemFree:        15844796 kB
MemAvailable:   15926124 kB
Buffers:            1216 kB
Cached:           228700 kB
`;

const cores = (busy: number, idle: number, n = 4): CpuTimes[] =>
  Array.from({ length: n }, () => ({ user: busy, nice: 0, sys: 0, idle, irq: 0 }));

const freshState = (): HostState => ({ prevCpu: null, history: [], timer: null });

/** Stand in for a machine: the commands answer with the sample text. */
function fake(over: Partial<Sources> & { outputs?: Record<string, string | null> } = {}): Sources & { clock: { t: number }; cpuSeq: CpuTimes[][] } {
  const clock = { t: 1_800_000_000_000 };
  const cpuSeq: CpuTimes[][] = [cores(0, 1000)];
  const outputs: Record<string, string | null> = {
    "ps pid=,ppid=,pcpu=,pmem=,rss=,etime=,comm=": PS_MAC,
    "ps pid=,args=": ARGS_MAC,
    "vm_stat": VM_STAT,
    "lsof -nP": LSOF_MAC,
    "lsof -a": LSOF_CWD_MAC,
    ...(over.outputs ?? {}),
  };
  return {
    platform: "darwin", pid: 4242, uid: 501, littleEndian: true, dataDir: "/opt/phd/data", home: "/Users/owner",
    now: () => clock.t,
    run: async (cmd, args) => {
      const key = cmd === "ps" ? `ps ${args[1]}` : cmd === "lsof" ? `lsof ${args[0]}` : cmd;
      return key in outputs ? outputs[key] : null;
    },
    readText: async () => null,
    readLink: async () => null,
    listDir: async () => null,
    disk: async (folder) => (folder === "/opt/phd/data" ? { totalBytes: 500e9, freeBytes: 200e9, dev: 1 } : { totalBytes: 500e9, freeBytes: 200e9, dev: 1 }),
    hostname: () => "mac-mini", release: () => "25.1.0", arch: () => "arm64",
    cpus: () => cpuSeq[Math.min(cpuSeq.length - 1, 0)],
    loadavg: () => [1.5, 1.2, 0.9], totalmem: () => MAC_TOTAL, uptime: () => 1_046_650.7,
    ...over,
    clock, cpuSeq,
  };
}

test("elapsed time: every form ps prints, and nothing else", () => {
  assert.equal(parseEtime("05:12"), 312);
  assert.equal(parseEtime("08:36:12"), 8 * 3600 + 36 * 60 + 12);
  assert.equal(parseEtime("3-02:01:05"), 3 * 86400 + 2 * 3600 + 65);
  assert.equal(parseEtime("  00:07 "), 7);
  assert.equal(parseEtime("120:10"), 7210, "minutes may pass 59 when there is no hours field");
  for (const bad of ["", "12", "aa:bb", "1:2:3:4", "01:75:00", "00:99", "-1:00"]) assert.equal(parseEtime(bad), null, `"${bad}" is not a time`);
});

test("a program's name: the file name of a path, a Linux short name kept whole, never a control character", () => {
  assert.equal(programName("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), "Google Chrome");
  assert.equal(programName("/Users/owner/.local/share/claude/versions/2.4.1"), "2.4.1", "no folder, so no account name");
  assert.equal(programName("kworker/0:1H-kblockd"), "kworker/0:1H-kblockd", "a Linux name with a slash is not a path");
  assert.equal(programName("/usr/bin/node/"), "node");
  assert.equal(cleanName(" a" + String.fromCharCode(27) + "[31mb" + String.fromCharCode(7) + " "), "a[31mb");
  assert.equal(cleanName("x".repeat(500)).length, NAME_MAX);
  // A program can name itself anything, and the name is shown on a screen: no escape codes.
  const esc = String.fromCharCode(27);
  assert.equal(programName("ev" + esc + "[2Jil"), "ev[2Jil");
  assert.equal(parsePs(`  12   1  0.0  0.0  100  00:01 na${esc}me`)[0].name, "name");
  assert.equal(parsePs("  12   1  0.0  0.0  100  00:01 /opt/" + "y".repeat(300))[0].name.length, NAME_MAX);
});

test("ps on Linux: figures, kernel threads, and a line that is not a program is skipped", () => {
  const rows = parsePs("  PID  PPID %CPU %MEM   RSS     ELAPSED COMMAND\n" + PS_LINUX + "\n garbage line\n 77 x y\n");
  assert.equal(rows.length, 7);
  const claude = rows.find((r) => r.pid === 406)!;
  assert.deepEqual(claude, { pid: 406, ppid: 1, cpu: 3.1, mem: 2.4, rssBytes: 402312 * 1024, elapsedSec: 2 * 3600 + 11 * 60 + 9, name: "claude" });
  assert.equal(rows.find((r) => r.pid === 44)!.name, "kworker/0:1H-kblockd");
  assert.equal(rows.find((r) => r.pid === 1302)!.elapsedSec, 3 * 86400 + 2 * 3600 + 65);
  assert.equal(parsePs("  12   1  0,5  1,5  100  00:01 node")[0].cpu, 0.5, "a comma decimal is read, should a locale slip through");
  assert.deepEqual(parsePs(""), []);
});

test("ps on macOS: the last column is a path that may hold spaces", () => {
  const rows = parsePs(PS_MAC);
  assert.equal(rows.length, 8);
  assert.equal(rows.find((r) => r.pid === 7001)!.name, "Google Chrome");
  assert.equal(rows.find((r) => r.pid === 7200)!.name, "Python");
  assert.equal(rows.find((r) => r.pid === 1)!.elapsedSec, 12 * 86400 + 3 * 3600 + 44 * 60 + 10);
  assert.ok(rows.every((r) => !r.name.includes("/")), "no folder of the owner's disk is in any name");
});

test("the second ps reading: a pid and its whole command line, used only to choose a label", () => {
  const args = parsePsArgs(ARGS_MAC + "\n not a line\n  12\n");
  assert.equal(args.size, 6);
  assert.equal(args.get(7300), "/opt/homebrew/opt/redis/bin/redis-server 127.0.0.1:13000");
  assert.ok(args.get(7400)!.includes(SECRET), "the raw text does hold the password: that is why it stays inside the reader");
  assert.equal(parsePsArgs("").size, 0);
});

test("a label is one of a fixed list, whatever the command line holds", () => {
  const cases: [string, string | undefined, string | null][] = [
    ["claude", undefined, "Claude Code"],
    ["claude", "claude --resume", "Claude Code"],
    ["2.4.1", "/Users/owner/.local/share/claude/versions/2.4.1 --resume", "Claude Code"],
    ["node", "node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js", "Claude Code"],
    ["node", "/opt/homebrew/bin/node /opt/homebrew/bin/claude", "Claude Code"],
    ["vim", "vim claude", null],
    ["cat", "cat /tmp/claude", null],
    ["bench", "bench start", "Frappe"],
    ["Python", "/x/Python -m frappe.utils.bench_helper frappe serve --port 8000", "Frappe"],
    ["python3.11", "python3.11 /home/u/frappe-bench/env/bin/bench start", "Frappe"],
    ["node", "node /home/u/frappe-bench/apps/frappe/socketio.js", "Frappe"],
    ["gunicorn", "gunicorn -b 127.0.0.1:8000 frappe.app:application", "Frappe"],
    ["redis-server", "redis-server 127.0.0.1:13000", "Redis"],
    ["mariadbd", undefined, "MariaDB or MySQL"],
    ["mysqld", undefined, "MariaDB or MySQL"],
    ["postgres", "postgres -D /var/lib/postgres", "PostgreSQL"],
    ["next-server (v16.5.2)", "next-server (v16.5.2)", "Next.js"],
    ["node", "node node_modules/next/dist/bin/next start", "Next.js"],
    ["node", "node node_modules/.bin/vite", "Vite"],
    ["tailscaled", undefined, "Tailscale"],
    ["cloudflared", "cloudflared tunnel run", "Cloudflare Tunnel"],
    ["node", "node /Users/owner/the-phd-engineer/bin/cli.mjs sync", "phd agent"],
    ["node", "node server.js", null],
    ["node", undefined, null],
    ["Finder", "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder", null],
  ];
  for (const [name, args, want] of cases) assert.equal(labelFor(name, args), want, `${name} | ${args}`);
  // The ninth word and beyond are not read: a late word cannot change what a program is called.
  assert.equal(labelFor("node", "node a b c d e f g claude"), null);
  // Hostile command lines: the answer is null or a constant, never a piece of the input.
  const allowed = new Set<string | null>([null, ...LABELS]);
  for (const args of [`node --password=${SECRET}`, `python ${SECRET} frappe`, `sh -c ${SECRET}`, `node ${"x".repeat(5000)}`, `node <script>alert(1)</script>`, `bash claude;rm -rf /`, ``]) {
    for (const name of ["node", "python", "sh", "bash", "weird"]) assert.ok(allowed.has(labelFor(name, args)), `${name} | ${args.slice(0, 40)}`);
  }
});

test("vm_stat: the page size and the four fields that matter; a text without them is not memory", () => {
  const vm = parseVmStat(VM_STAT)!;
  assert.deepEqual(vm, { pageSize: 16384, free: 51234, active: 402118, inactive: 380540, wired: 120331, speculative: 8120, compressed: 60210 });
  const mem = macMemory(vm, MAC_TOTAL)!;
  assert.equal(mem.availableBytes, (51234 + 380540 + 8120) * 16384, "free + inactive + speculative");
  assert.equal(mem.usedBytes + mem.availableBytes, MAC_TOTAL);
  assert.ok(mem.usedBytes / MAC_TOTAL > 0.5 && mem.usedBytes / MAC_TOTAL < 0.65, "a Mac with plenty of cache is not shown as full");
  assert.equal(parseVmStat("Pages free: 10.\nPages active: 10.\n"), null, "no page size");
  assert.equal(parseVmStat(VM_STAT.replace(/^Pages inactive:.*$/m, "")), null, "a missing field is not guessed");
  assert.equal(parseVmStat(""), null);
  assert.equal(macMemory(vm, 0), null);
  assert.equal(macMemory({ ...vm, free: 10 ** 9 }, MAC_TOTAL)!.usedBytes, 0, "available is never more than the total");
});

test("/proc/meminfo: total and available, in bytes", () => {
  assert.deepEqual(parseMeminfo(MEMINFO), { totalBytes: 16473152 * 1024, availableBytes: 15926124 * 1024, usedBytes: (16473152 - 15926124) * 1024 });
  assert.equal(parseMeminfo("MemTotal: 100 kB\n"), null);
  assert.equal(parseMeminfo("nothing"), null);
});

test("listening ports: who can reach each one, one row per program and port, bad lines skipped", () => {
  assert.deepEqual(parseLsofListen(LSOF_MAC), [
    { pid: 7400, name: "node", port: 3000, reach: "network" },
    { pid: 7200, name: "Python", port: 8000, reach: "network" },
    { pid: 7001, name: "Google Chrome", port: 9222, reach: "machine" },
    { pid: 7300, name: "redis-server", port: 13000, reach: "machine" },
  ]);
  // The shape this build machine printed.
  assert.deepEqual(parseLsofListen("p382\ncenvironment-man\nn127.0.0.1:40921\np406\ncclaude\nn127.0.0.1:42599\nn127.0.0.1:28471\n"), [
    { pid: 406, name: "claude", port: 28471, reach: "machine" },
    { pid: 382, name: "environment-man", port: 40921, reach: "machine" },
    { pid: 406, name: "claude", port: 42599, reach: "machine" },
  ]);
  assert.deepEqual(parseLsofListen("n*:80\npabc\nn*:81\n"), [], "a socket with no program before it is not listed");
  assert.equal(parseLsofListen("p9\ncx\nn192.168.1.20:5000 (LISTEN)\n")[0].reach, "network", "an address on the network is open to it");
  for (const a of ["127.0.0.1", "127.8.9.1", "[::1]", "::1", "localhost"]) assert.equal(isLoopback(a), true, a);
  for (const a of ["*", "0.0.0.0", "[::]", "192.168.1.20", "100.64.0.3", "1270.0.0.1"]) assert.equal(isLoopback(a), false, a);
});

test("the folder a program works in: read by pid, shown without the home folder's path", () => {
  assert.deepEqual([...parseLsofCwd(LSOF_CWD_MAC)], [[7100, "/Users/owner/frappe-bench/apps/erp"]]);
  assert.equal(shortFolder("/Users/owner/frappe-bench", "/Users/owner"), "~/frappe-bench");
  assert.equal(shortFolder("/Users/owner", "/Users/owner/"), "~");
  assert.equal(shortFolder("/Users/owner2/x", "/Users/owner"), "/Users/owner2/x", "another account's folder is not shortened");
  assert.equal(shortFolder("/srv/bench", "/"), "/srv/bench");
});

test("processor use is what happened between two readings", () => {
  assert.equal(cpuPercent(null, cores(10, 90)), null, "the first reading has nothing to compare with");
  assert.equal(cpuPercent(cores(0, 0), cores(25, 75)), 25);
  assert.equal(cpuPercent(cores(100, 100), cores(100, 300)), 0);
  assert.equal(cpuPercent(cores(100, 100), cores(300, 100)), 100);
  assert.equal(cpuPercent(cores(50, 50), cores(40, 60)), null, "counters that went backwards are not a figure");
  assert.equal(cpuPercent(cores(50, 50), cores(80, 40)), null, "idle time that went backwards (the machine slept) is not 150%");
  assert.equal(cpuPercent(cores(50, 50), cores(10, 60)), null);
  assert.equal(cpuPercent(cores(1, 1, 4), cores(2, 2, 8)), null, "a different number of cores");
  assert.equal(cpuPercent(cores(5, 5), cores(5, 5)), null, "no time passed");
});

test("a Mac, end to end on sample text: figures, labels, ports, Claude's folder — and no argument anywhere", async () => {
  const src = fake();
  const snap = await collectHost(src, { state: freshState() });
  assert.deepEqual(snap.unavailable, []);
  assert.deepEqual(snap.machine, { hostname: "mac-mini", platform: "darwin", release: "25.1.0", arch: "arm64", cores: 4, uptimeSec: 1_046_650 });
  assert.equal(snap.memory!.availableBytes, (51234 + 380540 + 8120) * 16384);
  assert.equal(snap.programCount, 7, "eight lines of ps, less the ps this reader started itself");
  assert.equal(snap.programs[0].name, "Google Chrome", "the busiest program is first");
  const by = new Map(snap.programs.map((p) => [p.pid, p]));
  assert.equal(by.get(7100)!.label, "Claude Code");
  assert.equal(by.get(7200)!.label, "Frappe");
  assert.equal(by.get(7300)!.label, "Redis");
  assert.equal(by.get(7400)!.label, null);
  assert.deepEqual(snap.claude, [{ pid: 7100, cpu: 8.5, rssBytes: 371000 * 1024, elapsedSec: 3 * 3600 + 22 * 60 + 10, folder: "~/frappe-bench/apps/erp" }]);
  assert.deepEqual(snap.ports.map((p) => [p.port, p.reach, p.name, p.label]), [
    [3000, "network", "node", null],
    [8000, "network", "Python", "Frappe"],
    [9222, "machine", "Google Chrome", null],
    [13000, "machine", "redis-server", "Redis"],
  ]);
  assert.deepEqual(snap.disks, [{ what: "Dashboard data", totalBytes: 500e9, freeBytes: 200e9 }], "one disk is shown once");
  const text = JSON.stringify(snap);
  assert.ok(!text.includes(SECRET), "a password on a command line never reaches the answer");
  for (const piece of ["--db-password", "--api-key", "server.js", "--resume", "bench_helper", "/Users/owner"]) assert.ok(!text.includes(piece), `"${piece}" came from a command line or a home path`);
});

test("the helper commands this reader starts are not listed as the machine's activity", async () => {
  const snap = await collectHost(fake(), { state: freshState(), top: 100 });
  assert.equal(snap.programs.some((p) => p.pid === 9001), false, "its own ps, a child of the dashboard, is left out");
  const other = await collectHost(fake({ pid: 1 }), { state: freshState(), top: 100 });
  assert.equal(other.programs.some((p) => p.pid === 9001), true, "somebody else's ps is activity like any other");
  assert.equal(other.programs.find((p) => p.pid === 1)!.label, "This dashboard");
});

test("a machine that answers nothing still gets an answer, and says what is missing", async () => {
  const dead = fake({ run: async () => null, disk: async () => null });
  const snap = await collectHost(dead, { state: freshState() });
  assert.deepEqual(snap.unavailable, ["The list of programs", "Memory figures", "Disk space", "Listening ports (the lsof command did not run)"]);
  assert.deepEqual([snap.programs, snap.ports, snap.claude, snap.disks, snap.memory, snap.programCount], [[], [], [], [], null, 0]);
  assert.equal(snap.machine.cores, 4);
  const noPorts = await collectHost(fake({ outputs: { "lsof -nP": "" } }), { state: freshState() });
  assert.deepEqual([noPorts.ports, noPorts.unavailable], [[], []], "lsof ran and found nothing: that is an answer, not a failure");
  const junk = await collectHost(fake({ outputs: { "ps pid=,ppid=,pcpu=,pmem=,rss=,etime=,comm=": "nonsense\n", "vm_stat": "nonsense", "lsof -nP": "nonsense" } }), { state: freshState() });
  assert.deepEqual(junk.unavailable, ["The list of programs", "Memory figures"]);
});

test("at most twenty Claude programs are listed, and only they are asked for a folder", async () => {
  const many = Array.from({ length: CLAUDE_MAX + 5 }, (_, i) => `${100 + i} 1 0.1 0.1 1000 00:10 claude`).join("\n");
  const asked: string[][] = [];
  const src = fake({ outputs: { "ps pid=,ppid=,pcpu=,pmem=,rss=,etime=,comm=": many + "\n 900 1 0.0 0.0 10 00:01 node\n", "ps pid=,args=": "" } });
  const run = src.run;
  src.run = async (cmd, args) => { if (cmd === "lsof" && args[0] === "-a") asked.push(args); return run(cmd, args); };
  const snap = await collectHost(src, { state: freshState() });
  assert.equal(snap.claude.length, CLAUDE_MAX);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].slice(0, 4), ["-a", "-d", "cwd", "-p"]);
  assert.match(asked[0][4], /^\d+(,\d+)*$/, "only numbers reach the command line");
  assert.equal(asked[0][4].split(",").length, CLAUDE_MAX);
  assert.ok(!asked[0][4].split(",").includes("900"));
});

test("the history: one point per reading, none for a reading seconds later, never more than two hours", async () => {
  const state = freshState();
  const src = fake();
  src.cpuSeq.length = 0;
  let n = 0;
  src.cpus = () => cores(n * 30, n * 70);
  const read = async (aheadMs: number) => { src.clock.t += aheadMs; n++; return collectHost(src, { state, light: true }); };
  const first = await read(0);
  assert.equal(first.history.length, 1);
  assert.deepEqual(first.history[0], { at: src.clock.t, load: 1.5, cpu: null, mem: Math.round((1 - ((51234 + 380540 + 8120) * 16384) / MAC_TOTAL) * 1000) / 10, claude: 1 });
  assert.equal((await read(2_000)).history.length, 1, "a second look two seconds later adds no point");
  const third = await read(30_000);
  assert.equal(third.history.length, 2);
  assert.equal(third.history[1].cpu, 30, "30 busy in every 100 since the reading before");
  assert.deepEqual([third.ports, third.disks, third.claude[0].folder], [[], [], null], "a light reading skips ports, disks and folders");
  for (let i = 0; i < HISTORY_MAX + 20; i++) await read(30_000);
  assert.equal(state.history.length, HISTORY_MAX);
  assert.equal(state.history[state.history.length - 1].at, src.clock.t, "the newest point is kept, the oldest dropped");
  assert.ok(state.history.every((p, i, a) => i === 0 || p.at > a[i - 1].at));
});

test("the sampler: starting twice is once, it adds points by itself, and it stops", async () => {
  const state = freshState();
  const src = fake();
  src.now = () => (src.clock.t += 30_000);
  startHostSampler(5, () => src, state);
  const timer = state.timer;
  startHostSampler(5, () => src, state);
  assert.equal(state.timer, timer, "the second start changed nothing");
  // Until two points are there, not for a fixed time: on a busy computer a 5 ms timer can be 80 ms late.
  for (const until = Date.now() + 5_000; state.history.length < 2 && Date.now() < until;) await new Promise((r) => setTimeout(r, 5));
  stopHostSampler(state);
  assert.equal(state.timer, null);
  const had = state.history.length;
  assert.ok(had >= 2, `points were added without a request (${had})`);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(state.history.length, had, "nothing is added after stop");
});

test("where there is a machine to show: macOS and Linux, never Cloud Run", () => {
  const saved = process.env.K_SERVICE;
  try {
    delete process.env.K_SERVICE;
    assert.deepEqual(["darwin", "linux", "win32", "freebsd"].map((p) => hostViewAvailable(p)), [true, true, false, false]);
    process.env.K_SERVICE = "phd";
    assert.deepEqual(["darwin", "linux"].map((p) => hostViewAvailable(p)), [false, false]);
  } finally {
    if (saved === undefined) delete process.env.K_SERVICE; else process.env.K_SERVICE = saved;
  }
});

// ───────────────────────────── LIVE: the real commands on this machine ─────────────────────────────

const live = os.platform() === "darwin" || os.platform() === "linux";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stop = (child: ChildProcess) => { if (child.pid) try { process.kill(child.pid); } catch { /* already gone */ } };

test("LIVE: this machine answers — programs, memory, this process, and a port it opened itself", { skip: !live }, async () => {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  try {
    const snap = await collectHost(realSources(), { state: freshState(), top: 5000 });
    assert.ok(!snap.unavailable.includes("The list of programs"), "ps ran");
    assert.ok(!snap.unavailable.includes("Memory figures"), "the memory figures were read");
    assert.ok(snap.machine.cores > 0 && snap.programCount > 0);
    assert.ok(snap.memory!.totalBytes > 0 && snap.memory!.usedBytes >= 0 && snap.memory!.availableBytes <= snap.memory!.totalBytes);
    const me = snap.programs.find((p) => p.pid === process.pid);
    assert.ok(me, "the process running this test is in the list");
    assert.equal(me!.label, "This dashboard");
    assert.ok(snap.disks.length >= 1 && snap.disks[0].totalBytes > 0);
    if (snap.unavailable.some((u) => u.startsWith("Listening ports"))) {
      console.log("# lsof did not run on this machine: the port check is skipped");
    } else {
      const mine = snap.ports.find((p) => p.port === port);
      assert.ok(mine, `port ${port}, opened by this test, is listed`);
      assert.deepEqual([mine!.pid, mine!.reach, mine!.label], [process.pid, "machine", "This dashboard"]);
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("LIVE: a password on a real command line is never in the answer", { skip: !live }, async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", "--", `--password=${SECRET}`], { stdio: "ignore" });
  try {
    await sleep(300);
    const snap = await collectHost(realSources(), { state: freshState(), top: 5000 });
    const row = snap.programs.find((p) => p.pid === child.pid);
    assert.ok(row, "the program with the password on its command line is in the list");
    assert.equal(row!.label, null);
    assert.ok(!row!.name.includes("password"));
    const text = JSON.stringify(snap);
    assert.ok(!text.includes(SECRET), "the password is nowhere in the answer");
    assert.ok(!text.includes("--password"), "nor is the argument's name");
  } finally {
    stop(child);
  }
});

test("LIVE: a running program called claude is found, with the folder it works in", { skip: !live }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "phd-host-")));
  const work = path.join(dir, "frappe-bench");
  fs.mkdirSync(work);
  const script = path.join(dir, "claude");
  fs.writeFileSync(script, "setTimeout(() => {}, 30000);\n");
  const child = spawn(process.execPath, [script], { cwd: work, stdio: "ignore" });
  try {
    await sleep(300);
    const src = realSources();
    const snap = await collectHost({ ...src, home: dir }, { state: freshState() });
    const found = snap.claude.find((c) => c.pid === child.pid);
    assert.ok(found, "the stand-in for Claude Code is listed");
    assert.equal(found!.folder, "~/frappe-bench", "its folder, with the home folder written as ~");
    assert.ok(found!.elapsedSec !== null && found!.elapsedSec < 60);
  } finally {
    stop(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
