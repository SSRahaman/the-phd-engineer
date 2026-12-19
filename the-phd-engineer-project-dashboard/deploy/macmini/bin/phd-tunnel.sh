#!/bin/bash
# Cloudflare Tunnel, started by launchd (com.phdengineer.tunnel). Runs as ROOT only to read the tunnel
# token, then runs cloudflared as the proxy user (_phdproxy), which owns nothing of the app's.
#
# >>> WHY a token in the environment and not --token-file: the token is a secret and stays in the
#     root-only store; a file cloudflared (as _phdproxy) could read would have to be readable by that
#     user at all times. In the environment it is visible only to root and to that one process.
# >>> WHY --no-autoupdate: the binary is a pinned, checksummed, root-owned release
#     (deploy/macmini/versions.env). An update is a new pin and `setup.sh update`, never a self-rewrite.
# >>> cloudflared rotates its own log (--log-directory: 1 MB x 5 files), so newsyslog does not touch it.
set -euo pipefail
set +x
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
. "$HERE/../lib/common.sh"
# shellcheck source=../lib/secrets.sh
. "$HERE/../lib/secrets.sh"
[ "$(id -u)" = 0 ] || die "phd-tunnel.sh runs as root (launchd starts it)"

for v in $(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p'); do
  case "$v" in PATH|PHD_MACMINI_ROOT|PHD_MACMINI_TEST|PHD_MACMINI_STUBS|PHD_PROXY_USER) ;; *) unset "$v" 2>/dev/null || true;; esac
done
export PATH="/usr/bin:/bin:/usr/sbin:/sbin" HOME=/var/empty

TUNNEL_TOKEN="$(secret_get CLOUDFLARE_TUNNEL_TOKEN)" || true
[ -n "$TUNNEL_TOKEN" ] || die "no tunnel token in the $(secret_store) store — run deploy/macmini/setup.sh again"
export TUNNEL_TOKEN
BIN="$PHD_HOME/runtime/cloudflared/cloudflared"
[ -x "$BIN" ] || die "cloudflared is missing at $BIN — run deploy/macmini/setup.sh again"

# exec: sudo replaces this shell, so launchd's SIGTERM reaches sudo, which passes it to cloudflared.
exec sudo -n -E -H -u "$PROXY_USER" -- "$BIN" tunnel --no-autoupdate \
  --config "$PHD_HOME/etc/cloudflared.yml" \
  --metrics 127.0.0.1:20241 \
  --log-directory "$PHD_HOME/logs/tunnel" --loglevel info \
  run
