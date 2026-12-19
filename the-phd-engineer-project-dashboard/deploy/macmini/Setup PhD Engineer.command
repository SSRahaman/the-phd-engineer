#!/bin/bash
# Setup PhD Engineer.command — double-click this file in Finder to set up the dashboard on this Mac.
#
# It opens a Terminal window and runs `bash deploy/macmini/setup.sh wizard`: the Mac's checks, your
# password once (typed into sudo, here, never in the browser), the pinned Node, then the setup wizard in
# your browser. README.md "The easy way: double-click Setup PhD Engineer" explains each step.
#
# >>> Read 19 Dec 2026. Apple's Terminal User Guide ("Make a file executable") says a script must be
# executable to run (git keeps this file's mode 755); Apple documents no more about `.command` files.
# scriptingosx.com ("Launching Scripts #2", 2022) describes what Finder does: a double-clicked
# `.command` runs in a new Terminal window; a file that still carries the download quarantine flag
# (a ZIP from a browser) does not start. Hence README's `git clone`. Terminal starts it in your home
# folder, not here, hence the `cd`.
# >>> RULE: macOS /bin/bash 3.2 (lib/common.sh). No secret is ever typed in this window except your
# password, which sudo reads itself.
cd "$(dirname "$0")" || exit 1
/bin/bash ./setup.sh wizard "$@"
rc=$?
if [ -t 0 ]; then
  printf '\nYou can close this window (press Enter). '
  read -r _ || true
fi
exit "$rc"
