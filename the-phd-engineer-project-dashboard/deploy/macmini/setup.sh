#!/bin/bash
# deploy/macmini/setup.sh — host The PhD Engineer on a Mac mini (Apple silicon) with ONE command,
# no Docker, no cloud bill:
#
#   bash deploy/macmini/setup.sh                                   # private: your Tailscale network (default)
#   bash deploy/macmini/setup.sh --proxy tunnel --domain phd.example.com   # public: Cloudflare Tunnel
#   bash deploy/macmini/setup.sh update                            # git pull + new release + switch (auto-rollback)
#   bash deploy/macmini/setup.sh rollback | status | uninstall
#   bash deploy/macmini/setup.sh uninstall --purge-data [--save-backup-to DIR | --no-backup]
#                                                                  # everything, after a final backup outside /opt/phd
#   bash deploy/macmini/setup.sh wizard                            # the same choices in your browser
#                                                                  # (what "Setup PhD Engineer.command" runs)
#
# Run it from a clone of the repository, as your normal ADMIN user (not with sudo): it asks for your
# password once. Safe to run again: every step checks first and changes only what differs; a second
# run with the same flags reports "0 changes". Each run is logged to ~/Library/Logs/PhDEngineer/.
#
# What it sets up (deploy/macmini/README.md explains each step):
#   /opt/phd            releases/ (root-owned, read-only to the app), data/, backups/, logs/, etc/, runtime/
#   users               _phd (runs the app), _phdproxy (runs the tunnel or Caddy), _phdbuild (runs npm ci
#                       and next build) — hidden, no login shell, not admins
#   runtime             Node 26 LTS, and cloudflared or Caddy when chosen — pinned and checksummed (versions.env),
#                       the kit's OWN copies; never older than a copy already there
#   data                PostgreSQL (default, Homebrew postgresql@19, or the major an
#                       existing cluster was made with, socket only) or SQLite (--db sqlite) +
#                       files in a folder on this Mac (or Google Cloud Storage, Utho or another S3 service)
#   secrets             generated HERE, kept in the System keychain (default) or a root-only 0600 file
#   address             Tailscale Serve (default: only your own devices, nothing on the public internet) |
#                       Cloudflare Tunnel (--proxy tunnel: a public name, no open ports) |
#                       Caddy with automatic HTTPS (--proxy caddy: you forward ports on your router)
#   launchd             the app, the tunnel or Caddy (Tailscale runs itself), daily housekeeping, hourly Drive backup, nightly local backup,
#                       and PostgreSQL when chosen
#   this Mac            never sleeps, restarts after a power failure, firewall on, automatic security updates
#
# >>> RULE: macOS /bin/bash is 3.2 — see lib/common.sh for the constructs that are not allowed.
# >>> RESTRICTION: no secret is ever typed on a command line, printed, logged, put in a plist or in the
# repository. They are generated on this Mac (lib/secrets.sh) and only root can read them. The ones you
# may type (OAuth client secrets, S3 keys, a dashboard tunnel token) are read with echo off from the terminal.
# >>> WHY Tailscale is the default (docs/designs/macmini-remote.md "Reaching it from a phone"): the
# owner wants to watch the Mac from a phone while travelling. A private network puts nothing on the
# public internet and costs nothing; the public name stays an option for sharing with other people.
# >>> NOT OFFERED: Firestore from a Mac (it needs a service-account key the app cannot read yet). PostgreSQL
# is offered since the owner approved the `pg` package (19 Dec 2026).
# >>> RULE: every change goes through act/install_content/ensure_dir (lib/common.sh), so --dry-run shows
# the exact plan and the change counter proves a re-run is a no-op.
# >>> RULE (the owner, 20 Dec 2026: "suppose node already installed … do not uninstall because it already
# there"): a Node you installed yourself (Homebrew's node, nvm, the nodejs.org installer) is never used,
# changed or removed. The kit runs its OWN pinned Node from /opt/phd/runtime, root-owned, because a job
# launchd starts as root must not run a binary your admin account can change without a password
# (docs/designs/macmini.md §1). cloudflared and Caddy are the kit's own copies for the same reason.
# >>> RULE (the same day: "do not downgrade it", "always use latest LTS services"): versions.env is the
# least a run installs. A newer runtime already linked is kept (install_runtime); a PostgreSQL cluster keeps
# the major it was made with (step_postgres). The kit never runs `brew upgrade`, and `brew uninstall` only
# in the purge rule below.
# >>> RULE: what the kit found on this Mac and what it installed with Homebrew is written once to
# /opt/phd/etc/programs.env (found|installed). Anything "found" is never removed or changed. uninstall
# --purge-data removes the PostgreSQL formula only when the kit installed it and nothing else uses it,
# never Homebrew itself, and first saves a final backup outside /opt/phd (cmd_uninstall).
set -euo pipefail
set +x

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(cd "$HERE/../.." && pwd)"                 # the dashboard: <app>/deploy/macmini/setup.sh
# The git checkout may be the dashboard itself or a repository that holds it in a sub-folder.
REPO="$(git -C "$APP" rev-parse --show-toplevel 2>/dev/null || printf '%s' "$APP")"
APP_REL="$(git -C "$APP" rev-parse --show-prefix 2>/dev/null || true)"; APP_REL="${APP_REL%/}"
# shellcheck source=lib/common.sh
. "$HERE/lib/common.sh"
# shellcheck source=lib/secrets.sh
. "$HERE/lib/secrets.sh"
# shellcheck source=lib/disks.sh
. "$HERE/lib/disks.sh"

ROOT_GROUP="$(id -gn root)"                     # wheel on macOS
BUILD_USER="${PHD_BUILD_USER:-_phdbuild}"
BUILD_GROUP="${PHD_BUILD_GROUP:-$BUILD_USER}"
INSTALL_ENV="$PHD_HOME/etc/install.env"        # the flags of the last successful run (non-secret)
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ADMIN_USER="$(id -un)"
ADMIN_HOME="${HOME:?}"
WARNINGS=0
LEFT=""                                         # "what is left for you", printed at the end
left() { LEFT="$LEFT
  - $*"; }

usage() {
  cat <<'EOF'
Usage: bash deploy/macmini/setup.sh [install|update|rollback|status|uninstall|wizard] [options]

  wizard                  ask the questions in your browser instead (README "The easy way"); it installs
                          Node first, then runs this script with the flags you chose

  --proxy tailscale|tunnel|caddy
                          tailscale (default): Tailscale Serve, https://<this-mac>.<tailnet>.ts.net, reachable
                          only from devices signed in to your Tailscale network. Install and sign in to
                          Tailscale first, and turn on HTTPS certificates for your network
                          tunnel: Cloudflare Tunnel, a public name, no open ports; the domain is on Cloudflare
                          caddy: Caddy on ports 80/443 with Let's Encrypt; you forward them on your router
  --domain NAME           the address, e.g. phd.example.com (required for tunnel and caddy; with tailscale
                          it is read from Tailscale)
  --tailscale-cli PATH    where the tailscale command is, when it is not in a usual place
  --db postgres|sqlite    PostgreSQL by default. Homebrew installs PostgreSQL 19 if needed. launchd
                          runs the cluster on a local Unix socket. Existing clusters keep their major.
                          SQLite uses a single file. The first install fixes the database choice.
  --objects fs|gcs|s3     Mac or SSD (fs, default), Google Cloud Storage (gcs), Utho or other S3 (s3)
  --gcs-bucket NAME       Google Cloud Storage bucket name
  --gcs-credentials PATH  absolute path to trusted Google ADC JSON on first install
  --s3-bucket NAME, --s3-endpoint URL, --s3-region NAME   (keys are asked for, never passed as flags)
  --db-disk mac|/Volumes/NAME       where the database lives: this Mac (default) or an external disk
  --files-disk mac|/Volumes/NAME    where uploaded and created files live (with --objects fs)
  --backups-disk mac|/Volumes/NAME  where the nightly copies go
                          Asked the first time when an external disk is connected; fixed after that
                          (moving data is README "Move the data to another disk", not a flag)
  --port N                the app's loopback port (default 4319)
  --secrets keychain|file where secrets live (default keychain = System keychain)
  --allowed-emails LIST   comma-separated emails that may sign in (optional)
  --google-client-id ID, --github-client-id ID   turn on OAuth sign-in (the secret is asked for)
  --acme-email ADDRESS    Let's Encrypt contact (with --proxy caddy)
  --tunnel-token-stdin    use a tunnel created in the Cloudflare dashboard: paste its token when asked
  --overwrite-dns         let cloudflared replace an existing DNS record for --domain
  --forget-cloudflare-login   delete the Cloudflare login certificate after the tunnel exists
  --restore-from FILE     load a backup that you downloaded under Settings, Backup (phd-backup-….tar.gz) into this
                          dashboard, new or already installed. The whole file is checked first. What the
                          dashboard has is replaced, never merged, after you type a word, and it is kept
  --restore-credentials FILE   the second file of that page (phd-credentials-….txt): git sign-ins and passwords.
                          You type its passphrase, hidden
  --restore-settings LIST take these from the credentials file: google, github (the sign-in with them) and
                          emails (who may sign up). Without it you are asked for each
  --replace-data          replace what the dashboard has without asking (needed with --yes)
  --remote-login on|off   macOS Remote Login (SSH), keys only. On needs a key in ~/.ssh/authorized_keys and
                          Tailscale; absent: left as it is
  --authorized-key "ssh-ed25519 AAAA… name"   add this PUBLIC key to ~/.ssh/authorized_keys
  --screen-sharing on|off macOS Screen Sharing, reached over Tailscale. macOS lets only a person turn it on
                          or off (System Settings opens with the steps); absent: left as it is
  --secrets-on-stdin      read each secret the run needs from stdin, one line, when it asks for it by name
                          on its output (the setup wizard uses this; a person at a terminal is asked instead)
  --no-power --no-firewall --no-updates --no-ssh-hardening --no-pull --rebuild
  --dry-run               print the plan; change nothing
  --yes                   do not stop for confirmations (person-steps that need you still ask)
  --uninstall             same as the uninstall command; add --purge-data to delete data and secrets
  --purge-data            (uninstall) also delete the data, backups, secrets and service users, after a FINAL
                          BACKUP outside /opt/phd; and the PostgreSQL formula only if this kit installed it and
                          nothing else uses it. Homebrew and anything that was already here stay
  --save-backup-to DIR    (with --purge-data) where the final backup goes: DIR/<UTC time>-macmini/, yours, 700.
                          An absolute path, not inside /opt/phd or a disk folder the purge deletes.
                          Default: ~/PhDEngineer-backups
  --no-backup             (with --purge-data) skip the final backup: only when you say so
  -h, --help
EOF
}

# ── arguments ────────────────────────────────────────────────────────────────────────────────────────
CMD=install
DOMAIN="" PROXY="" DB="" OBJECTS="" PORT="" SECRETS="" ALLOWED_EMAILS="" GOOGLE_CLIENT_ID="" GITHUB_CLIENT_ID=""
GCS_BUCKET="" GCS_CREDENTIALS=""
ACME_EMAIL="" S3_ENDPOINT="" S3_BUCKET="" S3_REGION="" TAILSCALE_CLI="" DB_DISK="" FILES_DISK="" BACKUPS_DISK=""
TUNNEL_TOKEN_STDIN="" OVERWRITE_DNS="" FORGET_CF_LOGIN="" NO_POWER="" NO_FIREWALL="" NO_UPDATES="" NO_SSH="" NO_PULL=""
REBUILD="" YES="" PURGE="" UPDATE_RELEASE="" REMOTE_LOGIN="" SCREEN_SHARING="" AUTHORIZED_KEY="" SECRETS_ON_STDIN=""
SAVE_BACKUP_TO="" NO_BACKUP="" RESTORE_FROM="" RESTORE_CREDENTIALS="" RESTORE_SETTINGS="" REPLACE_DATA=""
need() { [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"; }
while [ $# -gt 0 ]; do
  case "$1" in
    install|update|rollback|status|uninstall|wizard) CMD="$1" ;;
    facts) CMD=facts ;;                     # internal: what the setup wizard shows (cmd_facts)
    --uninstall) CMD=uninstall ;;
    --domain) need "$@"; DOMAIN="$2"; shift ;;
    --proxy) need "$@"; PROXY="$2"; shift ;;
    --db) need "$@"; DB="$2"; shift ;;
    --firestore) die "Firestore from a Mac is not offered yet (README \"Options\"); keep the dashboard on Cloud Run for that" ;;
    --tailscale-cli) need "$@"; TAILSCALE_CLI="$2"; shift ;;
    --s3-region) need "$@"; S3_REGION="$2"; shift ;;
    --db-disk) need "$@"; DB_DISK="$2"; shift ;;
    --files-disk) need "$@"; FILES_DISK="$2"; shift ;;
    --backups-disk) need "$@"; BACKUPS_DISK="$2"; shift ;;
    --objects) need "$@"; OBJECTS="$2"; shift ;;
    --s3-endpoint) need "$@"; S3_ENDPOINT="$2"; shift ;;
    --gcs-bucket) need "$@"; GCS_BUCKET="$2"; shift ;;
    --gcs-credentials) need "$@"; GCS_CREDENTIALS="$2"; shift ;;
    --s3-bucket) need "$@"; S3_BUCKET="$2"; shift ;;
    --port) need "$@"; PORT="$2"; shift ;;
    --secrets) need "$@"; SECRETS="$2"; shift ;;
    --allowed-emails) need "$@"; ALLOWED_EMAILS="$2"; shift ;;
    --google-client-id) need "$@"; GOOGLE_CLIENT_ID="$2"; shift ;;
    --github-client-id) need "$@"; GITHUB_CLIENT_ID="$2"; shift ;;
    --acme-email) need "$@"; ACME_EMAIL="$2"; shift ;;
    --tunnel-token-stdin) TUNNEL_TOKEN_STDIN=1 ;;
    --remote-login) need "$@"; REMOTE_LOGIN="$2"; shift ;;
    --screen-sharing) need "$@"; SCREEN_SHARING="$2"; shift ;;
    --authorized-key) need "$@"; AUTHORIZED_KEY="$2"; shift ;;
    --secrets-on-stdin) SECRETS_ON_STDIN=1 ;;
    --overwrite-dns) OVERWRITE_DNS=1 ;;
    --forget-cloudflare-login) FORGET_CF_LOGIN=1 ;;
    --no-power) NO_POWER=1 ;; --no-firewall) NO_FIREWALL=1 ;; --no-updates) NO_UPDATES=1 ;;
    --no-ssh-hardening) NO_SSH=1 ;; --no-pull) NO_PULL=1 ;; --rebuild) REBUILD=1 ;;
    --update-release) UPDATE_RELEASE=1 ;;   # internal: set by `update` after its git pull
    --dry-run) DRY_RUN=1 ;;
    --yes|-y) YES=1 ;;
    --purge-data) PURGE=1 ;;
    --save-backup-to) need "$@"; SAVE_BACKUP_TO="$2"; shift ;;
    --no-backup) NO_BACKUP=1 ;;
    --restore-from) need "$@"; RESTORE_FROM="$2"; shift ;;
    --restore-credentials) need "$@"; RESTORE_CREDENTIALS="$2"; shift ;;
    --restore-settings) need "$@"; RESTORE_SETTINGS="$2"; shift ;;
    --replace-data) REPLACE_DATA=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
  shift
done
[ "$CMD" = uninstall ] || [ -z "$SAVE_BACKUP_TO$NO_BACKUP" ] || die "--save-backup-to and --no-backup are for uninstall --purge-data"
if [ -z "$RESTORE_FROM" ]; then
  [ -z "$RESTORE_CREDENTIALS$RESTORE_SETTINGS$REPLACE_DATA" ] || die "--restore-credentials, --restore-settings and --replace-data go with --restore-from FILE"
elif [ "$CMD" != install ]; then die "--restore-from goes with an install, new or repeated: leave out the word $CMD"
fi
# >>> WHY a token flag but no secret flags: anything on a command line lands in shell history and in
# `ps` for every user. Secrets are asked for with echo off, or generated here, or (--secrets-on-stdin)
# read from the pipe of the program that started this one. --authorized-key is a PUBLIC key.
# >>> WHY the remote-control flags are not kept in install.env: they describe the Mac, not the app. A
# later `update` must not turn Screen Sharing or SSH back on after you turned it off in System Settings.
# The --restore flags are not kept either: a backup is loaded once, when you say so.

# Settings from the last run fill what this run does not say (so `update` needs no flags).
load_previous() {
  local k v
  for k in DOMAIN PROXY DB OBJECTS PORT SECRETS ALLOWED_EMAILS GOOGLE_CLIENT_ID GITHUB_CLIENT_ID ACME_EMAIL \
           GCS_BUCKET S3_ENDPOINT S3_BUCKET S3_REGION TAILSCALE_CLI NO_POWER NO_FIREWALL NO_UPDATES NO_SSH; do
    eval "v=\${$k-}"
    [ -n "$v" ] && continue
    v="$(read_kv "$INSTALL_ENV" "$k")"
    [ -n "$v" ] && eval "$k=\$v"
  done
  [ -f "$INSTALL_ENV" ] || return 0
  for k in DB_DISK FILES_DISK BACKUPS_DISK; do
    eval "v=\${$k-}"; [ -n "$v" ] && continue
    v="$(used_disk "$k")"; eval "$k=\$v"
  done
}
# Where the installed dashboard keeps a kind of data now: mac, or the disk.
# >>> WHY not install.env alone: a move (README "Move the data to another disk") takes the line of the old place out of it. When the
#     move is given up after that, only phd.env says which place the app uses. A later update took this Mac instead, or asked as if
#     nothing was there, and the dashboard opened an old or an empty database (#card2089).
used_disk() { # DB_DISK|FILES_DISK|BACKUPS_DISK
  local v; v="$(read_kv "$INSTALL_ENV" "$1")"
  [ -n "$v" ] || v="$(read_kv "$PHD_HOME/etc/phd.env" "PHD_DISK_${1%_DISK}")"
  printf '%s' "${v:-mac}"
}
TUNNEL_NAME=""
DOMAIN_ARG="$DOMAIN"                            # what THIS run was told; with tailscale an old --domain is not reused
load_previous
PROXY="${PROXY:-tailscale}"; DB="${DB:-postgres}"; PORT="${PORT:-4319}"; SECRETS="${SECRETS:-keychain}"; OBJECTS="${OBJECTS:-fs}"

# ── Tailscale: the command, and this Mac's name on the network ───────────────────────────────────────
# >>> Read 19 Dec 2026 at tailscale.com: the Standalone app installs a launcher at /usr/local/bin/tailscale;
# the App Store app keeps the CLI inside its bundle; the open-source tailscaled build is usually on PATH
# (Homebrew puts it in /opt/homebrew/bin). `tailscale status --json` is marked "format subject to change",
# so only two fields are read, each by the first match, and a missing one is a clear stop.
tailscale_cli() {
  local c
  # >>> WHY: test mode must never reach an installed Tailscale app; a Mac that has Tailscale
  #     would otherwise let the root harness change the owner's real tailnet serve settings.
  if [ "${PHD_MACMINI_TEST:-}" = 1 ]; then
    [ -n "${PHD_MACMINI_STUBS:-}" ] && [ -x "$PHD_MACMINI_STUBS/tailscale" ] || return 1
    printf '%s' "$PHD_MACMINI_STUBS/tailscale"; return 0
  fi
  for c in "$TAILSCALE_CLI" /usr/local/bin/tailscale /opt/homebrew/bin/tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do
    [ -n "$c" ] && [ -x "$c" ] && { printf '%s' "$c"; return 0; }
  done
  return 1
}
TS() { # tailscale as the admin user first (the Standalone and App Store apps), then as root (the
       # open-source tailscaled, whose socket only root may use)
  local cli; cli="$(tailscale_cli)" || die "the tailscale command was not found. Install Tailscale (tailscale.com/download/mac), sign in, then run this again — or pass --tailscale-cli PATH"
  "$cli" "$@" 2>/dev/null || as_root "$cli" "$@"
}
json_first() { # key  < json → the first string value of "key" (Self comes before Peer in Tailscale's status)
  sed -n 's/^[[:space:]]*"'"$1"'":[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1
}
tailscale_domain() {
  local st state name
  st="$(TS status --json)" || die "Tailscale is not answering. Open the Tailscale app (or start tailscaled) and sign in, then run this again"
  state="$(printf '%s\n' "$st" | json_first BackendState)"
  [ "$state" = Running ] || die "Tailscale is not connected (state: ${state:-unknown}). Sign in to Tailscale on this Mac, then run this again"
  name="$(printf '%s\n' "$st" | json_first DNSName)"; name="${name%.}"
  [ -n "$name" ] || die "Tailscale did not say this Mac's name. Turn on MagicDNS for your network (Tailscale admin console → DNS), then run this again"
  # shellcheck disable=SC2018,SC2019
  printf '%s' "$name" | tr 'A-Z' 'a-z'
}

