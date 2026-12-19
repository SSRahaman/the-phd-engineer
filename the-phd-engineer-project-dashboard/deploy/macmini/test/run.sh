#!/bin/bash
# deploy/macmini/test/run.sh — runs deploy/macmini/setup.sh end to end on LINUX against a fake "/"
# ($WORK/root) with stubs for the macOS commands (test/stubs/). It cannot prove macOS behaviour (see
# deploy/macmini/README.md "Checked on a Mac"); it proves the script's logic: the plan, idempotency,
# file modes, that no secret ever reaches argv, a log or a plist, update, automatic rollback, uninstall.
#
#   sudo bash deploy/macmini/test/run.sh [WORK]       needs root (it chowns to real users) and python3
#
# WORK must be a folder every user can traverse (the service users read the releases). Default: a new
# folder from `mktemp -d`, made 0755. Linux users stand in for the Mac's: nobody (_phd), daemon
# (_phdproxy), bin (_phdbuild).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run.sh needs root (sudo bash deploy/macmini/test/run.sh)"; exit 2; }
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"         # deploy/macmini
WORK="${1:-$(mktemp -d)}"; mkdir -p "$WORK"; chmod 755 "$WORK"
R="$WORK/root"; ST="$WORK/state"; FX="$WORK/fixtures"; REPO="$WORK/repo"; ORIGIN="$WORK/origin.git"
rm -rf "${R:?}" "${ST:?}" "${FX:?}" "${REPO:?}" "${ORIGIN:?}" "${WORK:?}/home" "${WORK:?}/tmp" "${WORK:?}/stubs"
mkdir -p "$R" "$ST" "$FX" "$WORK/home/.ssh" "$WORK/tmp"; chmod 777 "$ST"; : > "$ST/calls.log"; chmod 666 "$ST/calls.log"
cp -R "$SRC/test/stubs" "$WORK/stubs"; chmod 755 "$WORK/stubs"/*; chmod 755 "$WORK/stubs"
echo "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKeyOnly test@harness" > "$WORK/home/.ssh/authorized_keys"
PASS=0; FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$*"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$*"; }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi; }
meta() { stat -c '%U:%G:%a' "$1" 2>/dev/null || echo missing; }

# ── fixtures: fake release archives with the checksums written into the repo's versions.env ─────────
mk() { mkdir -p "$1"; cat > "$1/$2"; chmod 755 "$1/$2"; }
mk "$FX/n/node-v24.24.0-darwin-arm64/bin" node <<'EOF'
#!/bin/sh
case "$1" in --version) echo v24.24.0; exit 0;; esac
exec sleep 300
EOF
mk "$FX/n/node-v24.24.0-darwin-arm64/bin" npm <<'EOF'
#!/bin/sh
case "$1" in
  ci) mkdir -p node_modules ;;
  run) [ "$2" = build ] || exit 1
       mkdir -p .next/standalone .next/static/chunks
       echo "// standalone server" > .next/standalone/server.js; echo "/* css */" > .next/static/chunks/a.css
       [ ! -f BROKEN ] || cp BROKEN .next/standalone/BROKEN ;;
esac
EOF
mk "$FX/c" cloudflared <<'EOF'
#!/bin/bash
S="$(cd "$(dirname "$0")/../../../../.." && pwd)/state"; T="$S/tunnels"; mkdir -p "$T"
printf 'cloudflared %s\n' "$*" >> "$S/calls.log"
[ "${1:-}" = --version ] && { echo "cloudflared version 2026.12.0 (built 2026-12-01)"; exit 0; }
[ "${1:-}" = tunnel ] && shift
[ "${1:-}" = --origincert ] && shift 2
case "${1:-}" in
  login) mkdir -p "$HOME/.cloudflared"; echo "-----BEGIN ARGO TUNNEL TOKEN-----" > "$HOME/.cloudflared/cert.pem" ;;
  info) [ -f "$T/$2" ] ;;
  create) echo '{"TunnelSecret":"c2VjcmV0"}' > "$3"; : > "$T/$4"
          head -c 120 /dev/urandom | base64 | tr -d '\n=' > "$T/$4.token" ;;
  route) shift 2; [ "$1" = --overwrite-dns ] && shift; [ -f "$T/$1" ] && echo "$2" > "$T/$1.dns" ;;
  token) cat "$T/$2.token"; echo ;;
  delete) rm -f "$T/$3" "$T/$3.token" ;;
  *) exit 1 ;;
esac
EOF
mk "$FX/k" caddy <<'EOF'
#!/bin/sh
case "$1" in version) echo v2.11.9;; validate) exit 0;; *) exit 1;; esac
EOF
tar -C "$FX/n" -cJf "$FX/node-v24.24.0-darwin-arm64.tar.xz" node-v24.24.0-darwin-arm64
tar -C "$FX/c" -czf "$FX/cloudflared-darwin-arm64.tgz" cloudflared
tar -C "$FX/k" -czf "$FX/caddy_2.11.9_mac_arm64.tar.gz" caddy
# Homebrew's installer (only with --db postgres): a stand-in that puts the brew stub where Homebrew would.
cat > "$FX/install.sh" <<'EOF'
#!/bin/bash
[ "${NONINTERACTIVE:-}" = 1 ] || { echo "the harness installer wants NONINTERACTIVE=1, as setup.sh sets it" >&2; exit 1; }
mkdir -p "$PHD_MACMINI_ROOT/opt/homebrew/bin" && cp "$PHD_MACMINI_STUBS/homebrew/brew" "$PHD_MACMINI_ROOT/opt/homebrew/bin/brew" && chmod 755 "$PHD_MACMINI_ROOT/opt/homebrew/bin/brew"
echo "==> Installation successful!"
EOF
sum() { sha256sum "$1" | awk '{print $1}'; }

# ── a clone with an origin, so `update` can pull ──────────────────────────────────────────────────────
git init -q --bare "$ORIGIN"; git clone -q "$ORIGIN" "$REPO" 2>/dev/null
APPD="$REPO/the-phd-engineer-project-dashboard"        # the app sits in a sub-folder, as in the real repository
mkdir -p "$APPD/deploy" "$APPD/server"
cp -R "$SRC" "$APPD/deploy/macmini"; rm -rf "$APPD/deploy/macmini/test"
sed -i -e "s/^NODE_SHA256=.*/NODE_SHA256=$(sum "$FX/node-v24.24.0-darwin-arm64.tar.xz")/" \
       -e "s/^CLOUDFLARED_SHA256=.*/CLOUDFLARED_SHA256=$(sum "$FX/cloudflared-darwin-arm64.tgz")/" \
       -e "s/^CADDY_SHA256=.*/CADDY_SHA256=$(sum "$FX/caddy_2.11.9_mac_arm64.tar.gz")/" \
       -e "s/^HOMEBREW_INSTALL_SHA256=.*/HOMEBREW_INSTALL_SHA256=$(sum "$FX/install.sh")/" "$APPD/deploy/macmini/versions.env"
echo '{"name":"the-phd-engineer","scripts":{"build":"next build"}}' > "$APPD/package.json"
echo '{"lockfileVersion":3}' > "$APPD/package-lock.json"
echo '"use strict"; // body guard' > "$APPD/server/bodyGuard.cjs"
echo 'export default {}' > "$APPD/next.config.ts"
commit() { git -C "$REPO" add -A && git -C "$REPO" -c user.name=t -c user.email=t@t commit -qm "$1" && git -C "$REPO" push -q origin HEAD 2>/dev/null; }
commit "first"

