# The dashboard on a Mac mini, watched from a phone

Research and build plan, 16 December 2026. It adds to `macmini.md` and `local-data.md`; it does
not replace them.

## What the owner asked for

Install the dashboard on a Mac mini and host it there, not in the cloud. From a phone, while
travelling, see what the Mac is doing (system activity) and what Claude is doing on it. Their
example: a local Frappe setup that Claude is working on. Keep the cloud bill as small as it can be.

## What that needs

| Need | Today | Gap |
| --- | --- | --- |
| Data on the Mac's own disk | The database is Firestore, or `memory` (nothing saved) | A local database. `local-data.md` chose SQLite through `node:sqlite` |
| Files on the Mac's own disk | The `fs` object store | None (a setting says the disk is durable) |
| Claude activity | Sessions, turns and tool calls arrive from `phd` hooks | None. The agent on the Mac posts to the dashboard on the same Mac |
| System activity | Nothing | New: load, memory, disk, the busiest programs, the ports that are listening |
| Reach from a phone | `macmini.md` designs a public name through Cloudflare Tunnel | Add a private option that puts nothing on the public internet |
| Start by itself after a restart | The prototype had the launchd jobs | **Done:** the kit is `deploy/macmini/` |

## What public projects do

Read on 16 December 2026: each project's README on GitHub, and the star count and licence from
GitHub's search API. Nothing was installed or run. A licence that is AGPL, GPL or LGPL means the
ideas were read and no code was taken.

