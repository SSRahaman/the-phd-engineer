# Performance & eBPF tracing

Root-cause "the box is slow" with the **USE method**: for each resource (CPU, memory, disk,
network) check **Utilization, Saturation, Errors**. Start with cheap system counters, then
reach for `strace`/`perf`/eBPF to see exactly where.

## Contents
- USE method quick table
- System counters (vmstat/iostat/sar/pidstat)
- strace / ltrace
- perf + flame graphs
- eBPF: bcc & bpftrace

## USE method quick table

| Resource | Utilization | Saturation | Errors |
|---|---|---|---|
| CPU | `top`, `mpstat -P ALL 1` | run-queue in `vmstat` (`r` col), load avg | — |
| Memory | `free -h`, `ps --sort=-%mem` | swap in/out (`vmstat` `si/so`), OOM in `dmesg` | OOMKilled |
| Disk | `iostat -xz 1` (`%util`) | `await`, queue depth (`aqu-sz`) | I/O errors in `dmesg` |
| Network | `sar -n DEV 1` | dropped/`retrans` (`ss -ti`, `nstat`) | `ip -s link` errors |

## System counters

```bash
vmstat 1                 # r (runnable), si/so (swap), us/sy/wa/id (CPU breakdown)
iostat -xz 1             # per-device %util, await (latency), r/s w/s
mpstat -P ALL 1          # per-CPU utilization (find a single hot core)
pidstat 1                # per-process CPU; pidstat -d 1 for per-process disk I/O
sar -n DEV 1             # network throughput per interface
```

High `wa` (I/O wait) in vmstat + high disk `await` = disk-bound. High `sy` = kernel/syscalls
(trace with strace/perf). High `r` >> cores = CPU saturation.

## strace / ltrace

```bash
strace -p <pid> -f -tt -e trace=network,file        # what syscalls a running process makes
strace -c -p <pid>                                   # summary: count/time per syscall
ltrace -p <pid>                                      # library calls (less common)
```

`strace` shows *why* a process is stuck (blocked in `read`? hammering `stat`? failing
`connect`?). It adds overhead — attach briefly, then detach. `strace -c` gives the syscall
that dominates time.

## perf + flame graphs

```bash
perf top                                    # live: which functions burn CPU now
perf record -F 99 -a -g -- sleep 30         # sample whole system at 99Hz for 30s with stacks
perf script | stackcollapse-perf.pl | flamegraph.pl > cpu.svg   # Brendan Gregg's FlameGraph
```

The flame graph's x-axis = proportion of samples (width = time on CPU), y-axis = stack
depth. Widest towers = where CPU goes. For off-CPU (blocked) analysis, use `offcputime`
(bcc).

## eBPF — bcc & bpftrace (the modern default)

eBPF traces kernel/user events with low overhead. Needs a recent kernel + root/`CAP_BPF`.

bcc tools (packaged as `bcc-tools`/`bpfcc-tools`):
```bash
execsnoop            # every new process (find surprise forks/cron)
opensnoop            # every file open (which config/file is being read)
biolatency           # disk I/O latency as a histogram
tcplife              # TCP sessions with duration + bytes
tcpconnect / tcpretrans   # new connections / retransmits
runqlat              # scheduler run-queue latency (CPU saturation)
```

bpftrace one-liners (ad-hoc):
```bash
bpftrace -e 'tracepoint:syscalls:sys_enter_openat { @[comm] = count(); }'   # opens by process
bpftrace -e 'tracepoint:tcp:tcp_retransmit_skb { @[comm]=count(); }'         # retransmits by process
```

## Pitfalls
- `perf`/eBPF need privileges and a matching kernel; in containers you usually need
  `--privileged` or `CAP_BPF`/`CAP_PERFMON` and host kernel access. Note when unavailable.
- `strace` can significantly slow the target — attach briefly.
- Load average includes uninterruptible (D-state, I/O) tasks on Linux — a high load with
  low CPU often means disk/network wait, not CPU.