export PHD_MACMINI_TEST=1 PHD_MACMINI_STUBS="$WORK/stubs" PHD_MACMINI_ROOT="$R" HOME="$WORK/home" TMPDIR="$WORK/tmp"
export PHD_SERVICE_USER=nobody PHD_SERVICE_GROUP=nogroup PHD_PROXY_USER=daemon PHD_PROXY_GROUP=daemon PHD_BUILD_USER=bin PHD_BUILD_GROUP=bin
export PHD_SQLITE3="$WORK/stubs/sqlite3" PHD_TEST_ADMIN=root PHD_MACMINI_HEALTH_WAIT=3
SETUP="$APPD/deploy/macmini/setup.sh"
P="$R/opt/phd"
run_setup() { # label args… → output in $WORK/out-<label>.txt, exit code in $RC
  local label="$1"; shift
  RC=0; /bin/bash "$SETUP" "$@" > "$WORK/out-$label.txt" 2>&1 < /dev/null || RC=$?
  sleep 0.3   # let tee finish
}
secrets_now() { cat "$ST/keychain/"* 2>/dev/null; echo; cat "$ST/tunnels/"*.token 2>/dev/null; }
no_secret_in() { # files… — none contains any stored secret value
  local v f
  while IFS= read -r v; do [ ${#v} -ge 8 ] || continue
    for f in "$@"; do grep -rqF -- "$v" "$f" 2>/dev/null && { echo "secret found in $f"; return 1; }; done
  done < <(secrets_now)
  return 0
}

# Two external disks and the startup disk's link, as /Volumes looks on a Mac.
mkdir -p "$R/Volumes/T7" "$R/Volumes/STICK_EXFAT"; ln -s / "$R/Volumes/Macintosh HD"; chmod 755 "$R/Volumes" "$R/Volumes/T7"

echo "== 1. lint: bash 3.2 (macOS /bin/bash), syntax, shellcheck if present"
CMDFILE="$SRC/Setup PhD Engineer.command"
bad="$(grep -nE 'declare -[AnlU]|local -[AnlU]|mapfile|readarray|coproc|wait -n|&>>|;;&|\$\{[A-Za-z_]+(,,|\^\^)|\$EPOCH|printf .%\(|\[\[ -v ' \
  "$SRC/setup.sh" "$SRC/update.sh" "$SRC"/bin/* "$SRC"/lib/*.sh "$CMDFILE" | grep -vE '^[^:]+:[0-9]+:[[:space:]]*#' || true)"
[ -z "$bad" ] && pass "no bash-4+ constructs" || { fail "bash-4+ constructs:"; echo "$bad"; }
for f in "$SRC/setup.sh" "$SRC/update.sh" "$SRC"/bin/* "$SRC"/lib/*.sh "$CMDFILE"; do bash -n "$f" || fail "bash -n $f"; done; pass "bash -n on every script"
[ -x "$CMDFILE" ] && pass "Setup PhD Engineer.command is executable (Finder runs it on a double-click only then)" || fail "the .command file is not executable"
if command -v node >/dev/null 2>&1; then
  check "the wizard's JavaScript parses (node --check)" sh -c 'for f in "$1"/wizard/*.mjs "$1"/wizard/page.js; do node --check "$f" || exit 1; done' _ "$SRC"
fi
if command -v shellcheck >/dev/null 2>&1; then
  check "shellcheck (warnings and errors)" shellcheck -S warning -s bash -x "$SRC/setup.sh" "$SRC"/bin/* "$SRC"/lib/*.sh
fi

python3 -I - "$SRC"/launchd/*.plist.in <<'EOF' && pass "plist templates: no '--' inside XML comments" || fail "a plist template comment contains '--'"
import re, sys
bad = [f for f in sys.argv[1:] if any("--" in m for m in re.findall(r"<!--(.*?)-->", open(f).read(), re.S))]
print(*bad); sys.exit(1 if bad else 0)
EOF

echo "== 2. append_lines survives log rotation (newsyslog renames the file)"
( . "$SRC/lib/common.sh"; L="$WORK/tmp/rot.log"; rm -f "$L" "$L.0"
  { echo one; echo two; sleep 0.5; echo three; } | append_lines "$L" &
  sleep 0.25; mv "$L" "$L.0"; wait
  [ "$(cat "$L.0")" = "$(printf 'one\ntwo')" ] && [ "$(cat "$L")" = three ] ) && pass "lines after the rename go to a new file" || fail "append_lines rotation"

echo "== 3. render() refuses values that would change a config file's meaning"
( . "$SRC/lib/common.sh"; printf 'x=@@V@@\n' > "$WORK/tmp/t.in"; export V='a"b'; render "$WORK/tmp/t.in" V ) >/dev/null 2>&1 && fail "render accepted a quote" || pass "render refuses a quote"
( . "$SRC/lib/common.sh"; printf 'x=@@V@@ @@W@@\n' > "$WORK/tmp/t.in"; export V=1; render "$WORK/tmp/t.in" V ) >/dev/null 2>&1 && fail "render left a placeholder" || pass "render refuses an unfilled placeholder"

echo "== 4. --dry-run on a clean Mac changes nothing"
run_setup dry --domain phd.example.test --dry-run --yes
[ "$RC" = 0 ] && pass "dry run exits 0" || { fail "dry run exit $RC"; tail -20 "$WORK/out-dry.txt"; }
check "no /opt/phd after a dry run" test ! -e "$P"
# (critic: `launchctl enable|bootout|kickstart` and `pkill` added — the old code ran `launchctl enable` in a dry run)
grep -Eq 'dscl \. -create|launchctl (bootstrap|enable|bootout|kickstart)|pkill|pmset -a|security -i|defaults write|socketfilterfw --set|tmutil addexclusion' "$ST/calls.log" \
  && fail "the dry run called a changing command" || pass "the dry run called no changing command"
grep -q "would create user nobody" "$WORK/out-dry.txt" && pass "the plan names the service user" || fail "plan lacks the user step"
grep -q "external disks connected:.*T7 (apfs" "$WORK/out-dry.txt" && pass "connected disks are listed; the startup disk's link is not" || fail "disk list: $(grep -i 'disk' "$WORK/out-dry.txt" | head -3)"
grep -q "Macintosh HD" "$WORK/out-dry.txt" && fail "the startup disk was offered" || pass "the startup disk is never offered"
grep -q "keeping the database on this Mac (choose a disk with --db-disk" "$WORK/out-dry.txt" && pass "with --yes the data stays on this Mac and the flag is named" || fail "no default-to-Mac note"
run_setup dryfat --domain phd.example.test --proxy tunnel --db-disk "$R/Volumes/STICK_EXFAT" --dry-run --yes
[ "$RC" != 0 ] && grep -q "formatted as exfat" "$WORK/out-dryfat.txt" && pass "an exFAT disk is refused for the database, with the reason" || fail "exFAT (exit $RC)"
run_setup drygone --domain phd.example.test --proxy tunnel --files-disk "$R/Volumes/GONE" --dry-run --yes
[ "$RC" != 0 ] && grep -q "is not connected" "$WORK/out-drygone.txt" && pass "a disk that is not connected is refused" || fail "missing disk (exit $RC)"
run_setup drysub --domain phd.example.test --proxy tunnel --files-disk "$R/Volumes/T7/sub" --dry-run --yes
[ "$RC" != 0 ] && grep -q "must be a disk itself" "$WORK/out-drysub.txt" && pass "a folder on a disk is refused (the disk itself is named)" || fail "sub folder (exit $RC)"

echo "== 4b. --dry-run with --proxy caddy renders and lints its plist"
mkdir -p "$WORK/root-cd"
PHD_MACMINI_ROOT="$WORK/root-cd" run_setup drycd --domain phd.example.test --proxy caddy --acme-email ops@example.test --dry-run --yes
[ "$RC" = 0 ] && pass "caddy dry run exits 0" || { fail "caddy dry run exit $RC"; tail -15 "$WORK/out-drycd.txt"; }
grep -q "would write $WORK/root-cd/Library/LaunchDaemons/com.phdengineer.caddy.plist" "$WORK/out-drycd.txt" && pass "the caddy plist rendered and passed plutil -lint" || fail "caddy plist not rendered"
check "nothing created by the caddy dry run" test ! -e "$WORK/root-cd/opt/phd"

echo "== 4c. with no flags at all: the address comes from Tailscale, and nothing else is needed"
mkdir -p "$WORK/root-ts"
PHD_MACMINI_ROOT="$WORK/root-ts" run_setup dryts --dry-run --yes
[ "$RC" = 0 ] && pass "a dry run with no flags exits 0" || { fail "no-flag dry run exit $RC"; tail -15 "$WORK/out-dryts.txt"; }
grep -q "https://mini.tail-test.ts.net on your Tailscale network" "$WORK/out-dryts.txt" && pass "the address is this Mac's Tailscale name, in lower case" || fail "no Tailscale address in the plan"
grep -q "would serve http://127.0.0.1:4319" "$WORK/out-dryts.txt" && pass "the plan serves the loopback port with Tailscale" || fail "no serve step in the plan"
grep -q "cloudflared\|caddy_" "$WORK/out-dryts.txt" && fail "the Tailscale plan downloads a proxy" || pass "the Tailscale plan downloads no proxy"
echo Stopped > "$ST/tailscale-state"
PHD_MACMINI_ROOT="$WORK/root-ts" run_setup dryts2 --dry-run --yes
[ "$RC" != 0 ] && grep -q "Tailscale is not connected" "$WORK/out-dryts2.txt" && pass "Tailscale signed out: a clear stop before anything" || fail "signed-out Tailscale (exit $RC)"
rm -f "$ST/tailscale-state"
run_setup drypg --db postgres --dry-run --yes
[ "$RC" = 0 ] && grep -q "would install Homebrew (its installer at commit 6096e4c85b49" "$WORK/out-drypg.txt" && grep -q "would install postgresql@17 with Homebrew" "$WORK/out-drypg.txt" \
  && grep -q "would create the PostgreSQL cluster in $R/opt/phd/pgdata" "$WORK/out-drypg.txt" \
  && pass "a dry run with --db postgres plans Homebrew, postgresql@17 and the cluster" || { fail "postgres dry run (exit $RC)"; tail -15 "$WORK/out-drypg.txt"; }
grep -q "would write $R/Library/LaunchDaemons/com.phdengineer.postgres.plist" "$WORK/out-drypg.txt" && pass "the postgres plist rendered and passed plutil -lint" || fail "postgres plist not rendered"
grep -Eq '^brew install|initdb' "$ST/calls.log" && fail "the dry run installed or initialised something" || pass "the dry run ran neither brew install nor initdb"

echo "== 4d. the question, answered at a terminal: database on this Mac, files on the SSD"
if command -v script >/dev/null 2>&1; then
  mkdir -p "$WORK/root-ask/Volumes/T7" "$WORK/root-ask/Volumes/STICK_EXFAT"
  printf '0\n2\n0\n' | PHD_MACMINI_ROOT="$WORK/root-ask" script -qec "/bin/bash '$SETUP' --proxy tunnel --domain phd.example.test --dry-run" /dev/null > "$WORK/out-ask.txt" 2>&1 || true
  grep -q "Where should the uploaded and created files live?" "$WORK/out-ask.txt" && pass "with a terminal, the setup asks where each kind of data lives" || fail "no question asked"
  grep -q "uploaded and created files: T7 (apfs" "$WORK/out-ask.txt" && grep -q "database: this Mac" "$WORK/out-ask.txt" \
    && pass "the answers are taken: database on this Mac, files on T7" || fail "answers: $(grep -E 'database:|files:' "$WORK/out-ask.txt" | tr '\n' ' ')"
fi

echo "== 5. install"
: > "$ST/calls.log"
run_setup install --proxy tunnel --domain phd.example.test --files-disk "$R/Volumes/T7" --yes
[ "$RC" = 0 ] && pass "install exits 0" || { fail "install exit $RC"; tail -30 "$WORK/out-install.txt"; }
[ "$(meta "$P")" = "root:root:755" ] && pass "/opt/phd root 755" || fail "/opt/phd is $(meta "$P")"
[ "$(meta "$P/data")" = "nobody:nogroup:700" ] && pass "data/ is the service user's, 700" || fail "data/ is $(meta "$P/data")"
[ "$(meta "$P/etc/phd.env")" = "root:root:644" ] && pass "phd.env root 644" || fail "phd.env is $(meta "$P/etc/phd.env")"
for kv in PHD_MODE=hosted HOSTNAME=127.0.0.1 PHD_CLIENT_IP_HEADER=cf-connecting-ip PHD_PUBLIC_URL=https://phd.example.test PHD_DB_BACKEND=sqlite PHD_DISK_DURABLE=1 PHD_SECRET_STORE=keychain; do
  grep -qx "$kv" "$P/etc/phd.env" && pass "phd.env has $kv" || fail "phd.env lacks $kv"
done
T7="$R/Volumes/T7/PhDEngineer"
check "files on the external disk: PHD_OBJECTS_DIR" grep -qx "PHD_OBJECTS_DIR=$T7/objects" "$P/etc/phd.env"
check "the wrapper knows which disk to wait for" grep -qx "PHD_DISK_FILES=$R/Volumes/T7" "$P/etc/phd.env"
check "the database stays on this Mac (no PHD_SQLITE_FILE)" sh -c "! grep -q '^PHD_SQLITE_FILE=' '$P/etc/phd.env'"
check "owners turned on for the disk" grep -q "diskutil enableOwnership $R/Volumes/T7" "$ST/calls.log"
[ "$(meta "$T7/.phd-engineer")" = "root:root:644" ] && pass "the disk's marker file is root 644" || fail "marker is $(meta "$T7/.phd-engineer")"
[ "$(meta "$T7/objects")" = "nobody:nogroup:700" ] && pass "the files folder on the disk is the service user's, 700" || fail "objects is $(meta "$T7/objects")"
check "the nightly copy reads the files from the disk" grep -q "<string>$T7/objects</string>" "$R/Library/LaunchDaemons/com.phdengineer.store-backup.plist"
( PHD_MACMINI_TEST=1 PHD_MACMINI_ROOT="$R"; . "$SRC/lib/common.sh"; . "$SRC/lib/disks.sh"
  disk_ready "$R/Volumes/T7" && mv "$T7/.phd-engineer" "$T7/.away" && ! disk_ready "$R/Volumes/T7"; rc=$?; mv "$T7/.away" "$T7/.phd-engineer"; exit $rc ) \
  && pass "a disk counts as ready only while its marker is there" || fail "disk_ready"
grep -q "waiting for the disk" "$SRC/bin/phd-start.sh" && grep -q "exit 75" "$SRC/bin/phd-start.sh" && pass "the app's wrapper waits for a missing disk instead of starting" || fail "no wait in phd-start.sh"
REL1="$(readlink "$P/current")"
[ -n "$REL1" ] && [ "$(meta "$P/$REL1")" = "root:root:755" ] && pass "current → $REL1 (root 755)" || fail "current is '$REL1'"
check "the release has server.js and the body guard" test -f "$P/current/server.js" -a -f "$P/current/server/bodyGuard.cjs"
sudo -n -u nobody touch "$P/current/x" 2>/dev/null && fail "the service user can write its code" || pass "the service user cannot write its code"
for l in app tunnel housekeeping drive-backup store-backup; do check "launchd: com.phdengineer.$l loaded" test -f "$ST/launchd/com.phdengineer.$l"; done
check "launchd: caddy not loaded" test ! -f "$ST/launchd/com.phdengineer.caddy"
for f in "$R"/Library/LaunchDaemons/*.plist; do
  python3 -I - "$f" <<'EOF' && pass "plist ok: $(basename "$f")" || fail "plist: $(basename "$f")"
import plistlib, sys
p = plistlib.load(open(sys.argv[1], "rb"))
secret = {"PHD_SECRET","PHD_SETUP_CODE","PHD_CRON_SECRET","GOOGLE_OAUTH_CLIENT_SECRET","GITHUB_OAUTH_CLIENT_SECRET","CLOUDFLARE_TUNNEL_TOKEN","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","TUNNEL_TOKEN"}
assert p["Label"] == sys.argv[1].rsplit("/",1)[1][:-6], "label = file name"
assert not (secret & set(p.get("EnvironmentVariables", {}))), "a secret name in EnvironmentVariables"
assert p["ProgramArguments"][0].startswith("/"), "absolute program"
if p["Label"] in ("com.phdengineer.app", "com.phdengineer.tunnel"):
    assert p.get("RunAtLoad") is True and p.get("KeepAlive") and "UserName" not in p and p.get("ThrottleInterval", 0) >= 5
if p["Label"] == "com.phdengineer.store-backup":
    assert p.get("UserName") == "nobody"
EOF
done
for s in PHD_SECRET PHD_SETUP_CODE PHD_CRON_SECRET CLOUDFLARE_TUNNEL_TOKEN; do check "keychain has $s" test -s "$ST/keychain/com.phdengineer.$s"; done
[ "$(wc -c < "$ST/keychain/com.phdengineer.PHD_SECRET")" -ge 64 ] && pass "PHD_SECRET is 64+ characters" || fail "PHD_SECRET too short"
grep -Eqx '[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}' "$ST/keychain/com.phdengineer.PHD_SETUP_CODE" && pass "setup code format XXXX-XXXX-XXXX-XXXX" || fail "setup code format"
cmp -s <(tr -d '\n' < "$ST/tunnels/phd-phd-example-test.token") "$ST/keychain/com.phdengineer.CLOUDFLARE_TUNNEL_TOKEN" && pass "the tunnel token went straight into the keychain" || fail "tunnel token mismatch"
no_secret_in "$ST/calls.log" && pass "no secret in any command's argv (calls.log)" || fail "a secret reached argv"
no_secret_in "$WORK/out-install.txt" "$WORK/home/Library/Logs" && pass "no secret in the setup output or its logs" || fail "a secret reached a log"
no_secret_in "$R" && pass "no secret anywhere under the fake / (plists, phd.env, logs)" || fail "a secret is in a file"
[ "$(meta "$P/etc/cloudflared/cert.pem")" = "root:root:600" ] && pass "Cloudflare login cert root 600" || fail "cert.pem is $(meta "$P/etc/cloudflared/cert.pem")"
check "no cert.pem left in the admin's home" test ! -e "$WORK/home/.cloudflared/cert.pem"
check "no tunnel credentials file left" sh -c "! ls '$WORK/tmp'/phd-setup.*/tunnel.json 2>/dev/null"
check "DNS routed to the tunnel" grep -qx phd.example.test "$ST/tunnels/phd-phd-example-test.dns"
for kv in "sleep 0" "disksleep 0" "powernap 0" "womp 1" "autorestart 1" "tcpkeepalive 1"; do check "pmset $kv" grep -qx "$kv" "$ST/pmset"; done
check "restart after freeze on" grep -qx "restartfreeze On" "$ST/systemsetup"
check "firewall on + stealth" test -f "$ST/firewall/on" -a -f "$ST/firewall/stealth"
check "SSH keys-only drop-in" grep -qx "PasswordAuthentication no" "$R/etc/ssh/sshd_config.d/010-phd-engineer.conf"
check "Time Machine excludes the live data" grep -qx "$P/data" "$ST/tm-excluded"
check "automatic security updates" grep -q "CriticalUpdateInstall 1" "$ST/defaults"
check "newsyslog config installed" test -f "$R/etc/newsyslog.d/phd.conf"
check "the scheduler secret went to curl on stdin" grep -q "header-via-stdin http://127.0.0.1:4319/api/cron/setup" "$ST/curl-stdin.log"
grep -q "0 change" "$WORK/out-install.txt" && fail "install reported 0 changes" || pass "install reported its changes"

run_setup movefiles --files-disk mac --yes --no-pull
[ "$RC" != 0 ] && grep -q "moving it to this Mac is README" "$WORK/out-movefiles.txt" && pass "moving the files off the disk by a flag is refused" || fail "move files (exit $RC)"

echo "== 6. the same command again changes nothing"
: > "$ST/calls.log"
run_setup again --yes
[ "$RC" = 0 ] && grep -q "Done: 0 change(s)" "$WORK/out-again.txt" && pass "re-run: 0 changes" || { fail "re-run (exit $RC)"; grep -E "✓|would|Done" "$WORK/out-again.txt" | head -20; }
grep -Eq 'launchctl (bootstrap|bootout|kickstart)' "$ST/calls.log" && fail "re-run restarted a service" || pass "re-run restarted nothing"

echo "== 7. update to a new commit (backup, switch, restart)"
: > "$P/data/phd-store.sqlite"; chown nobody:nogroup "$P/data/phd-store.sqlite"   # what the app would have made
echo "// v2" >> "$APPD/server/bodyGuard.cjs"; commit "second"
git -C "$REPO" reset -q --hard HEAD~1    # the Mac's clone is one commit behind origin
run_setup update update --yes
REL2="$(readlink "$P/current")"
[ "$RC" = 0 ] && [ "$REL2" != "$REL1" ] && pass "update switched to $REL2" || { fail "update (exit $RC)"; tail -20 "$WORK/out-update.txt"; }
[ "$(readlink "$P/previous")" = "$REL1" ] && pass "previous → $REL1" || fail "previous is $(readlink "$P/previous")"
ls "$P/backups"/20*Z/phd-store.sqlite >/dev/null 2>&1 && pass "a store backup was taken before the switch" || fail "no pre-update backup"
grep -q "kick com.phdengineer.app" "$ST/kickstarts" && pass "the app was restarted" || fail "no restart"

echo "== 8. an update whose release is unhealthy rolls itself back"
echo broken > "$APPD/BROKEN"; commit "third (broken)"
git -C "$REPO" reset -q --hard HEAD~1
run_setup bad update --yes
[ "$RC" != 0 ] && grep -q "rolling back" "$WORK/out-bad.txt" && pass "the failed update stopped and said so" || { fail "bad update (exit $RC)"; tail -20 "$WORK/out-bad.txt"; }
[ "$(readlink "$P/current")" = "$REL2" ] && pass "current is back on $REL2" || fail "current is $(readlink "$P/current")"
git -C "$REPO" reset -q --hard HEAD~1; git -C "$REPO" push -q -f origin HEAD 2>/dev/null   # drop the broken commit
grep -q "pre-update backup.*$P/backups/20" "$WORK/out-bad.txt" && pass "the rollback names the pre-update backup" || fail "the rollback does not name the pre-update backup"

echo "== 8b. a failed store backup leaves nothing that looks like a backup (critic addition)"
cat > "$WORK/sqlite3-bad" <<'BAD'
#!/bin/bash
case "$2" in .backup*) d="${2#.backup \'}"; d="${d%\'}"; cp "$1" "$d" ;; *integrity_check*) echo "*** in database main: page 2 is never used" ;; esac
BAD
chmod 755 "$WORK/sqlite3-bad"
nb() { find "$P/backups" -mindepth 1 -maxdepth 1 -name '20*' | sort; }
before="$(nb)"
if PHD_MACMINI_TEST=1 PHD_SQLITE3="$WORK/sqlite3-bad" PHD_DATA_DIR="$P/data" PHD_BACKUP_DIR="$P/backups" PHD_BACKUP_KEEP=1 \
     PATH="$WORK/stubs:$PATH" /bin/bash "$APPD/deploy/macmini/bin/phd-store-backup.sh" > "$WORK/out-badbackup.txt" 2>&1; then
  fail "a backup that failed integrity_check exited 0"
