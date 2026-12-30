#!/bin/bash
# deploy/macmini/test/run.sh — runs deploy/macmini/setup.sh end to end on macOS against a fake "/"
# ($WORK/root) with stubs for system-changing commands (test/stubs/). It cannot prove real service
# behaviour (see deploy/macmini/README.md "Checked on a Mac"); it proves the script's logic: the plan, idempotency,
# file modes, that no secret ever reaches argv, a log or a plist, update, automatic rollback, uninstall.
#
#   /bin/bash deploy/macmini/test/run.sh --user      simulated identities, real file modes
#   sudo env PHD_WIZARD_NODE="$(command -v node)" /bin/bash deploy/macmini/test/run.sh
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
[ "$(/usr/bin/uname -s)" = Darwin ] || { echo "This harness requires macOS." >&2; exit 2; }
if [ "${1:-}" != --inside ]; then
  case "$#:${1:-}:$EUID" in
    0::0) mode=root ;;
    1:--user:0) echo "Run --user without sudo." >&2; exit 2 ;;
    1:--user:*) mode=user ;;
    *) echo "Use --user for simulated identities or sudo for real ownership checks." >&2; exit 2 ;;
  esac
  node="${PHD_WIZARD_NODE:-$(command -v node || true)}"
  [ -x "$node" ] || { echo "Set PHD_WIZARD_NODE to an executable Node path." >&2; exit 2; }
  # >>> Never accept a path from the caller. Purge and rollback must only see a fresh tree.
  WORK="$(mktemp -d /private/tmp/phd-macmini-test.XXXXXX)"
  trap 'rm -rf -- "$WORK"' EXIT
  mkdir -p "$WORK/home" "$WORK/tmp"
  echo "== Mac harness ($mode) in $WORK"
  # Detach the harness from the owner's terminal. Only the scripted prompt test gets a tty.
  /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$WORK/home" TMPDIR="$WORK/tmp" \
    LC_ALL=C GIT_CONFIG_NOSYSTEM=1 PHD_WIZARD_NODE="$node" \
    /usr/bin/python3 -I -c 'import subprocess,sys; sys.exit(subprocess.call(sys.argv[1:], start_new_session=True))' \
    /usr/bin/sandbox-exec -D "WORK=$WORK" -f "$SRC/test/kit.sb" \
    /bin/bash "$SRC/test/run.sh" --inside "$WORK" "$mode" </dev/null
  exit 0
fi
WORK="$2"; mode="$3"
[[ "$WORK" =~ ^/private/tmp/phd-macmini-test\.[A-Za-z0-9]{6}$ ]] || exit 2
[ -d "$WORK" ] && [ ! -L "$WORK" ] && [ -O "$WORK" ] && [ "$HOME" = "$WORK/home" ] || exit 2
# Refuse a direct invocation of the inner script. The profile denies the real service commands.
if /bin/launchctl version >/dev/null 2>&1; then echo "Missing sandbox" >&2; exit 2; fi
umask 022
[ "$mode" != root ] || chmod 711 "$WORK"
R="$WORK/root"; ST="$WORK/state"; FX="$WORK/fixtures"; REPO="$WORK/repo"; ORIGIN="$WORK/origin.git"
mkdir -p "$R" "$ST" "$FX" "$WORK/home/.ssh" "$WORK/tmp"; chmod 755 "$ST"; : > "$ST/calls.log"
mkdir "$ST/pg"; touch "$ST/curl-stdin.log"
if [ "$mode" = root ]; then
  chown nobody:nobody "$ST/pg" "$ST/curl-stdin.log"
  chgrp nobody "$ST/calls.log"; chmod 620 "$ST/calls.log"
fi
mkdir "$WORK/user-tools"
cp -R "$SRC/test/stubs" "$WORK/stubs"; chmod 755 "$WORK/stubs"/*; chmod 755 "$WORK/stubs"
if [ "$mode" = user ]; then
  echo "== Simulating sudo and ownership. Cross-account write protection requires the root run."
  for tool in id sudo chown stat install; do
    cp "$SRC/test/user-tool.sh" "$WORK/user-tools/$tool"
    chmod 755 "$WORK/user-tools/$tool"
    cp "$WORK/user-tools/$tool" "$WORK/stubs/$tool"
  done
  # Only for the kit, not for this file: what root opens with them is watched (section 17).
  for tool in cat cp cmp grep head tail tar sh sed awk mv ln tee touch mkdir chmod find; do cp "$WORK/user-tools/id" "$WORK/stubs/$tool"; done
else
  # Never exempt sudo from the sandbox. Only allow the three non-root fixture accounts.
  cp "$SRC/test/as-user.py" "$WORK/user-tools/sudo"
  chmod 755 "$WORK/user-tools/sudo"
  cp "$WORK/user-tools/sudo" "$WORK/stubs/sudo"
fi
export PATH="$WORK/user-tools:$PATH"
echo "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKeyOnly test@harness" > "$WORK/home/.ssh/authorized_keys"
PASS=0; FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$*"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$*"; }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi; }
meta() { stat -f '%Su:%Sg:%Lp' "$1" 2>/dev/null || echo missing; }

# ── fixtures: fake release archives with the checksums written into the repo's versions.env ─────────
mk() { mkdir -p "$1"; cat > "$1/$2"; chmod 755 "$1/$2"; }
mk "$FX/n/node-v26.15.1-darwin-arm64/bin" node <<'EOF'
#!/bin/sh
case "$1" in --version) echo v26.15.1; exit 0;; esac
# A program of the clone or of the release (a downloaded backup, section 15) is run by the real Node.
case "$*" in *"--import ./test/resolve-ts.mjs "*) exec "@@REAL_NODE@@" "$@";; esac
# The kit's own few lines that read the answer of the self-check (bin/phd-cron.sh).
case "$1" in -e) exec "@@REAL_NODE@@" "$@";; esac
if [ "${PHD_OBJECTS_BACKEND:-}" = gcs ]; then
  [ "${PHD_DATABASE_ELSEWHERE:-}" != 1 ] || echo "the service is told: a database elsewhere"
  [ "$PHD_GCS_BUCKET" = phd-google-files ] && [ -r "$GOOGLE_APPLICATION_CREDENTIALS" ] || exit 1
  echo "Google storage configuration reached the service"
  exit 0
fi
exec sleep 300
EOF
sed -i '' "s|@@REAL_NODE@@|$PHD_WIZARD_NODE|" "$FX/n/node-v26.15.1-darwin-arm64/bin/node"
mk "$FX/n/node-v26.15.1-darwin-arm64/bin" npm <<'EOF'
#!/bin/sh
case "$1" in
  ci) mkdir -p node_modules ;;
  run) [ "$2" = build ] || exit 1
       mkdir -p .next/standalone .next/static/chunks
       echo "// standalone server" > .next/standalone/server.js; echo "/* css */" > .next/static/chunks/a.css
       [ ! -f BROKEN ] || cp BROKEN .next/standalone/BROKEN
       # What a bad install script could leave for root: a link where root writes, and a program that runs as its owner.
       cp /usr/bin/true .next/standalone/as-owner && chmod 4777 .next/standalone/as-owner
       ln -s "${HOME%/root*/opt/phd/*}/home/by-root" .next/standalone/RELEASE ;;
esac
EOF
mk "$FX/c" cloudflared <<'EOF'
#!/bin/bash
S="$(cd "$(dirname "$0")/../../../../.." && pwd)/state"; T="$S/tunnels"; mkdir -p "$T"
printf 'cloudflared %s\n' "$*" >> "$S/calls.log"
[ "${1:-}" = --version ] && { echo "cloudflared version 2026.12.2 (built 2026-12-17)"; exit 0; }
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
tar -C "$FX/n" -cJf "$FX/node-v26.15.1-darwin-arm64.tar.xz" node-v26.15.1-darwin-arm64
tar -C "$FX/c" -czf "$FX/cloudflared-darwin-arm64.tgz" cloudflared
tar -C "$FX/k" -czf "$FX/caddy_2.11.9_mac_arm64.tar.gz" caddy
# Homebrew's installer (only with --db postgres): a stand-in that puts the brew stub where Homebrew would.
cat > "$FX/install.sh" <<'EOF'
#!/bin/bash
[ "${NONINTERACTIVE:-}" = 1 ] || { echo "the harness installer wants NONINTERACTIVE=1, as setup.sh sets it" >&2; exit 1; }
mkdir -p "$PHD_MACMINI_ROOT/opt/homebrew/bin" && cp "$PHD_MACMINI_STUBS/homebrew/brew" "$PHD_MACMINI_ROOT/opt/homebrew/bin/brew" && chmod 755 "$PHD_MACMINI_ROOT/opt/homebrew/bin/brew"
echo "==> Installation successful!"
EOF
sum() { /usr/bin/shasum -a 256 "$1" | awk '{print $1}'; }

