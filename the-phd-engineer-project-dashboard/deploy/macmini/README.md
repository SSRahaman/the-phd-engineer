# The dashboard on your own Mac mini

Host The PhD Engineer on a Mac mini at home or in the office, and open it from your phone while
you travel: your projects, your Claude sessions, and the Mac's own load, memory, disk and busy
programs on the **Machine** screen. No Docker and no cloud bill: the data is one SQLite file and a
folder of files on the Mac.

## The easy way: double-click Setup PhD Engineer

1. Get the repository onto the Mac with **`git clone`** (in Terminal). A ZIP downloaded with a
   browser does not work: macOS marks every file in it as downloaded, and Terminal then refuses to
   run the setup file ("operation not permitted").
2. In Finder, open `the-phd-engineer-project-dashboard/deploy/macmini/` and **double-click
   `Setup PhD Engineer`** (the file `Setup PhD Engineer.command`).
3. A Terminal window opens. It checks the Mac and asks for **your Mac password once**. That
   password is typed into macOS's own `sudo`, in Terminal; the browser never sees it.
4. It downloads the pinned Node (checked against `versions.env`), then your browser opens the
   **setup wizard**: seven short pages.

| Page | You choose |
|---|---|
| Sign-in | Email and password is on at first. Add Google and GitHub sign-in with a client ID and secret; the page shows the redirect address to register with each. Optionally, only these emails may sign in. Once the dashboard runs, the owner switches each way in on or off in **Access → Sign-in** |
| Database | SQLite. PostgreSQL is shown as **not available yet**: it needs the `pg` package, which nobody has approved |
| Where data lives | the database, the files and the nightly copies: this Mac or an external disk. A disk that is not APFS or Mac OS Extended is shown with the reason it cannot be used |
| File storage | a folder on the Mac (or the disk), or an S3 bucket with its keys |
| How to reach it | Tailscale (recommended), Cloudflare Tunnel or Caddy, with the steps that are yours |
| Remote control | optional: Remote Login (SSH, keys only) and Screen Sharing, over Tailscale only ([below](#remote-control-of-the-mac)) |
| Review and install | the exact `setup.sh` command it will run. **Preview** runs it with `--dry-run` (changes nothing); **Install** runs it, and the output appears on the page as it is written |

The wizard is `setup.sh` with buttons: it builds the same flags you would type, and setup.sh checks
them again. After a finished install it closes by itself (or press **Close the wizard**, or wait
30 minutes). Run it again later to change a choice: the page fills in what the last install chose,
and locks what cannot change (where the data lives, where the secrets are kept).

**How the wizard keeps things private.** It answers only on `127.0.0.1` (this Mac), on a random
port, and only requests carrying a one-time key; it also refuses any request that names another
host or comes from another site, so a web page cannot reach it through a name of its own. The key
reaches your browser through a file only you can read, never through a command line other users
could see. Secrets you type on the page (OAuth client secrets, S3 keys, a tunnel token) stay in the
wizard's memory until `setup.sh` asks for that secret by name; they then go straight into the
System keychain. They are never in the command, a log or a file.

> **Not yet seen on a Mac or in a browser.** The wizard was run end to end on Linux: the
> `.command` file started it, and `curl` drove every page and a full install (`test/run.sh`, 192
> checks). Whether Finder, Safari and Terminal behave as described is in
> [Checked on a Mac](#checked-on-a-mac).

## Or in Terminal, with one command

```sh
cd the-phd-engineer/the-phd-engineer-project-dashboard     # in your clone, as your normal admin user
bash deploy/macmini/setup.sh
```

When an external disk is connected, it asks where the database, the uploaded and created files,
and the nightly copies should live: on the Mac or on that disk, each on its own
([An external SSD](#an-external-ssd)).

That is the whole install, and it is safe to run again: every step looks first and changes only
what differs, so a second run reports `0 change(s)`.

> **Checked on Linux only.** The script was run end to end against stand-ins for the macOS commands
> (`test/run.sh`, 192 checks). Nobody has run it on a real Mac yet. The first run on your Mac mini is
> the first real check, and [Checked on a Mac](#checked-on-a-mac) lists what to look at.

## Contents

1. [The easy way: double-click Setup PhD Engineer](#the-easy-way-double-click-setup-phd-engineer)
2. [Before you start](#before-you-start)
3. [How you reach it](#how-you-reach-it)
4. [An external SSD](#an-external-ssd)
5. [Remote control of the Mac](#remote-control-of-the-mac)
6. [What the setup does](#what-the-setup-does)
7. [Claim your workspace](#claim-your-workspace)
8. [Day to day](#day-to-day)
9. [Update, roll back, uninstall](#update-roll-back-uninstall)
10. [Backups and restore](#backups-and-restore)
11. [Keeping the Mac healthy](#keeping-the-mac-healthy)
12. [Options](#options)
13. [Troubleshooting](#troubleshooting)
14. [Checked on a Mac](#checked-on-a-mac)
15. [Files here](#files-here)

## Before you start

- A Mac mini with Apple silicon (M1 or later) on macOS 13.5 or later (Node 24 needs it). macOS 15
  or later is better.
- An administrator account on it. You run the script as yourself; it asks for your password once.
- The Command Line Tools: `xcode-select --install`.
- 10 GB free.
- For the default way in, **Tailscale** on the Mac, signed in, with HTTPS certificates turned on
  for your network (next section). For a public address instead, a domain on Cloudflare, or a
  router you control.

## How you reach it

| | Tailscale (default) | Cloudflare Tunnel | Caddy |
|---|---|---|---|
| Flag | none, or `--proxy tailscale` | `--proxy tunnel --domain phd.example.com` | `--proxy caddy --domain phd.example.com --acme-email you@example.com` |
| Who can open it | only devices signed in to your Tailscale network | anyone on the internet; the sign-in is the lock | anyone on the internet; the sign-in is the lock |
| On your phone | the Tailscale app, signed in once | a browser | a browser |
| The address | `https://<this-mac>.<your-network>.ts.net` | your domain | your domain |
| Ports opened on your router | none | none | 80 and 443, forwarded to the Mac |
| Accounts you need | Tailscale | Cloudflare, with the domain on it | none (Let's Encrypt is automatic) |

**The default is Tailscale** because it puts nothing on the public internet and costs nothing:
a stranger cannot even find the sign-in page. Choose the tunnel when people outside your network
should reach it. Whichever you choose, the app itself listens only on `127.0.0.1`, sign-in is
required, and the Machine screen shows program names and figures, never a program's arguments.

### Tailscale

These steps are yours to do, before the setup:

1. Install Tailscale on the Mac from [tailscale.com/download/mac](https://tailscale.com/download/mac) and sign in.
2. In the Tailscale admin console, turn on **MagicDNS** and **HTTPS certificates** (Serve needs both).
3. On your phone, install Tailscale and sign in to the same network.

Then run `bash deploy/macmini/setup.sh`. It reads the Mac's name from Tailscale and runs
`tailscale serve --bg --https=443 http://127.0.0.1:4319`. Tailscale keeps that setting and brings
it back after a restart. The script never turns on **Funnel**, which would make the address public.

**Start at boot.** Tailscale's page "Three ways to run Tailscale on macOS" (read 19 Dec 2026) says
the App Store and Standalone apps do not run before someone logs in; only the open-source
`tailscaled` does. A Mac mini that restarts after a power cut and waits at the login window is
then unreachable. Choose one:

- turn on automatic login (System Settings → Users & Groups; it is not possible while FileVault
  is on), or
- use the open-source `tailscaled`, which Tailscale recommends only to experienced administrators.

The setup looks for the `tailscale` command in `/usr/local/bin` (the Standalone app's launcher),
`/opt/homebrew/bin` and inside `/Applications/Tailscale.app`. Elsewhere, pass
`--tailscale-cli /path/to/tailscale`.

**The visitor's address.** Tailscale Serve sets `X-Forwarded-For` to the visitor's own tailnet
address (its source, `ipn/ipnlocal/serve.go`, read at a mirror on 19 Dec 2026), which is what the
app reads, so the sign-in limits count each device separately with no setting.

### Cloudflare Tunnel

`bash deploy/macmini/setup.sh --proxy tunnel --domain phd.example.com`. The domain must already use
Cloudflare's name servers. The first run asks you to press Enter, then `cloudflared tunnel login`
opens your browser (or prints a link for any device); choose the zone that holds the domain. The
script creates a tunnel named after the domain, points the domain at it and keeps the tunnel's
token in the System keychain. The Mac accepts no incoming connection at all.

Cloudflare sets `CF-Connecting-IP` to the visitor, and the script tells the app to read it
(`PHD_CLIENT_IP_HEADER=cf-connecting-ip`). Keep Cloudflare's "Remove visitor IP headers" managed
transform **off**, or every visitor would count as one.

Already made a tunnel in the Cloudflare dashboard? Add `--tunnel-token-stdin` and paste its token
when asked (it is read with echo off). Its public hostname must point at `http://127.0.0.1:4319`.

### Caddy

`bash deploy/macmini/setup.sh --proxy caddy --domain phd.example.com --acme-email you@example.com`.
Caddy gets a certificate from Let's Encrypt by itself. These steps are yours:

- forward TCP 80 and 443 (and UDP 443) on the router to the Mac, and reserve its address (DHCP
  reservation);
- an A record (and AAAA with IPv6) for the domain pointing at the router's public address; if that
  address changes, use your DNS provider's dynamic DNS;
- if the router's WAN address is in 100.64.0.0 to 100.127.255.255, your provider uses CGNAT and
  ports cannot be forwarded: use Tailscale or the tunnel.

Caddy is told to overwrite `X-Real-IP` with the visitor's address, and the app reads it
(`PHD_CLIENT_IP_HEADER=x-real-ip`).

## An external SSD

The database, the uploaded and created files, and the nightly copies can each live on the Mac or on
an external disk. Two common choices:

- **database on the Mac, files on the SSD:** the database stays on the fastest disk, and the files,
  which grow the most, go where there is room;
- **database on the SSD, files on the Mac:** the other way round, when the Mac's disk is small but
  the files are few.

The first time, with a disk connected, the setup lists the disks and asks three questions (press
Enter to keep the Mac). Or say it with flags, which also work with `--yes`:

```sh
bash deploy/macmini/setup.sh --files-disk /Volumes/T7                  # files on the SSD
bash deploy/macmini/setup.sh --db-disk /Volumes/T7 --files-disk mac   # the database on the SSD
bash deploy/macmini/setup.sh --backups-disk /Volumes/T7               # the nightly copies on the SSD
```

On the disk everything goes in one folder, `PhDEngineer/` (`data/`, `objects/`, `backups/`), owned
by the app's own user, mode 700. What the setup checks and does:

- The disk must be formatted **APFS** or **Mac OS Extended**. exFAT and FAT keep no owners, so the
  data could not be kept private to the app; the setup stops and says so.
- macOS mounts an external disk with owners ignored; the setup turns them on
  (`diskutil enableOwnership`).
- It writes a marker file, `PhDEngineer/.phd-engineer` (root-owned, so the app cannot make or
  remove it). **The dashboard starts only while it sees that file on a mounted disk.** Unplug the
  disk and the dashboard waits, one line a minute in `app.log`, instead of starting with an empty
  database; plug it back in and it starts by itself within a minute. Do not delete that file.
- The live database on the SSD is excluded from Time Machine, as on the Mac; the nightly copies are
  what Time Machine keeps.

**Choose where the nightly copies go.** They hold the database and a `.tar.gz` of every file. With
the files on a large SSD, keep the copies on the disk the database is NOT on, and check that it has
room for 14 of them (`du -sh /Volumes/T7/PhDEngineer/objects` gives one copy's size before packing).

**After a restart.** Posts on Apple's forums (read 19 Dec 2026) report that macOS mounts external
disks when someone logs in, not at boot. If that is so on your Mac, the dashboard waits for the
disk until someone logs in, the same as the Tailscale app. Automatic login avoids both waits
(it is not possible with FileVault on). This was read, not tried.

**The choice is fixed after the first install,** because a new place would start an empty database.
To move later (here, the files from the Mac to the SSD):

```sh
sudo launchctl bootout system/com.phdengineer.app            # stop the app
sudo /opt/phd/bin/phdctl backup-now                          # a copy first
sudo mkdir -p /Volumes/T7/PhDEngineer
sudo ditto /opt/phd/data/objects /Volumes/T7/PhDEngineer/objects   # keeps owners and modes
sudo sed -i '' '/^FILES_DISK=/d' /opt/phd/etc/install.env    # forget the old choice
bash deploy/macmini/setup.sh --files-disk /Volumes/T7 --no-pull   # settings, marker, restart
sudo /opt/phd/bin/phdctl check
# when everything opens:  sudo rm -rf /opt/phd/data/objects
```

For the database the copy is `sudo -u _phd /usr/bin/sqlite3 /opt/phd/data/phd-store.sqlite
".backup '/Volumes/T7/PhDEngineer/data/phd-store.sqlite'"` (after `sudo mkdir -p` and
`sudo chown _phd` of that `data` folder), and the line to forget is `DB_DISK=`.

## Remote control of the Mac

For when you are away from the Mac mini: a terminal on it (SSH) from a phone or another Mac, and,
if you want, its screen. **Both are off unless you ask, and both are reached over Tailscale only:**
the setup refuses to turn either on when Tailscale is not installed, and nothing here forwards a
port on your router or puts the Mac on the internet. (On your home network, other devices there
can also reach them, as with any Mac that has them on.) The wizard's **Remote control** page sets
the same flags:

```sh
bash deploy/macmini/setup.sh --remote-login on --authorized-key "ssh-ed25519 AAAA… phone"
bash deploy/macmini/setup.sh --screen-sharing on
bash deploy/macmini/setup.sh --remote-login off      # and --screen-sharing off
```

**Remote Login (SSH), keys only.** `--authorized-key` adds one *public* key (the line from your
phone's or laptop's `.pub` file) to `~/.ssh/authorized_keys`. `--remote-login on` then writes the
keys-only file for `sshd` first, and only then turns Remote Login on, so it never answers a
password. Without a key it stays off and says why. Then, from a device on your Tailscale network:
`ssh you@<this-mac>.<your-network>.ts.net`.

Apple's page "Use the systemsetup command-line utility on macOS Catalina 10.15" (support.apple.com,
article 101653, read 19 Dec 2026) says `systemsetup -setremotelogin` needs **Full Disk Access** for
the program that runs it: here, Terminal. Without it macOS refuses; the setup says so, opens System
Settings, and lists the step under "What is left for you" (System Settings → General → Sharing →
Remote Login, Apple's "Allow a remote computer to access your Mac"). Or give Terminal Full Disk
Access (System Settings → Privacy & Security) and run the setup again.

**Screen Sharing is a step for you.** Apple's "Enable remote management for Remote Desktop"
(read 19 Dec 2026) says: "In macOS 12.1 or later, Screen Sharing can't be enabled by the kickstart
command-line tool." So the setup does not try. With `--screen-sharing on` it opens System Settings
and names the steps, from Apple's "Turn Mac screen sharing on or off":

- [ ] General → Sharing; if Remote Management is on, turn it off (they cannot both be on);
- [ ] ⓘ next to Screen Sharing → turn it on; Allow access for: Only these users, and add yourself;
- [ ] leave "VNC viewers may control screen with password" **off** (it adds a separate, weaker password).

Then from another Mac on your Tailscale network: Finder → Go → Connect to Server →
`vnc://<this-mac>.<your-network>.ts.net`, signing in with your macOS account. From a phone: a VNC
app that signs in with a macOS account, while Tailscale is on. **Never forward port 22 or 5900 on
your router.**

These choices are not remembered in `install.env`: a later `update` leaves Remote Login and
Screen Sharing as you last set them, even if you changed them by hand in System Settings.

## What the setup does

Each run is logged to `~/Library/Logs/PhDEngineer/setup-<time>.log`. `--dry-run` prints the plan
and changes nothing.

| Step | What |
|---|---|
| 1 | Checks the Mac: Apple silicon, macOS version, you are an administrator, the clone, the Command Line Tools, free space |
| 1b | Where the data lives: lists external disks and asks (above); checks the format; turns owners on |
| 2 | Downloads Node 24 (and cloudflared or Caddy when chosen), checks each against the SHA-256 in `versions.env`, unpacks it root-owned under `/opt/phd/runtime`. A mismatch stops the run before anything is unpacked |
| 3 | Creates three hidden users with no password and no shell: `_phd` runs the app, `_phdproxy` runs the tunnel or Caddy, `_phdbuild` runs `npm ci` and the build |
| 4 | Creates `/opt/phd` (below) |
| 5 | Nothing to install for the database: the app creates its SQLite file on first start |
| 6 | Builds the committed code as `_phdbuild`, assembles a release that the app cannot write, and starts it once on a spare port with throwaway secrets to prove it runs |
| 7 | Writes the settings file and generates the secrets on this Mac (never rotated once made) |
| 8 | Sets up the way in: `tailscale serve`, or the tunnel, or Caddy |
| 9 | Installs the background jobs (launchd): the app, the tunnel or Caddy, the daily clean-up, the hourly Drive backup call, the nightly local backup |
| 10 | Switches to the new release (on an update: a backup first, and a roll-back by itself if the new release does not answer) |
| 11–16 | The Mac: never sleeps and restarts after a power cut, firewall and stealth mode on, SSH keys only (when SSH is on and you have a key), automatic security updates, FileVault advice, Time Machine exclusions for the live database |
| 17 | Checks the app over `127.0.0.1` and through its address, and prints what is left for you |

From the wizard, all the answers come from the page and it runs with `--yes`; only `sudo` may ask
for your password again, in the Terminal window. From the command line, it asks you something at
four moments only: your Mac password (once, typed into `sudo`); the
Cloudflare sign-in (tunnel only, first run); a hidden prompt for a secret you chose to give (OAuth
client secrets, S3 keys); and, at the end, Enter to show the setup code on the screen.

**No secret is ever on a command line, in a log, a plist, this repository or the settings file.**
They are generated on the Mac and kept in the System keychain (or, with `--secrets file`, in a
root-only file). Only the root wrappers in `bin/` read them, and they exist in clear only in the
environment of the program that needs them.

```
/opt/phd                  root 755
├── releases/             the built app, root-owned: the app cannot change its own code
├── current, previous     links to the live and the last release
├── runtime/              Node (and cloudflared or Caddy), pinned
├── bin/ lib/             the wrappers and phdctl
├── etc/                  phd.env (settings, no secrets), install.env (the flags of the last run)
├── data/                 _phd 700: phd-store.sqlite and the files folder (unless on a disk)
├── backups/              _phd 700: the nightly copies, 14 kept (unless on a disk)
└── logs/                 app.log, cron.log, store-backup.log, setup-*.log
```

## Claim your workspace

At the end the setup offers to show the **setup code** on the screen; it is never written to the
log. Or later: `sudo /opt/phd/bin/phdctl setup-code`. Open `https://<address>/setup`, type the
code and choose your email and password: you are the owner, and the code stops working.

Then, from **Access**, invite people. Google or GitHub sign-in: run the wizard again, or the setup with
`--google-client-id ID` or `--github-client-id ID` (the secret is asked for, hidden) and register
`https://<address>/api/auth/google/callback` or `/api/auth/github/callback` with the provider.

On each computer that should feed the dashboard, sign the agent in to this address
(`phd login https://<address>`; see `../../START-HERE.md` "Connect your computer"). Claude sessions
then show live, and the Machine screen shows the Mac itself.

## Day to day

```sh
sudo /opt/phd/bin/phdctl status          # what runs, which release, last backup, free disk, health
sudo /opt/phd/bin/phdctl check           # the app's own self-check, over 127.0.0.1
sudo /opt/phd/bin/phdctl check --public  # the same through the address, as a visitor sees it
sudo /opt/phd/bin/phdctl logs app        # also: tunnel, cron, backup, setup
sudo /opt/phd/bin/phdctl restart
sudo /opt/phd/bin/phdctl backup-now
```

Settings → Cloud in the dashboard shows the same checks, including which address your own request
counted as and how old the newest backup is.

## Update, roll back, uninstall

```sh
bash deploy/macmini/setup.sh update      # git pull, build, test, back up, switch; rolls back by itself if unhealthy
bash deploy/macmini/setup.sh rollback    # back to the previous release
bash deploy/macmini/setup.sh uninstall   # services and code go; data, backups and secrets stay
bash deploy/macmini/setup.sh uninstall --purge-data   # also data, backups, secrets, users (asks you to type the address)
```

A roll-back changes the code, not the data. If the release you leave changed how the data is
stored, restore the backup the update took just before it switched; the update prints its folder.

## Backups and restore

Three layers:

1. **Nightly copy** at 03:17: an online copy of the SQLite file (never a file copy: the newest
   writes are in the `-wal` file), checked with `PRAGMA integrity_check`, plus the files folder and
   a `SHA256SUMS`. It is built as `<time>.partial` and renamed only when every check passed, so a
   failed night never pushes good copies out. 14 are kept in `/opt/phd/backups`.
2. **Time Machine** to an external disk keeps `/opt/phd/backups` and `/opt/phd/etc`. The live
   `data/` folder is excluded on purpose: a copy taken mid-write is not consistent.
3. **Off the Mac**: the hourly job already calls the app's Drive backup; it does nothing until that
   feature exists (it is designed in `docs/designs/drive-backup.md`, not built).

**Limit:** `backups/` belongs to `_phd`, the user the app runs as, so a compromised app could
delete the local copies. Time Machine is the defence.

Restore (the live data is moved aside, never deleted). The paths below are the Mac's own; with the
database or the files on a disk, use `/Volumes/<disk>/PhDEngineer/data` or `.../objects` instead
(`sudo /opt/phd/bin/phdctl status` and the end of the setup's output name them):

```sh
B=/opt/phd/backups/<time>                     # a finished folder, never *.partial (or /Volumes/<disk>/PhDEngineer/backups/<time>)
sudo -u _phd sh -c 'cd "$1" && shasum -a 256 -c SHA256SUMS' _ "$B"        # every line: OK
sudo launchctl bootout system/com.phdengineer.app
OLD=/opt/phd/data/replaced-$(date -u +%Y%m%dT%H%M%SZ)
sudo -u _phd mkdir "$OLD"
sudo -u _phd sh -c 'mv "$1"/phd-store.sqlite* "$2"/' _ /opt/phd/data "$OLD"   # the file, -wal and -shm together
sudo -u _phd cp "$B/phd-store.sqlite" /opt/phd/data/phd-store.sqlite
sudo -u _phd /usr/bin/sqlite3 /opt/phd/data/phd-store.sqlite 'PRAGMA integrity_check'   # ok
sudo -u _phd sh -c 'mv "$1/objects" "$2/" && tar -C "$1" -xzf "$3/objects.tar.gz"' _ /opt/phd/data "$OLD" "$B"   # the files, if needed
sudo launchctl bootstrap system /Library/LaunchDaemons/com.phdengineer.app.plist   # "5: Input/output error": wait, repeat
sudo /opt/phd/bin/phdctl check
# later, when you are sure:  sudo rm -rf "$OLD"
```

**A new Mac.** Run the setup there, stop the app, and restore as above. Copy the secrets too: a new
`PHD_SECRET` signs everyone out and makes stored git credentials unreadable. Time Machine keeps the
System keychain; or export each item with `sudo security find-generic-password -s
com.phdengineer.PHD_SECRET -w /Library/Keychains/System.keychain` onto an encrypted disk image.

## Keeping the Mac healthy

- **Power.** The setup sets `pmset` so the Mac never sleeps (the display may) and restarts after a
  power cut, and turns on restart after a freeze. Your values from before are in
  `/opt/phd/etc/power-before.txt`. A UPS is worth having.
- **FileVault.** Recommended on: the secrets and the database are then encrypted at rest. The cost:
  after an unplanned restart the Mac waits at the unlock screen. For a planned restart use
  `sudo fdesetup authrestart`. Turning it on is yours to do; keep the recovery key off the Mac.
- **macOS updates.** Security responses and background data install by themselves. Updates that
  restart the Mac are left to you, because of FileVault: `sudo softwareupdate -ia --restart`, then
  `sudo /opt/phd/bin/phdctl check`.
- **Firewall.** On, with stealth mode. Caddy is the only program allowed in, and only with `--proxy caddy`.
- **SSH.** Off is safest. When it is on and you have a key in `~/.ssh/authorized_keys`, the setup
  makes it keys only. To turn it on for use from your phone, see
  [Remote control of the Mac](#remote-control-of-the-mac).
- **Disk.** Three releases and 14 backups are kept. A full disk makes writes fail; nothing that was
  saved is lost.

## Options

```
--proxy tailscale|tunnel|caddy   how you reach it (above)
--domain NAME                    required for tunnel and caddy
--objects s3 --s3-bucket NAME (--s3-region REGION | --s3-endpoint https://…)
                                 keep the files in an S3 bucket (AWS, Utho, MinIO); the keys are asked
                                 for, hidden, and kept as AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
--db-disk mac|/Volumes/NAME      where the database lives (asked the first time when a disk is connected)
--files-disk mac|/Volumes/NAME   where uploaded and created files live
--backups-disk mac|/Volumes/NAME where the nightly copies go
--port N                         the app's loopback port (default 4319)
--secrets keychain|file          the System keychain (default) or a root-only 0600 file
--allowed-emails LIST            only these may sign in
--google-client-id ID  --github-client-id ID
--remote-login on|off            Remote Login (SSH), keys only, over Tailscale (above); absent: left as it is
--authorized-key "ssh-ed25519 …" add one PUBLIC key to ~/.ssh/authorized_keys
--screen-sharing on|off          opens System Settings with the steps (macOS lets only you switch it)
--no-power --no-firewall --no-updates --no-ssh-hardening   leave that part of the Mac alone
--dry-run --yes --rebuild --no-pull
--secrets-on-stdin               the wizard's way to hand over secrets (setup.sh names each one it needs)
```

Commands: `install` (the default), `update`, `rollback`, `status`, `uninstall`, and `wizard` (what the
`.command` file runs).

**Not offered here:** PostgreSQL (it needs the `pg` package, which the dashboard does not list and
nobody has approved), and Firestore from a Mac (it needs a service-account key the app cannot read
yet). `docs/designs/macmini.md` and `docs/designs/local-data.md` design both. For Firestore, keep
the dashboard on Cloud Run (`../README.md`).

## Troubleshooting

| You see | Do |
|---|---|
| "Tailscale is not connected" | open the Tailscale app on the Mac and sign in, then run the setup again |
| "Tailscale did not say this Mac's name" | turn on MagicDNS in the Tailscale admin console |
| the phone cannot open the `ts.net` address | the phone must be signed in to the same Tailscale network; HTTPS certificates must be on |
| the address stopped answering after a power cut | with the Tailscale app, someone must log in to the Mac (see [Start at boot](#tailscale)) |
| Settings → Cloud: "Visitor address" warns that every visitor shares one address | with the tunnel: is "Remove visitor IP headers" on at Cloudflare? Behind another proxy: set `PHD_CLIENT_IP_HEADER` to the header it overwrites |
| Settings → Cloud: "Nightly backup" is old | `sudo /opt/phd/bin/phdctl logs backup`, then `backup-now` |
| `app.log` says "waiting for the disk" | connect the external disk; the app starts within a minute. If it is connected: is `PhDEngineer/.phd-engineer` still on it? |
| "is formatted as exfat" | that disk cannot hold the data privately; reformat it as APFS in Disk Utility (this erases it) or choose another |
| `5: Input/output error` from launchctl | wait a few seconds and repeat; the setup retries this by itself |
| the app does not start | `sudo /opt/phd/bin/phdctl logs app` |

## Checked on a Mac

Run on Linux only. On the Mac mini, please look at these and report anything different:

- the scripts under macOS's own `/bin/bash` 3.2 (the harness only searches for newer constructs);
- `launchctl bootstrap`, `bootout` and `kickstart`, and that the app comes back after a restart;
- `sudo -n -E -H -u _phd` from a root LaunchDaemon, and that the database file is mode 600;
- the System keychain through `security -i` as root, with no prompt;
- `tailscale serve` and `tailscale status --json` as the Standalone app's launcher answers them;
- cloudflared's `tunnel login / create / route dns / token` against a real zone; Caddy on 80/443 as `_phdproxy`;
- `pmset`, `systemsetup` (it may want Full Disk Access for Terminal), `socketfilterfw`, `tmutil addexclusion`;
- that `/usr/bin/sqlite3` makes the nightly copy;
- an external disk: the lines `diskutil info` prints ("Type (Bundle)", "Owners", "Volume Read-Only"),
  `diskutil enableOwnership`, whether the disk is mounted before anyone logs in, and that the app
  waits while it is unplugged and starts when it is back;
- `npm test` on the Mac: three tests read the real `ps`, `vm_stat` and `lsof`;
- **the wizard:** that a double-click on `Setup PhD Engineer.command` opens Terminal in a clone made
  with `git clone` (Apple's Terminal guide documents executable scripts, not `.command` files; this
  rests on scriptingosx.com's "Launching Scripts #2"); that Safari and Chrome follow the local file
  `open` is given to the `http://127.0.0.1` address; that `sudo` inside the install the wizard
  starts does not ask again while the Terminal window is open; the page's look on a phone-sized
  window and with VoiceOver (it was never rendered: no browser on the build machine);
- **remote control:** `systemsetup -setremotelogin on` from Terminal with and without Full Disk
  Access, and `-f` when turning it off; that `launchctl print system/com.apple.screensharing`
  succeeds exactly while Screen Sharing is on (how the setup tells); that `open -a "System Settings"`
  opens it.

## Files here

| File | What |
|---|---|
| `Setup PhD Engineer.command` | double-click in Finder: runs `setup.sh wizard` in a Terminal window |
| `setup.sh` | the one command: install, update, rollback, status, uninstall, wizard |
| `wizard/` | the setup wizard: a small server on 127.0.0.1 (Node, no packages) and its one page ([wizard/README.md](wizard/README.md)) |
| `update.sh` | `setup.sh update` |
| `versions.env` | Node, cloudflared and Caddy: version, address and SHA-256 (checked 14 Dec 2026) |
| `lib/common.sh` | paths, users, output, `act` (every change goes through it, so a dry run shows all), `render`, launchd helpers |
| `lib/secrets.sh` | the only code that reads or writes a secret |
| `lib/disks.sh` | external disks: the list, the format, the marker file, "is it really there" |
| `bin/phd-start.sh` | started by launchd as root: reads the secrets, starts Node as `_phd` on 127.0.0.1 with the body guard |
| `bin/phd-tunnel.sh` | the same for cloudflared |
| `bin/phd-cron.sh` | the scheduled calls into the app, over 127.0.0.1, the secret on curl's stdin |
| `bin/phd-store-backup.sh` | the nightly copy |
| `bin/phdctl` | day-to-day commands |
| `launchd/*.plist.in` | the background jobs |
| `etc/*.in` | the settings file, the tunnel's and Caddy's configuration, log rotation |
| `test/run.sh`, `test/stubs/` | the Linux harness: `sudo bash deploy/macmini/test/run.sh` (or `PHD_TEST_MACMINI=1 npm test` as root) |

`test/macmini.test.ts` (part of `npm test`) holds this folder to the app: every setting the wrapper
passes is read by the app, the settings file holds no secret, the address header matches the
proxy, the downloads are pinned, and the launchd files are well formed.
