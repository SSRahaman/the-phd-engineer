#!/bin/bash
# Scheduled calls into the app over loopback, started by launchd as ROOT (it reads the scheduler
# secret). Replaces Cloud Scheduler on the Mac.
#
#   phd-cron.sh housekeeping   POST /api/cron/housekeeping   daily   (com.phdengineer.housekeeping)
#   phd-cron.sh backup         POST /api/cron/backup         hourly  (com.phdengineer.drive-backup; the
#                                                            Google Drive backup, when that feature exists)
#   phd-cron.sh setup          POST /api/cron/setup          the self-check (setup.sh, phdctl check)
#
# >>> RESTRICTION: the secret reaches curl on STDIN as a config line (`curl -K -`), never in argv.
# printf is a shell builtin, so no process ever carries it as an argument.
# >>> curl runs as the service user, not root: root's only job here is reading the secret.
# >>> Over 127.0.0.1, not the public URL: a scheduled job must not depend on DNS, Cloudflare or the
# router being up, and the request never leaves the machine.
set -euo pipefail
set +x
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
. "$HERE/../lib/common.sh"
# shellcheck source=../lib/secrets.sh
. "$HERE/../lib/secrets.sh"
[ "$(id -u)" = 0 ] || die "phd-cron.sh runs as root"
job="${1:-}"; base="${2:-}"
case "$job" in housekeeping|backup|setup) ;; *) die "usage: phd-cron.sh housekeeping|backup|setup [base-url]";; esac
port="$(read_kv "$PHD_HOME/etc/phd.env" PORT)"; port="${port:-4319}"
# The base is loopback unless the self-check asks for the public address (phdctl check --public).
public="$(read_kv "$PHD_HOME/etc/phd.env" PHD_PUBLIC_URL)"
case "$base" in "") base="http://127.0.0.1:$port";; public) base="$public";; *) die "base must be empty or 'public'";; esac
secret="$(secret_get PHD_CRON_SECRET)" || true
[ -n "$secret" ] || die "no scheduler secret in the $(secret_store) store — run deploy/macmini/setup.sh again"
out="$(mktemp "${TMPDIR:-/tmp}/phd-cron.XXXXXX")"; trap 'rm -f "$out"' EXIT
chown "$SERVICE_USER" "$out" 2>/dev/null || true
code="$(printf 'header = "Authorization: Bearer %s"\n' "$secret" \
  | sudo -n -u "$SERVICE_USER" -- "$CURL" -sS -m 600 -K - -X POST -o "$out" -w '%{http_code}' "$base/api/cron/$job" || true)"
secret=""
stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
case "$code" in
  200) printf '%s %s ok\n' "$stamp" "$job" ;;
  404) [ "$job" = backup ] && { printf '%s backup: this release has no /api/cron/backup yet — nothing to do\n' "$stamp"; exit 0; }
       printf '%s %s: 404\n' "$stamp" "$job"; exit 1 ;;
  *)   printf '%s %s failed: HTTP %s\n' "$stamp" "$job" "${code:-none}"; head -c 2000 "$out"; echo; exit 1 ;;
esac
[ "$job" = setup ] && cat "$out"
exit 0