validate_settings() {
  local re='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
  case "$PROXY" in tailscale|tunnel|caddy) ;; *) die "--proxy must be tailscale, tunnel or caddy";; esac
  if [ "$PROXY" = tailscale ] && [ -z "$DOMAIN_ARG" ]; then DOMAIN="$(tailscale_domain)"; fi
  [ -n "$DOMAIN" ] || die "--domain is required with --proxy $PROXY (for example --domain phd.example.com)"
  # shellcheck disable=SC2018,SC2019  # a host name is ASCII
  DOMAIN="$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z')"
  [[ $DOMAIN =~ $re ]] || die "--domain '$DOMAIN' is not a host name like phd.example.com"
  case "$DB" in sqlite|postgres) ;; *) die "--db must be sqlite or postgres";; esac
  case "$OBJECTS" in
    gcs)
      local bucket_re='^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$'
      [[ $GCS_BUCKET =~ $bucket_re ]] && [[ $GCS_BUCKET != *..* ]] || die "use --gcs-bucket with a bucket name (3 to 63 characters)"
      if [ -n "$GCS_CREDENTIALS" ]; then
        [[ $GCS_CREDENTIALS = /*.json ]] && [ -f "$GCS_CREDENTIALS" ] && [ ! -L "$GCS_CREDENTIALS" ] && [ -r "$GCS_CREDENTIALS" ] \
          || die "--gcs-credentials needs an absolute path to a readable JSON file on this Mac"
        check_google_config "$GCS_CREDENTIALS"
      elif [ ! -f "$PHD_HOME/etc/gcs-adc.json" ]; then
        die "Google Cloud Storage needs --gcs-credentials /path/to/credentials.json for the first install"
      fi ;;
    fs|s3) [ -z "$GCS_CREDENTIALS$GCS_BUCKET" ] || die "Google bucket options need --objects gcs" ;;
    *) die "--objects must be fs, gcs or s3" ;;
  esac
  case "$SECRETS" in keychain|file) ;; *) die "--secrets must be keychain or file";; esac
  case "$PORT" in ''|*[!0-9]*) die "--port must be a number";; esac
  [ "$PORT" -ge 1024 ] && [ "$PORT" -le 65000 ] || die "--port must be between 1024 and 65000"
  if [ "$OBJECTS" = s3 ]; then [ -n "$S3_BUCKET" ] && { [ -n "$S3_ENDPOINT" ] || [ -n "$S3_REGION" ]; } || die "--objects s3 needs --s3-bucket and --s3-region (AWS) or --s3-endpoint (another service)"; fi
  local origin_re='^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?$'
  [ -z "$S3_ENDPOINT" ] || [[ $S3_ENDPOINT =~ $origin_re ]] || die "--s3-endpoint needs an HTTPS origin without a path or credentials"
  local token; for token in "$S3_BUCKET" "$S3_REGION" "$ALLOWED_EMAILS" "$GOOGLE_CLIENT_ID" "$GITHUB_CLIENT_ID" "$ACME_EMAIL"; do
    case "$token" in *[!A-Za-z0-9._@,:/+-]*) die "a setting holds a character it may not: $token";; esac
  done
  case "$REMOTE_LOGIN" in ''|on|off) ;; *) die "--remote-login must be on or off";; esac
  case "$SCREEN_SHARING" in ''|on|off) ;; *) die "--screen-sharing must be on or off";; esac
  if [ -n "$AUTHORIZED_KEY" ]; then
    # One public key, one line: a known type, base64, an optional plain name. Nothing that could add an
    # option (command=, from=) in front of the key, which authorized_keys would obey.
    local kre='^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,3}( [A-Za-z0-9._@+-]{1,100})?$'
    [[ $AUTHORIZED_KEY =~ $kre ]] || die "--authorized-key must be one public key, such as \"ssh-ed25519 AAAA… phone\" (the .pub file's line)"
  fi
  [ "$PROXY" != caddy ] || [ -n "$ACME_EMAIL" ] || die "--proxy caddy needs --acme-email (Let's Encrypt writes there about expiring certificates)"
  # Where each kind of data lives. Asked later (step_disks) when still unknown.
  local role d was
  for role in DB_DISK FILES_DISK BACKUPS_DISK; do
    eval "d=\${$role}"
    d="${d%/}"; [ -n "$d" ] || continue
    case "$d" in
      mac) ;;
      "$ROOT"/Volumes/?*) case "${d#"$ROOT"/Volumes/}" in */*) die "--$(disk_flag "$role") must be a disk itself, such as /Volumes/T7 (not a folder on it)";; esac
                          case "$d" in *[\<\>\&\"\'\\]*) die "the disk name $d has a character this setup cannot write into a config file: rename the disk in Finder";; esac ;;
      *) die "--$(disk_flag "$role") must be mac or a disk under /Volumes (for example /Volumes/T7)";;
    esac
    eval "$role=\$d"
    # >>> A change after install would start an EMPTY store on the new disk: refuse, as for --db.
    was="$(read_kv "$INSTALL_ENV" "$role")"
    [ -z "$was" ] || [ "$was" = "$d" ] || die "this Mac keeps the $(disk_what "$role") on $(disk_name "$was"); moving it to $(disk_name "$d") is README \"Move the data to another disk\", not a setup flag"
  done
  [ "$OBJECTS" = fs ] || [ "${FILES_DISK:-mac}" = mac ] || die "--files-disk is for files kept on this Mac (--objects fs); cloud files are in the bucket"
  # A changed backend would start an EMPTY store next to the old one: refuse rather than surprise.
  local was; was="$(read_kv "$INSTALL_ENV" DB)"
  [ -z "$was" ] || [ "$was" = "$DB" ] || die "this Mac stores its data in $was; switching to $DB is a migration (README \"Move the data\"), not a setup flag"
  was="$(read_kv "$INSTALL_ENV" OBJECTS)"
  if [ -n "$was" ]; then
    [ "$was" = "$OBJECTS" ] || die "migrate the files before changing file storage"
    case "$OBJECTS" in
      s3) [ "$(read_kv "$INSTALL_ENV" S3_BUCKET)" = "$S3_BUCKET" ] && [ "$(read_kv "$INSTALL_ENV" S3_ENDPOINT)" = "$S3_ENDPOINT" ] || die "migrate the files before changing the S3 bucket or endpoint" ;;
      gcs) [ "$(read_kv "$INSTALL_ENV" GCS_BUCKET)" = "$GCS_BUCKET" ] || die "migrate the files before changing the Google Cloud Storage bucket" ;;
    esac
  fi
  # >>> RULE: the trusted client-address header matches the proxy that SETS it (src/lib/auth/clientAddress.ts).
  # Cloudflare's edge overwrites CF-Connecting-IP; Caddy overwrites X-Real-IP (header_up below). A
  # header the proxy merely passes through would let a visitor choose their own address.
  # Tailscale Serve needs none: it SETS X-Forwarded-For to the visitor's tailnet address (its source,
  # ipn/ipnlocal/serve.go), which is what the app reads when no header is named.
  # shellcheck disable=SC2100  # HTTP header name
  case "$PROXY" in tunnel) CLIENT_IP_HEADER=cf-connecting-ip ;; caddy) CLIENT_IP_HEADER=x-real-ip ;; tailscale) CLIENT_IP_HEADER="" ;; esac
  TUNNEL_NAME="phd-$(printf '%s' "$DOMAIN" | tr '.' '-')"   # follows the domain
}

# ── logging, locking, sudo ───────────────────────────────────────────────────────────────────────────
LOG_DIR="${PHD_MACMINI_LOG_DIR:-$ADMIN_HOME/Library/Logs/PhDEngineer}"
LOCK=""
SUDO_KEEPALIVE=""
cleanup() {
  # A restore that ended early, also with Ctrl-C: the dashboard runs again, and the copy of the backup goes.
  [ -z "${APP_DOWN:-}" ] || launchd_bootstrap_retry "$LAUNCHD_DIR/$LABEL_PREFIX.app.plist" >/dev/null 2>&1 || true
  [ -z "${RESTORE_DIR:-}" ] || as_root rm -rf "$RESTORE_DIR" 2>/dev/null || true
  [ -z "$SUDO_KEEPALIVE" ] || kill "$SUDO_KEEPALIVE" 2>/dev/null || true
  [ -z "$LOCK" ] || rmdir "$LOCK" 2>/dev/null || true
  [ -z "${SMOKE_PID:-}" ] || kill "$SMOKE_PID" 2>/dev/null || true
  [ -z "${PRIVATE_TMP:-}" ] || as_root rm -rf "$PRIVATE_TMP" 2>/dev/null || true
}
trap cleanup EXIT
trap 'die "interrupted"' INT TERM

start_logging() {
  mkdir -p "$LOG_DIR"; chmod 700 "$LOG_DIR"
  LOG="$LOG_DIR/setup-$STAMP.log"
  ( umask 077; : > "$LOG" )
  # Prompts go to /dev/tty, not through this pipe; nothing secret is ever written to stdout/stderr.
  exec > >(tee -a "$LOG") 2>&1
  printf 'PhD Engineer — Mac mini setup (%s) %s by %s, repository %s\n' "$CMD" "$STAMP" "$ADMIN_USER" "$REPO"
  [ -z "$DRY_RUN" ] || printf 'DRY RUN: nothing will be changed.\n'
  LOCK="${TMPDIR:-/tmp}/phd-macmini-setup.lock"
  mkdir "$LOCK" 2>/dev/null || { LOCK=""; die "another setup.sh is running (remove ${TMPDIR:-/tmp}/phd-macmini-setup.lock if it is not)"; }
}

# "Does this command's output contain TEXT?" without `cmd | grep -q`, whose early exit makes the left side
# die of SIGPIPE — a false "no" under `set -o pipefail`.
out_has() { # text command…
  local want="$1" o; shift
  o="$("$@" 2>/dev/null || true)"
  grep -qi -- "$want" <<<"$o"
}
ask_tty() { # prompt → answer on stdout (echo on). In --yes mode, or with no terminal: empty answer.
  [ -z "$YES" ] && tty_ok || { printf ''; return 0; }
  local a; printf '%s' "$1" > /dev/tty; IFS= read -r a < /dev/tty || a=""; printf '%s' "$a"
}
confirm() { # question → 0 yes / 1 no. --yes answers yes.
  [ -z "$YES" ] || return 0
  tty_ok || die "$1 — needs an answer; run in a terminal or pass --yes"
  local a; printf '  %s [y/N] ' "$1" > /dev/tty; IFS= read -r a < /dev/tty || a=""
  case "$a" in y|Y|yes|YES) return 0;; *) return 1;; esac
}
# A secret typed by the person: echo off, straight into the store through a pipe, never into a variable
# that outlives this function, never into the log.
# With --secrets-on-stdin (the setup wizard, wizard/server.mjs) the same secret comes from stdin instead:
# this prints ONE line naming it, and the program that started us writes the value, one line, to our stdin.
# >>> WHY asked for by name, when needed: the wizard holds each value in memory until this line asks for
# it, so a value is never written ahead into a pipe some other command could read, and a secret the store
# already has is never sent at all. An empty line means "not given": the same warning as at a terminal.
# >>> RULE: the line below is the wizard's protocol (SECRET_REQUEST in wizard/server.mjs); change both.
secret_from_tty() { # NAME prompt
  local name="$1" v
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would ask for $name (hidden input) and store it"; return 0; fi
  if [ -n "$SECRETS_ON_STDIN" ]; then
    printf 'secret wanted: %s (from the setup wizard)\n' "$name"
    IFS= read -r -t 600 v || v=""
  else
    tty_ok || { warn "$name not set: no terminal. Later: sudo /opt/phd/bin/phdctl secret-set $name  (it asks for the value)"; return 0; }
    printf '  %s (input hidden): ' "$2" > /dev/tty
    IFS= read -r -s v < /dev/tty || v=""; printf '\n' > /dev/tty
  fi
  [ -n "$v" ] || { warn "$name left empty — set it later with: sudo /opt/phd/bin/phdctl secret-set $name"; return 0; }
  printf '%s\n' "$v" | as_root "$PHD_HOME/bin/phdctl" secret-set "$name" >/dev/null || { v=""; die "could not store $name"; }
  v=""; CHANGES=$((CHANGES + 1)); ok "stored $name in the $SECRETS store"
}

sudo_begin() {
  [ "$(id -u)" != 0 ] || return 0           # the harness runs as root
  say "Administrator password"
  note "macOS asks for YOUR login password once (sudo). It is typed into sudo, not into this script."
  sudo -v || die "sudo was refused — run setup.sh as an administrator of this Mac"
  ( while kill -0 "$$" 2>/dev/null; do sudo -n -v 2>/dev/null; sleep 50; done ) &
  SUDO_KEEPALIVE=$!
}

# ── preflight ────────────────────────────────────────────────────────────────────────────────────────
preflight() {
  say "1. Checking this Mac"
  [ "$(uname -s)" = Darwin ] || die "this script sets up a Mac only."
  [ "$(uname -m)" = arm64 ] || die "this script expects Apple silicon (arm64); found $(uname -m)"
  local v major minor; v="$(sw_vers -productVersion)"; major="${v%%.*}"; minor="$(printf '%s' "$v" | cut -d. -f2)"
  # Node 26 needs macOS 13.5 or later on arm64, as 24 did (BUILDING.md at v26.15.1, read 20 Dec 2026).
  if [ "$major" -lt 13 ] || { [ "$major" = 13 ] && [ "${minor:-0}" -lt 5 ]; }; then die "macOS $v is too old: Node 26 needs 13.5 or later"; fi
  ok "macOS $v on $(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo arm64)"
  if [ "$(id -u)" = 0 ] && [ "${PHD_MACMINI_TEST:-}" != 1 ]; then
    die "run setup.sh as your admin user, without sudo (it asks for the password itself)"
  fi
  [ "$(id -u)" = 0 ] || dseditgroup -o checkmember -m "$ADMIN_USER" admin >/dev/null 2>&1 \
    || die "$ADMIN_USER is not an administrator of this Mac"
  [ -f "$APP/package.json" ] && [ -f "$APP/server/bodyGuard.cjs" ] && [ -f "$APP/next.config.ts" ] \
    || die "run this from a clone of the repository (expected the app at $APP)"
  git -C "$REPO" rev-parse --verify HEAD >/dev/null 2>&1 || die "$REPO is not a git checkout"
  xcode-select -p >/dev/null 2>&1 || die "the Command Line Tools are missing: run  xcode-select --install  then this again"
  local free_kb; free_kb="$(df -Pk "$ROOT/" | awk 'NR==2{print $4}')"
  # The room is for a build. A run that builds nothing (step_build) goes on: the data may be on its way to a disk because this one is full.
  if [ "${free_kb:-0}" -lt 10485760 ]; then
    [ -L "$PHD_HOME/current" ] && [ -z "$UPDATE_RELEASE$REBUILD" ] || die "less than 10 GB free on the system disk"
    warn "less than 10 GB free on the system disk. An update needs that much"
  fi
  ok "$(( free_kb / 1048576 )) GB free; repository at $(git -C "$REPO" rev-parse --short HEAD)"
}

# ── 1b. where the data lives: this Mac or an external disk ──────────────────────────────────────────
disk_flag() { case "$1" in DB_DISK) echo db-disk;; FILES_DISK) echo files-disk;; BACKUPS_DISK) echo backups-disk;; esac; }
disk_what() { case "$1" in DB_DISK) echo database;; FILES_DISK) echo "uploaded and created files";; BACKUPS_DISK) echo "nightly copies";; esac; }
disk_name() { if [ "$1" = mac ]; then echo "this Mac"; else basename "$1"; fi; }
# The folder each kind of data lives in, from the choices above.
db_dir()      { if [ "${DB_DISK:-mac}" = mac ]; then printf '%s/data' "$PHD_HOME"; else printf '%s/data' "$(disk_root "$DB_DISK")"; fi; }
files_dir()   { if [ "${FILES_DISK:-mac}" = mac ]; then printf '%s/data/objects' "$PHD_HOME"; else printf '%s/objects' "$(disk_root "$FILES_DISK")"; fi; }
backups_dir() { if [ "${BACKUPS_DISK:-mac}" = mac ]; then printf '%s/backups' "$PHD_HOME"; else printf '%s/backups' "$(disk_root "$BACKUPS_DISK")"; fi; }
# The PostgreSQL cluster (--db postgres) lives where the database was chosen to live.
pg_dir()      { if [ "${DB_DISK:-mac}" = mac ]; then printf '%s/pgdata' "$PHD_HOME"; else printf '%s/pgdata' "$(disk_root "$DB_DISK")"; fi; }
# Does the app use a PostgreSQL that is not on this Mac? bin/phd-start.sh writes it down at each start. No copy made here holds
# such a database, so no sentence may promise it (#card1919).
DATABASE_NOTE="$PHD_HOME/etc/database.env"
database_elsewhere() { [ "$(read_kv "$DATABASE_NOTE" PHD_DATABASE_ELSEWHERE)" = 1 ]; }
# Does its next start open one? This clone's phdctl reads the stored address, because the installed one may be an older kit's.
# >>> RULE: what is said about a step that starts the app (an update, a roll-back) goes by this one, never by the note. And no note is
#     written here (bin/phd-start.sh says why). The two are not the same between a new address and the restart, and an app that an
#     older kit started has no note at all: it may use the stored one or not (#card2012).
stored_elsewhere() { as_root /bin/bash "$HERE/bin/phdctl" database-elsewhere 2>/dev/null; }
# Is this Mac's own PostgreSQL out of use, now and after the next start? Only then a copy leaves it out (phdctl backup-now).
own_database_is_unused() { database_elsewhere && stored_elsewhere; }
# The live database, for the summary and Time Machine: the SQLite file, or the cluster folder.
db_place()    { if [ "$DB" = postgres ]; then pg_dir; else printf '%s/phd-store.sqlite' "$(db_dir)"; fi; }
ask_disk() { # ROLE — sets it from the person's answer; Enter (or --yes, or no terminal) keeps this Mac
  local role="$1" a i v
  printf '\n  Where should the %s live?\n    0) this Mac\n' "$(disk_what "$role")" > /dev/tty
  i=0; while IFS= read -r v; do i=$((i + 1)); printf '    %s) %s\n' "$i" "$(disk_label "$v")" > /dev/tty; done <<<"$DISKS"
  a="$(ask_tty "  Number [0]: ")"
  case "$a" in ''|0) eval "$role=mac"; return 0;; *[!0-9]*) die "answer with a number from the list";; esac
  v="$(sed -n "${a}p" <<<"$DISKS")"; [ -n "$v" ] || die "there is no disk $a in the list"
  eval "$role=\$v"
}
step_disks() {
  say "1b. Where the data lives"
  DISKS="$(list_disks)"
  local role d problem
  if [ -n "$DISKS" ]; then
    note "external disks connected: $(while IFS= read -r d; do printf '%s; ' "$(disk_label "$d")"; done <<<"$DISKS")"
    for role in DB_DISK FILES_DISK BACKUPS_DISK; do
      eval "d=\${$role}"; [ -z "$d" ] || continue
      if [ "$role" = FILES_DISK ] && [ "$OBJECTS" != fs ]; then FILES_DISK=mac; continue; fi
      if [ -n "$YES" ] || ! tty_ok; then eval "$role=mac"; note "keeping the $(disk_what "$role") on this Mac (choose a disk with --$(disk_flag "$role") /Volumes/NAME)"
      else ask_disk "$role"; fi
    done
  fi
  DB_DISK="${DB_DISK:-mac}"; FILES_DISK="${FILES_DISK:-mac}"; BACKUPS_DISK="${BACKUPS_DISK:-mac}"
  for role in DB_DISK FILES_DISK BACKUPS_DISK; do
    eval "d=\$$role"
    if [ "$role" = FILES_DISK ] && [ "$OBJECTS" != fs ]; then continue; fi
    if [ "$d" = mac ]; then ok "$(disk_what "$role"): this Mac"; continue; fi
    [ -d "$d" ] || die "$d is not connected. Connect the disk, or choose this Mac (--$(disk_flag "$role") mac)"
    # APFS or Mac OS Extended only (lib/disks.sh disk_format_problem says why).
    problem="$(disk_format_problem "$d" "The $(disk_what "$role")")"
    [ -z "$problem" ] || die "$problem"
    # macOS mounts an external disk with owners ignored unless told otherwise; then every file on it
    # belongs to whoever looks, and the app's 700 folders would mean nothing.
    out_has 'Owners:[[:space:]]*Enabled' diskutil info "$d" || act "keep file owners on $(basename "$d") (diskutil enableOwnership)" as_root diskutil enableOwnership "$d"
    ok "$(disk_what "$role"): $(disk_label "$d")"
  done
  check_move
}
# Another place than the one that the app uses: somebody moves data (README "Move the data to another disk").
# >>> RULE: it is taken only with a copy in it, and only while the app has not run since that copy was made. Or the dashboard opens an
#     empty or an old database, and the guide's next step deletes the good one (#card2089).
# >>> WHY install.env has the time of the copy: the block in the guide takes the line of the old place out right after the copying, when
#     that went well. As long as the line is there, validate_settings refuses another place.
check_move() {
  local env="$PHD_HOME/etc/phd.env" role d copy what paste='Paste the whole block of README "Move the data to another disk"'
  [ -z "$DRY_RUN" ] && [ -f "$INSTALL_ENV" ] && [ -f "$env" ] || return 0
  for role in DB FILES; do
    eval "d=\$${role}_DISK"; what="$(disk_what "${role}_DISK")"
    [ "$(read_kv "$env" "PHD_DISK_$role")" != "${d#mac}" ] || continue
    case "$role:$DB" in DB:postgres) copy="$(pg_dir)/PG_VERSION";; DB:*) copy="$(db_dir)/phd-store.sqlite";; *) copy="$(files_dir)";; esac
    as_root test -e "$copy" || die "$(disk_name "$d") holds no copy of the $what yet. $paste"
    if label_loaded "$LABEL_PREFIX.app" || [ "$PHD_HOME/logs/app.log" -nt "$INSTALL_ENV" ] \
      || { [ "$role:$DB" = DB:postgres ] && label_loaded "$LABEL_PREFIX.postgres"; }; then
      die "the dashboard ran after the $what went to $(disk_name "$d"), so that copy is old. $paste again"
    fi
  done
}

