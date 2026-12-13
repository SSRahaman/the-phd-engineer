# Strict mode, quoting, traps & safety

The safety model that makes a script fail loudly instead of corrupting state.

## Contents
- Why the defaults are unsafe
- Strict mode and its footguns
- Quoting & word-splitting
- `[[ ]]` vs `[ ]`, arrays
- Traps & cleanup
- Secret handling

## Why the defaults are unsafe

Plain Bash: an unset variable expands to empty (`rm -rf "$DIR/"` with unset `DIR` → `rm -rf /`),
a mid-pipeline failure is ignored (`curl … | tar x` "succeeds" if curl 404s), and unquoted
`$var` splits on whitespace and glob-expands. Production Bash flips these off.

## Strict mode

```bash
set -Eeuo pipefail
IFS=$'\n\t'
```

| Flag | Effect |
|---|---|
| `-e` (errexit) | Exit on unhandled non-zero return |
| `-u` (nounset) | Error on expanding an unset variable |
| `-o pipefail` | A pipeline returns the first non-zero, not just the last |
| `-E` (errtrace) | `ERR` trap is inherited by functions/subshells |
| `IFS=$'\n\t'` | Split only on newline/tab, not spaces |

**Footguns of `-e`** (memorize — they cause "why didn't my script stop?"):
- Disabled inside `if cmd`, `while cmd`, `cmd && …`, `cmd || …`, `! cmd`. The *tested*
  command may fail without exiting.
- `local var=$(cmd)` / `export var=$(cmd)` — the `local`/`export` succeeds, masking `cmd`'s
  exit. Split it: `local var; var=$(cmd)`.
- A function invoked in a condition runs with `-e` **suppressed for its entire body**.
- Arithmetic `((x++))` returns non-zero when the result is 0 → unexpected exit. Use
  `x=$((x+1))` or `((x++)) || true`.

When a command is *allowed* to fail: `cmd || true`, or capture: `if ! output=$(cmd 2>&1); then …`.

## Quoting & word-splitting

Quote every expansion unless you have a specific reason not to:

```bash
cp "$src" "$dst"                 # not: cp $src $dst
for f in "$@"; do echo "$f"; done
rm -rf "${tmpdir:?tmpdir unset}" # :? aborts if unset/empty — guards catastrophic rm
```

- `"$@"` (quoted) preserves each argument; `$*` joins them — almost always want `"$@"`.
- `"${var:?message}"` errors out if unset — use it to guard destructive paths.
- `"${var:-default}"` supplies a default; `"${var:=default}"` also assigns.

## `[[ ]]` vs `[ ]`, arrays

- Prefer `[[ ... ]]` (bash builtin): no word-splitting inside, supports `&&`, `||`, `=~`
  regex, `<`/`>`. `[ ... ]` (POSIX `test`) is fine but error-prone with unquoted vars.
- Arrays are bash-only and the correct way to build argument lists:

```bash
args=(--verbose --output "$file")
mycmd "${args[@]}"               # each element stays one word
mapfile -t lines < file.txt      # read lines into an array safely
```

Never build a command in a plain string and run it unquoted — that re-splits and globs.

## Traps & cleanup

```bash
tmp=$(mktemp -d)
cleanup() { rc=$?; rm -rf "$tmp"; exit "$rc"; }
trap cleanup EXIT              # runs on any exit (success, error, signal-then-exit)
trap 'echo "failed at line $LINENO" >&2' ERR
```

- `EXIT` fires once on any termination — the right place to remove temp files, kill
  children, release locks.
- Use `mktemp -d` (never a hardcoded `/tmp/mydir` — predictable temp paths are a symlink/
  race security bug).

## Secret handling

- **Never pass secrets as arguments** — `ps`, `/proc/<pid>/cmdline`, and shell history
  expose them. Use environment variables or stdin: `curl -H @<(printf 'Authorization: Bearer %s' "$TOKEN")` or `--data @-`.
- Guard tracing: secrets leak under `set -x`. Wrap: `set +x; do_secret_thing; set -x`, or
  redirect xtrace to a fd you control (`BASH_XTRACEFD`).
- Don't `echo` secrets into logs; scrub before logging.

## Pitfalls
- Forgetting `pipefail` → `false | true` "succeeds".
- `local x=$(cmd)` hiding failures.
- Unquoted `$var` in `rm`/`cp`/`for`.
- Hardcoded temp paths instead of `mktemp`.