else pass "a backup that failed integrity_check exits non-zero"; fi
[ "$(nb)" = "$before" ] && pass "it left no folder (no dated one, no .partial) and rotated nothing out" || { fail "backups changed: $(nb | tr '\n' ' ')"; }
echo "a file on the disk" > "$T7/objects/hello.txt"
PHD_MACMINI_TEST=1 PHD_SQLITE3="$WORK/stubs/sqlite3" PHD_DATA_DIR="$P/data" PHD_BACKUP_DIR="$P/backups" PHD_OBJECTS_DIR="$T7/objects" \
  PATH="$WORK/stubs:$PATH" /bin/bash "$APPD/deploy/macmini/bin/phd-store-backup.sh" > "$WORK/out-goodbackup.txt" 2>&1 && [ -z "$(find "$P/backups" -name '*.partial')" ] \
  && (cd "$(sed -n 's/^backup ok: //p' "$WORK/out-goodbackup.txt")" && sha256sum -c --quiet SHA256SUMS) \
  && pass "a good backup is renamed into place with a valid SHA256SUMS" || fail "good backup: $(cat "$WORK/out-goodbackup.txt")"
tar -tzf "$(sed -n 's/^backup ok: //p' "$WORK/out-goodbackup.txt")/objects.tar.gz" | grep -q "objects/hello.txt" \
  && pass "the nightly copy holds the files from the external disk" || fail "objects.tar.gz lacks the disk's files"
