---
name: devops-cli-toolbox-devops
description: >-
  The senior operator's command-line toolbox for diagnosing live production fast — the
  "secret knowledge" of CLI power tools and one-liners. Covers modern CLI replacements
  (ripgrep, fd, bat, fzf, eza, jq/yq, delta, btop, ncdu, dust), deep network debugging
  (ss, dig, mtr, tcpdump with BPF filters, nmap, curl timing, openssl s_client, ip/
  iproute2, nc/socat), performance and tracing (the USE method, strace/ltrace, perf +
  flame graphs, eBPF via bcc/bpftrace — execsnoop/opensnoop/biolatency/tcplife, plus
  sar/vmstat/iostat/pidstat), SSH and tmux mastery (ProxyJump, tunnels, ControlMaster,
  mosh), and log analysis one-liners (journalctl, sort|uniq -c|sort -rn top-N, watch,
  xargs -P). Anchored to trimstray/the-book-of-secret-knowledge. Use this whenever you
  need to debug a slow/broken box, trace a process, inspect network or TLS, tail and
  slice logs, or reach for a faster CLI tool — even phrased "the server is slow and I
  don't know why", "what's eating CPU/disk/network", or "why can't this host connect".
  Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# The DevOps CLI toolbox — power tools, one-liners, network & perf debugging

When a production box is misbehaving, speed of diagnosis comes from **knowing which single
command answers the question** — is it CPU, memory, disk I/O, network, or DNS? This skill
is the fast-path toolkit: a small set of high-leverage commands organized by the question
they answer, plus the modern replacements that make interactive debugging faster. The
guiding method is **USE — for every resource, check Utilization, Saturation, and Errors**
(Brendan Gregg): that turns "the server is slow" into a specific, checkable list.

The golden rule in production: **read-only first.** Observe (`ss`, `top`, `strace -p`,
`tcpdump -w`) before you change anything, and never blind-copy a destructive one-liner.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Area | Reach for | Note |
|---|---|---|
| **Search/inspect** | `rg` (ripgrep), `fd`, `bat`, `fzf`, `jq`, `yq` | `eza` replaced the unmaintained `exa`; verify tool availability per box |
| **Process/resource** | `btop`/`htop`, `procs`, `dust`/`ncdu`, `sar`, `pidstat` | Classic `top`/`vmstat`/`iostat` are everywhere; modern tools are nicer but may not be installed |
| **Network** | `ss` (not `netstat`), `dig`, `mtr`, `tcpdump`, `nmap`, `curl -w`, `openssl s_client` | `ss` and `ip` (iproute2) replace deprecated `netstat`/`ifconfig`/`route` |
| **Tracing** | `strace`, `perf`, **bpftrace** / **bcc** (`execsnoop`, `opensnoop`, `biolatency`, `tcplife`) | eBPF tools need a recent kernel + root/CAP_BPF; `bpftrace` one-liners are the modern default |

## Diagnose by symptom (the fast path)

- **"CPU is high"** → `top`/`btop` (which process), then `pidstat 1`, then `perf top` /
  `perf record -g` + flame graph for *where* in the code.
- **"Memory / OOM"** → `free -h`, `smem`/`ps aux --sort=-%mem`, `dmesg | grep -i oom`,
  check cgroup limits; `vmstat 1` for swap-in/out.
- **"Disk is slow / full"** → `df -h` (full?), `ncdu`/`dust` (what's big), `iostat -xz 1`
  (utilization/await), `biolatency` (I/O latency distribution).
- **"Network / can't connect"** → `ss -tlnp` (listening?), `dig`/`+trace` (DNS), `mtr host`
  (path/loss), `curl -v --resolve` (bypass DNS), `tcpdump` (on the wire),
  `openssl s_client -connect host:443` (TLS).
- **"What is this process doing?"** → `strace -p <pid> -f -e trace=network,file`,
  `lsof -p <pid>`, `/proc/<pid>/` (fd, limits, status).

## Production map — where to go

- **Modern CLI replacements** — rg/fd/bat/fzf/eza/jq/delta and interactive speed →
  `references/modern-cli-replacements.md`
- **Network debugging** — ss, dig, mtr, tcpdump/BPF, nmap, curl, openssl, iproute2 →
  `references/network-debugging.md`
- **Performance & eBPF tracing** — USE method, strace, perf + flame graphs, bcc/bpftrace,
  sar/vmstat/iostat → `references/performance-and-ebpf-tracing.md`
- **SSH & tmux** — ProxyJump, tunnels, ControlMaster, agent hygiene, tmux, mosh →
  `references/ssh-tmux-productivity.md`
- **One-liners & log analysis** — journalctl, top-N pipelines, xargs -P, watch, jq on logs →
  `references/oneliners-and-log-analysis.md`

## Pitfalls / safety
- **`netstat`/`ifconfig`/`route` are deprecated** — learn `ss`/`ip`. On modern distros they
  may not even be installed.
- **`tcpdump` without a filter on a busy host floods** — always narrow (`host x and port y`),
  and prefer `-w file.pcap` then analyze offline in Wireshark.
- **eBPF/perf need privileges + a recent kernel**; in containers you often need
  `--privileged` or `CAP_BPF`/`CAP_PERFMON`. Note when a tool won't work in a locked-down env.
- **`nmap` scans can trip IDS/alerts** — only scan hosts you're authorized to.
- Don't leave `tcpdump`/`strace` running — they add overhead; capture, then stop.

## Reference index

| Read this | When |
|---|---|
| `references/modern-cli-replacements.md` | Faster interactive search/inspect/formatting |
| `references/network-debugging.md` | Connectivity, DNS, TLS, packet-level issues |
| `references/performance-and-ebpf-tracing.md` | CPU/mem/disk/latency root-causing, tracing syscalls |
| `references/ssh-tmux-productivity.md` | Reaching hosts through bastions, persistent sessions |
| `references/oneliners-and-log-analysis.md` | Slicing logs, top-N, batch ops |
