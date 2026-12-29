#!/bin/bash
# In --user mode, remember requested owners across renames. Modes are always the real BSD modes.
# Only the disposable copy has these commands on PATH. Never grant or request privileges here.
set -eu
[ "$EUID" != 0 ] || exit 2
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
    [ "$1" != -R ] || shift
    owner="$1"; shift
    for f in "$@"; do /usr/bin/xattr -w phd.test.owner "$owner" "$f"; done ;;
  stat)
    if [ "$2" = '%Su:%Sg:%Lp' ]; then
      owner="$(/usr/bin/xattr -p phd.test.owner "$3" 2>/dev/null || echo root:wheel)"
      bits="$(/usr/bin/stat -f %Lp "$3")"
      echo "$owner:$bits"
    else exec /usr/bin/stat "$@"; fi ;;
  install)
    if [ "${3:-}" = -o ]; then
      [ "$4" = root ] && [ "$5" = -g ] && [ "$6" = wheel ] || exit 2
      exec /usr/bin/install "$1" "$2" "$7" "$8"
    fi
    exec /usr/bin/install "$@" ;;
esac