PHD_MACMINI_TEST=1 PHD_SQLITE3="$WORK/stubs/sqlite3" PHD_DATA_DIR="$P/data" PHD_BACKUP_DIR="$R/Volumes/GONE/PhDEngineer/backups" \
  PATH="$WORK/stubs:$PATH" /bin/bash "$APPD/deploy/macmini/bin/phd-store-backup.sh" > /dev/null 2>&1 \
  && fail "a backup onto a missing disk exited 0" || { [ ! -e "$R/Volumes/GONE" ] && pass "a backup onto a missing disk stops and creates nothing" || fail "a backup made a folder where the disk should be"; }

echo "== 9. rollback command"
run_setup rollback rollback --yes
[ "$RC" = 0 ] && [ "$(readlink "$P/current")" = "$REL1" ] && pass "rollback → $REL1" || { fail "rollback (exit $RC)"; tail -10 "$WORK/out-rollback.txt"; }

echo "== 10. switching the public address to Caddy"
run_setup caddy --proxy caddy --acme-email ops@example.test --yes --no-pull
[ "$RC" = 0 ] && pass "re-run with --proxy caddy" || { fail "caddy (exit $RC)"; tail -20 "$WORK/out-caddy.txt"; }
check "caddy loaded" test -f "$ST/launchd/com.phdengineer.caddy"
check "tunnel unloaded" test ! -f "$ST/launchd/com.phdengineer.tunnel"
check "client address header follows the proxy" grep -qx "PHD_CLIENT_IP_HEADER=x-real-ip" "$P/etc/phd.env"
check "Caddy allowed through the firewall" grep -q "caddy" "$ST/firewall/apps"
check "Caddyfile sets X-Real-IP from the TCP peer" grep -q "header_up X-Real-IP {remote_host}" "$P/etc/Caddyfile"

echo "== 11. switching to Tailscale (the private network): no proxy job of ours, Tailscale serves the port"
run_setup ts --proxy tailscale --yes --no-pull
[ "$RC" = 0 ] && pass "re-run with --proxy tailscale" || { fail "tailscale (exit $RC)"; tail -20 "$WORK/out-ts.txt"; }
check "caddy unloaded" test ! -f "$ST/launchd/com.phdengineer.caddy"
check "tunnel still unloaded" test ! -f "$ST/launchd/com.phdengineer.tunnel"
check "the address is the Tailscale name (not the old --domain)" grep -qx "PHD_PUBLIC_URL=https://mini.tail-test.ts.net" "$P/etc/phd.env"
check "no client-address header is trusted (Tailscale sets X-Forwarded-For itself)" grep -qx "PHD_CLIENT_IP_HEADER=" "$P/etc/phd.env"
check "Tailscale serves the loopback port" grep -q '"Proxy": "http://127.0.0.1:4319"' "$ST/ts-serve.json"
check "never Funnel" sh -c "! grep -q funnel '$ST/calls.log'"
: > "$ST/calls.log"
run_setup ts2 --yes --no-pull
[ "$RC" = 0 ] && grep -q "Done: 0 change(s)" "$WORK/out-ts2.txt" && pass "Tailscale re-run: 0 changes" || { fail "Tailscale re-run (exit $RC)"; grep -E "✓|would|Done" "$WORK/out-ts2.txt" | head; }
check "the re-run did not serve again" sh -c "! grep -q 'tailscale serve --bg' '$ST/calls.log'"

echo "== 11b. remote control: Remote Login keys only and over Tailscale; Screen Sharing is a person step"
DROPIN="$R/etc/ssh/sshd_config.d/010-phd-engineer.conf"
sed -i 's/^remotelogin .*/remotelogin Off/' "$ST/systemsetup"; rm -f "$DROPIN"
: > "$ST/calls.log"
run_setup rldry --remote-login on --dry-run --yes --no-pull
[ "$RC" = 0 ] && grep -q "would turn Remote Login on" "$WORK/out-rldry.txt" && pass "a dry run names the Remote Login change" || fail "remote login dry run (exit $RC)"
grep -q -- '-setremotelogin' "$ST/calls.log" && fail "the dry run changed Remote Login" || pass "the dry run left Remote Login alone"
mv "$WORK/home/.ssh/authorized_keys" "$WORK/home/.ssh/authorized_keys.aside"
run_setup rlnokey --remote-login on --yes --no-pull
[ "$RC" = 0 ] && grep -q "Remote Login stays off: there is no public key" "$WORK/out-rlnokey.txt" && grep -qx "remotelogin Off" "$ST/systemsetup" \
  && pass "no public key: Remote Login is not turned on (never with passwords)" || fail "remote login without a key (exit $RC)"
