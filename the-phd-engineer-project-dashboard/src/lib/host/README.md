# `src/lib/host/` — the machine this dashboard runs on

**What this folder is.** When the dashboard is hosted on a machine of the owner's (a Mac mini
under a desk, a rented server), this folder reads that machine: processor load, memory, disk
space, the busiest programs, the ports that are listening, and the Claude Code programs that are
running, with the folder each one works in. The owner asked for it on 16 Dec 2026: to see from a
phone, while travelling, what the Mac mini and Claude are doing.

The full design is `docs/designs/macmini-remote.md`. This README is the map.

It uses **no package**. Everything comes from `node:os`, `fs.statfs`, and commands the system
already has: `ps` and `lsof` on both systems, `vm_stat` on macOS, and on Linux the files
`/proc/meminfo`, `/proc/net/tcp` and `/proc/net/tcp6`. On Windows, and on Cloud Run (where "the machine" is a borrowed container), there is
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
- **A person, never a token.** The reader has no idea who the caller is, so the one route that
  serves it (`src/app/api/host/route.ts`) asks `person(req, "admin")`: a signed-in person with
  the admin permission. An API token is refused even when it carries that permission. A token
  lives in a file on some computer and in an agent's settings; if it leaks, it must not be able
  to draw a map of this machine.
- **Only where sign-in is required.** `hostAnswer()` in `service.ts` reads nothing unless
  `authRequired()` is true (a hosted start, or `PHD_AUTH=required`). Without sign-in the
  dashboard trusts a browser header that any program can send, and it answers other devices on
  the same network by the machine's address. That is acceptable for a list of tasks. It is not
  acceptable for a list of what runs on the machine and which ports are open. The answer then is
  `{ available: false, reason: "sign-in" }` with a sentence saying how to turn sign-in on, and
  the navigation shows no Machine entry (`machineViewOn()` in `lib/runtime.ts`).
- **The answer is never cached** (`cache-control: no-store`): a tunnel or a proxy in front of the
  machine must not keep a reading and hand it to the next caller.

## Files

| File | What it does | Who imports it |
|------|--------------|----------------|
| `parse.ts` | **The parsers and the label list.** Pure functions, no process started, and none of them throws: `parsePs` and `parsePsArgs` (the two `ps` readings), `programName`, `cleanName`, `parseEtime`, `labelFor` + `LABELS`, `parseVmStat` + `macMemory` (macOS memory), `parseMeminfo` (Linux memory), `parseLsofListen` (listening ports and who can reach each), `parseLsofCwd` (a program's working folder), `isLoopback`, `cpuPercent`, `shortFolder`. | `collect.ts`, the tests; its types by `types.ts` |
| `types.ts` | The shape of one answer (`HostSnapshot` and its parts). Types only, so a client component may import it. | `collect.ts`, the route and the screen |
| `collect.ts` | **The reader** (server only). `collectHost(src, opts)` makes one reading and never throws: what could not be read is named in `unavailable`. `Sources` is everything it asks the machine, as an interface, so a test can stand in for a Mac. `startHostSampler` / `stopHostSampler` keep a short history going (one light reading every 30 seconds, at most 240 points, about two hours, in memory only). `hostViewAvailable()` says whether there is a machine to show. | the route under `src/app/api/` (next build step) |
| `available.ts` | `hostViewAvailable()`: macOS or Linux, and not Cloud Run. A file of its own so that `lib/runtime.ts` can ask without pulling in the reader. | `collect.ts` (re-exported), `service.ts`, `lib/runtime.ts` |
| `link.ts` | `linkSessions(claude, sessions, here)`: pure. For each running Claude program, the latest synced session **from this machine** whose folder is the program's folder. The title is put on one line and cut at 120 characters. | `service.ts` |
| `service.ts` | **What the route answers** (server only). `hostAnswer()`: refuses where the platform has nothing true to show or sign-in is not required, otherwise starts the history sampler, takes a reading through `readHost()` and adds the session links. Never throws for a missing session list: the reading is still shown. | `src/app/api/host/route.ts` |
| `view.ts` | **The Machine screen's rules**, pure and safe in the browser: when a figure is high (`levelOf`, `loadLevel`, `worst`), time and chart helpers (`duration`, `sparkPoints`, `historySpan`), `networkPorts`, `claudeRows`, `isHostAnswer` (is this body really the route's answer?), and what the screen holds between two requests (`arrive`, `keepsAsking`). | `src/components/host/MachineView.tsx` |

## The screen

`/machine` (`src/app/machine/page.tsx`, `src/components/host/MachineView.tsx`) is laid out for a
phone first. It asks `GET /api/host` every 5 seconds while the tab is in view, one request at a
time. The component only draws; its rules are functions in `view.ts`:

- **A refusal clears the reading.** If the person signed out in another tab, or lost the admin
  permission, the figures leave the screen and the reason is said in words. The timer stops; the
  screen asks once more when the tab comes back into view.
- **A failed request keeps the reading** and says the figures are old, with the time they were
  read. A body that is not the route's answer (a tunnel's own error page sent with a 200) counts
  as a failed request and is never drawn as an empty machine.
- **A warning is a word, not only a colour**: "High" from 75%, "Very high" from 90%. The
  processor is judged by its share in use and by its load per core, whichever is worse.