# ── a clone with an origin, so `update` can pull ──────────────────────────────────────────────────────
git init -q --bare "$ORIGIN"; git clone -q "$ORIGIN" "$REPO" 2>/dev/null
APPD="$REPO/the-phd-engineer-project-dashboard"        # the app sits in a sub-folder, as in the real repository
mkdir -p "$APPD/deploy" "$APPD/server" "$APPD/src" "$APPD/scripts" "$APPD/test"
cp -R "$SRC" "$APPD/deploy/macmini"; rm -rf "$APPD/deploy/macmini/test"
# What loads a downloaded backup is the real thing (section 15).
cp -R "$SRC/../../src/lib" "$APPD/src/lib"; cp "$SRC/../../scripts/"backup-{check,restore}.mjs "$APPD/scripts/"; cp "$SRC/../../test/resolve-ts.mjs" "$APPD/test/"
cp "$SRC/../../test/fixtures/phd-backup-1.tar.gz" "$SRC/../../test/fixtures/phd-credentials-1.txt" "$FX/"
sed -i '' -e "s/^NODE_SHA256=.*/NODE_SHA256=$(sum "$FX/node-v26.15.1-darwin-arm64.tar.xz")/" \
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
export PHD_SERVICE_USER=nobody PHD_SERVICE_GROUP=nobody PHD_PROXY_USER=daemon PHD_PROXY_GROUP=daemon PHD_BUILD_USER=_www PHD_BUILD_GROUP=_www
export PHD_SQLITE3=/usr/bin/sqlite3 PHD_TEST_ADMIN=root PHD_MACMINI_HEALTH_WAIT=3
ROOT_GROUP="$(id -gn root)"
SETUP="$APPD/deploy/macmini/setup.sh"
P="$R/opt/phd"
run_setup() { # label args… → output in $WORK/out-<label>.txt, exit code in $RC
  local label="$1"; shift
  RC=0; /bin/bash "$SETUP" "$@" > "$WORK/out-$label.txt" 2>&1 < /dev/null || RC=$?
  sleep 0.3   # let tee finish
}
# A block of the guide, pasted as a person does it: into zsh, in the folder of the dashboard in the clone. The names of the pretend
# Mac take the place of those in the guide, and --yes that of the person at the Terminal.
mkdir "$WORK/terminal"; printf '#!/bin/bash\n[ "$1" = -u ] && exec "%s/user-tools/sudo" -n "$@"\nPHD_AS=root exec "$@"\n' "$WORK" > "$WORK/terminal/sudo"; chmod 755 "$WORK/terminal/sudo"
in_terminal() { # root of the Mac, command → its exit code
  ( cd "$APPD" && PHD_MACMINI_ROOT="$1" PATH="$WORK/terminal:$WORK/stubs:$PATH" /bin/zsh -f -c "$2" ) < /dev/null
}
guide_block() { # label, root of the Mac, the words above the block, the disk's name [T7], "back" for the other way → as run_setup
  local label="$1" root="$2" text; RC=0
  text="$(python3 -I -c '
import re, sys
guide, root, words, disk, way = sys.argv[1:]
block = re.search(re.escape(words) + r"\n\n```sh\n(.*?)```", open(guide).read(), re.S).group(1)
if way == "back":   # as the guide says it: without the first line, the two folders exchanged where it copies, mac for the disk
    lines = block.splitlines()[1:]
    lines = [re.sub(r"(/opt/phd/[^\"\x27]*)(.*?)(/Volumes/T7/[^\"\x27]*)", r"\3\2\1", l) if "ditto " in l or "sqlite3 " in l else l for l in lines]
    block = "\n".join(l.replace("\"/Volumes/T7\"", "mac") if "setup.sh" in l else l for l in lines)
print(block.replace("/opt/phd", root + "/opt/phd").replace("/Volumes/T7", root + "/Volumes/" + disk).replace("_phd", "nobody").replace("setup.sh ", "setup.sh --yes "))
' "$APPD/deploy/macmini/README.md" "$root" "$3" "${4:-T7}" "${5:-}")"
  in_terminal "$root" "$text" > "$WORK/out-$label.txt" 2>&1 || RC=$?
  sleep 0.3
}
secrets_now() { cat "$ST/keychain/"* 2>/dev/null; echo; cat "$ST/tunnels/"*.token 2>/dev/null; }
no_secret_in() { # files… — none contains any stored secret value
  local v f
  while IFS= read -r v; do [ ${#v} -ge 8 ] || continue
    for f in "$@"; do grep -rqF -f - "$f" <<< "$v" 2>/dev/null && { echo "secret found in $f"; return 1; }; done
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
# The second one takes the place of the first without a word, also for what was written before it.
bad="$(for f in "$SRC/setup.sh" "$SRC/update.sh" "$SRC"/bin/* "$SRC"/lib/*.sh "$SRC"/test/*.sh; do grep -o '^[a-z_0-9]*()' "$f" | sort | uniq -d | sed "s|^|$(basename "$f"): |"; done || true)"
[ -z "$bad" ] && pass "no script gives two functions one name" || { fail "two functions of one name:"; echo "$bad"; }
[ -x "$CMDFILE" ] && pass "Setup PhD Engineer.command is executable (Finder runs it on a double-click only then)" || fail "the .command file is not executable"
check "the wizard's JavaScript parses (node --check)" sh -c 'for f in "$1"/wizard/*.mjs "$1"/wizard/page.js; do "$2" --check "$f" || exit 1; done' _ "$SRC" "$PHD_WIZARD_NODE"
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
[ "$RC" = 0 ] && grep -q "would install Homebrew (its installer at commit 6096e4c85b49" "$WORK/out-drypg.txt" && grep -q "would install postgresql@19 with Homebrew" "$WORK/out-drypg.txt" \
  && grep -q "would create the PostgreSQL cluster in $R/opt/phd/pgdata" "$WORK/out-drypg.txt" \
  && pass "a dry run with --db postgres plans Homebrew, postgresql@19 and the cluster" || { fail "postgres dry run (exit $RC)"; tail -15 "$WORK/out-drypg.txt"; }
grep -q "would write $R/Library/LaunchDaemons/com.phdengineer.postgres.plist" "$WORK/out-drypg.txt" && pass "the postgres plist rendered and passed plutil -lint" || fail "postgres plist not rendered"
grep -Eq '^brew install|initdb' "$ST/calls.log" && fail "the dry run installed or initialised something" || pass "the dry run ran neither brew install nor initdb"

echo "== 4d. the question, answered at a terminal: database on this Mac, files on the SSD"
if command -v script >/dev/null 2>&1; then
  mkdir -p "$WORK/root-ask/Volumes/T7" "$WORK/root-ask/Volumes/STICK_EXFAT"
  { printf '0\n2\n0\n'; sleep 1; } | PHD_MACMINI_ROOT="$WORK/root-ask" script -q /dev/null /bin/bash -c "/bin/bash '$SETUP' --proxy tunnel --domain phd.example.test --dry-run" > "$WORK/out-ask.txt" 2>&1 || true
  grep -q "Where should the uploaded and created files live?" "$WORK/out-ask.txt" && pass "with a terminal, the setup asks where each kind of data lives" || fail "no question asked"
  grep -q "uploaded and created files: T7 (apfs" "$WORK/out-ask.txt" && grep -q "database: this Mac" "$WORK/out-ask.txt" \
    && pass "the answers are taken: database on this Mac, files on T7" || fail "answers: $(grep -E 'database:|files:' "$WORK/out-ask.txt" | tr '\n' ' ')"
fi

echo "== 5. install with an explicit SQLite choice"
: > "$ST/calls.log"
run_setup install --db sqlite --proxy tunnel --domain phd.example.test --files-disk "$R/Volumes/T7" --yes
[ "$RC" = 0 ] && pass "install exits 0" || { fail "install exit $RC"; tail -30 "$WORK/out-install.txt"; }
[ "$(meta "$P")" = "root:$ROOT_GROUP:755" ] && pass "/opt/phd root 755" || fail "/opt/phd is $(meta "$P")"
[ "$(meta "$P/data")" = "nobody:nobody:700" ] && pass "data/ is the service user's, 700" || fail "data/ is $(meta "$P/data")"
[ "$(meta "$P/etc/phd.env")" = "root:$ROOT_GROUP:644" ] && pass "phd.env root 644" || fail "phd.env is $(meta "$P/etc/phd.env")"
for kv in PHD_MODE=hosted HOSTNAME=127.0.0.1 PHD_CLIENT_IP_HEADER=cf-connecting-ip PHD_PUBLIC_URL=https://phd.example.test PHD_DB_BACKEND=sqlite PHD_DISK_DURABLE=1 PHD_SECRET_STORE=keychain; do
  grep -qx "$kv" "$P/etc/phd.env" && pass "phd.env has $kv" || fail "phd.env lacks $kv"
done
T7="$R/Volumes/T7/PhDEngineer"
check "files on the external disk: PHD_OBJECTS_DIR" grep -qx "PHD_OBJECTS_DIR=$T7/objects" "$P/etc/phd.env"
check "the wrapper knows which disk to wait for" grep -qx "PHD_DISK_FILES=$R/Volumes/T7" "$P/etc/phd.env"
check "the database stays on this Mac (no PHD_SQLITE_FILE)" sh -c "! grep -q '^PHD_SQLITE_FILE=' '$P/etc/phd.env'"
check "owners turned on for the disk" grep -q "diskutil enableOwnership $R/Volumes/T7" "$ST/calls.log"
[ "$(meta "$T7/.phd-engineer")" = "root:$ROOT_GROUP:644" ] && pass "the disk's marker file is root 644" || fail "marker is $(meta "$T7/.phd-engineer")"
[ "$(meta "$T7/objects")" = "nobody:nobody:700" ] && pass "the files folder on the disk is the service user's, 700" || fail "objects is $(meta "$T7/objects")"
check "the nightly copy reads the files from the disk" grep -q "<string>$T7/objects</string>" "$R/Library/LaunchDaemons/com.phdengineer.store-backup.plist"
( PHD_MACMINI_TEST=1 PHD_MACMINI_ROOT="$R"; . "$SRC/lib/common.sh"; . "$SRC/lib/disks.sh"
  disk_ready "$R/Volumes/T7" && mv "$T7/.phd-engineer" "$T7/.away" && ! disk_ready "$R/Volumes/T7"; rc=$?; mv "$T7/.away" "$T7/.phd-engineer"; exit $rc ) \
  && pass "a disk counts as ready only while its marker is there" || fail "disk_ready"
grep -q "waiting for the disk" "$SRC/bin/phd-start.sh" && grep -q "exit 75" "$SRC/bin/phd-start.sh" && pass "the app's wrapper waits for a missing disk instead of starting" || fail "no wait in phd-start.sh"
REL1="$(readlink "$P/current")"
[ -n "$REL1" ] && [ "$(meta "$P/$REL1")" = "root:$ROOT_GROUP:755" ] && pass "current → $REL1 (root 755)" || fail "current is '$REL1'"
check "the release has server.js and the body guard" test -f "$P/current/server.js" -a -f "$P/current/server/bodyGuard.cjs"
[ ! -e "$WORK/home/by-root" ] && [ ! -L "$P/current/RELEASE" ] && grep -q '^commit=' "$P/current/RELEASE" && [ "$(/usr/bin/stat -f %Mp%Lp "$P/current/as-owner")" = 0755 ] \
  && pass "what an install script left for root does nothing: a link in the place of RELEASE, a set-user-ID program (#card2006)" \
  || fail "left by the build: $(ls -l "$WORK/home/by-root" "$P/current/RELEASE" "$P/current/as-owner" 2>&1)"
if [ "$mode" = root ]; then
  check "the service user really runs as nobody" sh -c '[ "$(sudo -n -u nobody id -un)" = nobody ]'
  check "the service user can read its code" sudo -n -u nobody test -r "$P/current/server.js"
  sudo -n -u nobody touch "$P/current/x" 2>/dev/null && fail "the service user can write its code" || pass "the service user cannot write its code"
else
  echo "  skip real service-user write denial (requires root)"
fi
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
[ "$(meta "$P/etc/cloudflared/cert.pem")" = "root:$ROOT_GROUP:600" ] && pass "Cloudflare login cert root 600" || fail "cert.pem is $(meta "$P/etc/cloudflared/cert.pem")"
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
grep -q "Done: 0 change" "$WORK/out-install.txt" && fail "install reported 0 changes" || pass "install reported its changes"
# What a person reads who types the command (#card1918), from a folder that the service user may not enter.
mkdir -p "$WORK/home/private"; chmod 700 "$WORK/home/private"
self_check() { ( cd "$WORK/home/private" && "$P/bin/phdctl" check ) > "$WORK/out-check.txt" 2>&1; }
self_check && [ "$(cat "$WORK/out-check.txt")" = "  ✓ Database: Reached the database in 1 ms." ] && pass "phdctl check prints the lines of Settings → Cloud" || fail "phdctl check: $(cat "$WORK/out-check.txt")"
python3 -I - > "$ST/selfcheck.json" <<'EOF'
import json
folders = [{"prefix": f"folder-{i}/", "label": f"Folder {i}", "note": "What is kept in it, in one sentence.", "present": True} for i in range(30)]
print(json.dumps({"ok": False, "bucket": {"folders": folders}, "checks": [
  {"id": "db", "label": "Database", "state": "ok", "detail": "Reached the database in 1 ms."},
  {"id": "url", "label": "Public address", "state": "fail", "detail": "It is half of an address.", "fix": "Set PHD_PUBLIC_URL to the address people use."}]}))
EOF
if self_check; then fail "phdctl check exited 0 with a line that fails"
elif grep -qxF "  ✗ Public address: It is half of an address." "$WORK/out-check.txt" && grep -qxF "      → Set PHD_PUBLIC_URL to the address people use." "$WORK/out-check.txt" && ! grep -q '"checks"' "$WORK/out-check.txt"; then
  pass "phdctl check shows the line that fails and what to do about it, behind more than 2,000 bytes of other things"
else fail "phdctl check with a line that fails: $(cat "$WORK/out-check.txt")"; fi
echo "<html>an error page of a proxy</html>" > "$ST/selfcheck.json"
if self_check; then fail "phdctl check exited 0 without an answer of the app"
elif grep -q "setup failed: HTTP 503" "$WORK/out-check.txt" && grep -q "an error page of a proxy" "$WORK/out-check.txt"; then pass "an answer that is no list of checks is shown as it came"
else fail "phdctl check without a list: $(cat "$WORK/out-check.txt")"; fi
rm -f "$ST/selfcheck.json"
# Settings → Cloud counts the missed nights from the age of this folder. A month passes:
/usr/bin/touch -t 202612010317 "$P/backups"; born="$(/usr/bin/stat -f %B "$P/backups")"

run_setup movefiles --files-disk mac --yes --no-pull
[ "$RC" != 0 ] && grep -q "moving it to this Mac is README" "$WORK/out-movefiles.txt" && pass "moving the files off the disk by a flag is refused" || fail "move files (exit $RC)"

echo "== 6. the same command again changes nothing"
: > "$ST/calls.log"
run_setup again --yes
[ "$RC" = 0 ] && grep -q "Done: 0 change(s)" "$WORK/out-again.txt" && pass "re-run: 0 changes" || { fail "re-run (exit $RC)"; grep -E "✓|would|Done" "$WORK/out-again.txt" | head -20; }
grep -Eq 'launchctl (bootstrap|bootout|kickstart)' "$ST/calls.log" && fail "re-run restarted a service" || pass "re-run restarted nothing"
[ "$(/usr/bin/stat -f %B "$P/backups")" = "$born" ] && pass "the folder of the nightly copies keeps its age while its job is loaded, so failed nights still count" || fail "the backups folder was made anew under a loaded job"
rm -f "$ST/launchd/com.phdengineer.store-backup"   # the first run stopped before its last steps, long ago
run_setup late --yes --no-pull
[ "$RC" = 0 ] && [ "$(/usr/bin/stat -f %B "$P/backups")" -gt "$born" ] && [ "$(meta "$P/backups")" = "nobody:nobody:700" ] && [ -f "$ST/launchd/com.phdengineer.store-backup" ] \
  && pass "a setup that is finished later: the folder is as old as its job, and no night counts as missed (#card1918)" || fail "late setup (exit $RC): $(meta "$P/backups")"
check "the ledger of programs is there (root 644), with nothing from Homebrew on SQLite" sh -c "[ \"\$(stat -f '%Su:%Sg:%Lp' '$P/etc/programs.env')\" = 'root:$ROOT_GROUP:644' ] && ! grep -q '^[A-Z]' '$P/etc/programs.env'"

echo "== 6b. never downgrade a runtime: a newer one already linked is kept; an older one is replaced"
# As if an update from a newer checkout had installed node 99.0.0 and cloudflared 2027.1.0, and this
# (older) checkout then ran: both links stay, nothing is downloaded.
mkdir -p "$P/runtime/node-99.0.0/bin" "$P/runtime/cloudflared-2027.1.0"
cp "$P/runtime/node-26.15.1/bin/node" "$P/runtime/node-99.0.0/bin/node"; cp "$P/runtime/cloudflared-2026.12.2/cloudflared" "$P/runtime/cloudflared-2027.1.0/cloudflared"
ln -sfn node-99.0.0 "$P/runtime/node"; ln -sfn cloudflared-2027.1.0 "$P/runtime/cloudflared"
: > "$ST/calls.log"
run_setup newer --yes --no-pull
[ "$RC" = 0 ] && [ "$(readlink "$P/runtime/node")" = node-99.0.0 ] && [ "$(readlink "$P/runtime/cloudflared")" = cloudflared-2027.1.0 ] \
  && pass "newer node 99.0.0 and cloudflared 2027.1.0 links are kept" || { fail "no-downgrade (exit $RC): $(readlink "$P/runtime/node") $(readlink "$P/runtime/cloudflared")"; tail -10 "$WORK/out-newer.txt"; }
grep -q "runtime/node is node 99.0.0, newer than the 26.15.1 in versions.env: kept (never downgraded)" "$WORK/out-newer.txt" \
  && grep -q "runtime/cloudflared is cloudflared 2027.1.0, newer than the 2026.12.2 in versions.env: kept" "$WORK/out-newer.txt" \
  && pass "it says each was kept, and why" || fail "no 'kept' warning"
grep -Eq '^curl .*(nodejs.org|cloudflared-darwin)' "$ST/calls.log" && fail "a kept runtime was downloaded again" || pass "nothing was downloaded"
# An OLDER link (a kit from before the move to 26) is moved up to versions.env.
mkdir -p "$P/runtime/node-24.24.0/bin"; cp "$P/runtime/node-26.15.1/bin/node" "$P/runtime/node-24.24.0/bin/node"
ln -sfn node-24.24.0 "$P/runtime/node"; ln -sfn cloudflared-2026.12.2 "$P/runtime/cloudflared"
run_setup older --yes --no-pull
[ "$RC" = 0 ] && [ "$(readlink "$P/runtime/node")" = node-26.15.1 ] && grep -q "point runtime/node at node-26.15.1" "$WORK/out-older.txt" \
  && pass "an older node 24.24.0 link is moved up to 26.15.1" || fail "upgrade (exit $RC): $(readlink "$P/runtime/node")"
rm -rf "$P/runtime/node-99.0.0" "$P/runtime/cloudflared-2027.1.0" "$P/runtime/node-24.24.0"
( . "$SRC/lib/common.sh"; version_gt 26.15.1 26.9.0 && version_gt 2026.12.10 2026.12.2 && version_gt 19 17 && version_gt 26.15.0.1 26.15 \
    && ! version_gt 26.15 26.15.0 && ! version_gt 24.24.0 26.15.1 && ! version_gt 2026.12.2 2026.12.2 ) \
  && pass "version_gt compares part by part as numbers (26.15.1 > 26.9.0, 2026.12.10 > 2026.12.2), with no sort -V" || fail "version_gt"

echo "== 7. update to a new commit (backup, switch, restart)"
: > "$P/data/phd-store.sqlite"; chown nobody:nobody "$P/data/phd-store.sqlite"   # what the app would have made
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
grep -q "pre-update backup.*$P/backups/20" "$WORK/out-bad.txt" && grep -qE "load the pre-update backup: sudo $P/bin/phdctl restore 20[0-9]{6}T[0-9]{6}Z$" "$WORK/out-bad.txt" && pass "the rollback names the pre-update backup, and the command that loads it" || fail "the rollback does not name the pre-update backup"

echo "== 8b. a failed store backup leaves nothing that looks like a backup (critic addition)"
# As the service user, as launchd starts it.
cat > "$WORK/sqlite3-bad" <<'BAD'
#!/bin/bash
case "$2" in .backup*) d="${2#.backup \'}"; d="${d%\'}"; cp "$1" "$d" ;; *integrity_check*) echo "*** in database main: page 2 is never used" ;; esac
BAD
chmod 755 "$WORK/sqlite3-bad"
nb() { find "$P/backups" -mindepth 1 -maxdepth 1 -name '20*' | sort; }
before="$(nb)"
if PHD_MACMINI_TEST=1 PHD_SQLITE3="$WORK/sqlite3-bad" PHD_DATA_DIR="$P/data" PHD_BACKUP_DIR="$P/backups" PHD_BACKUP_KEEP=1 \
     PATH="$WORK/stubs:$PATH" sudo -n -E -u nobody /bin/bash "$APPD/deploy/macmini/bin/phd-store-backup.sh" > "$WORK/out-badbackup.txt" 2>&1; then
  fail "a backup that failed integrity_check exited 0"
else pass "a backup that failed integrity_check exits non-zero"; fi
[ "$(nb)" = "$before" ] && pass "it left no folder (no dated one, no .partial) and rotated nothing out" || { fail "backups changed: $(nb | tr '\n' ' ')"; }
echo "a file on the disk" > "$T7/objects/hello.txt"; chown nobody:nobody "$T7/objects/hello.txt"
PHD_MACMINI_TEST=1 PHD_SQLITE3=/usr/bin/sqlite3 PHD_DATA_DIR="$P/data" PHD_BACKUP_DIR="$P/backups" PHD_OBJECTS_DIR="$T7/objects" \
  PATH="$WORK/stubs:$PATH" sudo -n -E -u nobody /bin/bash "$APPD/deploy/macmini/bin/phd-store-backup.sh" > "$WORK/out-goodbackup.txt" 2>&1 && [ -z "$(find "$P/backups" -name '*.partial')" ] \
  && (cd "$(sed -n 's/^backup ok: //p' "$WORK/out-goodbackup.txt")" && /usr/bin/shasum -a 256 -c --quiet SHA256SUMS) \
  && pass "a good backup is renamed into place with a valid SHA256SUMS" || fail "good backup: $(cat "$WORK/out-goodbackup.txt")"
tar -tzf "$(sed -n 's/^backup ok: //p' "$WORK/out-goodbackup.txt")/objects.tar.gz" | grep -q "objects/hello.txt" \
  && pass "the nightly copy holds the files from the external disk" || fail "objects.tar.gz lacks the disk's files"
PHD_MACMINI_TEST=1 PHD_SQLITE3=/usr/bin/sqlite3 PHD_DATA_DIR="$P/data" PHD_BACKUP_DIR="$R/Volumes/GONE/PhDEngineer/backups" \
  PATH="$WORK/stubs:$PATH" sudo -n -E -u nobody /bin/bash "$APPD/deploy/macmini/bin/phd-store-backup.sh" > /dev/null 2>&1 \
  && fail "a backup onto a missing disk exited 0" || { [ ! -e "$R/Volumes/GONE" ] && pass "a backup onto a missing disk stops and creates nothing" || fail "a backup made a folder where the disk should be"; }

# The disk with the files is not connected (#card1919): no copy without them, and none that is called finished.
mv "$R/Volumes/T7" "$R/Volumes/T7-away"; before="$(nb)"
if "$P/bin/phdctl" backup-now > "$WORK/out-nodisk.txt" 2>&1; then fail "a backup without the disk of the files exited 0"
elif grep -qF "the files folder $T7/objects is not there (is its disk connected?)" "$WORK/out-nodisk.txt" && [ "$(nb)" = "$before" ]; then pass "without the disk of the files no copy is made, and it says why"
else fail "the disk of the files is away: $(cat "$WORK/out-nodisk.txt")"; fi
# The same disk as the one of the copies (#card2012): the answer to "what is wrong?" broke off at the line of the last copy.
cp -p "$P/etc/phd.env" "$WORK/phd.env.kept"
sed -i '' -e "s|^PHD_DISK_BACKUPS=.*|PHD_DISK_BACKUPS=$R/Volumes/T7|" -e "s|^PHD_BACKUP_DIR=.*|PHD_BACKUP_DIR=$T7/backups|" "$P/etc/phd.env"
RC=0; "$P/bin/phdctl" status > "$WORK/out-nodiskstatus.txt" 2>&1 || RC=$?
[ "$RC" = 0 ] && grep -q "^  backups disk   T7 NOT CONNECTED" "$WORK/out-nodiskstatus.txt" && grep -q "^  last backup    not known: the disk T7 is not connected$" "$WORK/out-nodiskstatus.txt" \
  && grep -q "^  disk free      ." "$WORK/out-nodiskstatus.txt" && grep -q "^  health         ok$" "$WORK/out-nodiskstatus.txt" && pass "without the disk of the copies, phdctl status names it and goes on to its last line" || fail "phdctl status without the disk (exit $RC): $(cat "$WORK/out-nodiskstatus.txt")"
cp -p "$WORK/phd.env.kept" "$P/etc/phd.env"
mv "$R/Volumes/T7-away" "$R/Volumes/T7"
printf 'postgresql://phd@db.example.test/phd\n' | "$P/bin/phdctl" secret-set PHD_DATABASE_URL > "$WORK/out-sqliteset.txt" 2>&1
grep -q "keeps its data in SQLite on this Mac" "$WORK/out-sqliteset.txt" && ! grep -q "phdctl restart" "$WORK/out-sqliteset.txt" \
  && pass "with SQLite, secret-set says that the app does not use the address of a PostgreSQL" || fail "secret-set with SQLite: $(cat "$WORK/out-sqliteset.txt")"
"$P/bin/phdctl" secret-delete PHD_DATABASE_URL > /dev/null 2>&1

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
sed -i '' 's/^remotelogin .*/remotelogin Off/' "$ST/systemsetup"; rm -f "$DROPIN"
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
sed -i '' 's/^remotelogin .*/remotelogin Off/' "$ST/systemsetup"; touch "$ST/no-fda"; : > "$ST/opened"
run_setup rlfda --remote-login on --yes --no-pull
[ "$RC" = 0 ] && grep -q "macOS did not turn Remote Login on" "$WORK/out-rlfda.txt" && grep -q -- "-a System Settings" "$ST/opened" \
  && pass "without Full Disk Access it says so and opens System Settings (no pretending)" || fail "no-FDA path (exit $RC)"
rm -f "$ST/no-fda"; sed -i '' 's/^remotelogin .*/remotelogin On/' "$ST/systemsetup"; : > "$ST/calls.log"
run_setup rloff --remote-login off --yes --no-pull
[ "$RC" = 0 ] && grep -qx "remotelogin Off" "$ST/systemsetup" && grep -q "systemsetup -f -setremotelogin off" "$ST/calls.log" \
  && pass "--remote-login off turns it off without a question" || fail "remote login off (exit $RC)"
sed -i '' 's/^remotelogin .*/remotelogin On/' "$ST/systemsetup"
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

echo "== 12b. --purge-data: a final backup outside /opt/phd first; any failure deletes nothing"
intact() { [ -f "$P/data/phd-store.sqlite" ] && [ -f "$T7/objects/hello.txt" ] && [ -s "$ST/keychain/com.phdengineer.PHD_SECRET" ] && [ -d "$ST/dscl/Users/nobody" ]; }
run_setup purgerel uninstall --purge-data --save-backup-to relative/dir --yes
[ "$RC" != 0 ] && grep -q "must be an absolute path" "$WORK/out-purgerel.txt" && intact && pass "a relative --save-backup-to is refused; nothing deleted" || fail "relative dir (exit $RC)"
run_setup purgein uninstall --purge-data --save-backup-to "$P/keep" --yes
[ "$RC" != 0 ] && grep -q "it is inside $P, which --purge-data deletes" "$WORK/out-purgein.txt" && intact && pass "a folder inside /opt/phd is refused; nothing deleted" || fail "inside /opt/phd (exit $RC)"
run_setup purgedisk uninstall --purge-data --save-backup-to "$T7/keep" --yes
[ "$RC" != 0 ] && grep -q "inside $T7, which --purge-data deletes" "$WORK/out-purgedisk.txt" && intact && pass "a folder inside the disk's PhDEngineer/ is refused; nothing deleted" || fail "inside the disk folder (exit $RC)"
ln -sfn "$P" "$WORK/sneaky"
run_setup purgelink uninstall --purge-data --save-backup-to "$WORK/sneaky/keep" --yes
[ "$RC" != 0 ] && grep -q "which --purge-data deletes" "$WORK/out-purgelink.txt" && intact && pass "a link that leads into /opt/phd is refused too" || fail "link into /opt/phd (exit $RC)"
rm -f "$WORK/sneaky"
# The store backup fails (integrity_check): the uninstall stops before the first deletion.
BKP="$WORK/home/PhDEngineer-backups"; rm -rf "$BKP"
PHD_SQLITE3="$WORK/sqlite3-bad" run_setup purgefail uninstall --purge-data --yes
[ "$RC" != 0 ] && grep -q "the store backup failed (above), so nothing was deleted" "$WORK/out-purgefail.txt" && intact && [ -d "$P" ] && [ -d "$T7" ] \
  && pass "a failed final backup stops the purge: data, files, secrets, users all still there" || { fail "failed backup (exit $RC)"; tail -8 "$WORK/out-purgefail.txt"; }
[ -z "$(ls -A "$BKP" 2>/dev/null)" ] && pass "and it leaves no half-made backup folder" || fail "left: $(ls -A "$BKP")"
# A copy that does not match its sums (the shasum stub is told to fail the check): nothing deleted, no .partial left.
touch "$ST/shasum-check-fails"
run_setup purgesum uninstall --purge-data --yes
rm -f "$ST/shasum-check-fails"
[ "$RC" != 0 ] && grep -q "the copy does not match its SHA256SUMS" "$WORK/out-purgesum.txt" && intact && [ -z "$(ls -A "$BKP" 2>/dev/null)" ] \
  && pass "a copy that fails shasum -c: stopped, the half-made copy removed, nothing deleted" || { fail "bad copy (exit $RC)"; tail -6 "$WORK/out-purgesum.txt"; }
# The real purge: the final backup goes to the default folder, owned by the admin (here: daemon).
# The secrets are noted first (root-only file): the purge deletes them, and the backup must hold none.
echo "keep me" > "$P/etc/power-before.txt"; rm -rf "$BKP"
( umask 077; secrets_now > "$WORK/secrets-before-purge" )
PHD_TEST_BACKUP_OWNER=daemon run_setup purge uninstall --purge-data --yes
[ "$RC" = 0 ] && pass "uninstall --purge-data exits 0" || { fail "purge (exit $RC)"; tail -10 "$WORK/out-purge.txt"; }
FB="$(sed -n 's/^Final backup: //p' "$WORK/out-purge.txt")"
case "$FB" in "$BKP"/20*Z-macmini) pass "the last line names the final backup folder: $FB";; *) fail "final backup line: '$FB'";; esac
[ -f "$FB/phd-store.sqlite" ] && [ -f "$FB/objects.tar.gz" ] && [ -f "$FB/etc/install.env" ] && [ -f "$FB/etc/power-before.txt" ] \
  && pass "it holds the database, the files, install.env and power-before.txt" || fail "final backup content: $(cd "$FB" 2>/dev/null && find . -type f | tr '\n' ' ')"