run_setup rlbadkey --authorized-key 'command="/bin/sh" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBad x' --yes --no-pull
[ "$RC" != 0 ] && grep -q "must be one public key" "$WORK/out-rlbadkey.txt" && pass "a key line with options in front is refused" || fail "bad key (exit $RC)"
WKEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPhoneKeyForTheHarness phone"
run_setup rlkey --remote-login on --authorized-key "$WKEY" --yes --no-pull
[ "$RC" = 0 ] && grep -qx "remotelogin On" "$ST/systemsetup" && pass "Remote Login turned on with a key given" || { fail "remote login on (exit $RC)"; tail -15 "$WORK/out-rlkey.txt"; }
grep -qxF "$WKEY" "$WORK/home/.ssh/authorized_keys" && [ "$(meta "$WORK/home/.ssh/authorized_keys" | cut -d: -f3)" = 600 ] \
  && pass "the public key is in ~/.ssh/authorized_keys (600)" || fail "authorized_keys: $(meta "$WORK/home/.ssh/authorized_keys")"
check "keys only: the sshd drop-in is there" grep -qx "PasswordAuthentication no" "$DROPIN"
a="$(grep -n "wrote $DROPIN" "$WORK/out-rlkey.txt" | cut -d: -f1)"; b="$(grep -n "Remote Login is on" "$WORK/out-rlkey.txt" | cut -d: -f1)"
[ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ] && pass "the keys-only file is written before sshd answers" || fail "order of keys-only and turning on ($a, $b)"
grep -q "ssh .*@mini.tail-test.ts.net" "$WORK/out-rlkey.txt" && pass "it says how to reach it over Tailscale" || fail "no ssh hint"
cat "$WORK/home/.ssh/authorized_keys.aside" >> "$WORK/home/.ssh/authorized_keys"; rm -f "$WORK/home/.ssh/authorized_keys.aside"
run_setup rlagain --remote-login on --authorized-key "$WKEY" --yes --no-pull
[ "$RC" = 0 ] && grep -q "Done: 0 change(s)" "$WORK/out-rlagain.txt" && pass "the same flags again: 0 changes" || fail "remote login re-run (exit $RC): $(grep Done "$WORK/out-rlagain.txt")"
sed -i 's/^remotelogin .*/remotelogin Off/' "$ST/systemsetup"; touch "$ST/no-fda"; : > "$ST/opened"
run_setup rlfda --remote-login on --yes --no-pull
[ "$RC" = 0 ] && grep -q "macOS did not turn Remote Login on" "$WORK/out-rlfda.txt" && grep -q -- "-a System Settings" "$ST/opened" \
  && pass "without Full Disk Access it says so and opens System Settings (no pretending)" || fail "no-FDA path (exit $RC)"
rm -f "$ST/no-fda"; sed -i 's/^remotelogin .*/remotelogin On/' "$ST/systemsetup"; : > "$ST/calls.log"
run_setup rloff --remote-login off --yes --no-pull
[ "$RC" = 0 ] && grep -qx "remotelogin Off" "$ST/systemsetup" && grep -q "systemsetup -f -setremotelogin off" "$ST/calls.log" \
  && pass "--remote-login off turns it off without a question" || fail "remote login off (exit $RC)"
sed -i 's/^remotelogin .*/remotelogin On/' "$ST/systemsetup"
: > "$ST/opened"; : > "$ST/calls.log"
run_setup ssdry --screen-sharing on --dry-run --yes --no-pull
[ "$RC" = 0 ] && grep -q "would open System Settings" "$WORK/out-ssdry.txt" && [ ! -s "$ST/opened" ] && pass "a dry run opens nothing for Screen Sharing" || fail "screen sharing dry run (exit $RC)"
run_setup sson --screen-sharing on --yes --no-pull
[ "$RC" = 0 ] && grep -q "turn Screen Sharing on: System Settings" "$WORK/out-sson.txt" && grep -q -- "-a System Settings" "$ST/opened" \
  && pass "Screen Sharing off: the person step is named and System Settings opens" || fail "screen sharing on (exit $RC)"
grep -Eq 'kickstart.*(ARDAgent|screensharing)|-activate|-configure' "$ST/calls.log" && fail "Screen Sharing was forced on by a command" || pass "no command tries to force Screen Sharing on (Apple: not since macOS 12.1)"
grep -q "vnc://mini.tail-test.ts.net" "$WORK/out-sson.txt" && pass "it says how to reach the screen over Tailscale" || fail "no vnc hint"
touch "$ST/launchd/com.apple.screensharing"; : > "$ST/opened"
run_setup sson2 --screen-sharing on --yes --no-pull
[ "$RC" = 0 ] && grep -q "Screen Sharing is on" "$WORK/out-sson2.txt" && [ ! -s "$ST/opened" ] && pass "Screen Sharing already on: nothing to do" || fail "screen sharing already on (exit $RC)"
rm -f "$ST/launchd/com.apple.screensharing"
cp -R "$WORK/stubs" "$WORK/stubs-nots"; rm -f "$WORK/stubs-nots/tailscale"
PHD_MACMINI_STUBS="$WORK/stubs-nots" run_setup ssnots --proxy tunnel --domain phd.example.test --screen-sharing on --remote-login on --dry-run --yes --no-pull
[ "$RC" = 0 ] && grep -q "Screen Sharing stays as it is: Tailscale is not installed" "$WORK/out-ssnots.txt" \
  && pass "without Tailscale, Screen Sharing is not offered" || { fail "no Tailscale (exit $RC)"; tail -5 "$WORK/out-ssnots.txt"; }
rm -rf "$WORK/stubs-nots"

echo "== 12. uninstall keeps the data; --purge-data removes everything"
run_setup un uninstall --yes
[ "$RC" = 0 ] && pass "uninstall exits 0" || { fail "uninstall (exit $RC)"; tail -10 "$WORK/out-un.txt"; }
check "no services left" sh -c "! ls '$ST/launchd'/com.phdengineer.* 2>/dev/null"
check "no plists left" sh -c "! ls '$R/Library/LaunchDaemons'/com.phdengineer.* 2>/dev/null"
check "data kept" test -f "$P/data/phd-store.sqlite"
check "files on the external disk kept" test -f "$T7/objects/hello.txt"
check "secrets kept" test -s "$ST/keychain/com.phdengineer.PHD_SECRET"
check "Tailscale no longer serves the dashboard" test ! -s "$ST/ts-serve.json"
check "releases removed" test ! -e "$P/releases"
run_setup purge uninstall --purge-data --yes
[ "$RC" = 0 ] && pass "uninstall --purge-data exits 0" || { fail "purge (exit $RC)"; tail -10 "$WORK/out-purge.txt"; }
check "/opt/phd gone" test ! -e "$P"
check "the data folder on the external disk is gone too" test ! -e "$T7"
check "the rest of the external disk is untouched" test -d "$R/Volumes/T7"
check "keychain items gone" sh -c "! ls '$ST/keychain'/com.phdengineer.* 2>/dev/null"
check "service users gone" test ! -e "$ST/dscl/Users/nobody"

echo "== 13. the setup wizard: Setup PhD Engineer.command → setup.sh wizard → wizard/server.mjs, driven with curl"
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then fail "node is needed for the wizard checks (any recent Node; the Mac uses the pinned one)"; else
W="$WORK/root-wiz"; rm -rf "$W"; mkdir -p "$W/Volumes/T7" "$W/Volumes/STICK_EXFAT"; chmod 755 "$W" "$W/Volumes" "$W/Volumes/T7"
CMDF="$APPD/deploy/macmini/Setup PhD Engineer.command"
sed -i 's/^remotelogin .*/remotelogin Off/' "$ST/systemsetup"
PHD_MACMINI_ROOT="$W" /bin/bash "$SETUP" facts > "$WORK/out-facts.txt" 2>&1 || true
grep -q "^disk	$W/Volumes/T7	T7 (apfs, [0-9]* GB free)	\$" "$WORK/out-facts.txt" && pass "facts: the APFS disk, with nothing against it" || fail "facts T7: $(cat "$WORK/out-facts.txt")"
grep -q "^disk	$W/Volumes/STICK_EXFAT	.*	STICK_EXFAT is formatted as exfat" "$WORK/out-facts.txt" && pass "facts: the exFAT disk, with the format check's message" || fail "facts exFAT"
grep -qx "tailscale	mini.tail-test.ts.net" "$WORK/out-facts.txt" && grep -qx "ssh-keys	yes" "$WORK/out-facts.txt" && grep -qx "remote-login	off" "$WORK/out-facts.txt" \
  && pass "facts: this Mac's Tailscale name, its SSH keys, Remote Login" || fail "facts: $(tr '\n' '|' < "$WORK/out-facts.txt")"