# ── 2b and 9b. a downloaded backup (--restore-from, #card1353) ───────────────────────────────────────
# The work is done by scripts/backup-restore.mjs of the release, started by bin/phd-start.sh as the service user. Here:
# look at both files before the long part of the install, hand them over, and stop and start the app around it.
# >>> RULE: the passphrase is in one variable of this shell, which is never exported, and leaves it only through a
# pipe. It is not in the secret store: that holds what the app needs every day.
RESTORE_PASS="" RESTORE_DIR="" RESTORE_NEXT="" RESTORE_TAKES="" APP_DOWN=""
validate_restore() {
  [ -n "$RESTORE_FROM" ] || return 0
  local k f
  for k in RESTORE_FROM RESTORE_CREDENTIALS; do
    eval "f=\${$k}"; [ -n "$f" ] || continue
    # shellcheck disable=SC2088  # the wizard's page sends the ~ as it was typed
    case "$f" in "~/"*) f="$ADMIN_HOME/${f#"~/"}" ;; /*) ;; *) f="$PWD/$f" ;; esac
    [ -f "$f" ] && [ -r "$f" ] || die "there is no file $f that you can read"
    eval "$k=\$f"
  done
  [ "$(basename "$RESTORE_FROM")" != "$(basename "$RESTORE_CREDENTIALS")" ] || die "the backup and the credentials file must be two files"
  # The check of step 2b takes a credentials file as well, asks for its passphrase and is content.
  ! head -c 99 "$RESTORE_FROM" | grep -aq '^{"format":"phd-credentials/' || die "${RESTORE_FROM##*/} is a credentials file. Give the backup with --restore-from: its name begins with phd-backup"
  [ -z "$RESTORE_SETTINGS" ] || [ -n "$RESTORE_CREDENTIALS" ] || die "--restore-settings needs --restore-credentials FILE"
  for k in $(printf '%s' "$RESTORE_SETTINGS" | tr ',' ' '); do
    case "$k" in google|github|emails) ;; *) die "--restore-settings takes google, github and emails (it was: $k)";; esac
  done
  [ -z "$RESTORE_CREDENTIALS" ] || [ -n "$DRY_RUN$SECRETS_ON_STDIN" ] || tty_ok || die "the passphrase of the credentials file has to be typed: run this in a Terminal window"
}
clone_node() { # script args…   a program of this clone, as you: your downloads are yours to read
  ( cd "$APP" && env -i PATH=/usr/bin:/bin HOME="$ADMIN_HOME" "$PHD_HOME/runtime/node/bin/node" --no-warnings --import ./test/resolve-ts.mjs "$@" )
}
# Take this from the credentials file? Yes only when it was named, or when the person at the terminal says so:
# --yes is an answer about the install, not about who may sign in.
restore_wants() { # word question
  case ",$RESTORE_SETTINGS," in *",$1,"*) return 0 ;; esac
  [ -z "$RESTORE_SETTINGS$YES" ] && tty_ok && confirm "$2"
}
step_restore_check() {
  [ -n "$RESTORE_FROM" ] || return 0
  say "2b. The backup you downloaded"
  local file="${RESTORE_FROM##*/}" lock="${RESTORE_CREDENTIALS##*/}"
  [ -n "$REBUILD" ] || [ ! -e "$PHD_HOME/current" ] || [ -f "$PHD_HOME/current/restore/scripts/backup-restore.mjs" ] \
    || die "the dashboard on this Mac is older than this step. Run  bash deploy/macmini/setup.sh update  first, then this command again"
  if [ ! -x "$PHD_HOME/runtime/node/bin/node" ]; then note "[dry-run] would check $file from its first byte to its last"; return 0; fi
  clone_node scripts/backup-check.mjs "$RESTORE_FROM" || die "$file cannot be loaded (the reason is above). The dashboard on this Mac was not touched"
  [ -n "$RESTORE_CREDENTIALS" ] || { note "without the credentials file: you add your git sign-ins again, and sign in with the setup code"; return 0; }
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would ask for the passphrase of $lock (hidden input) and open it"; return 0; fi
  local about="" tries=0
  while :; do
    tries=$((tries + 1))
    if [ -n "$SECRETS_ON_STDIN" ]; then
      printf 'secret wanted: PHD_RESTORE_PASSPHRASE (from the setup wizard)\n'   # the protocol of secret_from_tty
      IFS= read -r -t 600 RESTORE_PASS || RESTORE_PASS=""
    else
      printf '  Passphrase of %s (input hidden): ' "$lock" > /dev/tty
      IFS= read -r -s RESTORE_PASS < /dev/tty || RESTORE_PASS=""; printf '\n' > /dev/tty
    fi
    about="$(printf '%s\n' "$RESTORE_PASS" | clone_node deploy/macmini/lib/credentials.mjs "$RESTORE_CREDENTIALS")" && break
    [ -z "$SECRETS_ON_STDIN" ] && [ "$tries" -lt 3 ] || die "$lock was not opened. The dashboard on this Mac was not touched"
  done
  local kind name value google="" github="" emails="" secrets=" " others=""
  while IFS=$'\t' read -r kind name value; do
    case "$kind:$name" in
      holds:*) ok "$lock opens: $name" ;;
      setting:GOOGLE_OAUTH_CLIENT_ID) google="$value" ;;
      setting:GITHUB_OAUTH_CLIENT_ID) github="$value" ;;
      setting:PHD_ALLOWED_EMAILS) emails="$value" ;;
      setting:*_OAUTH_CLIENT_SECRET) secrets="$secrets$name " ;;
      setting:*) others="$others $name" ;;
    esac
  done <<ABOUT
$about
ABOUT
  for name in "$google" "$github" "$emails"; do
    case "$name" in *[!A-Za-z0-9._@,:/+-]*) die "a setting in $lock holds a character it may not. Leave out --restore-credentials, or correct it in the old dashboard";; esac
  done
  # What a flag, or the last install on this Mac, already says is not asked for again.
  if [ -n "$google" ] && [ -z "$GOOGLE_CLIENT_ID" ] && restore_wants google "Sign in with Google here too, with the client of the old dashboard ($google)?"; then
    GOOGLE_CLIENT_ID="$google"; case "$secrets" in *" GOOGLE_OAUTH_CLIENT_SECRET "*) RESTORE_TAKES="$RESTORE_TAKES GOOGLE_OAUTH_CLIENT_SECRET" ;; esac
    left "in the Google Cloud console, add the redirect address https://$DOMAIN/api/auth/google/callback to that client"
  fi
  if [ -n "$github" ] && [ -z "$GITHUB_CLIENT_ID" ] && restore_wants github "Sign in with GitHub here too, with the app of the old dashboard ($github)?"; then
    GITHUB_CLIENT_ID="$github"; case "$secrets" in *" GITHUB_OAUTH_CLIENT_SECRET "*) RESTORE_TAKES="$RESTORE_TAKES GITHUB_OAUTH_CLIENT_SECRET" ;; esac
    left "on GitHub, change the callback address of that app to https://$DOMAIN/api/auth/github/callback (GitHub keeps one address for each app)"
  fi
  if [ -n "$emails" ] && [ -z "$ALLOWED_EMAILS" ] && restore_wants emails "Let only these addresses sign up, as before: $emails?"; then ALLOWED_EMAILS="$emails"; fi
  [ -z "$others" ] || note "also in that file, and not used on a Mac:$others"
}
restored_secret() { # NAME → 0 when it was taken from the credentials file, as the person wished
  case " $RESTORE_TAKES " in *" $1 "*) ;; *) return 1 ;; esac
  printf '%s\n' "$RESTORE_PASS" | clone_node deploy/macmini/lib/credentials.mjs "$RESTORE_CREDENTIALS" "$1" \
    | as_root "$PHD_HOME/bin/phdctl" secret-set "$1" >/dev/null || die "could not store $1 from the credentials file"
  CHANGES=$((CHANGES + 1)); ok "stored $1 in the $SECRETS store, from the credentials file"
}
# The service user cannot look into your folders. On one disk a copy takes no time and no room (cp -c).
# >>> RULE: the folder is root's. In one that the service user may write, it could put a link in the copy's place.
hand_over() { # file
  local to="$RESTORE_DIR/${1##*/}"
  as_root cp -c "$1" "$to" 2>/dev/null || as_root sh -c 'umask 077; cat > "$1"' _ "$to" < "$1" || die "could not copy ${1##*/} (is there enough free space?)"
  as_root sh -c 'chown "$1" "$2" && chmod 640 "$2"' _ "root:$SERVICE_GROUP" "$to"
}
step_restore() {
  [ -n "$RESTORE_FROM" ] || return 0
  say "9b. Loading the backup"
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would stop the app, load ${RESTORE_FROM##*/} as $SERVICE_USER, and start the app"; return 0; fi
  local rc=0 out; out="$(mktemp "${TMPDIR:-/tmp}/phd-restore.XXXXXX")"
  RESTORE_DIR="$(as_root mktemp -d "$PHD_HOME/restore.XXXXXX")"
  as_root sh -c 'chown "$1" "$2" && chmod 750 "$2"' _ "root:$SERVICE_GROUP" "$RESTORE_DIR"
  hand_over "$RESTORE_FROM"; [ -z "$RESTORE_CREDENTIALS" ] || hand_over "$RESTORE_CREDENTIALS"
  set -- "$RESTORE_DIR/${RESTORE_FROM##*/}"
  [ -z "$RESTORE_CREDENTIALS" ] || set -- "$@" --credentials "$RESTORE_DIR/${RESTORE_CREDENTIALS##*/}" --passphrase-on-stdin
  if [ -n "$REPLACE_DATA" ]; then set -- "$@" --replace; elif [ -z "$YES" ] && tty_ok; then set -- "$@" --ask-on-terminal; fi
  APP_DOWN=1; act "stop the app while its data is replaced" launchd_bootout_wait "$LABEL_PREFIX.app"
  # Its last part, "What to do now", is shown at the very end (summary).
  printf '%s\n' "$RESTORE_PASS" | as_root /bin/bash "$PHD_HOME/bin/phd-start.sh" restore "$@" 2>&1 | tee "$out" | sed -l -e '/^What to do now:/,$d' -e 's/^/  /' || rc=$?
  RESTORE_PASS=""
  # 3: the new data is there and not whole, as when files still wait (scripts/backup-restore.mjs). >>> The app must not
  # start: what somebody uploads now would be put aside with the old files by the next run.
  if [ "$rc" = 3 ]; then APP_DOWN=""; rm -f "$out"; die "the dashboard stays stopped until the whole backup is here (the reason is above). Run the same command again"; fi
  act "start the app" launchd_bootstrap_retry "$LAUNCHD_DIR/$LABEL_PREFIX.app.plist"; APP_DOWN=""
  as_root rm -rf "$RESTORE_DIR"; RESTORE_DIR=""
  RESTORE_NEXT="$(sed -n '/^What to do now:/,$p' "$out" | sed -n -e 's/^  [0-9][0-9]*\. /  - /p' -e 's/^     /    /p')"; rm -f "$out"
  [ "$rc" = 0 ] || die "the backup was not loaded (the reason is above). The dashboard runs with what it had. Run the same command again when that is put right"
  CHANGES=$((CHANGES + 1)); ok "the backup is loaded"
}

# ── 2. runtimes: Node, cloudflared or Caddy — pinned and checksummed, root-owned ─────────────────────
VERSIONS="$HERE/versions.env"
ver() { read_kv "$VERSIONS" "$1"; }
PRIVATE_TMP=""
private_tmp() { # a root-only scratch folder for downloads and the tunnel's credentials file
  [ -n "$PRIVATE_TMP" ] && return 0
  PRIVATE_TMP="$(as_root mktemp -d "${TMPDIR:-/tmp}/phd-setup.XXXXXX")"; as_root chmod 700 "$PRIVATE_TMP"
}
# >>> RULE (the owner, 20 Dec 2026: "if any installed service version was upgraded to latest for mac
# deployment, do not downgrade it"): when runtime/<name> already points at a NEWER <name>-<version>
# whose binary is there (an update ran from a newer checkout, then this older one ran), it is kept and
# nothing is downloaded. versions.env is the least, not the most.
# >>> The kit's own copies only: a Node you installed elsewhere is not looked at (header of this file).
runtime_linked_version() { # name → the version runtime/<name> points at, or nothing
  local l; l="$(as_root readlink "$PHD_HOME/runtime/$1" 2>/dev/null || true)"
  case "$l" in "$1"-[0-9]*) printf '%s' "${l#"$1"-}" ;; esac
}
install_runtime() { # name version url sha256 check-binary(relative) strip
  local name="$1" version="$2" url="$3" sha="$4" bin="$5" dest="$PHD_HOME/runtime/$1-$2" link="$PHD_HOME/runtime/$1"
  local have; have="$(runtime_linked_version "$name")"
  if [ -n "$have" ] && version_gt "$have" "$version" && as_root test -x "$PHD_HOME/runtime/$name-$have/$bin"; then
    warn "runtime/$name is $name $have, newer than the $version in versions.env: kept (never downgraded). This checkout is older than the one that installed it; git pull, then run setup again"
    return 0
  fi
  if as_root test -x "$dest/$bin"; then note "$name $version is installed"
  elif [ -n "$DRY_RUN" ]; then note "[dry-run] would download $url, check SHA-256, unpack into $dest"
  else
    private_tmp
    local f; f="$PRIVATE_TMP/$(basename "$url")"
    as_root sh -c 'umask 022; exec "$@"' _ curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$f" "$url" || die "could not download $url"
    local got; got="$(as_root shasum -a 256 "$f" | awk '{print $1}')"
    [ "$got" = "$sha" ] || die "checksum mismatch for $url (expected $sha, got $got). Nothing was installed."
    as_root mkdir -p "$dest.partial"
    case "$url" in *.tar.xz) as_root tar -xJf "$f" -C "$dest.partial" --strip-components "$6" ;;
                   *) as_root tar -xzf "$f" -C "$dest.partial" --strip-components "$6" ;; esac
    as_root chown -R "root:$ROOT_GROUP" "$dest.partial"; as_root chmod -R go-w "$dest.partial"
    as_root mv "$dest.partial" "$dest"
    CHANGES=$((CHANGES + 1)); ok "installed $name $version (SHA-256 checked)"
  fi
  if [ "$(as_root readlink "$link" 2>/dev/null || true)" != "$1-$2" ]; then
    act "point runtime/$name at $1-$2" as_root ln -sfn "$1-$2" "$link"
  fi
}
step_runtimes() {
  say "2. Runtimes (pinned in deploy/macmini/versions.env)"
  ensure_dir "$PHD_HOME" root "$ROOT_GROUP" 755
  ensure_dir "$PHD_HOME/runtime" root "$ROOT_GROUP" 755
  install_runtime node "$(ver NODE_VERSION)" "$(ver NODE_URL)" "$(ver NODE_SHA256)" bin/node 1
  case "$PROXY" in
    tunnel) install_runtime cloudflared "$(ver CLOUDFLARED_VERSION)" "$(ver CLOUDFLARED_URL)" "$(ver CLOUDFLARED_SHA256)" cloudflared 0 ;;
    caddy)  install_runtime caddy "$(ver CADDY_VERSION)" "$(ver CADDY_URL)" "$(ver CADDY_SHA256)" caddy 0 ;;
    tailscale) note "Tailscale is yours to install and keep up to date (it updates itself); nothing to download here" ;;
  esac
}

# ── 3. service users ─────────────────────────────────────────────────────────────────────────────────
free_id() { # first id in 300..499 unused as a UID and as a GID
  local used id; used=" $(dscl . -list /Users UniqueID | awk '{print $2}' | tr '\n' ' ') $(dscl . -list /Groups PrimaryGroupID | awk '{print $2}' | tr '\n' ' ') "
  id=300; while [ "$id" -lt 500 ]; do case "$used" in *" $id "*) id=$((id + 1));; *) printf '%s' "$id"; return 0;; esac; done
  die "no free id between 300 and 499 for a service user"
}
ensure_user() { # name description
  local u="$1" desc="$2" id
  if dscl . -read "/Users/$u" UniqueID >/dev/null 2>&1; then
    dseditgroup -o checkmember -m "$u" admin >/dev/null 2>&1 && die "$u is an administrator — remove it from the admin group first"
    [ "$(dscl . -read "/Users/$u" UserShell 2>/dev/null | awk '{print $2}')" = /usr/bin/false ] \
      || act "set $u's shell to /usr/bin/false" as_root dscl . -create "/Users/$u" UserShell /usr/bin/false
    note "user $u exists"; return 0
  fi
  id="$(free_id)"
  act "create group $u (gid $id)" as_root sh -c 'dscl . -create "/Groups/$1" && dscl . -create "/Groups/$1" PrimaryGroupID "$2" && dscl . -create "/Groups/$1" RealName "$3" && dscl . -create "/Groups/$1" Password "*"' _ "$u" "$id" "$desc"
  act "create user $u (uid $id, no login, hidden)" as_root sh -c '
    dscl . -create "/Users/$1" &&
    dscl . -create "/Users/$1" UniqueID "$2" && dscl . -create "/Users/$1" PrimaryGroupID "$2" &&
    dscl . -create "/Users/$1" UserShell /usr/bin/false && dscl . -create "/Users/$1" NFSHomeDirectory /var/empty &&
    dscl . -create "/Users/$1" RealName "$3" && dscl . -create "/Users/$1" Password "*" &&
    dscl . -create "/Users/$1" IsHidden 1' _ "$u" "$id" "$desc"
}
step_users() {
  say "3. Service users (no password, no shell, not admins)"
  ensure_user "$SERVICE_USER" "PhD Engineer app"
  ensure_user "$PROXY_USER" "PhD Engineer tunnel and proxy"
  ensure_user "$BUILD_USER" "PhD Engineer build"
}

