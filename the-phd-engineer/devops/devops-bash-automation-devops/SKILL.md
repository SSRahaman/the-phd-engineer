---
name: devops-bash-automation-devops
description: >-
  Write Bash that is safe to run unattended in production CI/CD and on servers — the
  universal glue that survives even in a declarative IaC world. Covers strict mode
  (`set -euo pipefail`, `IFS=$'\n\t'`, and its real footguns), quoting and `[[ ]]` vs
  `[ ]`, `trap ... EXIT/ERR` cleanup, `mktemp`, structured functions and `getopts`
  argument parsing, portability (POSIX sh vs bashisms, GNU vs BSD/macOS coreutils),
  text processing with grep/sed/awk and `jq`/`yq`, robustness (idempotency, retries with
  backoff, `timeout`, `flock` locking, exit-code discipline, secret handling without
  leaking to argv/`ps`), and testing/linting with ShellCheck, shfmt, and bats-core, plus
  CI-glue patterns (wrapping aws/gcloud/kubectl, JSON-driven automation) in the style of
  HariSekhon/DevOps-Bash-tools. Use this whenever you write, review, or debug a shell
  script, a CI step, an entrypoint, a Dockerfile RUN, a Git hook, or a cron job — even
  when the user just says "write a script to…", "this bash is flaky", or "parse this
  output" and never mentions Bash by name. Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# Production Bash automation — safe scripting, text processing, CI glue

Bash is the **lowest common denominator of automation**: it's on every Linux box, every
CI runner, and inside every container entrypoint, so it's where declarative tools bottom
out into imperative glue. The danger is that Bash defaults are *unsafe* — an unset
variable expands to empty, a failed command in a pipeline is ignored, and an unquoted
variable word-splits and globs. Production-grade Bash is mostly about **turning those
defaults off and failing loudly and early**, so a broken deploy stops instead of silently
`rm -rf`-ing the wrong path. Everything here follows from that: make the shell strict,
quote everything, clean up on exit, and test it like real code.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Tool | Use | Note |
|---|---|---|
| **ShellCheck** | Static analysis — catches quoting, `set -e` traps, `[ ]` bugs | Run in CI; disable a check inline with `# shellcheck disable=SC2086` + reason |
| **shfmt** | Formatter (`shfmt -i 2 -ci -w`) | Consistent style; use `-d` in CI to fail on diff |
| **bats-core** | Bash unit testing (`@test`) | Test pure functions + CLIs; `setup`/`teardown`, `run`, `assert` via bats-assert |
| **jq 1.7+** | JSON query/transform | `-r` raw output, `//` default, `select`, `to_entries`, `@sh` for safe eval |
| **yq (mikefarah, Go)** | YAML/JSON/XML | Different from the Python `yq`; syntax is jq-like. Verify which is installed |
| **bash version** | `[[ ]]`, arrays, `${var,,}` need bash ≥4 | macOS ships bash 3.2 (GPLv2) — scripts may run under it; test or require `#!/usr/bin/env bash` + version guard |

## The strict-mode preamble (start every script with this)

```bash
#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'
```

- `-e` exit on any unhandled non-zero. `-u` error on unset variable. `-o pipefail` a
  pipeline fails if *any* stage fails (not just the last). `-E` makes `trap ... ERR`
  fire inside functions. `IFS=$'\n\t'` stops word-splitting on spaces (a huge source of
  filename bugs).
- **`set -e` footguns** (know these — they surprise everyone): it does *not* trigger inside
  a command used in an `if`, `&&`, `||`, or `!` context; `local x=$(cmd)` masks `cmd`'s
  exit code (declare then assign separately); a function called in a conditional disables
  `-e` for its whole body. When you need a command to be allowed to fail, be explicit:
  `cmd || true`.

Always add a cleanup trap:

```bash
tmpdir=$(mktemp -d)
cleanup() { rm -rf "$tmpdir"; }
trap cleanup EXIT
```

## Production map — where to go

- **Strict mode, quoting, traps, safety** — the safety model, `[[ ]]` vs `[ ]`, arrays,
  `trap`, secret handling → `references/strict-mode-and-safety.md`
- **Text processing** — grep/sed/awk fluency and `jq`/`yq` for structured data →
  `references/text-processing-jq-awk-sed.md`
- **Arguments & structure** — `getopts`, functions/`local`, usage/help, sourcing vs
  subshells, config → `references/arg-parsing-and-structure.md`
- **Testing & linting** — ShellCheck, shfmt, bats-core, pre-commit, CI wiring →
  `references/testing-linting-shellcheck-bats.md`
- **CI glue & patterns** — wrapping cloud CLIs, JSON-driven automation, retries/locking,
  idempotency, the DevOps-Bash-tools library pattern → `references/ci-glue-and-patterns.md`

## Production checklist / pitfalls

- **Quote every expansion**: `"$var"`, `"${arr[@]}"`, `"$(cmd)"`. Unquoted = word-split +
  glob. ShellCheck SC2086 catches most.
- **Never put secrets in argv** — they show in `ps`/`/proc`. Pass via env or stdin; scrub
  `set -x` (`set +x` around secret handling, or use `BASH_XTRACEFD`).
- **Prefer `printf` over `echo`** for anything with `-`, `\`, or variable content.
- **`local` masks exit codes** — `local x; x=$(cmd)` on two lines if you rely on `cmd`'s status.
- **Idempotency**: a re-run must be safe. Check-before-create; use `mkdir -p`, `rm -f`,
  `install -D`. CI retries and reruns should not corrupt state.
- **Concurrency**: guard shared resources with `flock`; don't assume single execution.
- **Lint + test in CI**: ShellCheck (fail on warnings) + shfmt `-d` + bats. Bash bugs are
  almost all caught statically.
- **POSIX when it must run under `/bin/sh`** (Alpine `ash`, Debian `dash`): no `[[ ]]`, no
  arrays, no `local` (technically) — set the shebang honestly and lint with `sh` dialect.

## Reference index

| Read this | When |
|---|---|
| `references/strict-mode-and-safety.md` | Setting up a robust script; quoting/traps/secrets |
| `references/text-processing-jq-awk-sed.md` | Parsing/transforming text, JSON, YAML |
| `references/arg-parsing-and-structure.md` | Building a real CLI with flags and functions |
| `references/testing-linting-shellcheck-bats.md` | Adding lint + tests + CI gates |
| `references/ci-glue-and-patterns.md` | Automating cloud CLIs, retries, locking, idempotency |
