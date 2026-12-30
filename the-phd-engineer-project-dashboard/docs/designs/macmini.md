# The PhD Engineer on a Mac mini (M2): one command, your own domain, no Docker

> **Amended 20 Dec 2026** (the owner: "always use latest LTS services", "do not downgrade it",
> "in the clean process do not uninstall because it already there", "backup the database in a
> folder"). The kit now pins **Node 26.15.1** (26 "Lithium", the newest LTS) and cloudflared
> 2026.12.2. New clusters use **Homebrew's `postgresql@19`**. §1's "Node 24, not 22 or 26" is
> superseded. `next build` ran on Node 26.15.1 first. `npm test` used `--experimental-transform-types`,
> which Node 26 removed; it now runs on Node's own type stripping with no flag (the source was made
> erasable-only for it), which works the same on Node 22.18+, 24 and 26. The Cloud Run image is
> `node:26-slim`.
> - **Never downgrade.** A runtime link already on a newer version is kept. A PostgreSQL cluster
>   keeps its major, on `postgresql@<that major>`, and pg_upgrade is left to the person (README).
>   The kit never runs `brew upgrade`.
> - **A ledger.** `/opt/phd/etc/programs.env` records what was **found** and what was **installed**
>   (Homebrew, the PostgreSQL formula), each line written once.
> - **Uninstall.** Nothing found is ever removed. `--purge-data` removes the formula only if the kit
>   installed it and nothing uses it, and never removes Homebrew.
> - **A final backup.** `--purge-data` first makes a checked backup outside `/opt/phd`, in a folder
>   that belongs to the admin (`--save-backup-to DIR`, `--no-backup`).
>
> A Node the person installed is still never used or touched, for §1's reason. The text below is
> the design as it was on 2026-12-14 and 19 Dec; `deploy/macmini/README.md` is the current guide.

Design and build spec, 2026-12-14. Builds on `platform/local-data.md` (SQLite by default, Postgres
option, files in a folder, no MongoDB, no MinIO). One choice there is changed for a real problem
(§9.2: no separate case-sensitive APFS volume). Everything else is kept.

Prototype, all in the scratchpad (nothing was written to the repository):

| What | Where |
|---|---|
| `deploy/macmini/` as it would be committed (setup.sh, update.sh, lib, bin, launchd, etc, versions.env, test harness + stubs) | `/tmp/claude-0/s/201941433490/scratchpad/macmini/deploy-macmini/` |
| App changes (reference implementation, diff against `6d9bd87`) | `/tmp/claude-0/s/201941433490/scratchpad/macmini/app-changes.diff` |
| New tests | `/tmp/claude-0/s/201941433490/scratchpad/macmini/clientIp.test.ts`, `.../macmini/macmini.test.ts` |
| App copy the tests and the spike ran in | `/tmp/claude-0/s/201941433490/scratchpad/macmini/app/` |
| Spike script and recorded results | `/tmp/claude-0/s/201941433490/scratchpad/macmini/spike/run-spike.sh`, `.../spike/results.txt` |
| Harness output (93 checks; critic re-run with 4 added checks: 97) | `/tmp/claude-0/s/201941433490/scratchpad/macmini/harness.txt`; critic: `/tmp/claude-0/s/201941433490/scratchpad/macmini/critic/harness4.txt` |

---

## 0. The decision on one screen

```sh
cd the-phd-engineer-project-dashboard          # in a clone, as your normal admin user (not sudo)
bash deploy/macmini/setup.sh --domain phd.example.com
```

That command is the whole install, and it is safe to run again. A second run with the same flags
reports `0 change(s)` (tested). Later:

```sh
bash deploy/macmini/setup.sh update      # git pull, build a new release, test it, back up, switch, roll back on its own if unhealthy
bash deploy/macmini/setup.sh rollback    # back to the previous release
bash deploy/macmini/setup.sh uninstall   # services and code go; data, backups, secrets stay (--purge-data removes them too)
sudo /opt/phd/bin/phdctl status | check [--public] | logs | restart | stop [all] | start | backup-now | restore | setup-code
```