# ── 4. folders and helper scripts ────────────────────────────────────────────────────────────────────
# The root helpers (bin/, lib/) from this clone. Also used by the purge's final backup, after a plain
# uninstall removed them, so that backup runs exactly as `phdctl backup-now` always does.
install_helpers() {
  local f
  # shellcheck disable=SC2094  # reads deploy/macmini/…, writes /opt/phd/… — never the same file
  for f in "$HERE"/bin/*; do install_content "$PHD_HOME/bin/$(basename "$f")" root "$ROOT_GROUP" 755 < "$f" || true; done
  # shellcheck disable=SC2094
  for f in "$HERE"/lib/*.sh; do install_content "$PHD_HOME/lib/$(basename "$f")" root "$ROOT_GROUP" 644 < "$f" || true; done
}
# Data on an external disk that is there already must belong to the service user. While macOS ignores the owners of a disk, it
# writes a copy down under another name than its own. ensure_dir puts right the folder alone: the app then started, said that all
# works, and could open none of the old files (#card2005).
# >>> WHY it stops and only names the command: what lies there can be somebody's own.
# >>> WHY two levels: on a slow disk a look at every file takes minutes, and a copy that came too early is wrong from the top.
ours_already() { # folder
  local first; [ -z "$DRY_RUN" ] || return 0   # a dry run has not turned the owners on
  as_root test -d "$1" || return 0
  first="$( { as_root find -x "$1" -mindepth 1 -maxdepth 2 ! -user "$SERVICE_USER" 2>/dev/null || true; } | sed -n 1p)"
  [ -z "$first" ] || die "$first does not belong to the dashboard's user, so the dashboard could not open it. That is so for data that was copied before the owners of the disk were turned on. If all of $1 is data of the dashboard, run:  sudo chown -R $SERVICE_USER:$SERVICE_GROUP \"$1\"  and then this command again"
}

# >>> RULE: everything the app RUNS is root-owned and not writable by _phd (releases, runtime, bin,
# lib, etc). _phd writes only data/, backups/ and run/. A bug or a hostile request in the app cannot
# change the code that runs next time.
step_folders() {
  say "4. Folders under /opt/phd"
  local d
  for d in releases bin lib etc logs; do ensure_dir "$PHD_HOME/$d" root "$ROOT_GROUP" 755; done
  ensure_dir "$PHD_HOME/data" "$SERVICE_USER" "$SERVICE_GROUP" 700
  ensure_dir "$PHD_HOME/backups" "$SERVICE_USER" "$SERVICE_GROUP" 700
  local disk
  # >>> A here-document, not a pipe: the loop must run in THIS shell so the change counter adds up.
  while IFS= read -r disk; do
    [ -n "$disk" ] && [ "$disk" != mac ] || continue
    ensure_dir "$(disk_root "$disk")" root "$ROOT_GROUP" 755
    install_content "$(disk_root "$disk")/$DISK_MARKER" root "$ROOT_GROUP" 644 <<'MARK' || true
This disk holds data of The PhD Engineer dashboard.
Do not delete this file: the dashboard starts only when it sees it, so that it never starts
with an empty database while the disk is unplugged. deploy/macmini/README.md explains.
MARK
  done <<DISKLIST
$(printf '%s\n%s\n%s\n' "$DB_DISK" "$FILES_DISK" "$BACKUPS_DISK" | sort -u)
DISKLIST
  [ "$DB_DISK" = mac ] || { ours_already "$(db_dir)"; ours_already "$(pg_dir)"; ensure_dir "$(db_dir)" "$SERVICE_USER" "$SERVICE_GROUP" 700; }
  [ "$FILES_DISK" = mac ] || { ours_already "$(files_dir)"; ensure_dir "$(files_dir)" "$SERVICE_USER" "$SERVICE_GROUP" 700; }
  [ "$BACKUPS_DISK" = mac ] || ensure_dir "$(backups_dir)" "$SERVICE_USER" "$SERVICE_GROUP" 700
  ensure_dir "$PHD_HOME/run" "$SERVICE_USER" "$SERVICE_GROUP" 700
  ensure_dir "$PHD_HOME/proxy" "$PROXY_USER" "$PROXY_GROUP" 700
  ensure_dir "$PHD_HOME/build" "$BUILD_USER" "$BUILD_GROUP" 700
  [ "$PROXY" = tailscale ] || ensure_dir "$PHD_HOME/logs/$PROXY" "$PROXY_USER" "$PROXY_GROUP" 750
  # launchd creates StandardOutPath files as root before dropping to UserName (check on a Mac): pre-create
  # the ones written by jobs that run as a service user, so they can append.
  local logs="store-backup.log"; [ "$DB" != postgres ] || logs="$logs postgres.launchd.log"
  for d in $logs; do
    as_root test -f "$PHD_HOME/logs/$d" || act "create logs/$d" as_root sh -c ': >> "$1" && chown "$2" "$1" && chmod 640 "$1"' _ "$PHD_HOME/logs/$d" "$SERVICE_USER:$SERVICE_GROUP"
  done
  install_helpers
  # The ledger of programs (step 5 fills it with --db postgres; with SQLite the kit takes nothing from Homebrew).
  ledger_init
}

# ── 5. the database ──────────────────────────────────────────────────────────────────────────────────
PG_BIN=""; PG_CONFIG_CHANGED=""
brew_bin() { printf '%s/opt/homebrew/bin/brew' "$ROOT"; }   # Homebrew's one place on Apple silicon
as_service() { as_user "$SERVICE_USER" "$@"; }
step_database() {
  case "$DB" in
    sqlite) say "5. Database: SQLite, files: $OBJECTS"
            note "SQLite needs no server: the app creates $(db_dir)/phd-store.sqlite (mode 600) on first start" ;;
    postgres) say "5. Database: PostgreSQL (Homebrew), files: $OBJECTS"; step_postgres ;;
  esac
  case "$OBJECTS" in
    fs) note "files go to $(files_dir)" ;;
    gcs) note "files go to Google Cloud Storage bucket $GCS_BUCKET" ;;
    s3) note "files go to the S3 bucket $S3_BUCKET${S3_ENDPOINT:+ at $S3_ENDPOINT}${S3_REGION:+ in $S3_REGION} (keys asked for in step 7)" ;;
  esac
}

# ── the ledger: what the kit found, and what it installed ────────────────────────────────────────────
# >>> RULE (the owner, 20 Dec 2026: "in the clean process do not uninstall because it already there"):
# /opt/phd/etc/programs.env (root 644, non-secret) says, for each program the kit takes from Homebrew,
# whether it was FOUND on this Mac or INSTALLED by the kit. A line is written the first time and never
# changed afterwards, so a later run can never turn "found" into "installed". uninstall --purge-data reads
# it: anything found is never removed or changed.
#   HOMEBREW=found|installed  POSTGRES_FORMULA=postgresql@N  POSTGRES_FORMULA_STATE=found|installed
# A Mac set up before the ledger existed records what it has at its next run as "found": the safe side.
PROGRAMS_ENV="$PHD_HOME/etc/programs.env"
ledger_header() {
  cat <<'EOF'
# deploy/macmini/setup.sh — what this kit found on this Mac and what it installed (non-secret).
# Each line is written once and never changed. uninstall --purge-data never removes anything "found",
# and never removes Homebrew. Node, cloudflared and Caddy are not listed: they are the kit's own copies
# in /opt/phd/runtime, and a Node you installed yourself is never used, changed or removed.
EOF
}
ledger_init() { as_root test -f "$PROGRAMS_ENV" || ledger_header | install_content "$PROGRAMS_ENV" root "$ROOT_GROUP" 644 || true; }
ledger_get() { read_kv "$PROGRAMS_ENV" "$1"; }   # root 644 in a 755 folder: readable without sudo
ledger_set() { # KEY VALUE [KEY VALUE…] — each only when KEY has no value yet (the first value stays)
  local add=""
  while [ $# -ge 2 ]; do
    [ -n "$(ledger_get "$1")" ] || add="$add$1=$2
"
    shift 2
  done
  [ -n "$add" ] || return 0
  { if as_root test -f "$PROGRAMS_ENV"; then as_root cat "$PROGRAMS_ENV"; else ledger_header; fi
    printf '%s' "$add"; } | install_content "$PROGRAMS_ENV" root "$ROOT_GROUP" 644 || true
}

# >>> PostgreSQL (--db postgres). What runs, and why each choice (docs/designs/macmini.md §4.3 step 5):
#   Homebrew's postgresql@19 (or the major the cluster was made with: below), installed by YOU (Homebrew
#   refuses root), Homebrew itself from its own installer at the commit pinned in versions.env, checked by
#   SHA-256 before it runs. Only when this option is chosen.
#   A cluster of our own (initdb as _phd, superuser _phd), in /opt/phd/pgdata or on the database's disk.
#   No TCP at all (listen_addresses = ''), a socket in /opt/phd/run that only _phd may open, peer
#   authentication: the app is _phd, so there is no database password anywhere.
#   wal_sync_method = fsync_writethrough: on macOS a plain fsync leaves the commit in the drive's cache.
# >>> RESTRICTION (critic, macmini.md §1): the server runs Homebrew's binary from /opt/homebrew, which
# your admin account can change without a password. versions.env says why it is not copied into
# /opt/phd/runtime like Node; README "PostgreSQL" says what that means for you.
# >>> RULE (the owner, 20 Dec 2026: "do not downgrade it"): which PostgreSQL runs.
#   A cluster exists: the major in its PG_VERSION, on Homebrew's postgresql@<that major> (installed when
#   missing). A server of another major cannot open it, and moving it is pg_upgrade (README), which needs
#   both servers and a stop: the person's call, never a side effect of a re-run or an update.
#   No cluster yet: POSTGRES_MAJOR from versions.env, or a NEWER postgresql@N Homebrew already has.
#   The kit never runs `brew upgrade` (it would swap the server under a running cluster) and never
#   `brew uninstall`s anything here (only the purge does, by the ledger's rule).
PG_MAJOR=""; PG_FORMULA=""
pg_pick() { # sets PG_MAJOR and PG_FORMULA
  local pgd want d n; pgd="$(pg_dir)"; want="$(ver POSTGRES_MAJOR)"
  if as_root test -f "$pgd/PG_VERSION"; then
    PG_MAJOR="$(as_service head -n 1 "$pgd/PG_VERSION" 2>/dev/null || true)"
    if [ -z "$PG_MAJOR" ] && [ -n "$DRY_RUN" ]; then
      note "[dry-run] $SERVICE_USER cannot read the cluster in $pgd yet, so its version is not known. The setup keeps it on the PostgreSQL it was made with"
      PG_MAJOR="$want"; PG_FORMULA="postgresql@$want"; return 0
    fi
    case "$PG_MAJOR" in ''|*[!0-9]*) die "$pgd/PG_VERSION holds no PostgreSQL version that $SERVICE_USER can read";; esac
    PG_FORMULA="postgresql@$PG_MAJOR"
    if version_gt "$want" "$PG_MAJOR"; then
      note "the cluster in $pgd is PostgreSQL $PG_MAJOR: it keeps running on $PG_FORMULA (never downgraded or moved by a re-run). To move it to PostgreSQL $want, see README \"PostgreSQL\" (pg_upgrade)"
    elif version_gt "$PG_MAJOR" "$want"; then
      note "the cluster in $pgd is PostgreSQL $PG_MAJOR, newer than the $want in versions.env: kept on $PG_FORMULA"
    fi
    return 0
  fi
  PG_MAJOR="$want"; PG_FORMULA="$(ver POSTGRES_FORMULA)"
  # A newer major Homebrew already has (its opt/ link exists for every installed formula).
  for d in "$ROOT"/opt/homebrew/opt/postgresql@*; do
    n="${d##*/postgresql@}"; case "$n" in ''|*[!0-9]*) continue;; esac
    [ -x "$d/bin/postgres" ] && version_gt "$n" "$PG_MAJOR" || continue
    PG_MAJOR="$n"; PG_FORMULA="postgresql@$n"
  done
  [ "$PG_MAJOR" = "$want" ] || note "Homebrew already has $PG_FORMULA, newer than the postgresql@$want in versions.env: the new cluster uses it"
}
step_postgres() {
  local brew formula pgd v brew_state=found formula_state=found
  brew="$(brew_bin)"; pgd="$(pg_dir)"
  pg_pick; formula="$PG_FORMULA"
  note "PostgreSQL $PG_MAJOR ($formula)"
  if [ ! -x "$brew" ]; then
    brew_state=installed
    if [ -n "$DRY_RUN" ]; then note "[dry-run] would install Homebrew (its installer at commit $(ver HOMEBREW_INSTALL_COMMIT), SHA-256 checked)"
    else
      note "Homebrew is needed for PostgreSQL. Installing it with its own installer (it may ask for your password)."
      local f; f="$(mktemp "${TMPDIR:-/tmp}/phd-brew-install.XXXXXX")"
      fetch_verified "$(ver HOMEBREW_INSTALL_URL)" "$(ver HOMEBREW_INSTALL_SHA256)" "$f"
      # As YOU: Homebrew refuses to be installed or run by root. NONINTERACTIVE: no prompt (sudo asked already).
      NONINTERACTIVE=1 /bin/bash "$f" || { rm -f "$f"; die "Homebrew did not install (see above)"; }
      rm -f "$f"
      [ -x "$brew" ] || die "Homebrew is not at $brew after its installer ran"
      CHANGES=$((CHANGES + 1)); ok "installed Homebrew"
    fi
  else note "Homebrew is installed ($brew)"; fi
  # Recorded at once, before the next step can fail, so an install the kit made is never forgotten.
  # (A value already there stays: "installed" by an earlier run is not turned into "found" now.)
  ledger_set HOMEBREW "$brew_state"
  if [ -x "$brew" ] && "$brew" list --versions "$formula" >/dev/null 2>&1; then note "$formula is installed"
  else formula_state=installed; act "install $formula with Homebrew" "$brew" install "$formula"; fi
  # >>> The first formula and its state stay. If you later move the cluster to another major yourself,
  # the new formula is not in the ledger, so the purge leaves it alone: the safe side.
  ledger_set POSTGRES_FORMULA "$formula" POSTGRES_FORMULA_STATE "$formula_state"
  note "programs.env: Homebrew $(ledger_get HOMEBREW || true), $(ledger_get POSTGRES_FORMULA || true) $(ledger_get POSTGRES_FORMULA_STATE || true) (what was found is never removed)"
  PG_BIN="$("$brew" --prefix "$formula" 2>/dev/null || printf '%s/opt/homebrew/opt/%s' "$ROOT" "$formula")/bin"
  if [ -z "$DRY_RUN" ]; then
    v="$("$PG_BIN/postgres" --version 2>/dev/null | sed -n 's/.*PostgreSQL) \([0-9][0-9]*\)\..*/\1/p')"
    [ "$v" = "$PG_MAJOR" ] || die "$PG_BIN/postgres is not PostgreSQL $PG_MAJOR (it says: ${v:-nothing})"
  fi
  ensure_dir "$pgd" "$SERVICE_USER" "$SERVICE_GROUP" 700
  ensure_dir "$PHD_HOME/logs/postgres" "$SERVICE_USER" "$SERVICE_GROUP" 750
  if as_root test -f "$pgd/PG_VERSION"; then
    # pg_pick chose the server of the cluster's own major, so this server can open it.
    note "the cluster in $pgd exists (PostgreSQL $PG_MAJOR)"
  else
    # >>> peer: the system user IS the database user, so no password exists. host reject: no TCP login at all.
    act "create the PostgreSQL cluster in $pgd (as $SERVICE_USER: UTF-8, peer authentication, no TCP)" \
      as_service "$PG_BIN/initdb" -D "$pgd" -U "$SERVICE_USER" --auth-local=peer --auth-host=reject -E UTF8 --locale=C
  fi
  # Our settings in a file of their own, included from postgresql.conf: a re-run rewrites only this file,
  # and a change restarts the server (step 9).
  install_content "$pgd/phd-engineer.conf" "$SERVICE_USER" "$SERVICE_GROUP" 600 <<CONF && PG_CONFIG_CHANGED=1 || true
# Written by deploy/macmini/setup.sh; a re-run rewrites it. Included from postgresql.conf.
listen_addresses = ''
unix_socket_directories = '$PHD_HOME/run'
unix_socket_permissions = 0700
wal_sync_method = fsync_writethrough
logging_collector = on
log_directory = '$PHD_HOME/logs/postgres'
log_filename = 'postgres-%a.log'
log_truncate_on_rotation = on
log_rotation_age = 1d
CONF
  if ! as_service grep -qx "include = 'phd-engineer.conf'" "$pgd/postgresql.conf" 2>/dev/null; then
    act "include phd-engineer.conf from $pgd/postgresql.conf" as_service sh -c 'printf "\n# deploy/macmini/setup.sh\ninclude = '"'"'phd-engineer.conf'"'"'\n" >> "$1"' _ "$pgd/postgresql.conf"
    PG_CONFIG_CHANGED=1
  fi
}
# Once the server's job is loaded: wait for it, then make the database `phd` (UTF-8) if it is missing.
pg_ready_and_db() {
  local i up=""
  for i in $(seq 1 30); do as_service "$PG_BIN/pg_isready" -q -h "$PHD_HOME/run" -d postgres && { up=1; break; }; sleep 1; done
  [ -n "$up" ] || die "PostgreSQL did not start within 30 seconds — see: sudo /opt/phd/bin/phdctl logs postgres"
  ok "PostgreSQL answers on $PHD_HOME/run"
  out_has '^1$' as_service "$PG_BIN/psql" -h "$PHD_HOME/run" -d postgres -Atc "select 1 from pg_database where datname = 'phd'" \
    || act "create the database phd (UTF-8)" as_service "$PG_BIN/createdb" -h "$PHD_HOME/run" -E UTF8 phd
}