: > "$ST/opened"; rm -rf "$ST/opened-files"; : > "$ST/calls.log"
( export PHD_MACMINI_ROOT="$W" PHD_WIZARD_NODE="$NODE" PHD_WIZARD_IDLE_SECONDS=900; exec /bin/bash "$CMDF" ) > "$WORK/out-wizard.txt" 2>&1 < /dev/null &
WPID=$!
for _ in $(seq 1 150); do [ -s "$ST/opened" ] && break; sleep 0.2; done
OPENER="$(ls "$ST/opened-files"/*.html 2>/dev/null | head -n 1 || true)"
URL="$(sed -n 's/.*url=\([^"]*\)".*/\1/p' "$OPENER" 2>/dev/null | sed 's/&amp;/\&/g')"
WPORT="$(printf '%s' "$URL" | sed -n 's#^http://127.0.0.1:\([0-9]*\)/.*#\1#p')"; WKEYT="${URL##*t=}"
[ -n "$WPORT" ] && [ ${#WKEYT} -ge 40 ] && pass "the .command started the wizard on 127.0.0.1, and open got a file holding the address" || { fail "wizard did not start: $(tail -20 "$WORK/out-wizard.txt")"; }
check "the node runtime came through the checked download first" test -x "$W/opt/phd/runtime/node/bin/node"
check "the setup log names the wizard" grep -rq "The setup wizard" "$WORK/home/Library/Logs/PhDEngineer"
grep -qF "$WKEYT" "$ST/calls.log" "$WORK/out-wizard.txt" "$WORK/home/Library/Logs/PhDEngineer"/* 2>/dev/null && fail "the one-time key reached argv, the terminal or a log" || pass "the one-time key is in no command line, terminal output or log"
OPF="$(ls -d "$WORK/tmp"/phd-wizard-*/*.html 2>/dev/null | head -n 1 || true)"
[ -n "$OPF" ] && [ "$(meta "$OPF" | cut -d: -f3)" = 600 ] && [ "$(meta "$(dirname "$OPF")" | cut -d: -f3)" = 700 ] && pass "the file that carries the key is 600 in a 700 folder" || fail "opener file: $OPF $(meta "$OPF")"

hit() { curl --noproxy '*' -s -o "$WORK/wiz-body" -D "$WORK/wiz-head" -w '%{http_code}' "$@" || true; }
WB="http://127.0.0.1:$WPORT"; KH="x-phd-wizard-key: $WKEYT"
[ "$(hit "$WB/")" = 403 ] && pass "no key: refused" || fail "no key was accepted"
[ "$(hit "$WB/?t=not-the-key")" = 403 ] && pass "a wrong key: refused" || fail "a wrong key was accepted"
[ "$(hit -H "Host: evil.example:$WPORT" "$WB/?t=$WKEYT")" = 403 ] && pass "a foreign Host (DNS rebinding): refused, even with the key" || fail "foreign Host accepted"
[ "$(hit -H "Host: localhost:$WPORT" "$WB/?t=$WKEYT")" = 403 ] && pass "only the exact name 127.0.0.1:<port> is answered" || fail "localhost accepted"
[ "$(hit -H "$KH" -H "Origin: http://evil.example" "$WB/api/state")" = 403 ] && pass "a foreign Origin: refused" || fail "foreign Origin accepted"
[ "$(hit -H "$KH" -H "Sec-Fetch-Site: cross-site" "$WB/api/state")" = 403 ] && pass "an API call from another site: refused" || fail "cross-site API call accepted"
[ "$(hit "$WB/?t=$WKEYT")" = 200 ] && grep -q '<input type="radio" name="db" value="postgres">' "$WORK/wiz-body" && grep -q "Remote control" "$WORK/wiz-body" \
  && ! grep -q "@@" "$WORK/wiz-body" && pass "the page is served, with every step and PostgreSQL offered beside SQLite" || fail "page: $(head -c 300 "$WORK/wiz-body")"
grep -qi "^content-security-policy: default-src 'none'; script-src 'nonce-" "$WORK/wiz-head" && grep -qi "^referrer-policy: no-referrer" "$WORK/wiz-head" \
  && pass "the page has a nonce-only CSP and sends no referrer" || fail "page headers: $(cat "$WORK/wiz-head")"
for n in google_client_id google_client_secret github_client_id allowed_emails objects s3_bucket s3_access_key_id s3_secret_access_key proxy tunnel_token acme_email remote_login authorized_key screen_sharing port secrets; do
  grep -q "name=\"$n\"" "$WORK/wiz-body" || { fail "the page has no field $n"; continue; }
done; pass "every field flags.mjs reads is on the page"
[ "$(hit -H "$KH" "$WB/api/state")" = 200 ] && python3 -I - "$WORK/wiz-body" "$W" <<'PY' && pass "the state lists the disks (the exFAT one with its problem) and the Tailscale name" || fail "state: $(cat "$WORK/wiz-body")"
import json, sys
s = json.load(open(sys.argv[1])); w = sys.argv[2]
d = {x["path"]: x for x in s["disks"]}
assert d[w + "/Volumes/T7"]["problem"] == "", d
assert "formatted as exfat" in d[w + "/Volumes/STICK_EXFAT"]["problem"], d
assert s["tailscale"] == "mini.tail-test.ts.net" and s["sshKeys"] is True and s["remoteLogin"] == "off", s
PY

# The answers, as the page posts them. Secrets are made here and kept in a 600 file (never in an argv).
umask 077
GSEC="WizGoogleSecret-$(head -c 18 /dev/urandom | base64 | tr -dc A-Za-z0-9)"
AKEY="AKIAWIZ$(head -c 12 /dev/urandom | base64 | tr -dc A-Z0-9)"; ASEC="WizS3Secret/$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)"
printf '%s\n' "$GSEC" "$AKEY" "$ASEC" > "$WORK/wiz-secrets"
PKEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIWizardPhoneKey phone"
python3 -I - "$W" "$GSEC" "$AKEY" "$ASEC" "$PKEY" "$WORK" <<'PY'
import json, sys
w, gsec, akey, asec, pkey, work = sys.argv[1:7]
base = {"google_on": "on", "google_client_id": "123-abc.apps.googleusercontent.com", "google_client_secret": gsec, "db": "sqlite",
        "db_disk": "mac", "files_disk": w + "/Volumes/T7", "backups_disk": "mac", "objects": "fs", "proxy": "tailscale",
        "remote_login": "on", "authorized_key": pkey, "screen_sharing": "on", "secrets": "keychain"}
json.dump({"form": base}, open(work + "/wiz-plan.json", "w"))
bad = dict(base, db="mysql", files_disk=w + "/Volumes/STICK_EXFAT", proxy="tunnel", domain="not a host", authorized_key="command=x ssh-ed25519 AAAA")
json.dump({"form": bad}, open(work + "/wiz-bad.json", "w"))
s3 = dict(base, objects="s3", s3_bucket="phd-files", s3_region="eu-west-1", s3_access_key_id=akey, s3_secret_access_key=asec)
json.dump({"form": s3, "dryRun": True}, open(work + "/wiz-dry.json", "w"))
json.dump({"form": s3}, open(work + "/wiz-run.json", "w"))
PY
umask 022
post() { hit -H "$KH" -H "Origin: $WB" -H "content-type: application/json" --data-binary "@$1" "$WB$2"; }
[ "$(post "$WORK/wiz-plan.json" /api/plan)" = 200 ] && python3 -I - "$WORK/wiz-body" "$W" "$GSEC" "$PKEY" <<'PY' && pass "the answers become exactly these flags, and the secret stays out of the command" || fail "plan: $(cat "$WORK/wiz-body")"
import json, sys
p = json.load(open(sys.argv[1])); w, gsec, pkey = sys.argv[2:5]
want = ["--google-client-id", "123-abc.apps.googleusercontent.com", "--db", "sqlite", "--db-disk", "mac", "--files-disk", w + "/Volumes/T7",
        "--backups-disk", "mac", "--objects", "fs", "--proxy", "tailscale", "--remote-login", "on", "--authorized-key", pkey,
        "--screen-sharing", "on", "--secrets", "keychain"]
assert p["args"] == want, p["args"]
assert p["errors"] == [] and p["secretNames"] == ["GOOGLE_OAUTH_CLIENT_SECRET"], p
assert gsec not in json.dumps(p) and p["command"].startswith("bash deploy/macmini/setup.sh --google-client-id"), p
PY
[ "$(post "$WORK/wiz-bad.json" /api/plan)" = 200 ] && python3 -I - "$WORK/wiz-body" <<'PY' && pass "wrong answers come back by field: an unknown database, an exFAT disk, a bad address, a key with options" || fail "plan errors: $(cat "$WORK/wiz-body")"
import json, sys
p = json.load(open(sys.argv[1])); fields = {e["field"] for e in p["errors"]}
assert {"db", "files_disk", "domain", "authorized_key"} <= fields, fields
PY
[ "$(post "$WORK/wiz-bad.json" /api/run)" = 422 ] && pass "a run with wrong answers does not start" || fail "a bad run started"

cat > "$WORK/wiz-poll.py" <<'PY'
# Reads the run's output as the page does, and meanwhile looks at every process's argv and environment
# for the typed secrets: they must be in neither, at any moment of the run.
import json, os, sys, time, urllib.request
base, key, outfile, secfile = sys.argv[1:5]
secrets = [l.strip() for l in open(secfile) if l.strip()]
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
seen, text, frm, o = set(), "", 0, {}
end = time.time() + 900
while time.time() < end:
    for pid in os.listdir("/proc"):
        if not pid.isdigit() or int(pid) == os.getpid():
            continue
        for what in ("cmdline", "environ"):
            try:
                data = open(f"/proc/{pid}/{what}", "rb").read().decode("latin1")
            except OSError:
                continue
            if any(s in data for s in secrets):
                seen.add(f"{what} of {open(f'/proc/{pid}/cmdline','rb').read()[:80]!r}")
    req = urllib.request.Request(f"{base}/api/output?from={frm}", headers={"x-phd-wizard-key": key})
    o = json.load(opener.open(req, timeout=40))
    text += o["text"]; frm = o["next"]
    if o["done"]:
        break
open(outfile, "w").write(text)
print(json.dumps({"code": o.get("code"), "seen": sorted(seen)}))
PY
[ "$(post "$WORK/wiz-dry.json" /api/run)" = 202 ] && pass "Preview starts a dry run" || fail "dry run did not start: $(cat "$WORK/wiz-body")"
r="$(python3 -I "$WORK/wiz-poll.py" "$WB" "$WKEYT" "$WORK/wiz-dry.txt" "$WORK/wiz-secrets")"
case "$r" in *'"code": 0'*) pass "the dry run finished with 0";; *) fail "dry run: $r $(tail -15 "$WORK/wiz-dry.txt")";; esac
grep -q "DRY RUN: nothing will be changed" "$WORK/wiz-dry.txt" && grep -q "would ask for GOOGLE_OAUTH_CLIENT_SECRET" "$WORK/wiz-dry.txt" \
  && ! grep -q "secret wanted" "$WORK/wiz-dry.txt" && pass "the dry run shows the plan and asks for no secret" || fail "dry run output"
