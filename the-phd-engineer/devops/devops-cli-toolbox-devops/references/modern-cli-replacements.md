# Modern CLI replacements

Faster, friendlier drop-ins for the classic tools — they speed up interactive debugging.
Know both: the modern tool for your own shell, the classic for a bare production box where
nothing extra is installed.

## Contents
- Search & files
- Viewing & diffing
- Data (jq/yq)
- System/disk
- Fuzzy everything (fzf)

## Search & files

| Modern | Replaces | Why |
|---|---|---|
| `rg` (ripgrep) | `grep -r` | Much faster, respects `.gitignore`, smart-case, `-t py` type filters |
| `fd` | `find` | Simpler syntax (`fd '\.log$'`), fast, gitignore-aware, parallel `-x` |
| `bat` | `cat` | Syntax highlighting + line numbers + git gutter; `bat -p` for plain |
| `eza` | `ls` | Colors, git status, tree (`eza --tree`); replaced the unmaintained `exa` |

```bash
rg -n --hidden -g '!.git' 'TODO'      # search hidden files, exclude .git
rg -t yaml 'replicas:'                 # only YAML
fd -e log -x gzip {}                   # find *.log and gzip each in parallel
```

## Viewing & diffing

- `bat file` — highlighted pager; `bat -A` shows non-printing chars (tabs/CRLF — great for
  "why is this YAML broken").
- `delta` — a syntax-highlighting pager for `git diff` (`git config --global core.pager delta`).
- `difftastic` (`difft`) — structural (syntax-aware) diffs.

## Data

- `jq` for JSON, `yq` (mikefarah) for YAML — see the bash `text-processing` reference for
  full syntax. These aren't optional niceties; they're the correct way to handle structured
  CLI output (`--format json | jq ...`).

## System / disk

| Modern | Replaces | Why |
|---|---|---|
| `btop`/`htop` | `top` | Interactive, per-core, tree, kill |
| `procs` | `ps` | Readable columns, tree, search |
| `dust` | `du -sh *` | Visual tree of what's big |
| `ncdu` | `du` | Interactive disk-usage explorer (navigate + delete) |
| `duf` | `df -h` | Cleaner mount/usage table |

`ncdu /var` is the fastest way to answer "what filled the disk". `dust -d 2` for a quick
top-level breakdown.

## Fuzzy everything — fzf

`fzf` is the highest-leverage tool here: pipe anything into it for interactive fuzzy select.

```bash
kubectl get pods | fzf | awk '{print $1}'          # pick a pod interactively
ssh "$(grep -E '^Host ' ~/.ssh/config | awk '{print $2}' | fzf)"   # pick a host
git log --oneline | fzf --preview 'git show --color {1}'           # browse commits
```

Shell integrations: `Ctrl-R` (fuzzy history), `Ctrl-T` (fuzzy file), `**<Tab>` completion.

## Pitfalls
- These tools are often **not** installed on production/minimal boxes — always know the
  classic equivalent (`grep`, `find`, `ls`, `top`, `du`).
- `rg`/`fd` skip gitignored + hidden files by default — add `--hidden --no-ignore` when you
  really want everything.
