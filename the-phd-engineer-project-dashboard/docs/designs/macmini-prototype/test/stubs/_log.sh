# shellcheck shell=bash
# Sourced by every stub: record the call (argv only — stdin is never logged, as on a real Mac nothing
# else would see it either) and give the stub its state folder.
# Self-locating, so a stub run through `sudo -u` (which clears the environment) still finds it:
# the harness lays out $WORK/stubs, $WORK/state, $WORK/root, $WORK/fixtures.
W="$(cd "$(dirname "$0")/.." && pwd)"
S="$W/state"; PHD_MACMINI_ROOT="${PHD_MACMINI_ROOT:-$W/root}"; PHD_TEST_FIXTURES="${PHD_TEST_FIXTURES:-$W/fixtures}"
mkdir -p "$S"
printf '%s %s\n' "$(basename "$0")" "$*" >> "$S/calls.log"
