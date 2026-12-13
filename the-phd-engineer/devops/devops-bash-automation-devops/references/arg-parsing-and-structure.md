# Arguments & script structure

Turn a throwaway script into a maintainable CLI: flag parsing, functions, usage, and how
to make a file both runnable and sourceable.

## Contents
- Script skeleton
- `getopts` (short flags)
- Long flags (manual loop)
- Functions & `local`
- Usage/help & `--`
- Sourceable vs executable

## Script skeleton

```bash
#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

SCRIPT_NAME=${0##*/}

usage() {
  cat >&2 <<EOF
Usage: $SCRIPT_NAME [-v] [-o OUTFILE] INPUT...
  -v          verbose
  -o OUTFILE  write to file (default: stdout)
  -h          help
EOF
}

main() {
  local verbose=0 outfile=""
  # ... parse args, do work ...
}

main "$@"
```

## `getopts` (short flags — POSIX, reliable)

```bash
verbose=0 outfile=""
while getopts ":vo:h" opt; do
  case $opt in
    v) verbose=1 ;;
    o) outfile=$OPTARG ;;
    h) usage; exit 0 ;;
    \?) echo "Unknown option -$OPTARG" >&2; usage; exit 2 ;;
    :)  echo "Option -$OPTARG needs an argument" >&2; exit 2 ;;
  esac
done
shift $((OPTIND - 1))     # remaining args are positional in "$@"
```

- The leading `:` in `":vo:h"` enables silent error handling (the `\?`/`:` cases).
- A letter followed by `:` (like `o:`) takes an argument in `$OPTARG`.
- `shift $((OPTIND-1))` drops the parsed flags so `"$@"` holds positionals.

## Long flags (`--name`) — manual loop

`getopts` doesn't do long options. For `--verbose`/`--output`:

```bash
args=()
while [[ $# -gt 0 ]]; do
  case $1 in
    -v|--verbose) verbose=1; shift ;;
    -o|--output)  outfile=$2; shift 2 ;;
    --output=*)   outfile=${1#*=}; shift ;;
    -h|--help)    usage; exit 0 ;;
    --) shift; args+=("$@"); break ;;    # end of options
    -*) echo "Unknown option: $1" >&2; exit 2 ;;
    *)  args+=("$1"); shift ;;
  esac
done
set -- "${args[@]}"
```

## Functions & `local`

- Declare variables `local` inside functions to avoid leaking globals.
- Return status via `return N`; return *data* via stdout (`echo`) and capture with
  `x=$(func)`. Remember `local x; x=$(func)` on two lines if you need the exit code.
- Keep functions small and named for what they do; `main "$@"` at the bottom.

## Usage/help & `--`

- Print usage to **stderr** and exit non-zero on bad input; to stdout and exit 0 on `-h`.
- Support `--` to end option parsing so filenames beginning with `-` work.

## Sourceable vs executable

Make a file usable both as a command and as a library (for testing):

```bash
# ... function definitions ...
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  main "$@"     # only run when executed, not when sourced
fi
```

This lets bats source the script to unit-test its functions without executing `main`.

## Config
- Precedence convention: flags > environment variables > config file > defaults.
- Read env with defaults: `: "${LOG_LEVEL:=info}"`.
- Avoid parsing complex config in bash — if it's YAML/JSON, use `yq`/`jq`.

## Pitfalls
- Using `$1`/`$2` positionally without validating count → silent wrong behavior; check
  `[[ $# -ge 1 ]]` and print usage.
- Forgetting `shift $((OPTIND-1))`.
- Reading options after positional args with `getopts` (it stops at the first non-option).