tar -tzf "$FB/objects.tar.gz" | grep -q "objects/hello.txt" && pass "the files from the external disk are in it" || fail "objects.tar.gz lacks hello.txt"
backupOwner=daemon
[ "$mode" = root ] || backupOwner="$(/usr/bin/id -un)"
bad="$(find "$FB" "$BKP" \( -type d ! -perm 700 \) -o \( -type f ! -perm 600 \) -o ! -user "$backupOwner" 2>/dev/null)"
[ -z "$bad" ] && pass "the copy is the admin's: folders 700, files 600" || fail "modes/owner: $bad"
(cd "$FB" && /usr/bin/shasum -a 256 -c --quiet SHA256SUMS) && grep -q "  ./etc/install.env$" "$FB/SHA256SUMS" && pass "SHA256SUMS checks every file, the two settings files too" || fail "SHA256SUMS"
leak=""; while IFS= read -r v; do [ ${#v} -ge 8 ] || continue; grep -rqF -f - "$FB" <<< "$v" && leak=1; done < "$WORK/secrets-before-purge"
[ -s "$WORK/secrets-before-purge" ] && [ -z "$leak" ] && [ "$(ls "$FB/etc" | tr '\n' ' ')" = "install.env power-before.txt " ] \
  && pass "no secret in the final backup (only install.env and power-before.txt from etc/)" || fail "a secret or another etc file is in the final backup"
rm -f "$WORK/secrets-before-purge"
check "no .partial folder left" sh -c "! ls -d '$BKP'/*.partial 2>/dev/null"
a="$(grep -n "final backup in" "$WORK/out-purge.txt" | head -n 1 | cut -d: -f1)"; b="$(grep -n "delete secret\|delete $P" "$WORK/out-purge.txt" | head -n 1 | cut -d: -f1)"
[ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ] && pass "the backup was finished before the first deletion" || fail "order ($a, $b)"
check "/opt/phd gone" test ! -e "$P"
check "the data folder on the external disk is gone too" test ! -e "$T7"
check "the rest of the external disk is untouched" test -d "$R/Volumes/T7"
check "keychain items gone" sh -c "! ls '$ST/keychain'/com.phdengineer.* 2>/dev/null"
check "service users gone" test ! -e "$ST/dscl/Users/nobody"

echo "== 13. the setup wizard: Setup PhD Engineer.command → setup.sh wizard → wizard/server.mjs, driven with curl"
NODE="$PHD_WIZARD_NODE"
if [ -z "$NODE" ]; then fail "node is needed for the wizard checks (any recent Node; the Mac uses the pinned one)"; else
W="$WORK/root-wiz"; rm -rf "$W"; mkdir -p "$W/Volumes/T7" "$W/Volumes/STICK_EXFAT"; chmod 755 "$W" "$W/Volumes" "$W/Volumes/T7"
CMDF="$APPD/deploy/macmini/Setup PhD Engineer.command"
sed -i '' 's/^remotelogin .*/remotelogin Off/' "$ST/systemsetup"
PHD_MACMINI_ROOT="$W" /bin/bash "$SETUP" facts > "$WORK/out-facts.txt" 2>&1 || true
grep -q "^disk	$W/Volumes/T7	T7 (apfs, [0-9]* GB free)	\$" "$WORK/out-facts.txt" && pass "facts: the APFS disk, with nothing against it" || fail "facts T7: $(cat "$WORK/out-facts.txt")"
grep -q "^disk	$W/Volumes/STICK_EXFAT	.*	STICK_EXFAT is formatted as exfat" "$WORK/out-facts.txt" && pass "facts: the exFAT disk, with the format check's message" || fail "facts exFAT"
grep -qx "tailscale	mini.tail-test.ts.net" "$WORK/out-facts.txt" && grep -qx "ssh-keys	yes" "$WORK/out-facts.txt" && grep -qx "remote-login	off" "$WORK/out-facts.txt" \
  && pass "facts: this Mac's Tailscale name, its SSH keys, Remote Login" || fail "facts: $(tr '\n' '|' < "$WORK/out-facts.txt")"

# The page that the wizard gave to the browser, as soon as it is there. >>> Not as soon as `open` was called: its stand-in notes
# that first and copies the page after it, and on a busy Mac the page was looked for between the two.
opened_page() {
  local f
  for _ in $(seq 1 150); do f="$(ls "$ST/opened-files"/*.html 2>/dev/null | head -n 1 || true)"; [ -s "$f" ] && { printf '%s' "$f"; return 0; }; sleep 0.2; done
  return 1
}
: > "$ST/opened"; rm -rf "$ST/opened-files"; : > "$ST/calls.log"
( export PHD_MACMINI_ROOT="$W" PHD_WIZARD_NODE="$NODE" PHD_WIZARD_IDLE_SECONDS=900; exec /bin/bash "$CMDF" ) > "$WORK/out-wizard.txt" 2>&1 < /dev/null &
WPID=$!
umask 077
OPENER="$(opened_page)" || { fail "wizard opener missing"; exit 1; }
URL="$(sed -n 's/.*url=\([^"]*\)".*/\1/p' "$OPENER" 2>/dev/null | sed 's/&amp;/\&/g')"
WPORT="$(printf '%s' "$URL" | sed -n 's#^http://127.0.0.1:\([0-9]*\)/.*#\1#p')"; WKEYT="${URL##*t=}"
[ -n "$WPORT" ] && [ ${#WKEYT} -ge 40 ] && pass "the .command started the wizard on 127.0.0.1, and open got a file holding the address" || { fail "wizard did not start"; exit 1; }
printf '%s\n' "$WKEYT" > "$WORK/wiz-key"
check "the node runtime came through the checked download first" test -x "$W/opt/phd/runtime/node/bin/node"
check "the setup log names the wizard" grep -rq "The setup wizard" "$WORK/home/Library/Logs/PhDEngineer"
grep -qF -f "$WORK/wiz-key" "$ST/calls.log" "$WORK/out-wizard.txt" "$WORK/home/Library/Logs/PhDEngineer"/* 2>/dev/null && fail "the one-time key reached argv, the terminal or a log" || pass "the one-time key is in no command line, terminal output or log"
OPF="$(ls -d "$WORK/tmp"/phd-wizard-*/*.html 2>/dev/null | head -n 1 || true)"
[ -n "$OPF" ] && [ "$(meta "$OPF" | cut -d: -f3)" = 600 ] && [ "$(meta "$(dirname "$OPF")" | cut -d: -f3)" = 700 ] && pass "the file that carries the key is 600 in a 700 folder" || fail "opener file: $OPF $(meta "$OPF")"

hit() { curl --noproxy '*' -s -o "$WORK/wiz-body" -D "$WORK/wiz-head" -w '%{http_code}' "$@" || true; }
WB="http://127.0.0.1:$WPORT"
# Use curl's stdin for both forms of the one-time key. Never put it on a command line.
keyed_hit() { printf 'header = "x-phd-wizard-key: %s"\n' "$WKEYT" | hit -K - "$@"; }
page_hit() { printf 'url = "%s/?t=%s"\n' "$WB" "$WKEYT" | hit -K - "$@"; }
[ "$(hit "$WB/")" = 403 ] && pass "no key: refused" || fail "no key was accepted"
[ "$(hit "$WB/?t=not-the-key")" = 403 ] && pass "a wrong key: refused" || fail "a wrong key was accepted"
[ "$(page_hit -H "Host: evil.example:$WPORT")" = 403 ] && pass "a foreign Host (DNS rebinding): refused, even with the key" || fail "foreign Host accepted"
[ "$(page_hit -H "Host: localhost:$WPORT")" = 403 ] && pass "only the exact name 127.0.0.1:<port> is answered" || fail "localhost accepted"
[ "$(keyed_hit -H "Origin: http://evil.example" "$WB/api/state")" = 403 ] && pass "a foreign Origin: refused" || fail "foreign Origin accepted"
[ "$(keyed_hit -H "Sec-Fetch-Site: cross-site" "$WB/api/state")" = 403 ] && pass "an API call from another site: refused" || fail "cross-site API call accepted"
[ "$(page_hit)" = 200 ] && grep -q '<input type="radio" name="db" value="postgres" checked>' "$WORK/wiz-body" && grep -q "Remote control" "$WORK/wiz-body" \
  && ! grep -q "@@" "$WORK/wiz-body" && pass "the page is served, with every step and PostgreSQL selected by default" || fail "page: $(head -c 300 "$WORK/wiz-body")"
grep -qi "^content-security-policy: default-src 'none'; script-src 'nonce-" "$WORK/wiz-head" && grep -qi "^referrer-policy: no-referrer" "$WORK/wiz-head" \
  && pass "the page has a nonce-only CSP and sends no referrer" || fail "page headers: $(cat "$WORK/wiz-head")"
for n in google_client_id google_client_secret github_client_id allowed_emails objects gcs_bucket gcs_credentials s3_bucket s3_access_key_id s3_secret_access_key proxy tunnel_token acme_email remote_login authorized_key screen_sharing port secrets; do
  grep -q "name=\"$n\"" "$WORK/wiz-body" || { fail "the page has no field $n"; continue; }
done; pass "every field flags.mjs reads is on the page"
[ "$(keyed_hit "$WB/api/state")" = 200 ] && python3 -I - "$WORK/wiz-body" "$W" <<'PY' && pass "the state lists the disks (the exFAT one with its problem) and the Tailscale name" || fail "state: $(cat "$WORK/wiz-body")"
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
python3 -I - "$W" "$PKEY" "$WORK" <<'PY'
import json, sys
w, pkey, work = sys.argv[1:4]
gsec, akey, asec = open(work + "/wiz-secrets").read().splitlines()
base = {"google_on": "on", "google_client_id": "123-abc.apps.googleusercontent.com", "google_client_secret": gsec, "db": "postgres",
        "db_disk": "mac", "files_disk": w + "/Volumes/T7", "backups_disk": "mac", "objects": "fs", "proxy": "tailscale",
        "remote_login": "on", "authorized_key": pkey, "screen_sharing": "on", "secrets": "keychain"}
json.dump({"form": base}, open(work + "/wiz-plan.json", "w"))
bad = dict(base, db="mysql", files_disk=w + "/Volumes/STICK_EXFAT", proxy="tunnel", domain="not a host", authorized_key="command=x ssh-ed25519 AAAA")
json.dump({"form": bad}, open(work + "/wiz-bad.json", "w"))
s3 = dict(base, objects="utho", s3_bucket="phd-files", s3_access_key_id=akey, s3_secret_access_key=asec)
json.dump({"form": s3, "dryRun": True}, open(work + "/wiz-dry.json", "w"))
json.dump({"form": s3}, open(work + "/wiz-run.json", "w"))
PY
umask 022
post() { keyed_hit -H "Origin: $WB" -H "content-type: application/json" --data-binary "@$1" "$WB$2"; }
[ "$(post "$WORK/wiz-plan.json" /api/plan)" = 200 ] && python3 -I - "$WORK/wiz-body" "$W" "$WORK/wiz-secrets" "$PKEY" <<'PY' && pass "the answers become exactly these flags, and the secret stays out of the command" || fail "plan: $(cat "$WORK/wiz-body")"
import json, sys
p = json.load(open(sys.argv[1])); w, secfile, pkey = sys.argv[2:5]
gsec = open(secfile).readline().strip()
want = ["--google-client-id", "123-abc.apps.googleusercontent.com", "--db", "postgres", "--db-disk", "mac", "--files-disk", w + "/Volumes/T7",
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
# Reads output as the page does. macOS exposes every process's argv through ps, but not another
# process's environment; the test reports that boundary rather than claiming an environment scan.
import json, os, sys, time, urllib.request
import subprocess
base, keyfile, outfile, secfile = sys.argv[1:5]
key = open(keyfile).read().strip()
secrets = [l.strip() for l in open(secfile) if l.strip()]
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
seen, text, frm, o = set(), "", 0, {}
end = time.time() + 900
while time.time() < end:
    listing = subprocess.check_output(["/bin/ps", "-axww", "-o", "pid=,command="], text=True, errors="replace")
    if not listing.strip():
        raise RuntimeError("ps returned no process information")
    for line in listing.splitlines():
        if key in line or any(s in line for s in secrets):
            seen.add(line.split(maxsplit=1)[0])
    req = urllib.request.Request(f"{base}/api/output?from={frm}", headers={"x-phd-wizard-key": key})
    o = json.load(opener.open(req, timeout=40))
    text += o["text"]; frm = o["next"]
    if o["done"]:
        break
open(outfile, "w").write(text)
print(json.dumps({"code": o.get("code"), "seen": sorted(seen), "environmentScan": "unsupported on macOS"}))
PY
[ "$(post "$WORK/wiz-dry.json" /api/run)" = 202 ] && pass "Preview starts a dry run" || fail "dry run did not start: $(cat "$WORK/wiz-body")"
r="$(python3 -I "$WORK/wiz-poll.py" "$WB" "$WORK/wiz-key" "$WORK/wiz-dry.txt" "$WORK/wiz-secrets")"
case "$r" in *'"code": 0'*) pass "the dry run finished with 0";; *) fail "dry run: $r $(tail -15 "$WORK/wiz-dry.txt")";; esac
case "$r" in *'"seen": []'*) pass "no wizard key or typed secret in preview process arguments";; *) fail "preview process argument leak: $r";; esac
grep -q "DRY RUN: nothing will be changed" "$WORK/wiz-dry.txt" && grep -q "would ask for GOOGLE_OAUTH_CLIENT_SECRET" "$WORK/wiz-dry.txt" \
  && ! grep -q "secret wanted" "$WORK/wiz-dry.txt" && pass "the dry run shows the plan and asks for no secret" || fail "dry run output"
check "the dry run built nothing" test ! -e "$W/opt/phd/releases"
check "the dry run stored no secret" test ! -e "$ST/keychain/com.phdengineer.GOOGLE_OAUTH_CLIENT_SECRET"

[ "$(post "$WORK/wiz-run.json" /api/run)" = 202 ] && pass "Install starts the run" || fail "install did not start: $(cat "$WORK/wiz-body")"
r="$(python3 -I "$WORK/wiz-poll.py" "$WB" "$WORK/wiz-key" "$WORK/wiz-run.txt" "$WORK/wiz-secrets")"
case "$r" in *'"code": 0'*) pass "the wizard's install finished with 0";; *) fail "wizard install: $r"; tail -25 "$WORK/wiz-run.txt";; esac
case "$r" in *'"seen": []'*) pass "no typed secret was in process argv (macOS hides other processes' environments)";; *) fail "a secret was seen: $r";; esac
cmp -s <(printf '%s' "$GSEC") "$ST/keychain/com.phdengineer.GOOGLE_OAUTH_CLIENT_SECRET" && cmp -s <(printf '%s' "$AKEY") "$ST/keychain/com.phdengineer.AWS_ACCESS_KEY_ID" \
  && cmp -s <(printf '%s' "$ASEC") "$ST/keychain/com.phdengineer.AWS_SECRET_ACCESS_KEY" && pass "each typed secret reached the store, unchanged" || fail "secrets in the store"
