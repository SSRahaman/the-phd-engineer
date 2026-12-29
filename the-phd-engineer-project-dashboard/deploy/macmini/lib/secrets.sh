# shellcheck shell=bash
# deploy/macmini/lib/secrets.sh — the ONE place that reads or writes a secret on the Mac.
#
# Two stores, chosen at install (`--secrets keychain|file`, recorded as PHD_SECRET_STORE in phd.env):
#   keychain  the System keychain (/Library/Keychains/System.keychain), one generic-password item per
#             secret: service "com.phdengineer.<NAME>", account "phd". Default.
#   file      /opt/phd/etc/secrets/secrets.env, root:wheel 0600, in a root:wheel 0700 folder.
#
# >>> RULE: only root calls these. The app, the tunnel and the cron jobs never read a store: a root
# wrapper (bin/phd-start.sh …) reads it and hands the values to the child's ENVIRONMENT.
# >>> RESTRICTION: a value never appears in argv (`ps` shows every process's arguments to every
# user on macOS), never in a log, never on the terminal. Values arrive on stdin and leave on stdout
# into a variable. `security add-generic-password -w VALUE` would put it in argv, so items are written
# through `security -i`, which reads its command line from stdin.
# >>> RESTRICTION: values are single tokens — [A-Za-z0-9._~+/=:?@%&,!*-] only (keys, codes, base64
# tokens, URLs). No space, quote, backslash or '#': the keychain's interactive parser would split or
# eat them, and a KEY=VALUE line could not hold them safely.

SECRET_NAMES_KNOWN="PHD_SECRET PHD_SETUP_CODE PHD_CRON_SECRET GOOGLE_OAUTH_CLIENT_SECRET GITHUB_OAUTH_CLIENT_SECRET CLOUDFLARE_TUNNEL_TOKEN AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY PHD_DATABASE_URL"
KEYCHAIN="$ROOT/Library/Keychains/System.keychain"
SECRETS_FILE="$PHD_HOME/etc/secrets/secrets.env"

secret_store() { read_kv "$PHD_HOME/etc/phd.env" PHD_SECRET_STORE | grep -E '^(keychain|file)$' || printf '%s' "${PHD_SECRET_STORE_DEFAULT:-keychain}"; }

_secret_name_ok() {
  case " $SECRET_NAMES_KNOWN " in *" $1 "*) return 0;; esac
  die "unknown secret name: $1"
}

_secret_value_ok() {
  case "$1" in "" | *[!A-Za-z0-9._~+/=:?@%\&,!*-]*) return 1;; esac
  return 0
}

# Is it there? (never prints the value)
secret_exists() { # NAME
  _secret_name_ok "$1"
  case "$(secret_store)" in
    keychain) security find-generic-password -a phd -s "com.phdengineer.$1" "$KEYCHAIN" >/dev/null 2>&1 ;;
    file) [ -f "$SECRETS_FILE" ] && grep -q "^$1=" "$SECRETS_FILE" ;;
  esac
}

# The value on stdout. Callers capture it: v="$(secret_get NAME)".
secret_get() { # NAME
  _secret_name_ok "$1"
  case "$(secret_store)" in
    keychain) security find-generic-password -a phd -s "com.phdengineer.$1" -w "$KEYCHAIN" 2>/dev/null ;;
    file)
      # >>> RULE: refuse a secrets file anyone but root could have written or can read.
      [ "$(file_meta "$SECRETS_FILE")" = "root:$(id -gn root):600" ] || die "$SECRETS_FILE must be owned by root with mode 600"
      read_kv "$SECRETS_FILE" "$1" ;;
  esac
}

# Store the value read from stdin (one line). Replaces an existing item only when asked to.
secret_put() { # NAME [--replace]   < value
  _secret_name_ok "$1"
  local name="$1" value
  IFS= read -r value || true
  _secret_value_ok "$value" || die "the value for $name is empty or has characters a secret here may not contain"
  if [ "${2:-}" != "--replace" ] && secret_exists "$name"; then return 0; fi
  if [ -n "${DRY_RUN:-}" ]; then printf '  [dry-run] would store %s in the %s\n' "$name" "$(secret_store)"; return 0; fi
  case "$(secret_store)" in
    keychain)
      # stdin of `security -i` is the command; the value never reaches argv.
      printf 'add-generic-password -U -a phd -s com.phdengineer.%s -l PhD-Engineer-%s -w %s %s\n' "$name" "$name" "$value" "$KEYCHAIN" \
        | security -i >/dev/null 2>&1 || die "could not store $name in the System keychain"
      ;;
    file)
      local dir tmp; dir="$(dirname "$SECRETS_FILE")"
      ( umask 077; mkdir -p "$dir"; chmod 700 "$dir"
        tmp="$(mktemp "$dir/.secrets.XXXXXX")"
        { [ -f "$SECRETS_FILE" ] && grep -v "^$name=" "$SECRETS_FILE"; printf '%s=%s\n' "$name" "$value"; } > "$tmp"
        chmod 600 "$tmp"; mv -f "$tmp" "$SECRETS_FILE" ) || die "could not store $name in $SECRETS_FILE"
      ;;
  esac
  value=""
}

