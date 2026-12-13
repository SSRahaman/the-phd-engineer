# Text processing — grep/sed/awk & jq/yq

Turning command output and files into decisions. Reach for structured tools (`jq`/`yq`)
when the data is structured; fall back to `awk`/`sed` for line-oriented text.

## Contents
- The decision: structured vs line-oriented
- grep essentials
- sed essentials
- awk essentials
- jq for JSON
- yq for YAML
- Safe eval with @sh

## Structured vs line-oriented

If the data is JSON, **use `jq`** — never grep JSON (key order, whitespace, and nesting
make grep fragile). If YAML, **use `yq`**. Only use `grep`/`sed`/`awk` for genuinely
unstructured/line text (logs, `/proc`, CLI tables without a `--format json`). Most cloud
CLIs support `--format json`/`-o json`; prefer that + `jq` over scraping human tables.

## grep

```bash
grep -F 'literal'          # fixed string (fast, no regex surprises)
grep -E 'a|b'              # extended regex
grep -o 'pat'              # print only the match
grep -c 'pat'              # count matches
grep -q 'pat' && echo yes  # quiet: just the exit code (for conditionals)
grep -rn --include='*.sh' 'TODO' .   # recursive with line numbers
```

Use `grep -q` in `if` conditions (no output, just status). `rg` (ripgrep) is a faster
drop-in for large trees.

## sed

```bash
sed 's/old/new/g' file            # substitute (g = all on line)
sed -i.bak 's/old/new/g' file     # in-place with a .bak backup (portable-ish)
sed -n '2,5p' file                # print lines 2-5
sed '/pattern/d' file             # delete matching lines
```

**Portability**: GNU `sed -i` takes an optional suffix without a space; BSD/macOS `sed -i`
**requires** an argument (`sed -i '' ...`). For cross-platform, provide the suffix
(`sed -i.bak`) or use a temp file + `mv`.

## awk

awk shines at column extraction and per-line computation:

```bash
awk '{print $1, $3}' file              # fields 1 and 3 (whitespace-split)
awk -F: '{print $1}' /etc/passwd       # custom field separator
awk '$3 > 1000 {print $1}' file        # condition on a field
awk '{sum+=$1} END {print sum}' file   # aggregate
df -h | awk 'NR>1 && $5+0 > 80 {print $6, $5}'  # disks over 80% (skip header)
```

`NR` = record number, `NF` = number of fields, `$0` = whole line. Prefer awk over
`cut`+`grep`+`tr` chains — it's one process and clearer.

## jq for JSON

```bash
jq -r '.items[].metadata.name' pods.json      # -r = raw (no quotes)
jq '.[] | select(.status == "RUNNING")'        # filter
jq -r '.data | to_entries[] | "\(.key)=\(.value)"'   # map to key=value
jq -r '.foo // "default"'                       # default if null/absent
kubectl get pods -o json | jq -r '.items[] | select(.status.phase!="Running") | .metadata.name'
```

- `-r` for raw string output (essential when feeding shell).
- `//` supplies a default. `select()` filters. `to_entries`/`from_entries` convert
  objects↔arrays. `@csv`/`@tsv`/`@sh` format output.

## yq (mikefarah, Go)

```bash
yq '.spec.replicas' deploy.yaml
yq -i '.image = "app:1.2.3"' deploy.yaml     # in-place edit
yq -o=json '.' file.yaml                       # convert YAML->JSON
```

Beware two different tools named `yq`: the Go **mikefarah/yq** (jq-like syntax, shown here)
and the Python **kislyuk/yq** (wraps jq). Check `yq --version` before writing scripts that
must run elsewhere.

## Safe eval with @sh

If you must turn JSON into shell variables, use `@sh` so values are properly quoted:

```bash
eval "$(jq -r '@sh "HOST=\(.host) PORT=\(.port)"' config.json)"
```

Better still, avoid `eval` — read into an array or loop `to_entries` and assign explicitly.

## Pitfalls
- Grepping JSON/YAML instead of using jq/yq → breaks on formatting changes.
- `sed -i` portability (GNU vs BSD).
- Forgetting `jq -r` → values arrive with quotes and break downstream.
- Parsing `ls` output — use globs or `find -print0 | xargs -0` instead.
