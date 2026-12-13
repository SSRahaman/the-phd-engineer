# Burn-rate alerting — multi-window multi-burn-rate, in full

Raw error-rate alerts and error budgets don't compose: a threshold tuned for detection
speed is noisy, and a threshold tuned for precision is slow to fire and slow to reset. The
Google SRE Workbook's answer is to alert on how fast you are spending the error budget —
**burn rate** — gated by two windows at once. This file derives every number involved (so
you can build a table for any SLO, not just 99.9%), then gives a complete, runnable
Prometheus ruleset and the Sloth/Pyrra configs that generate the same thing.

## Table of contents
- [Burn rate, precisely](#burn-rate-precisely)
- [Why single-window alerts fail: the six approaches](#why-single-window-alerts-fail-the-six-approaches)
- [The multi-window multi-burn-rate table (99.9% SLO)](#the-multi-window-multi-burn-rate-table-999-slo)
- [Deriving the table yourself](#deriving-the-table-yourself)
- [Full Prometheus ruleset](#full-prometheus-ruleset)
- [Generating it with Sloth](#generating-it-with-sloth)
- [Generating it with Pyrra](#generating-it-with-pyrra)
- [Choosing your own windows and severities](#choosing-your-own-windows-and-severities)
- [Pitfalls](#pitfalls)
- [Sources](#sources)

## Burn rate, precisely

```
burn_rate            = observed_error_rate / (1 − SLO)
budget_consumed(d)   = burn_rate × (d / period)     # d = duration the rate was sustained
```

`burn_rate = 1` means "spending the budget at exactly the rate that exhausts it precisely
at the end of the period" — steady-state, not an emergency. `burn_rate = 14.4` sustained
for an hour spends `14.4 × (1h / 720h) ≈ 2%` of a 30-day budget in that single hour — real
signal, worth paging on.

## Why single-window alerts fail: the six approaches

The Workbook builds up to multi-window multi-burn-rate by exhausting the simpler options
first. Each one fixes the previous one's flaw and introduces a new one:

| # | Approach | What it does | Where it breaks |
|---|---|---|---|
| 1 | **Target error rate** | Alert when the instantaneous error rate crosses the SLO threshold over a short window (~10m) | Low precision — trivial blips cross it; most firings never threaten the budget |
| 2 | **Increase the window** | Widen the window to smooth out blips | Reset time gets bad — a resolved incident's bad data lingers inside the (now wide) window long after users are fine |
| 3 | **Add a `for:` duration** | Require the condition to hold before firing | Detection time decouples from severity — a 100% outage and a barely-over-threshold blip wait out the same `for:` |
| 4 | **Alert on burn rate, one window** | Compare the error ratio to `burn_rate × (1−SLO)` over a single window | Still one window: shrink it for fast detection and it gets noisy; grow it for stability and you're slow on fast, severe burns |
| 5 | **Two single-window burn-rate alerts** | Separate page/ticket thresholds and windows by severity | Each alert is still single-window, so each still has its own reset-time problem — the 3-day ticket window takes days to reset |
| 6 | **Multi-window, multi-burn-rate** | Require a **long window** (meaningful budget already burned) **AND** a **short window** (still burning right now) both over threshold | The only one with good precision, recall, detection time, *and* reset time together — cost is more parameters to maintain |

The "AND" is the whole trick: a long window alone resets slowly because old bad data
lingers; a short window alone is noisy because single blips cross it. Gating the long
window's "this is real" signal with the short window's "and it's still happening"
signal resets almost as fast as the short window clears, without the noise of alerting
on the short window by itself.

## The multi-window multi-burn-rate table (99.9% SLO)

Assuming a 30-day error-budget period — the Workbook's own worked example, and the
default this skill uses everywhere else:

| Severity | Long window | Short window | Burn rate | Budget consumed | Error-ratio threshold |
|---|---|---|---|---|---|
| Page | 1 hour | 5 min | 14.4 | 2% | 1.44% (`0.0144`) |
| Page | 6 hours | 30 min | 6 | 5% | 0.6% (`0.006`) |
| Ticket | 24 hours (1d) | 2 hours | 3 | 10% | 0.3% (`0.003`) |
| Ticket | 3 days | 6 hours | 1 | 10% | 0.1% (`0.001`) |

Two structural facts worth internalizing, not just memorizing: **short window is always
1/12 of the long window** in this scheme, and the bottom row's threshold (`0.001`) is
just `1 − SLO` itself — burn rate 1 by definition means "the error rate that exactly
equals the allowed rate."

## Deriving the table yourself

Never copy these literals for a target other than 99.9% — derive them. Two formulas
produce every cell above:

```
burn_rate = (budget_consumed_fraction × period) / long_window
threshold = burn_rate × (1 − SLO)
```

Worked for the page/1h row, period = 30d = 720h, target budget consumed = 2%:

```
burn_rate = (0.02 × 720h) / 1h = 14.4
threshold = 14.4 × (1 − 0.999) = 14.4 × 0.001 = 0.0144   (1.44%)
```

Same recipe, same window/consumption choices, for a **99.95%** SLO (`1 − SLO = 0.0005`):

| Severity | Long window | Burn rate | Threshold |
|---|---|---|---|
| Page | 1h | 14.4 | `0.0072` (0.72%) |
| Page | 6h | 6 | `0.003` (0.3%) |
| Ticket | 24h | 3 | `0.0015` (0.15%) |
| Ticket | 3d | 1 | `0.0005` (0.05%) |

The burn-rate *factors* (14.4/6/3/1) don't change — they come from the window/consumption
choices, which are target-independent. Only the absolute `threshold` literal changes, and
it changes for exactly one reason: `1 − SLO` changed. If you also change the budget
*period* (say 90 days instead of 30), recompute `burn_rate` too — a bigger budget takes a
proportionally higher rate to exhaust in the same 1-hour window.

## Full Prometheus ruleset

Continuing the `checkout` availability SLI from `sli-slo-design.md` (non-5xx ratio at the
ingress gateway, 99.9% target). Recording rules first — one per window the alerts need
(5m, 30m, 1h, 2h, 6h, 1d, 3d):

```yaml
groups:
- name: checkout-availability-burn-rate-recordings
  rules:
  - record: job:slo_errors_per_request:ratio_rate5m
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[5m]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[5m]))
  - record: job:slo_errors_per_request:ratio_rate30m
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[30m]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[30m]))
  - record: job:slo_errors_per_request:ratio_rate1h
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[1h]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[1h]))
  - record: job:slo_errors_per_request:ratio_rate2h
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[2h]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[2h]))
  - record: job:slo_errors_per_request:ratio_rate6h
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[6h]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[6h]))
  - record: job:slo_errors_per_request:ratio_rate1d
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[1d]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[1d]))
  - record: job:slo_errors_per_request:ratio_rate3d
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[3d]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[3d]))
```

Then the two alerts — page (both fast tiers, OR'd) and ticket (both slow tiers, OR'd),
using the recorded series and the thresholds derived above:

```yaml
- name: checkout-availability-burn-rate-alerts
  rules:
  - alert: CheckoutErrorBudgetBurnPage
    expr: |
      (
        job:slo_errors_per_request:ratio_rate1h{job="checkout"} > (14.4*0.001)
        and
        job:slo_errors_per_request:ratio_rate5m{job="checkout"} > (14.4*0.001)
      )
      or
      (
        job:slo_errors_per_request:ratio_rate6h{job="checkout"} > (6*0.001)
        and
        job:slo_errors_per_request:ratio_rate30m{job="checkout"} > (6*0.001)
      )
    labels:
      severity: page
      slo: checkout-availability
    annotations:
      summary: "checkout is burning >=2% of its 30d error budget within 1h (or >=5% within 6h)"
      runbook_url: "https://runbooks.internal/checkout-availability"

  - alert: CheckoutErrorBudgetBurnTicket
    expr: |
      (
        job:slo_errors_per_request:ratio_rate1d{job="checkout"} > (3*0.001)
        and
        job:slo_errors_per_request:ratio_rate2h{job="checkout"} > (3*0.001)
      )
      or
      (
        job:slo_errors_per_request:ratio_rate3d{job="checkout"} > (1*0.001)
        and
        job:slo_errors_per_request:ratio_rate6h{job="checkout"} > (1*0.001)
      )
    labels:
      severity: ticket
      slo: checkout-availability
    annotations:
      summary: "checkout is burning >=10% of its 30d error budget within 1d (or within 3d)"
      runbook_url: "https://runbooks.internal/checkout-availability"
```

Note what is deliberately absent: a `for:` clause. The Workbook's canonical version
doesn't need one — the AND of the long and short window *is* the debounce. Adding a small
`for: 2m` on top is a reasonable defensive habit against single-scrape flukes, but every
second you add there is a second of extra detection time on the page tier, so keep it
short if you use it at all.

## Generating it with Sloth

Sloth turns a ~20-line spec into the ruleset above, computing the four
windows/factors for you — you never type `14.4` or `0.001`. Two equivalent input
shapes exist; **field names differ between them**, which is the single most common
copy-paste mistake:

**Plain YAML (CLI form, `version: "prometheus/v1"`, snake_case fields):**

```yaml
version: "prometheus/v1"
service: "checkout"
labels:
  owner: "checkout-team"
  tier: "1"
slos:
  - name: "requests-availability"
    objective: 99.9
    description: "Checkout API request availability, non-5xx at the ingress gateway."
    labels:
      category: "availability"
    sli:
      events:
        error_query: |
          sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[{{.window}}]))
        total_query: |
          sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[{{.window}}]))
    alerting:
      name: CheckoutHighErrorBudgetBurn
      labels:
        category: "availability"
      annotations:
        summary: "Checkout availability SLO is burning error budget too fast"
        runbook_url: "https://runbooks.internal/checkout-availability"
      page_alert:
        labels:
          severity: page
          routing_key: checkout-team
      ticket_alert:
        labels:
          severity: ticket
          slack_channel: "#checkout-alerts"
```

```bash
sloth generate -i checkout.slo.yaml -o checkout-slo-rules.yaml
sloth validate -i checkout.slo.yaml
```

`{{.window}}` is filled in by Sloth once per recording rule it emits — you write the
query shape once. The generated file has three rule groups (SLI recordings, metadata
recordings, alerts) targeting the same 30-day period and the same four windows/factors
derived above. Recording rules follow the `slo:sli_error:ratio_rate<window>` naming
convention (`slo:sli_error:ratio_rate5m`, `…rate30m`, `…rate1h`, `…rate2h`, `…rate6h`,
`…rate1d`, `…rate3d`), tagged with `sloth_id`, `sloth_service`, `sloth_slo`,
`sloth_window` labels; metadata rules add `slo:period_error_budget_remaining:ratio` and
`slo:current_burn_rate:ratio` (the series the release gate in `error-budget-policy.md`
queries). The alert group emits `CheckoutHighErrorBudgetBurn` twice, distinguished by a
`sloth_severity="page"|"ticket"` label, each structurally identical to the hand-written
alerts above.

**Kubernetes CRD form (`sloth.slok.dev/v1`, camelCase fields):**

```yaml
apiVersion: sloth.slok.dev/v1
kind: PrometheusServiceLevel
metadata:
  name: checkout-availability
  namespace: checkout
spec:
  service: "checkout"
  labels:
    owner: "checkout-team"
  slos:
    - name: "requests-availability"
      objective: 99.9
      sli:
        events:
          errorQuery: sum(rate(http_requests_total{job="checkout",handler!="/healthz",code=~"5.."}[{{.window}}]))
          totalQuery: sum(rate(http_requests_total{job="checkout",handler!="/healthz"}[{{.window}}]))
      alerting:
        name: CheckoutHighErrorBudgetBurn
        pageAlert:
          labels:
            severity: page
        ticketAlert:
          labels:
            severity: ticket
```

The Sloth Kubernetes controller watches `PrometheusServiceLevel` objects and writes a
matching Prometheus-Operator `PrometheusRule` for you — no `generate` step to remember in
CI. Sloth can also *consume* `openslo/v1alpha` as an input (ratio + PromQL SLIs only, 30d
cap, no `alerting` section — see `slo-tooling.md`), but the two forms above are its native
format and support the full feature set.

## Generating it with Pyrra

```yaml
apiVersion: pyrra.dev/v1alpha1
kind: ServiceLevelObjective
metadata:
  name: checkout-availability
  namespace: checkout
  labels:
    pyrra.dev/team: checkout
spec:
  target: "99.9"
  window: 30d
  description: Checkout API request availability.
  indicator:
    ratio:
      errors:
        metric: http_requests_total{job="checkout",handler!="/healthz",code=~"5.."}
      total:
        metric: http_requests_total{job="checkout",handler!="/healthz"}
```

Run it as a Kubernetes operator (watches this CRD, writes a `PrometheusRule`) or in
filesystem mode for non-K8s / managed-Prometheus setups:

```bash
pyrra filesystem                                   # reads a directory of the YAML above, writes rules to disk
pyrra api --prometheus-url=http://prometheus:9090   # serves the UI + API against those rules
```

Pyrra generates the same four canonical windows/factors as the table above, under its own
`MultiBurnRateAlert` model (severity, short window, long window, burn-rate factor, plus a
short debounce `for:` it adds on top of the AND condition) — labeled **`critical`** /
**`warning`** for the page tier and its own names for the ticket tier, not Sloth's
`page`/`ticket`. If you run both tools side by side, normalize the severity label before
routing to your paging system. Pyrra separately precomputes burn-rate recording rules at a
finer grain (3m/15m/30m/1h/3h/12h/2d) purely for its dashboard burndown graphs — don't
confuse that visualization window set with the four windows that actually gate the alerts.

## Choosing your own windows and severities

- Keep `short_window = long_window / 12` unless you have a specific reason not to — it's
  an empirical choice, not a law, but deviating without reason makes the alert harder to
  reason about later.
- Treat "budget consumed when it fires" as your primary design knob, not the window size.
  2% for the page tier is Google's own default; tune it against how many pages per week
  your team can sustain (see `toil-oncall-incident.md`'s on-call load guidance).
  A lower percentage pages faster on smaller burns; a higher one is quieter but slower.
- Always ship both tiers together. The page tier is deliberately blind to a slow, steady
  leak that never spikes hard enough to cross the 1-hour or 6-hour threshold — that's
  exactly what the 24h/3d ticket tier exists to catch.

## Pitfalls

- **Copying the `0.0144`/`0.006`/`0.003`/`0.001` literals onto a different SLO.** They are
  specific to 99.9% over 30 days — rederive per target and period (see above).
- **Wiring only the page tier.** You gain quiet dashboards and lose the slow-leak signal;
  by the time a slow leak is bad enough to page, most of the month's budget is already gone.
- **Mismatched severity vocabulary.** Pyrra's `critical`/`warning`, Sloth's `page`/`ticket`,
  and your paging system's own routing labels are three different vocabularies — map them
  explicitly instead of assuming they line up.
- **Hand-writing `rate()` inline inside the alert `expr`.** It recomputes on every
  evaluation and leaves you with no reusable series for dashboards or the budget-remaining
  query — always go through a recording rule.

## Sources

- Google SRE Workbook, ch. 5 "Alerting on SLOs" — https://sre.google/workbook/alerting-on-slos/
- Sloth documentation — https://sloth.dev/ (architecture: https://sloth.dev/introduction/architecture/, Kubernetes example: https://sloth.dev/examples/kubernetes/getting-started/)
- Sloth GitHub — https://github.com/slok/sloth
- Pyrra GitHub — https://github.com/pyrra-dev/pyrra
- Pyrra — https://pyrra.dev/
