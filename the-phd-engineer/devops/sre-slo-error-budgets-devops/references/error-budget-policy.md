# Error budgets — computing them and enforcing the policy

An error budget is the maximum unreliability an SLO permits, treated as a resource that
feature work is allowed to spend. Without a written policy that *does something* when the
budget runs out, an SLO is theater. This file covers the math, the policy document, the
release gate, the escalation path, and a fully worked month.

## Table of contents
- [Computing the budget](#computing-the-budget)
- [Budget in minutes vs events](#budget-in-minutes-vs-events)
- [Burn: how fast you are spending](#burn-how-fast-you-are-spending)
- [The error-budget policy document](#the-error-budget-policy-document)
- [Release gating on the budget](#release-gating-on-the-budget)
- [Escalation when the budget is exhausted](#escalation-when-the-budget-is-exhausted)
- [Silver bullets and exceptions](#silver-bullets-and-exceptions)
- [A worked month](#a-worked-month)
- [PromQL for budget remaining](#promql-for-budget-remaining)
- [Sources](#sources)

## Computing the budget

```
error_budget            = 1 − SLO_target
error_budget_events     = (1 − SLO_target) × total_valid_events
error_budget_downtime   = (1 − SLO_target) × window_length     # availability SLI, full-outage equiv.
budget_remaining_ratio  = 1 − (bad_events_so_far / error_budget_events)
```

The budget is denominated in whatever the SLI counts. For a request-based availability
SLI it is a number of allowed bad requests; the "minutes of downtime" figure is a
communication aid (what it would cost if all the badness were one continuous full outage).

## Budget in minutes vs events

Minutes of full-outage-equivalent per rolling window, by target:

| SLO target | Budget | 7-day window | 28-day window | 30-day window | 90-day window |
|---|---|---|---|---|---|
| 99.0% | 1.0% | 1h 40m 48s | 6h 43m 12s | 7h 12m | 21h 36m |
| 99.5% | 0.5% | 50m 24s | 3h 21m 36s | 3h 36m | 10h 48m |
| 99.9% | 0.1% | 10m 4.8s | 40m 19s | 43m 12s | 2h 9m 36s |
| 99.95% | 0.05% | 5m 2.4s | 20m 10s | 21m 36s | 1h 4m 48s |
| 99.99% | 0.01% | 1m 0.5s | 4m 2s | 4m 19s | 12m 58s |
| 99.999% | 0.001% | 6.05s | 24.2s | 25.9s | 1m 18s |

Event budget is more honest for uneven traffic. Example: checkout does **20,000,000**
valid requests in 28 days at a **99.9%** SLO. Budget = `0.001 × 20,000,000 = 20,000` bad
requests. If a bad deploy 500s **6,500** requests before rollback, you have burned **32.5%**
of the month's budget in one incident — a number product can reason about.

## Burn: how fast you are spending

Burn rate normalizes spend to "budgets per window": `burn_rate = error_rate / (1 − SLO)`.
Budget consumed by a sustained burn = `burn_rate × (elapsed / window)`.

| Burn rate | Error rate at 99.9% SLO | Time to exhaust a 30-day budget |
|---|---|---|
| 1 | 0.1% | 30 days |
| 2 | 0.2% | 15 days |
| 10 | 1% | 3 days |
| 14.4 | 1.44% | ~50 hours |
| 100 | 10% | 7.2 hours |
| 1000 | 100% | 43.2 minutes |

Burn rate 1 is "on track to spend exactly the budget and no more" — not an emergency. The
alerting thresholds in `burn-rate-alerting.md` are chosen so that a *page* corresponds to a
burn that would blow a meaningful slice of the budget fast.

## The error-budget policy document

The policy is agreed **before** an incident, signed by both product/business and
engineering leadership, and stored with the SLO. It answers: what triggers action, what the
action is, who owns the decision, and how exceptions work. A concrete template:

```
Error-Budget Policy — checkout-api
SLO:        99.9% request availability, 28-day rolling.
Owners:     Product Lead (feature priority) + SRE Lead (reliability).

Thresholds & actions:
  Budget > 25% remaining:   Normal operations. Ship features at will.
  Budget 10–25% remaining:  Caution. New risky/large changes require SRE sign-off;
                            canary + progressive rollout mandatory; reliability bugs
                            jump the backlog.
  Budget <= 0 (exhausted):  FEATURE FREEZE. Only changes that (a) fix reliability, (b)
                            are security-critical, or (c) are approved exceptions ship.
                            Team's primary objective becomes restoring the budget.
  Budget exhausted 2 windows running: Escalate to eng director; dedicate a fraction of
                            the roadmap to reliability next quarter.

Freeze exit:   budget climbs back above 25% remaining on the rolling window.
Overrides:     VP Eng may grant a time-boxed exception (see below); logged publicly.
Review:        policy revisited each quarter with the SLO target.
```

The freeze must have teeth and an automatic exit condition, or it becomes a negotiation
every time and the budget stops meaning anything.

## Release gating on the budget

Wire the budget into CI/CD so the gate is mechanical, not a meeting. Query the SLO backend
(Prometheus, Nobl9, Datadog, GCM) in the deploy pipeline and fail closed when the budget is
gone. Example gate against Prometheus using the Sloth-generated remaining-budget metric:

```bash
#!/usr/bin/env bash
# Fail the deploy if the checkout SLO has no error budget left.
set -euo pipefail
PROM="http://prometheus.monitoring.svc:9090"
Q='slo:period_error_budget_remaining:ratio{sloth_service="checkout"}'
remaining=$(curl -sG "$PROM/api/v1/query" --data-urlencode "query=$Q" \
  | jq -r '.data.result[0].value[1]')

# remaining is a ratio in [-inf, 1]; <= 0 means exhausted.
if awk "BEGIN{exit !($remaining <= 0)}"; then
  echo "ERROR: checkout error budget exhausted (remaining=$remaining). Freeze in effect."
  echo "Only reliability/security/approved-exception changes may deploy. See error-budget-policy."
  exit 1
fi
echo "OK: error budget remaining=$remaining — deploy allowed."
```

Gate on **feature** deploys only. Never block a rollback or a reliability fix — that would
trap you below the SLO. Tag pipelines so `reliability:*` and `security:*` changes bypass.

## Escalation when the budget is exhausted

1. **Alert** — a slow-burn ticket alert (1x/3d tier) fires as the budget approaches zero;
   the exhaustion itself posts to the team channel and opens a tracking issue.
2. **Freeze** — CI gate flips to fail-closed for feature deploys automatically.
3. **Reprioritize** — the on-the-hook team pauses feature work; top reliability items
   (usually postmortem action items) become the sprint.
4. **Root-cause** — if exhaustion came from one incident, drive its postmortem; if from
   chronic low-grade burn, the SLO or the architecture is the problem.
5. **Escalate on repeat** — two consecutive exhausted windows is a management signal:
   either invest in reliability or (rarely, deliberately) lower the SLO because users do
   not actually need it that high.

## Silver bullets and exceptions

Give leadership a **limited, logged** override — the SRE Workbook's "silver bullet". A
fixed small number of exception tokens per quarter that a named executive can spend to ship
through a freeze, each recorded publicly with a reason. This keeps the policy credible
(it is not absolute) while making overrides visible and scarce, so they are not routine.

## A worked month

99.9% availability, 28-day rolling, ~20M valid requests ⇒ budget = **20,000** bad requests
(≈ 40m 19s full-outage-equivalent).

| Day | Event | Bad reqs | Budget spent | Remaining |
|---|---|---|---|---|
| 0 | Window opens | 0 | 0% | 100% (20,000) |
| 3 | Bad deploy, 8 min partial 500s before rollback | 3,000 | 15% | 85% (17,000) |
| 3 | Postmortem action items jump the backlog | — | — | 85% |
| 11 | Dependency timeout storm, 20 min | 9,500 | 47.5% | 37.5% (7,500) |
| 12 | Caution tier entered at <25%? No — still 37.5% | — | — | 37.5% |
| 19 | Slow memory leak, elevated 5xx over 6h | 6,800 | 34% | 3.5% (700) |
| 19 | **Caution → near-exhaustion**; risky changes need SRE sign-off | — | — | 3.5% |
| 22 | One more small incident | 1,200 | 6% | **−2.5% (exhausted)** |
| 22 | **Feature freeze**; CI gate fails feature deploys | — | — | negative |
| 28→ | Day-3 incident ages out of the rolling window | +3,000 back | — | climbs back |

The rolling window is why the budget recovers without a hard reset: old badness ages out
continuously. Watch the **trend**, not just the instantaneous number.

## PromQL for budget remaining

With Sloth's generated metadata rules (see `burn-rate-alerting.md`):

```promql
# Remaining budget as a ratio (1 = full, 0 = exhausted, negative = over budget).
slo:period_error_budget_remaining:ratio{sloth_service="checkout", sloth_slo="requests-availability"}

# Equivalent hand-rolled: 1 - (errors over the whole period / allowed error ratio)
1 - (
      sum(rate(http_requests_total{job="checkout", code=~"5.."}[28d]))
        /
      sum(rate(http_requests_total{job="checkout"}[28d]))
    ) / 0.001
```

For dashboards, also graph **burn rate** (`slo:current_burn_rate:ratio`) so you see spend
velocity, and project time-to-exhaustion = `remaining / current_burn_rate × window`.

## Sources

- Google SRE Workbook, ch. 4 "Error Budget Policy" — https://sre.google/workbook/error-budget-policy/
- Google SRE book, ch. 3 "Embracing Risk" — https://sre.google/sre-book/embracing-risk/
- Sloth metadata rules (`slo:period_error_budget_remaining:ratio`) — https://github.com/slok/sloth