grep -q "secret wanted: GOOGLE_OAUTH_CLIENT_SECRET (from the setup wizard): sent" "$WORK/wiz-run.txt" && grep -q "stored GOOGLE_OAUTH_CLIENT_SECRET" "$WORK/wiz-run.txt" \
  && pass "setup.sh asked for each secret by name, and the wizard answered on its stdin" || fail "no secret request in the output"
no_secret_in "$ST/calls.log" "$WORK/out-wizard.txt" "$WORK/wiz-run.txt" "$WORK/home/Library/Logs" "$W" "$WORK/tmp" "$ST/opened-files" \
  && pass "no secret in argv, the terminal, the page's output, the logs, any file under the fake / or the temp folder" || fail "a secret leaked to a file"
check "the wizard installed PostgreSQL" grep -qx PHD_DB_BACKEND=postgres "$W/opt/phd/etc/phd.env"
check "Utho uses the Noida S3 endpoint" grep -qxF 'PHD_S3_ENDPOINT=https://innoida.utho.io' "$W/opt/phd/etc/phd.env"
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
RP="$WORK/root-pg"; PP="$RP/opt/phd"; rm -rf "$RP" "$ST/keychain" "$ST/launchd" "$ST/pg"/* "$ST/pg-dump-fail" "$ST/pg-dump-garbage"
mkdir -p "$RP/Volumes/T7"; chmod 755 "$RP" "$RP/Volumes" "$RP/Volumes/T7"
PG_T7="$RP/Volumes/T7/PhDEngineer"
: > "$ST/calls.log"
ADC="$WORK/Google credentials.json"
printf '%s\n' '{"type":"authorized_user"}' > "$ADC"
PHD_MACMINI_ROOT="$RP" run_setup badadc --objects gcs --gcs-bucket phd-google-files --gcs-credentials "$ADC" --yes --no-pull
[ "$RC" != 0 ] && [ ! -e "$PP" ] && pass "Google storage refuses the wrong credential type before install" || fail "invalid Google configuration"
printf '%s\n' '{"type":"external_account","audience":"test-only","token_url":"https://sts.googleapis.com/v1/token","subject_token_type":"fixture","credential_source":{"file":"/nonexistent/test-only"}}' > "$ADC"
PHD_MACMINI_ROOT="$RP" run_setup pg --objects gcs --gcs-bucket phd-google-files --gcs-credentials "$ADC" --db-disk "$RP/Volumes/T7" --proxy tunnel --domain pg.example.test --yes --no-pull
[ "$RC" = 0 ] && pass "the default PostgreSQL install exits 0" || { fail "postgres install (exit $RC)"; tail -30 "$WORK/out-pg.txt"; }
grep -q "^curl .*https://raw.githubusercontent.com/Homebrew/install/6096e4c85b4908be92dafd6e9a49633622a0003e/install.sh" "$ST/calls.log" \
  && grep -q "installed Homebrew" "$WORK/out-pg.txt" && pass "Homebrew came from its installer at the pinned commit, after the SHA-256 check" || fail "Homebrew install"
check "Google storage selected" grep -qx PHD_OBJECTS_BACKEND=gcs "$PP/etc/phd.env"
check "the Google bucket is passed" grep -qx PHD_GCS_BUCKET=phd-google-files "$PP/etc/phd.env"
[ "$(meta "$PP/etc/gcs-adc.json")" = "root:nobody:640" ] && cmp -s "$ADC" "$PP/etc/gcs-adc.json" \
  && pass "ADC is a private copy for the service group" || fail "Google credential copy"
rm -f "$ADC"
if PHD_MACMINI_ROOT="$RP" /bin/bash "$PP/bin/phd-start.sh" > "$WORK/gcs-start.log" 2>&1 && grep -q "Google storage configuration reached" "$PP/logs/app.log"; then
  pass "the dashboard process gets the Google bucket and can read the credentials"
else fail "Google service configuration"; tail -5 "$WORK/gcs-start.log"; fi
if grep -qF "token_url" "$WORK/out-pg.txt" "$ST/calls.log" "$PP/etc/install.env" "$PP/etc/phd.env" "$RP"/Library/LaunchDaemons/*.plist; then
  fail "Google credentials reached public settings or logs"
else pass "no Google credential contents in settings, logs or plists"; fi
PHD_MACMINI_ROOT="$RP" run_setup otherbucket --gcs-bucket other-bucket --yes --no-pull
[ "$RC" != 0 ] && grep -q "migrate the files" "$WORK/out-otherbucket.txt" && pass "a bucket change stops before setup" || fail "bucket change accepted"
check "postgresql@19 installed with Homebrew" grep -q "^brew install postgresql@19" "$ST/calls.log"
grep -q "^initdb -D $PG_T7/pgdata -U nobody --auth-local=peer --auth-host=reject -E UTF8 --locale=C (as nobody)" "$ST/calls.log" \
  && pass "initdb ran as the service user: peer authentication, no TCP login, UTF-8" || fail "initdb: $(grep '^initdb' "$ST/calls.log")"
[ "$(meta "$PG_T7/pgdata")" = "nobody:nobody:700" ] && pass "the cluster is on the database's disk, the service user's, 700" || fail "pgdata is $(meta "$PG_T7/pgdata")"
check "no cluster on the Mac's own disk when the database lives on T7" test ! -e "$PP/pgdata"
CONF="$PG_T7/pgdata/phd-engineer.conf"
[ "$(meta "$CONF")" = "nobody:nobody:600" ] && grep -qx "listen_addresses = ''" "$CONF" && grep -qx "wal_sync_method = fsync_writethrough" "$CONF" \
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
for kv in PHD_DB_BACKEND=postgres PHD_PG_SCHEMA=phd "PHD_PG_BIN=$RP/opt/homebrew/opt/postgresql@19/bin" "PHD_PG_DATA=$PG_T7/pgdata" "PHD_DISK_DB=$RP/Volumes/T7"; do
  grep -qx "$kv" "$PP/etc/phd.env" && pass "phd.env has $kv" || fail "phd.env lacks $kv"
done
check "phd.env names no SQLite file and holds no database address" sh -c "! grep -Eq '^(PHD_SQLITE_FILE|PHD_DATABASE_URL)=' '$PP/etc/phd.env'"
no_secret_in "$RP" "$ST/calls.log" "$WORK/out-pg.txt" && pass "the database address is in the keychain only (no plist, setting, log or argv)" || fail "the database address leaked"
python3 -I - "$RP/Library/LaunchDaemons/com.phdengineer.store-backup.plist" "$RP" <<'EOF' && pass "the nightly backup knows it is PostgreSQL, where its tools and socket are" || fail "store-backup plist"
import plistlib, sys
e = plistlib.load(open(sys.argv[1], "rb"))["EnvironmentVariables"]
r = sys.argv[2]
assert e["PHD_DB_BACKEND"] == "postgres" and e["PHD_PG_BIN"] == r + "/opt/homebrew/opt/postgresql@19/bin", e
assert e["PHD_PG_SOCKET_DIR"] == r + "/opt/phd/run" and e["PHD_PG_SCHEMA"] == "phd", e
EOF
[ "$(meta "$PP/logs/postgres")" = "nobody:nobody:750" ] && [ "$(meta "$PP/logs/postgres.launchd.log")" = "nobody:nobody:640" ] \
  && pass "the server's log folder and its job's log are the service user's" || fail "logs: $(meta "$PP/logs/postgres") $(meta "$PP/logs/postgres.launchd.log")"
grep -q "Database   PostgreSQL 19 (postgresql@19), cluster $PG_T7/pgdata" "$WORK/out-pg.txt" && pass "the summary names PostgreSQL and its cluster" || fail "summary"
check "Time Machine excludes the live cluster on the disk" grep -qx "$PG_T7/pgdata" "$ST/tm-excluded"

: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup pg2 --yes --no-pull
[ "$RC" = 0 ] && grep -q "Done: 0 change(s)" "$WORK/out-pg2.txt" && pass "re-run on PostgreSQL: 0 changes" || { fail "postgres re-run (exit $RC)"; grep -E "✓|would|Done" "$WORK/out-pg2.txt" | head; }
grep -Eq '^(initdb|createdb|brew install)' "$ST/calls.log" && fail "the re-run initialised or installed again" || pass "the re-run neither installs nor initialises again"

# The app's account may write in this folder. A link where the setup has its draft would give it any folder of the Mac.
mkdir "$WORK/home/system"; ln -s "$WORK/home/system" "$CONF.phd-new"
sed -i '' 's/^wal_sync_method = .*/wal_sync_method = fsync/' "$CONF"; : > "$ST/kickstarts"
PHD_MACMINI_ROOT="$RP" run_setup pg3 --yes --no-pull
[ -z "$(ls "$WORK/home/system")" ] && ! /usr/bin/xattr -p phd.test.owner "$WORK/home/system" > /dev/null 2>&1 && [ "$(stat -f %Su "$WORK/home/system")" != nobody ] \
  && pass "a link in the cluster's folder leads root nowhere (#card2006)" || fail "root followed a link out of pgdata: $(ls -la "$WORK/home/system")"
rm -f "$CONF.phd-new"
[ "$RC" = 0 ] && grep -qx "wal_sync_method = fsync_writethrough" "$CONF" && grep -q "kick com.phdengineer.postgres" "$ST/kickstarts" \
  && pass "a changed server setting is put back and the server restarted" || fail "drift (exit $RC): $(grep wal_sync "$CONF")"

read_log() { # name → what `phdctl logs NAME` shows in its first moment (it goes on until it is stopped)
  PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" logs "$1" > "$WORK/out-log.txt" 2>&1 & local pid=$!; sleep 1; kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null || true; cat "$WORK/out-log.txt"
}
echo "a line of the server" > "$PP/logs/postgres/postgres-Tue.log"; echo "a line of the tunnel" > "$PP/logs/tunnel/cloudflared.log"
[ "$(read_log postgres)" = "a line of the server" ] && [ "$(read_log tunnel)" = "a line of the tunnel" ] && rm -f "$PP/logs/tunnel/cloudflared.log" && read_log tunnel | grep -q "there is no such log here yet" \
  && pass "phdctl logs shows the logs of PostgreSQL and of the tunnel, and says when there is none" || fail "phdctl logs: $(cat "$WORK/out-log.txt")"

PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" stop all > "$WORK/out-pgstop.txt" 2>&1; RC=$?; : > "$ST/calls.log"
[ "$RC" = 0 ] && [ ! -f "$ST/launchd/com.phdengineer.postgres" ] && [ ! -f "$ST/launchd/com.phdengineer.app" ] && PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" start > "$WORK/out-pgstart.txt" 2>&1 \
  && [ "$(sed -n 's#^launchctl bootstrap system .*/com\.phdengineer\.\([a-z]*\)\.plist.*#\1#p' "$ST/calls.log" | tr '\n' ' ')" = "postgres app " ] \
  && pass "phdctl stop all ends the app and PostgreSQL, and start brings PostgreSQL back first" || fail "stop all and start (exit $RC): $(cat "$WORK/out-pgstop.txt" "$WORK/out-pgstart.txt" 2>/dev/null; grep launchctl "$ST/calls.log")"

PHD_MACMINI_ROOT="$RP" run_setup pgsql --db sqlite --yes --no-pull
[ "$RC" != 0 ] && grep -q "stores its data in postgres; switching to sqlite is a migration" "$WORK/out-pgsql.txt" && pass "changing the database after install is refused" || fail "db change (exit $RC)"
PHD_MACMINI_ROOT="$RP" /bin/bash "$SETUP" facts > "$WORK/out-pgfacts.txt" 2>&1 || true
grep -qx "previous	DB	postgres" "$WORK/out-pgfacts.txt" && pass "the wizard is told the database of the last install" || fail "facts: no DB"

LEDGER="$PP/etc/programs.env"
[ "$(meta "$LEDGER")" = "root:$ROOT_GROUP:644" ] && grep -qx "HOMEBREW=installed" "$LEDGER" && grep -qx "POSTGRES_FORMULA=postgresql@19" "$LEDGER" \
  && grep -qx "POSTGRES_FORMULA_STATE=installed" "$LEDGER" && pass "the ledger (root 644): Homebrew and postgresql@19 were installed by the kit" || fail "ledger: $(meta "$LEDGER") $(tr '\n' '|' < "$LEDGER" 2>/dev/null)"
no_secret_in "$LEDGER" && pass "the ledger holds no secret" || fail "a secret is in the ledger"
[ "$(grep -c '^HOMEBREW=' "$LEDGER")" = 1 ] && [ "$(grep -c '^POSTGRES_FORMULA_STATE=' "$LEDGER")" = 1 ] && pass "after three runs, each ledger line is there once" || fail "ledger lines repeated"

echo "== 14b. the nightly copy on PostgreSQL: pg_dump -Fc, read back with pg_restore -l"
pgb() { find "$PP/backups" -mindepth 1 -maxdepth 1 -name '20*' | sort; }
PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" backup-now > "$WORK/out-pgbackup.txt" 2>&1 && BK="$(sed -n 's/^backup ok: //p' "$WORK/out-pgbackup.txt")" \
  && [ -f "$BK/phd.dump" ] && (cd "$BK" && /usr/bin/shasum -a 256 -c --quiet SHA256SUMS) && pass "phdctl backup-now: a pg_dump archive, checksummed" || fail "pg backup: $(cat "$WORK/out-pgbackup.txt")"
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

