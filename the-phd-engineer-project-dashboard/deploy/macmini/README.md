# The dashboard on your own Mac mini

Run The PhD Engineer on a Mac mini and reach it from your phone. New installs use **PostgreSQL**
on the Mac and keep files on its internal drive. The wizard also offers an external SSD, Google
Cloud Storage and Utho Object Storage in India. No Docker is required. Cloud providers may charge
for storage and transfers.

## The easy way: double-click Setup PhD Engineer

1. Get the repository onto the Mac with **`git clone`** (in Terminal). A ZIP downloaded with a
   browser does not work: macOS marks every file in it as downloaded, and Terminal then refuses to
   run the setup file ("operation not permitted").
2. In Finder, open `the-phd-engineer-project-dashboard/deploy/macmini/` and **double-click
   `Setup PhD Engineer`** (the file `Setup PhD Engineer.command`).
3. A Terminal window opens. It checks the Mac and asks for **your Mac password once**. That
   password is typed into macOS's own `sudo`, in Terminal; the browser never sees it.
4. It downloads the pinned Node (checked against `versions.env`), then your browser opens the
   **setup wizard**: eight short pages.

| Page | You choose |
|---|---|
| New or a backup | Start empty, or [with a backup](#load-a-downloaded-backup) that you downloaded from another dashboard |
| Sign-in | Email and password is on at first. Add Google and GitHub sign-in with a client ID and secret; the page shows the redirect address to register with each. Optionally, only these emails may sign in. Once the dashboard runs, the owner switches each way in on or off in **Access → Sign-in** |
| Database | [PostgreSQL](#postgresql) is selected for a new installation. SQLite remains available. Later runs keep the installed database |
| Where data lives | Select the database disk and the nightly backup disk independently |
| File storage | Choose [this Mac, an external SSD, Google Cloud Storage, Utho India or another S3 provider](#file-storage) |
| How to reach it | Tailscale (recommended), Cloudflare Tunnel or Caddy, with the steps that are yours |
| Remote control | optional: Remote Login (SSH, keys only) and Screen Sharing, over Tailscale only ([below](#remote-control-of-the-mac)) |
| Review and install | the exact `setup.sh` command it will run. **Preview** runs it with `--dry-run` (changes nothing); **Install** runs it, and the output appears on the page as it is written |

The wizard is `setup.sh` with buttons: it builds the same flags you would type, and setup.sh checks
them again. After a finished install it closes by itself (or press **Close the wizard**, or wait
30 minutes). Run it again later to change a choice: the page fills in what the last install chose,
and locks the database, file location and secret store to protect existing data.

**How the wizard keeps things private.** It answers only on `127.0.0.1` (this Mac), on a random
port, and only requests carrying a one-time key; it also refuses any request that names another
host or comes from another site, so a web page cannot reach it through a name of its own. The key
reaches your browser through a file only you can read, never through a command line other users
could see. Secrets you type on the page (OAuth client secrets, S3 keys, a tunnel token) stay in the
wizard's memory until `setup.sh` asks for that secret by name; they then go straight into the
selected secret store. The passphrase of a credentials file goes the same way, is used once and is
stored nowhere. For Google Cloud Storage the wizard takes the path to a local credentials
file. The installer makes a private copy for the service.

> **Browser check.** Seven of the steps ran in Chrome at 390, 820 and 1440 pixels on an
> Apple M1 Max MacBook Pro running macOS 27.0.1. The first step, "New or a backup", came later and was
> looked at in Chrome at 390 and 1440 pixels, light and dark. The harness also drives its state, preview and
> install paths. A Finder-launched install and the real Mac mini services remain separate checks in
> [Checked on a Mac](#checked-on-a-mac).

## Or in Terminal, with one command

As your normal administrator, in the folder that holds your clone:

```sh
cd the-phd-engineer/the-phd-engineer-project-dashboard && bash deploy/macmini/setup.sh
```

When an external disk is connected, it asks where the database, the uploaded and created files,
and the nightly copies should live: on the Mac or on that disk, each on its own
([An external SSD](#an-external-ssd)).

That is the whole install, and it is safe to run again: every step looks first and changes only
what differs, so a second run reports `0 change(s)`.

> **Local checks on macOS 27.0.1, Apple M1 Max.** `test/run.sh --user` exercises install, update,
> rollback, backup, purge, wizard and PostgreSQL paths against stand-ins for system-changing
> commands. It validates the Mac shell and file semantics, but does not install services on this
> MacBook or prove the real Mac mini's launchd, keychain, disk, power, proxy or Homebrew behaviour.
> Those live checks are listed under [Checked on a Mac](#checked-on-a-mac).

## Contents

1. [The easy way: double-click Setup PhD Engineer](#the-easy-way-double-click-setup-phd-engineer)
2. [Before you start](#before-you-start)
3. [How you reach it](#how-you-reach-it)
4. [An external SSD](#an-external-ssd)
5. [File storage](#file-storage)
6. [PostgreSQL](#postgresql)
7. [Move the data](#move-the-data)
8. [Remote control of the Mac](#remote-control-of-the-mac)
9. [What the setup does](#what-the-setup-does)
10. [Claim your workspace](#claim-your-workspace)
11. [Day to day](#day-to-day)
12. [Update, roll back, uninstall](#update-roll-back-uninstall)
13. [Backups and restore](#backups-and-restore)
14. [Keeping the Mac healthy](#keeping-the-mac-healthy)
15. [Options](#options)
16. [Troubleshooting](#troubleshooting)
17. [Checked on a Mac](#checked-on-a-mac)
18. [Files here](#files-here)

## Before you start

- A Mac mini with Apple silicon (M1 or later) on macOS 13.5 or later (Node 26 needs it). macOS 15
  or later is better.
- An administrator account on it. You run the script as yourself; it asks for your password once.
- The Command Line Tools: `xcode-select --install`.
- 10 GB free.
- For the default way in, **Tailscale** on the Mac, signed in, with HTTPS certificates turned on
  for your network (next section). For a public address instead, a domain on Cloudflare, or a
  router you control.

### Your own Node is never touched

If Node is already on this Mac (Homebrew's `node`, `nvm`, or the installer from nodejs.org), the
kit does not use it, change it or remove it, and an uninstall leaves it as it is. The dashboard runs
on the kit's **own** Node 26 in `/opt/phd/runtime`, root-owned, checked against the SHA-256 in
`versions.env`. The reason (`docs/designs/macmini.md` §1): the app is started by launchd as root,
and a job started as root must not run a program that your admin account (or anything running as
you) can change without a password. cloudflared and Caddy are the kit's own copies for the same
reason. PostgreSQL is the one exception ([below](#postgresql)).

**Versions.** The kit uses the newest LTS line of Node (26 "Lithium", LTS until 2029-04-30), the
newest cloudflared and Caddy, and the newest PostgreSQL major (19; PostgreSQL has no LTS line, every
major is supported for five years). It **never downgrades**: `versions.env` is the least a run
installs. If `/opt/phd/runtime/node` already points at a newer Node (an update from a newer clone),
a run from an older clone keeps it and says so. A PostgreSQL cluster keeps the major it was made
with.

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
Enter to keep the Mac). Or say it with flags, which also work with `--yes`. They can stand in one command:

| On the SSD | Command |
|---|---|
| The files | `bash deploy/macmini/setup.sh --files-disk "/Volumes/T7"` |
| The database, and the files on the Mac | `bash deploy/macmini/setup.sh --db-disk "/Volumes/T7" --files-disk mac` |
| The nightly copies | `bash deploy/macmini/setup.sh --backups-disk "/Volumes/T7"` |

On the disk everything goes in one folder, `PhDEngineer/` (`data/`, `objects/`, `backups/`, and
`pgdata/` with PostgreSQL), owned by the app's own user, mode 700. What the setup checks and does:

- The disk must be formatted **APFS** or **Mac OS Extended**. exFAT and FAT keep no owners, so the
  data could not be kept private to the app; the setup stops and says so.
- macOS mounts an external disk with owners ignored; the setup turns them on
  (`diskutil enableOwnership`). Data that was copied there before that belongs to somebody else, and the
  dashboard could not open it. The setup then stops and shows the command that puts it right.
- It writes a marker file, `PhDEngineer/.phd-engineer` (root-owned, so the app cannot make or
  remove it). **The dashboard starts only while it sees that file on a mounted disk.** Unplug the
  disk and the dashboard waits, one line a minute in `app.log`, instead of starting with an empty
  database; plug it back in and it starts by itself within a minute. Do not delete that file.
  With PostgreSQL on the disk, its server waits the same way (`postgres.launchd.log`).
- The live database on the SSD is excluded from Time Machine, as on the Mac; the nightly copies are
  what Time Machine keeps.

**Choose where the nightly copies go.** They hold the database and a `.tar.gz` of every file. With
the files on a large SSD, keep the copies on the disk the database is NOT on, and check that it has
room for 14 of them (`sudo du -sh "/Volumes/T7/PhDEngineer/objects"` gives one copy's size before packing).

**After a restart.** Posts on Apple's forums (read 19 Dec 2026) report that macOS mounts external
disks when someone logs in, not at boot. If that is so on your Mac, the dashboard waits for the
disk until someone logs in, the same as the Tailscale app. Automatic login avoids both waits
(it is not possible with FileVault on). This was read, not tried.

### Move the data to another disk

The choice is fixed after the first install, because a new place would start an empty database. To move something
from the Mac to the disk later, paste its block into Terminal in the folder of the dashboard in your clone. Write the
name of your disk in place of `T7`, between the same quotation marks. The block turns the owners of the disk on, stops
the dashboard, makes a nightly copy, copies the data with its owners, forgets the old choice, and lets the setup take
the new one. A step runs only when the one before it went well.

**The files:**

```sh
sudo diskutil enableOwnership "/Volumes/T7" &&
  sudo /opt/phd/bin/phdctl stop &&
  sudo /opt/phd/bin/phdctl backup-now &&
  sudo mkdir -p "/Volumes/T7/PhDEngineer" &&
  sudo ditto "/opt/phd/data/objects" "/Volumes/T7/PhDEngineer/objects" &&
  sudo sed -i '' '/^FILES_DISK=/d' /opt/phd/etc/install.env &&
  bash deploy/macmini/setup.sh --files-disk "/Volumes/T7" --no-pull &&
  sudo /opt/phd/bin/phdctl check
```

**The database, with SQLite:**

```sh
sudo diskutil enableOwnership "/Volumes/T7" &&
  sudo /opt/phd/bin/phdctl stop &&
  sudo /opt/phd/bin/phdctl backup-now &&
  sudo install -d -o _phd -g _phd -m 700 "/Volumes/T7/PhDEngineer/data" &&
  sudo -u _phd /usr/bin/sqlite3 "/opt/phd/data/phd-store.sqlite" ".backup '/Volumes/T7/PhDEngineer/data/phd-store.sqlite'" &&
  sudo sed -i '' '/^DB_DISK=/d' /opt/phd/etc/install.env &&
  bash deploy/macmini/setup.sh --db-disk "/Volumes/T7" --no-pull &&
  sudo /opt/phd/bin/phdctl check
```

**The database, with PostgreSQL:**

```sh
sudo diskutil enableOwnership "/Volumes/T7" &&
  sudo /opt/phd/bin/phdctl stop &&
  sudo /opt/phd/bin/phdctl backup-now &&
  sudo /opt/phd/bin/phdctl stop all &&
  sudo mkdir -p "/Volumes/T7/PhDEngineer" &&
  sudo ditto "/opt/phd/pgdata" "/Volumes/T7/PhDEngineer/pgdata" &&
  sudo sed -i '' '/^DB_DISK=/d' /opt/phd/etc/install.env &&
  bash deploy/macmini/setup.sh --db-disk "/Volumes/T7" --no-pull &&
  sudo /opt/phd/bin/phdctl check
```

**The nightly copies:**

```sh
sudo diskutil enableOwnership "/Volumes/T7" &&
  sudo mkdir -p "/Volumes/T7/PhDEngineer" &&
  sudo ditto "/opt/phd/backups" "/Volumes/T7/PhDEngineer/backups" &&
  sudo sed -i '' '/^BACKUPS_DISK=/d' /opt/phd/etc/install.env &&
  bash deploy/macmini/setup.sh --backups-disk "/Volumes/T7" --no-pull &&
  sudo /opt/phd/bin/phdctl backup-now
```

- **It breaks off before the setup begins:** `sudo /opt/phd/bin/phdctl start` starts the dashboard as it was. Put
  right what it says, and paste the block again.
- **The setup itself breaks off:** put right what it says and run only that line again. When it says that there is no
  copy, or that the copy is old, paste the whole block again. Do that only then: once the dashboard uses the new
  place, the block would copy the old data over it.
- **You give the move up:** `sudo /opt/phd/bin/phdctl start` starts the dashboard. How far the setup came decides which
  data it uses, so look before you delete anything (below).
- **The other way, from the disk to the Mac:** leave out the first line, exchange the two folders in the line that
  copies, and write `mac` in place of `"/Volumes/T7"` in the line of the setup.

When everything opens, delete the data that is no longer in use. **First see which data the dashboard uses:**
`sudo /opt/phd/bin/phdctl status` names the disk in the line `db disk`, `files disk` or `backups disk`. Without that line
it is the Mac. The wrong column deletes what the dashboard uses:

| What you moved | It uses the disk, so delete on the Mac | It uses the Mac, so delete on the disk |
|---|---|---|
| The files | `sudo rm -rf /opt/phd/data/objects` | `sudo rm -rf "/Volumes/T7/PhDEngineer/objects"` |
| The database, with SQLite | `sudo sh -c 'rm -f /opt/phd/data/phd-store.sqlite*'` | `sudo rm -rf "/Volumes/T7/PhDEngineer/data"` |
| The database, with PostgreSQL | `sudo rm -rf /opt/phd/pgdata` | `sudo rm -rf "/Volumes/T7/PhDEngineer/pgdata"` |
| The nightly copies | `sudo sh -c 'rm -rf /opt/phd/backups/2*'` | `sudo rm -rf "/Volumes/T7/PhDEngineer/backups"` |

## File storage

File storage is independent of the database and its backups. Pick the destination when you first
install. The wizard and installer refuse changes that would point an existing workspace at an empty
disk or another bucket. A change requires moving your files and verifying them first.

| Choice | Settings for the first install |
|---|---|
| This Mac | `--objects fs --files-disk mac` stores files under `/opt/phd/data/objects` |
| External SSD | `--objects fs --files-disk "/Volumes/Research SSD"` uses the selected volume. Connect it before opening the wizard or click **Look for disks again**. Setup checks its format and ownership |
| Google Cloud Storage | `--objects gcs --gcs-bucket research-files --gcs-credentials "/path/to/credentials.json"` |
| Utho Object Storage, India | `--objects s3 --s3-bucket research-files --s3-endpoint https://innoida.utho.io` uses [Utho’s Noida endpoint](https://utho.com/docs/console/storage/object-storage/concepts/endpoints) |
| Another S3 provider | Choose **Other S3 storage** and enter the bucket, region for AWS or HTTPS endpoint for a compatible provider |

**Google Cloud.** Create a private bucket and grant the app’s identity Storage Object User on that
bucket. Enter the absolute path to a trusted [Application Default Credentials file](https://docs.cloud.google.com/docs/authentication/application-default-credentials).
Prefer a workload identity configuration. Any referenced token source must also work for `_phd`.
The kit also accepts a service account JSON file. Keep that original private. The installer reads it
as the admin, then installs `/opt/phd/etc/gcs-adc.json` as `root:_phd` with mode `0640`. Only its fixed
path goes to Google’s client library. Leave the field blank to reuse the private copy. Supply a new
file to rotate credentials. Keep an independent recovery copy outside the dashboard.

**Utho.** Select the Noida option for a bucket in that region. The wizard fills the endpoint.
Supply the access key ID and secret key for the bucket in the password fields. Setup requests
them through stdin. Other regional endpoints can use the custom S3 option.

**Backups.** Nightly copies include the database and locally stored objects. Enable bucket versioning
or a separate backup at the provider for cloud objects. Check bucket access and upload, download
and delete a sample file before importing a workspace.

## PostgreSQL

**PostgreSQL is the default** for new Mac mini installs in the wizard and Terminal. The explicit
flag is `--db postgres`. Use `--db sqlite` for a single local database file without a server.
Re-running setup keeps the database already in use. Moving existing data requires a migration.

- **Homebrew**, if it is not there, installed by you (Homebrew refuses to be installed by root) from
  Homebrew's own installer at a fixed commit, checked against the SHA-256 in `versions.env` before it
  runs. Then `brew install postgresql@19` (19 is the newest major; if Homebrew already has a newer
  `postgresql@N`, a new cluster uses that one). Nothing of this happens with SQLite.
- **What it found and what it installed** goes into `/opt/phd/etc/programs.env` (no secret):
  `HOMEBREW=found|installed`, `POSTGRES_FORMULA=postgresql@19`, `POSTGRES_FORMULA_STATE=found|installed`.
  Each line is written once and never changed, so something that was already on your Mac is never
  counted as the kit's, and the kit never removes it ([uninstall](#update-roll-back-uninstall)).
- **A cluster of its own** in `/opt/phd/pgdata` (or `PhDEngineer/pgdata` on the database's disk),
  made by `initdb` as `_phd`, UTF-8. Homebrew also makes a cluster of its own in
  `/opt/homebrew/var/postgresql@19`; it is not used and not started. Do not run
  `brew services start postgresql@19`.
- **No network and no password.** The server listens on no TCP port at all, only on a Unix socket in
  `/opt/phd/run`, which only `_phd` may open; it knows the app by its system user (peer
  authentication). The app's address, `postgresql://_phd@/phd?host=/opt/phd/run`, holds no password;
  it is kept in the secret store all the same (`PHD_DATABASE_URL`), so that a database elsewhere, with
  a password, can take its place without a file changing ([below](#a-database-elsewhere)). The tables
  are in the schema `phd` of the database `phd`.
- **A commit reaches the disk:** `wal_sync_method = fsync_writethrough` (a plain fsync on a Mac leaves
  the data in the drive's cache, where a power cut loses it). The settings are in
  `pgdata/phd-engineer.conf`, which a re-run of the setup writes back if it was changed, restarting the
  server. Settings → Cloud warns when the server does not flush that way.
- **A launchd job**, `com.phdengineer.postgres`, runs the server as `_phd`, starts it before the app,
  waits for an external disk as the app does, and stops it with PostgreSQL's fast shutdown.
- **A nightly `pg_dump`** instead of the SQLite copy ([below](#backups-and-restore)).

**What it costs you.** A server to keep running (the setup does) and to upgrade. The setup never
runs `brew upgrade` itself. When you do, it moves the server within its major (19.0 → 19.1), which
keeps the same cluster; restart it afterwards with
`sudo launchctl kickstart -k system/com.phdengineer.postgres`.

### A database elsewhere

The dashboard can use a PostgreSQL on another server instead. The Mac must have been set up with PostgreSQL
(`--db postgres`): with SQLite the app does not use the address.

1. **Download a backup** under **Settings → Backup**. The data does not move by itself.
2. **Store the address.** Run this command alone:

   ```sh
   sudo /opt/phd/bin/phdctl secret-set PHD_DATABASE_URL
   ```

   It asks for the value. Paste the address, for example
   `postgresql://user:password@server:5432/phd?sslmode=require`, and press Return. It stays hidden, and it does
   not get into the history of the Terminal.
3. **Restart the app:**

   ```sh
   sudo /opt/phd/bin/phdctl restart
   ```

4. **[Load the backup](#load-a-downloaded-backup)**, when the new database is empty.

To go back to the Mac's own database, take the same steps with `postgresql://_phd@/phd?host=/opt/phd/run` as the
address, the backup among them. The Mac's database holds what it held on the day you left it, but the files do not: the
daily clean-up deletes files that the database in use does not know.

**From then on the nightly copy holds the files only. Make backups of that database where it runs.**
The copy is made by a user that may not see the address, so it knows only the Mac's own database. It is told
that this one is not in use (`etc/database.env`), and leaves it out: old data under the name of a backup would be
restored by mistake one day. Settings → Cloud then calls the line **Nightly backup of the files**, and the log of
each night says it as well. With the files in a bucket too, nothing is on this Mac, and no copy is made.

**Until the restart the app uses the old database,** also on the way back. Only a start of the app writes
`etc/database.env`, so the nightly copy goes by the database in use, and never by an address that waits for the
restart. `sudo /opt/phd/bin/phdctl status` says when one waits, and `phdctl restore` wants the restart first. An
update is such a restart too. Until then a copy made by hand, before an update or before a removal always holds the
Mac's own database, and the output says that the one elsewhere is not in it.

**When the address was stored with an older kit,** there is no `etc/database.env` yet, and until the app starts again
nobody can say which of the two it uses. So the Mac's own database is copied, also when it is out of use. The first
update starts the app, and a run of the setup that does not start it asks for the restart at its end. The copy before
that update needs the Mac's own PostgreSQL to run. If somebody has stopped it, the update says so and stops: start it
with `sudo /opt/phd/bin/phdctl start`, then run the update again. Or restart the app first: after that an unused
database is not copied any more.

**A cluster keeps its major.** A cluster made by an older kit (PostgreSQL 17) keeps running on
Homebrew's `postgresql@17`, which the setup installs again if it is missing. A server of another
major cannot open it. The setup never moves it on its own, and an `update` does not either; it says
so on each run. It can stay as it is.

To move it to 19 yourself, with `pg_upgrade` (PostgreSQL's
[pg_upgrade page](https://www.postgresql.org/docs/19/pgupgrade.html), read 20 Dec 2026), paste this into Terminal in
the folder of the dashboard in your clone. The disk needs room for the database twice. With the database on
an external disk, `D` is that disk's `PhDEngineer` folder:

```sh
OLD=/opt/homebrew/opt/postgresql@17/bin NEW=/opt/homebrew/opt/postgresql@19/bin D="/opt/phd" &&
  brew install postgresql@19 &&
  sudo /opt/phd/bin/phdctl stop &&
  sudo /opt/phd/bin/phdctl backup-now &&
  sudo /opt/phd/bin/phdctl stop all &&
  sudo rm -rf "$D/pgdata19" && sudo install -d -o _phd -g _phd -m 700 "$D/pgdata19" &&
  sudo -u _phd "$NEW/initdb" -D "$D/pgdata19" -U _phd --auth-local=peer --auth-host=reject -E UTF8 --locale=C --no-data-checksums &&
  sudo -u _phd sh -c 'cd /opt/phd/run && exec "$@"' _ "$NEW/pg_upgrade" -b "$OLD" -B "$NEW" -d "$D/pgdata" -D "$D/pgdata19" -U _phd --check &&
  sudo -u _phd sh -c 'cd /opt/phd/run && exec "$@"' _ "$NEW/pg_upgrade" -b "$OLD" -B "$NEW" -d "$D/pgdata" -D "$D/pgdata19" -U _phd &&
  sudo rm -f /opt/phd/run/delete_old_cluster.sh &&
  sudo mv "$D/pgdata" "$D/pgdata17-old" && sudo mv "$D/pgdata19" "$D/pgdata" &&
  bash deploy/macmini/setup.sh --no-pull &&
  sudo -u _phd "$NEW/vacuumdb" -h /opt/phd/run --all --analyze-in-stages --missing-stats-only &&
  sudo /opt/phd/bin/phdctl check
```

- **It makes the new cluster beside the old one**, and changes them over when all is copied. A step runs only
  when the one before it went well. If it breaks off before the setup begins, the old cluster is where it was: start
  the dashboard as it was with `sudo /opt/phd/bin/phdctl start`, put right what it says, and paste the block again.
- **If the setup itself breaks off**, the new cluster is in its place, and the dashboard may not start before the setup
  has gone through. Put right what it says and run `bash deploy/macmini/setup.sh --no-pull` again, not the whole block.
  Then run the last two lines of the block, with `/opt/homebrew/opt/postgresql@19/bin` in place of `$NEW`.
- `--check` changes nothing; it names anything to fix first. pg_upgrade needs write permission in the
  folder it runs in, and puts its sockets there: hence `/opt/phd/run`, which only `_phd` may open.
- `--no-data-checksums`: a cluster of 17 has none, version 19 makes them unless told otherwise, and pg_upgrade
  takes only two clusters that are alike.
- pg_upgrade ends with the offer of a script that deletes the old cluster. The block takes that script away:
  it would delete `pgdata`, which is the name of the new one by then.
- When everything opens, `sudo rm -rf /opt/phd/pgdata17-old` deletes the old cluster (on an external disk it is in
  that disk's `PhDEngineer` folder), and `brew uninstall postgresql@17` its programs, if nothing else uses them.

> **Run on 29 Dec 2026** with PostgreSQL 17.12 and 19.0 in a Linux container: this block, pasted into zsh, with a
> cluster made as the older kit made it and the data of a dashboard, which the app then read from version 19. The
> kit's own two commands were stand-ins there. Not run on a Mac.

**One exception to "nothing the admin can change runs as a service".** Node, cloudflared and Caddy run
from root-owned copies in `/opt/phd/runtime`. PostgreSQL runs Homebrew's own program from
`/opt/homebrew`, which your admin account can change without a password, and so could any program you
run. Copying it would not help: it loads its libraries (ICU, OpenSSL, Kerberos…) from `/opt/homebrew`
anyway, and a copy would break the day Homebrew upgrades one of them. If that matters to you, keep
SQLite. (`docs/designs/macmini.md` §1, critic's note.)

## Move the data

**From a dashboard on Google Cloud, or from another computer:**
[load a downloaded backup](#load-a-downloaded-backup).

**To another disk:** [Move the data to another disk](#move-the-data-to-another-disk).

**To another database** (SQLite to PostgreSQL, or back): the setup refuses to change the database of
an installed Mac, because the new one would start empty beside the old one. A downloaded backup fits
both, so the way is: download the backup and the credentials file, check them, remove the dashboard with
[`uninstall --purge-data`](#update-roll-back-uninstall), and install it again with the other `--db` and
`--restore-from`. This was not tried as one piece yet, so keep the final backup of the uninstall.

### Load a downloaded backup

An owner downloads a backup of everything under **Settings → Backup**
([how](../../../phd%20documentation/user%20documentation/12-backup.md)). This loads it here: into a
new dashboard, or in the place of the one that is on this Mac.

**In the wizard.** Copy both files into Downloads on the Mac, double-click `Setup PhD Engineer`, and
choose **With a backup that I downloaded** on the first page.

**In Terminal**, on a new Mac or on one that has the dashboard:

```sh
bash deploy/macmini/setup.sh --restore-from ~/Downloads/phd-backup-2026-12-27.tar.gz \
     --restore-credentials ~/Downloads/phd-credentials-2026-12-27.txt
```

It asks for the passphrase of the credentials file (hidden). With `--dry-run` it reads the whole backup and
changes nothing; on a new Mac, which has no Node of the kit yet, it only says what it would do. On a Mac that has an older version of the dashboard, run `setup.sh update` first; the
setup says so.

| | |
|---|---|
| **Checked first** | The whole file, before the setup makes an account, a folder for data or a service. On a new Mac it fetches Node before that, because Node reads the file. A file that is cut, damaged or of another kind stops the setup |
| **Names** | Two files whose names differ only in capital letters, or in the way an accent is typed. A Mac's disk cannot hold both. The setup finds them when the dashboard is installed and nothing is loaded yet (`--dry-run` does not): it names them and stops. Move one to another folder in the old dashboard (the project's **Files** tab, **Assets**), download again and run the same command |
| **Replaced** | Everything that this dashboard has, after you type the word `replace`. Nothing is merged. Without a Terminal, `--replace-data` says yes |
| **Kept** | What was here before. SQLite: `data/replaced-<time>/`. PostgreSQL: the schema `phd_replaced_<time>`. Files: `objects/replaced-<time>/`, or the same name in the bucket. The output names them. Delete them when you are sure: they take as much room as before |
| **Compared** | The number of entries in every table and the number and size of the files, in the backup and on this Mac. The list is printed |
| **Stopped in the middle** | The dashboard has all of the old data or all of the new. Run the same command again |

The dashboard is stopped while the backup is written, and started again afterwards, also when the backup
was not loaded. The disk needs room for the new data beside the old.

**The credentials file** brings the passwords and the git sign-ins. The git sign-ins are locked again with
the secret of this Mac. The setup also offers three settings of the old dashboard: Google sign-in, GitHub
sign-in, and the list of addresses that may sign up. It takes only what you say yes to, or what you name
with `--restore-settings google,github,emails`. For Google and GitHub, register the new address with them
([Claim your workspace](#claim-your-workspace)). Other settings are named and not taken.

**Without the credentials file** the setup code becomes the password of the owner
(`sudo /opt/phd/bin/phdctl setup-code` shows it). Sign in with it and choose a new one under
**Access → Password**. Remove and invite the other people again under **Access**; their work stays. Add
the git sign-ins again under **Settings → Git credentials**.

**When nobody had to sign in to the old dashboard**, the backup has no owner. Open
`https://<address>/setup` and type the setup code, as on a new dashboard. The setup says so at its end.

**Afterwards.** The setup ends with this list, filled in for your backup:

1. Open the address and sign in.
2. Open **Access**. Everybody who had access on the day of the backup has it again, also people and guests
   you removed since. Remove them once more.
3. Open the **Bin** today if you want something back from it. In the coming night the dashboard deletes for
   good what has been in there longer than the days under **Settings → Files**.
4. On each computer that uses `phd`, run `phd login --url https://<address>`. Then run `phd link` in the
   folder of each project: its file `.phd.json` still names the old dashboard.
5. Open **Settings → Cloud**. It shows whether everything works.
6. The old dashboard still runs with its own data. Stop using it, or the two will differ.

**Back to what was here before.** This lists what the restore put aside, by its time:

```sh
sudo /opt/phd/bin/phdctl restore
```

Then the same command with the name that you see there, for example `sudo /opt/phd/bin/phdctl restore
replaced-20261227T074428Z`. It goes back to that, and what the backup brought is put aside in its turn
([how it works](#load-a-nightly-copy)).

## Remote control of the Mac

For when you are away from the Mac mini: a terminal on it (SSH) from a phone or another Mac, and,
if you want, its screen. **Both are off unless you ask, and both are reached over Tailscale only:**
the setup refuses to turn either on when Tailscale is not installed, and nothing here forwards a
port on your router or puts the Mac on the internet. (On your home network, other devices there
can also reach them, as with any Mac that has them on.) The wizard's **Remote control** page sets
the same flags:

| | Command |
|---|---|
| Terminal, on | `bash deploy/macmini/setup.sh --remote-login on --authorized-key "ssh-ed25519 AAAA… phone"` |
| Screen, on | `bash deploy/macmini/setup.sh --screen-sharing on` |
| Both off | `bash deploy/macmini/setup.sh --remote-login off --screen-sharing off` |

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
| 2 | Downloads Node 26 (and cloudflared or Caddy when chosen; a newer copy already there is kept, never downgraded), checks each against the SHA-256 in `versions.env`, unpacks it root-owned under `/opt/phd/runtime`. A mismatch stops the run before anything is unpacked |
| 2b | With `--restore-from`: reads the whole backup, opens the credentials file, and stops here when something is wrong |
| 3 | Creates three hidden users with no password and no shell: `_phd` runs the app, `_phdproxy` runs the tunnel or Caddy, `_phdbuild` runs `npm ci` and the build |
| 4 | Creates `/opt/phd` (below) |
| 5 | SQLite: nothing to install; the app creates its file on first start. PostgreSQL: Homebrew (if missing) and `postgresql@19` (or the major an existing cluster was made with), the cluster, its settings, the ledger `etc/programs.env` ([above](#postgresql)) |
| 6 | Builds the committed code as `_phdbuild`, assembles a release that the app cannot write, and starts it once on a spare port with throwaway secrets to prove it runs |
| 7 | Writes the settings file and generates the secrets on this Mac (never rotated once made) |
| 8 | Sets up the way in: `tailscale serve`, or the tunnel, or Caddy |
| 9 | Installs the background jobs (launchd): PostgreSQL first when chosen (then makes the database `phd`), the app, the tunnel or Caddy, the daily clean-up, the hourly Drive backup call, the nightly local backup |
| 9b | With `--restore-from`: stops the app, [loads the backup](#load-a-downloaded-backup), compares the counts, starts the app |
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
├── etc/                  phd.env (settings, no secrets), install.env (the flags of the last run),
│                         database.env (does the app use a database elsewhere)
├── data/                 _phd 700: phd-store.sqlite and the files folder (unless on a disk)
├── pgdata/               _phd 700: the PostgreSQL cluster, with --db postgres (unless on a disk)
├── run/                  _phd 700: PostgreSQL's socket; the build's smoke test
├── backups/              _phd 700: the nightly copies, 14 kept (unless on a disk)
└── logs/                 app.log, cron.log, store-backup.log, setup-*.log; postgres/ and postgres.launchd.log
```

## Claim your workspace

At the end the setup offers to show the **setup code** on the screen; it is never written to the
log. Or later: `sudo /opt/phd/bin/phdctl setup-code`. Open `https://<address>/setup`, type the
code and choose your email and password: you are the owner, and the code stops working.

After [loading a backup](#load-a-downloaded-backup) there is nothing to claim: the workspace has its owner,
and `/setup` stays closed. Sign in instead.

Then, from **Access**, invite people. Google or GitHub sign-in: run the wizard again, or the setup with
`--google-client-id ID` or `--github-client-id ID` (the secret is asked for, hidden) and register
`https://<address>/api/auth/google/callback` or `/api/auth/github/callback` with the provider.

On each computer that should feed the dashboard, sign the agent in to this address
(`phd login https://<address>`; see `../../START-HERE.md` "Connect your computer"). Claude sessions
then show live, and the Machine screen shows the Mac itself.

## Day to day

| Command | What it does |
|---|---|
| `sudo /opt/phd/bin/phdctl status` | What runs, which release, the last backup, free disk space, whether the app answers |
| `sudo /opt/phd/bin/phdctl check` | The lines of Settings → Cloud, each with what to do about it |
| `sudo /opt/phd/bin/phdctl check --public` | The same through the address, as a visitor sees it |
| `sudo /opt/phd/bin/phdctl logs app` | The log of the app. Also: `tunnel`, `cron`, `backup`, `postgres`, `setup` |
| `sudo /opt/phd/bin/phdctl restart` | Restarts the app |
| `sudo /opt/phd/bin/phdctl stop` | Stops the app, for work by hand on its data. `stop all` stops this Mac's own PostgreSQL too. After a restart of the Mac both run again |
| `sudo /opt/phd/bin/phdctl start` | Starts what `stop` ended |
| `sudo /opt/phd/bin/phdctl backup-now` | Makes a copy like the nightly one, now |
| `sudo /opt/phd/bin/phdctl restore` | Lists the copies there are. With a name it [loads one](#load-a-nightly-copy) |

Settings → Cloud in the dashboard shows the same checks, including which address your own request
counted as and how old the newest backup is.

## Update, roll back, uninstall

Each of these is a command of its own, in the folder of the dashboard in your clone:

| Command | What it does |
|---|---|
| `bash deploy/macmini/setup.sh update` | Fetches the new code, builds it, tries it, makes a backup and switches. It goes back by itself when the new release does not answer |
| `bash deploy/macmini/setup.sh rollback` | Goes back to the previous release |
| `bash deploy/macmini/setup.sh uninstall` | Removes the services and the code. Data, backups and secrets stay |
| `bash deploy/macmini/setup.sh uninstall --purge-data` | Makes a final backup, then removes the data, the backups, the secrets and the users too. You type the address first |
| `bash deploy/macmini/setup.sh uninstall --purge-data --save-backup-to /Volumes/Archive/phd` | The same, with the final backup in another folder |

A roll-back changes the code, not the data. If the release that you leave changed how the data is stored,
[load the backup](#load-a-nightly-copy) that the update made just before it switched. The update prints its
folder, and `sudo /opt/phd/bin/phdctl restore` lists it.
With [a database elsewhere](#a-database-elsewhere) that backup does not hold that database. Make one of it, where
it runs, before you update.
An update goes through the same steps as an install, so it never downgrades either.

**What uninstall removes and keeps.**

| | `uninstall` | `uninstall --purge-data` |
|---|---|---|
| launchd jobs, releases, the kit's Node / cloudflared / Caddy in `/opt/phd/runtime` | removed | removed |
| data, nightly copies, secrets, service users, the tunnel | kept | removed, **after the final backup** |
| the PostgreSQL cluster | kept | removed, after the final backup. With [a database elsewhere](#a-database-elsewhere) this unused cluster is removed **without** one, and the other server is not touched |
| the PostgreSQL formula (`postgresql@19`) | kept: the cluster needs the server it was made with | removed only if `programs.env` says the kit installed it **and** `brew uses --installed` names nothing else. Otherwise kept, and it says why |
| Homebrew | kept | kept. If the kit installed it, it names Homebrew's own instructions to remove it ("Uninstall Homebrew" in github.com/Homebrew/install) |
| a Node you installed (Homebrew, nvm, nodejs.org) | never touched | never touched |
| power, firewall and update settings | left on (your values from before are in `power-before.txt`) | left on |

Anything `programs.env` records as **found** (it was on the Mac before the kit) is never removed and
never changed. Homebrew commands run as you, never as root (Homebrew refuses root).

**The final backup before a purge.** Before `--purge-data` deletes anything, it backs up the store as
the app's user, the same way `sudo /opt/phd/bin/phdctl backup-now` does (SQLite's online copy, or
`pg_dump`, plus the files). It then copies that folder, with `etc/install.env` and
`etc/power-before.txt`, to `~/PhDEngineer-backups/<UTC time>-macmini/`, or to `--save-backup-to DIR`
(an absolute path). No secret is copied. The copy is yours: folders 700, files 600. It is checked with
`shasum -a 256 -c SHA256SUMS` and only then renamed from `.partial` into place. The last line of the
output is `Final backup: <folder>`. If any of this fails, nothing is deleted.

- A `DIR` inside `/opt/phd`, or inside a disk's `PhDEngineer/` folder that the purge deletes, is refused.
- With PostgreSQL the server must be running for `pg_dump`. After a plain `uninstall` it is not, so
  run `bash deploy/macmini/setup.sh --no-pull` first, then the purge.
- `--no-backup` skips the final backup. It only happens when you say so, and the output says so.
- With [a database elsewhere](#a-database-elsewhere) the final backup does not hold that database. The output says so
  before it asks. With the files in a bucket too, there is nothing here to back up, and the purge asks for `--no-backup`.
- To load it into a new install, name its folder: `sudo /opt/phd/bin/phdctl restore ~/PhDEngineer-backups/` and
  behind it the name of the folder ([Load a nightly copy](#load-a-nightly-copy)).

## Backups and restore

Three layers:

1. **Nightly copy** at 03:17: an online copy of the SQLite file (never a file copy: the newest
   writes are in the `-wal` file), checked with `PRAGMA integrity_check` — or, with PostgreSQL,
   `pg_dump -Fc` of the schema `phd` (one consistent snapshot while the app runs), read back with
   `pg_restore -l`, which must list the projects table (not of [a database elsewhere](#a-database-elsewhere)) — plus the files folder and
   a `SHA256SUMS`. It is built as `<time>.partial` and renamed only when every check passed, so a
   failed night never pushes good copies out. 14 are kept in `/opt/phd/backups`.
2. **Time Machine** to an external disk keeps `/opt/phd/backups` and `/opt/phd/etc`. The live
   `data/` and `pgdata/` folders are excluded on purpose: a copy taken mid-write is not consistent.
3. **Off the Mac**: the hourly job already calls the app's Drive backup; it does nothing until that
   feature exists (it is designed in `docs/designs/drive-backup.md`, not built).

**Limit:** `backups/` belongs to `_phd`, the user the app runs as, so a compromised app could
delete the local copies. Time Machine is the defence.

Besides these, **Settings → Backup** downloads everything as one file, from this Mac or from a dashboard
on Google Cloud ([steps](../../../phd%20documentation/user%20documentation/12-backup.md)). It is the way
to bring a cloud dashboard here: [load a downloaded backup](#load-a-downloaded-backup).

### Load a nightly copy

First see which copies there are:

```sh
sudo /opt/phd/bin/phdctl restore
```

Then load one by its name in that list, for example:

```sh
sudo /opt/phd/bin/phdctl restore 20261229T214700Z
```

| | |
|---|---|
| **You are asked** | It says what the copy holds, and loads it when you have typed the word `replace`. Without a Terminal, `--replace-data` says yes |
| **Checked first** | Each file of the copy against its `SHA256SUMS`, and the database, which must be one of this dashboard. The new data is built beside the old while the dashboard still runs. The disk needs room for both |
| **The change** | The dashboard is off for about a minute. The files are moved first. The database comes last, in one step. When something fails, all of it goes back, and the dashboard runs with what it had. Ctrl+C stops it only before the change |
| **Kept** | What was here before, never deleted by itself. SQLite: `data/replaced-<time>/`. PostgreSQL: the schema `phd_replaced_<time>`. Files: `objects/replaced-<time>/`. It takes as much room as before |
| **Back, or deleted** | The end names both commands. `phdctl restore replaced-<time>` goes back to it, and `phdctl restore --delete replaced-<time>` deletes it for good |
| **Other folders** | The path of a folder works too: the final backup of a removal, or a copy that you got back from Time Machine |
| **Another kind** | A copy with a SQLite database is not loaded into PostgreSQL, nor the other way round. A [downloaded backup](#load-a-downloaded-backup) fits both. A copy that was made with [a database elsewhere](#a-database-elsewhere) puts back the files only |

**Is something in the Bin that you want back?** Take it out before 4:23 at night. The daily clean-up then
deletes for good what has been in the Bin longer than you chose, counted from the day it was deleted.

> **Checked on 29 Dec 2026** on an Apple M1 Max with macOS 27.0.1, with SQLite and with PostgreSQL 19.0: a copy, more
> work, the copy loaded, and back again. Damaged copies, a folder that is no copy, Ctrl+C before the change and a
> `pg_restore` that breaks off in the middle leave everything as it was. macOS's own `sudo` and launchd were
> stand-ins there ([Checked on a Mac](#checked-on-a-mac)).

**A new Mac.** While the old one still runs, download a backup and its credentials file and
[load them](#load-a-downloaded-backup). From a nightly copy: run the setup there, then
`sudo /opt/phd/bin/phdctl restore` with the folder of the copy. Copy the secrets too: a new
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
--objects gcs --gcs-bucket NAME --gcs-credentials /path/to/credentials.json
                                 Google Cloud Storage. Reuse the installed credentials by omitting the path.
--objects s3 --s3-bucket NAME (--s3-region REGION | --s3-endpoint https://…)
                                 keep the files in an S3 bucket (AWS, Utho, MinIO); the keys are asked
                                 for, hidden, and kept as AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
--db postgres|sqlite             PostgreSQL by default. Fixed after the first install
--db-disk mac|/Volumes/NAME      where the database lives (asked the first time when a disk is connected)
--files-disk mac|/Volumes/NAME   where uploaded and created files live
--backups-disk mac|/Volumes/NAME where the nightly copies go
--port N                         the app's loopback port (default 4319)
--secrets keychain|file          the System keychain (default) or a root-only 0600 file
--allowed-emails LIST            only these may sign in
--restore-from FILE              load a downloaded backup, in the place of what is here ("Load a downloaded backup" above)
--restore-credentials FILE       its credentials file; the passphrase is asked for, hidden
--restore-settings LIST          take these of its settings without asking: google, github, emails
--replace-data                   say yes to the replacing without typing the word
--google-client-id ID  --github-client-id ID
--remote-login on|off            Remote Login (SSH), keys only, over Tailscale (above); absent: left as it is
--authorized-key "ssh-ed25519 …" add one PUBLIC key to ~/.ssh/authorized_keys
--screen-sharing on|off          opens System Settings with the steps (macOS lets only you switch it)
--purge-data                     (uninstall) also the data, after a final backup (above)
--save-backup-to DIR             (with --purge-data) where the final backup goes; default ~/PhDEngineer-backups
--no-backup                      (with --purge-data) no final backup: only when you say so
--no-power --no-firewall --no-updates --no-ssh-hardening   leave that part of the Mac alone
--dry-run --yes --rebuild --no-pull
--secrets-on-stdin               the wizard's way to hand over secrets (setup.sh names each one it needs)
```

Commands: `install` (the default), `update`, `rollback`, `status`, `uninstall`, and `wizard` (what the
`.command` file runs).

**Not offered here:** Firestore from a Mac (it needs a service-account key the app cannot read
yet; `docs/designs/macmini.md` designs it). For Firestore, keep the dashboard on Cloud Run
(`../README.md`). PostgreSQL is offered since the owner approved the `pg` package (19 Dec 2026).

## Troubleshooting

| You see | Do |
|---|---|
| "Tailscale is not connected" | open the Tailscale app on the Mac and sign in, then run the setup again |
| "Tailscale did not say this Mac's name" | turn on MagicDNS in the Tailscale admin console |
| the phone cannot open the `ts.net` address | the phone must be signed in to the same Tailscale network; HTTPS certificates must be on |
| the address stopped answering after a power cut | with the Tailscale app, someone must log in to the Mac (see [Start at boot](#tailscale)) |
| Settings → Cloud: "Visitor address" warns that every visitor shares one address | with the tunnel: is "Remove visitor IP headers" on at Cloudflare? Behind another proxy: set `PHD_CLIENT_IP_HEADER` to the header it overwrites |
| Settings → Cloud: "Daily clean-up" has stopped, or has never run | `sudo /opt/phd/bin/phd-cron.sh housekeeping` starts it and says what is wrong. It starts by itself at 4:23 every night. When it works by hand, only that job is missing: run `bash deploy/macmini/setup.sh` again |
| Settings → Cloud: "Nightly backup" is old, or none was ever finished | `sudo /opt/phd/bin/phdctl logs backup`, then `backup-now`. On the first day it says that the first one is made in the coming night, and nothing is wrong |
| Settings → Cloud: "Nightly backup of the files" | the app uses [a database elsewhere](#a-database-elsewhere), and the nightly copy cannot hold it. Make backups of it where it runs |
| Settings → Cloud: "The folder with the backups is not there", or "File storage" fails | an external disk is away. `sudo /opt/phd/bin/phdctl status` names it: connect it. If none is missing, run the setup again. It says what is wrong with the folders |
| `phdctl status` or `phdctl restore`: the address of the database was changed | `sudo /opt/phd/bin/phdctl restart`, then look at the dashboard ([A database elsewhere](#a-database-elsewhere)) |
| a backup says "the files folder … is not there" | connect the external disk with the files, then `sudo /opt/phd/bin/phdctl backup-now` |
| `app.log` says "waiting for the disk" | connect the external disk; the app starts within a minute. If it is connected: is `PhDEngineer/.phd-engineer` still on it? |
| "… does not belong to the dashboard's user" | that data came to the disk before its owners were turned on. If all of the folder is data of the dashboard, run the command that the message shows, then the setup again |
| "is formatted as exfat" | that disk cannot hold the data privately; reformat it as APFS in Disk Utility (this erases it) or choose another |
| `5: Input/output error` from launchctl | wait a few seconds and repeat; the setup retries this by itself |
| the app does not start | `sudo /opt/phd/bin/phdctl logs app` |
| "PostgreSQL did not start within 30 seconds" | `sudo /opt/phd/bin/phdctl logs postgres`; with the database on a disk, is the disk connected? |
| Settings → Cloud: "Database durability" warns | run the setup again: it writes `wal_sync_method = fsync_writethrough` back and restarts the server |
| "the cluster … is PostgreSQL 17: it keeps running on postgresql@17" | nothing is wrong: the cluster stays on its own major. To move it to 19, follow [A cluster keeps its major](#postgresql) |
| "runtime/node is node … newer than the … in versions.env: kept" | this clone is older than the one that installed that Node: `git pull`, then run the setup again |
| "the store backup failed (above), so nothing was deleted" | with PostgreSQL, run `bash deploy/macmini/setup.sh --no-pull` first so its server runs, then the purge again; or `--no-backup` if you are sure |
| "The dashboard is using this database now" while a backup is loaded | another program has the database open. Close it, then run the same command again |
| "the dashboard stays stopped until the whole backup is here" | the new data is loaded, and a file could not be moved: a folder may not be changed, or the bucket did not answer. The line above names it. Put that right and run the same command again: it goes on from there |
| "Another restore into this dashboard is running" | wait until the first one has ended, then look at the dashboard. The second one changed nothing |
| "… cannot be loaded (the reason is above)" | the backup is cut or damaged. Download it again |
| "the backup was not loaded (the reason is above)" | nothing was changed. If two of its files cannot be on one disk, move one to another folder in the old dashboard (the project's **Files** tab, **Assets**) and download the backup again |
| "the dashboard on this Mac is older than this step" | `bash deploy/macmini/setup.sh update`, then the command with `--restore-from` again |
| "the final backup cannot go to …" | choose a folder outside `/opt/phd` and outside the disk's `PhDEngineer/` with `--save-backup-to` |

## Checked on a Mac

On an Apple M1 Max MacBook Pro with macOS 27.0.1, the Mac harness passed **423 checks** with
simulated service accounts (30 December 2026). It runs under `/bin/bash` 3.2, uses real file modes, `plutil`, `sqlite3`,
checksums and Git, and substitutes commands that would change this Mac. Both modes require the
macOS sandbox, Python 3 from the developer tools and a Node executable.

From the dashboard folder, run the unprivileged checks with the first command. The second command
is an independent administrator run for real ownership and cross-account file access. Both run
inside a disposable folder. Only run the second from a trusted checkout.

```sh
/bin/bash deploy/macmini/test/run.sh --user
```

```sh
sudo env PHD_WIZARD_NODE="$(command -v node)" /bin/bash deploy/macmini/test/run.sh
```

A separate test ran a PostgreSQL 19.0 server built from source under the current user. It used
the kit’s wrapper, a private Unix socket, peer authentication and `fsync_writethrough`. It exercised
a local HTTPS endpoint with Caddy, the production dashboard, setup, login, writing two projects,
`pg_dump`, checksum verification, restore into a separate database, fast shutdown and restart.
Google Storage and S3 used local test servers. Real bucket access still needs provider credentials.

On 27 December 2026 the same PostgreSQL took a [downloaded backup](#load-a-downloaded-backup), empty and
filled, with the command that the setup runs. The commands that bring the old data back were run as they
stand above, on SQLite and on PostgreSQL. In the harness the backup goes into SQLite. A restore through the
setup into PostgreSQL, with the real background jobs, remains for the target Mac mini.

### Checks on the target Mac mini

- `launchctl bootstrap`, `bootout` and `kickstart`, and that the app comes back after a restart;
- `sudo -n -E -H -u _phd` from a root LaunchDaemon, and that data is readable only by the intended account;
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
  rests on scriptingosx.com's "Launching Scripts #2"); that Safari follows the local `open` address;
  that `sudo` inside the install the wizard starts does not ask again while Terminal stays open; and
  the page with VoiceOver. The wizard was rendered in Chrome on the M1 Max MacBook Pro, including a
  phone and tablet viewports. Finder launch and Safari remain unchecked.
- **PostgreSQL (`--db postgres`):** Homebrew's installer run with `NONINTERACTIVE=1` while `sudo` is
  held (does it ask again?); `brew install postgresql@19` and that `brew --prefix` answers
  `/opt/homebrew/opt/postgresql@19`; `brew uses --installed postgresql@19` and `brew uninstall` as
  you during a purge; the pg_upgrade steps from 17 to 19 above, on a Mac; `initdb` as `_phd` through `sudo -n -u`; that the server takes
  `wal_sync_method = fsync_writethrough` and a socket in `/opt/phd/run` (mode 0700) with peer
  authentication for the role `_phd`; the launchd job as `_phd`, and that `launchctl bootout` stops
  it with the fast shutdown (`postgres.launchd.log` ends with "exited with status 0"); `pg_dump` and
  `pg_restore -l` as `_phd`; the app's self-check ("PostgreSQL answered", "Database durability" ok).
  The harness substitutes Homebrew and PostgreSQL programs. The separate server test ran under a local user.
  Run this check on the target host as the actual `_phd` account.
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
| `versions.env` | Node, cloudflared and Caddy: version, address and SHA-256 (Node 26.15.1 and cloudflared 2026.12.2 checked 20 Dec 2026; Caddy 2.11.9, still the newest that day); the PostgreSQL formula for a new cluster (`postgresql@19`); Homebrew's installer by commit and SHA-256 (checked 20 Dec 2026). The least a run installs, never a ceiling |
| `lib/common.sh` | paths, users, output, `act` (every change goes through it, so a dry run shows all), `render`, launchd helpers |
| `lib/secrets.sh` | the only code that reads or writes a secret |
| `lib/credentials.mjs` | says what a backup's credentials file holds, by name, and hands one value of it to a pipe |
| `lib/disks.sh` | external disks: the list, the format, the marker file, "is it really there" |
| `lib/store.sh` | where the data lies, for the two scripts below that copy it and put it back |
| `bin/phd-start.sh` | started by launchd as root: reads the secrets, starts Node as `_phd` on 127.0.0.1 with the body guard. `phd-start.sh restore` loads a backup with the same settings, secrets and user |
| `bin/phd-tunnel.sh` | the same for cloudflared |
| `bin/phd-cron.sh` | the scheduled calls into the app, over 127.0.0.1, the secret on curl's stdin |
| `bin/phd-store-backup.sh` | the nightly copy (SQLite's online copy, or `pg_dump` of the Mac's own PostgreSQL) |
| `bin/phd-store-restore.sh` | puts such a copy back, or what an earlier restore put aside, as `_phd`. `phdctl restore` runs it |
| `bin/phd-postgres.sh` | started by launchd as `_phd` with `--db postgres`: waits for the database's disk, runs Homebrew's `postgres`, turns launchd's stop into the fast shutdown |
| `bin/phdctl` | day-to-day commands |
| `launchd/*.plist.in` | the background jobs |
| `etc/*.in` | the settings file, the tunnel's and Caddy's configuration, log rotation |
| `test/run.sh`, `test/kit.sb`, `test/stubs/` | The [Mac harness](#checked-on-a-mac) exercises installation, update, recovery and removal in a disposable folder |

`test/macmini.test.ts` (part of `npm test`) holds this folder to the app: every setting the wrapper
passes is read by the app, the settings file holds no secret, the address header matches the
proxy, the downloads are pinned, the launchd files are well formed, and each block of commands on this
page is one that can be pasted. `test/macRestore.test.ts` loads real copies on SQLite and on PostgreSQL.
