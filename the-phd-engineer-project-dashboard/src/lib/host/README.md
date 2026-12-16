# `src/lib/host/` — the machine this dashboard runs on

**What this folder is.** When the dashboard is hosted on a machine of the owner's (a Mac mini
under a desk, a rented server), this folder reads that machine: processor load, memory, disk
space, the busiest programs, the ports that are listening, and the Claude Code programs that are
running, with the folder each one works in. The owner asked for it on 16 Dec 2026: to see from a
phone, while travelling, what the Mac mini and Claude are doing.

The full design is `docs/designs/macmini-remote.md`. This README is the map.

It uses **no package**. Everything comes from `node:os`, `fs.statfs`, and commands the system
already has: `ps` and `lsof` on both systems, `vm_stat` on macOS, the file `/proc/meminfo` on
Linux. On Windows, and on Cloud Run (where "the machine" is a borrowed container), there is
nothing true to show, and `hostViewAvailable()` says so.

## The one rule to know

**A program's command-line arguments never leave `parse.ts`.** Arguments hold passwords, tokens
and private paths (`--db-password=…`, `--api-key=…`). The reader does read them, because a
Frappe bench or Claude Code is often only recognisable by them, but they are used for one thing:
choosing a label from the fixed list `LABELS`. `labelFor` returns one of those constants or
`null`, never a piece of what it read. The arguments are not returned, not kept between calls and
not logged. What is shown for a program is its file name (the folder is dropped, since on macOS
it holds the account's name), a label from the list, and figures.

Three more rules follow from the same care:

- **No shell.** Commands are started with `execFile`, a fixed `PATH` of system folders, a
  4-second limit and a 4 MB limit. The only values that reach a command line are process ids the
  system itself reported, as digits.
- **A name is cleaned before it is shown.** A program can name itself anything; control
  characters are removed and the name is cut at 64 characters.
- **Whoever calls this must have checked who is asking.** This folder has no idea who the caller
  is. The route that serves it must require a signed-in admin (`guard(req, "admin")`).

## Files

| File | What it does | Who imports it |
|------|--------------|----------------|
| `parse.ts` | **The parsers and the label list.** Pure functions, no process started, and none of them throws: `parsePs` and `parsePsArgs` (the two `ps` readings), `programName`, `cleanName`, `parseEtime`, `labelFor` + `LABELS`, `parseVmStat` + `macMemory` (macOS memory), `parseMeminfo` (Linux memory), `parseLsofListen` (listening ports and who can reach each), `parseLsofCwd` (a program's working folder), `isLoopback`, `cpuPercent`, `shortFolder`. | `collect.ts`, the tests; its types by `types.ts` |
| `types.ts` | The shape of one answer (`HostSnapshot` and its parts). Types only, so a client component may import it. | `collect.ts`, the route and the screen |
| `collect.ts` | **The reader** (server only). `collectHost(src, opts)` makes one reading and never throws: what could not be read is named in `unavailable`. `Sources` is everything it asks the machine, as an interface, so a test can stand in for a Mac. `startHostSampler` / `stopHostSampler` keep a short history going (one light reading every 30 seconds, at most 240 points, about two hours, in memory only). `hostViewAvailable()` says whether there is a machine to show. | the route under `src/app/api/` (next build step) |

## What a reading holds

- **Machine**: name, system, version, processor type, cores, time since start.
- **Processor**: the load averages, and the percentage in use since the reading before (so the
  first reading after a start has none).
- **Memory**: total, in use, available. On macOS "available" is free + inactive + speculative
  pages from `vm_stat`: `os.freemem()` there counts only untouched pages and would show every Mac
  as nearly full. The figure can differ a little from Activity Monitor's.
- **Disks**: the disk holding the dashboard's data, and the home folder's disk when it is another.
- **Programs**: the 12 busiest, each with name, label, processor, memory and running time.
- **Ports**: each listening TCP port, the program behind it, and its reach: `machine` (only this
  machine can connect) or `network` (other devices can). An open port the owner did not expect is
  the thing to notice.
- **Claude**: each running Claude Code program (at most 20) with its working folder, the home
  folder written as `~`.
- **History**: load, processor, memory and the number of Claude programs over the last two hours.

A light reading (the sampler's) skips ports, disks and folders: those need `lsof`, which is the
slow part, and a history point does not use them.

## What was run, and what was not

- **Run on Linux** (the build machine): every test in `test/host.test.ts`, three of them against
  the real machine. One starts a program with a made-up password on its command line and checks
  the password is nowhere in the answer; one starts a stand-in named `claude` and checks it is
  found with its folder; one opens a port and checks it is listed as reachable from this machine
  only. One full reading took about 33 ms there with 95 programs running, a light one about
  10 ms, and the answer was about 2 KB.
- **Not run on a Mac.** No Mac was available. The macOS sample text in the tests was written by
  hand in the format the macOS manual pages document (`vm_stat(1)`'s field names; `ps` printing
  the program's full path), not captured from a real Mac. On the owner's Mac, `npm test` runs the
  three live tests for real: that is the first true check of the macOS side.
- **Known limits.** Without administrator rights `lsof` lists only the ports of programs run by
  the same account, so a database started by the system may be missing from the port list. In a
  container the list is the container's. How Claude Code is installed changes what its program is
  called; the labels cover a program named `claude`, a runtime started on a file named `claude`
  or on the `@anthropic-ai/claude-code` package, and a program file under `claude/versions/`.