# ── 6. build a release (as _phdbuild) and smoke-test it (as _phd) ─────────────────────────────────────
# An install script may leave something running as the build user (a "postinstall" that forks).
# Nothing should run as _phdbuild between builds, so end whatever is left. (Critic fix.)
stop_build_user() { as_root pkill -KILL -u "$BUILD_USER" >/dev/null 2>&1 || true; }
as_build() { as_user "$BUILD_USER" "$@"; }
current_release() { as_root readlink "$PHD_HOME/current" 2>/dev/null | sed 's#^releases/##' || true; }
NEW_RELEASE=""
step_build() {
  say "6. Building the app"
  local sha short name; sha="$(git -C "$REPO" rev-parse HEAD)"; short="$(git -C "$REPO" rev-parse --short=7 HEAD)"
  local cur; cur="$(current_release)"
  # >>> RULE: a plain re-run never changes the release (it may follow a deliberate rollback); only the
  # first install, `update` and --rebuild build one.
  if [ -n "$cur" ] && [ -z "$REBUILD" ]; then
    if [ -z "$UPDATE_RELEASE" ]; then note "release $cur is live (bash deploy/macmini/setup.sh update deploys a newer commit)"; return 0; fi
    if [ "${cur##*-}" = "$short" ]; then note "release $cur is already commit $short — nothing to update"; return 0; fi
  fi
  [ -z "$(git -C "$APP" status --porcelain -- .)" ] || warn "uncommitted changes in $APP are NOT built (the release is the committed HEAD)"
  # Said before the minutes of the build, while there is time to stop. step_switch says what its copy holds.
  if [ -n "$cur" ] && stored_elsewhere; then warn "the new release opens the database whose address is stored. That one is not on this Mac, so this update makes no copy of it. Have a backup from where it runs before you go on (Ctrl-C stops here)"; fi
  name="$STAMP-$short"
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would build commit $short into $PHD_HOME/releases/$name"; NEW_RELEASE="$name"; return 0; fi
  local B="$PHD_HOME/build/$name" NODEBIN="$PHD_HOME/runtime/node/bin"
  # >>> WHY a separate build user: `npm ci` runs third-party install scripts. As _phdbuild they cannot
  # read your home folder, your keychain, the secrets or the data, and cannot write the releases.
  as_build mkdir -p "$B/src" "$B/home"
  # shellcheck disable=SC2086  # an empty APP_REL means the whole tree
  git -C "$REPO" archive --format=tar HEAD ${APP_REL:+"$APP_REL"} | as_build tar -x -C "$B/src" -f - \
    || die "could not export commit $short"
  note "npm ci + next build as $BUILD_USER with Node $("$NODEBIN/node" --version) (takes a few minutes)"
  as_build env -i PATH="$NODEBIN:/usr/bin:/bin" HOME="$B/home" npm_config_cache="$B/home/.npm" \
    PHD_MODE=local NEXT_TELEMETRY_DISABLED=1 /bin/sh -c 'cd "$1" && npm ci --no-audit --no-fund && npm run build' _ "$B/src/$APP_REL" \
    || { stop_build_user; die "the build failed — see the log above; nothing was switched"; }
  stop_build_user
  local S="$B/src/$APP_REL" A="$B/release" R="$PHD_HOME/releases/$name"
  as_root test -f "$S/.next/standalone/server.js" || die "the build has no .next/standalone/server.js (next.config.ts must keep output: \"standalone\")"
  # >>> RULE: the build user puts the release together, with its own rights (see as_user), and root unpacks what comes through
  #     the pipe. An install script may have left links: root would have copied a file that only root may read into a release
  #     that is open to all, or written to where a link points. No owner, set-user-ID bit, access list or flag comes along.
  printf 'commit=%s\nbuilt=%s\nnode=%s\n' "$sha" "$STAMP" "$("$NODEBIN/node" --version)" | as_build /bin/sh -c '
    set -e; S="$1"; A="$2"
    mkdir -p "$A/.next" "$A/server"
    cp -R "$S/.next/standalone/." "$A/"
    cp -R "$S/.next/static" "$A/.next/static"
    [ ! -d "$S/public" ] || cp -R "$S/public" "$A/public"
    cp "$S/server/bodyGuard.cjs" "$A/server/bodyGuard.cjs"
    # What loads a downloaded backup (bin/phd-start.sh restore). It runs from the sources, with the packages of this release.
    mkdir -p "$A/restore/src" "$A/restore/scripts" "$A/restore/test"
    cp -R "$S/src/lib" "$A/restore/src/lib"
    cp "$S/scripts/backup-check.mjs" "$S/scripts/backup-restore.mjs" "$A/restore/scripts/"
    cp "$S/test/resolve-ts.mjs" "$A/restore/test/"
    rm -f "$A/RELEASE"; cat > "$A/RELEASE"' _ "$S" "$A" || die "could not assemble the release"
  as_root mkdir "$R.partial"
  as_build tar -c -f - -C "$A" . \
    | as_root tar -x -f - -C "$R.partial" --no-same-owner --no-same-permissions --no-acls --no-xattrs --no-fflags --no-mac-metadata \
    || { as_root rm -rf "$R.partial"; die "could not copy the release (is there enough free space?)"; }
  as_root chown -R "root:$ROOT_GROUP" "$R.partial"; as_root chmod -R go-w,a+rX "$R.partial"
  as_root mv "$R.partial" "$R"
  as_root rm -rf "$B"
  CHANGES=$((CHANGES + 1)); ok "release $name assembled (root-owned, read-only to the app)"
  smoke_test "$name"
  NEW_RELEASE="$name"
}
# Start the new release on a spare loopback port with THROWAWAY secrets and an empty temporary store,
# check /api/health, stop it. Proves the build runs on this Mac before anything is switched.
# >>> The throwaway store is SQLite even with --db postgres: the test must not write into the live
# cluster, which on a first install does not run yet. The self-check (step 17) exercises PostgreSQL.
SMOKE_PID=""
smoke_test() { # release
  local R="$PHD_HOME/releases/$1" port=$((PORT + 1)) dir code v
  dir="$(sudo -n -u "$SERVICE_USER" mktemp -d "$PHD_HOME/run/smoke.XXXXXX")"
  # >>> The throwaway secrets go into the ENVIRONMENT of a subshell that holds nothing else — never argv.
  # Positional parameters carry what the subshell needs, because it unsets every variable first.
  set -- "$R" "$PHD_HOME/runtime/node/bin/node" "$SERVICE_USER" "$port" "$dir" "$DOMAIN" "$(command -v sudo)"
  (
    for v in $(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v" 2>/dev/null || true; done
    export PATH=/usr/bin:/bin HOME=/var/empty PHD_MODE=hosted PHD_PLATFORM=macmini HOSTNAME=127.0.0.1 PORT="$4" \
      PHD_PUBLIC_URL="https://$6" PHD_DB_BACKEND=sqlite PHD_OBJECTS_BACKEND=fs PHD_DATA_DIR="$5" PHD_DISK_DURABLE=1
    PHD_SECRET="$(new_key)"; PHD_SETUP_CODE="$(new_code)"; PHD_CRON_SECRET="$(new_key)"
    export PHD_SECRET PHD_SETUP_CODE PHD_CRON_SECRET
    exec "$7" -n -E -u "$3" -- /bin/sh -c 'cd "$1" && exec "$2" --require ./server/bodyGuard.cjs server.js' phd-smoke "$1" "$2"
  ) > "$LOG_DIR/smoke-$STAMP.log" 2>&1 &
  SMOKE_PID=$!
  code=""
  for _ in $(seq 1 60); do
    code="$(curl -s -m 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/health" || true)"
    [ "$code" = 200 ] && break; sleep 1
  done
  kill "$SMOKE_PID" 2>/dev/null || true; wait "$SMOKE_PID" 2>/dev/null || true; SMOKE_PID=""
  as_service rm -rf "$dir" || warn "could not delete $dir, the folder of the test"
  [ "$code" = 200 ] || { as_root rm -rf "$R"; die "the new release did not answer /api/health on a test port (see $LOG_DIR/smoke-$STAMP.log); it was removed"; }
  ok "smoke test: the new release answered /api/health on 127.0.0.1:$port"
}

# phdctl is the only door to the store (bin/phdctl). Before it is installed (a dry run), nothing exists.
# The installed copy when there is one; the clone's copy before the first install and after an uninstall
# removed bin/ (it is the same file, and it reads the same store).
phdctl_bin() { if as_root test -x "$PHD_HOME/bin/phdctl"; then printf '%s' "$PHD_HOME/bin/phdctl"; else printf '%s' "$HERE/bin/phdctl"; fi; }
has_secret() { as_root /bin/bash "$(phdctl_bin)" secret-has "$1" 2>/dev/null; }

# ── 7. settings and secrets ──────────────────────────────────────────────────────────────────────────
# ADC comes from a trusted local file. Only its path is entered in the wizard.
check_google_config() {
  local src="$1" keys k
  case "$(/usr/bin/plutil -extract type raw -o - "$src" 2>/dev/null || true)" in
    external_account) keys="audience token_url subject_token_type credential_source" ;;
    service_account) keys="client_email private_key project_id" ;;
    *) die "use a trusted Google workload identity configuration or service account JSON file" ;;
  esac
  for k in $keys; do
    /usr/bin/plutil -extract "$k" raw -o - "$src" >/dev/null 2>&1 || die "Google credentials are missing $k"
  done
}
install_google_config() {
  local dest="$PHD_HOME/etc/gcs-adc.json"
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would use private Google credentials at $dest"; return; fi
  [ ! -L "$dest" ] || die "refusing a link at $dest"
  if [ -n "$GCS_CREDENTIALS" ]; then
    # The admin opens the source. Only the destination in the root-owned folder needs sudo.
    if install_content "$dest" root "$SERVICE_GROUP" 640 < "$GCS_CREDENTIALS"; then APP_CONFIG_CHANGED=1; fi
  fi
  [ -s "$dest" ] && [ "$(file_meta "$dest")" = "root:$SERVICE_GROUP:640" ] || die "Google credentials must be root:$SERVICE_GROUP mode 640 at $dest"
}
step_config() {
  say "7. Settings and secrets ($SECRETS store)"
  local before="$CHANGES"
  # shellcheck disable=SC2034  # read by render() through their names
  local EXTRA_ENV="# (no extra settings)" PHD_SECRET_STORE="$SECRETS" PHD_PUBLIC_URL="https://$DOMAIN" PHD_DB_BACKEND="$DB" \
        PHD_OBJECTS_BACKEND="$OBJECTS" PHD_CLIENT_IP_HEADER="$CLIENT_IP_HEADER" PHD_ALLOWED_EMAILS="$ALLOWED_EMAILS" \
        GOOGLE_OAUTH_CLIENT_ID="$GOOGLE_CLIENT_ID" GITHUB_OAUTH_CLIENT_ID="$GITHUB_CLIENT_ID"
  if [ "$OBJECTS" = gcs ]; then
    install_google_config
    EXTRA_ENV="PHD_GCS_BUCKET=$GCS_BUCKET"
  elif [ "$OBJECTS" = s3 ]; then
    EXTRA_ENV="PHD_S3_BUCKET=$S3_BUCKET"
    [ -z "$S3_ENDPOINT" ] || EXTRA_ENV="$EXTRA_ENV
PHD_S3_ENDPOINT=$S3_ENDPOINT"
    [ -z "$S3_REGION" ] || EXTRA_ENV="$EXTRA_ENV
PHD_S3_REGION=$S3_REGION"
  fi
  # Where the data lives (step 1b). On this Mac nothing extra is written: the app's defaults are
  # /opt/phd/data/phd-store.sqlite and /opt/phd/data/objects. PHD_DISK_* are read by the wrapper only.
  [ "$DB_DISK" = mac ] || [ "$DB" != sqlite ] || EXTRA_ENV="$EXTRA_ENV
PHD_SQLITE_FILE=$(db_dir)/phd-store.sqlite"
  # PostgreSQL: the schema (passed to the app); Homebrew's binaries and the cluster (read by the server's
  # job and the nightly backup only). The address is a secret (below), never here.
  [ "$DB" != postgres ] || EXTRA_ENV="$EXTRA_ENV
PHD_PG_SCHEMA=phd
PHD_PG_BIN=$PG_BIN
PHD_PG_DATA=$(pg_dir)"
  [ "$FILES_DISK" = mac ] || EXTRA_ENV="$EXTRA_ENV
PHD_OBJECTS_DIR=$(files_dir)"
  EXTRA_ENV="$EXTRA_ENV
PHD_DISK_DB=$([ "$DB_DISK" = mac ] || printf '%s' "$DB_DISK")
PHD_DISK_FILES=$([ "$FILES_DISK" = mac ] || printf '%s' "$FILES_DISK")
PHD_DISK_BACKUPS=$([ "$BACKUPS_DISK" = mac ] || printf '%s' "$BACKUPS_DISK")"
  # shellcheck disable=SC2034  # read by render()
  local PHD_BACKUP_DIR
  # shellcheck disable=SC2034  # render reads this template variable by name
  PHD_BACKUP_DIR="$(backups_dir)"
  case "$EXTRA_ENV" in *[\<\>\&\"\'\\]*) die "a setting holds a character a config file may not";; esac
  local tmp line; tmp="$(mktemp "${TMPDIR:-/tmp}/phd-config.XXXXXX")"
  # EXTRA_ENV holds newlines, which render() rejects by design: it is put in first, from checked flags.
  { while IFS= read -r line || [ -n "$line" ]; do
      if [ "$line" = "@@EXTRA_ENV@@" ]; then printf '%s\n' "$EXTRA_ENV"; else printf '%s\n' "$line"; fi
    done < "$HERE/etc/phd.env.in"; } > "$tmp.tpl"
  render "$tmp.tpl" PHD_SECRET_STORE PHD_PUBLIC_URL PORT PHD_DB_BACKEND PHD_OBJECTS_BACKEND PHD_HOME PHD_BACKUP_DIR PHD_CLIENT_IP_HEADER \
    PHD_ALLOWED_EMAILS GOOGLE_OAUTH_CLIENT_ID GITHUB_OAUTH_CLIENT_ID > "$tmp"
  rm -f "$tmp.tpl"
  if install_content "$PHD_HOME/etc/phd.env" root "$ROOT_GROUP" 644 < "$tmp"; then APP_CONFIG_CHANGED=1; fi
  rm -f "$tmp"

  local s missing=""
  for s in PHD_SECRET PHD_SETUP_CODE PHD_CRON_SECRET; do has_secret "$s" || missing="$missing $s"; done
  if [ -n "$missing" ]; then act "generate the missing secrets ($missing ) on this Mac — never rotated once made" as_root "$PHD_HOME/bin/phdctl" secret-init
  else note "PHD_SECRET, PHD_SETUP_CODE and PHD_CRON_SECRET exist (never rotated: rotating PHD_SECRET signs everyone out)"; fi
  [ -z "$GOOGLE_CLIENT_ID" ] || has_secret GOOGLE_OAUTH_CLIENT_SECRET || restored_secret GOOGLE_OAUTH_CLIENT_SECRET \
    || secret_from_tty GOOGLE_OAUTH_CLIENT_SECRET "Google OAuth client secret for $GOOGLE_CLIENT_ID"
  [ -z "$GITHUB_CLIENT_ID" ] || has_secret GITHUB_OAUTH_CLIENT_SECRET || restored_secret GITHUB_OAUTH_CLIENT_SECRET \
    || secret_from_tty GITHUB_OAUTH_CLIENT_SECRET "GitHub OAuth client secret for $GITHUB_CLIENT_ID"
  if [ "$DB" = postgres ] && ! has_secret PHD_DATABASE_URL; then
    # >>> No password in it: the socket, and the service user's own name (peer authentication). It is
    # kept in the store anyway, so a database elsewhere, with a password, can replace it with
    # `phdctl secret-set PHD_DATABASE_URL` and no file changes.
    if [ -n "$DRY_RUN" ]; then note "[dry-run] would store PHD_DATABASE_URL (the socket in $PHD_HOME/run, no password)"
    else
      printf 'postgresql://%s@/phd?host=%s\n' "$SERVICE_USER" "$PHD_HOME/run" | as_root "$PHD_HOME/bin/phdctl" secret-set PHD_DATABASE_URL >/dev/null \
        || die "could not store PHD_DATABASE_URL"
      CHANGES=$((CHANGES + 1)); ok "stored PHD_DATABASE_URL in the $SECRETS store (the socket, no password)"
    fi
  fi
  if [ "$OBJECTS" = s3 ]; then
    # The names the S3 driver reads (src/lib/store/s3Objects.ts), the same as every AWS tool.
    has_secret AWS_ACCESS_KEY_ID || secret_from_tty AWS_ACCESS_KEY_ID "S3 access key id for bucket $S3_BUCKET"
    has_secret AWS_SECRET_ACCESS_KEY || secret_from_tty AWS_SECRET_ACCESS_KEY "S3 secret access key"
  fi
  install_content "$INSTALL_ENV" root "$ROOT_GROUP" 644 <<EOF || true
# deploy/macmini/setup.sh — the flags of the last run (non-secret). Re-runs and 'update' reuse them.
DOMAIN=$DOMAIN
PROXY=$PROXY
DB=$DB
OBJECTS=$OBJECTS
PORT=$PORT
SECRETS=$SECRETS
ALLOWED_EMAILS=$ALLOWED_EMAILS
GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID
GITHUB_CLIENT_ID=$GITHUB_CLIENT_ID
ACME_EMAIL=$ACME_EMAIL
GCS_BUCKET=$GCS_BUCKET
S3_ENDPOINT=$S3_ENDPOINT
S3_BUCKET=$S3_BUCKET
S3_REGION=$S3_REGION
TAILSCALE_CLI=$TAILSCALE_CLI
DB_DISK=$DB_DISK
FILES_DISK=$FILES_DISK
BACKUPS_DISK=$BACKUPS_DISK
TUNNEL_NAME=$TUNNEL_NAME
NO_POWER=$NO_POWER
NO_FIREWALL=$NO_FIREWALL
NO_UPDATES=$NO_UPDATES
NO_SSH=$NO_SSH
EOF
  [ "$CHANGES" = "$before" ] || APP_CONFIG_CHANGED=1
}

# ── 8. the public address ────────────────────────────────────────────────────────────────────────────
CFD() { as_root "$PHD_HOME/runtime/cloudflared/cloudflared" "$@"; }
step_public() {
  local before="$CHANGES"
  case "$PROXY" in
    tailscale) say "8. Address: https://$DOMAIN on your Tailscale network (Tailscale Serve)"; tailscale_serve; return 0 ;;
    tunnel) say "8. Public address: https://$DOMAIN via Cloudflare Tunnel" ;;
    caddy) say "8. Public address: https://$DOMAIN via Caddy" ;;
  esac
  local tmp; tmp="$(mktemp "${TMPDIR:-/tmp}/phd-config.XXXXXX")"
  if [ "$PROXY" = tunnel ]; then
    # shellcheck disable=SC2034  # read by render()
    local PHD_DOMAIN="$DOMAIN"
    render "$HERE/etc/cloudflared.yml.in" PHD_DOMAIN PORT > "$tmp"
    install_content "$PHD_HOME/etc/cloudflared.yml" root "$ROOT_GROUP" 644 < "$tmp" && PROXY_CONFIG_CHANGED=1 || true
    rm -f "$tmp"
    tunnel_credentials
    [ "$CHANGES" = "$before" ] || PROXY_CONFIG_CHANGED=1
  else
    # shellcheck disable=SC2034  # read by render()
    local PHD_DOMAIN="$DOMAIN" ACME_EMAIL_LINE="email $ACME_EMAIL"
    render "$HERE/etc/Caddyfile.in" PHD_DOMAIN PORT ACME_EMAIL_LINE PHD_HOME > "$tmp"
    install_content "$PHD_HOME/etc/Caddyfile" root "$ROOT_GROUP" 644 < "$tmp" && PROXY_CONFIG_CHANGED=1 || true
    rm -f "$tmp"
    if [ -z "$DRY_RUN" ]; then
      as_root sudo -n -u "$PROXY_USER" env HOME="$PHD_HOME/proxy" XDG_DATA_HOME="$PHD_HOME/proxy/data" XDG_CONFIG_HOME="$PHD_HOME/proxy/config" \
        "$PHD_HOME/runtime/caddy/caddy" validate --config "$PHD_HOME/etc/Caddyfile" --adapter caddyfile >/dev/null 2>&1 \
        || die "Caddy rejected $PHD_HOME/etc/Caddyfile"
      ok "Caddy accepts $PHD_HOME/etc/Caddyfile"
    fi
    left "on your router: forward TCP 80 and 443 (and UDP 443) to this Mac ($(ipconfig getifaddr en0 2>/dev/null || echo 'its LAN address')), and reserve that address for it (DHCP reservation)"
    left "at your DNS provider: an A record (and AAAA if you have IPv6) for $DOMAIN pointing at your router's public address; if that address changes, use your provider's dynamic DNS"
    left "if your provider uses CGNAT (the router's WAN address is 100.64.x.x–100.127.x.x), ports cannot be forwarded: use the default --proxy tunnel"
  fi
}
# >>> Tailscale keeps the serve setting itself and brings it back after a restart: nothing of ours runs
# for it. Read at tailscale.com on 19 Dec 2026: `tailscale serve --bg --https=443 <target>` (only
# http://127.0.0.1 targets are proxied), `--yes` skips prompts, `tailscale serve status --json`,
# `tailscale serve --https=443 off`; Serve needs HTTPS certificates turned on for the tailnet.
tailscale_serve() {
  local want="http://127.0.0.1:$PORT" st
  st="$(TS serve status --json 2>/dev/null || true)"
  if grep -q "\"$want\"" <<<"$st" || grep -q "\"$want/\"" <<<"$st"; then
    note "Tailscale already serves $want at https://$DOMAIN"
  else
    act "serve $want at https://$DOMAIN with Tailscale (your network only)" TS serve --bg --yes --https=443 "$want"
  fi
  note "nobody outside your Tailscale network can open it; Tailscale Funnel would make it public, and this script never turns that on"
  left "on each phone or laptop that should reach it: install Tailscale and sign in to the same network, then open https://$DOMAIN"
  left "if Tailscale is the Standalone or App Store app, it starts only once someone logs in to this Mac: turn on automatic login (System Settings → Users & Groups), or use the open-source tailscaled, which starts at boot (README \"Tailscale\")"
}
tunnel_credentials() {
  local CERT_DIR="$PHD_HOME/etc/cloudflared" CERT="$PHD_HOME/etc/cloudflared/cert.pem"
  if has_secret CLOUDFLARE_TUNNEL_TOKEN; then note "the tunnel token is in the $SECRETS store"; return 0; fi
  if [ -n "$TUNNEL_TOKEN_STDIN" ]; then
    note "Tunnel created in the Cloudflare dashboard: its public hostname must be $DOMAIN → http://127.0.0.1:$PORT"
    secret_from_tty CLOUDFLARE_TUNNEL_TOKEN "Paste the tunnel token (Zero Trust → Networks → Tunnels → your tunnel → install command)"
    return 0
  fi
  if [ -n "$DRY_RUN" ]; then
    note "[dry-run] would: cloudflared tunnel login (browser), create tunnel $TUNNEL_NAME, route $DOMAIN to it, store its token"; return 0
  fi
  ensure_dir "$CERT_DIR" root "$ROOT_GROUP" 700
  if ! as_root test -f "$CERT"; then
    say "   Person step: sign in to Cloudflare"
    note "A browser window opens (or a link is printed — open it on any device). Sign in and choose the zone"
    note "that holds $DOMAIN. The domain must already use Cloudflare's name servers."
    [ -n "$YES" ] || { printf '  Press Enter to continue… ' > /dev/tty; read -r _ < /dev/tty || true; }
    # As YOU (not root): cloudflared opens your browser and writes ~/.cloudflared/cert.pem.
    local f="$ADMIN_HOME/.cloudflared/cert.pem"
    [ -f "$f" ] || "$PHD_HOME/runtime/cloudflared/cloudflared" tunnel login || die "Cloudflare sign-in did not finish"
    [ -f "$f" ] || die "cloudflared did not write $f"
    # The login certificate can create and delete tunnels in your zone: move it to a root-only place.
    as_root install -m 600 -o root -g "$ROOT_GROUP" "$f" "$CERT" && rm -f "$f"
    CHANGES=$((CHANGES + 1)); ok "Cloudflare login certificate moved to $CERT (root, 0600)"
  fi
  if ! CFD tunnel --origincert "$CERT" info "$TUNNEL_NAME" >/dev/null 2>&1; then
    private_tmp
    # The credentials file is the tunnel's secret in another form; it lives in a root-only temp folder and
    # is deleted right after — the Mac keeps only the token, in the store.
    CFD tunnel --origincert "$CERT" create --credentials-file "$PRIVATE_TMP/tunnel.json" "$TUNNEL_NAME" >/dev/null \
      || die "could not create tunnel $TUNNEL_NAME"
    as_root rm -f "$PRIVATE_TMP/tunnel.json"
    CHANGES=$((CHANGES + 1)); ok "created tunnel $TUNNEL_NAME"
  else note "tunnel $TUNNEL_NAME exists"; fi
  local ow=""; [ -z "$OVERWRITE_DNS" ] || ow="--overwrite-dns"
  # shellcheck disable=SC2086
  CFD tunnel --origincert "$CERT" route dns $ow "$TUNNEL_NAME" "$DOMAIN" >/dev/null 2>&1 \
    || die "could not point $DOMAIN at the tunnel. If $DOMAIN already has a DNS record, remove it in the Cloudflare dashboard or re-run with --overwrite-dns"
  ok "$DOMAIN → tunnel $TUNNEL_NAME (DNS record in Cloudflare)"
  # Token: root process → pipe → root process. setup.sh never holds it.
  CFD tunnel --origincert "$CERT" token "$TUNNEL_NAME" | as_root "$PHD_HOME/bin/phdctl" secret-set CLOUDFLARE_TUNNEL_TOKEN >/dev/null \
    || die "could not store the tunnel token"
  CHANGES=$((CHANGES + 1)); ok "stored the tunnel token in the $SECRETS store"
  if [ -n "$FORGET_CF_LOGIN" ]; then act "delete the Cloudflare login certificate" as_root rm -f "$CERT"
  else note "kept $CERT (root, 0600) for uninstall and DNS changes; --forget-cloudflare-login deletes it"; fi
}

