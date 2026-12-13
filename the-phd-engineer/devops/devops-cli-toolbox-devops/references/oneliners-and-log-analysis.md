# One-liners & log analysis

Slicing logs and running safe batch operations — the pipelines you reach for constantly.

## Contents
- journalctl (systemd)
- The top-N pipeline
- JSON logs with jq
- Parallel batch (xargs -P)
- Live watching
- Safe file operations

## journalctl (systemd logs)

```bash
journalctl -u nginx -f                 # follow a unit's logs
journalctl -u nginx --since "1 hour ago" --no-pager
journalctl -p err -b                   # priority >= error, this boot
journalctl -u nginx -o json | jq -r 'select(.PRIORITY <= "3") | .MESSAGE'
journalctl --disk-usage                # how much journals use
```

For plain files, `tail -f`, `less +F`, and `lnav` (a log-aware pager) are the equivalents.

## The top-N pipeline (most useful log one-liner)

```bash
# top 20 client IPs in an access log
awk '{print $1}' access.log | sort | uniq -c | sort -rn | head -20

# top URLs returning 500
awk '$9==500 {print $7}' access.log | sort | uniq -c | sort -rn | head

# requests per minute
awk '{print substr($4,2,17)}' access.log | uniq -c
```

`sort | uniq -c | sort -rn` is the "count and rank" backbone — memorize it. `uniq` only
collapses **adjacent** duplicates, so `sort` first.

## JSON logs with jq

Modern apps log JSON lines — use jq, not grep:

```bash
jq -r 'select(.level=="error") | "\(.ts) \(.msg)"' app.log
jq -rs 'group_by(.status)[] | "\(.[0].status) \(length)"' app.log   # count by status
tail -f app.log | jq -r 'select(.latency_ms > 1000) | "\(.route) \(.latency_ms)"'
```

## Parallel batch — xargs -P

```bash
# gzip all logs, 4 at a time
find . -name '*.log' -print0 | xargs -0 -P4 -I{} gzip {}

# curl a list of URLs concurrently
xargs -P8 -I{} curl -fsS -o /dev/null -w '%{http_code} {}\n' {} < urls.txt
```

Always use `-print0 | xargs -0` (null-delimited) so filenames with spaces/newlines are
safe. `-P` sets parallelism.

## Live watching

```bash
watch -n2 'kubectl get pods | grep -v Running'    # refresh every 2s
watch -d 'ss -s'                                    # -d highlights changes
```

## Safe file operations

```bash
find /var/log -name '*.log' -mtime +30 -print       # PREVIEW first (print, don't delete)
find /var/log -name '*.log' -mtime +30 -delete       # then delete once verified
```

Always run destructive `find` with `-print` first to see what matches before adding
`-delete`/`-exec rm`. Never pipe untrusted `ls` output into `rm`.

## Pitfalls
- `uniq` without a preceding `sort` misses non-adjacent duplicates.
- `xargs` without `-0`/`-print0` breaks on spaces in filenames.
- Grepping JSON logs instead of `jq` → fragile on field order/formatting.
- `find -delete` before previewing with `-print` → data loss.