| Project | Licence | What it is | What was taken from it |
| --- | --- | --- | --- |
| [hoangsonww/Claude-Code-Agent-Monitor](https://github.com/hoangsonww/Claude-Code-Agent-Monitor) | MIT | A dashboard for coding-agent sessions, fed by hooks and by reading transcripts. Keeps its data in a local SQLite file. Listens on 127.0.0.1 unless told otherwise, and uses tokens when it is opened up | The same shape as this dashboard's Claude side. Confirms SQLite and loopback-first. Its README does not describe CPU, memory or process figures |
| [henrygd/beszel](https://github.com/henrygd/beszel) | MIT | A small monitoring hub with an agent on each machine: CPU, memory, disk, network, load, temperature, alerts | The list of figures worth showing, and that a small history is enough |
| [nicolargo/glances](https://github.com/nicolargo/glances) | LGPL-3.0 | A system monitor with a web mode. Its README says the web server listens on 127.0.0.1 by default and that its API is not protected by default | Which figures matter. A warning: a monitor's API must sit behind the app's sign-in |
| [y49/tlive](https://github.com/y49/tlive) | MIT | Remote approvals and live monitoring of agent sessions through chat apps or a web terminal. Its README warns that its tunnel exposes full terminal access | A view that only reads is far safer to expose than a terminal. This plan adds no remote terminal |
| [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) | AGPL-3.0-or-later | A phone-friendly web UI that finds every session in the `~/.claude` folder | The phone layout matters as much as the data |
| [anderspitman/awesome-tunneling](https://github.com/anderspitman/awesome-tunneling) | list | A maintained list of ways to reach a machine behind a home router | The two candidates below |

Found by the same searches, not read, so nothing here rests on them: netdata, exelban/stats,
sebhildebrandt/systeminformation, louislam/uptime-kuma, ccusage,
Claude-Code-Usage-Monitor, cloudflared, tailscale.

None of the projects read puts a project dashboard, Claude activity and the machine's own
figures in one self-hosted app. That combination is what is built here.

## Reaching it from a phone

| | Private network (Tailscale Serve) | Public name (Cloudflare Tunnel) |
| --- | --- | --- |
| Who can open the address | Only devices signed in to your own Tailscale network | Anyone on the internet; the app's sign-in is the lock |
| On the phone | The Tailscale app, signed in once | Nothing but a browser |
| Needs | A Tailscale account; HTTPS certificates switched on for the network | A Cloudflare account and a domain name on it |
| Opens a port on the router | No | No |
| Cost named by the pages read | Not read | Not read; the tunnelling list calls the tunnel free |

Read on the day: Tailscale's "Serve" page says that `tailscale serve 3000` puts the local port on
an `https://<device>.<tailnet>.ts.net` address that only the network can open, and that the
service should listen on localhost only. Cloudflare's page on running `cloudflared` as a macOS
service says that installing it with `sudo` makes it start at boot, before anyone logs in.

**Recommendation: the private network.** It is the smallest exposure, it costs nothing in cloud
services, and the Mac stays invisible to the rest of the internet. The public name stays an
option for sharing with people who are not on your network.

Either way the app listens on 127.0.0.1 only, sign-in is required, and the machine view shows
program names and figures, never a program's command-line arguments (they can hold passwords).

## Cloud cost

On the Mac with SQLite and the `fs` store, the dashboard uses no cloud service at all. The only
optional cloud piece is a bucket for copies of skills and Claude sessions when several computers
share them; on one Mac the local folder does the same job.

## Build plan

Small pushes, each tested and read back. The state of each is in `docs/build/README.md`.

1. SQLite row driver (`src/lib/store/sqlite/`). **Built.**
2. SQLite document store on the same file (`src/lib/store/sqlite/docs.ts`). **Built.**
3. The setting: `PHD_DB_BACKEND=sqlite`, `PHD_SQLITE_FILE`, and the rule that a hosted dashboard
   on SQLite must be given a data folder and told the disk lasts (`PHD_DISK_DURABLE=1`). **Built.**
   A real start of the built app on the file kept a project across a restart (on Linux).
4. `src/lib/host/`: the machine's figures from `node:os`, `fs.statfs` and the system's own
   commands (`ps`, `vm_stat` on macOS, `/proc/meminfo` and `/proc/net/tcp` on Linux, `lsof`), parsed by pure
   functions. No package. **Built.** A program is shown by its file name and a label from a
   fixed list, never by its arguments; a test starts a real program with a made-up password on
   its command line and checks the password is nowhere in the answer. Nothing serves it yet:
   that is step 5. See `src/lib/host/README.md`.
5. A guarded API route and a "Machine" screen laid out for a phone, beside the Claude sessions.
   **First half built:** `GET /api/host` (`src/app/api/host/route.ts`, `src/lib/host/service.ts`).
   Two rules were added while building it, both stricter than this plan first said. (a) Only a
   signed-in **person** with the admin permission may read the machine; an API token may not,
   even an admin one, because a leaked token must not be able to map the machine. (b) The view
   exists **only where sign-in is required**; without sign-in the dashboard answers other devices
   on the network on the strength of a header any program can send, which is not enough for a
   list of programs and open ports. Each running Claude program is linked to the latest session
   synced from this machine in the same folder.
   **Second half built:** the Machine screen at `/machine`, phone first (`MachineView.tsx`, rules
   in `src/lib/host/view.ts`), and a navigation entry shown only where the server has a machine
   view. Checked by a real start and a real sign-in on Linux; not seen in a browser, not run on
   a Mac. That run found that Linux `lsof` leaves the dashboard's own port out of the list (a
   bracket in the program's name). **Fixed:** on Linux the reader also reads the kernel's socket
   table, so every listening port is shown, named or not; see `src/lib/host/README.md`.
6. `deploy/macmini/` from the prototype, and the guide: start at boot, sign-in, the private
   network, the public name. **Built** (19 Dec 2026): first the visitor's address behind a local
   proxy (`src/lib/auth/clientAddress.ts`), then the kit with **Tailscale Serve as the default way
   in** (`--proxy tailscale`; Cloudflare Tunnel and Caddy stay as options), then the guide
   `deploy/macmini/README.md`. Changed from the prototype: PostgreSQL and Firestore-from-a-Mac are
   not offered (the first needs a package nobody approved, the second a credential the app cannot
   read yet); the S3 keys use the names the S3 driver reads (`AWS_ACCESS_KEY_ID`,
   `AWS_SECRET_ACCESS_KEY`); Settings → Cloud gained the nightly backup's age (`PHD_BACKUP_DIR`).
   Tailscale Serve needs no client-address setting: its source sets `X-Forwarded-For` to the
   visitor's tailnet address.

7. The setup wizard and remote control (the owner's asks of 19 Dec 2026). **Built:** a file to
   double-click, `deploy/macmini/Setup PhD Engineer.command`, opens the same choices as `setup.sh`
   in a browser on the Mac itself (`deploy/macmini/wizard/`), and `setup.sh` gained
   `--remote-login`, `--authorized-key` and `--screen-sharing`, over Tailscale only. Screen Sharing
   stays a step for a person: Apple says no command can turn it on since macOS 12.1. See
   `deploy/macmini/README.md` and `deploy/macmini/wizard/README.md`.

## What cannot be shown from the build machine

Nothing here was run on a Mac: the build machine is Linux. The macOS command output used in tests
was written by hand in the format the macOS manual pages document; it was not captured on a Mac.
Three tests run the real commands on whatever machine runs the suite, so `npm test` on the Mac
mini is the first true check of the macOS side. Tailscale and Cloudflare were read about, not used. The first
real run is the owner's, on the Mac mini.