secret_delete() { # NAME
  _secret_name_ok "$1"
  secret_exists "$1" || return 0
  case "$(secret_store)" in
    keychain) security delete-generic-password -a phd -s "com.phdengineer.$1" "$KEYCHAIN" >/dev/null 2>&1 ;;
    file) local tmp; tmp="$(mktemp "$(dirname "$SECRETS_FILE")/.secrets.XXXXXX")"; grep -v "^$1=" "$SECRETS_FILE" > "$tmp" || true; chmod 600 "$tmp"; mv -f "$tmp" "$SECRETS_FILE" ;;
  esac
}

# A part of an address, with the letters that stand in it as % and two digits (%2F is /).
# >>> RULE: first cut out, then decoded. In the whole address a decoded & or @ would stand where the cuts are made.
_decoded() { printf '%b' "${1//%/\\x}" 2>/dev/null; }

# Is the address in PHD_DATABASE_URL the Mac's own PostgreSQL, as setup.sh stores it: the database phd over the socket in
# $PHD_HOME/run? The nightly copy can hold only that one. The host stands in ?host=, after socket: or between @ and the path.
# >>> RULE: it reads an address as the app's own driver does (test/macmini.test.ts asks both). Where the two did not agree, the app
#     used the Mac's own database and no nightly copy held it (#card2012).
# >>> WHY the host and not the whole address: a certificate that lies in $PHD_HOME made another server count as this Mac (#card1919).
own_database() { # ADDRESS
  local host db="${1%%\?*}"
  case "$1" in
    # The driver's short form: the folder of the socket, a space, the name of the database.
    /*) host="${1%% *}"; db="${1#* }"; db="${db%% *}" ;;
    # Here the driver looks at no ?host=, and what stands between // and the next /, such as a user, is no part of the folder.
    socket:*) host="${db#socket:}"; case "$host" in //*) host="/${host#//*/}" ;; esac; db="${1##*[?\&]db=}"; db="${db%%\&*}" ;;
    *[?\&]host=*) host="${1##*[?\&]host=}"; host="${host%%\&*}" ;;
    *) host="${db#*//}"; host="${host##*@}"; host="${host%%/*}"; host="${host%:[0-9]*}" ;;
  esac
  host="$(_decoded "$host")"
  [ "${host%/}" = "$PHD_HOME/run" ] && [ "$(_decoded "${db##*/}")" = phd ]
}

# Generators. Only /dev/urandom and base tools: no Python on a fresh Mac.
new_key()  { head -c 48 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n'; }                     # 64 chars
# >>> WHY od and not `tr -dc … < /dev/urandom | head`: under `set -o pipefail` the SIGPIPE that stops
#     tr fails the whole pipeline and the code comes out empty. 32 letters divide 256, so n % 32 is unbiased.
new_code() {
  local a='ABCDEFGHJKLMNPQRSTUVWXYZ23456789' out='' n i=0
  for n in $(head -c 16 /dev/urandom | od -An -tu1); do
    out="$out${a:$((n % 32)):1}"; i=$((i + 1))
    case "$i" in 4|8|12) out="$out-";; esac
  done
  printf '%s' "$out"                                                                                # XXXX-XXXX-XXXX-XXXX
}

# Create what is missing; never rotate what exists (rotating PHD_SECRET signs everyone out and makes
# stored git credentials unreadable — the same rule as deploy/deploy.sh).
secrets_ensure_core() {
  secret_exists PHD_SECRET      || { new_key  | secret_put PHD_SECRET;      ok "created the encryption secret (PHD_SECRET)"; }
  secret_exists PHD_SETUP_CODE  || { new_code | secret_put PHD_SETUP_CODE;  ok "created the one-time setup code"; }
  secret_exists PHD_CRON_SECRET || { new_key  | secret_put PHD_CRON_SECRET; ok "created the scheduler secret (PHD_CRON_SECRET)"; }
}
