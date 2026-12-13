# SLO tooling — Prometheus/Sloth/Pyrra, OpenSLO, Nobl9, Grafana, Datadog, Cloud Monitoring

The math is identical everywhere — good/valid ratio, error budget, multi-window
multi-burn-rate. What differs between tools is *where the SLO definition lives as
source of truth* and *who computes the burn-rate rules for you*. Pick by where your
metrics already are and how much you want to own as code versus configure in a UI.

## Table of contents
- [Decision guide](#decision-guide)
- [Prometheus-native: Sloth vs Pyrra](#prometheus-native-sloth-vs-pyrra)
- [OpenSLO — the portable spec](#openslo--the-portable-spec)
- [Nobl9](#nobl9)
- [Grafana SLO](#grafana-slo)
- [Datadog SLO](#datadog-slo)
- [Google Cloud Monitoring SLO](#google-cloud-monitoring-slo)
- [Adopting incrementally](#adopting-incrementally)
- [Pitfalls](#pitfalls)
- [Sources](#sources)

## Decision guide

| Situation | Reach for |
|---|---|
| Already on Prometheus, want SLOs as files in git, no UI needed | **Sloth** |
| Already on Prometheus/Kubernetes, want a UI, dashboards, and an operator | **Pyrra** |
| Multiple backends (Prometheus, Datadog, CloudWatch…) and want one portable YAML spec | **OpenSLO** (+ a platform that imports it) |
| Want a managed SaaS: composite SLOs, anomaly detection, many data-source integrations, no infra to run | **Nobl9** |
| Already paying for Grafana Cloud | **Grafana SLO** |
| Already all-in on Datadog | **Datadog SLO** |
| Already all-in on GCP | **Google Cloud Monitoring SLO** |

## Prometheus-native: Sloth vs Pyrra

| | Sloth | Pyrra |
|---|---|---|
| Version (verified 2026-07-17) | v0.16.0 | v0.10.1 |
| Runs as | CLI (generate once, commit the output) or a Kubernetes controller | Kubernetes operator or a filesystem daemon, plus a web UI |
| Input | `prometheus/v1` plain YAML, `sloth.slok.dev/v1` CRD, or OpenSLO `openslo/v1alpha` (ratio+PromQL SLIs only, 30d cap, no alerting) | `pyrra.dev/v1alpha1` CRD or filesystem YAML |
| Output | `PrometheusRule`-shaped recording + alert rules | `PrometheusRule` recording + alert rules, plus a UI showing budget burndown |
| Best fit | GitOps — generate in CI, commit the rules file, no cluster dependency to view it | A live cluster where you want SREs clicking through a UI, not just reading YAML |

Full input/output examples for both, including the exact field-name differences between
Sloth's two input forms, are in `burn-rate-alerting.md` — this file is about *when* to
reach for which tool, not the ruleset itself.

## OpenSLO — the portable spec

OpenSLO (`apiVersion: openslo/v1`, stable since 2022-05; `v2alpha1` in progress) is a
spec, not a platform — the point is that Sloth, Nobl9, and others can import and export
it, so the SLO definition itself isn't locked into one vendor's YAML shape.

**Kinds:** `SLO`, `SLI`, `Service`, `DataSource`, `AlertPolicy`, `AlertCondition`,
`AlertNotificationTarget`.

```yaml
apiVersion: openslo/v1
kind: SLO
metadata:
  name: checkout-availability
  displayName: Checkout API availability
  labels:
    team: checkout
spec:
  description: Non-5xx ratio for the checkout API, measured at the ingress gateway.
  service: checkout-service
  indicator:
    metadata:
      name: checkout-availability-ratio
    spec:
      ratioMetric:
        counter: true
        good:
          metricSource:
            metricSourceRef: prometheus-prod
            type: Prometheus
            spec:
              query: sum(rate(http_requests_total{job="checkout",code!~"5.."}[5m]))
        total:
          metricSource:
            metricSourceRef: prometheus-prod
            type: Prometheus
            spec:
              query: sum(rate(http_requests_total{job="checkout"}[5m]))
  timeWindow:
    - duration: 28d
      isRolling: true
  budgetingMethod: Occurrences
  objectives:
    - displayName: Availability
      target: 0.999
  alertPolicies:
    - alertPolicyRef: checkout-burn-rate-page
---
apiVersion: openslo/v1
kind: AlertCondition
metadata:
  name: checkout-burn-rate-1h
spec:
  severity: page
  condition:
    kind: burnrate
    op: gte
    threshold: 14.4
    lookbackWindow: 1h
    alertAfter: 5m
---
apiVersion: openslo/v1
kind: AlertPolicy
metadata:
  name: checkout-burn-rate-page
spec:
  conditions:
    - conditionRef: checkout-burn-rate-1h
  notificationTargets:
    - targetRef: checkout-oncall-pagerduty
```

`budgetingMethod` is `Occurrences` (request-based), `Timeslices`, or `RatioTimeslices`
(windows-based) — see the request-based vs windows-based comparison in
`sli-slo-design.md`. Note the shape of `AlertCondition`: `kind: burnrate` is a
**single-window** primitive — one `threshold` plus one `lookbackWindow`. The spec itself
does not define a boolean AND across multiple conditions, so getting the full
multi-window multi-burn-rate behavior from pure OpenSLO depends on the importing
platform's alerting engine layering it on top (Nobl9's own alerting does this) — don't
assume declaring two `AlertCondition`s and referencing both from one `AlertPolicy`
automatically ANDs them without checking how your specific platform evaluates that list.

**Interop:** Sloth accepts `openslo/v1alpha` as an input format directly (with the caps
noted above). Nobl9's `sloctl convert openslo` (sloctl 0.12.0+) converts between OpenSLO
and Nobl9's native format in both directions.

## Nobl9

`sloctl` is the CLI; SLOs are applied the same way any Kubernetes-style manifest is:

```bash
sloctl apply -f checkout-slo.yaml
sloctl get slo -p checkout
sloctl convert openslo -f checkout-slo.yaml     # since sloctl 0.12.0
```

```yaml
apiVersion: n9/v1alpha
kind: SLO
metadata:
  name: checkout-availability
  displayName: Checkout API availability
  project: checkout
spec:
  description: Non-5xx ratio for the checkout API, measured at the ingress gateway.
  service: checkout-service
  budgetingMethod: Occurrences
  indicator:
    metricSource:
      name: prometheus-prod
      kind: Agent
  objectives:
    - displayName: Availability
      name: availability-99-9
      target: 0.999
      op: lt
      value: 1
      rawMetric:
        query:
          prometheus:
            promql: |
              sum(rate(http_requests_total{job="checkout",code=~"5.."}[5m]))
  timeWindows:
    - unit: Day
      count: 28
      isRolling: true
  alertPolicies:
    - checkout-burn-rate-page
```

Nobl9 builds on this foundation with **composite SLOs** — weighting several dependent
SLOs (e.g., three services on a checkout path) into one end-to-end "journey" SLO, which
raw Prometheus rules don't give you for free — plus its own multi-window multi-burn-rate
alerting layered on top of whatever OpenSLO's single-window `AlertCondition` exposes.

## Grafana SLO

Available in Grafana Cloud (or self-hosted via the `grafana-slo-app` plugin). Define the
SLO in the UI or as code; Grafana computes the recording rules and burn-rate alert rules
for you. Two alert classes, Grafana's own vocabulary for the same page/ticket split used
everywhere else in this skill:

- **Fast-burn** — minutes-to-hours window; pages.
- **Slow-burn** — hours-to-days window; tickets.

Because Pyrra, Sloth, and Grafana SLO all ultimately produce standard Prometheus
recording/alert rules, a common pattern is generating the ruleset with Pyrra or Sloth and
importing the recording rules into Grafana Cloud's Prometheus/Mimir instance — Grafana's
SLO dashboards and alerting UI then sit on top of a ruleset you still own as code.

## Datadog SLO

Three SLO types:

| Type | Basis | How the SLI is computed |
|---|---|---|
| **Metric-based** | Count-based | `sum(good events) / sum(total events)` from two metric queries — maps to request-based/Occurrences |
| **Monitor-based** | Time-based | SLI derived from an existing Datadog Monitor's uptime |
| **Time-slice** | Time-based | Good/bad decided per time slice directly on the SLO (metric, filter, threshold) — no monitor required |

- **Rolling windows:** 7, 30, or 90 days.
- **Burn-rate alerts:** evaluated over a rolling **2-hour** window. Default UI severity
  bands: critical above **6x**, warning/elevated between **1x and 6x** — narrower than the
  Workbook's four-tier table, so treat Datadog's default as a starting point and add your
  own long-window (multi-day) monitor for the slow-leak case a fixed 2-hour window is
  structurally blind to.
- **Error budget:**
  ```
  error_budget_remaining% = 100 × (current_status − target) / (100 − target)
  ```
  Same shape as the general formula in `error-budget-policy.md`, expressed as a percentage
  of the gap rather than a raw event count.

## Google Cloud Monitoring SLO

A `ServiceLevelObjective` resource sits under a `Service`. Two SLI shapes:

- **`requestBased`** — `goodTotalRatio` (good/total metric filters, request-based) or
  `distributionCut` (fraction of a distribution metric falling in a range — this is how
  you express a latency-threshold SLI, e.g. "95% of requests under 200ms," as a range cut
  on a latency histogram).
- **`windowsBased`** — per-time-window pass/fail via `goodTotalRatioThreshold` (or another
  threshold shape) — GCM's name for the windows-based/Timeslices method.

Period is either `rollingPeriod` (seconds, must be a multiple of 1 day, ≤30d — e.g.
`"2592000s"` = 30 days) or `calendarPeriod` (`DAY`/`WEEK`/`MONTH`/…).

```json
{
  "displayName": "Checkout availability 99.9%",
  "serviceLevelIndicator": {
    "requestBased": {
      "goodTotalRatio": {
        "goodServiceFilter": "metric.type=\"loadbalancing.googleapis.com/https/request_count\" AND metric.labels.response_code_class!=\"5xx\"",
        "totalServiceFilter": "metric.type=\"loadbalancing.googleapis.com/https/request_count\""
      }
    }
  },
  "goal": 0.999,
  "rollingPeriod": "2592000s"
}
```

Burn-rate alerting policies use the `select_slo_burn_rate(slo_resource_name,
lookback_period)` MQL time-series selector, compared with `COMPARISON_GT` against a
`thresholdValue` burn-rate factor (e.g. `2`). Google's own guidance is to use **two**
separate alerting policies — a fast-burn policy (short lookback, high factor) and a
slow-burn policy (long lookback, low factor) — and to use the policy's `AND` combiner
across the long- and short-window `select_slo_burn_rate` conditions to get the same
multi-window multi-burn-rate shape used everywhere else in this skill, expressed in MQL
instead of PromQL.

## Adopting incrementally

1. Start with **one** SLO on one critical user journey, request-based, rolling window.
   Resist defining twenty SLOs on day one — nobody will watch them.
2. Hand-write the query once (PromQL or your platform's equivalent) so the team
   understands the math, then switch to a generator (Sloth/Pyrra/your platform's own) so
   nobody hand-edits a burn-rate literal again.
3. Ship the **ticket-tier** alert before the page-tier alert — it validates the SLI and
   thresholds against real traffic without waking anyone up.
4. Turn on the **page tier** only once the ticket tier has run quiet-when-healthy,
   noisy-when-not for a couple of weeks.
5. Only then write the error-budget policy and wire the release gate
   (`error-budget-policy.md`) — a policy over an unvalidated SLO just produces a freeze
   nobody trusts.
6. Add SLOs journey by journey, reusing the same recording-rule/generator pattern, instead
   of a company-wide big-bang rollout.

## Pitfalls

- **Running Sloth and Pyrra against the same series with different window sets** and being
  surprised the dashboards disagree — pick one generator per SLO, not one per team member.
- **Treating Datadog's default 2-hour burn-rate window as sufficient on its own.** It
  structurally cannot see a 1x/3-day-style slow leak; add a long-window monitor yourself.
- **Assuming OpenSLO's `AlertCondition` gives you multi-window AND for free.** It's a
  single-window primitive — the AND comes from the platform importing it, not the spec.
- **Picking a SaaS SLO platform before the metrics pipeline can even answer the good/total
  query.** Fix the SLI's data source first (`sli-slo-design.md`), then pick the tool that
  renders it — the tool cannot fix a measurement point that's wrong.

## Sources

- Sloth — https://sloth.dev/ , https://github.com/slok/sloth
- Pyrra — https://pyrra.dev/ , https://github.com/pyrra-dev/pyrra
- OpenSLO spec — https://github.com/OpenSLO/OpenSLO
- Nobl9 sloctl user guide — https://docs.nobl9.com/sloctl-user-guide/
- Nobl9 YAML guide — https://docs.nobl9.com/yaml-guide/
- Grafana SLO — https://grafana.com/docs/grafana-cloud/alerting-and-irm/slo/introduction/
- Datadog SLOs — https://docs.datadoghq.com/service_management/service_level_objectives/
- Datadog burn-rate alerts — https://docs.datadoghq.com/service_management/service_level_objectives/burn_rate/
- Google Cloud Monitoring SLO API — https://docs.cloud.google.com/stackdriver/docs/solutions/slo-monitoring/api/api-quick-ref
- Google Cloud Monitoring burn-rate alerting — https://cloud.google.com/stackdriver/docs/solutions/slo-monitoring/alerting-on-budget-burn-rate