check "the dry run built nothing" test ! -e "$W/opt/phd/releases"
check "the dry run stored no secret" test ! -e "$ST/keychain/com.phdengineer.GOOGLE_OAUTH_CLIENT_SECRET"

[ "$(post "$WORK/wiz-run.json" /api/run)" = 202 ] && pass "Install starts the run" || fail "install did not start: $(cat "$WORK/wiz-body")"
r="$(python3 -I "$WORK/wiz-poll.py" "$WB" "$WKEYT" "$WORK/wiz-run.txt" "$WORK/wiz-secrets")"
case "$r" in *'"code": 0'*) pass "the wizard's install finished with 0";; *) fail "wizard install: $r"; tail -25 "$WORK/wiz-run.txt";; esac
case "$r" in *'"seen": []'*) pass "no typed secret was in any process's argv or environment during the run";; *) fail "a secret was seen: $r";; esac
cmp -s <(printf '%s' "$GSEC") "$ST/keychain/com.phdengineer.GOOGLE_OAUTH_CLIENT_SECRET" && cmp -s <(printf '%s' "$AKEY") "$ST/keychain/com.phdengineer.AWS_ACCESS_KEY_ID" \
  && cmp -s <(printf '%s' "$ASEC") "$ST/keychain/com.phdengineer.AWS_SECRET_ACCESS_KEY" && pass "each typed secret reached the store, unchanged" || fail "secrets in the store"
grep -q "secret wanted: GOOGLE_OAUTH_CLIENT_SECRET (from the setup wizard): sent" "$WORK/wiz-run.txt" && grep -q "stored GOOGLE_OAUTH_CLIENT_SECRET" "$WORK/wiz-run.txt" \
  && pass "setup.sh asked for each secret by name, and the wizard answered on its stdin" || fail "no secret request in the output"
no_secret_in "$ST/calls.log" "$WORK/out-wizard.txt" "$WORK/wiz-run.txt" "$WORK/home/Library/Logs" "$W" "$WORK/tmp" "$ST/opened-files" \
  && pass "no secret in argv, the terminal, the page's output, the logs, any file under the fake / or the temp folder" || fail "a secret leaked to a file"
check "phd.env: Google sign-in and the S3 bucket" sh -c "grep -qx 'GOOGLE_OAUTH_CLIENT_ID=123-abc.apps.googleusercontent.com' '$W/opt/phd/etc/phd.env' && grep -qx 'PHD_S3_BUCKET=phd-files' '$W/opt/phd/etc/phd.env'"
grep -qxF "$PKEY" "$WORK/home/.ssh/authorized_keys" && grep -qx "remotelogin On" "$ST/systemsetup" && pass "Remote Login on, with the key from the page" || fail "remote login via the wizard"
grep -q -- "-a System Settings" "$ST/opened" && pass "Screen Sharing: System Settings opened for the person step" || fail "System Settings not opened"
for _ in $(seq 1 120); do kill -0 "$WPID" 2>/dev/null || break; sleep 0.25; done
if kill -0 "$WPID" 2>/dev/null; then fail "the wizard did not close after the install"; kill "$WPID" 2>/dev/null || true
else wait "$WPID" && pass "the wizard closed by itself after the install, and the .command exited 0" || fail "the .command exited non-zero"; fi
grep -q "the setup has finished" "$WORK/out-wizard.txt" && pass "the Terminal says why it closed" || fail "no closing line"

PHD_MACMINI_ROOT="$W" PHD_WIZARD_IDLE_SECONDS=2 "$NODE" "$APPD/deploy/macmini/wizard/server.mjs" --setup "$SETUP" > "$WORK/out-idle.txt" 2>&1 &
IPID=$!
for _ in $(seq 1 60); do kill -0 "$IPID" 2>/dev/null || break; sleep 0.25; done
kill -0 "$IPID" 2>/dev/null && { fail "an idle wizard did not stop"; kill "$IPID"; } || { grep -q "nothing happened for a while" "$WORK/out-idle.txt" && pass "an idle wizard stops by itself" || fail "idle: $(cat "$WORK/out-idle.txt")"; }
fi

echo "== 14. PostgreSQL (--db postgres): Homebrew from its pinned installer, a cluster of our own on the database's disk"
# A Mac of its own, and fresh stand-ins for the keychain and launchd (the wizard's Mac above used them).
RP="$WORK/root-pg"; PP="$RP/opt/phd"; rm -rf "$RP" "$ST/keychain" "$ST/launchd" "$ST/pg" "$ST/pg-dump-fail" "$ST/pg-dump-garbage"
mkdir -p "$RP/Volumes/T7"; chmod 755 "$RP" "$RP/Volumes" "$RP/Volumes/T7"
PG_T7="$RP/Volumes/T7/PhDEngineer"
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup pg --db postgres --db-disk "$RP/Volumes/T7" --proxy tunnel --domain pg.example.test --yes --no-pull
[ "$RC" = 0 ] && pass "install with --db postgres exits 0" || { fail "postgres install (exit $RC)"; tail -30 "$WORK/out-pg.txt"; }
grep -q "^curl .*https://raw.githubusercontent.com/Homebrew/install/6096e4c85b4908be92dafd6e9a49633622a0003e/install.sh" "$ST/calls.log" \
  && grep -q "installed Homebrew" "$WORK/out-pg.txt" && pass "Homebrew came from its installer at the pinned commit, after the SHA-256 check" || fail "Homebrew install"
check "postgresql@17 installed with Homebrew" grep -q "^brew install postgresql@17" "$ST/calls.log"
grep -q "^initdb -D $PG_T7/pgdata -U nobody --auth-local=peer --auth-host=reject -E UTF8 --locale=C (as nobody)" "$ST/calls.log" \
  && pass "initdb ran as the service user: peer authentication, no TCP login, UTF-8" || fail "initdb: $(grep '^initdb' "$ST/calls.log")"
[ "$(meta "$PG_T7/pgdata")" = "nobody:nogroup:700" ] && pass "the cluster is on the database's disk, the service user's, 700" || fail "pgdata is $(meta "$PG_T7/pgdata")"
check "no cluster on the Mac's own disk when the database lives on T7" test ! -e "$PP/pgdata"
CONF="$PG_T7/pgdata/phd-engineer.conf"
[ "$(meta "$CONF")" = "nobody:nogroup:600" ] && grep -qx "listen_addresses = ''" "$CONF" && grep -qx "wal_sync_method = fsync_writethrough" "$CONF" \
  && grep -qx "unix_socket_directories = '$PP/run'" "$CONF" && grep -qx "unix_socket_permissions = 0700" "$CONF" \
  && pass "the server's settings: no TCP, a socket only the service user may open, fsync_writethrough" || fail "phd-engineer.conf: $(meta "$CONF") $(cat "$CONF" 2>/dev/null | tr '\n' '|')"
[ "$(grep -cx "include = 'phd-engineer.conf'" "$PG_T7/pgdata/postgresql.conf")" = 1 ] && pass "postgresql.conf includes them once" || fail "include line"
check "launchd: com.phdengineer.postgres loaded" test -f "$ST/launchd/com.phdengineer.postgres"
a="$(grep -n "launchctl bootstrap system .*com.phdengineer.postgres.plist" "$ST/calls.log" | head -n 1 | cut -d: -f1)"
b="$(grep -n "launchctl bootstrap system .*com.phdengineer.app.plist" "$ST/calls.log" | head -n 1 | cut -d: -f1)"
[ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ] && pass "the database server is started before the app" || fail "order of postgres and app ($a, $b)"
python3 -I - "$RP/Library/LaunchDaemons/com.phdengineer.postgres.plist" "$PP" <<'EOF' && pass "postgres plist: runs as the service user, kept alive, through the waiting wrapper, no secret" || fail "postgres plist"
import plistlib, sys
p = plistlib.load(open(sys.argv[1], "rb"))
assert p["UserName"] == "nobody" and p["KeepAlive"] is True and p["RunAtLoad"] is True, p
assert p["ProgramArguments"] == ["/bin/bash", sys.argv[2] + "/bin/phd-postgres.sh"], p
assert "EnvironmentVariables" not in p
EOF
grep -q "^createdb -h $PP/run -E UTF8 phd (as nobody)" "$ST/calls.log" && pass "the database phd was created, UTF-8, as the service user" || fail "createdb"
URL_WANT="postgresql://nobody@/phd?host=$PP/run"
[ "$(cat "$ST/keychain/com.phdengineer.PHD_DATABASE_URL" 2>/dev/null)" = "$URL_WANT" ] && pass "PHD_DATABASE_URL is in the keychain: the socket and the user, no password" || fail "PHD_DATABASE_URL: $(cat "$ST/keychain/com.phdengineer.PHD_DATABASE_URL" 2>/dev/null)"
for kv in PHD_DB_BACKEND=postgres PHD_PG_SCHEMA=phd "PHD_PG_BIN=$RP/opt/homebrew/opt/postgresql@17/bin" "PHD_PG_DATA=$PG_T7/pgdata" "PHD_DISK_DB=$RP/Volumes/T7"; do
  grep -qx "$kv" "$PP/etc/phd.env" && pass "phd.env has $kv" || fail "phd.env lacks $kv"