# ── 9. launchd ───────────────────────────────────────────────────────────────────────────────────────
APP_CONFIG_CHANGED=""; PROXY_CONFIG_CHANGED=""; APP_RESTARTED=""
plist() { # name → 0 if written/changed
  local tmp rc=1; tmp="$(mktemp "${TMPDIR:-/tmp}/phd-config.XXXXXX")"
  # shellcheck disable=SC2034  # read by render()
  local DB_FILE OBJECTS_PATH BACKUP_PATH PG_BIN="$PG_BIN" DB="$DB"
  # shellcheck disable=SC2034  # render reads these template variables by name
  DB_FILE="$(db_dir)/phd-store.sqlite" OBJECTS_PATH="$(files_dir)" BACKUP_PATH="$(backups_dir)"
  render "$HERE/launchd/$LABEL_PREFIX.$1.plist.in" PHD_HOME SERVICE_USER SERVICE_GROUP PROXY_USER PROXY_GROUP DB_FILE OBJECTS_PATH BACKUP_PATH PG_BIN DB > "$tmp"
  if [ "${PHD_MACMINI_TEST:-}" = 1 ] || command -v plutil >/dev/null 2>&1; then plutil -lint "$tmp" >/dev/null || die "launchd/$1.plist is not a valid plist"; fi
  install_content "$LAUNCHD_DIR/$LABEL_PREFIX.$1.plist" root "$ROOT_GROUP" 644 < "$tmp" && rc=0
  rm -f "$tmp"; return $rc
}
step_launchd() {
  say "9. Background services (launchd)"
  local c t; t="$(mktemp "${TMPDIR:-/tmp}/phd-config.XXXXXX")"
  render "$HERE/etc/newsyslog-phd.conf.in" PHD_HOME SERVICE_USER > "$t"
  install_content "$NEWSYSLOG_DIR/phd.conf" root "$ROOT_GROUP" 644 < "$t" || true; rm -f "$t"
  local loaded=""
  # The database server first: the app's first request needs it, and the database `phd` must exist.
  if [ "$DB" = postgres ]; then
    label_loaded "$LABEL_PREFIX.postgres" && loaded=1
    c=0; plist postgres && c=1; launchd_apply "$LABEL_PREFIX.postgres" "$c"
    if [ -n "$loaded" ] && [ "$c" = 0 ] && [ -n "$PG_CONFIG_CHANGED" ]; then
      act "restart PostgreSQL (its settings changed)" as_root launchctl kickstart -k "system/$LABEL_PREFIX.postgres"
    fi
    [ -n "$DRY_RUN" ] || pg_ready_and_db
    loaded=""
  fi
  label_loaded "$LABEL_PREFIX.app" && loaded=1
  c=0; plist app && c=1; launchd_apply "$LABEL_PREFIX.app" "$c"
  # Settings or secrets changed, plist did not, and the switch did not already restart it: restart.
  if [ -n "$loaded" ] && [ "$c" = 0 ] && [ -n "$APP_CONFIG_CHANGED" ] && [ -z "$APP_RESTARTED" ]; then
    act "restart the app (its settings changed)" as_root launchctl kickstart -k "system/$LABEL_PREFIX.app"
  fi
  # Only the chosen proxy's job exists; a switch removes the other. Tailscale runs itself, so with it
  # neither job is ours.
  local p
  for p in tunnel caddy; do [ "$p" = "$PROXY" ] || launchd_remove "$LABEL_PREFIX.$p"; done
  if [ "$PROXY" != tailscale ]; then
    loaded=""; label_loaded "$LABEL_PREFIX.$PROXY" && loaded=1
    c=0; plist "$PROXY" && c=1; launchd_apply "$LABEL_PREFIX.$PROXY" "$c"
    if [ -n "$loaded" ] && [ "$c" = 0 ] && [ -n "$PROXY_CONFIG_CHANGED" ]; then
      act "restart the $PROXY (its settings changed)" as_root launchctl kickstart -k "system/$LABEL_PREFIX.$PROXY"
    fi
  fi
  c=0; plist housekeeping && c=1; launchd_apply "$LABEL_PREFIX.housekeeping" "$c"
  c=0; plist drive-backup && c=1; launchd_apply "$LABEL_PREFIX.drive-backup" "$c"
  # The page takes the age of this folder for the age of the job (copiesCheck in src/lib/cloudStatus.ts). A setup that was finished
  # days after it began warned about nights that had no job yet (#card1918). rmdir takes an empty folder only, never a copy.
  if [ -z "$DRY_RUN" ] && ! label_loaded "$LABEL_PREFIX.store-backup" && as_root rmdir "$(backups_dir)" 2>/dev/null; then
    ensure_dir "$(backups_dir)" "$SERVICE_USER" "$SERVICE_GROUP" 700
  fi
  c=0; plist store-backup && c=1; launchd_apply "$LABEL_PREFIX.store-backup" "$c"
}

# ── 10. switch to the new release (first install, or update with automatic rollback) ─────────────────
HEALTH_WAIT="${PHD_MACMINI_HEALTH_WAIT:-90}"   # seconds; the test harness shortens it
health_ok() { # seconds
  local _; for _ in $(seq 1 "$1"); do
    [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)" = 200 ] && return 0; sleep 1
  done; return 1
}
set_link() { as_root ln -sfn "releases/$2" "$PHD_HOME/$1"; }   # ln -sfn is available on macOS
step_switch() {
  local cur; cur="$(current_release)"
  [ -n "$NEW_RELEASE" ] || { [ -n "$cur" ] || [ -n "$DRY_RUN" ] || die "no release is installed"; return 0; }
  say "10. Switching to release $NEW_RELEASE"
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would back up the store, point current at $NEW_RELEASE, restart, roll back on failure"; return 0; fi
  if [ -z "$cur" ]; then set_link current "$NEW_RELEASE"; CHANGES=$((CHANGES + 1)); ok "current → $NEW_RELEASE"; return 0; fi
  # >>> RULE: a store backup right before the switch — a release that migrates the schema can only be
  # rolled back together with its data (README "Roll back").
  local out bk undo
  out="$(as_root "$PHD_HOME/bin/phdctl" backup-now 2>&1)" || {
    printf '%s\n' "$out"
    # This Mac's own PostgreSQL is copied also where the app does not use it (phdctl backup-now), and there somebody may have stopped it.
    [ "$DB" != postgres ] || own_database_is_unused || label_loaded "$LABEL_PREFIX.postgres" \
      || note "this Mac's own PostgreSQL does not run, and this copy needs it. Before you run the update again, start it:  sudo $PHD_HOME/bin/phdctl start"
    die "the pre-update backup failed; nothing was switched"
  }
  printf '%s\n' "$out"
  # The folder that it has just finished, by its own last line. The newest one can be a copy of long ago.
  bk="$(printf '%s\n' "$out" | sed -n 's/^backup ok: //p' | tail -n 1)"
  if stored_elsewhere; then
    warn "the new release opens a database that is not on this Mac, so no copy of that one was made${bk:+. What was copied is in $bk}"
    undo="restore the database from a backup that was made where it runs"
  else note "pre-update backup: $bk"; undo="load the pre-update backup: sudo $PHD_HOME/bin/phdctl restore ${bk##*/}"; fi
  local oldprev; oldprev="$(as_root readlink "$PHD_HOME/previous" 2>/dev/null | sed 's#^releases/##' || true)"
  set_link previous "$cur"; set_link current "$NEW_RELEASE"
  as_root launchctl kickstart -k "system/$LABEL_PREFIX.app" >/dev/null 2>&1 || true
  APP_RESTARTED=1
  if health_ok "$HEALTH_WAIT"; then CHANGES=$((CHANGES + 1)); ok "release $NEW_RELEASE is live (previous: $cur)"; prune_releases; return 0; fi
  warn "the new release did not become healthy — rolling back to $cur"
  set_link current "$cur"
  if [ -n "$oldprev" ]; then set_link previous "$oldprev"; else as_root rm -f "$PHD_HOME/previous"; fi
  as_root launchctl kickstart -k "system/$LABEL_PREFIX.app" >/dev/null 2>&1 || true
  # (Critic fix: say WHICH backup holds the data from before the update, in case the failed release
  # already changed the store's schema — README "Load a nightly copy".)
  health_ok "$HEALTH_WAIT" && die "rolled back to $cur (healthy). The failed release $NEW_RELEASE is kept for inspection; logs: sudo /opt/phd/bin/phdctl logs app. If it changed the store, $undo"
  die "rolled back to $cur but it is not healthy either — see sudo /opt/phd/bin/phdctl logs app. If $NEW_RELEASE changed the store, $undo"
}
prune_releases() { # keep current, previous and the newest other one
  local keep1 keep2 n=0 r; keep1="$(current_release)"; keep2="$(as_root readlink "$PHD_HOME/previous" 2>/dev/null | sed 's#^releases/##' || true)"
  for r in $(as_root ls -1 "$PHD_HOME/releases" | sort -r); do
    case "$r" in "$keep1"|"$keep2"|*.partial) continue;; esac
    n=$((n + 1)); [ "$n" -le 1 ] && continue
    act "remove old release $r" as_root rm -rf "$PHD_HOME/releases/$r"
  done
}

