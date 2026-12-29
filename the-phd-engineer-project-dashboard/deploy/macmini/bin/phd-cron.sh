#!/bin/bash
# Scheduled calls into the app over loopback, started by launchd as ROOT (it reads the scheduler
# secret). Replaces Cloud Scheduler on the Mac.
#
#   phd-cron.sh housekeeping   POST /api/cron/housekeeping   daily   (com.phdengineer.housekeeping)
#   phd-cron.sh backup         POST /api/cron/backup         hourly  (com.phdengineer.drive-backup; the
#                                                            Google Drive backup, when that feature exists)
#   phd-cron.sh setup          POST /api/cron/setup          the self-check (setup.sh, phdctl check). After a restore with
#                                                            the word scheduled: the copy brings along the time of its own
#                                                            last clean-up, so that line waits for the coming night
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
query=""; [ "${3:-}" != scheduled ] || query="?scheduled=1"
[ -n "$secret" ] || die "no scheduler secret in the $(secret_store) store — run deploy/macmini/setup.sh again"
out="$(mktemp "${TMPDIR:-/tmp}/phd-cron.XXXXXX")"; trap 'rm -f "$out"' EXIT
chown "$SERVICE_USER" "$out" 2>/dev/null || true
code="$(printf 'header = "Authorization: Bearer %s"\n' "$secret" \
  | sudo -n -u "$SERVICE_USER" -- "$CURL" -sS -m 600 -K - -X POST -o "$out" -w '%{http_code}' "$base/api/cron/$job$query" || true)"
secret=""

# The self-check's lines, as ./deploy/deploy.sh prints them: mark, name, sentence and way out. Not 0: the answer is no list of checks.
# >>> WHY: the answer begins with the table of folders, and only its first 2,000 bytes were printed. The line that failed was
#     never among them, although setup.sh and the page send people here to read it (#card1918).
# >>> The service user reads the answer, never root: it comes out of the app. `cd /`: Node stops in a folder that it may not enter.
print_checks() {
  ( cd / && sudo -n -u "$SERVICE_USER" -- "$PHD_HOME/runtime/node/bin/node" -e '
    let checks;
    try { checks = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).checks; } catch { /* no list */ }
    if (!Array.isArray(checks) || !checks.length) process.exit(1);
    const mark = { ok: "✓", warn: "!", fail: "✗" }, print = (s) => console.log(s.replace(/[\x00-\x1f\x7f-\x9f]+/g, " "));
    for (const c of checks) {
      print(`  ${mark[c.state] || "?"} ${c.label}: ${c.detail}`);
      if (c.state !== "ok" && c.fix) print(`      → ${c.fix}`);
    }' "$out" )
}
if [ "$job" = setup ] && print_checks; then
  [ "$code" != 200 ] || exit 0
  echo "Something does not work: see the lines marked ✗. When it is mended, run this again."; exit 1
fi

stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
case "$code" in
  200) printf '%s %s ok\n' "$stamp" "$job" ;;
  404) [ "$job" = backup ] && { printf '%s backup: this release has no /api/cron/backup yet — nothing to do\n' "$stamp"; exit 0; }
       printf '%s %s: 404\n' "$stamp" "$job"; exit 1 ;;
  *)   printf '%s %s failed: HTTP %s\n' "$stamp" "$job" "${code:-none}"; as_user "$SERVICE_USER" head -c 2000 "$out"; echo; exit 1 ;;
esac
exit 0
