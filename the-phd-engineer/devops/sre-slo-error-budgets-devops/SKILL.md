---
name: sre-slo-error-budgets-devops
description: >-
  Turn SRE theory into running practice — define good SLIs, set SLOs, compute and
  enforce error budgets, and defend them with multi-window multi-burn-rate alerts.
  Covers the SLI menu per component (availability good/total, latency threshold and
  Nth-percentile, freshness, correctness, coverage), request- vs windows-based SLOs
  over rolling/calendar windows, error-budget math and release-gating policy, the
  Google SRE Workbook burn-rate table (14.4x/1h, 6x/6h, 3x/24h, 1x/3d) with real
  Prometheus/PromQL plus Sloth and Pyrra rulesets, OpenSLO (openslo/v1), Nobl9,
  Grafana SLO, Datadog and Google Cloud Monitoring SLOs, toil budgeting (<50% cap),
  on-call rotation design, incident command (IC/ops/comms leads), severity levels,
  and blameless postmortems. Use this whenever work touches SLIs/SLOs, error budgets,
  burn rate or "why does this page so much", SLO-as-code, on-call and paging load,
  incident response, or postmortems — even if the user never says "SRE" or "reliability".
  Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

# SRE in production — SLIs/SLOs, error budgets, burn-rate alerting, toil & on-call

Site Reliability Engineering is the discipline of **spending reliability deliberately**.
You do not chase 100% — you pick a target (the **SLO**), measure how users actually
experience the service (the **SLI**), and treat the gap between them as a budget
(the **error budget**) you are allowed to spend on shipping features and taking risk.
Every practice in this skill descends from that one idea: alerting exists to protect
the budget, on-call and incident response exist to stop the budget bleeding, and toil
reduction exists to buy back the engineering time to do all of it. Get the SLI right
and everything downstream — alerts, policy, dashboards, postmortem actions — has a
single source of truth. This SKILL.md is the map; depth lives in `references/`.

## Current snapshot (verified 2026-07-17 — refresh monthly)

| Thing | State | Notes |
|---|---|---|
| **SRE Workbook** burn-rate table | Stable canon | 99.9% SLO: Page 14.4x/1h+5m (2% budget), Page 6x/6h+30m (5%), Ticket 3x/24h+2h (10%), Ticket 1x/3d+6h (10%). `references/burn-rate-alerting.md` |
| **Sloth** | v0.16.0 (2026-04-04) | CLI spec `version: "prometheus/v1"`; K8s CRD `sloth.slok.dev/v1` kind `PrometheusServiceLevel`; OpenSLO input `openslo/v1alpha` (ratio + PromQL only, 30d cap, no alerting); v0.16 added K8s transformer plugins + new UI |
| **Pyrra** | v0.10.1 (2026-06-25) | CRD `pyrra.dev/v1alpha1` kind `ServiceLevelObjective`; Kubernetes or filesystem operator; generates burn-rate recording rules + 4 MWMB alerts; Prometheus 3 migration flag |
| **OpenSLO** | `openslo/v1` stable (1.0 since 2022-05) | `v2alpha1` in progress. Kinds: SLO, SLI, Service, DataSource, AlertPolicy, AlertCondition, AlertNotificationTarget. `budgetingMethod`: Occurrences / Timeslices / RatioTimeslices |
| **Nobl9** | GA (Reliability Center) | `sloctl` CLI; `sloctl convert openslo` since sloctl 0.12.0; composite (weighted) SLOs |
| **Grafana SLO** | GA (Grafana Cloud + `grafana-slo-app` plugin) | Fast-burn / slow-burn alert rules; can ingest Pyrra-generated recording rules |
| **Datadog SLO** | GA | Three types: metric-based, monitor-based, time-slice (1 or 5 min slices); rolling 7/30/90 day windows; burn-rate 2h window; SLO alerts |
| **Google Cloud Monitoring SLO** | GA | `requestBased` (`goodTotalRatio` / `distributionCut`) + `windowsBased`; `rollingPeriod` (multiple of 1 day, ≤30d) or `calendarPeriod` |

Version-sensitive: confirm tool versions before quoting flags, and re-derive burn-rate
thresholds for any SLO target other than 99.9% (the table above is target-specific).

## The mental models that drive everything

1. **The SLI is a ratio of good events to valid events, from the user's side.**
   `SLI = good_events / valid_events`, expressed 0–100%. Measure as close to the user
   as you can afford (load balancer logs > server logs > host metrics). A CPU graph is
   not an SLI; "fraction of HTTP requests served < 400ms with a non-5xx code" is.
   → `references/sli-slo-design.md`
