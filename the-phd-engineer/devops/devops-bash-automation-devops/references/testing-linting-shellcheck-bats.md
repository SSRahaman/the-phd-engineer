# Testing & linting — ShellCheck, shfmt, bats-core

Bash bugs are overwhelmingly caught statically. Treat shell like real code: lint on every
commit, format consistently, unit-test the logic.

## Contents
- ShellCheck
- shfmt
- bats-core unit tests
- pre-commit + CI wiring

## ShellCheck

Static analyzer that catches the classic bugs — unquoted expansions (SC2086), `local`
masking exit codes (SC2155), useless `cat`, `[ ]` pitfalls, `set -e` traps, etc.

```bash
shellcheck script.sh
shellcheck -x script.sh          # follow `source`d files
shellcheck -S warning **/*.sh    # minimum severity
```

- Disable a specific check *with a reason*, scoped to the next line:
  ```bash
  # shellcheck disable=SC2086  # word-splitting is intentional to pass multiple flags
  cmd $flags
  ```
- Set a project baseline in `.shellcheckrc` (e.g. `external-sources=true`,
  `disable=SC1090`).
- Fail CI on any finding — most are real. Don't blanket-disable.

## shfmt

Opinionated formatter (part of the `mvdan/sh` project):

```bash
shfmt -i 2 -ci -bn -w script.sh   # 2-space indent, indent case, binary ops at line start, write
shfmt -d .                        # diff mode — exits non-zero if unformatted (use in CI)
```

## bats-core unit tests

`bats` runs `@test` blocks; pair with `bats-assert` + `bats-support` for readable
assertions. Structure the script so functions are sourceable (see arg-parsing reference).

```bash
# test/parse.bats
setup() {
  load '../lib/bats-support/load'
  load '../lib/bats-assert/load'
  source "${BATS_TEST_DIRNAME}/../myscript.sh"   # sourced; main() guarded so it won't run
}

@test "parse_port extracts the port" {
  run parse_port "host:8443"
  assert_success
  assert_output "8443"
}

@test "parse_port fails on missing port" {
  run parse_port "host"
  assert_failure
}
```

- `run cmd` captures `$status` and `$output` without tripping `set -e`.
- Test pure functions and edge cases (empty input, spaces, missing args). For scripts that
  shell out, stub the external command by putting a fake earlier on `PATH`.

## pre-commit + CI wiring

`.pre-commit-config.yaml`:
```yaml
repos:
  - repo: https://github.com/koalaman/shellcheck-precommit
    rev: v0.10.0
    hooks: [{ id: shellcheck }]
  - repo: https://github.com/scop/pre-commit-shfmt
    rev: v3.8.0-1
    hooks: [{ id: shfmt, args: ["-i","2","-ci","-d"] }]
```

CI step (GitHub Actions):
```yaml
- run: shellcheck -S warning $(git ls-files '*.sh')
- run: shfmt -d .
- uses: bats-core/bats-action@main
- run: bats test/
```

## Pitfalls
- Skipping `-x` so ShellCheck can't see sourced files → missed issues.
- Not guarding `main "$@"` behind the `BASH_SOURCE` check → bats executes the script on source.
- Testing only the happy path; shell bugs live in empty/whitespace/missing-arg cases.