done
check "phd.env names no SQLite file and holds no database address" sh -c "! grep -Eq '^(PHD_SQLITE_FILE|PHD_DATABASE_URL)=' '$PP/etc/phd.env'"
no_secret_in "$RP" "$ST/calls.log" "$WORK/out-pg.txt" && pass "the database address is in the keychain only (no plist, setting, log or argv)" || fail "the database address leaked"
python3 -I - "$RP/Library/LaunchDaemons/com.phdengineer.store-backup.plist" "$RP" <<'EOF' && pass "the nightly backup knows it is PostgreSQL, where its tools and socket are" || fail "store-backup plist"
import plistlib, sys
e = plistlib.load(open(sys.argv[1], "rb"))["EnvironmentVariables"]
r = sys.argv[2]
assert e["PHD_DB_BACKEND"] == "postgres" and e["PHD_PG_BIN"] == r + "/opt/homebrew/opt/postgresql@17/bin", e
assert e["PHD_PG_SOCKET_DIR"] == r + "/opt/phd/run" and e["PHD_PG_SCHEMA"] == "phd", e
EOF
[ "$(meta "$PP/logs/postgres")" = "nobody:nogroup:750" ] && [ "$(meta "$PP/logs/postgres.launchd.log")" = "nobody:nogroup:640" ] \
  && pass "the server's log folder and its job's log are the service user's" || fail "logs: $(meta "$PP/logs/postgres") $(meta "$PP/logs/postgres.launchd.log")"
grep -q "Database   PostgreSQL 17, cluster $PG_T7/pgdata" "$WORK/out-pg.txt" && pass "the summary names PostgreSQL and its cluster" || fail "summary"
check "Time Machine excludes the live cluster on the disk" grep -qx "$PG_T7/pgdata" "$ST/tm-excluded"

: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup pg2 --yes --no-pull
[ "$RC" = 0 ] && grep -q "Done: 0 change(s)" "$WORK/out-pg2.txt" && pass "re-run on PostgreSQL: 0 changes" || { fail "postgres re-run (exit $RC)"; grep -E "✓|would|Done" "$WORK/out-pg2.txt" | head; }
grep -Eq '^(initdb|createdb|brew install)' "$ST/calls.log" && fail "the re-run initialised or installed again" || pass "the re-run neither installs nor initialises again"

sed -i 's/^wal_sync_method = .*/wal_sync_method = fsync/' "$CONF"; : > "$ST/kickstarts"
PHD_MACMINI_ROOT="$RP" run_setup pg3 --yes --no-pull
[ "$RC" = 0 ] && grep -qx "wal_sync_method = fsync_writethrough" "$CONF" && grep -q "kick com.phdengineer.postgres" "$ST/kickstarts" \
  && pass "a changed server setting is put back and the server restarted" || fail "drift (exit $RC): $(grep wal_sync "$CONF")"

PHD_MACMINI_ROOT="$RP" run_setup pgsql --db sqlite --yes --no-pull
[ "$RC" != 0 ] && grep -q "stores its data in postgres; switching to sqlite is a migration" "$WORK/out-pgsql.txt" && pass "changing the database after install is refused" || fail "db change (exit $RC)"
PHD_MACMINI_ROOT="$RP" /bin/bash "$SETUP" facts > "$WORK/out-pgfacts.txt" 2>&1 || true
grep -qx "previous	DB	postgres" "$WORK/out-pgfacts.txt" && pass "the wizard is told the database of the last install" || fail "facts: no DB"

echo 16 > "$PG_T7/pgdata/PG_VERSION"
PHD_MACMINI_ROOT="$RP" run_setup pgold --yes --no-pull
[ "$RC" != 0 ] && grep -q "is PostgreSQL 16 and this setup runs 17: upgrade it with pg_upgrade first" "$WORK/out-pgold.txt" && pass "a cluster of another major version is refused, with the way forward" || fail "old cluster (exit $RC)"
echo 17 > "$PG_T7/pgdata/PG_VERSION"

echo "== 14b. the nightly copy on PostgreSQL: pg_dump -Fc, read back with pg_restore -l"
pgb() { find "$PP/backups" -mindepth 1 -maxdepth 1 -name '20*' | sort; }
PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" backup-now > "$WORK/out-pgbackup.txt" 2>&1 && BK="$(sed -n 's/^backup ok: //p' "$WORK/out-pgbackup.txt")" \
  && [ -f "$BK/phd.dump" ] && (cd "$BK" && sha256sum -c --quiet SHA256SUMS) && pass "phdctl backup-now: a pg_dump archive, checksummed" || fail "pg backup: $(cat "$WORK/out-pgbackup.txt")"
grep -q "^pg_dump -h $PP/run -d phd -n phd -Fc -f .*/phd.dump (as nobody)" "$ST/calls.log" && grep -q "^pg_restore -l .*/phd.dump (as nobody)" "$ST/calls.log" \
  && pass "pg_dump ran as the service user over the socket, one schema, custom format; pg_restore read it back" || fail "pg_dump call: $(grep '^pg_' "$ST/calls.log" | tail -3)"
before="$(pgb)"
touch "$ST/pg-dump-fail"
PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" backup-now > /dev/null 2>&1 && fail "a failed pg_dump exited 0" || pass "a failed pg_dump exits non-zero"
rm -f "$ST/pg-dump-fail"; touch "$ST/pg-dump-garbage"
PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" backup-now > "$WORK/out-pggarbage.txt" 2>&1 && fail "an unreadable archive was kept" \
  || { grep -q "unreadable (pg_restore -l failed)" "$WORK/out-pggarbage.txt" && pass "an archive pg_restore cannot list is not a backup" || fail "garbage: $(cat "$WORK/out-pggarbage.txt")"; }
rm -f "$ST/pg-dump-garbage"
[ "$(pgb)" = "$before" ] && pass "the two failures left no folder and rotated nothing out" || fail "backups changed: $(pgb | tr '\n' ' ')"

echo "== 14c. the server's wrapper: waits for the database's disk, and stops PostgreSQL the fast way"
mv "$PG_T7/.phd-engineer" "$PG_T7/.away"; : > "$PP/logs/postgres.launchd.log"; rm -f "$ST/pg/running"
RC=0; timeout 60 sudo -n -u nobody env PHD_MACMINI_TEST=1 PHD_TEST_DISK_WAIT=0 PHD_MACMINI_ROOT="$RP" /bin/bash "$PP/bin/phd-postgres.sh" > /dev/null 2>&1 || RC=$?
[ "$RC" = 75 ] && grep -q "phd-postgres: waiting for the disk T7" "$PP/logs/postgres.launchd.log" && [ ! -f "$ST/pg/running" ] \
  && pass "with the disk away, the server does not start: it waits (exit 75, one log line)" || fail "disk wait (exit $RC): $(cat "$PP/logs/postgres.launchd.log")"
mv "$PG_T7/.away" "$PG_T7/.phd-engineer"; rm -f "$ST/pg/signal"
( sudo -n -u nobody env PHD_MACMINI_TEST=1 PHD_MACMINI_ROOT="$RP" /bin/bash "$PP/bin/phd-postgres.sh" > /dev/null 2>&1 ) &
for _ in $(seq 1 100); do [ -f "$ST/pg/running" ] && break; sleep 0.1; done
WR="$(pgrep -u nobody -f "$PP/bin/phd-postgres.sh" | head -n 1 || true)"
[ -f "$ST/pg/running" ] && [ -n "$WR" ] && pass "with the disk there, the server starts" || fail "server did not start"
[ -z "$WR" ] || kill -TERM "$WR"
for _ in $(seq 1 100); do [ -s "$ST/pg/signal" ] && break; sleep 0.1; done
wait 2>/dev/null || true
[ "$(cat "$ST/pg/signal" 2>/dev/null)" = SIGINT ] && pass "launchd's SIGTERM reaches PostgreSQL as SIGINT, its fast shutdown" || fail "signal: $(cat "$ST/pg/signal" 2>/dev/null)"
grep -q "phd-postgres: the server exited with status 0" "$PP/logs/postgres.launchd.log" && pass "the wrapper logs the server's end" || fail "no end line"

echo "== 14d. uninstall keeps the cluster; Homebrew stays"
PHD_MACMINI_ROOT="$RP" run_setup pgun uninstall --yes
[ "$RC" = 0 ] && pass "uninstall exits 0" || fail "pg uninstall (exit $RC)"
check "the postgres job is gone" test ! -f "$ST/launchd/com.phdengineer.postgres"
check "the cluster is kept" test -f "$PG_T7/pgdata/PG_VERSION"
grep -q "Homebrew and postgresql@17 stay installed" "$WORK/out-pgun.txt" && pass "it says Homebrew and postgresql@17 stay" || fail "no Homebrew note"

echo
echo "macmini harness: $PASS passed, $FAIL failed  (work folder: $WORK)"
[ "$FAIL" = 0 ]
