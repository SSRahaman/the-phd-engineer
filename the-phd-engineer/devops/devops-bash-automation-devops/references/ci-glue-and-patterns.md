# CI glue & production patterns

The reusable patterns that make shell safe to run unattended in pipelines and on servers:
retries, locking, timeouts, idempotency, and wrapping cloud CLIs — the DevOps-Bash-tools
philosophy (a `lib/` of sourced helpers + small single-purpose scripts).

## Contents
- Retries with backoff
- Timeouts
- Locking (single execution)
- Idempotency
- Wrapping cloud CLIs (JSON-driven)
- Logging
- Library layout (DevOps-Bash-tools pattern)

## Retries with backoff

Networked commands fail transiently. Retry with exponential backoff + jitter (don't
hammer):

```bash
retry() {
  local max=${RETRY_MAX:-5} delay=${RETRY_BASE:-1} attempt=1
  until "$@"; do
    (( attempt >= max )) && { echo "failed after $attempt attempts: $*" >&2; return 1; }
    local sleep=$(( delay * 2 ** (attempt - 1) ))
    sleep=$(( sleep + RANDOM % (sleep + 1) ))   # full jitter
    echo "retry $attempt/$max in ${sleep}s: $*" >&2
    sleep "$sleep"; (( attempt++ ))
  done
}
retry curl -fsS https://api.example.com/health
```

Use `curl -fsS` (`-f` fail on HTTP error, `-sS` quiet but show errors) so retries actually
trigger on 5xx.

## Timeouts

Never let a hung command wedge a pipeline:

```bash
timeout 30s curl -fsS "$url"     # kill after 30s; exit 124 on timeout
timeout -k 5s 30s long_running   # SIGTERM at 30s, SIGKILL 5s later
```

## Locking — single execution

Prevent overlapping cron runs / concurrent mutations with `flock`:

```bash
exec 9>/var/lock/mytask.lock
flock -n 9 || { echo "already running" >&2; exit 0; }
# ... critical section; lock releases when fd 9 closes (on exit) ...
```

`flock -n` = non-blocking (skip if locked); omit `-n` to wait.

## Idempotency

A re-run must be safe (CI retries, cron overlaps, manual reruns):
- `mkdir -p`, `rm -f`, `ln -sfn`, `install -D -m 0644 src dst` — all idempotent.
- Check-before-act for non-idempotent APIs: `gcloud ... describe >/dev/null 2>&1 || gcloud ... create ...`.
- Make writes atomic: write to a temp file, then `mv` (rename is atomic on the same fs).

```bash
tmp=$(mktemp)
generate_config > "$tmp"
mv -f "$tmp" /etc/app/config.yaml     # readers never see a half-written file
```

## Wrapping cloud CLIs (JSON-driven)

Always ask the CLI for JSON and parse with `jq` — never scrape human tables:

```bash
# list unhealthy instances across a project
gcloud compute instances list --format=json \
  | jq -r '.[] | select(.status!="RUNNING") | .name'

# kubectl: names of non-ready pods
kubectl get pods -o json \
  | jq -r '.items[] | select(any(.status.conditions[]?; .type=="Ready" and .status!="True")) | .metadata.name'
```

Set non-interactive flags (`--quiet`, `-y`, `CI=true`) so scripts never block on prompts.

## Logging

```bash
log()  { printf '%s [%s] %s\n' "$(date -u +%FT%TZ)" "${1}" "${*:2}" >&2; }
info() { log INFO  "$@"; }
warn() { log WARN  "$@"; }
die()  { log ERROR "$@"; exit 1; }
```

Log to **stderr** so stdout stays clean for data (pipeable). Include a UTC timestamp and
level.

## Library layout (DevOps-Bash-tools pattern)

HariSekhon/DevOps-Bash-tools organizes reusable shell as a **`lib/` of sourced helpers**
(`lib/utils.sh`, `lib/aws.sh`, `lib/gcp.sh`…) plus many small, single-purpose scripts that
`source` the lib. Adopt the same shape:

```
repo/
  lib/utils.sh        # log/retry/require_env helpers, sourced by everything
  bin/deploy.sh       # small, does one thing, sources lib
  test/*.bats
```

```bash
# top of each script
source "$(dirname "${BASH_SOURCE[0]}")/../lib/utils.sh"
require_env AWS_REGION DEPLOY_ENV     # fail fast if required env missing
```

## Pitfalls
- Retrying a non-idempotent write → duplicate side effects. Make the operation idempotent first.
- Interactive prompts hanging CI — always pass non-interactive flags.
- Logging data to stdout mixed with results — keep logs on stderr.
- `flock` on a path on tmpfs/NFS with surprising semantics — use a local lock file.