| Question | Answer |
|---|---|
| Runtime mode | **`PHD_MODE=hosted`**. Sign-in required, `Secure` cookies, `PHD_SECRET` and a setup code required. Three small app changes let hosted mode keep its data on the Mac's disk (§2) |
| Data | SQLite file + files folder under `/opt/phd/data` (local-data default). `--db postgres` (Homebrew `postgresql@17`, socket only, peer auth). `--firestore` keeps Firestore + Cloud Storage |
| Public address | **Cloudflare Tunnel** by default: no open ports, no router changes, works behind CGNAT, TLS at Cloudflare. `--proxy caddy`: Caddy on 80/443 with Let's Encrypt, you forward ports on the router |
| App process | Next.js standalone `server.js` + the body guard, on **127.0.0.1** only, as the hidden user `_phd`, from a root-owned read-only release folder |
| Client address | Broken today behind a local proxy (every visitor counts as `127.0.0.1` behind Caddy: one shared sign-in lockout, measured). Fix: `PHD_CLIENT_IP_HEADER`, honoured only from a loopback peer (§3) |
| Secrets | Generated **on the Mac** by setup, kept in the **System keychain** (default) or a root-only 0600 file. Read by root wrappers at start, handed to the child's environment. Never in argv, a plist, a log, the repo or the chat (checked by the harness) |
| Services | 6 LaunchDaemons: app, tunnel (or caddy), housekeeping (daily), drive-backup (hourly), store-backup (nightly), postgres (option) |
| The Mac | Never sleeps, restarts after a power failure and after a freeze, firewall + stealth on, automatic security updates, SSH keys-only if SSH is on, FileVault advice, Time Machine exclusions for the live database |
| What a person does | (1) type the Mac password once (sudo); (2) sign in to Cloudflare in a browser; (3) optionally paste OAuth client secrets (hidden input); (4) press Enter to see the setup code on the Mac's screen and claim the workspace at `https://<domain>/setup`; (5) FileVault, a UPS, Time Machine disk, Drive backup |
| Verified | On Linux: bash syntax, shellcheck 0.12.0 clean, plistlib on every plist, a 93-check harness (97 after the critic's additions; install, idempotent re-run, update, auto-rollback, rollback, proxy switch, uninstall, purge, no secret leaks), the real wrappers + Caddy 2.11.9 + Node 24.24.0 + the built app in a network namespace (spike). **Not** verified: anything only macOS can show (§13) |

---

## 1. Why these choices

**Cloudflare Tunnel by default, Caddy as the option.** A home or office Mac mini usually sits behind a
router with a changing public address, often behind CGNAT. The tunnel needs none of that: `cloudflared`
makes outbound connections to Cloudflare, the Mac accepts no inbound connection at all (firewall in
stealth mode), and Cloudflare terminates TLS. The cost is that the domain's DNS must be on Cloudflare
(free plan is enough; a partial CNAME setup needs a paid plan) and that Cloudflare sees the traffic.
Caddy is for people who do not want that: Let's Encrypt on the Mac, ports 80/443 forwarded on the router,
an A/AAAA record (dynamic DNS if the address changes). It does not work behind CGNAT; setup says so.

**Pinned runtimes from the projects, not Homebrew, for what runs as a daemon.** Node 24.24.0
(nodejs.org), cloudflared 2026.12.0 and Caddy 2.11.9 (GitHub release assets) are downloaded over HTTPS,
checked against SHA-256 values committed in `deploy/macmini/versions.env`, and unpacked root-owned into
`/opt/phd/runtime/<name>-<version>`. Reasons: exact versions (Homebrew's `node` follows the newest
release, and `node@24` moves within the line); a daemon never runs a binary that an admin-writable
Homebrew prefix could change; uninstall is `rm -rf`. Homebrew is installed (from a pinned commit of
`Homebrew/install`) only for `--db postgres`. **Exception (critic):** with `--db postgres` the
`com.phdengineer.postgres` daemon runs Homebrew's own `postgres` binary from the admin-writable
`/opt/homebrew`, as `_phd`. Any program running as the admin user, without the password, can replace that
binary and so read and change the database; a `brew upgrade` also swaps it under the running server. The
default (SQLite) has no such path. Open: copy the keg root-owned into `/opt/phd/runtime/postgresql-17.x` like
the other runtimes.

**Node 24, not 22 or 26.** `node:sqlite` on 24.24.0 is a release candidate with no warning
(SQLite 3.54.1, checked); 24 is maintenance LTS until 2028-04-30. Node 26 became LTS with 26.13.0 on
2026-10-28 (nodejs.org release index; the critic corrected an earlier "2026-12-07", which is the date of the
26.15.0 and 24.24.0 security releases);
moving to it is a one-line change in `versions.env` after the app's test suite has run on it. The
Cloud Run image (`Dockerfile`) is still `node:22-slim`; aligning it is a separate change (§10.4).

**hosted, not local + `PHD_AUTH=required`.** Local mode signs requests with a `forge.key` file when
`PHD_SECRET` is missing and needs no setup code: the first visitor on the public domain could claim the
workspace. Hosted mode refuses both (§2).

**A separate build user.** `npm ci` runs third-party install scripts. They run as `_phdbuild`, who cannot
read the admin's home or keychain, the secrets or the data, and cannot write the releases.

**Each account opens its own files; root does not (29 Dec 2026, #card2006).** `_phd`, `_phdproxy` and `_phdbuild`
can put a link in the place of any file in a folder of their own. Root would follow it: tried on macOS, a link
beside `pgdata/phd-engineer.conf` made the setup give a whole system folder to `_phd`, and a link in the build
folder made it copy a file that only root may read into a release that is open to all. So what lies in `data`,
`backups`, `objects`, `pgdata`, `run`, `build`, `proxy` or the logs of PostgreSQL, the tunnel and Caddy is read
and written by the account that owns the folder (`as_user` in `lib/common.sh`; `install_content` does it for a
file of another account), and what leaves such a folder goes through a pipe: the account packs, root unpacks,
without owners, set-user-ID bits, access lists or flags. Root may ask about a file there (`test`, `stat`, `ls`)
and delete it (`rm` follows no link). The harness notes each time that root does more, and wants no note at its
end (section 17 of `test/run.sh`).

---

## 2. Runtime mode: what `PHD_MODE=hosted` changes, and the code it needs

`K_SERVICE` is absent on a Mac, so `PHD_MODE=hosted` is set explicitly (in `/opt/phd/etc/phd.env`;
`bin/phd-start.sh` refuses to start Node otherwise).

| What hosted changes (code) | On the Mac | Change needed |
|---|---|---|
| `authRequired()` true: `src/proxy.ts` gate, `/login` and `/setup`, auth routes, MCP `signPrincipal`, devices, Claude sync | wanted: the app is on the public internet | none |
| `secret.ts`: `PHD_SECRET` required, no `forge.key` fallback | setup generates it (64 chars, `/dev/urandom`) into the keychain | none |
| `signIn.setupCodeRequired()`: the owner claim is closed without `PHD_SETUP_CODE` | setup generates it; `phdctl setup-code` shows it **on the Mac's terminal only** (written to `/dev/tty`, never stdout or a log) | none |
| `Secure` cookies: `isHttps` = `publicOrigin(req)` starts with `https` | `PHD_PUBLIC_URL=https://<domain>`. Node sees plain http from loopback, and the cookies are still `Secure` (spike E12) | none |
| `publicOrigin()` prefers `PHD_PUBLIC_URL`: CSRF origin check, OAuth redirect URIs, links | set by setup. OAuth redirect URIs to register: `https://<domain>/api/auth/google/callback`, `/github/callback` | none |
| `config.dataDir` defaults to `/tmp/phd-data` when hosted | macOS empties `/tmp` at boot: data would vanish | **config.ts**: hosted + (sqlite, or fs with a durable disk) without `PHD_DATA_DIR` throws. Setup sets `PHD_DATA_DIR=/opt/phd/data` |
| objects default `gcs` when hosted; db default `firestore` | setup sets both backends explicitly | **config.ts**: `PHD_DISK_DURABLE=1` makes `fs` the hosted default (with no bucket) |
| `cloudStatus`: non-Firestore db reads "in-memory… fail" when hosted; `fs` + hosted "fail"; fixes say "run deploy.sh again" | the settings page would show red on a healthy Mac | **cloudStatus.ts / runtime.ts**: sqlite/postgres "ok"; `fs` fails only when hosted and not durable; fix text by `PHD_PLATFORM`; new `client-ip` check; (G4) backup age |
| Standalone `server.js` binds `HOSTNAME` or `0.0.0.0` | must be loopback (§3) | `HOSTNAME=127.0.0.1`; the wrapper refuses anything else |
| Body guard (`node --require ./server/bodyGuard.cjs`) | required: bounds upload memory, and is the only code that knows a request's TCP peer | **bodyGuard.cjs**: `peer()` |
| `KEEP_ALIVE_TIMEOUT` | 100 000 ms in the app > 90 s at cloudflared/Caddy, so the proxy closes idle connections first (no 502 race) | none |

### 2.1 Exact code (reference implementation in the app copy; `tsc --noEmit` 0, `next build` 0, `npm test` 392 tests, 0 fail, 29 skipped for missing servers)

`src/lib/config.ts` (on top of local-data's G4 version, same file):

```ts
  // >>> PHD_DISK_DURABLE=1: this machine's disk outlives the process (a Mac mini, a server) — unlike a
  // Cloud Run instance, whose disk is memory. Only then may hosted mode keep data on local disk.
  const durable = env("PHD_DISK_DURABLE") === "1";
  const objects = pick("PHD_OBJECTS_BACKEND", OBJECT_BACKENDS, bucket || (hosted && !durable) ? "gcs" : "fs");
  const dbBackend = pick("PHD_DB_BACKEND", DB_BACKENDS, "firestore");
  const dataDirEnv = env("PHD_DATA_DIR");
  // >>> RULE: a hosted process that keeps its ONLY copy of data on local disk must be told where.
  if (hosted && !dataDirEnv && (dbBackend === "sqlite" || (objects === "fs" && durable))) {
    throw new Error("PHD_DATA_DIR is not set — a hosted server that keeps its data on this machine needs a durable folder (deploy/macmini/README.md)");
  }
```

`src/lib/runtime.ts`: `diskIsDurable()` (`PHD_DISK_DURABLE === "1"`) and `redeployHint()`
(`PHD_PLATFORM=macmini` → "Run deploy/macmini/setup.sh again on the Mac…"; `K_SERVICE` → the deploy.sh
text; otherwise "Check this server's environment settings, then restart it.").

`src/lib/cloudStatus.ts`: `const REDEPLOY = redeployHint()` (inside the function, not a module constant);
db check: `memory` keeps its fail/warn with the fix "Set PHD_DB_BACKEND=firestore (Google Cloud) or sqlite
(your own machine)"; `sqlite`/`postgres` → ok "SQLite answered in N ms"; bucket check fails only when
`hosted && !diskIsDurable()`; new hosted check `client-ip` (§3.4). Still to add in G4 (local-data §5.6):
the age of the newest backup in `PHD_BACKUP_DIR` (warn after 36 h). `test/macmini.test.ts` fails until
something in `src/` reads `PHD_BACKUP_DIR`: that is the merge gate.

Full diff: `/tmp/claude-0/s/201941433490/scratchpad/macmini/app-changes.diff`.

### 2.2 Optional: Firestore from the Mac (`--firestore`)

Outside Google Cloud there is no metadata server. Setup stores a service-account key, base64, as the
secret `PHD_GCP_CREDENTIALS_B64` (read from a file path the person types; then they delete the file).
`src/lib/store/firestore/client.ts` and `src/lib/store/gcsObjects.ts` must pass
`credentials: JSON.parse(Buffer.from(b64, "base64"))` when it is set (group M4). Organisations with the
policy `iam.disableServiceAccountKeyCreation` cannot create keys; they should keep the app on Cloud Run.
This is the only path that makes the Mac depend on Google Cloud, and it is not the default.

---

## 3. The client address behind a local proxy

### 3.1 The problem, from the code

`clientIp()` (`src/lib/auth/http.ts`) takes the **right-most** `X-Forwarded-For` entry. On Cloud Run that
is right: Google's front end appends the address it saw. Sign-in throttles (`login-ip:<ip>` 40,
`login:<email>|<ip>` 8, 15-minute window), the known-browser limit and the audit log all key on it. Next's
server adds `X-Forwarded-For: <socket address>` only when the header is absent.

On the Mac the app is reached through a proxy on the same machine:

- **cloudflared → Node.** cloudflared copies the edge's headers to the origin request (source,
  2026.12.0: `quic_connection.go` adds the edge metadata headers; the origin `http.Transport` adds no
  `X-Forwarded-For` of its own). Cloudflare sets `CF-Connecting-IP` to the visitor and appends the visitor
  to `X-Forwarded-For`. So the right-most entry is the visitor **today**, by accident, and only while
  nothing sits in between and the zone does not use the "Remove visitor IP headers" managed transform.
- **Caddy → Node** (Caddy ≥ 2.5 with no `trusted_proxies`): Caddy **replaces** `X-Forwarded-For` with its
  own TCP peer. Direct visitors are then correct, but **cloudflared → Caddy → Node** (a common "Caddy in
  front for logs" setup) makes every visitor `127.0.0.1`.

### 3.2 Spike: what the route handler actually saw

The real wrapper (`bin/phd-start.sh`, root → `sudo -u nobody` → `node --require ./server/bodyGuard.cjs
server.js`) started the built app (Next 16.5.1, Node 24.24.0) on 127.0.0.1:18431, from a root-owned
release, in a private mount + network namespace (`unshare -m -n`; loopback plus a TEST-NET address
192.0.2.2 for "a visitor on the LAN"). Caddy 2.11.9 (release binary, checksum checked) ran as `nobody`.
cloudflared's request was reproduced with the exact header set the edge sends (`CF-Connecting-IP`,
`X-Forwarded-For: <client-supplied>, <visitor>`, `X-Forwarded-Proto: https`, `CF-Ray`, `CDN-Loop`,
`CF-Visitor`) from a loopback peer, which is what cloudflared is. A spike-only route echoed what the
handler saw (never in the repository).

| # | Path | X-Forwarded-For seen | Peer | Today (B) | With the fix (A) |
|---|---|---|---|---|---|
| E1 | direct, nothing forwarded | 127.0.0.1 (added by Next) | 127.0.0.1 | 127.0.0.1 | 127.0.0.1 |
| E2 | direct, forged XFF | 6.6.6.6 | 127.0.0.1 | 6.6.6.6 | 6.6.6.6 (only reachable from the Mac itself) |
| E4 | LAN visitor → Caddy | 192.0.2.2 | 127.0.0.1 | 192.0.2.2 | 192.0.2.2 |
| E5 | LAN visitor → Caddy, forged XFF | 192.0.2.2 (Caddy replaced it) | 127.0.0.1 | 192.0.2.2 | 192.0.2.2 |
| E6 | cloudflared → Node | 198.51.100.7, 203.0.113.50 | 127.0.0.1 | 203.0.113.50 | 203.0.113.50 via `cf-connecting-ip` |
| **E7** | **cloudflared → Caddy → Node** | **127.0.0.1** | 127.0.0.1 | **127.0.0.1 for everyone** | 203.0.113.50 via `cf-connecting-ip` |
| E5b | LAN visitor → Caddy with `header_up X-Real-IP {remote_host}`, forging XFF, X-Real-IP and CF-Connecting-IP | 192.0.2.2 | 127.0.0.1 | — | 192.0.2.2 via `x-real-ip` (Caddy overwrote the forgery) |
| **E5c** | LAN visitor → **plain** Caddy, app trusting `cf-connecting-ip`, forging it | 192.0.2.2 | 127.0.0.1 | — | **6.6.6.6** — why the header must match the proxy that sets it (§3.3 rule 4) |
| E8 | server on 0.0.0.0, LAN stranger forging CF-Connecting-IP | 192.0.2.2 | 192.0.2.2 | — | 192.0.2.2 (non-loopback peer: header ignored) |
| E10 | started without the body guard, CF headers | as E6 | unknown | — | 203.0.113.50 via XFF (header ignored: peer unknown) |
| E9 | `HOSTNAME=0.0.0.0` in phd.env | — | — | — | wrapper refuses: "HOSTNAME … must be 127.0.0.1" |

**The consequence, measured (E11):** behind cloudflared → Caddy, eight wrong passwords from visitor
203.0.113.50, then one attempt from a different visitor 203.0.113.99, same account:

```
A (fix):   visitor 1 ×9 → 401 401 401 401 401 401 401 401 429 ; visitor 2 → 401
B (today): visitor 1 ×9 → 401 401 401 401 401 401 401 401 429 ; visitor 2 → 429   ← locked out by someone else
```

Also recorded: the owner claim through the simulated tunnel returned 200 and set `phd_session` and
`phd_known` with `HttpOnly; SameSite=Lax; Secure` (E12); the SSE feed `/api/live` streamed through Caddy
(`retry: 3000`, `: connected`) (E13); a project created through the tunnel was still there after the app
was stopped and started again by the wrapper (SQLite file `nobody 600`, WAL and SHM `600`, objects folder
`700`, data folder `700`); the release folder was not writable by the service user; the self-check over
loopback was all green; no secret value appeared in `app.log`, the self-check output or any log. Every
process the spike started was stopped by pid.

### 3.3 The fix

```ts
export const CLIENT_IP_HEADERS: ReadonlySet<string> = new Set(["cf-connecting-ip", "true-client-ip", "x-real-ip"]);
export function pickClientIp(headers: Headers, peer: string | null, trusted: string | null): { ip: string | null; via: ClientIpSource } {
  if (trusted && isLoopback(peer)) {
    const v = (headers.get(trusted) || "").trim();
    if (v && isIP(v.replace(/^\[|\]$/g, ""))) return { ip: v.slice(0, 64), via: "header" };
  }
  // otherwise exactly today's rule: right-most X-Forwarded-For
}
export function clientIp(req) { const s = clientIpHeaderSetting(); return pickClientIp(req.headers, connectionPeer(), typeof s === "string" ? s : null).ip; }
```

`server/bodyGuard.cjs` gains `peer()` on the frozen global it already exports for `refused()`:

```js
Object.defineProperty(globalThis, Symbol.for("phd.bodyGuard"), {
  value: Object.freeze({
    refused() { const ctl = current.getStore(); if (ctl) release(ctl); },
    // >>> WHY: only the server knows a request's TCP peer; src/lib/auth/http.ts trusts a proxy header
    // only when that peer is this machine (PHD_CLIENT_IP_HEADER). Read-only, per request (AsyncLocalStorage).
    peer() { const ctl = current.getStore(); return (ctl && ctl.socket && ctl.socket.remoteAddress) || null; },
  }),
});
```

The rules (each pinned by `test/clientIp.test.ts`, 8 tests, pass):

1. The header is used only when `PHD_CLIENT_IP_HEADER` names it, from an **allow-list** (`cf-connecting-ip`,
   `true-client-ip`, `x-real-ip`; never `x-forwarded-for`, never an arbitrary name).
2. Only when the request's TCP peer is **loopback** (127/8, ::1, ::ffff:127.x) — known only through the body
   guard; without it (dev server, tests) the header is ignored.
3. Only when the value is **one IP address**; otherwise the old rule.
4. The header is one that the proxy **overwrites**: Cloudflare's edge sets `CF-Connecting-IP`; Caddy is
   configured with `header_up X-Real-IP {remote_host}`. Setup pairs them (tunnel → `cf-connecting-ip`,
   caddy → `x-real-ip`); E5c shows what a mismatch would allow.
5. Node listens on `127.0.0.1` only (wrapper refuses otherwise), so every loopback peer is a process on the
   Mac itself — the same trust boundary as the Mac's own users.
6. Unset (Cloud Run, Docker): behaviour is byte-for-byte today's.

`oauth/register` uses `clientIp()` without `throttleAddress()` (IPv6 /64 grouping) — a pre-existing nit,
listed for the security group, not changed here.

**Cron routes on the public domain (critic check).** The tunnel and Caddy forward every path, so
`/api/cron/housekeeping` and `/api/cron/setup` are reachable from the internet. Both routes (read at
`d05b51f`) demand `Authorization: Bearer <PHD_CRON_SECRET>` and answer as closed when the secret is unset,
so reachability is not access. Blocking `/api/cron/*` at the proxy would also break `phdctl check --public`,
which runs the setup self-check through the domain; left as is, by choice.

### 3.4 Self-check `client-ip` (hosted only)

- `fail` when `PHD_CLIENT_IP_HEADER` is set to a name outside the allow-list;
- `warn` when it is set but no peer is known (started without the body guard);
- `warn` when the request carries `CF-Ray` or `Via` (it came through a proxy) and the address still reads
  as loopback ("every visitor shares one address: sign-in limits would lock everyone out together");
- `ok` otherwise, saying which address this request counted as and where it came from.

`phdctl check --public` runs the self-check through the domain, so on a tunnel install it reports
"counted as <your address> (from cf-connecting-ip …)".

### 3.5 Docs

`docs/cloud-contract.md` §1 gains rows: `PHD_CLIENT_IP_HEADER` (allow-list, loopback-only, pairs with the
proxy), `PHD_DISK_DURABLE`, `PHD_PLATFORM`, `PHD_BACKUP_DIR`, and a note on `HOSTNAME`/`KEEP_ALIVE_TIMEOUT`
for self-hosting. `server/README.md` documents `peer()`. `deploy/macmini/README.md` "Your domain" explains
the pairing and the Cloudflare transform that strips visitor headers.

---

## 4. The one command: `deploy/macmini/setup.sh`

Path in the repository: `the-phd-engineer-project-dashboard/deploy/macmini/setup.sh` (next to
`deploy/deploy.sh`). It finds the git top level itself, so it works whether the dashboard is the
repository or a sub-folder of it (tested both ways in the harness's layout).

### 4.1 Interface

```
bash deploy/macmini/setup.sh [install|update|rollback|status|uninstall] [options]
  --domain NAME             required the first time; remembered in /opt/phd/etc/install.env
  --proxy tunnel|caddy      default tunnel
  --db sqlite|postgres      default sqlite;  --firestore (= --db firestore --objects gcs, needs --gcp-project, --gcs-bucket)
  --objects fs|s3           default fs; s3 needs --s3-endpoint, --s3-bucket (keys asked, hidden)
  --port N                  loopback port, default 4319
  --secrets keychain|file   default keychain
  --allowed-emails LIST  --google-client-id ID  --github-client-id ID  --acme-email ADDRESS (caddy)
  --tunnel-token-stdin      a tunnel made in the Cloudflare dashboard: paste its token (hidden)
  --overwrite-dns  --forget-cloudflare-login
  --no-power --no-firewall --no-updates --no-ssh-hardening --no-pull --rebuild
  --dry-run  --yes  --uninstall [--purge-data]  -h
```

No flag carries a secret: anything on a command line lands in shell history and in `ps` for every user.
`update.sh` is a two-line wrapper for `setup.sh update`.

### 4.2 Person-steps, in the order they come

1. **Password** (step 0): `sudo -v` — macOS asks for the admin's login password, typed into sudo, never
   into the script. A background `sudo -n -v` every 50 s keeps it valid; it is stopped by pid on exit.
2. **Cloudflare sign-in** (step 8, tunnel only, first run): "Press Enter"; `cloudflared tunnel login` runs as
   the admin and opens the browser (or prints a link to open on any device; works over SSH). The person
   picks the zone holding the domain. Skipped on re-runs (the tunnel token is already stored).
3. **Hidden input** (step 7, only when asked for by flags): OAuth client secrets, S3 keys, the path of a
   service-account key. `read -s` from `/dev/tty`, piped straight into the store, the variable cleared.
   With no terminal they are skipped with the exact command to run later.
4. **Setup code** (end): "Press Enter to show the one-time setup code on this screen (it is not written to
   the log)". The person opens `https://<domain>/setup`, types it, and becomes the owner. The code then
   stops working (claim closed).

`--yes` answers confirmations, never a secret prompt. In `--dry-run` nothing is asked, and nothing on the
system changes except the run's own log in `~/Library/Logs/PhDEngineer/` and a lock folder in `$TMPDIR` that
is removed on exit (`sudo -v` is still asked, for the read-only checks). *(Critic: before the fix a dry run
also ran `launchctl enable` for every job.)*

### 4.3 Step list (each step: check first, change only what differs)

All changes go through three helpers in `lib/common.sh`: `act "description" cmd…` (prints `[dry-run] would …`
in a dry run; dies with "could not …" on failure; counts the change), `install_content path owner group mode`
(writes atomically via temp + `mv`, only when the content differs, returns 1 when identical so callers know
whether to reload), `ensure_dir path owner group mode` (creates or corrects drift). The run ends with
"Done: N change(s), M warning(s)".

| Step | Checks | Changes | Error handling |
|---|---|---|---|
| 0 Start | arguments; settings from the last run (`install.env`) fill what this run omits; domain syntax; proxy/db/objects/secrets/port values; **a changed `--db` after install is refused** ("is a migration, not a setup flag") | log to `~/Library/Logs/PhDEngineer/setup-<UTC>.log` (0600 in a 0700 folder), copied to `/opt/phd/logs/` at the end; lock folder in `$TMPDIR` | `set -euo pipefail`, never `set -x`; `trap` removes the lock, stops the sudo keepalive and any smoke-test process by pid, deletes the root-only temp folder |
| 1 This Mac | `uname` Darwin/arm64; `sw_vers` ≥ 13.5 (Node 24); not root; admin (`dseditgroup`); the app is present; git checkout; Command Line Tools (`xcode-select -p`); ≥ 10 GB free | — | stops with the exact fix (e.g. `xcode-select --install`) |
| 2 Runtimes | `runtime/<name>-<version>/<bin>` exists; `runtime/<name>` link target | download (`curl --proto =https --tlsv1.2`) into a root-only temp folder; `shasum -a 256` must equal `versions.env`; unpack to `<dir>.partial`, `chown -R root:wheel`, `chmod -R go-w`, `mv` into place; relink | a mismatch stops before anything is unpacked ("Nothing was installed") |
| 3 Users | `dscl . -read /Users/<u>`; not in `admin`; shell `/usr/bin/false` | `_phd`, `_phdproxy`, `_phdbuild`: first free id in 300–499 unused as UID and GID, group of the same name, `Password *`, home `/var/empty`, `IsHidden 1` | an existing admin of that name stops the run |
| 4 Folders | owner:group:mode of each | layout in §6; helper scripts `bin/*` (root 755) and `lib/*.sh` (root 644) copied from the clone | — |
| 5 Database | sqlite: nothing (the app creates the schema at first start; the smoke test proves it). postgres: Homebrew present (else installed from the pinned installer commit, `NONINTERACTIVE=1`), `postgresql@17` installed (binaries stay admin-writable, see §1 exception), `pgdata/PG_VERSION`, our block in `postgresql.conf` | postgres: `initdb -U _phd --auth-local=peer --auth-host=reject -E UTF8 --locale=C` as `_phd`; append `listen_addresses=''`, socket in `/opt/phd/run` (0700), `wal_sync_method=fsync_writethrough`, logging collector to `logs/postgres`; database `phd` after the service starts | — |
| 6 Build | only when there is no release yet, on `update` when `HEAD` differs from the live release, or with `--rebuild` (a plain re-run never changes the release: it may follow a deliberate rollback). Warns about uncommitted changes (they are not built) | `git archive HEAD <app>` piped into `tar` as `_phdbuild` in `/opt/phd/build/<release>`; `env -i PATH=<pinned node>:/usr/bin:/bin HOME=… PHD_MODE=local NEXT_TELEMETRY_DISABLED=1 npm ci --no-audit --no-fund && npm run build`; then (critic fix) every process still running as `_phdbuild` is killed (`pkill -KILL -u _phdbuild`), so an install script cannot leave anything behind; `_phdbuild` assembles the release in its own folder: `.next/standalone/.`, `.next/static`, `public/` if any, `server/bodyGuard.cjs`, a `RELEASE` file (commit, time, node); root unpacks it from a pipe as `releases/<UTC>-<sha7>`, `root:wheel`, `go-w,a+rX` (§1, "Each account opens its own files"); delete the build folder. **Smoke test**: start it as `_phd` on `PORT+1` with throwaway secrets in the environment of a subshell that first unsets every variable, an empty temporary store, `PHD_MODE=hosted`, sqlite; wait for `/api/health` 200; stop it by pid | failed build: nothing switched; failed smoke test: the release is deleted, log path printed |
| 7 Settings, secrets | rendered `phd.env` vs installed; each secret's presence (`phdctl secret-has`, prints nothing) | `phd.env` root 644 (non-secret settings only, §5.3); missing core secrets generated by `phdctl secret-init` (never rotated); hidden prompts for asked-for secrets; postgres: `PHD_DATABASE_URL=postgresql:///phd?host=/opt/phd/run` (no password; peer); `install.env` | a changed `phd.env` or secret marks the app for restart |
| 8 Public address | tunnel: token in store? cert present? `cloudflared tunnel info <name>`. caddy: rendered Caddyfile | tunnel: login cert moved from `~/.cloudflared/cert.pem` to `/opt/phd/etc/cloudflared/cert.pem` (root 0600); `tunnel create --credentials-file <root-only temp>` then the file is deleted; `tunnel route dns <name> <domain>`; `tunnel token <name>` **piped** into `phdctl secret-set CLOUDFLARE_TUNNEL_TOKEN` (root to root, setup never holds it); `cloudflared.yml` root 644. caddy: `Caddyfile` root 644, `caddy validate` as `_phdproxy`; router/DNS/CGNAT instructions added to "what is left" | "could not point <domain> at the tunnel… remove the record or re-run with --overwrite-dns" |
| 9 launchd | rendered plist vs installed (`plutil -lint` first); `launchctl print system/<label>` | write `/Library/LaunchDaemons/com.phdengineer.<job>.plist` root:wheel 0644; `launchctl enable` **first** (a once-disabled label refuses to bootstrap; critic fix, it used to run after), `bootstrap` when not loaded, `bootout` + wait until `launchctl print` no longer finds the label (up to 10 s) + `bootstrap` with up to 5 tries when the plist changed (a bootstrap straight after `bootout` can fail with `5: Input/output error`; critic fix), `kickstart -k` when only settings/secrets changed; the other proxy's job removed; `newsyslog.d/phd.conf` | a plist that fails lint stops the run before launchd sees it |
| 10 Switch | `current` link | first install: `current → releases/<new>`. Update: `phdctl backup-now` (store copy before the switch; its folder is printed, and the rollback message repeats it — critic fix), `previous → current`, `current → new`, `kickstart -k`, `/api/health` within 90 s, prune to current + previous + one more. **Unhealthy: `current` and `previous` restored, restarted, "rolled back"**, the failed release kept for inspection, exit 1 | pre-update backup failure: nothing switched |
| 11 Power | `pmset -g` values; `systemsetup -getrestartfreeze` | first run saves `pmset -g` to `etc/power-before.txt`; `pmset -a sleep 0 disksleep 0 powernap 0 womp 1 autorestart 1 tcpkeepalive 1`; restart after freeze | `--no-power` skips |
| 12 Firewall | `socketfilterfw --getglobalstate/--getstealthmode/--listapps` | on, stealth on; caddy mode: `--add` + `--unblockapp` for Caddy's real path | `--no-firewall` skips |
| 13 SSH | `systemsetup -getremotelogin`; `~/.ssh/authorized_keys` non-empty | only if Remote Login is on **and** a key exists: `/etc/ssh/sshd_config.d/010-phd-engineer.conf` (`PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PermitRootLogin no`), then `sshd -t` | invalid config: the file is removed again; no key: a warning, nothing changed |
| 14 Updates | `defaults read /Library/Preferences/com.apple.SoftwareUpdate` | `AutomaticCheckEnabled`, `AutomaticDownload`, `CriticalUpdateInstall`, `ConfigDataInstall` true; macOS updates that restart are left manual (FileVault, §8.2) | `--no-updates` skips |
| 15 FileVault | `fdesetup status` | none (turning it on is the person's decision; advice printed) | — |
| 16 Time Machine | `tmutil isexcluded` | `tmutil addexclusion -p` for `data` (live database; the nightly copies in `backups/` are kept instead), `releases`, `runtime`, `run`, `build`, `proxy` | failure is a warning (Terminal may need Full Disk Access) |
| 17 Self-check | `/api/health` on loopback (90 s); `phd-cron.sh setup` (the app's self-check with the cron secret); `https://<domain>/api/health` (up to 2 min); `phd-cron.sh setup public` | — | app down: stops with `phdctl logs app`; public down: warning + "check later" |
| End | — | summary, "what is left for you", optional setup-code display | — |

`update`: refuses a dirty clone (or `--no-pull`), `git pull --ff-only` as the admin, then **re-executes the
pulled `setup.sh`** (`install --no-pull --update-release`), so a newer script runs the rest.

`rollback`: confirm, swap `current`/`previous`, restart, health check. It says plainly that data is not
rolled back: if the release being left changed the store's schema, restore the backup taken just before that
update (the path is printed by the update).

`uninstall`: confirm; boot out and delete every `com.phdengineer.*` job, the newsyslog file, the SSH file and
the firewall entry; delete `releases`, `runtime`, `bin`, `lib`, `build`, `current`, `previous`. Keeps data,
backups, `etc` (settings, secrets file) and keychain items, users. `--purge-data` additionally asks the person
to **type the domain**, deletes the tunnel (`cloudflared tunnel delete`, when the login cert and binary are
still there; otherwise says to delete it in the dashboard), every keychain item, `/opt/phd` and the three users,
and says to remove the DNS record in the Cloudflare dashboard (cloudflared cannot). Power, firewall and update
settings stay (good for any server); the values before setup are in `etc/power-before.txt`.

---

## 5. Secrets

### 5.1 Inventory

| Secret | Made by | Kept in | Given to | Never in |
|---|---|---|---|---|
| `PHD_SECRET` (64 chars) | setup, `/dev/urandom` | keychain item `com.phdengineer.PHD_SECRET` (or the file) | app env (wrapper) | argv, plist, phd.env, logs, repo |
| `PHD_SETUP_CODE` (`XXXX-XXXX-XXXX-XXXX`, 32-letter alphabet without I/O/0/1) | setup | store | app env; shown once on `/dev/tty` | logs (the summary does not print it) |
| `PHD_CRON_SECRET` (64) | setup | store | app env; `curl` **stdin** (`-K -`) in `phd-cron.sh` | curl argv |
| `CLOUDFLARE_TUNNEL_TOKEN` | Cloudflare, via `cloudflared tunnel token` (piped) or pasted (hidden) | store | `TUNNEL_TOKEN` env of cloudflared (`phd-tunnel.sh`) | argv (`--token` is never used) |
| `GOOGLE_OAUTH_CLIENT_SECRET`, `GITHUB_OAUTH_CLIENT_SECRET` | the person (hidden input) | store | app env | |
| `PHD_DATABASE_URL` | setup (postgres: socket URL, no password) | store | app env | |
| `PHD_S3_ACCESS_KEY_ID`, `PHD_S3_SECRET_ACCESS_KEY` | the person (hidden) | store | app env | |
| `PHD_GCP_CREDENTIALS_B64` | read once from a key file | store | app env | |

Exceptions, stated: Caddy's TLS private keys and ACME account key live in Caddy's own storage
(`/opt/phd/proxy`, `_phdproxy` 0700), because Caddy must renew them unattended. The Cloudflare **login
certificate** (`cert.pem`, can create/delete tunnels in the zone) stays root 0600 in
`/opt/phd/etc/cloudflared/` for DNS changes and uninstall; `--forget-cloudflare-login` deletes it.

### 5.2 How they move

- Writing: `lib/secrets.sh` `secret_put` reads the value from **stdin**. Keychain: the command line for
  `security add-generic-password -U -a phd -s com.phdengineer.<NAME> -l PhD-Engineer-<NAME> -w <value>
  /Library/Keychains/System.keychain` is given to **`security -i` on stdin**, so the value is never in any
  process's argv (`ps` shows every process's arguments to every user on macOS). File store:
  `/opt/phd/etc/secrets/secrets.env`, root 0600 in a root 0700 folder, written via temp + `mv`; reads refuse a
  file that is not `root:wheel 600`.
- Values are single tokens `[A-Za-z0-9._~+/=:?@%&,!*-]` (keys, codes, base64, URLs): no space, quote,
  backslash or `#`, which the keychain's interactive parser or a KEY=VALUE line could not hold safely.
- Reading: only root wrappers (`phd-start.sh`, `phd-tunnel.sh`, `phd-cron.sh`, `phdctl`) read the store. The
  app wrapper clears its environment, exports the allow-listed settings and the secrets, starts Node with
  `sudo -n -E -H -u _phd -- /bin/sh -c 'umask 077; exec "$@"'`, then **unsets the secrets in the root
  shell**. Secrets exist in clear only in the child's environment.
- Generated with `/dev/urandom`, `base64`, `od` only (no Python on a fresh Mac). `new_code` uses `od` because
  `tr -dc … </dev/urandom | head` dies of SIGPIPE under `pipefail` and produced an **empty code** in the first
  spike run (found and fixed).
- Never rotated by a re-run (rotating `PHD_SECRET` signs everyone out and makes stored git credentials
  unreadable — the same rule as `deploy/deploy.sh`).
- Harness proof: every stub records its argv; after install the harness greps every stored value
  (keychain items, the tunnel token) in the argv log, the setup output and logs, and every file under the
  fake `/`: **none found**. It also checks the cron secret reached curl on stdin.

### 5.3 `/opt/phd/etc/phd.env` (root 0644, non-secret)

`PHD_SECRET_STORE, PHD_MODE=hosted, PHD_PLATFORM=macmini, PHD_PUBLIC_URL, HOSTNAME=127.0.0.1, PORT,
KEEP_ALIVE_TIMEOUT=100000, NODE_ENV=production, NEXT_TELEMETRY_DISABLED=1, PHD_DB_BACKEND, PHD_OBJECTS_BACKEND,
PHD_DATA_DIR=/opt/phd/data, PHD_DISK_DURABLE=1, PHD_BACKUP_DIR=/opt/phd/backups, PHD_CLIENT_IP_HEADER,
PHD_ALLOWED_EMAILS, GOOGLE_OAUTH_CLIENT_ID, GITHUB_OAUTH_CLIENT_ID` (+ `PHD_PG_SCHEMA`, `PHD_GCP_PROJECT`,
`PHD_GCS_BUCKET`, `PHD_S3_ENDPOINT`, `PHD_S3_BUCKET` when used). It is read with a KEY=VALUE parser, never
sourced. `bin/phd-start.sh` passes only the keys in its `APP_KEYS` list; `test/macmini.test.ts` checks that
each is read somewhere in `src/` and that no secret name appears in `phd.env.in` or a plist.

---

## 6. Layout, users, permissions

```
/opt/phd                     root:wheel 755
├── releases/                root 755    <UTC>-<sha7>/ (server.js, .next/, node_modules/, server/bodyGuard.cjs, RELEASE) root, go-w
├── current -> releases/…    relative symlink;  previous -> releases/…
├── runtime/                 root 755    node-v24.24.0-darwin-arm64/ + node ->, cloudflared-2026.12.0/ + cloudflared ->, caddy-2.11.9/ + caddy ->
├── bin/  lib/               root 755/644  phd-start.sh phd-tunnel.sh phd-cron.sh phd-store-backup.sh phd-store-restore.sh phdctl / common.sh secrets.sh disks.sh store.sh
├── etc/                     root 755    phd.env 644, install.env 644, cloudflared.yml 644 | Caddyfile 644, power-before.txt
│   ├── secrets/             root 700    secrets.env 600 (file store only)
│   └── cloudflared/         root 700    cert.pem 600
├── data/                    _phd 700    phd-store.sqlite (+ -wal, -shm) 600, objects/ 700
├── backups/                 _phd 700    <UTC>/phd-store.sqlite|phd.dump, objects.tar.gz, SHA256SUMS — 14 kept
├── pgdata/                  _phd 700    (postgres only)
├── run/                     _phd 700    postgres socket, smoke-test scratch
├── proxy/                   _phdproxy 700   Caddy's certificates and ACME key
├── build/                   _phdbuild 700   transient build folders
└── logs/                    root 755    app.log 600 (root writes), *.launchd.log, cron.log, setup-*.log 640,
                                         store-backup.log _phd 640, tunnel/ _phdproxy 750, caddy/, postgres/
```

**The service user cannot write its own code** (verified in the spike and the harness: `touch current/x` as
the service user fails). `_phd` writes only `data`, `backups`, `run`. A bug or hostile request in the app cannot
change what runs next time. Why `/opt/phd` and not `/usr/local`: Homebrew on Intel used `/usr/local`, and
`/opt/homebrew` is admin-writable; `/opt/phd` is ours alone, on the Data volume, covered by FileVault.

---

## 7. launchd

| Job | Runs as | Program | When | Notes |
|---|---|---|---|---|
| `com.phdengineer.app` | root wrapper → `_phd` | `/bin/bash /opt/phd/bin/phd-start.sh` | `RunAtLoad`, `KeepAlive true`, `ThrottleInterval 10`, `ExitTimeOut 30`, `NumberOfFiles` 8192 | no `UserName` (it must read the secrets), no `EnvironmentVariables` |
| `com.phdengineer.tunnel` | root wrapper → `_phdproxy` | `phd-tunnel.sh` → `cloudflared tunnel --no-autoupdate --config etc/cloudflared.yml --metrics 127.0.0.1:20241 --log-directory logs/tunnel run` (token in `TUNNEL_TOKEN` env) | `RunAtLoad`, `KeepAlive` | cloudflared rotates its own log (1 MB × 5); `/ready` on the metrics port |
| `com.phdengineer.caddy` | `_phdproxy` (`UserName`, `InitGroups false`) | `runtime/caddy/caddy run --config etc/Caddyfile` | `RunAtLoad`, `KeepAlive` | env: `HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME` only (non-secret) |
| `com.phdengineer.housekeeping` | root → curl as `_phd` | `phd-cron.sh housekeeping` | daily 04:23 | `POST /api/cron/housekeeping` over loopback, secret on curl stdin |
| `com.phdengineer.drive-backup` | root → curl as `_phd` | `phd-cron.sh backup` | every 3600 s | the Google Drive backup tick (backup.md §9.1); a 404 (feature not there yet) is "nothing to do" |
| `com.phdengineer.store-backup` | `_phd` | `phd-store-backup.sh` | daily 03:17, `LowPriorityIO`, `Nice 10` | SQLite `.backup` + `integrity_check`, or `pg_dump -Fc` + `pg_restore -l`; objects tar; SHA256SUMS; built in `<UTC>.partial`, renamed when complete; keeps 14 |
| `com.phdengineer.postgres` | `_phd` | `<brew>/opt/postgresql@17/bin/postgres -D /opt/phd/pgdata` | `RunAtLoad`, `KeepAlive` | `--db postgres` only |

Rules: plists `root:wheel 0644` in `/Library/LaunchDaemons`; parent folders root-owned (Apple DTS); absolute
program paths; `bootstrap`/`bootout`/`kickstart -k` (not the deprecated `load`/`unload`). **No `--` inside XML
comments** — the first harness run caught one in the Caddy and Postgres templates (`plutil -lint` rejects them,
and so would launchd); `test/macmini.test.ts` and `test/run.sh` now check every template.

**Logs and rotation.** launchd opens `StandardOutPath` once, so a renamed file would keep receiving output.
The app wrapper therefore pipes Node's output through `append_lines`, which reopens `app.log` for every line:
after newsyslog renames it, the next line goes to a new file (harness test). `/etc/newsyslog.d/phd.conf`
rotates `app.log` (10 MB or weekly, 8 kept, `J` bzip2, `N` no signal), the `*.launchd.log` files, `cron.log`,
`store-backup.log`. cloudflared and Caddy rotate their own; Postgres uses its logging collector. *(Critic fix:
the three `*.launchd.log` files of the long-running jobs are held open by launchd for the daemon's whole life,
so they are now rotated **without** `J` — compressing deleted the file the daemon still wrote to and lost every
later line. Their lines go to `.0` until the job restarts. The header comment named the file
`com.phdengineer.conf`; setup writes `phd.conf`.)*

---

## 8. Operations

### 8.1 Power and unattended running
`pmset -a sleep 0 disksleep 0 powernap 0 womp 1 autorestart 1 tcpkeepalive 1` and
`systemsetup -setrestartfreeze on`. The display may sleep. A UPS is the person's step: with `autorestart 1`
the Mac comes back when power returns.

### 8.2 FileVault and reboots
Recommended **on**: the secrets file, the keychain and the database are then encrypted at rest. The cost: after
an unplanned restart the Mac waits at the pre-boot unlock screen. On macOS 26 and later (macOS 27 "Golden
Gate" is current and supports the M2 mini — from search, not re-checked by the critic) the volume can be unlocked **over SSH at pre-boot** when Remote Login
is on (Apple's platform security guide; reported working by users, including over Wi-Fi since 26.5). Planned
restarts: `sudo fdesetup authrestart` (unlocks once). This is why setup leaves restarting macOS updates manual.
Turning FileVault on is left to the person (the recovery key must be kept off the Mac).

### 8.3 macOS updates
Automatic check, download, security responses (Rapid Security Responses / Background Security Improvements)
and XProtect data: on. Full macOS updates: run them yourself (`sudo softwareupdate -ia --restart`, or with
`fdesetup authrestart` first), then `phdctl check`.

### 8.4 Firewall and SSH
Application firewall on + stealth. Tunnel mode accepts no inbound connection at all. Caddy mode allows only
Caddy's binary. SSH: off is safest; if on, keys only (setup writes the drop-in only when a key exists, then
`sshd -t`).

### 8.5 Disk space
Setup requires 10 GB free when it builds (the first install, an update). Releases are pruned to three. Backups keep 14. `phdctl status` shows free space;
G4's self-check warns on an old backup. A full disk makes SQLite writes fail with `SQLITE_FULL`; the app answers
500 and nothing is lost.

### 8.6 Backups (three layers)
1. **Nightly store copy** (`store-backup`, 03:17): consistent online copy (never `cp` of a WAL database).
   It is built in `<UTC>.partial` and renamed only when `integrity_check` (or `pg_restore -l`) and
   `SHA256SUMS` are done, so a failed night leaves no folder that looks like a backup, and the 14-copy
   rotation can never push the last good copies out with failed ones (critic fix). **Limit:** `backups/`
   belongs to `_phd`, the user the app runs as, so a compromised app could delete the local copies. Layers 2
   and 3 are the defence; a root-run copy job into a root-owned folder would close it (open).
2. **Time Machine** to an external disk: keeps `/opt/phd/backups` and `/opt/phd/etc`; the live `data/` is
   excluded (a copy taken mid-write is not consistent; the nightly copy is).
3. **Google Drive** (backup.md): the hourly `drive-backup` tick calls `POST /api/cron/backup` with the cron
   secret over loopback. Off-site.

### 8.7 Restore (`deploy/macmini/README.md` "Load a nightly copy")
*(Amended 29 Dec 2026: the steps by hand stood here, for SQLite and for PostgreSQL. A block that is pasted goes on after a line
that failed, so a copy that could not be read ended with an empty dashboard, and a remark behind a command is no remark in the
Mac's own shell.)* `sudo /opt/phd/bin/phdctl restore` lists the copies, and with a name it loads one: `bin/phd-store-restore.sh`,
as `_phd`. The copy is checked, the new data is built beside the old, and one step puts it in its place. The live data is KEPT.
A whole-Mac loss: new Mac → `setup.sh` (new secrets would make stored git credentials unreadable) — so
**back up `/opt/phd/etc` and the keychain items too** (Time Machine does; README shows
`security find-generic-password -w` export to an encrypted disk image as an option).

### 8.8 Monitoring
`phdctl status` (jobs, pids, release, last backup, disk, health), `phdctl check --public`. Cloudflare's dashboard
shows tunnel health; cloudflared's `/ready` is on 127.0.0.1:20241.

---

## 9. What this changes in local-data.md

### 9.1 Kept
SQLite default with `node:sqlite`, `PHD_DB_BACKEND=sqlite`, file `phd-store.sqlite` under `PHD_DATA_DIR`;
Postgres option with peer auth over the socket; `fs` objects default; `s3` option; no MinIO, MongoDB or
FerretDB; one Node process with the in-process live bus; online backups; ADR "Local SQL backend";
`PHD_DISK_DURABLE=1`; "hosted + sqlite needs `PHD_DATA_DIR`".

### 9.2 Changed: no separate case-sensitive APFS volume — escaped names instead, before the Mac release
local-data §3.4 proposed `diskutil apfs addVolume … "Case-sensitive APFS" PhDData`. Real problem: an
additional volume is not covered by the boot volume's FileVault unlock unless it is encrypted, and an
encrypted extra volume must itself be unlocked after each restart (or keep its key in the System keychain),
which works against unattended reboots — and it fixes case only, not Unicode normalisation (check on a Mac).
Instead: data stays on `/opt/phd/data` (Data volume, FileVault-covered), and **G3's escaped-name layout for
`FsObjectStore` becomes a prerequisite of the Mac release**, with one tightening: the "plain" set is
`[a-z0-9._-]` — **upper-case letters are escaped too** (`~` + UTF-8 hex), so `Logo.png` and `logo.png` can
never meet on a case-insensitive volume, and every non-ASCII byte is escaped, so NFC/NFD forms differ on disk.
The `.phd-fs-format` marker (`2`) and the 255-byte rule stay. M2 adds one line to the smoke test (not in the
prototype yet): store `Aa` and `aa` in the throwaway store and read both back, so a release without the layout
is never switched to on a Mac.

---

## 10. Deliverables (exact paths, relative to `the-phd-engineer-project-dashboard/`)

### 10.1 `deploy/macmini/` (prototype: `/tmp/claude-0/s/201941433490/scratchpad/macmini/deploy-macmini/`, about 2 200 lines)

| File | Outline |
|---|---|
| `setup.sh` (about 930 lines) | header (usage, what it sets up, RULE bash 3.2, RESTRICTION secrets, RULE all changes via act); argument parsing; `load_previous`; `validate_settings` (incl. the header/proxy pairing and the db-change refusal); logging + lock + traps; `ask_tty`, `confirm`, `secret_from_tty`, `sudo_begin`; steps 1–17 of §4.3 as functions; `cmd_install`, `cmd_update` (pull, re-exec), `cmd_rollback`, `cmd_uninstall`; `status` → `phdctl status` |
| `update.sh` | `exec /bin/bash setup.sh update "$@"` |
| `versions.env` | NODE 24.24.0 (`node-v24.24.0-darwin-arm64.tar.xz`, sha256 `b44dda7e…5960`), CLOUDFLARED 2026.12.0 (`cloudflared-darwin-arm64.tgz`, `898c3fbb…6d60`), CADDY 2.11.9 (`caddy_2.11.9_mac_arm64.tar.gz`, `d075afc6…1c13`; its sha512 matches the release's checksums.txt), HOMEBREW_INSTALL_COMMIT `6096e4c8…`, POSTGRES_FORMULA `postgresql@17` |
| `lib/common.sh` | paths (`PHD_MACMINI_ROOT` = the harness's fake `/`), users/groups, fixed `PATH`, `CURL`, output helpers, `act`, `as_root`, `install_content`, `ensure_dir`, `file_meta` (GNU `stat -c` first: GNU `stat -f` "succeeds" with file-system data — found in the spike), `render` (validated `@@KEY@@`, refuses `< > & " '` and newlines, fails on an unfilled placeholder), `fetch_verified`, `launchd_apply/remove`, `append_lines`, `tty_ok`, `read_kv` |
| `lib/secrets.sh` | §5.2 |
| `bin/phd-start.sh` | §5.2; refuses non-loopback `HOSTNAME`, non-hosted mode, a non-root `phd.env`; checks release and guard; forwards TERM; logs start/exit lines |
| `bin/phd-tunnel.sh`, `bin/phd-cron.sh`, `bin/phd-store-backup.sh`, `bin/phd-store-restore.sh`, `bin/phdctl` | §7, §5, §8.7 |
| `launchd/com.phdengineer.{app,tunnel,caddy,housekeeping,drive-backup,store-backup,postgres}.plist.in` | §7 |
| `etc/phd.env.in`, `etc/cloudflared.yml.in` (ingress `<domain>` → `http://127.0.0.1:<port>`, `keepAliveTimeout 90s`, `connectTimeout 10s`, catch-all 404), `etc/Caddyfile.in` (admin off, ACME email, `reverse_proxy` with `header_up X-Real-IP {remote_host}`, transport keepalive 90 s, `request_body max_size 34MB` above the app's 32 MB so the app answers 413 itself, HSTS, `-Server`, log roll 10 MiB × 5), `etc/newsyslog-phd.conf.in` | validated: `cloudflared tunnel ingress validate` OK and `ingress rule https://<domain>/api/health` → rule 0; `caddy validate` "Valid configuration" |
| `README.md` | the guide (outline §10.2) |
| `test/run.sh` + `test/stubs/{uname,sw_vers,sysctl,xcode-select,dscl,dseditgroup,launchctl,security,pmset,systemsetup,fdesetup,socketfilterfw,tmutil,defaults,plutil,ipconfig,sshd,curl,shasum,sqlite3,pkill,_log.sh}` (`pkill`: critic, records only) | §11 |

### 10.2 `deploy/macmini/README.md` outline
1. **One command** (the two lines of §0), what you need (Mac mini on Apple silicon, macOS 13.5+ — 15 or later
   recommended, an admin account, a domain on Cloudflare — or a router you control for Caddy, 10 GB).
2. What happens, step by step (§4.3 in plain words), and the four moments it asks you something (§4.2).
3. Claim your workspace (setup code), add people, sign in with Google/GitHub (redirect URIs).
4. Your domain: Tunnel (Cloudflare zone, what `tunnel login` does, the login certificate, "Remove visitor IP
   headers" must stay off) | Caddy (router forwarding, DHCP reservation, A/AAAA, dynamic DNS, CGNAT check).
5. Day to day: `phdctl` commands, logs, where things are (§6).
6. Update, roll back (and when data must be restored with it), uninstall.
7. Backups and **Restore** (§8.6–8.7), moving to a new Mac.
8. Keeping the Mac healthy: power and UPS, FileVault and restarts (authrestart, SSH pre-boot unlock), macOS
   updates, firewall, SSH keys, disk space.
9. Options: `--db postgres`, `--objects s3`, `--firestore`, `--secrets file`.
10. Troubleshooting (the self-check's messages and their fixes; "every visitor is 127.0.0.1"; tunnel down).
11. **Checked on a Mac** (§13 list) and how to report a difference.
12. Files here.

### 10.3 App code and tests
`src/lib/auth/http.ts`, `server/bodyGuard.cjs`, `server/README.md`, `test/clientIp.test.ts` (§3);
`src/lib/config.ts`, `src/lib/runtime.ts`, `src/lib/cloudStatus.ts` (§2.1, in G4's files);
`test/macmini.test.ts` (7 tests: every `APP_KEYS` key and handed-over secret is read by `src/`; `phd.env.in` holds
only passed keys and no secret, `HOSTNAME=127.0.0.1`, `PHD_MODE=hosted`; the client-address headers setup picks
are in `CLIENT_IP_HEADERS` and Caddy overwrites `X-Real-IP`; `versions.env` https + 64-hex sha + Node 24;
plist templates: no `--` in comments, no secret names, the app job has no `UserName`; runs `test/run.sh` when
`PHD_TEST_MACMINI=1`). Against the app copy it passes 4, skips 1, and **fails 2 by design** until G4 lands:
`PHD_BACKUP_DIR` (backup-age check) and `PHD_GCP_CREDENTIALS_B64` (M4) are passed but not yet read.

### 10.4 Docs
- `deploy/README.md`: a short "Host it on your own Mac mini" section linking `deploy/macmini/README.md`; one
  line in "Files here".
- `START-HERE.md`: under "Put it online", a second path: "On your own Mac mini: deploy/macmini/README.md".
- `README.md`: the hosting options line.
- `docs/cloud-contract.md`: §0 (a hosted mode with durable local disk), §1 rows (§3.5).
- `ARCHITECTURE.md`: **ADR-0NN — Self-hosting on one machine (Mac mini)** (number at merge: local-data's ADR,
  the cloud-docs ADRs and backup.md's come first). Text: *Context*: run the same app on a Mac mini on a
  public domain, no Docker, no Google Cloud by default. *Decision*: hosted mode with durable local disk
  (`PHD_DISK_DURABLE`, `PHD_DATA_DIR` required), SQLite + fs by default; one idempotent script owns the machine's
  state (as ADR-014 for Google Cloud); Cloudflare Tunnel by default, Caddy optional; Node on loopback behind a
  local proxy, and the client address from a proxy-set header only from a loopback peer (`PHD_CLIENT_IP_HEADER`);
  secrets generated on the machine and kept in the System keychain, read by root wrappers; code root-owned,
  run by an unprivileged user. *Consequences*: one machine is one failure domain (UPS, backups, restore drill);
  FileVault trades unattended restarts for encryption; Cloudflare sees the traffic in tunnel mode.
- Dockerfile note for the deploy owner: Cloud Run is on `node:22-slim`; SQLite there is not needed, but one
  Node line for both is simpler — propose `node:24-slim` separately (not in these groups).

---

## 11. The Linux test harness (`deploy/macmini/test/run.sh`)

Runs `setup.sh` end to end on Linux against a fake `/` (`PHD_MACMINI_ROOT`), with stubs for every macOS
command, fake release archives whose SHA-256 is written into a copy of `versions.env`, and a real git clone
with an origin so `update` can pull. Linux users stand in for the Mac's (`nobody`/`daemon`/`bin`), real `sudo`
and real `chown` are used, so modes and ownership are real. Needs root and a folder every user can traverse
(run here inside `unshare -m` with a tmpfs). Test-only hooks in production code, all gated on
`PHD_MACMINI_TEST=1`: the stub `PATH` and `CURL` in `common.sh`; `PHD_SQLITE3` in the store backup;
`PHD_MACMINI_HEALTH_WAIT` (seconds).

**Result: 93 passed, 0 failed** (`/tmp/claude-0/s/201941433490/scratchpad/macmini/harness.txt`). Critic re-run after
the fixes, with four added checks (the rollback message names the pre-update backup; a backup that fails
`integrity_check` exits non-zero, leaves no dated or `.partial` folder and rotates nothing out; a good backup is
renamed into place with a valid `SHA256SUMS`) and a wider dry-run check (`launchctl enable|bootout|kickstart`,
`pkill`): **97 passed, 0 failed** (`/tmp/claude-0/s/201941433490/scratchpad/macmini/critic/harness4.txt`). The same
harness against the **original** scripts: 94 passed, **3 failed** — the dry run called `launchctl enable`, the
rollback did not name the backup, the failed backup left a dated folder
(`/tmp/claude-0/s/201941433490/scratchpad/macmini/critic/harness-orig.txt`). Covered:
lint (no bash-4 constructs: associative arrays, `${v,,}`, `mapfile`, `coproc`, `wait -n`, `&>>`, `;;&`,
`$EPOCH*`, `printf %(…)T`, `[[ -v`; `bash -n`; no `--` in plist comments) · `append_lines` across a rename ·
`render` refuses a quote and an unfilled placeholder · dry run creates nothing and calls no changing command ·
postgres + caddy dry run renders and lints their plists · install: modes and owners, `phd.env` contents,
release root-owned and not writable by the service user, 5 jobs loaded, every plist parsed by plistlib with
rules (label = file name, no secret in `EnvironmentVariables`, absolute program, app/tunnel `RunAtLoad` +
`KeepAlive` + no `UserName`, store-backup as the service user), 4 keychain items, secret formats, the tunnel token
went straight from cloudflared into the keychain, **no secret in any argv, log or file**, login cert root 600, no
cert or credentials file left behind, DNS routed, power/freeze/firewall/stealth/SSH/Time Machine/updates/newsyslog,
cron secret on curl stdin · **re-run: 0 changes, no service restarted** · update: new release, `previous`, a store
backup before the switch, a restart · **broken release: stops, says "rolling back", `current` back** · rollback
command · switch to Caddy: Caddy in, tunnel out, header `x-real-ip`, firewall entry, `header_up` · `--db postgres`
on a sqlite Mac refused · uninstall keeps data and secrets · purge removes `/opt/phd`, keychain items, users.

Bugs the harness found and that are fixed in the prototype: `--` in two plist comments; a non-executable
`phdctl` after `git clone` without modes (setup now runs it with `/bin/bash`); `uninstall` then `--purge-data`
could not reach the secrets (now uses the clone's `phdctl` when `/opt/phd/bin` is gone); auto-rollback left
`previous` pointing at the live release; a dry run in Caddy mode died resolving a missing folder; `grep -q` in
pipelines (shellcheck SC2337: false "no" under `pipefail`) replaced by `out_has`.

---

## 12. Build groups (disjoint file lists; aligned with local-data §5.10)

| Group | Files (only these) | Depends on | Done when |
|---|---|---|---|
| G1 SQLite, G2 Postgres | unchanged from local-data (G2 now also owns `test/docstoreConformance.ts`, critic) | — | as local-data |
| **G3 Objects** | unchanged list; **adds**: escaped-name layout with plain = `[a-z0-9._-]` (§9.2) — now required before the Mac release | — | `objects.test.ts` passes with `odd/é`/`odd/é` and `Aa`/`aa` on fs |
| **G4 Wiring** | unchanged list (`config.ts`, `store/index.ts`, `runtime.ts`, `cloudStatus.ts`, `backend-override.mjs`, `secData2Store.test.ts`, `import-sqlite.mjs`, `store-backup.mjs`); **adds** §2.1: `PHD_DISK_DURABLE` default, the `PHD_DATA_DIR` rule, `diskIsDurable()`, `redeployHint()`, sqlite/postgres ok, fs-durable ok, the `client-ip` check (imports M1's helpers), backup age from `PHD_BACKUP_DIR` | G1–G3, **M1** | `npm test` green; the two `macmini.test.ts` "read by src" failures for `PHD_BACKUP_DIR` gone |
| G5 Docs | unchanged list (`src/lib/store/README.md`, `ARCHITECTURE.md`, `docs/cloud-contract.md`, `README.md`); **adds** the ADR of §10.4, the env rows of §3.5, the hosting line | G4 | text present |
| **M1 Client address** (new) | `src/lib/auth/http.ts`, `server/bodyGuard.cjs`, `server/README.md`, `test/clientIp.test.ts` | — (rebase on HEAD: `bodyGuard.cjs` changed in the round-three security commits after `6d9bd87`; `peer()` goes into the same frozen global) | `clientIp.test.ts` 8/8; `auth.test.ts`, `secLimits*` unchanged |
| **M2 Mac scripts** (new; local-data's "Mac group") | `deploy/macmini/**` (setup.sh, update.sh, versions.env, README.md, lib/*, bin/* incl. `phd-store-backup.sh`, launchd/*, etc/*, test/run.sh, test/stubs/*), `test/macmini.test.ts` | M1, G4 | `test/run.sh` 97/97 on Linux; `macmini.test.ts` green; shellcheck clean; §13 checks done on an M2 |
| **M3 Entry docs** (new) | `deploy/README.md`, `START-HERE.md` | M2 | links present |
| **M4 Firestore on a Mac** (optional) | `src/lib/store/firestore/client.ts`, `src/lib/store/gcsObjects.ts`, `test/gcpCredentials.test.ts` | — | credentials from `PHD_GCP_CREDENTIALS_B64` used when set; nothing changes on Cloud Run |

No file is in two groups. `package.json` is not touched by M-groups (`npm test` already runs `test/*.test.ts`).
Order: G1 ∥ G3 ∥ M1 → G2 → G4 → G5 ∥ M2 → M3; M4 any time.

**Across documents the lists are NOT disjoint (critic check).** Within this guide and local-data no file is in
two groups, but other platform designs edit the same files:

| File | Here | Also in |
|---|---|---|
| `server/bodyGuard.cjs` | M1 (`peer()`) | `deploy.md` (`PUBLIC_API_PREFIXES`, §~538) |
| `src/lib/auth/http.ts` | M1 (`pickClientIp`) | `backup.md` (reads `sealEnvelope` there; check its group before building) |
| `deploy/README.md`, `START-HERE.md` | M3 | `backup.md` G7 / G8, `deploy.md` |
| `README.md`, `ARCHITECTURE.md`, `docs/cloud-contract.md` | G5 | `deploy.md`, `backup.md`, `stacks.md` |
| `src/lib/cloudStatus.ts`, `src/lib/store/index.ts` | G4 | `backup.md` G1 / G5 (its own collision table, ~line 1208, already lists them) |
| `src/lib/store/fsObjects.ts` | G3 | `backup.md` G1 (`listAfter`) |

Those groups must run one after another (or one owner merges), never in parallel.

---

## 13. Verified on Linux, and what must be checked on a Mac

| Verified here (Linux) | Must be checked on the M2 |
|---|---|
| `bash -n`; shellcheck 0.12.0 at warning level: clean (setup, update, bin, lib, harness, stubs) | everything under macOS `/bin/bash` **3.2** (the harness only greps for bash-4 constructs) |
| plistlib parses every template (filled) and every rendered plist | `plutil -lint`; `launchctl bootstrap/bootout/kickstart` behaviour and exit codes; whether launchd creates `StandardOutPath` as root before dropping to `UserName` (log files are pre-created to be safe) |
| the wrappers start the built app as a non-root user from a root-owned release; header behaviour; throttle; Secure cookies; SSE; restart; data modes; no secrets in logs (spike) | `sudo -n -E -H -u _phd` from a root LaunchDaemon (no tty; `env_reset`/`secure_path` defaults on macOS); `umask 077` reaching Node |
| Caddy 2.11.9 config validates; cloudflared ingress validates | Caddy binding 80/443 as `_phdproxy` (macOS allows low ports to non-root since Mojave — confirm); Caddy's release binary runs (ad-hoc signed Go binary, no quarantine when fetched with curl); cloudflared `tunnel login/create/route dns/token` against a real zone; `route dns` exit code when the record already points at the tunnel |
| the keychain flow through a stub | `security -i` with the System keychain as root from a LaunchDaemon (no GUI session), long values (`PHD_GCP_CREDENTIALS_B64` ~3 KB); that `security -i` reading from a pipe keeps **no history file** and echoes nothing to the log (critic: not verifiable on Linux); the item's access list lets root's `security find-generic-password -w` read it without a prompt |
| `pkill -KILL -u <build user>` through a recording stub | that macOS `pkill` accepts `-u` with no pattern and ends a `postinstall` child left by `npm ci` |
| `launchd_apply` against a stub that refuses a second bootstrap | how long `bootout` takes to release a label on the M2 (the setup now waits up to 10 s and retries `bootstrap` 5 times — critic fix); that `launchctl enable` before `bootstrap` is accepted for a label not yet loaded |
| the store backup's `.partial` → rename logic, a failed `integrity_check` leaving no folder (harness) | `/usr/bin/sqlite3` on macOS has the JSON functions (`.backup` and `integrity_check` do not need them, the app does) and is 3.37+ |
| Postgres driver on Postgres 17.12 (Linux), `float8` increment, NUL / lone-surrogate refusal | Homebrew `postgresql@17` with `wal_sync_method=fsync_writethrough`, peer auth over `/opt/phd/run` |
| `dscl` calls through a stub | the hidden-user recipe on macOS 15/26/27; UID range 300–499 free |
| pmset/systemsetup/socketfilterfw/tmutil/defaults through stubs | output wording the checks parse; `systemsetup` needing Full Disk Access on recent macOS; `tmutil addexclusion -p` permissions |
| — | `sshd_config.d` include order (our `010-` file first) and FileVault **pre-boot SSH unlock** with password auth off |
| — | newsyslog flags `J`, `N` with our paths; FileVault coverage of `/opt/phd` |
| — | APFS: the fs conformance test with escaped names (§9.2) |
| — | Homebrew `postgresql@17`: peer auth over a socket on macOS, `fsync_writethrough` |
| Node 24.24.0 linux runs the app; `node:sqlite` no warning | the darwin-arm64 build (same version, checksum pinned) |

---

## 14. Licences and maintenance (late 2026)

| Component | Licence | State |
|---|---|---|
| Node.js 24.24.0 "Krypton" | MIT | maintenance LTS to 2028-04-30; 26 "Lithium" is active LTS since 26.13.0 (2026-10-28); 26.15.0 and 24.24.0 are the 2026-12-07 security releases |
| cloudflared 2026.12.0 | Apache-2.0 (OSI) | monthly releases; source checked out at the tag for the header analysis |
| Caddy 2.11.9 | Apache-2.0 | active |
| Homebrew 7.0.21 (option) | BSD-2-Clause | active; installer pinned by commit |
| PostgreSQL 17 (option) | PostgreSQL Licence (OSI) | supported to Nov 2029 |
| SQLite (via `node:sqlite`) | public domain | — |
| SeaweedFS / RustFS (s3 option, local-data) | Apache-2.0 (LICENSE files checked) | active; SeaweedFS 4.58 is the latest release (4.57 tested) |
| Garage | AGPL-3.0 | active; not chosen |
| MinIO Community | AGPL-3.0 | **not maintained**: README opens "THIS REPOSITORY IS NO LONGER MAINTAINED" (checked); no binaries since 2025-09; archived 2026-02-12 and again 2026-04-25 (from search); the vendor's AIStor Free is not OSI. Not used |
| MongoDB Community | SSPL (not OSI) | excluded |
| shellcheck 0.12.0 (dev tool only) | GPL-3.0 | active; not shipped |

---

## 15. Sources and method

- Repository read at `6d9bd87` (runtime.ts, mode.ts, config.ts, secret.ts, auth/http.ts, auth/signIn.ts,
  auth/policy.ts, proxy.ts, cloudStatus.ts, api/cron/*, api/health, api/live, login route, server/bodyGuard.cjs
  and README, Dockerfile, next.config.ts, deploy/deploy.sh, deploy/README.md, docs/cloud-contract.md,
  ARCHITECTURE.md, tests). HEAD moved to `d05b51f` (round-three security WIP) during this work:
  `server/bodyGuard.cjs` changed, its exported global did not; M1 rebases on it. Nothing in the repository was
  written, built or installed.
- cloudflared 2026.12.0 source (Apache-2.0): origin request headers, token/`--token-file`/`TUNNEL_TOKEN`,
  `tunnel token` prints the token on stdout, token runs use the local config's ingress, `--metrics` `/ready`,
  `--log-directory` rolling, the macOS service template. Cloudflare docs: `CF-Connecting-IP`, `X-Forwarded-For`
  handling, "Remove visitor IP headers" managed transform; tunnel ingress; 100 s proxy read timeout (SSE
  heartbeat is 25 s).
- Caddy docs: `reverse_proxy` header defaults (`X-Forwarded-For` replaced without `trusted_proxies`),
  `header_up`, `request_body`, keepalive.
- Apple: platform security guide (FileVault, pre-boot SSH unlock on macOS 26+), DTS notes on LaunchDaemon
  ownership and `UserName`; Jeff Geerling and TidBITS/EveryMac for macOS 26/27 and M2 support.
- nodejs.org release index and SHASUMS256; GitHub release assets and checksums for cloudflared and Caddy;
  Homebrew/install HEAD for the pinned commit.
- Executed here: Node 24.24.0 (linux-x64) build and test of the app copy; Caddy 2.11.9 and cloudflared
  2026.12.0 (linux) for validation and the spike; shellcheck 0.12.0; Python plistlib. Docker was not used
  (daemon not running; no containers created). Every process started was stopped by pid; no stray process
  remains.

---

## Critic notes

Adversarial review, 2026-12-14. Nothing under `/home/user/the-phd-engineer` was written. Docker was not used (the
daemon was not running); Postgres 17.12 and SeaweedFS 4.57 ran as native binaries on 127.0.0.1 and were stopped
by pid. Critic workspace: `/tmp/claude-0/s/201941433490/scratchpad/macmini/critic/` (the original scripts are kept
in `critic/deploy-macmini.orig/` for comparison).

**Re-checked and confirmed:** the pinned SHA-256 values in `versions.env` for Node 24.24.0 darwin-arm64,
cloudflared 2026.12.0 darwin-arm64 and Caddy 2.11.9 mac_arm64 (recomputed from the release files);
cloudflared and Caddy are Apache-2.0 (LICENSE files); `clientIp.test.ts` 8/8 and `macmini.test.ts` 4 pass,
1 skip, 2 fail by design (app copy, Node 24.24.0); harness 93/93 on the original scripts; both cron routes
refuse without the bearer secret and are closed when it is unset; Node (`HOSTNAME=127.0.0.1`, enforced by the
wrapper), Postgres (`listen_addresses=''`) and the cloudflared metrics port are configured for loopback only; every secret moves on stdin or in a child's environment. Not re-run: the app
copy's whole `npm test` (392) and `next build`.

**Fixed in the prototype** (`/tmp/claude-0/s/201941433490/scratchpad/macmini/deploy-macmini/`):

1. `bin/phd-store-backup.sh` — **data-loss path.** A failed night (bad `integrity_check`, `pg_dump` error, full
   disk) left a dated folder that counted as "the last backup" and in the 14-copy rotation, so 14 failed nights
   in a row deleted every good copy. Now built in `<UTC>.partial`, removed on failure by a trap set only after
   this run made the folder, renamed when complete; stale `.partial` folders older than 12 h are cleared.
2. `lib/common.sh` `launchd_apply` / `launchd_remove` — `bootout` followed at once by `bootstrap` (the known
   `5: Input/output error` race) now waits until the label is gone (≤ 10 s) and retries the bootstrap 5 times;
   `launchctl enable` moved **before** `bootstrap` (after it, a once-disabled job never started) and no longer
   runs in `--dry-run` (it did: a dry run changed launchd's enable state).
3. `etc/newsyslog-phd.conf.in` — no `J` on `app/tunnel/caddy.launchd.log` (launchd keeps them open, so
   compression lost later lines); header names `phd.conf`, the file setup writes.
4. `setup.sh` step 6 — `pkill -KILL -u _phdbuild` after the build (and on build failure), so an install script
   cannot leave a process running as the build user; a recording `pkill` stub keeps the harness from signalling
   real processes.
5. `setup.sh` step 10 — the pre-update backup's folder is printed, and the auto-rollback messages name it.
6. `test/run.sh` — four new checks and a wider dry-run check (§11): 97/97 on the fixed scripts, 3 failures on
   the original ones. `bash -n` clean; shellcheck 0.12.0 at warning level clean (5 new info-level notes, the
   harness's existing `A && B || C` style); the 7 plist templates parse with plistlib.

**Changes to this document:** Node 26 LTS date (26.13.0 on 2026-10-28, not 2026-12-07, which is the
26.15.0/24.24.0 security release) in §1 and §14; MinIO status (README "NO LONGER MAINTAINED", archive dates,
AIStor Free not OSI) and SeaweedFS 4.58 in §14; §1 exception for Homebrew's admin-writable `postgres`
binary (and §4.3 step 5); §3.3 cron routes; §4.2 what a dry run still writes; §4.3 steps 6, 9, 10; §6/§8.6
backups owned by `_phd`; §7 log rotation; §8.6 `.partial` backups; **§8.7 restore** (the old commands deleted the
live `-wal`/`-shm` with no copy and skipped `SHA256SUMS`); §8.2 macOS 27 marked "from search"; §11 harness
results; §12 cross-document file collisions; §13 new Mac checks (`security -i` history and ACL, bootout timing,
`pkill`, macOS `sqlite3`, Homebrew Postgres).

**Left open**

- `backups/` is owned by `_phd`, so a compromised app can delete the local copies (Time Machine and Drive are
  the defence). A root-run copy into a root-owned folder would close it.
- `--db postgres` runs Homebrew's admin-writable `postgres`; copying the keg into `/opt/phd/runtime` is not built.
- `--dry-run` still writes its own log and a lock folder (removed on exit) and asks for `sudo`.
- `fsObjects` has no folder `fsync` after the rename (local-data gap 13): measure on APFS.
- Build groups collide **across** documents (§12 table): `server/bodyGuard.cjs` with `deploy.md`;
  `deploy/README.md` and `START-HERE.md` with `backup.md`/`deploy.md`; the top-level docs with `deploy.md`,
  `backup.md`, `stacks.md`; `cloudStatus.ts`, `store/index.ts`, `fsObjects.ts` with `backup.md`.
- Everything in §13's right-hand column still needs the M2: none of the launchd, keychain, `pkill`, newsyslog or
  APFS behaviour can be shown on Linux.

## Amendment — 20 Dec 2026: Mac-only harness (§§11 and 13)

The installer and the deployment harness target macOS. The harness uses BSD tools, system SQLite,
`plutil`, a pseudo-terminal and a disposable sandbox. It checks process arguments, files and logs
for test secrets. It does not inspect other processes’ environments. The `--user` run simulates
ownership using extended attributes while checking real modes. Administrator mode drops privileges
inside the sandbox for the account checks.

The first install now selects PostgreSQL in the wizard and CLI. Existing SQLite installs retain
SQLite. Files can live on the Mac, on a connected external SSD, in Google Cloud Storage through
ADC or in an S3-compatible bucket, with a preset for Utho Noida. Bucket contents require separate
provider backups. The wizard and installer protect an existing workspace against accidental
changes of destination.

The M1 Max checks include the wizard in Chrome, a temporary PostgreSQL 19.0 server with the
deployment wrapper, and the production app behind local Caddy HTTPS. See `deploy/macmini/README.md`
for the live system, hardware and provider checks still outstanding on the target host.