# ── 11. this Mac: power, firewall, SSH, updates, FileVault, Time Machine ─────────────────────────────
pm_get() { pmset -g | awk -v k="$1" '$1==k{print $2; exit}'; }
step_power() {
  [ -z "$NO_POWER" ] || { note "power settings left as they are (--no-power)"; return 0; }
  say "11. Power: never sleep, restart after a power failure"
  as_root test -f "$PHD_HOME/etc/power-before.txt" || { [ -n "$DRY_RUN" ] || pmset -g | as_root sh -c 'cat > "$1"' _ "$PHD_HOME/etc/power-before.txt"; }
  local pair k v
  for pair in sleep=0 disksleep=0 powernap=0 womp=1 autorestart=1 tcpkeepalive=1; do
    k="${pair%=*}"; v="${pair#*=}"
    [ "$(pm_get "$k")" = "$v" ] || act "pmset $k $v" as_root pmset -a "$k" "$v"
  done
  out_has ': on' as_root systemsetup -getrestartfreeze || act "restart automatically if the system freezes" as_root systemsetup -setrestartfreeze on
  note "the display may still sleep; that does not affect the server"
}
step_firewall() {
  [ -z "$NO_FIREWALL" ] || { note "firewall left as it is (--no-firewall)"; return 0; }
  say "12. Firewall"
  local fw=socketfilterfw
  out_has 'enabled' as_root "$fw" --getglobalstate || act "turn the application firewall on" as_root "$fw" --setglobalstate on
  { out_has 'is on' as_root "$fw" --getstealthmode || out_has 'enabled' as_root "$fw" --getstealthmode; } || act "turn stealth mode on" as_root "$fw" --setstealthmode on
  if [ "$PROXY" = caddy ]; then
    # The firewall allows a binary by its real path (the versioned folder, not the runtime/caddy link).
    local cb; cb="$(as_root sh -c 'cd "$1" && pwd -P' _ "$PHD_HOME/runtime/caddy" 2>/dev/null || printf '%s' "$PHD_HOME/runtime/caddy")/caddy"
    out_has "$cb" as_root "$fw" --listapps || act "allow Caddy through the firewall" as_root sh -c '"$1" --add "$2" && "$1" --unblockapp "$2"' _ "$fw" "$cb"
  elif [ "$PROXY" = tunnel ]; then note "the tunnel needs no incoming connections: nothing is allowed in"
  else note "Tailscale manages its own connections; nothing else is allowed in"; fi
}
# ── 13. remote control of this Mac: Remote Login (SSH) and Screen Sharing, over Tailscale only ────────
# >>> RULE (the owner's ask of 19 Dec 2026, "full control … even from a mobile or another macbook"):
# both are left as they are unless asked for, turning either on needs Tailscale, and nothing here opens a
# port on the router or puts the Mac on the public internet. On the home network they answer other
# devices there too, as on any Mac with them on; Tailscale is how you reach them from outside.
# >>> Read at support.apple.com on 19 Dec 2026:
#   "Use the systemsetup command-line utility on macOS Catalina 10.15" (101653): -setremotelogin needs
#     Full Disk Access for the parent process (here: Terminal). Without it macOS refuses, and this step
#     says so and opens System Settings instead of pretending.
#   "Enable remote management for Remote Desktop" (apd8b1c65bd): "In macOS 12.1 or later, Screen Sharing
#     can't be enabled by the kickstart command-line tool." So Screen Sharing is a person step, always.
#   "Turn Mac screen sharing on or off" (mh11848): System Settings → General → Sharing; Remote Management
#     must be off; "VNC viewers may control screen with password" adds a separate VNC password.
remote_login_on() { out_has ': on' as_root systemsetup -getremotelogin; }
# The Screen Sharing service is loaded in the system domain only while it is on (check on a Mac).
screen_sharing_on() { as_root launchctl print system/com.apple.screensharing >/dev/null 2>&1; }
# System Settings, opened as YOU (a window root opens is not on your screen). Apple documents no address
# for a single pane, so the app opens and the line printed names the pane.
open_system_settings() { # pane-description
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would open System Settings ($1)"; return 0; fi
  if [ "$(id -u)" != 0 ] || [ "${PHD_MACMINI_TEST:-}" = 1 ]; then open -a "System Settings" >/dev/null 2>&1 || true; fi
  note "System Settings: $1"
}
# What to type on the other device. With Tailscale as the way in we know this Mac's name already.
mac_ts_name() { if [ "$PROXY" = tailscale ] && [ -n "$DOMAIN" ]; then printf '%s' "$DOMAIN"; else printf '%s' "<this Mac's name in the Tailscale app>"; fi; }
ts_for_remote() { # what — 0 when Tailscale is installed; otherwise says why the step stays as it is
  tailscale_cli >/dev/null && return 0
  warn "$1 stays as it is: Tailscale is not installed, and remote control is offered over Tailscale only"
  left "install Tailscale (tailscale.com/download/mac), sign in, then run setup again for $1"
  return 1
}
set_remote_login() { # on|off — systemsetup, checked afterwards (it can refuse without failing)
  local want="$1" f=""; [ "$want" = on ] || f="-f"   # -f: no "are you sure" when turning it off (man systemsetup; check on a Mac)
  if [ -n "$DRY_RUN" ]; then printf '  %s[dry-run]%s would turn Remote Login %s (systemsetup -setremotelogin)\n' "$YLW" "$Z" "$want"; return 0; fi
  # shellcheck disable=SC2086  # $f is empty or one word
  as_root systemsetup $f -setremotelogin "$want" < /dev/null >/dev/null 2>&1 || true
  if { [ "$want" = on ] && remote_login_on; } || { [ "$want" = off ] && ! remote_login_on; }; then
    CHANGES=$((CHANGES + 1)); ok "Remote Login is $want"; return 0
  fi
  warn "macOS did not turn Remote Login $want (systemsetup needs Full Disk Access for Terminal: Apple, support.apple.com/101653)"
  left "turn Remote Login $want yourself: System Settings → General → Sharing → Remote Login"
  open_system_settings "General → Sharing → Remote Login"
}
ensure_authorized_key() { # --authorized-key: a PUBLIC key into YOUR ~/.ssh/authorized_keys (as you, not root)
  local d="$ADMIN_HOME/.ssh" f="$ADMIN_HOME/.ssh/authorized_keys"
  if [ -f "$f" ] && grep -qxF -- "$AUTHORIZED_KEY" "$f"; then note "the public key is already in ~/.ssh/authorized_keys"; return 0; fi
  act "add the public key ${AUTHORIZED_KEY##* } to ~/.ssh/authorized_keys" \
    sh -c 'umask 077; mkdir -p "$1" && chmod 700 "$1" && printf "%s\n" "$3" >> "$2" && chmod 600 "$2"' _ "$d" "$f" "$AUTHORIZED_KEY"
}
ssh_keys_only_file() { # the keys-only drop-in, checked by sshd
  # >>> WHY "010-": sshd takes the FIRST value it reads, and macOS includes sshd_config.d/* in name order
  # before its own settings; 100-macos.conf must not come first (check on a Mac).
  local f="$ROOT/etc/ssh/sshd_config.d/010-phd-engineer.conf"
  install_content "$f" root "$ROOT_GROUP" 644 <<'CONF' || true
# deploy/macmini/setup.sh: keys only. Remove this file to allow passwords again.
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
CONF
  [ -z "$DRY_RUN" ] || return 0
  as_root sshd -t 2>/dev/null || { as_root rm -f "$f"; die "sshd rejected the keys-only settings; they were removed"; }
}
step_ssh() {
  [ -n "$REMOTE_LOGIN$AUTHORIZED_KEY" ] || [ -z "$NO_SSH" ] || return 0
  say "13. Remote login (SSH)"
  [ -z "$AUTHORIZED_KEY" ] || ensure_authorized_key
  local on="" keys=""; remote_login_on && on=1
  [ -s "$ADMIN_HOME/.ssh/authorized_keys" ] && keys=1
  if [ "$REMOTE_LOGIN" = off ]; then
    if [ -n "$on" ]; then set_remote_login off; else note "Remote Login is off"; fi
    return 0
  fi
  if [ -z "$on" ] && [ "$REMOTE_LOGIN" != on ]; then
    note "Remote Login is off. That is the safest choice; turn it on (keys only, over Tailscale) with --remote-login on"
    return 0
  fi
  if [ -z "$on" ]; then
    # Asked to turn it on. >>> RULE: never with passwords: the keys-only file goes in BEFORE sshd answers.
    if [ -z "$keys" ]; then
      warn "Remote Login stays off: there is no public key in ~/.ssh/authorized_keys, and it is offered with keys only"
      left "add the public key of your phone or other Mac (--authorized-key \"ssh-ed25519 AAAA… name\"), then run setup again with --remote-login on"
      return 0
    fi
    [ -z "$NO_SSH" ] || { warn "Remote Login stays off: with --no-ssh-hardening it would accept passwords"; return 0; }
    ts_for_remote "Remote Login" || return 0
  fi
  if [ -z "$NO_SSH" ]; then
    if [ -n "$keys" ]; then ssh_keys_only_file
    else warn "Remote Login is on and accepts passwords. Add your public key to ~/.ssh/authorized_keys and run setup again to make it keys only"; fi
  fi
  [ -n "$on" ] || set_remote_login on
  [ "$REMOTE_LOGIN" != on ] || note "from a device signed in to your Tailscale network:  ssh $ADMIN_USER@$(mac_ts_name)"
}
step_screen_sharing() {
  [ -n "$SCREEN_SHARING" ] || return 0
  say "13b. Screen Sharing"
  local on=""; screen_sharing_on && on=1
  if [ "$SCREEN_SHARING" = off ]; then
    if [ -z "$on" ]; then ok "Screen Sharing is off"; return 0; fi
    left "turn Screen Sharing off: System Settings → General → Sharing → Screen Sharing"
    open_system_settings "General → Sharing → Screen Sharing (turn it off)"
    return 0
  fi
  ts_for_remote "Screen Sharing" || return 0
  if [ -n "$on" ]; then ok "Screen Sharing is on"
  else
    note "macOS lets only a person turn Screen Sharing on (Apple: kickstart cannot, since macOS 12.1)"
    left "turn Screen Sharing on: System Settings → General → Sharing; turn Remote Management off if it is on; ⓘ next to Screen Sharing → turn it on; Allow access for: Only these users (you); leave \"VNC viewers may control screen with password\" off"
    open_system_settings "General → Sharing → Screen Sharing"
  fi
  note "from another Mac on your Tailscale network: Finder → Go → Connect to Server → vnc://$(mac_ts_name), and sign in as $ADMIN_USER"
  note "from a phone: a VNC app that signs in with a macOS account, pointed at $(mac_ts_name) while Tailscale is on"
  note "never forward port 5900 or 22 on your router: Tailscale is the way in"
}
step_updates() {
  [ -z "$NO_UPDATES" ] || return 0
  say "14. Automatic security updates"
  local d=/Library/Preferences/com.apple.SoftwareUpdate k
  for k in AutomaticCheckEnabled AutomaticDownload CriticalUpdateInstall ConfigDataInstall; do
    [ "$(defaults read "$d" "$k" 2>/dev/null || true)" = 1 ] || act "softwareupdate: $k on" as_root defaults write "$d" "$k" -bool true
  done
  note "macOS updates that need a restart are NOT installed automatically: with FileVault on, the Mac would wait for"
  note "a password after the restart. Install them yourself:  sudo softwareupdate -ia --restart  or with fdesetup authrestart"
}
step_filevault() {
  say "15. Disk encryption (FileVault)"
  local s; s="$(fdesetup status 2>/dev/null || true)"
  case "$s" in
    *"FileVault is On"*) ok "FileVault is on"
      note "after a power cut the Mac waits at the unlock screen until someone types a password (on macOS 26 or later also over SSH)."
      note "planned restarts:  sudo fdesetup authrestart  (unlocks once, automatically)" ;;
    *) warn "FileVault is off: anyone who takes this Mac can read the data and the secrets file"
       left "turn FileVault on (System Settings → Privacy & Security → FileVault), keep the recovery key off this Mac, and use a UPS" ;;
  esac
}
step_timemachine() {
  say "16. Time Machine"
  local p
  # The live database is copied by the nightly backup into backups/ — Time Machine keeps THOSE copies.
  for p in data pgdata releases runtime run build proxy; do
    as_root test -e "$PHD_HOME/$p" || continue
    if out_has '\[Excluded\]' as_root tmutil isexcluded "$PHD_HOME/$p"; then continue; fi
    if [ -n "$DRY_RUN" ]; then note "[dry-run] would exclude /opt/phd/$p from Time Machine"; continue; fi
    # Not fatal: some macOS versions want Full Disk Access for the Terminal before tmutil may change this.
    if as_root tmutil addexclusion -p "$PHD_HOME/$p"; then CHANGES=$((CHANGES + 1)); ok "excluded /opt/phd/$p from Time Machine"
    else warn "could not exclude /opt/phd/$p from Time Machine (give Terminal Full Disk Access, then run setup again)"; fi
  done
  local live; live="$(db_dir)"; [ "$DB" != postgres ] || live="$(pg_dir)"
  if [ "$DB_DISK" != mac ] && as_root test -d "$live" && ! out_has '\[Excluded\]' as_root tmutil isexcluded "$live"; then
    if [ -n "$DRY_RUN" ]; then note "[dry-run] would exclude $live from Time Machine"
    elif as_root tmutil addexclusion -p "$live"; then CHANGES=$((CHANGES + 1)); ok "excluded $live from Time Machine (the live database)"
    else warn "could not exclude $live from Time Machine"; fi
  fi
  tmutil destinationinfo >/dev/null 2>&1 && ok "Time Machine has a destination" \
    || left "set up Time Machine to an external disk: it keeps /opt/phd/backups (nightly store copies) and /opt/phd/etc"
}

# ── 17. self-check ───────────────────────────────────────────────────────────────────────────────────
step_selfcheck() {
  say "17. Self-check"
  [ -z "$DRY_RUN" ] || { note "[dry-run] would wait for http://127.0.0.1:$PORT/api/health and https://$DOMAIN/api/health"; return 0; }
  health_ok "$HEALTH_WAIT" || die "the app does not answer on 127.0.0.1:$PORT — see: sudo /opt/phd/bin/phdctl logs app"
  ok "the app answers on 127.0.0.1:$PORT"
  as_root "$PHD_HOME/bin/phd-cron.sh" setup > "$LOG_DIR/selfcheck-$STAMP.txt" 2>&1 \
    && ok "self-check passed (details: $LOG_DIR/selfcheck-$STAMP.txt)" \
    || warn "the app's self-check reported problems — sudo /opt/phd/bin/phdctl check"
  local up=""
  for _ in $(seq 1 24); do
    [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "https://$DOMAIN/api/health" || true)" = 200 ] && { up=1; break; }; sleep 5
  done
  if [ -n "$up" ]; then
    ok "https://$DOMAIN answers"
    as_root "$PHD_HOME/bin/phd-cron.sh" setup public > "$LOG_DIR/selfcheck-public-$STAMP.txt" 2>&1 \
      && ok "self-check through https://$DOMAIN passed (visitor address from ${CLIENT_IP_HEADER:-X-Forwarded-For})" \
      || warn "the self-check through https://$DOMAIN reported problems — sudo /opt/phd/bin/phdctl check --public"
  else
    warn "https://$DOMAIN does not answer yet (DNS and the first certificate can take a few minutes; with Caddy, check the router and DNS steps below)"
    left "check later:  sudo /opt/phd/bin/phdctl check --public"
  fi
}

summary() {
  say "Done: $CHANGES change(s), $WARNINGS warning(s). Log: $LOG"
  as_root sh -c 'cat "$1" > "$2" && chmod 640 "$2"' _ "$LOG" "$PHD_HOME/logs/setup-$STAMP.log" 2>/dev/null || true
  printf '  App        https://%s  (loopback 127.0.0.1:%s, release %s)\n' "$DOMAIN" "$PORT" "$(current_release)"
  # 1 is a database elsewhere: now, and after the next start. A run that starts the app ends with the stored one, and so does its
  # preview (--dry-run). Without a note nobody knows the one of now, so the lines speak of the time after the restart they ask for.
  local now="" next=""
  if database_elsewhere; then now=1; fi
  if stored_elsewhere; then next=1; fi
  [ -z "$NEW_RELEASE$APP_CONFIG_CHANGED$RESTORE_FROM" ] || now="$next"
  [ "$now" = "$next" ] || left "restart the app. The address of its database was changed, and it uses the new one for certain only after that:  sudo /opt/phd/bin/phdctl restart"
  [ -e "$DATABASE_NOTE" ] || now="$next"
  if [ -n "$now" ]; then printf '  Database   another PostgreSQL than this Mac'"'"'s own%s\n' "${next:+ (its address is in the $SECRETS store)}"
  elif [ "$DB" = postgres ]; then printf '  Database   PostgreSQL %s (%s), cluster %s, database phd, schema phd\n' "${PG_MAJOR:-$(ver POSTGRES_MAJOR)}" "${PG_FORMULA:-$(ver POSTGRES_FORMULA)}" "$(pg_dir)"
  else printf '  Database   %s\n' "$(db_dir)/phd-store.sqlite"; fi
  case "$OBJECTS" in
    fs) printf '  Files      %s\n' "$(files_dir)" ;;
    gcs) printf '  Files      Google Cloud Storage bucket %s\n' "$GCS_BUCKET" ;;
    s3) printf '  Files      S3 bucket %s %s\n' "$S3_BUCKET" "$S3_ENDPOINT" ;;
  esac
  if [ -n "$now" ] && [ "$OBJECTS" != fs ]; then printf '  Backups    none on this Mac: the database and the files are elsewhere\n'
  else printf '  Backups    %s (nightly, 14 kept%s)\n' "$(backups_dir)" "${now:+; the files only}"; fi
  if [ "$DB_DISK$FILES_DISK$BACKUPS_DISK" != macmacmac ]; then
    left "keep the external disk connected. If it is unplugged the dashboard waits for it instead of starting empty; plug it back in and it starts within a minute"
  fi
  printf '  Commands   sudo /opt/phd/bin/phdctl status | check | logs | restart | backup-now\n'
  printf '             bash deploy/macmini/setup.sh update | rollback | uninstall\n'
  # A loaded backup brings its owner along, so there is nothing to claim: its own steps come first.
  local show_code=1
  if [ -n "$RESTORE_NEXT" ]; then
    LEFT="
$RESTORE_NEXT$LEFT"
    case "$RESTORE_NEXT" in *"phdctl setup-code"*) ;; *) show_code="" ;; esac
  elif [ -z "$DRY_RUN" ] && has_secret PHD_SETUP_CODE; then
    left "a new dashboard: claim the workspace at https://$DOMAIN/setup with the one-time setup code (sudo /opt/phd/bin/phdctl setup-code shows it)"
  fi
  left "Google Drive backup: follow deploy/README.md \"Backups\" — this Mac already calls it hourly"
  [ -z "$LEFT" ] || { printf '\n%sWhat is left for you:%s%s\n' "$B" "$Z" "$LEFT"; }
  if [ -z "$DRY_RUN" ] && [ -z "$YES" ] && [ -n "$show_code" ] && tty_ok && has_secret PHD_SETUP_CODE; then
    printf '\n  Press Enter to show the one-time setup code on this screen (it is not written to the log), or Ctrl-C. ' > /dev/tty
    read -r _ < /dev/tty && as_root "$PHD_HOME/bin/phdctl" setup-code || true
  fi
}

# ── the setup wizard (README "The easy way") ─────────────────────────────────────────────────────────
# `Setup PhD Engineer.command` runs `setup.sh wizard`: the checks of step 1, your password ONCE in this
# Terminal window (sudo), the pinned Node of step 2, then wizard/server.mjs, which asks the questions in
# your browser and runs `setup.sh install --yes --secrets-on-stdin` with the flags you chose.
# >>> WHY Node and not a server in bash: bash has no listening socket, and the macOS tools that do (nc)
# cannot read an HTTP request reliably. Python is not on every Mac (it comes with the Command Line Tools
# only as a stub that installs them). Node is the runtime step 2 installs anyway, pinned and checksummed,
# so the wizard adds no download and no dependency (zero packages: node: built-ins only).
# >>> WHY the password is asked here and not in the browser: sudo reads it from this terminal; a page
# never sees it. The keep-alive below holds sudo's timestamp while the wizard runs, and the install it
# starts shares this terminal, so macOS does not ask again (if it does, it asks HERE).
cmd_wizard() {
  [ -z "$DRY_RUN" ] || die "the wizard has its own Preview button (a dry run); start it without --dry-run"
  start_logging; preflight; sudo_begin
  say "2. Node for the setup wizard (pinned in deploy/macmini/versions.env)"
  ensure_dir "$PHD_HOME" root "$ROOT_GROUP" 755
  ensure_dir "$PHD_HOME/runtime" root "$ROOT_GROUP" 755
  install_runtime node "$(ver NODE_VERSION)" "$(ver NODE_URL)" "$(ver NODE_SHA256)" bin/node 1
  # The install the wizard starts takes the lock itself.
  rmdir "$LOCK" 2>/dev/null || true; LOCK=""
  local node="$PHD_HOME/runtime/node/bin/node"
  # The harness installs a stand-in Node from its fixtures; it runs the real server with its own Node.
  if [ "${PHD_MACMINI_TEST:-}" = 1 ] && [ -n "${PHD_WIZARD_NODE:-}" ]; then node="$PHD_WIZARD_NODE"; fi
  say "The setup wizard"
  note "it opens in your browser, on this Mac only (127.0.0.1, with a one-time key in the address)."
  note "Keep this window open: the install shows here too, and macOS asks for your password here if it needs it again."
  note "It closes when the setup has finished, or after 30 minutes with nothing to do. Ctrl-C stops it."
  # >>> RULE: nothing the server prints holds the one-time key; it goes into a private file that
  # `open` hands to the browser (wizard/server.mjs openInBrowser).
  local out=/dev/stdout; tty_ok && out=/dev/tty
  "$node" "$HERE/wizard/server.mjs" --setup "$HERE/setup.sh" --open > "$out" 2>&1 < /dev/null || die "the setup wizard stopped with an error (see above)"
  ok "the setup wizard has closed"
}

# What the wizard shows before you choose. Never stops, never changes anything, never prints a secret.
# One fact per line, TAB-separated: disk <mount> <label> <problem> | tailscale <name> | ssh-keys yes|no |
# remote-login on|off|unknown | screen-sharing on|off | previous <KEY> <value> (from install.env).
cmd_facts() {
  local d k v t
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    printf 'disk\t%s\t%s\t%s\n' "$d" "$(disk_label "$d")" "$(disk_format_problem "$d" "The data")"
  done <<DISKLIST
$(list_disks)
DISKLIST
  t="$( (tailscale_domain) 2>/dev/null || true)"; printf 'tailscale\t%s\n' "$t"
  if [ -s "$ADMIN_HOME/.ssh/authorized_keys" ]; then printf 'ssh-keys\tyes\n'; else printf 'ssh-keys\tno\n'; fi
  v="$(as_root systemsetup -getremotelogin 2>/dev/null || true)"
  case "$v" in *": On"*|*": on"*) v=on;; *": Off"*|*": off"*) v=off;; *) v=unknown;; esac
  printf 'remote-login\t%s\n' "$v"
  if screen_sharing_on; then printf 'screen-sharing\ton\n'; else printf 'screen-sharing\toff\n'; fi
  for k in PROXY DOMAIN DB OBJECTS GCS_BUCKET S3_BUCKET S3_REGION S3_ENDPOINT DB_DISK FILES_DISK BACKUPS_DISK GOOGLE_CLIENT_ID \
           GITHUB_CLIENT_ID ALLOWED_EMAILS ACME_EMAIL PORT SECRETS; do
    v="$(read_kv "$INSTALL_ENV" "$k")"
    case "$k" in *_DISK) [ ! -f "$INSTALL_ENV" ] || v="$(used_disk "$k")";; esac
    [ -z "$v" ] || printf 'previous\t%s\t%s\n' "$k" "$v"
  done
}