- **A port another device can reach is flagged**, with a count above the list.
- **The navigation offers the entry only where it leads somewhere** (`navVisible.ts`, read by
  the sidebar and the command palette). Hiding it protects nothing; the route does.

## Many viewers, one reading

`readHost()` in `collect.ts` is what a request calls, not `collectHost()`. People who ask at the
same moment share one reading, and a reading younger than two seconds (`REUSE_MS`) is handed out
again. A phone, a laptop and a second tab that all refresh every few seconds then cost the
machine one `ps` and one `lsof`, not three. If the clock is set back, the kept reading is dropped
instead of being served for hours.

## A Claude program and its session

The link is by **folder**, and the screen must say so: it is "the latest session synced from this
machine in this folder", not "this program's session". The system does not tell us which session
file a program has open in a way that is safe to read, and two Claude programs in one folder get
the same link. "This machine" means the devices whose registered host name equals `os.hostname()`
(letter case ignored), so a session synced from a laptop that happens to use the same folder path
is not shown as running here.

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

## Listening ports: two sources on Linux

`lsof` names the program behind each port and is the only source on a Mac. On Linux it is not
enough, for two reasons found by running the built app:

- `lsof` (4.95) finds a program's name between the brackets of `/proc/<pid>/stat` and **skips a
  program whose own name holds an opening bracket with no closing one**. Next.js names its
  server `next-server (v16…)`, which the system cuts to 15 characters, so the dashboard's own
  port was missing from its own list.
- Without administrator rights it lists only the programs of its own account.

So on Linux `portsOf()` in `collect.ts` also reads the kernel's own table (`parseProcNetTcp` in
`parse.ts`), which has every listening socket of every account, and adds what `lsof` left out:

- **A port the kernel lists is shown even when its program cannot be named.** It reads
  "Another account's program" or "Program not identified". A list of open ports that hid the
  ones it could not explain would be the wrong way round.
- **An address that cannot be read as "this machine only" is shown as open to the network.**
  Calling an open port closed is the dangerous mistake.
- **Naming the owner means reading other programs' open-file links** (`/proc/<pid>/fd`, the
  link's name only, never a file). The dashboard's own process is asked first, so its own port
  costs one folder. Another account's programs are not looked at unless the dashboard runs as
  root. The search stops when every socket has an owner, after 400 programs, and after 1,024
  open files in one program.
- **Where the kernel says open and `lsof` says this machine only, both rows are shown.**
- If `lsof` is not installed (common on a small Linux server), the ports still come from the
  kernel's table.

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
- **The route** (`test/hostApi.test.ts`, 7 tests, two against the real machine): nobody gets 401,
  a member 403, an admin token 403; without sign-in and on Cloud Run nothing is read; a signed-in
  admin gets the reading with `no-store`, and a made-up token on a real program's command line is
  nowhere in the answer, nor is the data folder's path. Each of these protections was removed
  once on purpose, 17 ways, and a test failed every time. **Not run:** a real sign-in through a
  browser against a hosted start; the tests sign the caller the way the proxy does.
- **A real start with a real sign-in** (Linux, the built app, bound to 127.0.0.1, hosted mode,
  SQLite file, files on disk, as the Mac kit will start it). Nobody: `/api/host` 401, `/machine`
  sent to the sign-in page. After creating the owner with the setup code: `/api/host` 200,
  `no-store`, about 2 KB, 12 of 98 programs; `/machine` 200 with the navigation entry in the
  page. An admin API token made by that owner: 403 `person_required` on `/api/host`, 200 on
  `/api/projects`. 33 seconds later the history had two points and a processor figure. After
  signing out, the old cookie got 401. A second start without sign-in: `/api/host` answered
  `available: false, reason: "sign-in"` with no reading, and no page offered the entry.
- **Found by that run, and fixed in the commit after it: on Linux `lsof` (4.95) leaves out any
  program whose name holds an opening bracket without its closing one**, the dashboard's own
  server among them. Five stand-in programs confirmed the cause (a plain name, a space and a
  closed bracket are listed; an open bracket is not). See "Listening ports: two sources on
  Linux" above. `test/hostPorts.test.ts` (13 tests) holds the rules; its live test starts a real
  program called `odd (v1` and finds its port, and fails on this machine when the kernel's table
  is switched off. The real start, repeated: 5 ports where there were 3, the server's own among
  them as "This dashboard", this machine only. **macOS has no `/proc`; whether its `lsof` has
  the same gap was not checked.** On a Mac the list is `lsof`'s alone.
- **Not seen in a browser.** No test browser can be installed on the build machine. The page was
  built, served and fetched, and its rules are tested, but nobody has looked at it.
- **Known limits.** On a Mac, without administrator rights `lsof` lists only the ports of
  programs run by the same account, so a database started by the system may be missing from the
  port list. On Linux such a port is listed, without its program's name. The IPv6 sample lines
  in the tests are written by hand (the build machine had none to copy), and so are the
  big-endian ones. In a container the list is the container's. How Claude Code is installed changes what its program is
  called; the labels cover a program named `claude`, a runtime started on a file named `claude`
  or on the `@anthropic-ai/claude-code` package, and a program file under `claude/versions/`.