echo "== 14b2. the app uses a database elsewhere: the page and the nightly copy are told, never with its address (#card1919)"
FAR="postgresql://phd:$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')@db.example.test:5432/phd?sslmode=require"   # a password of this run only
# launchctl is a stand-in, so only this starts the app: after a switch or a restart in a run of the setup it has to be called.
app_starts() { : > "$PP/logs/app.log"; PHD_MACMINI_ROOT="$RP" /bin/bash "$PP/bin/phd-start.sh" > "$WORK/far-start.log" 2>&1; }
nightly() { sleep 1; : > "$ST/calls.log"; BK=""; PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" backup-now > "$WORK/out-far.txt" 2>&1 && BK="$(sed -n 's/^backup ok: //p' "$WORK/out-far.txt")"; }
store() { printf '%s\n' "$1" | PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" secret-set PHD_DATABASE_URL > "$WORK/out-farset.txt" 2>&1; }
status() { RC=0; PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" status > "$WORK/out-farstatus.txt" 2>&1 || RC=$?; }
# The address was changed, and the app did not start since: status names the restart, and a restore wants it first.
waits_for_restart() {
  status; [ "$RC" = 0 ] && grep -q "database       its address was changed\..*sudo $PP/bin/phdctl restart$" "$WORK/out-farstatus.txt" || return 1
  RC=0; PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" restore "$(basename "$BK")" --replace-data > "$WORK/out-farrestore.txt" 2>&1 < /dev/null || RC=$?
  [ "$RC" != 0 ] && grep -q "First run sudo $PP/bin/phdctl restart .*Nothing was changed" "$WORK/out-farrestore.txt" && [ -f "$ST/launchd/com.phdengineer.app" ]
}
# What an update says when its new release opens the database elsewhere: before the build, at the switch and after the roll-back.
no_copy_of_far() { # output
  grep -q "this update makes no copy of it" "$1" && grep -q "the new release opens a database that is not on this Mac, so no copy of that one was made" "$1" \
    && grep -q "changed the store, restore the database from a backup that was made where it runs" "$1" && ! grep -q "pre-update backup" "$1"
}
app_starts && grep -qx "PHD_DATABASE_ELSEWHERE=" "$PP/etc/database.env" && ! grep -q "a database elsewhere" "$PP/logs/app.log" \
  && pass "with the Mac's own database, nobody is told anything" || fail "own database: $(cat "$PP/etc/database.env" 2>&1) $(cat "$PP/logs/app.log")"
store "$FAR"
grep -q "phdctl restart" "$WORK/out-farset.txt" && grep -q "no nightly copy is made, because nothing is on this Mac" "$WORK/out-farset.txt" \
  && pass "secret-set says at once that no nightly copy will be made (the files are in a bucket), and from when on" || fail "secret-set: $(cat "$WORK/out-farset.txt")"
nightly && [ -f "$BK/phd.dump" ] && pass "stored and not in use yet: the running app's own database is still copied" || fail "copy before the restart: $(cat "$WORK/out-far.txt")"
waits_for_restart && pass "until the restart, phdctl status names it, and a restore wants it first" || fail "before the restart (exit $RC): $(cat "$WORK/out-farstatus.txt" "$WORK/out-farrestore.txt" 2>&1)"
# This release does not start. All the updates below are to it, so each of them goes back.
echo broken > "$APPD/BROKEN"; commit "broken, with the database elsewhere"; : > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup farnext update --yes --no-pull
[ "$RC" != 0 ] && no_copy_of_far "$WORK/out-farnext.txt" && grep -q "^pg_dump" "$ST/calls.log" && [ "$(cat "$PP/etc/database.env")" = "PHD_DATABASE_ELSEWHERE=" ] \
  && pass "an update in the place of that restart copies the database in use, and promises no copy of the one that it opens" || { fail "update before the restart (exit $RC)"; tail -15 "$WORK/out-farnext.txt"; }
app_starts && grep -q "a database elsewhere" "$PP/logs/app.log" && [ "$(meta "$PP/etc/database.env")" = "root:$ROOT_GROUP:644" ] && [ "$(cat "$PP/etc/database.env")" = "PHD_DATABASE_ELSEWHERE=1" ] \
  && pass "after a restart the app and the nightly copy know it (root-owned, one line, no address)" || fail "database.env: $(meta "$PP/etc/database.env") $(cat "$PP/etc/database.env" 2>&1)"
before="$(pgb)"; nightly && [ "$(pgb)" = "$before" ] && grep -q "nothing to back up here" "$WORK/out-far.txt" \
  && pass "with the files in a bucket nothing is on this Mac: it says so and makes no folder" || fail "nothing here: $(cat "$WORK/out-far.txt")"
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup farbad update --yes --no-pull
[ "$RC" != 0 ] && no_copy_of_far "$WORK/out-farbad.txt" && grep -q "no copy of that one was made$" "$WORK/out-farbad.txt" && ! grep -q "^pg_dump" "$ST/calls.log" \
  && pass "an update promises no copy of a database elsewhere (not before the build, not at the switch, not after the roll-back), and copies no unused one" || { fail "update with a database elsewhere (exit $RC)"; tail -15 "$WORK/out-farbad.txt"; }
ln -sfn "$(readlink "$PP/current")" "$PP/previous"
PHD_MACMINI_ROOT="$RP" run_setup farroll rollback --dry-run --yes
grep -q "changed how it is stored, restore the database from a backup that was made where it runs$" "$WORK/out-farroll.txt" && pass "a roll-back does not send anybody to a copy without the database either" || fail "roll-back (exit $RC): $(cat "$WORK/out-farroll.txt")"
rm -f "$PP/previous"
PHD_MACMINI_ROOT="$RP" run_setup farplain uninstall --dry-run --yes
grep -q "deletes the cluster (without a copy of it, because the dashboard uses a database elsewhere)" "$WORK/out-farplain.txt" && pass "a plain uninstall says that a purge deletes the unused cluster without a copy" || fail "plain uninstall (exit $RC): $(grep "the cluster" "$WORK/out-farplain.txt")"
PHD_MACMINI_ROOT="$RP" run_setup farsum --yes --no-pull
grep -q "Database   another PostgreSQL than this Mac's own (its address is in the keychain store)" "$WORK/out-farsum.txt" && grep -q "Backups    none on this Mac: the database and the files are elsewhere" "$WORK/out-farsum.txt" && ! grep -q "restart the app" "$WORK/out-farsum.txt" \
  && pass "the summary promises no nightly copy either" || { fail "summary (exit $RC)"; tail -15 "$WORK/out-farsum.txt"; }
# An app that an older kit started left no note, so nobody knows which of the two it uses (#card2012).
rm -f "$PP/etc/database.env"
PHD_MACMINI_ROOT="$RP" run_setup faroldpurge uninstall --purge-data --dry-run --yes
[ "$RC" = 0 ] && grep -q "a final backup of what is on this Mac, its own database among it, to " "$WORK/out-faroldpurge.txt" && grep -q "a database elsewhere, or its address is stored. That one is NOT in the backup" "$WORK/out-faroldpurge.txt" \
  && pass "no note yet (an older kit): a purge copies this Mac's own database, and says that the one elsewhere is not in the final backup" || fail "purge without a note (exit $RC): $(grep -n 'backup' "$WORK/out-faroldpurge.txt")"
PHD_MACMINI_ROOT="$RP" run_setup fardry update --dry-run --yes --no-pull
[ "$RC" = 0 ] && grep -q "Database   another PostgreSQL than this Mac's own" "$WORK/out-fardry.txt" && grep -q "Backups    none on this Mac" "$WORK/out-fardry.txt" && ! grep -qE "restart the app|database\.env" "$WORK/out-fardry.txt" \
  && pass "the preview of the first update from that kit ends with the database elsewhere too" || { fail "preview of the first update (exit $RC)"; tail -15 "$WORK/out-fardry.txt"; }
PHD_MACMINI_ROOT="$RP" run_setup faragain --yes --no-pull
[ "$RC" = 0 ] && [ ! -e "$PP/etc/database.env" ] && nightly && [ -f "$BK/phd.dump" ] \
  && pass "a run of the setup that does not start the app writes no note, so the database that may be in use stays in the nightly copy" || fail "re-run without a note (exit $RC): $(cat "$PP/etc/database.env" "$WORK/out-far.txt" 2>&1)"
grep -q "^  - restart the app\..*:  sudo /opt/phd/bin/phdctl restart$" "$WORK/out-faragain.txt" && grep -q "Database   another PostgreSQL than this Mac's own" "$WORK/out-faragain.txt" && grep -q "Backups    none on this Mac" "$WORK/out-faragain.txt" && waits_for_restart \
  && pass "its end asks for the restart that makes it certain, and promises no copy of that database" || { fail "end of the re-run"; tail -15 "$WORK/out-faragain.txt"; }
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup farfirst update --yes --no-pull
[ "$RC" != 0 ] && no_copy_of_far "$WORK/out-farfirst.txt" && [ ! -e "$PP/etc/database.env" ] && grep -q "^pg_dump" "$ST/calls.log" \
  && pass "that update writes no note itself, copies this Mac's own database all the same, and names the right way back" || { fail "first update from an older kit (exit $RC)"; tail -15 "$WORK/out-farfirst.txt"; }
rm -f "$ST/launchd/com.phdengineer.postgres"; touch "$ST/pg-dump-fail"
PHD_MACMINI_ROOT="$RP" run_setup farstopped update --yes --no-pull
[ "$RC" != 0 ] && grep -q "PostgreSQL does not run, and this copy needs it\..*:  sudo $PP/bin/phdctl start$" "$WORK/out-farstopped.txt" && grep -q "nothing was switched" "$WORK/out-farstopped.txt" \
  && pass "when somebody has stopped the unused server, the update stops and says how to start it" || { fail "update with the server stopped (exit $RC)"; tail -8 "$WORK/out-farstopped.txt"; }
rm -f "$ST/pg-dump-fail"; PHD_MACMINI_ROOT="$RP" "$PP/bin/phdctl" start > /dev/null 2>&1
app_starts
PHD_MACMINI_ROOT="$RP" run_setup farpurge uninstall --purge-data --dry-run --yes
[ "$RC" != 0 ] && grep -q "nothing here for a final backup.*--no-backup" "$WORK/out-farpurge.txt" && pass "a purge with nothing to back up stops before it asks, and names --no-backup" || fail "purge, all elsewhere (exit $RC): $(tail -3 "$WORK/out-farpurge.txt")"
sed -i '' 's/^OBJECTS=gcs$/OBJECTS=fs/' "$PP/etc/install.env"
PHD_MACMINI_ROOT="$RP" run_setup farpurge2 uninstall --purge-data --dry-run --yes
[ "$RC" = 0 ] && grep -q "a final backup of the files to " "$WORK/out-farpurge2.txt" && grep -q "NO database is in it.*The unused database of this Mac is deleted" "$WORK/out-farpurge2.txt" && ! grep -q "of the database and the files" "$WORK/out-farpurge2.txt" \
  && pass "with the files on this Mac, a purge says before it asks that no database is in the final backup" || fail "purge, database elsewhere (exit $RC): $(grep -n 'final backup' "$WORK/out-farpurge2.txt")"
sed -i '' 's/^OBJECTS=fs$/OBJECTS=gcs/' "$PP/etc/install.env"
mkdir -p "$PP/data/objects"; echo "a file on this Mac" > "$PP/data/objects/hello.txt"
nightly && [ -n "$BK" ] && [ ! -e "$BK/phd.dump" ] && tar -tzf "$BK/objects.tar.gz" | grep -q "objects/hello.txt" && (cd "$BK" && /usr/bin/shasum -a 256 -c --quiet SHA256SUMS) \
  && grep -q "The database is NOT in this copy" "$WORK/out-far.txt" && ! grep -q "^pg_dump" "$ST/calls.log" \
  && pass "the files are copied and checked, the unused database of this Mac is not, and the log says so" || fail "files only: $(ls "$BK" 2>&1) $(cat "$WORK/out-far.txt")"
# Into a file first: `grep -q` leaves at the first match, and with `pipefail` the closed pipe then counts as a failure of phdctl.
status
grep -A1 "last backup" "$WORK/out-farstatus.txt" | grep "without the database" > /dev/null && ! grep -q "its address was changed" "$WORK/out-farstatus.txt" && pass "phdctl status says it under the last backup" || fail "phdctl status: $(cat "$WORK/out-farstatus.txt")"
no_secret_in "$RP/Library" "$PP/etc" "$PP/logs" "$ST/calls.log" "$WORK/out-far.txt" "$WORK/out-farset.txt" "$WORK/far-start.log" && pass "the address of the other server is in the keychain only" || fail "the address leaked"
sed -i '' 's/^PHD_OBJECTS_BACKEND=gcs$/PHD_OBJECTS_BACKEND=fs/' "$PP/etc/phd.env"
store "$FAR"
grep -q "the nightly copy holds the files only" "$WORK/out-farset.txt" && pass "with the files on this Mac, secret-set says that the copy holds only them" || fail "secret-set, files here: $(cat "$WORK/out-farset.txt")"
sed -i '' 's/^PHD_OBJECTS_BACKEND=fs$/PHD_OBJECTS_BACKEND=gcs/' "$PP/etc/phd.env"
store "$URL_WANT"; app_starts; status
grep -A1 "last backup" "$WORK/out-farstatus.txt" | grep "it was made while the app used another one" > /dev/null && pass "back on the Mac's own database, phdctl status says that the newest copy is still one without it" || fail "phdctl status, back: $(cat "$WORK/out-farstatus.txt")"
app_starts && ! grep -q "files only" "$WORK/out-farset.txt" && nightly && [ -f "$BK/phd.dump" ] && pass "back on the Mac's own database, it is in the copy again" || fail "back again: $(cat "$WORK/out-farset.txt" "$WORK/out-far.txt")"
store "$FAR"; app_starts
mv "$ST/keychain/com.phdengineer.PHD_DATABASE_URL" "$ST/address-away"
status; nightly && [ -f "$BK/phd.dump" ] && [ "$RC" = 0 ] && ! grep -q "phdctl restart" "$WORK/out-farstatus.txt" \
  && pass "an address that cannot be read: this Mac's own database is copied, and nobody is sent to a restart, after which nothing would run" || fail "no address: $(cat "$WORK/out-farstatus.txt" "$WORK/out-far.txt")"
mv "$ST/address-away" "$ST/keychain/com.phdengineer.PHD_DATABASE_URL"
# The way back once more, without a restart: the app uses the one elsewhere, and its next start opens this Mac's own (#card2012).
store "$URL_WANT"
grep -q "phdctl restart" "$WORK/out-farset.txt" && grep -q "the nightly copy holds it" "$WORK/out-farset.txt" && nightly && [ -f "$BK/phd.dump" ] && grep -q "The one elsewhere is not" "$WORK/out-far.txt" && waits_for_restart \
  && pass "this Mac's own address stored again: a copy holds its database from now on, and all of them name the restart" || fail "own address, before the restart: $(cat "$WORK/out-farset.txt" "$WORK/out-far.txt" "$WORK/out-farstatus.txt" "$WORK/out-farrestore.txt" 2>&1)"
PHD_MACMINI_ROOT="$RP" run_setup farbackpurge uninstall --purge-data --dry-run --yes
[ "$RC" = 0 ] && grep -q "its own database among it, to " "$WORK/out-farbackpurge.txt" && pass "before that restart a purge copies this Mac's own database too" || fail "purge on the way back (exit $RC): $(grep -n 'backup' "$WORK/out-farbackpurge.txt")"
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup farback update --yes --no-pull
U="$(sed -n 's/^backup ok: //p' "$WORK/out-farback.txt")"
[ "$RC" != 0 ] && grep -q "^pg_dump" "$ST/calls.log" && [ -f "$U/phd.dump" ] && grep -q "changed the store, load the pre-update backup: sudo $PP/bin/phdctl restore ${U##*/}$" "$WORK/out-farback.txt" && ! grep -q "makes no copy of it" "$WORK/out-farback.txt" \
  && pass "an update in the place of that restart copies the database that it opens, and names that copy as the way back" || { fail "update on the way back (exit $RC)"; tail -15 "$WORK/out-farback.txt"; }
rm -f "$APPD/BROKEN"; commit "whole again"
mkdir "$PP/etc/database.env.phd-new"
app_starts && [ -s "$PP/logs/app.log" ] && [ ! -e "$PP/etc/database.env" ] && pass "a note that cannot be written: the app starts, and the old one that says something else is gone" || fail "note not written: $(cat "$PP/etc/database.env" "$WORK/far-start.log" 2>&1)"
rm -rf "$PP/etc/database.env.phd-new"
app_starts
rm -rf "$PP/data/objects"

echo "== 14c. the server's wrapper: waits for the database's disk, and stops PostgreSQL the fast way"
mv "$PG_T7/.phd-engineer" "$PG_T7/.away"; : > "$PP/logs/postgres.launchd.log"; rm -f "$ST/pg/running"
RC=0; perl -e 'alarm shift; exec @ARGV' 60 sudo -n -u nobody env PHD_MACMINI_TEST=1 PHD_TEST_DISK_WAIT=0 PHD_MACMINI_ROOT="$RP" /bin/bash "$PP/bin/phd-postgres.sh" > /dev/null 2>&1 || RC=$?
[ "$RC" = 75 ] && grep -q "phd-postgres: waiting for the disk T7" "$PP/logs/postgres.launchd.log" && [ ! -f "$ST/pg/running" ] \
  && pass "with the disk away, the server does not start: it waits (exit 75, one log line)" || fail "disk wait (exit $RC): $(cat "$PP/logs/postgres.launchd.log")"
mv "$PG_T7/.away" "$PG_T7/.phd-engineer"; rm -f "$ST/pg/signal"
( sudo -n -u nobody env PHD_MACMINI_TEST=1 PHD_MACMINI_ROOT="$RP" /bin/bash "$PP/bin/phd-postgres.sh" > /dev/null 2>&1 ) &
wrapper_pid=$!
for _ in $(seq 1 100); do [ -f "$ST/pg/running" ] && break; sleep 0.1; done
WR="$wrapper_pid"
[ -f "$ST/pg/running" ] && [ -n "$WR" ] && pass "with the disk there, the server starts" || fail "server did not start"
[ -z "$WR" ] || kill -TERM "$WR"
for _ in $(seq 1 100); do [ -s "$ST/pg/signal" ] && break; sleep 0.1; done
wait "$wrapper_pid" 2>/dev/null || true
[ "$(cat "$ST/pg/signal" 2>/dev/null)" = SIGINT ] && pass "launchd's SIGTERM reaches PostgreSQL as SIGINT, its fast shutdown" || fail "signal: $(cat "$ST/pg/signal" 2>/dev/null)"
grep -q "phd-postgres: the server exited with status 0" "$PP/logs/postgres.launchd.log" && pass "the wrapper logs the server's end" || fail "no end line"

echo "== 14d. a plain uninstall keeps the cluster AND its formula; Homebrew stays"
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup pgun uninstall --yes
[ "$RC" = 0 ] && pass "uninstall exits 0" || fail "pg uninstall (exit $RC)"
check "the postgres job is gone" test ! -f "$ST/launchd/com.phdengineer.postgres"
check "the cluster is kept" test -f "$PG_T7/pgdata/PG_VERSION"
check "postgresql@19 is kept without --purge-data (the cluster needs it)" test -x "$RP/opt/homebrew/opt/postgresql@19/bin/postgres"
grep -q "the PostgreSQL cluster stays, and so does postgresql@19" "$WORK/out-pgun.txt" && pass "it says the cluster and postgresql@19 stay, and why" || fail "no cluster/formula note"
grep -Eq '^brew (uninstall|upgrade)' "$ST/calls.log" && fail "a plain uninstall ran brew uninstall or upgrade" || pass "a plain uninstall runs no brew uninstall"
check "the ledger stays with the data" test -f "$PP/etc/programs.env"

echo "== 14e. no downgrade: an existing PostgreSQL 17 cluster keeps working on postgresql@17"
# A Mac whose cluster was made by PostgreSQL 17 (a kit from before 20 Dec 2026), with Homebrew and
# postgresql@17 already there: the setup must use them, not refuse, not move the cluster, not install 19.
# It has a keychain of its own. In the one of 14 stands the address of that Mac's database, and here it names one elsewhere.
R17="$WORK/root-pg17"; P17="$R17/opt/phd"; rm -rf "$R17" "$ST/pg"/*; mv "$ST/keychain" "$ST/keychain-of-14"
mkdir -p "$R17/opt/homebrew/bin" "$P17/pgdata"; chmod 755 "$R17"
cp "$WORK/stubs/homebrew/brew" "$R17/opt/homebrew/bin/brew"; chmod 755 "$R17/opt/homebrew/bin/brew"
"$R17/opt/homebrew/bin/brew" install postgresql@17 > /dev/null
chown nobody:nobody "$P17/pgdata"; sudo -n -u nobody "$R17/opt/homebrew/opt/postgresql@17/bin/initdb" -D "$P17/pgdata" -U nobody
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$R17" run_setup pg17 --db postgres --proxy tunnel --domain pg17.example.test --yes --no-pull
[ "$RC" = 0 ] && pass "a PostgreSQL 17 cluster: the setup goes on (no stop, no pg_upgrade)" || { fail "pg17 (exit $RC)"; tail -20 "$WORK/out-pg17.txt"; }
grep -qx "17" "$P17/pgdata/PG_VERSION" && grep -qx "PHD_PG_BIN=$R17/opt/homebrew/opt/postgresql@17/bin" "$P17/etc/phd.env" \
  && pass "the cluster stays PostgreSQL 17 and the server is postgresql@17" || fail "pg17 phd.env: $(grep PHD_PG_BIN "$P17/etc/phd.env" 2>/dev/null)"
grep -Eq '^brew (install postgresql@19|upgrade|uninstall)' "$ST/calls.log" && fail "brew installed 19, upgraded or uninstalled something" || pass "no brew install of 19, no brew upgrade, no brew uninstall"
grep -q "^initdb" "$ST/calls.log" && fail "a new cluster was made over the old one" || pass "no initdb: the old cluster is used as it is"
grep -q "To move it to PostgreSQL 19, see README \"PostgreSQL\" (pg_upgrade)" "$WORK/out-pg17.txt" && pass "it says how to move the cluster to 19 (README, pg_upgrade)" || fail "no pg_upgrade hint"
grep -qx "HOMEBREW=found" "$P17/etc/programs.env" && grep -qx "POSTGRES_FORMULA=postgresql@17" "$P17/etc/programs.env" && grep -qx "POSTGRES_FORMULA_STATE=found" "$P17/etc/programs.env" \
  && pass "the ledger: Homebrew and postgresql@17 were found, not installed" || fail "pg17 ledger: $(tr '\n' '|' < "$P17/etc/programs.env")"
# A later run never turns "found" into "installed", even if the formula is gone and the kit puts it back.
mv "$R17/opt/homebrew/opt/postgresql@17" "$R17/opt/homebrew/opt/pg17.away"
PHD_MACMINI_ROOT="$R17" run_setup pg17b --yes --no-pull
grep -qx "POSTGRES_FORMULA_STATE=found" "$P17/etc/programs.env" && [ "$(grep -c '^POSTGRES_FORMULA_STATE=' "$P17/etc/programs.env")" = 1 ] \
  && pass "a later run that installs the formula again leaves the ledger at \"found\"" || fail "ledger changed: $(tr '\n' '|' < "$P17/etc/programs.env")"
rm -rf "$R17/opt/homebrew/opt/pg17.away"
# With no cluster, a NEWER postgresql@N that Homebrew already has is used (here a fake 20).
R20="$WORK/root-pg20"; rm -rf "$R20"; mkdir -p "$R20/opt/homebrew/bin" "$R20/opt/homebrew/opt/postgresql@20/bin"; chmod 755 "$R20"
cp "$WORK/stubs/homebrew/brew" "$R20/opt/homebrew/bin/brew"; chmod 755 "$R20/opt/homebrew/bin/brew"
for n in postgres initdb pg_isready psql createdb pg_dump pg_restore; do cp "$WORK/stubs/homebrew/pgtool" "$R20/opt/homebrew/opt/postgresql@20/bin/$n"; chmod 755 "$R20/opt/homebrew/opt/postgresql@20/bin/$n"; done
PHD_MACMINI_ROOT="$R20" run_setup pg20 --db postgres --proxy tunnel --domain pg20.example.test --dry-run --yes --no-pull
[ "$RC" = 0 ] && grep -q "Homebrew already has postgresql@20, newer than the postgresql@19" "$WORK/out-pg20.txt" && ! grep -q "would install postgresql@19" "$WORK/out-pg20.txt" \
  && pass "no cluster yet: a newer postgresql@20 already installed is used, 19 is not installed" || { fail "pg20 (exit $RC)"; grep -i postgres "$WORK/out-pg20.txt" | head -5; }
rm -rf "$R20"

echo "== 14f. purge and Homebrew: a formula the kit FOUND is never uninstalled; one it INSTALLED goes only when nothing uses it"
# The Mac of 14e found Homebrew and postgresql@17. Its server must run for the final backup's pg_dump.
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$R17" run_setup pg17purge uninstall --purge-data --save-backup-to "$WORK/home/pg17-backups" --yes
[ "$RC" = 0 ] && [ ! -e "$P17" ] && pass "purge on the PostgreSQL 17 Mac exits 0, /opt/phd gone" || { fail "pg17 purge (exit $RC)"; tail -10 "$WORK/out-pg17purge.txt"; }
FB17="$(sed -n 's/^Final backup: //p' "$WORK/out-pg17purge.txt")"
[ -f "$FB17/phd.dump" ] && (cd "$FB17" && /usr/bin/shasum -a 256 -c --quiet SHA256SUMS) && pass "its final backup holds the pg_dump, checked" || fail "pg17 final backup: $FB17"
check "a found postgresql@17 is NOT uninstalled" test -x "$R17/opt/homebrew/opt/postgresql@17/bin/postgres"
grep -q "^brew uninstall" "$ST/calls.log" && fail "brew uninstall ran for a found formula" || pass "no brew uninstall for what the kit found"
grep -q "postgresql@17 stays: it was on this Mac before the kit" "$WORK/out-pg17purge.txt" && grep -q "Homebrew stays: it was on this Mac before the kit" "$WORK/out-pg17purge.txt" \
  && pass "it says why the formula and Homebrew stay" || fail "no 'found' note"
check "Homebrew itself is never removed" test -x "$R17/opt/homebrew/bin/brew"
rm -rf "$R17" "$WORK/home/pg17-backups" "$ST/keychain"; mv "$ST/keychain-of-14" "$ST/keychain"
# The Mac of 14 (the kit installed Homebrew and postgresql@19). Its server must run again for pg_dump:
# the plain uninstall in 14d stopped it, so the setup is run once more first (as the README says).
PHD_MACMINI_ROOT="$RP" run_setup pgagain --db postgres --db-disk "$RP/Volumes/T7" --proxy tunnel --domain pg.example.test --yes --no-pull
[ "$RC" = 0 ] || { fail "re-install before purge (exit $RC)"; tail -10 "$WORK/out-pgagain.txt"; }
# First something else uses postgresql@19: the purge keeps it and says why.
mkdir -p "$ST/brew-uses"; echo "postgis" > "$ST/brew-uses/postgresql@19"; : > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup pgpurge1 uninstall --purge-data --save-backup-to "$WORK/home/pg-backups" --yes
[ "$RC" = 0 ] && check "an installed formula that another formula uses is kept" test -x "$RP/opt/homebrew/opt/postgresql@19/bin/postgres" || fail "pgpurge1 (exit $RC)"
grep -q "postgresql@19 stays: other installed formulae use it (postgis" "$WORK/out-pgpurge1.txt" && grep -q "^brew uses --installed postgresql@19" "$ST/calls.log" \
  && ! grep -q "^brew uninstall" "$ST/calls.log" && pass "it asked brew uses --installed, and kept it" || fail "uses note"
if find "$WORK/home/pg-backups" -name gcs-adc.json | grep -q .; then fail "backup contains Google credentials"
else pass "the purge backup omits Google credentials"; fi
grep -q "to remove Homebrew too: its own instructions" "$WORK/out-pgpurge1.txt" && check "Homebrew the kit installed is still not removed" test -x "$RP/opt/homebrew/bin/brew" \
  || fail "no Homebrew uninstall pointer"
# A second Mac like it where nothing else uses postgresql@19: the purge removes it, with Homebrew run once.
rm -rf "$ST/brew-uses" "$WORK/home/pg-backups" "$RP" "$ST/keychain" "$ST/launchd" "$ST/pg"/*
mkdir -p "$RP/Volumes/T7"; chmod 755 "$RP" "$RP/Volumes" "$RP/Volumes/T7"
PHD_MACMINI_ROOT="$RP" run_setup pgnew --db postgres --proxy tunnel --domain pg.example.test --yes --no-pull
grep -qx "POSTGRES_FORMULA_STATE=installed" "$RP/opt/phd/etc/programs.env" || fail "pgnew ledger: $(cat "$RP/opt/phd/etc/programs.env" 2>/dev/null | tr '\n' '|')"
PHD_MACMINI_ROOT="$RP" run_setup pgun2 uninstall --yes
check "without --purge-data, even an installed formula stays" test -x "$RP/opt/homebrew/opt/postgresql@19/bin/postgres"
PHD_MACMINI_ROOT="$RP" run_setup pgagain2 --yes --no-pull
# The guide's block for a PostgreSQL database that moves to an external disk (#card2005).
echo kept > "$RP/opt/phd/pgdata/base/kept"; chown nobody:nobody "$RP/opt/phd/pgdata/base/kept"; : > "$ST/calls.log"
guide_block pgmove "$RP" "**The database, with PostgreSQL:**"
[ "$RC" = 0 ] && [ -f "$PG_T7/pgdata/base/kept" ] && [ "$(meta "$PG_T7/pgdata")" = "nobody:nobody:700" ] && grep -qx "PHD_PG_DATA=$PG_T7/pgdata" "$RP/opt/phd/etc/phd.env" && ! grep -q "^initdb" "$ST/calls.log" \
  && pass "the guide's block moves the cluster to the external disk, and the server runs with it" || { fail "move of the cluster (exit $RC)"; tail -20 "$WORK/out-pgmove.txt"; }
# The way back breaks off in the setup, and the server runs again before the next try: from then on the copy may be old (#card2089).
pgctl() { PHD_MACMINI_ROOT="$RP" /bin/bash "$RP/opt/phd/bin/phdctl" "$@" > "$WORK/out-pgctl.txt" 2>&1 < /dev/null || true; }
touch "$ST/no-tools"; guide_block pgback1 "$RP" "**The database, with PostgreSQL:**" T7 back; rm -f "$ST/no-tools"
pgctl start; pgctl stop; echo later > "$PG_T7/pgdata/base/later"; chown nobody:nobody "$PG_T7/pgdata/base/later"
PHD_MACMINI_ROOT="$RP" run_setup pgback2 --db-disk mac --yes --no-pull
[ "$RC" != 0 ] && grep -q "the dashboard ran after the database went to this Mac, so that copy is old" "$WORK/out-pgback2.txt" && grep -qx "PHD_PG_DATA=$PG_T7/pgdata" "$RP/opt/phd/etc/phd.env" \
  && pass "a cluster whose server ran after the copying is not left for the older copy" || { fail "the setup alone after the server ran (exit $RC)"; tail -5 "$WORK/out-pgback2.txt"; }
guide_block pgback3 "$RP" "**The database, with PostgreSQL:**" T7 back
[ "$RC" = 0 ] && [ -f "$RP/opt/phd/pgdata/base/later" ] && grep -qx "PHD_PG_DATA=$RP/opt/phd/pgdata" "$RP/opt/phd/etc/phd.env" && pass "and the whole block again brings the newest cluster back to the Mac" || { fail "the cluster back on the Mac (exit $RC)"; tail -5 "$WORK/out-pgback3.txt"; }
: > "$ST/calls.log"
PHD_MACMINI_ROOT="$RP" run_setup pgpurge2 uninstall --purge-data --save-backup-to "$WORK/home/pg-backups" --yes
[ "$RC" = 0 ] && grep -q "^brew uninstall postgresql@19$" "$ST/calls.log" && [ ! -e "$RP/opt/homebrew/opt/postgresql@19" ] \
  && pass "--purge-data: the formula the kit installed, used by nothing else, is uninstalled" || { fail "pgpurge2 (exit $RC)"; grep -i 'brew\|postgresql@19' "$WORK/out-pgpurge2.txt" | head -5; }
a="$(grep -n "^pg_dump" "$ST/calls.log" | head -n 1 | cut -d: -f1)"; b="$(grep -n "^brew uninstall" "$ST/calls.log" | head -n 1 | cut -d: -f1)"
[ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ] && pass "the final pg_dump came before the formula went" || fail "order pg_dump/uninstall ($a, $b)"
check "Homebrew stays even then" test -x "$RP/opt/homebrew/bin/brew"
rm -rf "$WORK/home/pg-backups"

echo "== 15. a downloaded backup: setup.sh --restore-from (the real program, on SQLite)"
RR="$WORK/root-rs"; PR="$RR/opt/phd"; BK="$FX/phd-backup-1.tar.gz"; CR="$FX/phd-credentials-1.txt"; WORDS='a passphrase for this made-up file'
rm -rf "$ST/keychain" "$ST/launchd"; mkdir -p "$RR"; chmod 755 "$RR"; : > "$ST/calls.log"
restore_run() { # label stdin args… : as run_setup, for a new or an installed dashboard in $RR
  local label="$1" input="$2"; shift 2; RC=0
  printf '%s\n' "$input" | PHD_MACMINI_ROOT="$RR" /bin/bash "$SETUP" --proxy tunnel --domain rs.example.test --db sqlite --yes "$@" > "$WORK/out-$label.txt" 2>&1 || RC=$?
  sleep 0.3
}
rows() { sqlite3 "$PR/data/phd-store.sqlite" "SELECT (SELECT count(*) FROM r_projects) || ' ' || (SELECT count(*) FROM r_cards) || ' ' || (SELECT count(*) FROM docs WHERE coll='users')"; }
restore_run rsnone "" --restore-from "$FX/not-there.tar.gz"
[ "$RC" != 0 ] && grep -q "there is no file $FX/not-there.tar.gz" "$WORK/out-rsnone.txt" && [ ! -e "$PR" ] && pass "a file that is not there stops the setup before anything" || fail "missing backup (exit $RC)"
restore_run rsswap "" --restore-from "$CR" --restore-credentials "$BK"
[ "$RC" != 0 ] && grep -q "phd-credentials-1.txt is a credentials file" "$WORK/out-rsswap.txt" && [ ! -e "$PR" ] && pass "the two files in the wrong order stop the setup before anything" || { fail "files in the wrong order (exit $RC)"; tail -3 "$WORK/out-rsswap.txt"; }
restore_run rsflag "" --replace-data
[ "$RC" != 0 ] && grep -q "go with --restore-from FILE" "$WORK/out-rsflag.txt" && pass "--replace-data alone is refused" || fail "--replace-data alone (exit $RC)"
restore_run rsdry "" --restore-from "$BK" --dry-run
[ "$RC" = 0 ] && grep -q "would check phd-backup-1.tar.gz" "$WORK/out-rsdry.txt" && grep -q "would stop the app, load phd-backup-1.tar.gz" "$WORK/out-rsdry.txt" && [ ! -e "$PR" ] \
  && pass "a dry run names the check and the loading, and changes nothing" || { fail "restore dry run (exit $RC)"; tail -5 "$WORK/out-rsdry.txt"; }
head -c 20000 "$BK" > "$FX/phd-backup-cut.tar.gz"
restore_run rscut "" --restore-from "$FX/phd-backup-cut.tar.gz"
[ "$RC" != 0 ] && grep -q "This backup is NOT complete" "$WORK/out-rscut.txt" && [ ! -e "$PR/current" ] && [ ! -e "$PR/data" ] \
  && pass "a cut backup is found before the build, and no dashboard is made" || { fail "cut backup (exit $RC)"; tail -5 "$WORK/out-rscut.txt"; }
restore_run rspass "not this one" --restore-from "$BK" --restore-credentials "$CR" --secrets-on-stdin
[ "$RC" != 0 ] && grep -q "the passphrase is not right" "$WORK/out-rspass.txt" && [ ! -e "$PR/current" ] && pass "a wrong passphrase is found before the build too" || { fail "wrong passphrase (exit $RC)"; tail -5 "$WORK/out-rspass.txt"; }
restore_run rs "$WORDS" --restore-from "$BK" --restore-credentials "$CR" --restore-settings google --secrets-on-stdin
[ "$RC" = 0 ] && grep -q "Everything that is in the backup is here" "$WORK/out-rs.txt" && pass "a new dashboard is installed with the backup in it" || { fail "restore (exit $RC)"; tail -40 "$WORK/out-rs.txt"; }
[ "$(rows)" = "1 1 2" ] && pass "its project, its card and its 2 people are in the database" || fail "rows: $(rows)"
[ "$(find "$PR/data/objects" -type f | wc -l | tr -d ' ')" = 15 ] && pass "its 15 files are in the files folder" || fail "files: $(find "$PR/data/objects" -type f | wc -l)"
check "the app runs again" test -f "$ST/launchd/com.phdengineer.app"
check "no copy of the backup is left" sh -c "! ls -d '$PR'/restore.* 2>/dev/null"
check "the release holds the program for it" test -f "$PR/current/restore/scripts/backup-restore.mjs"
[ "$(meta "$PR/current/restore")" = "root:$ROOT_GROUP:755" ] && pass "and it is root's, 755" || fail "restore/ is $(meta "$PR/current/restore")"
check "the Google client that was asked for is in phd.env" grep -qx "GOOGLE_OAUTH_CLIENT_ID=made-up-client.apps.example.com" "$PR/etc/phd.env"
check "its secret is in the keychain" test -s "$ST/keychain/com.phdengineer.GOOGLE_OAUTH_CLIENT_SECRET"
no_secret_in "$WORK/out-rs.txt" "$ST/calls.log" "$WORK/home/Library/Logs" "$PR/etc" "$PR/logs" && pass "no secret in the output, a log or an argument" || fail "a secret got out in the restore"
grep -rqF "$WORDS" "$WORK/out-rs.txt" "$ST/calls.log" "$WORK/home/Library/Logs" "$PR" && fail "the passphrase was written somewhere" || pass "the passphrase is written nowhere"
grep -q "  - Open https://rs.example.test and sign in the way you did before" "$WORK/out-rs.txt" && grep -q "  - On each computer that uses phd, run: phd login --url https://rs.example.test" "$WORK/out-rs.txt" && ! grep -q "claim the workspace" "$WORK/out-rs.txt" \
  && pass "the end names the steps after a restore, and no claiming" || { fail "last steps"; tail -20 "$WORK/out-rs.txt"; }
grep -q "RESTORE\|phd-backup" "$PR/etc/install.env" && fail "a later run would load the backup again" || pass "nothing about the backup is kept for later runs"
restore_run rsagain "" --restore-from "$BK"
[ "$RC" != 0 ] && grep -q "This dashboard has: 1 project, 1 card, 3 documentation pages, 1 Claude session, 2 people, 15 files" "$WORK/out-rsagain.txt" && grep -q "Nothing was changed. Add --replace-data" "$WORK/out-rsagain.txt" \
  && pass "an installed dashboard is replaced only with --replace-data; what it has is named" || { fail "restore over data (exit $RC)"; tail -12 "$WORK/out-rsagain.txt"; }
check "and the app runs again after the no" test -f "$ST/launchd/com.phdengineer.app"
check "nothing was put aside" sh -c "! ls -d '$PR'/data/replaced-* 2>/dev/null"
mkdir -p "$PR/data/objects/drive/mine"; echo mine > "$PR/data/objects/drive/mine/replaced-20260101Z"
restore_run rsyes "" --restore-from "$BK" --replace-data
[ "$RC" = 0 ] && [ "$(rows)" = "1 1 2" ] && [ -f "$(ls -d "$PR"/data/replaced-*)/phd-store.sqlite" ] && [ -f "$(ls -d "$PR"/data/objects/replaced-*)/drive/mine/replaced-20260101Z" ] \
  && pass "with it the data is replaced, and what was there is kept" || { fail "replace (exit $RC)"; tail -30 "$WORK/out-rsyes.txt"; }
grep -q "Your password is the setup code now (sudo /opt/phd/bin/phdctl setup-code shows it)" "$WORK/out-rsyes.txt" && grep -q "Add these git sign-ins again" "$WORK/out-rsyes.txt" \
  && pass "without the credentials file it says how to sign in and what to add again" || fail "steps without credentials"
# A folder that may not be changed cannot be moved: the new data is there, and some of its files wait.
chmod 555 "$PR/data/objects/drive"; kept="$(ls -d "$PR"/data/replaced-* | wc -l | tr -d ' ')"
restore_run rswait "" --restore-from "$BK" --replace-data
[ "$RC" != 0 ] && grep -q "The data is loaded, but not all files are in their place yet" "$WORK/out-rswait.txt" && grep -q "the dashboard stays stopped until the whole backup is here" "$WORK/out-rswait.txt" && ! grep -q "runs with what it had" "$WORK/out-rswait.txt" \
  && pass "files that could not be moved are said as such" || { fail "waiting files (exit $RC)"; tail -12 "$WORK/out-rswait.txt"; }
check "and the app is not started with half of its files" test ! -f "$ST/launchd/com.phdengineer.app"
chmod 755 "$PR"/data/objects/drive "$PR"/data/objects/replaced-*/drive 2>/dev/null
restore_run rsgoes "" --restore-from "$BK" --replace-data
[ "$RC" = 0 ] && grep -q "The last restore was stopped before its files were in their place. They are there now" "$WORK/out-rsgoes.txt" && [ -f "$ST/launchd/com.phdengineer.app" ] && [ "$(ls -d "$PR"/data/replaced-* | wc -l | tr -d ' ')" = $((kept + 1)) ] \
  && pass "the same command again puts them in their place and starts the app" || { fail "the next run (exit $RC)"; tail -20 "$WORK/out-rsgoes.txt"; }
rm -rf "$(ls -d "$PR"/data/replaced-* | tail -n 1)" "$(ls -d "$PR"/data/objects/replaced-* | tail -n 1)"
mkdir -p "$PR/data/objects/drive/mine"; echo mine > "$PR/data/objects/drive/mine/replaced-20260101Z"
PHD_MACMINI_ROOT="$RR" /bin/bash "$PR/bin/phdctl" backup-now > "$WORK/out-rsnight.txt" 2>&1 || fail "backup-now after a restore"
tar -tzf "$(find "$PR/backups" -name objects.tar.gz | sort | tail -n 1)" > "$WORK/tmp/night.txt"
grep -q "^objects/replaced-" "$WORK/tmp/night.txt" && fail "the nightly copy holds the files that were put aside" || pass "the nightly copy leaves out what was put aside"
check "a person's own file with such a name is in it" grep -qx "objects/drive/mine/replaced-20260101Z" "$WORK/tmp/night.txt"
if command -v script >/dev/null 2>&1; then
  { sleep 1; printf '%s\n' "$WORDS"; sleep 4; printf 'replace\n'; sleep 12; } | PHD_MACMINI_ROOT="$RR" script -q /dev/null /bin/bash -c "/bin/bash '$SETUP' --restore-from '$BK' --restore-credentials '$CR'" > "$WORK/out-rstty.txt" 2>&1 || true
  grep -q "Type the word replace to go on" "$WORK/out-rstty.txt" && [ "$(grep -c "The backup is loaded" "$WORK/out-rstty.txt")" = 1 ] && [ "$(ls -d "$PR"/data/replaced-* | wc -l | tr -d ' ')" = 2 ] \
    && pass "at a terminal the passphrase and the word are typed" || { fail "restore at a terminal"; tail -30 "$WORK/out-rstty.txt"; }
  # What is typed is shown by the terminal itself, except the passphrase.
  grep -qF "$WORDS" "$WORK/home/Library/Logs/PhDEngineer/"* && fail "the typed passphrase is in a log" || pass "the typed passphrase is in no log"
fi
# Through the wizard: the passphrase goes from the page to setup.sh when setup.sh asks, and nowhere else.
: > "$ST/opened"; rm -rf "$ST/opened-files"; : > "$ST/calls.log"
( export PHD_MACMINI_ROOT="$RR" PHD_WIZARD_IDLE_SECONDS=900; exec /bin/bash "$APPD/deploy/macmini/Setup PhD Engineer.command" ) > "$WORK/out-rswiz.txt" 2>&1 < /dev/null &
WPID=$!
OPENER="$(opened_page)" || { fail "wizard opener missing"; exit 1; }
URL="$(sed -n 's/.*url=\([^"]*\)".*/\1/p' "$OPENER" | sed 's/&amp;/\&/g')"
WB="$(printf '%s' "$URL" | sed -n 's#^\(http://127.0.0.1:[0-9]*\)/.*#\1#p')"; WKEYT="${URL##*t=}"
( umask 077; printf '%s\n' "$WKEYT" > "$WORK/wiz-key"; printf '%s\n' "$WORDS" > "$WORK/wiz-secrets" )
python3 -I - "$BK" "$CR" "$WORDS" "$WORK" <<'PY'
import json, sys
bk, cr, words, work = sys.argv[1:5]
form = {"start_with": "backup", "restore_from": bk, "restore_credentials": cr, "restore_passphrase": words, "db": "sqlite", "objects": "fs", "proxy": "tunnel", "domain": "rs.example.test", "secrets": "keychain"}
json.dump({"form": form}, open(work + "/rs-no.json", "w"))
json.dump({"form": dict(form, replace_data="Replace"), "dryRun": True}, open(work + "/rs-dry.json", "w"))
json.dump({"form": dict(form, replace_data="Replace")}, open(work + "/rs-run.json", "w"))
PY
[ "$(post "$WORK/rs-no.json" /api/run)" = 422 ] && grep -q '"replace_data"' "$WORK/wiz-body" && pass "wizard: an installed Mac needs the typed word before anything runs" || fail "wizard without the word: $(cat "$WORK/wiz-body")"
kept="$(ls -d "$PR"/data/replaced-* | wc -l | tr -d ' ')"
[ "$(post "$WORK/rs-dry.json" /api/run)" = 202 ] || fail "wizard: the preview did not start"
r="$(python3 -I "$WORK/wiz-poll.py" "$WB" "$WORK/wiz-key" "$WORK/rs-dry.txt" "$WORK/wiz-secrets")"
case "$r" in *'"code": 0'*) grep -q "This backup is complete" "$WORK/rs-dry.txt" && [ "$(ls -d "$PR"/data/replaced-* | wc -l | tr -d ' ')" = "$kept" ] && pass "wizard: the preview reads the backup and changes nothing" || fail "preview output";; *) fail "wizard preview: $r $(tail -8 "$WORK/rs-dry.txt")";; esac
[ "$(post "$WORK/rs-run.json" /api/run)" = 202 ] || fail "wizard: the run did not start"
r="$(python3 -I "$WORK/wiz-poll.py" "$WB" "$WORK/wiz-key" "$WORK/rs-run.txt" "$WORK/wiz-secrets")"
case "$r" in *'"code": 0'*) grep -q "The backup is loaded" "$WORK/rs-run.txt" && [ "$(ls -d "$PR"/data/replaced-* | wc -l | tr -d ' ')" = $((kept + 1)) ] && pass "wizard: the backup is loaded" || fail "wizard restore output";; *) fail "wizard restore: $r $(tail -20 "$WORK/rs-run.txt")";; esac
case "$r" in *'"seen": []'*) pass "wizard: the passphrase was in no process's arguments";; *) fail "wizard passphrase: $r";; esac
grep -q "secret wanted: PHD_RESTORE_PASSPHRASE (from the setup wizard): sent" "$WORK/rs-run.txt" && ! grep -rqF "$WORDS" "$WORK/rs-run.txt" "$WORK/out-rswiz.txt" "$ST/calls.log" "$WORK/home/Library/Logs" "$PR" \
  && pass "wizard: it was sent when setup.sh asked, and written nowhere" || fail "wizard passphrase request"