# ── commands ─────────────────────────────────────────────────────────────────────────────────────────
cmd_install() {
  validate_settings; validate_restore
  start_logging; preflight; sudo_begin; step_disks
  step_runtimes; step_restore_check; step_users; step_folders; step_database; step_build; step_config; step_public
  step_switch; step_launchd; step_restore; step_power; step_firewall; step_ssh; step_screen_sharing; step_updates; step_filevault; step_timemachine
  step_selfcheck; summary
}
cmd_update() {
  [ -f "$INSTALL_ENV" ] || die "nothing is installed yet: run  bash deploy/macmini/setup.sh --domain YOUR.DOMAIN"
  if [ -z "$NO_PULL" ]; then
    [ -z "$(git -C "$REPO" status --porcelain)" ] || die "the clone has local changes; commit or stash them, or use --no-pull"
    if [ -n "$DRY_RUN" ]; then note "[dry-run] would git pull --ff-only"; else git -C "$REPO" pull --ff-only || die "git pull failed (not a fast-forward?)"; fi
  fi
  # A newer setup.sh may have arrived with the pull: run THAT one for the rest.
  # >>> RULE: an update is an install run, so it takes the same paths: install_runtime (a newer runtime
  # is kept), step_postgres (the cluster keeps its major), the ledger (written once). No other path.
  exec /bin/bash "$HERE/setup.sh" install --no-pull --update-release ${DRY_RUN:+--dry-run} ${YES:+--yes} ${REBUILD:+--rebuild}
}
# ── the final backup before a purge (uninstall --purge-data) ─────────────────────────────────────────
# >>> RULE (the owner, 20 Dec 2026: "backup the database in a folder"): before --purge-data deletes
# anything, the store is backed up the way `phdctl backup-now` always does it (as the service user), and
# that finished folder, with etc/install.env and etc/power-before.txt (never a secret), is copied OUTSIDE
# /opt/phd to DIR/<UTC time>-macmini/: yours, folders 700, files 600, checked with `shasum -a 256 -c
# SHA256SUMS`. Any failure stops the uninstall before anything is deleted. --no-backup skips it, only when
# given. clean-mac.sh calls `setup.sh uninstall --purge-data --save-backup-to DIR`: keep that interface.
BACKUP_PARENT=""; FINAL_BACKUP=""
BACKUP_OWNER="$ADMIN_USER"
# The harness runs as root; it names another user here to see that the copy really changes hands.
if [ "${PHD_MACMINI_TEST:-}" = 1 ] && [ -n "${PHD_TEST_BACKUP_OWNER:-}" ]; then BACKUP_OWNER="$PHD_TEST_BACKUP_OWNER"; fi
# /absolute/path → the same with the links in its existing part resolved (it may not exist yet).
# >>> As you, not root: it runs before sudo is asked for. A folder you cannot enter counts as missing,
# so its name stays in the path and the prefix check below still sees it.
canon_path() {
  local p="$1" rest="" r
  while [ "$p" != / ] && ! test -d "$p"; do rest="/${p##*/}$rest"; p="${p%/*}"; [ -n "$p" ] || p=/; done
  r="$(cd -P "$p" 2>/dev/null && pwd)" || return 1
  [ "$r" != / ] || r=""
  printf '%s%s' "$r" "$rest"
}
# Where the final backup goes; refuses a place the purge itself would delete. Sets BACKUP_PARENT.
check_backup_dir() {
  local d="${SAVE_BACKUP_TO:-$ADMIN_HOME/PhDEngineer-backups}" c cb bad k v
  while [ "${#d}" -gt 1 ] && [ "${d%/}" != "$d" ]; do d="${d%/}"; done
  case "$d" in /*) ;; *) die "--save-backup-to must be an absolute path (it was: $d); nothing was deleted";; esac
  case "$d" in *$'\n'*) die "--save-backup-to holds a line break; nothing was deleted";; esac
  case "$d/" in */./*|*/../*) die "--save-backup-to must not hold . or .. (it was: $d); nothing was deleted";; esac
  c="$(canon_path "$d")" || die "could not look at $d; nothing was deleted"
  # /opt/phd, and each disk folder the purge deletes (<disk>/PhDEngineer), by their real paths too.
  for k in HOME DB_DISK FILES_DISK BACKUPS_DISK; do
    if [ "$k" = HOME ]; then bad="$PHD_HOME"
    else v="$(used_disk "$k")"; [ "$v" != mac ] || continue; bad="$(disk_root "$v")"; fi
    cb="$(canon_path "$bad")" || cb="$bad"
    case "$c/" in "$cb/"*|"$bad/"*) die "the final backup cannot go to $d: it is inside $bad, which --purge-data deletes. Choose another folder with --save-backup-to; nothing was deleted";; esac
    case "$d/" in "$bad/"*) die "the final backup cannot go to $d: it is inside $bad, which --purge-data deletes; nothing was deleted";; esac
  done
  BACKUP_PARENT="$d"
}
backup_abort() { # partial-folder message
  as_root rm -rf "$1" 2>/dev/null || true
  die "$2. The half-made copy was removed and nothing was deleted (run again, or --no-backup to purge without a final backup)"
}
final_backup() {
  local final="$BACKUP_PARENT/$STAMP-macmini" part out bk group f sum
  part="$final.partial"
  if [ -n "$DRY_RUN" ]; then
    note "[dry-run] would back up the store as $SERVICE_USER (phdctl backup-now), copy it with etc/install.env and etc/power-before.txt to $final ($BACKUP_OWNER, 700/600), check it with shasum -a 256 -c SHA256SUMS"
    return 0
  fi
  say "Final backup, before anything is deleted"
  if ! as_root test -d "$PHD_HOME"; then note "nothing is installed in $PHD_HOME: no store to back up"; return 0; fi
  as_root test -f "$PHD_HOME/etc/phd.env" || die "$PHD_HOME/etc/phd.env is missing, so the store backup cannot run; nothing was deleted (--no-backup purges without a final backup)"
  as_root test ! -e "$final" -a ! -e "$part" || die "$final already exists; nothing was deleted"
  # The same helpers `phdctl backup-now` always runs (a plain uninstall before this removed bin/ and lib/).
  install_helpers
  out="$(as_root "$PHD_HOME/bin/phdctl" backup-now 2>&1)" || {
    printf '%s\n' "$out" | sed 's/^/    /'
    die "the store backup failed (above), so nothing was deleted. With PostgreSQL its server must be running: after a plain uninstall, run the setup again first. Or pass --no-backup to purge without a final backup"
  }
  printf '%s\n' "$out" | sed 's/^/    /'
  # The folder it has just finished (bin/phd-store-backup.sh prints it last): the newest finished backup.
  bk="$(printf '%s\n' "$out" | sed -n 's/^backup ok: //p' | tail -n 1)"
  [ -n "$bk" ] && as_root test -f "$bk/SHA256SUMS" || die "the store backup did not name a finished folder; nothing was deleted (--no-backup purges without a final backup)"
  group="$(id -gn "$BACKUP_OWNER" 2>/dev/null)" || die "no group for $BACKUP_OWNER; nothing was deleted"
  # >>> Made as YOU, so every folder `mkdir -p` makes on the way is yours too (as root, the ones in the
  # middle would be root's). A place you cannot write stops here, before anything is deleted.
  # (The harness runs as root, so there it is made as root and handed over.)
  if ! as_root test -d "$BACKUP_PARENT"; then
    if [ "$(id -u)" != 0 ]; then act "create $BACKUP_PARENT (yours, 700)" sh -c 'umask 077; mkdir -p "$1"' _ "$BACKUP_PARENT"
    else act "create $BACKUP_PARENT ($BACKUP_OWNER, 700)" sh -c 'mkdir -p "$1" && chown "$2" "$1" && chmod 700 "$1"' _ "$BACKUP_PARENT" "$BACKUP_OWNER:$group"; fi
  fi
  # The service user reads the copy (it lies in that user's own folder, 700), root writes it and hands it to you (see as_user).
  as_root mkdir -m 700 "$part" || backup_abort "$part" "could not create $part"
  as_service tar -c -f - -C "$bk" . | as_root tar -x -f - -C "$part" --no-same-owner --no-same-permissions --no-acls --no-xattrs --no-fflags --no-mac-metadata \
    || backup_abort "$part" "could not copy $bk"
  as_root mkdir "$part/etc" || backup_abort "$part" "could not create $part/etc"
  # The two settings files join SHA256SUMS with the sums of the ORIGINALS, so the check below proves the
  # copies too. Never a secret: install.env holds the flags, power-before.txt the pmset values.
  for f in install.env power-before.txt; do
    as_root test -f "$PHD_HOME/etc/$f" || continue
    as_root cp "$PHD_HOME/etc/$f" "$part/etc/$f" || backup_abort "$part" "could not copy etc/$f"
    sum="$(as_root shasum -a 256 "$PHD_HOME/etc/$f" | awk '{print $1}')"
    [ -n "$sum" ] && printf '%s  ./etc/%s\n' "$sum" "$f" | as_root sh -c 'cat >> "$1"' _ "$part/SHA256SUMS" \
      || backup_abort "$part" "could not add etc/$f to SHA256SUMS"
  done
  { as_root chown -R "$BACKUP_OWNER:$group" "$part" && as_root find "$part" -type d -exec chmod 700 {} + \
      && as_root find "$part" -type f -exec chmod 600 {} +; } || backup_abort "$part" "could not give the copy to $BACKUP_OWNER"
  # The check reads every file again, from the copy, against the sums the store backup wrote.
  out="$(as_root sh -c 'cd "$1" && shasum -a 256 -c SHA256SUMS' _ "$part" 2>&1)" || {
    printf '%s\n' "$out" | sed 's/^/    /'; backup_abort "$part" "the copy does not match its SHA256SUMS"; }
  printf '%s\n' "$out" | sed 's/^/    /'
  as_root mv "$part" "$final" || backup_abort "$part" "could not rename $part to $final"
  FINAL_BACKUP="$final"
  CHANGES=$((CHANGES + 1)); ok "final backup in $final ($BACKUP_OWNER, 700; checked against its SHA256SUMS)"
}
# The PostgreSQL formula, after the purge deleted the cluster it served. Homebrew runs as YOU (setup.sh
# refuses to run as root, and Homebrew refuses root too); only `brew list`, `brew uses` and `brew uninstall`.
purge_formula() { # formula state(found|installed|"")
  local f="$1" st="$2" brew uses; brew="$(brew_bin)"
  [ -n "$f" ] || return 0
  if [ "$st" = found ]; then
    note "$f stays: it was on this Mac before the kit (programs.env: found), and what the kit found is never removed"; return 0
  elif [ "$st" != installed ]; then
    note "$f stays: programs.env does not say the kit installed it, so it is treated as yours"; return 0
  fi
  [ -x "$brew" ] || { note "$f: Homebrew is not there any more, nothing to remove"; return 0; }
  "$brew" list --versions "$f" >/dev/null 2>&1 || { note "$f is no longer installed"; return 0; }
  if ! uses="$("$brew" uses --installed "$f" 2>/dev/null)"; then
    warn "$f stays: Homebrew could not say what else uses it (brew uses --installed $f)"; return 0
  fi
  if [ -n "$uses" ]; then note "$f stays: other installed formulae use it ($(printf '%s' "$uses" | tr '\n' ' '))"; return 0; fi
  act "remove $f with Homebrew (this kit installed it, and nothing else uses it)" "$brew" uninstall "$f"
}

cmd_rollback() {
  start_logging; sudo_begin
  local cur prev; cur="$(current_release)"; prev="$(as_root readlink "$PHD_HOME/previous" 2>/dev/null | sed 's#^releases/##' || true)"
  [ -n "$prev" ] && as_root test -d "$PHD_HOME/releases/$prev" || die "there is no previous release to go back to"
  say "Rolling back: $cur → $prev"
  local undo="load the backup that the update made just before it switched. The list: sudo $PHD_HOME/bin/phdctl restore"
  ! stored_elsewhere || undo="restore the database from a backup that was made where it runs"
  note "the data stays as it is. If $cur changed how it is stored, $undo"
  confirm "switch to $prev and restart the app?" || die "nothing changed"
  if [ -n "$DRY_RUN" ]; then note "[dry-run] would switch"; return 0; fi
  set_link previous "$cur"; set_link current "$prev"
  as_root launchctl kickstart -k "system/$LABEL_PREFIX.app" >/dev/null 2>&1 || true
  health_ok "$HEALTH_WAIT" && ok "release $prev is live" || die "release $prev does not answer — sudo /opt/phd/bin/phdctl logs app"
}
# >>> What uninstall removes and keeps (README "Update, roll back, uninstall"):
#   always: the launchd jobs, the releases, the kit's runtimes (/opt/phd/runtime), the helpers, the
#     newsyslog and SSH files it wrote. Never a Node, Homebrew or formula that was on this Mac before.
#   without --purge-data: the data, the backups, the secrets, the service users, the PostgreSQL cluster
#     AND its formula stay (the cluster cannot be read without the server it was made with).
#   with --purge-data: first the final backup (above), then also the data, backups, secrets, users and
#     tunnel; the PostgreSQL formula only by purge_formula's rule. Homebrew itself is never removed.
cmd_uninstall() {
  [ -z "$SAVE_BACKUP_TO$NO_BACKUP" ] || [ -n "$PURGE" ] || die "--save-backup-to and --no-backup go with --purge-data (a plain uninstall deletes no data)"
  [ -z "$SAVE_BACKUP_TO" ] || [ -z "$NO_BACKUP" ] || die "--save-backup-to and --no-backup cannot go together"
  # Checked before anything else, so a wrong folder stops the run with nothing changed.
  [ -z "$PURGE" ] || [ -n "$NO_BACKUP" ] || check_backup_dir
  start_logging; sudo_begin
  say "Uninstall"
  note "removes the services, the releases, the runtimes and the settings this script made."
  if [ -n "$PURGE" ]; then
    note "--purge-data: ALSO deletes the data, the backups, the secrets, the service users and the tunnel"
    if [ -n "$NO_BACKUP" ]; then warn "--no-backup: NO final backup is made. The data is gone for good after this"
    elif own_database_is_unused; then
      [ "$(read_kv "$INSTALL_ENV" OBJECTS)" = fs ] || die "the database and the files are elsewhere, so there is nothing here for a final backup. To delete what is left on this Mac, its unused database and all older copies too, run it again with --no-backup. Nothing was changed"
      note "first, a final backup of the files to $BACKUP_PARENT/$STAMP-macmini (yours, 700)"
      warn "NO database is in it, because the dashboard uses one elsewhere. The unused database of this Mac is deleted, and so are its older copies"
    # Between a new address and the restart, either can be the one with the data. This Mac's own is copied, and the other one is named.
    elif database_elsewhere || stored_elsewhere; then
      note "first, a final backup of what is on this Mac, its own database among it, to $BACKUP_PARENT/$STAMP-macmini (yours, 700)"
      warn "the dashboard uses a database elsewhere, or its address is stored. That one is NOT in the backup. Make one where it runs"
    else note "first, a final backup of the database and the files to $BACKUP_PARENT/$STAMP-macmini (yours, 700)"; fi
  else note "keeps $PHD_HOME/data, $PHD_HOME/backups, the secrets and the service users (add --purge-data to delete them)"; fi
  confirm "continue?" || die "nothing changed"
  if [ -n "$PURGE" ] && [ -z "$YES" ]; then
    local d; d="$(read_kv "$INSTALL_ENV" DOMAIN)"
    [ "$(ask_tty "  Type the domain ($d) to delete its data for good: ")" = "$d" ] || die "the domain did not match; nothing changed"
  fi
  # >>> RULE: the final backup comes before the first deletion, while the app (and PostgreSQL) still run.
  [ -z "$PURGE" ] || [ -n "$NO_BACKUP" ] || final_backup
  local l d pg_formula pg_state brew_state
  # The ledger goes with /opt/phd; read it first.
  pg_formula="$(ledger_get POSTGRES_FORMULA)"; pg_state="$(ledger_get POSTGRES_FORMULA_STATE)"; brew_state="$(ledger_get HOMEBREW)"
  # The settings go with /opt/phd too; look up the disks for the purge below.
  local db_disk files_disk backups_disk; db_disk="$(used_disk DB_DISK)"; files_disk="$(used_disk FILES_DISK)"; backups_disk="$(used_disk BACKUPS_DISK)"
  for l in app tunnel caddy housekeeping drive-backup store-backup postgres; do launchd_remove "$LABEL_PREFIX.$l"; done
  TAILSCALE_CLI="${TAILSCALE_CLI:-$(read_kv "$INSTALL_ENV" TAILSCALE_CLI)}"
  if [ "$(read_kv "$INSTALL_ENV" PROXY)" = tailscale ] && tailscale_cli >/dev/null; then
    act "stop serving the dashboard on your Tailscale network" TS serve --https=443 off
  fi
  if as_root test -f "$NEWSYSLOG_DIR/phd.conf"; then act "remove $NEWSYSLOG_DIR/phd.conf" as_root rm -f "$NEWSYSLOG_DIR/phd.conf"; fi
  if as_root test -f "$ROOT/etc/ssh/sshd_config.d/010-phd-engineer.conf"; then act "remove the SSH keys-only file" as_root rm -f "$ROOT/etc/ssh/sshd_config.d/010-phd-engineer.conf"; fi
  if as_root test -d "$PHD_HOME/runtime/caddy"; then
    local cb; cb="$(as_root sh -c 'cd "$1" && pwd -P' _ "$PHD_HOME/runtime/caddy" || true)/caddy"
    as_root socketfilterfw --remove "$cb" >/dev/null 2>&1 || true
  fi
  note "power, firewall and update settings are left on (they are good for any server); the values before setup are in $PHD_HOME/etc/power-before.txt"
  note "a Node you installed yourself (Homebrew, nvm, nodejs.org) was never used by the kit and is not touched; only the kit's own copies in $PHD_HOME/runtime go"
  if [ "$(read_kv "$INSTALL_ENV" DB)" = postgres ] && [ -z "$PURGE" ]; then
    local copy="after a final backup"; ! own_database_is_unused || copy="without a copy of it, because the dashboard uses a database elsewhere"
    note "the PostgreSQL cluster stays, and so does ${pg_formula:-its Homebrew formula}: the cluster can only be read by the server it was made with. --purge-data deletes the cluster ($copy), then the formula only if this kit installed it and nothing else uses it"
  fi
  if [ -n "$PURGE" ]; then
    local tn; tn="$(read_kv "$INSTALL_ENV" TUNNEL_NAME)"
    if [ -n "$tn" ] && as_root test -f "$PHD_HOME/etc/cloudflared/cert.pem" && as_root test -x "$PHD_HOME/runtime/cloudflared/cloudflared"; then
      as_root "$PHD_HOME/runtime/cloudflared/cloudflared" tunnel --origincert "$PHD_HOME/etc/cloudflared/cert.pem" delete -f "$tn" >/dev/null 2>&1 \
        && ok "deleted tunnel $tn" || warn "could not delete tunnel $tn — delete it in the Cloudflare dashboard"
      left "delete the DNS record for $(read_kv "$INSTALL_ENV" DOMAIN) in the Cloudflare dashboard (cloudflared cannot)"
    elif [ -n "$tn" ]; then left "delete tunnel $tn and the DNS record for $(read_kv "$INSTALL_ENV" DOMAIN) in the Cloudflare dashboard"
    fi
    for l in $SECRET_NAMES_KNOWN; do
      if has_secret "$l"; then act "delete secret $l" as_root /bin/bash "$(phdctl_bin)" secret-delete "$l"; fi
    done
    act "delete $PHD_HOME" as_root rm -rf "$PHD_HOME"
    for d in "$db_disk" "$files_disk" "$backups_disk"; do
      if [ "$d" != mac ] && as_root test -d "$(disk_root "$d")"; then act "delete $(disk_root "$d")" as_root rm -rf "$(disk_root "$d")"; fi
    done
    for l in "$SERVICE_USER" "$PROXY_USER" "$BUILD_USER"; do
      if dscl . -read "/Users/$l" >/dev/null 2>&1; then act "delete user $l" as_root sh -c 'dscl . -delete "/Users/$1"; dscl . -delete "/Groups/$1"' _ "$l"; fi
    done
    # The cluster is gone; its formula follows only by the ledger's rule (purge_formula).
    purge_formula "$pg_formula" "$pg_state"
    # >>> Homebrew itself is never removed: other programs of yours may live in it, and its own
    # uninstaller is the only safe way.
    if [ "$brew_state" = installed ]; then
      note "Homebrew stays, though this kit installed it: other programs may use it now"
      left "to remove Homebrew too: its own instructions, \"Uninstall Homebrew\" in github.com/Homebrew/install (README.md), or docs.brew.sh/FAQ"
    elif [ -n "$brew_state" ]; then note "Homebrew stays: it was on this Mac before the kit"; fi
  else
    for l in releases runtime bin lib build current previous; do
      if as_root test -e "$PHD_HOME/$l" -o -L "$PHD_HOME/$l"; then act "remove $PHD_HOME/$l" as_root rm -rf "$PHD_HOME/$l"; fi
    done
  fi
  say "Uninstalled. $CHANGES change(s)."; [ -z "$LEFT" ] || printf '%s\n' "$LEFT"
  # >>> The last line, so a caller (clean-mac.sh) can find the folder: "Final backup: <path>".
  if [ -n "$FINAL_BACKUP" ]; then printf '\nFinal backup: %s\n' "$FINAL_BACKUP"
  elif [ -n "$PURGE" ] && [ -n "$NO_BACKUP" ]; then printf '\nNo final backup was made (--no-backup).\n'; fi
}

case "$CMD" in
  install) cmd_install ;;
  update) cmd_update ;;
  rollback) cmd_rollback ;;
  status)
    if [ "${PHD_MACMINI_TEST:-}" = 1 ]; then
      [ -n "$ROOT" ] || die "the test needs a disposable root"
      exec "$PHD_HOME/bin/phdctl" status
    fi
    exec sudo /opt/phd/bin/phdctl status ;;
  uninstall) cmd_uninstall ;;
  wizard) cmd_wizard ;;
  facts) cmd_facts ;;
esac
