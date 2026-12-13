# Technical fundamentals map — production framing, not interview trivia

`bregman-arie/devops-exercises` on GitHub is a community-maintained corpus of
2,600+ questions and exercises spanning Linux, Jenkins, AWS, SRE, Prometheus,
Docker, Python, Ansible, Git, Kubernetes, Terraform, OpenStack, SQL, NoSQL, Azure,
GCP, DNS, Elastic, networking, and virtualization — useful as an interview-prep
breadth list and a checklist of topics a DevOps engineer should be conversant in.
It is not a production depth source, and several skills in this collection already
own the deep, implementation-grade version of these topics. This file gives the
one-paragraph "what actually matters in production" framing for each area from the
brief's fundamentals list, and routes to the sibling skill that has the real depth
so nothing here is duplicated.

## Table of contents
- [Linux](#linux)
- [Networking](#networking)
- [Git workflows](#git-workflows)
- [CI/CD principles](#cicd-principles)
- [Containers](#containers)
- [Infrastructure as Code](#infrastructure-as-code)
- [Cloud service models](#cloud-service-models)
- [Observability](#observability)
- [Databases and caching](#databases-and-caching)
- [Security basics](#security-basics)
- [Sources](#sources)

## Linux

What actually bites in production: **processes** (fork/exec, process states,
zombie vs. orphan processes, signal handling — a container's PID 1 not reaping
zombies is a real, recurring source of resource leaks in long-running containers);
**permissions** (`rwx` on user/group/other, plus the setuid/setgid/sticky bits —
any setuid binary in an image or on a host is a security-review flag, not a normal
detail); **systemd** (unit files, `systemctl status`/`journalctl -u <unit>` as the
first two commands in any service-down investigation, and why a service's restart
policy matters as much as the service itself); **disk/memory** (the "free" vs.
"available" memory distinction — page cache shows as "used" but is reclaimable, so
alerting on raw free-memory percentage produces false pages; the OOM killer's
scoring is not intuitive and killing the wrong process under memory pressure is a
common on-call surprise; disk "100% full" often means 100% of the *non-reserved*
space, since ext-family filesystems reserve a root-only percentage by default).

→ `devops-cli-toolbox-devops` for the deep diagnostic toolkit built for exactly
this (the USE method, `strace`/`ltrace`, eBPF tools like `execsnoop`/`opensnoop`,
`sar`/`vmstat`/`iostat`).

## Networking

What actually bites in production: the **OSI model** is most useful as a debugging
ladder (is this DNS, TCP, or application-layer broken — narrow it fast instead of
guessing); **TCP vs. UDP** is a retransmission/ordering-vs-latency trade-off (why
DNS, gaming, streaming, and QUIC/HTTP-3 lean UDP-based — they'd rather drop a
packet than wait for a retransmit); **DNS resolution** (resolver → root → TLD →
authoritative, and how caching/TTL means a fix can take up to a full TTL to
propagate — "it's always DNS" is a cliché because DNS failures are silent until
they aren't, and TTL misconfiguration turns a one-minute fix into an hours-long
incident); **HTTP/TLS** (the TLS handshake's latency cost, HTTP/2 multiplexing vs.
HTTP/3-QUIC's head-of-line-blocking fix, and certificate expiry as one of the most
common entirely-preventable outage causes in the industry); **subnetting** (the
CIDR math that actually gets used: usable host count = `2^(32 − prefix) − 2`);
**load balancing** (L4 vs. L7 — L4 balances connections without seeing HTTP, L7
can route on path/header but costs more per request; health checks and connection
draining on deploy are what prevent a rolling deploy from serving errors to
in-flight users).

→ `gcp-compute-networking-devops` for VPC/firewall/load-balancer implementation,
`devops-cli-toolbox-devops` for hands-on diagnostic tooling (`dig`, `mtr`,
`tcpdump` with BPF filters, `ss`, `openssl s_client`).

## Git workflows

The real production question is not "trunk-based vs. GitFlow," it's **how deploy
gets decoupled from release**. Trunk-based development (short-lived branches,
merged to main at least daily, releasable at all times) is what Accelerate's
research associates with elite delivery performance, and it works because **feature
flags** — not the branching model — are the actual mechanism that lets code reach
production before it's exposed to users. GitFlow-style long-lived release/hotfix
branches add real ceremony and real merge risk, but still fit contexts where
trunk-based development's assumptions don't hold — regulated release trains,
shrink-wrapped/versioned software with multiple supported versions in the field at
once. Pick based on that constraint, not habit.

## CI/CD principles

Three different promises, often conflated: **continuous integration** (every commit
is merged, built, and tested against main, keeping main always in a known-good
state); **continuous delivery** (every change that passes CI is deployable to
production, with a human decision gating the actual release); **continuous
deployment** (no human gate — every change that passes the pipeline ships
automatically). Know which one your pipeline actually implements before describing
it as any of the three; a pipeline with a manual "click to deploy" step is
continuous delivery, not continuous deployment, and conflating the two
miscommunicates your actual release risk to the rest of the org.

→ `gcp-gitops-cloudbuild-devops` for GCP-specific pipeline implementation.

## Containers

What actually bites in production: **images** are built from layers on a union
filesystem, and layer order determines build-cache efficiency — putting frequently-
changing files (application code) after infrequently-changing ones (dependency
installation) in a Dockerfile is the single highest-leverage build-speed fix most
teams haven't made; **registries** need authentication, image scanning, and a
policy against `:latest` in production (an unpinned tag means "production is
running whatever was pushed most recently," which is not a reproducible deployment
by definition); the **OCI (Open Container Initiative) spec** is the portability
contract that lets containerd, CRI-O, and Docker all run the same image — knowing
it exists explains why "built with Docker, run with containerd" isn't a special
case, it's the norm.

→ `kubernetes-core-devops` and `cloudnative-cncf-devops` for orchestration depth.

## Infrastructure as Code

What actually bites in production: for **Terraform**, the state file is the single
source of truth for what the tool believes exists, and it is the scariest
shared-mutable-state problem in most infra orgs — remote state with locking (not a
state file on someone's laptop or in an unlocked bucket) stops being optional the
moment a second engineer touches the same infrastructure; drift between state and
reality (someone changed something in the console) is a recurring, hard-to-debug
failure mode that `terraform plan` will surface but won't explain. For **Ansible**,
the whole value proposition is the agentless push model plus **idempotency** — a
playbook that isn't safe to run twice against the same host isn't actually done,
regardless of whether it worked the first time.

→ `gcp-iac-terraform-config-connector-devops` for full implementation depth
(state backends, module structure, Config Connector as the Kubernetes-native
alternative).

## Cloud service models

IaaS/PaaS/SaaS/FaaS is best understood as a **responsibility gradient**: it
describes exactly what you patch, scale, and secure versus what the provider does,
not a marketing tier. "Serverless" (FaaS/PaaS-style compute) does not mean "no
ops" — it moves the ops surface, it doesn't remove it: cold starts, per-invocation
concurrency limits, and provider-specific behavior differences all become the new
things you have to design around and monitor for, in place of the OS-patching and
capacity-planning work you no longer do.

→ `gcp-serverless-cloudrun-functions-devops` for concrete serverless
implementation and its actual operational surface.

## Observability

The three pillars — **metrics** (is something wrong, cheap to store, good for
alerting and trends), **logs** (what exactly happened on one specific instance or
request, expensive to store at volume, good for root-causing after an alert fires),
and **traces** (where in a distributed call graph the time actually went, essential
once a request crosses more than one or two services) — are different tools for
different questions, not competing standards; a mature system needs all three
wired together (a trace ID that lets you jump from a metric anomaly to the
specific logs for the requests that caused it). The direct link to the rest of this
skill: **you cannot write a DORA metric or an SLI you cannot query** — observability
is the prerequisite instrumentation layer under both.

→ `sre-slo-error-budgets-devops` for the full SLI/SLO/error-budget/alerting
implementation built on top of this instrumentation.

## Databases and caching

What actually bites in production: **replication** (synchronous replication costs
write latency to guarantee consistency; asynchronous replication risks replica lag
becoming a correctness bug the moment an application reads its own recent write
from a lagging replica — "read-after-write" is the specific failure mode to design
against); **connection pooling** (the single most common cause of "works perfectly
locally, falls over under production load" for a newly deployed service — every
database has a hard connection ceiling, and naively opening a new connection per
request or per pod-replica exhausts it fast); **cache invalidation** (the famous
"only two hard problems" joke persists because it's true in practice — choosing
between TTL expiry, explicit invalidation on write, and write-through caching is a
real design decision with real staleness-vs-load trade-offs, not a solved default).

→ `postgresql`, `mariadb-best-practices`, and `mongodb` skills for engine-specific
production depth (replication topology, indexing, connection limits, backup/
restore).

## Security basics

What actually bites in production: **least privilege / IAM scoping** has to be the
default posture from the first provisioned resource, not a hardening pass done
"later" — retrofitting least privilege onto a system where every service already
has broad access is far more disruptive than starting narrow and widening
deliberately; **secrets management** — the single most common real-world breach
vector on this entire list is a credential committed in plaintext to a repository
or baked into a container image, not a novel attack technique; **shift-left
scanning** (SAST/dependency scanning wired into CI, not only a pre-production gate)
catches issues while they're a one-line diff instead of a production incident.

→ `gcp-security-iam-policy-devops` for IAM/Org Policy/Workload Identity Federation
implementation depth.

## Sources

- `github.com/bregman-arie/devops-exercises` (README and repository structure) —
  topic breadth and exercise count (2,624 at time of verification) — treat the
  count as approximate and growing, the repository is actively maintained.
- Technical framing above is standard, stable systems/networking/ops knowledge,
  cross-checked against the sibling skills named in each section for consistency
  rather than independently re-verified line-by-line in this session — for anything
  version-sensitive (a specific flag, a specific API), defer to that sibling
  skill's own verified content over this summary.