for _ in $(seq 1 120); do kill -0 "$WPID" 2>/dev/null || break; sleep 0.25; done
kill -0 "$WPID" 2>/dev/null && { fail "the wizard did not close after the restore"; kill "$WPID" 2>/dev/null || true; }
mv "$PR/current/restore" "$PR/current/away"
restore_run rsold "" --restore-from "$BK" --replace-data
[ "$RC" != 0 ] && grep -q "setup.sh update  first" "$WORK/out-rsold.txt" && pass "a dashboard from before this step says: update first" || fail "old release (exit $RC)"

echo "== 16. phdctl restore: a nightly copy, back again, and whatever goes wrong on the way (the real program, on SQLite)"
rm -rf "$PR"/data/replaced-* "$PR"/data/objects/replaced-* "$PR"/data/objects/restoring-* "$PR"/backups/*
DBF="$PR/data/phd-store.sqlite"
# Before it reads the data of the dashboard for a change, or looks a copy through, this does what the test says.
printf '#!/bin/bash\ncase "$1:${2:-}" in "%s:PRAGMA journal_mode"*) [ ! -f "%s/at-change" ] || . "%s/at-change" ;; *"PRAGMA integrity_check") [ ! -f "%s/at-look" ] || . "%s/at-look" ;; esac\nexec /usr/bin/sqlite3 "$@"\n' \
  "$DBF" "$ST" "$ST" "$ST" "$ST" > "$WORK/sqlite3-hook"; chmod 755 "$WORK/sqlite3-hook"
ctl() { # label args… : phdctl from the admin's own folder, which the service user cannot enter
  local label="$1"; shift; RC=0
  ( cd "$WORK/home/private" && PHD_MACMINI_ROOT="$RR" PHD_SQLITE3="$WORK/sqlite3-hook" /bin/bash "$PR/bin/phdctl" "$@" ) > "$WORK/out-$label.txt" 2>&1 < /dev/null || RC=$?
}
holds() { printf '%s|%s' "$(/usr/bin/sqlite3 "$DBF" "SELECT count(*) FROM r_projects WHERE id = 'later'")" "$([ -f "$PR/data/objects/drive/later.txt" ] && echo later)"; }
aside() { ls -d "$PR"/data/replaced-* "$PR"/data/objects/replaced-* 2>/dev/null | wc -l | tr -d ' '; }
# Nothing half made, nobody locked out, and the app runs.
clean() { [ -z "$(ls -d "$PR"/data/*restoring* "$PR"/data/objects/restoring-copy-* "$PR/restoring" "$PR"/restore.* 2>/dev/null)" ] && [ -f "$ST/launchd/com.phdengineer.app" ]; }
mkdir -p "$WORK/home/private"; chmod 700 "$WORK/home/private"
ctl rcnone restore
[ "$RC" = 0 ] && grep -q "^  none$" "$WORK/out-rcnone.txt" && pass "without a copy it says so" || fail "no copies (exit $RC): $(cat "$WORK/out-rcnone.txt")"
ctl rcnow backup-now; C="$(sed -n 's/^backup ok: //p' "$WORK/out-rcnow.txt")"; N="$(basename "$C")"
/usr/bin/sqlite3 "$DBF" "INSERT INTO r_projects SELECT 'later', data FROM r_projects LIMIT 1"; echo later > "$PR/data/objects/drive/later.txt"
ctl rclist restore
[ "$RC" = 0 ] && grep -qE "^  $N   [0-9]+ [A-Z][a-z]{2} 20[0-9]{2}, [0-9:]{5}   database and files, " "$WORK/out-rclist.txt" && ! grep -q "put aside" "$WORK/out-rclist.txt" \
  && pass "the list names each copy with its day and what it holds" || fail "list (exit $RC): $(cat "$WORK/out-rclist.txt")"
: > "$ST/calls.log"
ctl rcask restore "$N"
[ "$RC" != 0 ] && grep -q "Work that was saved$" "$WORK/out-rcask.txt" && grep -q "no terminal to ask on.*Nothing was changed" "$WORK/out-rcask.txt" && [ "$(holds)" = "1|later" ] && clean \
  && pass "without a terminal it asks for --replace-data, and changes nothing" || fail "no terminal (exit $RC): $(cat "$WORK/out-rcask.txt")"
cp -R "$C" "$PR/backups/20200101T000000Z"; echo x >> "$PR/backups/20200101T000000Z/objects.tar.gz"
ctl rcbad restore 20200101T000000Z --replace-data
[ "$RC" != 0 ] && grep -q "This copy is damaged" "$WORK/out-rcbad.txt" && [ "$(holds)" = "1|later" ] && clean && pass "a damaged copy is refused" || fail "damaged copy (exit $RC): $(cat "$WORK/out-rcbad.txt")"
: > "$PR/backups/20200101T000000Z/phd-store.sqlite"; (cd "$PR/backups/20200101T000000Z" && /usr/bin/shasum -a 256 ./phd-store.sqlite ./objects.tar.gz > SHA256SUMS)
ctl rcempty restore 20200101T000000Z --replace-data
[ "$RC" != 0 ] && grep -q "The database in it cannot be read" "$WORK/out-rcempty.txt" && [ "$(holds)" = "1|later" ] && clean && pass "an empty file is no database, although SQLite calls it ok" || fail "empty database (exit $RC): $(cat "$WORK/out-rcempty.txt")"
rm -rf "$PR/backups/20200101T000000Z"
for bad in 20200101T000000Z "$N.partial" "$WORK/home" replaced-20200101T000000Z "--delete $N" "$N $N" --what; do
  # shellcheck disable=SC2086  # two of them are two words
  ctl rcwrong restore $bad --replace-data
  [ "$RC" != 0 ] && [ "$(holds)" = "1|later" ] && clean || fail "restore $bad (exit $RC): $(cat "$WORK/out-rcwrong.txt")"
done; pass "a wrong name, an unfinished copy and a folder that is none are refused"
mkdir "$PR/data/objects/drive/locked"; echo x > "$PR/data/objects/locked.txt"; mkdir "$PR/data/objects/other"; chmod 500 "$PR/data/objects/other"
ctl rclocked restore "$N" --replace-data
[ "$RC" != 0 ] && grep -q "objects/other does not belong to the dashboard's user" "$WORK/out-rclocked.txt" && [ "$(holds)" = "1|later" ] && clean && pass "a folder that cannot be moved is named" || fail "locked folder (exit $RC): $(cat "$WORK/out-rclocked.txt")"
rm -rf "$PR/data/objects/other" "$PR/data/objects/locked.txt" "$PR/data/objects/drive/locked"
[ "$(aside)" = 0 ] && ! grep -q "^launchctl bootout" "$ST/calls.log" && pass "for none of these the app was stopped or anything moved" || fail "moved or stopped: $(aside) $(grep '^launchctl boot' "$ST/calls.log")"

: > "$ST/curl-stdin.log"
ctl rcload restore "$N" --replace-data
T1="$(sed -n '/To go back to what was here before:$/{n;s/^    sudo .* restore \(replaced-[0-9TZ]*\)$/\1/p;}' "$WORK/out-rcload.txt")"
[ "$RC" = 0 ] && [ -n "$T1" ] && [ "$(holds)" = "0|" ] && [ "$(rows)" = "1 1 2" ] && clean && pass "the copy is loaded, and the app runs again" || { fail "restore (exit $RC, $(holds))"; cat "$WORK/out-rcload.txt"; }
[ -f "$PR/data/$T1/phd-store.sqlite" ] && [ -f "$PR/data/objects/$T1/drive/later.txt" ] && grep -q "restore --delete $T1$" "$WORK/out-rcload.txt" && pass "what was there is put aside, and the end says how to go back and how to delete it" || fail "put aside: $(ls "$PR/data" "$PR/data/objects")"
grep -q "/api/cron/setup?scheduled=1$" "$ST/curl-stdin.log" && pass "the clean-up line then waits for the coming night" || fail "self-check after a restore: $(cat "$ST/curl-stdin.log")"
ctl rclist2 restore
[ "$RC" = 0 ] && grep -A1 "^What an earlier restore put aside:$" "$WORK/out-rclist2.txt" | grep -qE "^  $T1   [0-9]+ [A-Z][a-z]{2} 20[0-9]{2}, [0-9:]{5}   database and files$" && pass "the list names what is put aside, with the time of that restore" || fail "list after a restore: $(cat "$WORK/out-rclist2.txt")"
sleep 1; ctl rcback restore "$T1" --replace-data
[ "$RC" = 0 ] && [ "$(holds)" = "1|later" ] && clean && [ ! -e "$PR/data/$T1" ] && [ ! -e "$PR/data/objects/$T1" ] && [ "$(aside)" = 2 ] && pass "back to what was there before, and that is put aside in its turn" || { fail "back (exit $RC, $(holds), $(aside))"; cat "$WORK/out-rcback.txt"; }
T2="$(basename "$(ls -d "$PR"/data/replaced-*)")"
ctl rcdel restore --delete "$T2"
[ "$RC" != 0 ] && [ "$(aside)" = 2 ] && grep -q "Nothing was deleted" "$WORK/out-rcdel.txt" && pass "without a terminal nothing is deleted" || fail "delete without a terminal (exit $RC): $(cat "$WORK/out-rcdel.txt")"
typed() { # label word args… : at a terminal, where the word is typed as soon as it is asked for
  local label="$1"; shift; RC=0
  PHD_MACMINI_ROOT="$RR" python3 -I - "$WORK/out-$label.txt" "$1" /bin/bash "$PR/bin/phdctl" "${@:2}" <<'PY' || RC=$?
import os, pty, sys
out, word, cmd = sys.argv[1], sys.argv[2], sys.argv[3:]
pid, fd = pty.fork()
if pid == 0: os.execv(cmd[0], cmd)
seen, typed = b"", False
while True:
    try: got = os.read(fd, 4096)
    except OSError: break
    if not got: break
    seen += got
    if not typed and b"to go on: " in seen: typed = os.write(fd, word.encode() + b"\n") > 0
open(out, "wb").write(seen)
sys.exit(0 if os.waitpid(pid, 0)[1] == 0 else 1)
PY
}
typed rcno no restore --delete "$T2"
[ "$RC" != 0 ] && [ "$(aside)" = 2 ] && grep -q "nothing was deleted" "$WORK/out-rcno.txt" && pass "another word than delete deletes nothing" || fail "typed no (exit $RC): $(cat "$WORK/out-rcno.txt")"
touch "$PR/data/$T2/mine.txt"
typed rcyes delete restore --delete "$T2"
[ "$RC" = 0 ] && [ ! -e "$PR/data/objects/$T2" ] && [ "$(ls "$PR/data/$T2")" = mine.txt ] && grep -q "so it stays" "$WORK/out-rcyes.txt" \
  && pass "the word deletes what the restore put aside, and nothing that lay beside it" || fail "typed delete (exit $RC): $(cat "$WORK/out-rcyes.txt") $(ls "$PR/data/$T2")"
rm -rf "${PR:?}/data/$T2"
typed rctno no restore "$N"
[ "$RC" != 0 ] && [ "$(holds)" = "1|later" ] && [ "$(aside)" = 0 ] && clean && pass "another word than replace changes nothing" || fail "typed no to a restore (exit $RC): $(cat "$WORK/out-rctno.txt")"
typed rctyes replace restore "$N"
[ "$RC" = 0 ] && [ "$(holds)" = "0|" ] && [ "$(aside)" = 2 ] && clean && pass "at a terminal the word replace loads it" || fail "typed replace (exit $RC): $(cat "$WORK/out-rctyes.txt")"
sleep 1; typed rctback replace restore "$(basename "$(ls -d "$PR"/data/replaced-*)")"
[ "$RC" = 0 ] && [ "$(holds)" = "1|later" ] && grep -q "This goes back to what was here before the restore of" "$WORK/out-rctback.txt" && grep -q "self-check finds nothing wrong" "$WORK/out-rctback.txt" && pass "and back in the same way" || fail "typed back (exit $RC): $(cat "$WORK/out-rctback.txt")"
rm -rf "$PR"/data/replaced-* "$PR"/data/objects/replaced-*

# Ctrl+C reaches every program of a terminal. Here one gets it that runs in a session of its own.
press() { # label when args… : waits until the hook says that the moment has come, then sends the signal to all of them
  local label="$1"; shift
  rm -f "$ST/now"
  RC=0; PHD_MACMINI_ROOT="$RR" PHD_SQLITE3="$WORK/sqlite3-hook" python3 -I - "$ST/now" "$WORK/out-$label.txt" /bin/bash "$PR/bin/phdctl" "$@" <<'PY' || RC=$?
import os, signal, subprocess, sys, time
now, out, cmd = sys.argv[1], sys.argv[2], sys.argv[3:]
p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=open(out, "w"), stderr=subprocess.STDOUT, start_new_session=True, preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
end = time.time() + 30
while not os.path.exists(now) and time.time() < end and p.poll() is None: time.sleep(0.05)
os.killpg(p.pid, signal.SIGINT)
sys.exit(0 if p.wait() == 0 else 1)
PY
}
printf 'touch "%s/now"; sleep 1\n' "$ST" > "$ST/at-look"
press rcint1 restore "$N" --replace-data; rm -f "$ST/at-look"
[ "$RC" != 0 ] && [ "$(holds)" = "1|later" ] && [ "$(aside)" = 0 ] && clean && pass "Ctrl+C while the copy is read: all is as before" || { fail "Ctrl+C early (exit $RC, $(holds))"; cat "$WORK/out-rcint1.txt"; ls "$PR" "$PR/data"; }
printf 'touch "%s/now"; sleep 1\n' "$ST" > "$ST/at-change"
press rcint2 restore "$N" --replace-data; rm -f "$ST/at-change"
[ "$RC" = 0 ] && [ "$(holds)" = "0|" ] && clean && pass "Ctrl+C while the data is changed: the change is finished, and the app runs" || { fail "Ctrl+C late (exit $RC, $(holds))"; cat "$WORK/out-rcint2.txt"; }
sleep 1; ctl rcback3 restore "$(basename "$(ls -d "$PR"/data/replaced-*)")" --replace-data; rm -rf "$PR"/data/replaced-* "$PR"/data/objects/replaced-*
# The database cannot be put in its place, after the files are already there: they go back.
printf 'chmod 500 "%s/data"\n' "$PR" > "$ST/at-change"
ctl rcfail restore "$N" --replace-data; rm -f "$ST/at-change"; chmod 700 "$PR/data"
[ "$RC" != 0 ] && grep -q "it was not loaded.*The dashboard runs with what it had" "$WORK/out-rcfail.txt" && [ "$(holds)" = "1|later" ] && [ "$(rows)" = "2 1 2" ] && [ "$(aside)" = 0 ] && [ -f "$ST/launchd/com.phdengineer.app" ] \
  && pass "a failure in the middle puts the files back, and the app runs with what it had" || { fail "failure in the middle (exit $RC, $(holds), $(aside))"; cat "$WORK/out-rcfail.txt"; }
# Two at once.
printf 'touch "%s/now"; sleep 4\n' "$ST" > "$ST/at-look"; rm -f "$ST/now"
( ctl rcfirst restore "$N" --replace-data; exit "$RC" ) & first=$!
for _ in $(seq 1 100); do [ ! -f "$ST/now" ] || break; sleep 0.1; done
for c in stop start restart; do ctl rcmeanwhile "$c"; [ "$RC" != 0 ] && grep -q "a restore is running" "$WORK/out-rcmeanwhile.txt" || fail "$c during a restore (exit $RC): $(cat "$WORK/out-rcmeanwhile.txt")"; done
ctl rcsecond restore "$N" --replace-data
[ "$RC" != 0 ] && grep -q "a restore is running" "$WORK/out-rcsecond.txt" && wait "$first" && [ "$(holds)" = "0|" ] && clean && pass "a second restore, a stop and a start are refused while one runs, and the first one ends well" || { fail "two at once (exit $RC, $(holds))"; cat "$WORK/out-rcsecond.txt" "$WORK/out-rcfirst.txt"; }
rm -f "$ST/at-look"
# What waits for the next run of setup.sh --restore-from is not this command's.
mkdir "$PR/data/objects/restoring-20260101T000000Z"; mkdir "$PR/restoring"; echo 999999 > "$PR/restoring/pid"
sleep 1; ctl rcstale restore "$(basename "$(ls -d "$PR"/data/replaced-*)")" --replace-data
[ "$RC" = 0 ] && [ "$(holds)" = "1|later" ] && clean && [ -d "$PR/data/objects/restoring-20260101T000000Z" ] && pass "one that was cut off, by a power cut say, locks nobody out; files that wait for another program stay" || { fail "after a cut-off restore (exit $RC, $(holds))"; cat "$WORK/out-rcstale.txt"; }
rm -rf "$PR/data/objects/restoring-20260101T000000Z"

# Work by hand on the data, as when the files move to a disk.
APPJOB="$ST/launchd/com.phdengineer.app"
ctl rcstop stop; [ "$RC" = 0 ] && [ ! -f "$APPJOB" ] || fail "stop (exit $RC): $(cat "$WORK/out-rcstop.txt")"
ctl rcstop2 stop; [ "$RC" = 0 ] && [ ! -f "$APPJOB" ] || fail "stop, a second time (exit $RC): $(cat "$WORK/out-rcstop2.txt")"
ctl rcstopped status; grep -q "^  app  *stopped. To start it: sudo $PR/bin/phdctl start$" "$WORK/out-rcstopped.txt" || fail "status of a stopped app: $(cat "$WORK/out-rcstopped.txt")"
ctl rcstart start; [ "$RC" = 0 ] && [ -f "$APPJOB" ] || fail "start (exit $RC): $(cat "$WORK/out-rcstart.txt")"
ctl rcstart2 start; [ "$RC" = 0 ] || fail "start, a second time (exit $RC): $(cat "$WORK/out-rcstart2.txt")"
ctl rcstop3 stop; ctl rcrestart restart; [ "$RC" = 0 ] && [ -f "$APPJOB" ] && pass "stop and start: each can be run twice, status says how to start, and restart starts what was stopped" || fail "restart after a stop (exit $RC): $(cat "$WORK/out-rcrestart.txt")"
ctl rcstopwhat stop everything; [ "$RC" != 0 ] && [ -f "$APPJOB" ] && pass "stop with another word stops nothing" || fail "stop everything (exit $RC)"

# The whole way of the guide: the final backup of a removal, a new install, and that backup in it.
PHD_MACMINI_ROOT="$RR" run_setup rcpurge uninstall --purge-data --yes
FB="$(sed -n 's/^Final backup: //p' "$WORK/out-rcpurge.txt")"
[ "$RC" = 0 ] && [ -f "$FB/phd-store.sqlite" ] && [ ! -e "$PR" ] || fail "purge before the restore (exit $RC)"
restore_run rcnew ""
[ "$RC" = 0 ] && [ ! -s "$DBF" ] || fail "a new install (exit $RC)"
export PHD_TEST_PRIVATE="$FB"
ctl rcfinal restore "$FB" --replace-data
unset PHD_TEST_PRIVATE
[ "$RC" = 0 ] && [ "$(holds)" = "1|later" ] && [ "$(rows)" = "2 1 2" ] && clean && pass "the final backup of a removal is loaded into a new install, from a folder that only you may open" || { fail "final backup (exit $RC)"; cat "$WORK/out-rcfinal.txt"; }
[ "$(/usr/bin/stat -f %Lp "$DBF")" = 600 ] && [ -z "$(find "$PR/data" \( -user root -o -type f -perm +077 \) 2>/dev/null)" ] && pass "and it is the service user's alone" || fail "owner of the restored data: $(ls -lR "$PR/data" | head -20)"

# The guide's blocks for data that moves to an external disk (#card2005).
mkdir -p "$RR/Volumes/T7"; chmod 755 "$RR/Volumes" "$RR/Volumes/T7"; DT="$RR/Volumes/T7/PhDEngineer"; : > "$ST/calls.log"
guide_block rcdisk1 "$RR" "**The files:**"
[ "$RC" = 0 ] && cmp -s "$PR/data/objects/drive/later.txt" "$DT/objects/drive/later.txt" && grep -qx "PHD_OBJECTS_DIR=$DT/objects" "$PR/etc/phd.env" && [ "$(meta "$DT/objects")" = "nobody:nobody:700" ] && clean \
  && pass "the guide's block moves the files to the external disk, and the app runs with them" || { fail "move of the files (exit $RC)"; tail -20 "$WORK/out-rcdisk1.txt"; }
[ "$(grep -n -m1 "^diskutil enableOwnership $RR/Volumes/T7" "$ST/calls.log" | cut -d: -f1)" = 1 ] && pass "the owners of the disk are turned on before anything is copied" || fail "order: $(head -3 "$ST/calls.log")"
guide_block rcdisk2 "$RR" "**The database, with SQLite:**"
[ "$RC" = 0 ] && [ "$(/usr/bin/sqlite3 "$DT/data/phd-store.sqlite" "SELECT count(*) FROM r_projects")" = 2 ] && grep -qx "PHD_SQLITE_FILE=$DT/data/phd-store.sqlite" "$PR/etc/phd.env" && [ "$(meta "$DT/data")" = "nobody:nobody:700" ] && clean \
  && pass "and the database, which the app then uses there" || { fail "move of the database (exit $RC)"; tail -20 "$WORK/out-rcdisk2.txt"; }
ctl rcwhere status
[ "$(grep -cE "^  (db|files) disk +T7 connected$" "$WORK/out-rcwhere.txt")" = 2 ] && ! grep -q "backups disk" "$WORK/out-rcwhere.txt" && pass "phdctl status names the disk in the words of the guide, and nothing for what is on the Mac" || fail "status after the moves: $(cat "$WORK/out-rcwhere.txt")"
# What was copied before the owners were turned on belongs to somebody else, and the app could not open it.
chown 99:99 "$DT/objects/drive"; restore_run rcowner ""
FIX="$(sed -n 's/.*run:  \(sudo chown -R .*\)  and then this command again$/\1/p' "$WORK/out-rcowner.txt")"
[ "$RC" != 0 ] && [ -n "$FIX" ] && grep -q "objects/drive does not belong to the dashboard's user" "$WORK/out-rcowner.txt" && clean && pass "files of somebody else on the disk stop the setup, and it names the command" || { fail "files of somebody else (exit $RC)"; tail -5 "$WORK/out-rcowner.txt"; }
in_terminal "$RR" "$FIX" && restore_run rcowner2 ""
[ "$RC" = 0 ] && grep -q "Done: 0 change(s)" "$WORK/out-rcowner2.txt" && pass "after that command the setup goes through" || { fail "after the command (exit $RC): $FIX"; tail -5 "$WORK/out-rcowner2.txt"; }

# A move whose setup breaks off (#card2089). What the dashboard saves after that is not in the copy.
place() { sed -n "s|^PHD_DISK_$1=$RR/Volumes/||p; s|^PHD_DISK_$1=\$|mac|p" "$PR/etc/phd.env"; }   # role → the disk that the app uses
app_ran() { # label : `phdctl start`, then the app's own start, which writes its line into app.log; the setup goes by that
  local log="$PR/logs/app.log" n p; n="$(grep -c 'phd-start: release' "$log" 2>/dev/null || true)"; sleep 1; ctl "$1" start
  PHD_MACMINI_ROOT="$RR" /bin/bash "$PR/bin/phd-start.sh" > "$WORK/out-$1-app.txt" 2>&1 & p=$!
  for _ in $(seq 1 100); do [ "$(grep -c 'phd-start: release' "$log" 2>/dev/null || true)" = "$n" ] || break; sleep 0.1; done
  sleep 0.3; kill -TERM "$p" 2>/dev/null || true; wait "$p" || true
}
touch "$ST/no-tools"; guide_block rcbreak1 "$RR" "**The files:**" T7 back; rm -f "$ST/no-tools"
[ "$RC" != 0 ] && grep -q "Command Line Tools are missing" "$WORK/out-rcbreak1.txt" && [ -f "$PR/data/objects/drive/later.txt" ] && [ "$(place FILES)" = T7 ] && [ ! -f "$APPJOB" ] || { fail "a move that breaks off in the setup (exit $RC)"; tail -5 "$WORK/out-rcbreak1.txt"; }
app_ran rcran1; echo newer > "$DT/objects/drive/newer.txt"; chown nobody:nobody "$DT/objects/drive/newer.txt"
restore_run rcbreak2 "" --files-disk mac --no-pull
[ "$RC" != 0 ] && grep -q "the dashboard ran after the uploaded and created files went to this Mac, so that copy is old. Paste the whole block" "$WORK/out-rcbreak2.txt" && [ "$(place FILES)" = T7 ] && clean \
  && pass "a copy that is older than the last work is not taken: the setup stops, and the app goes on with the newer data" || { fail "the setup alone after the app ran (exit $RC, $(place FILES))"; tail -5 "$WORK/out-rcbreak2.txt"; }
guide_block rcbreak3 "$RR" "**The files:**" T7 back
[ "$RC" = 0 ] && [ -f "$PR/data/objects/drive/newer.txt" ] && [ "$(place FILES)" = mac ] && clean && pass "the whole block again takes the newer data along, from the disk to the Mac too" || { fail "the whole block again (exit $RC, $(place FILES))"; tail -5 "$WORK/out-rcbreak3.txt"; }
touch "$ST/no-tools"; guide_block rcgiven1 "$RR" "**The database, with SQLite:**" T7 back; rm -f "$ST/no-tools"; app_ran rcran2
PHD_MACMINI_ROOT="$RR" run_setup rcfacts facts
grep -qx "previous	DB_DISK	$RR/Volumes/T7" "$WORK/out-rcfacts.txt" && ! grep -q "^DB_DISK=" "$PR/etc/install.env" && pass "a move that was given up: the wizard still knows the disk that the app uses" || fail "facts after a move that was given up: $(grep previous "$WORK/out-rcfacts.txt")"
PHD_MACMINI_ROOT="$RR" run_setup rcgone uninstall --purge-data --dry-run --yes
[ "$RC" = 0 ] && [ "$(grep -c "would delete $DT$" "$WORK/out-rcgone.txt")" = 1 ] && pass "a removal with --purge-data finds the data there too" || { fail "the plan of a removal (exit $RC)"; grep "would delete" "$WORK/out-rcgone.txt"; }
restore_run rcgiven2 ""
[ "$RC" = 0 ] && [ "$(place DB)" = T7 ] && grep -qx "DB_DISK=$RR/Volumes/T7" "$PR/etc/install.env" && clean && pass "and the next run of the setup keeps it, with --yes too" || { fail "a run after a move that was given up (exit $RC, $(place DB))"; tail -5 "$WORK/out-rcgiven2.txt"; }
touch "$ST/no-tools"; guide_block rcalone1 "$RR" "**The database, with SQLite:**" T7 back; rm -f "$ST/no-tools"
restore_run rcalone2 "" --db-disk mac --no-pull
[ "$RC" = 0 ] && [ "$(place DB)" = mac ] && [ "$(holds)" = "1|later" ] && clean && pass "when the app did not run in between, the line of the setup alone is enough" || { fail "the setup alone (exit $RC, $(place DB), $(holds))"; tail -5 "$WORK/out-rcalone2.txt"; }
# Another disk, with a space in its name, that is erased after the copying. And a Mac that is almost full.
MD="$RR/Volumes/My Disk"; mkdir "$MD"; chmod 755 "$MD"
touch "$ST/no-tools"; guide_block rcempty1 "$RR" "**The database, with SQLite:**" "My Disk"; rm -f "$ST/no-tools"; rm -rf "$MD/PhDEngineer"
restore_run rcempty2 "" --db-disk "$MD" --no-pull
[ "$RC" != 0 ] && grep -q "My Disk holds no copy of the database yet. Paste the whole block" "$WORK/out-rcempty2.txt" && [ "$(place DB)" = mac ] && [ ! -e "$MD/PhDEngineer/data" ] && pass "a disk without a copy is not taken, and no empty database is made there" || { fail "a disk without a copy (exit $RC, $(place DB))"; tail -5 "$WORK/out-rcempty2.txt"; }
touch "$ST/low-space"; guide_block rcfull1 "$RR" "**The database, with SQLite:**" "My Disk"
[ "$RC" = 0 ] && grep -q "! less than 10 GB free on the system disk. An update needs that much" "$WORK/out-rcfull1.txt" && [ "$(place DB)" = "My Disk" ] && [ "$(/usr/bin/sqlite3 "$MD/PhDEngineer/data/phd-store.sqlite" "SELECT count(*) FROM r_projects")" = 2 ] && clean \
  && pass "a Mac that is almost full can still move its database, also to a disk with a space in its name" || { fail "a move on a full Mac (exit $RC, $(place DB))"; tail -5 "$WORK/out-rcfull1.txt"; }
PHD_MACMINI_ROOT="$RR" run_setup rcfull2 update --no-pull --yes; rm -f "$ST/low-space"
[ "$RC" != 0 ] && grep -q "Stopped: less than 10 GB free on the system disk$" "$WORK/out-rcfull2.txt" && clean && pass "an update stops there, because it builds" || { fail "an update on a full Mac (exit $RC)"; tail -5 "$WORK/out-rcfull2.txt"; }
n="$(ls "$PR/backups" | wc -l)"; guide_block rccopies "$RR" "**The nightly copies:**" "My Disk"
[ "$RC" = 0 ] && [ "$(place BACKUPS)" = "My Disk" ] && [ "$(ls "$MD/PhDEngineer/backups" | wc -l)" -gt "$n" ] && grep -q "^backup ok: $MD/PhDEngineer/backups/" "$WORK/out-rccopies.txt" && clean \
  && pass "the nightly copies move to a disk as well, and the next one is made there" || { fail "move of the nightly copies (exit $RC, $(place BACKUPS))"; tail -5 "$WORK/out-rccopies.txt"; }
no_secret_in "$WORK"/out-rc*.txt "$ST/calls.log" && pass "no secret in anything it said" || fail "a secret got out in phdctl restore"

echo "== 17. in all of the above, root opened, made and changed nothing in a folder of another account (#card2006)"
if [ "$mode" = user ]; then
  [ ! -s "$ST/root-in-folders.log" ] && pass "each account opened what is its own" || { fail "root in the folder of another account (as_user in lib/common.sh)"; sort "$ST/root-in-folders.log" | uniq -c | head -20; }
else echo "  skip: noted in the run with --user"; fi

echo
echo "macmini harness: $PASS passed, $FAIL failed  ($mode mode)"
[ "$FAIL" = 0 ]
