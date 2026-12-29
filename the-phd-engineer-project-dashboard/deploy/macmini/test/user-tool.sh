#!/bin/bash
# In --user mode, remember requested owners across renames. Modes are always the real BSD modes.
# Only the disposable copy has these commands on PATH. Never grant or request privileges here.
set -eu
[ "$EUID" != 0 ] || exit 2
# The kit finds these (in stubs/) before the tools with which it opens files. Each time that root opens, makes or changes something that
# lies in a folder of another account is noted, and run.sh wants no note at its end: the account could have put a link there
# (as_user in lib/common.sh). Asking (test, stat, ls) and deleting (rm) are allowed.
OWN='/(opt/phd|PhDEngineer)/(data|backups|objects|pgdata|run|build|proxy|logs/(postgres|tunnel|caddy))/.'
if [ "${PHD_AS:-root}" = root ]; then
  case "$0" in */stubs/id|*/stubs/sudo|*/stubs/stat|*/stubs/find) ;; */stubs/*)
    for a in "$@"; do [[ ! $a =~ $OWN ]] || { line="${0##*/} $*"; printf '%s\n' "${line//$'\n'/ }" >> "${0%/*}/../state/root-in-folders.log"; }; done ;;
  esac
fi
case "${0##*/}" in
  id)
    case "$*" in
      -u) /usr/bin/id -u "${PHD_AS:-root}" ;;
      -un) echo "${PHD_AS:-root}" ;;
      *) exec /usr/bin/id "$@" ;;
    esac ;;
  sudo)
    [ "$1" = -n ] || exit 2; shift
    if [ "$1" = -E ]; then shift; fi
    if [ "$1" = -H ]; then shift; fi
    [ "$1" = -u ] || exit 2
    export PHD_AS="$2"; shift 2
    [ "$1" != -- ] || shift
    # Everybody is one user here, so a folder that only its owner may enter is named by the test: the service user gets no
    # program to run that ends with its name. In the root run the folder's own mode says no.
    for last in "$@"; do :; done
    [ "$PHD_AS" != nobody ] || [ -z "${PHD_TEST_PRIVATE:-}" ] || [ "$last" != "$PHD_TEST_PRIVATE" ] || { echo "Permission denied" >&2; exit 1; }
    exec "$@" ;;
  chown)
    all=""; [ "$1" != -R ] || { all=1; shift; }
    owner="$1"; shift
    for f in "$@"; do
      if [ -n "$all" ]; then /usr/bin/find "$f" -exec /usr/bin/xattr -w phd.test.owner "$owner" {} +
      else /usr/bin/xattr -w phd.test.owner "$owner" "$f"; fi
    done ;;
  find)
    # "! -user NAME" is answered here. What has no owner noted was written by the account whose folder it lies in.
    args=(); want=""
    while [ $# -gt 0 ]; do
      if [ "$1" = '!' ] && [ "${2:-}" = -user ]; then want="$3"; shift 3; else args[${#args[@]}]="$1"; shift; fi
    done
    [ -n "$want" ] || exec /usr/bin/find "${args[@]}"
    /usr/bin/find "${args[@]}" | while IFS= read -r f; do
      owner="$(/usr/bin/xattr -p phd.test.owner "$f" 2>/dev/null || true)"
      [ -z "$owner" ] || [ "${owner%%:*}" = "$want" ] || printf '%s\n' "$f"
    done ;;
  stat)
    if [ "$2" = '%Su:%Sg:%Lp' ]; then
      owner="$(/usr/bin/xattr -p phd.test.owner "$3" 2>/dev/null || echo root:wheel)"
      bits="$(/usr/bin/stat -f %Lp "$3")"
      echo "$owner:$bits"
    else exec /usr/bin/stat "$@"; fi ;;
  install)
    if [ "${1:-} ${2:-}" = "-d -o" ]; then   # -d -o OWNER -g GROUP -m MODE FOLDER, from a block of the guide
      /usr/bin/install -d -m "$7" "$8" && exec /usr/bin/xattr -w phd.test.owner "$3:$5" "$8"
    fi
    if [ "${3:-}" = -o ]; then
      [ "$4" = root ] && [ "$5" = -g ] && [ "$6" = wheel ] || exit 2
      exec /usr/bin/install "$1" "$2" "$7" "$8"
    fi
    exec /usr/bin/install "$@" ;;
  *) for d in /bin /usr/bin; do [ ! -x "$d/${0##*/}" ] || exec "$d/${0##*/}" "$@"; done; exit 127 ;;
esac