2. **The SLO is a target for that SLI over a window; the gap is the error budget.**
   99.9% over 30 days = you may be "bad" for **0.1%** of events, which is **~43.2
   minutes** of full downtime per 30 days. That budget is the currency you spend on
   releases, experiments, and risk. → `references/error-budget-policy.md`
3. **Alert on how fast you are burning the budget, not on raw error rate.**
   `burn_rate = observed_error_rate / (1 − SLO)`. Burn rate 1 exhausts the whole budget
   exactly at the window's end; burn rate 14.4 exhausts 2% of a 30-day budget in 1 hour.
   Single-threshold alerts force a bad trade of precision vs detection time; **multi-window
   multi-burn-rate** fixes it. → `references/burn-rate-alerting.md`
4. **The error budget is a control loop, not a report.** A written **error-budget
   policy** says what happens when it runs out (feature freeze, redirect to reliability
   work) and who can override. Without the policy, the SLO is decoration.
   → `references/error-budget-policy.md`
5. **Toil is measured and capped, not tolerated.** Toil = manual, repetitive,
   automatable, tactical, no enduring value, scaling with load. Cap it at **<50%** of
   each SRE's time and spend the rest engineering it away. → `references/toil-oncall-incident.md`
6. **Incidents need a command structure, and postmortems must be blameless.** Separate
   the roles (Incident Commander, Ops/Tech lead, Comms lead); write postmortems that
   attack the system, never the human, or people stop reporting.
   → `references/toil-oncall-incident.md`

## SLI menu — pick by component type

Match the SLI to what the component does; do not force one shape on everything.

| Component | Good SLIs | Typical measurement point |
|---|---|---|
| **Request/response** (APIs, web) | Availability (non-5xx / total), latency (fraction faster than threshold), quality (fraction served non-degraded) | LB / gateway access logs |
| **Data pipeline** (batch/stream) | Freshness (fraction of data younger than X), correctness (fraction of records right), coverage (fraction of input processed), throughput | Pipeline output + audit job |
| **Storage** | Durability (objects not lost), availability (successful reads/writes), latency | Client-observed op results |

Prefer a **threshold** latency SLI ("99% of requests < 300 ms") over a percentile-as-SLO
("p99 < 300 ms") — thresholds compose into the good/total budget math cleanly and are
harder to game. Full derivations, PromQL, and worked examples in
`references/sli-slo-design.md`.

## Error-budget math you will actually use

For a target `T` over a period `P` (downtime figures assume the SLI is availability and
"bad" means fully down):

| SLO target | Bad-event budget | Downtime / 30 days | Downtime / 90 days |
|---|---|---|---|
| 99.0% | 1.0% | 7h 12m | 21h 36m |
| 99.9% | 0.1% | 43m 12s | 2h 9m 36s |
| 99.95% | 0.05% | 21m 36s | 1h 4m 48s |
| 99.99% | 0.01% | 4m 19s | 12m 58s |
| 99.999% | 0.001% | 25.9s | 1m 18s |

`error_budget_events = (1 − T) × total_events`. Budget consumed by an alert firing =
`burn_rate × (alert_window / period)`. Do not set five-nines because it sounds good —
each nine multiplies cost and operational load roughly 10x. Match the target to what
users need and what the dependency chain can physically deliver. Worked budget accounting
in `references/error-budget-policy.md`.

## Multi-window multi-burn-rate alerts — the standard shape

Single alerts fail two ways: a tight window is noisy (fires on blips, low precision);
a loose window is slow to detect and slow to reset. The SRE Workbook's answer is to fire
on a **long window** (enough budget burned to be real) gated by a **short window** (still
happening right now, so it resets fast). Recommended parameters for a **99.9%** SLO:

| Severity | Long window | Short window | Burn rate | Budget burned when it fires |
|---|---|---|---|---|
| **Page** | 1 hour | 5 min | 14.4 | 2% |
| **Page** | 6 hours | 30 min | 6 | 5% |
| **Ticket** | 24 hours (1d) | 2 hours | 3 | 10% |
| **Ticket** | 3 days | 6 hours | 1 | 10% |

Short window is always **1/12 of the long window** in this scheme. The printed Table 5-8
shows 3 rows (it drops the 3x/24h ticket); the Workbook's final worked PromQL and Sloth's
generator both use all 4. Full PromQL, the Sloth/Pyrra rulesets that generate this
automatically, and the burn-rate → time-to-exhaustion table are in
`references/burn-rate-alerting.md`.

## Workflow — from nothing to enforced SLOs

1. **Pick the user journey and its SLIs.** One or two SLIs per journey (availability +
   latency for a request path). Write the exact good/valid specification down.
   → `references/sli-slo-design.md`
2. **Set an achievable SLO.** Measure current performance for a few weeks first; set the
   target slightly below observed so the budget is real but not permanently exhausted.
3. **Compute the error budget** for your window and put it on a dashboard. Rolling window
   (continuous) unless the business truly resets monthly (calendar). → `references/error-budget-policy.md`
4. **Generate recording + burn-rate alert rules** with Sloth or Pyrra rather than
   hand-writing PromQL; wire page vs ticket routing. → `references/burn-rate-alerting.md` + `references/slo-tooling.md`
5. **Write the error-budget policy** and get it signed by product + eng: what a
   depleted budget triggers, who owns it, the exception process. → `references/error-budget-policy.md`
6. **Stand up on-call and incident response** around it: sustainable rotation, severity
   ladder, IC/ops/comms roles, blameless postmortem template. → `references/toil-oncall-incident.md`
7. **Measure toil, cap it <50%, automate down.** Feed postmortem action items and top
   pages back into the automation backlog. → `references/toil-oncall-incident.md`

## Production checklist / pitfalls that actually bite

- **SLI measured server-side only.** Server 200s while the LB times out ⇒ your SLI is
  green during an outage. Measure at the edge the user hits.
- **Percentile SLOs that hide the tail.** "p99 < 300ms" says nothing about the worst 1%;
  a threshold-ratio SLI ("99% < 300ms") is enforceable and budget-compatible.
- **Alerting on symptoms you cannot act on.** Every page must map to budget burn a human
  can affect. CPU-high with users happy is a dashboard, not a page.
- **Single-threshold burn alerts.** They are either noisy or blind. Use multi-window
  multi-burn-rate; hand-tuning one window is the classic anti-pattern.
- **An SLO with no policy.** If breaching the budget changes nothing, delete the SLO —
  it is costing dashboards and lying about rigor.
- **Chasing more nines than the dependency chain allows.** Your SLO can never exceed the
  product of your hard dependencies' SLOs. Do the multiplication.
- **Meaningless denominators.** Health-check and bot traffic in `valid_events` inflates
  availability; scope the SLI to real user requests.
- **Toil uncapped.** No time budget for reliability work ⇒ SREs become a pager-driven ops
  team and the automation backlog never ships.
- **Blameful postmortems.** One name-and-shame and you lose honest incident data forever.
  Attack the system; assume everyone acted reasonably on the information they had.
- **Hardcoding the `0.001` threshold for a different target.** The burn-rate *factors*
  (14.4/6/3/1) are target-independent, but the absolute error-ratio thresholds are
  `factor × (1 − SLO)` — a literal like `0.0144` is only correct for 99.9%. Let Sloth/Pyrra
  multiply by the budget, or recompute the literal (`references/burn-rate-alerting.md`).

## Reference map — read the one you need

| File | Read it when you are… |
|---|---|
| `references/sli-slo-design.md` | Choosing SLIs per component, writing the good/valid spec, picking targets/windows, request- vs windows-based SLOs, worked API + pipeline examples with PromQL. |
| `references/error-budget-policy.md` | Computing the budget in minutes/events, drafting the error-budget policy, gating releases, the exhaustion/escalation flow, a full worked month. |
| `references/burn-rate-alerting.md` | Deriving burn rate, the 6 Workbook approaches and why single-threshold fails, the full multi-window multi-burn-rate PromQL, and Sloth/Pyrra generated rulesets. |
| `references/toil-oncall-incident.md` | Defining/measuring/capping toil, designing a sustainable on-call rotation, incident command (IC/ops/comms + severities), and the blameless postmortem template. |
| `references/slo-tooling.md` | Choosing and wiring the tools — Prometheus + Sloth/Pyrra, OpenSLO, Nobl9, Grafana SLO, Datadog, Google Cloud Monitoring — and adopting SLOs incrementally. |

Cite the primary sources when giving authoritative answers: the **Google SRE book** and
**SRE Workbook** (sre.google/books), the **OpenSLO** spec (github.com/OpenSLO/OpenSLO),
and each tool's own docs — and confirm the running versions for anything version-sensitive.
