# SLI & SLO design — choosing indicators, targets, and windows

Everything downstream (budgets, alerts, policy, dashboards) is computed from the SLI,
so a sloppy SLI poisons the whole system. This file is the method for choosing SLIs per
component, writing the exact good/valid specification, and turning it into an SLO with a
defensible target and window — with runnable PromQL.

## Table of contents
- [The SLI equation](#the-sli-equation)
- [Where to measure](#where-to-measure)
- [The SLI menu by component type](#the-sli-menu-by-component-type)
- [Availability SLI — worked, with PromQL](#availability-sli--worked-with-promql)
- [Latency SLI — threshold ratio, not percentile](#latency-sli--threshold-ratio-not-percentile)
- [Data pipeline SLIs — freshness, correctness, coverage](#data-pipeline-slis--freshness-correctness-coverage)
- [Request-based vs windows-based SLOs](#request-based-vs-windows-based-slos)
- [Choosing the target](#choosing-the-target)
- [Choosing the window](#choosing-the-window)
- [The SLO specification document](#the-slo-specification-document)
- [Sources](#sources)

## The SLI equation

```
SLI = good_events / valid_events × 100%
```

- **valid_events** — the events you have chosen to hold yourself accountable for. Scope
  deliberately: real user requests, not health checks, not synthetic bots, not traffic to
  endpoints you do not own the reliability of.
- **good_events** — the subset of valid events that met the quality bar (fast enough,
  correct status, fresh enough).

Expressing every SLI as a good/valid ratio is not stylistic — it is what makes the error
budget arithmetic and the burn-rate alerts compose. A "p99 latency" number cannot be
subtracted from a budget; "fraction of requests faster than 300 ms" can.

## Where to measure

Measure as close to the user as you can afford. Each step further from the user hides a
class of failure:

| Point | Sees | Misses |
|---|---|---|
| Client / RUM | True user experience incl. DNS, TLS, CDN | Hard to attribute, sampling cost |
| Load balancer / gateway access logs | Most server-side failures incl. 5xx, timeouts, connection resets | Pre-LB network, client-side JS |
| Application server logs | App-level status | Failures where the app never got the request (LB 502/504) |
| Host metrics (CPU/mem) | Nothing about user experience | Everything that matters for an SLI |

Rule of thumb: **LB/gateway logs are the sweet spot** for request/response SLIs — they
catch the 502/504s that server logs never record. If your SLI is green during an outage,
you are almost always measuring too far from the user.

## The SLI menu by component type

Pick indicators that match what the component *does*. One or two per user journey — more
than that and no one watches them.

**Request-driven (APIs, web front ends, RPC services)**
- **Availability** — fraction of valid requests served successfully (non-5xx, non-timeout).
- **Latency** — fraction of valid requests served faster than a threshold.
- **Quality** — fraction served without graceful degradation (e.g., full vs fallback response).

**Data-processing pipelines (batch and streaming)**
- **Freshness** — fraction of data (or fraction of time) updated more recently than X.
- **Correctness** — fraction of records that produced the right output (checked by audit).
- **Coverage** — fraction of valid input actually processed.
- **Throughput** — fraction of time the pipeline sustained the required rate.

**Storage**
- **Durability** — fraction of objects not lost (the number you never want to spend).
- **Availability** — fraction of read/write ops that succeeded.
- **Latency** — fraction of ops faster than threshold.

## Availability SLI — worked, with PromQL

Specification: *"Proportion of valid HTTP requests to the checkout API that returned a
non-5xx status, measured at the ingress gateway."*

- valid = all requests to `job="checkout"` excluding health checks (`handler!="/healthz"`).
- good = those with `code!~"5.."`.

Recording rule for the good/total error ratio over a window (this is the shape Sloth
generates — see `burn-rate-alerting.md`):

```yaml
groups:
- name: checkout-availability-sli
  rules:
  - record: job:slo_errors_per_request:ratio_rate5m
    expr: |
      sum(rate(http_requests_total{job="checkout", handler!="/healthz", code=~"5.."}[5m]))
        /
      sum(rate(http_requests_total{job="checkout", handler!="/healthz"}[5m]))
    labels:
      job: checkout
```

The instantaneous availability SLI is `1 - job:slo_errors_per_request:ratio_rate5m`. Note
the SLI is the **error ratio's complement**; storing the *error* ratio (bad/total) is the
convention because burn-rate thresholds are expressed against the error budget directly.

## Latency SLI — threshold ratio, not percentile

Do **not** make "p99 < 300ms" your SLO. A percentile is a single summary statistic: it
tells you the boundary but not how many requests missed it, it cannot be budgeted, and
aggregating percentiles across instances is mathematically invalid. Instead count the
requests that beat a threshold and divide.

With a Prometheus native/classic histogram `http_request_duration_seconds_bucket`, "good"
= requests completing in ≤ 300 ms:

```promql
# Good = requests faster than 0.3s (the le="0.3" bucket is cumulative: ≤ 0.3s)
sum(rate(http_request_duration_seconds_bucket{job="checkout", le="0.3"}[5m]))
  /
sum(rate(http_request_duration_seconds_count{job="checkout"}[5m]))
```

That ratio is your latency SLI directly (fraction fast enough). The error ratio for the
budget math is `1 − that`. Pick the `le` bucket boundary that exists in your histogram; if
you need 300 ms, make sure a `le="0.3"` bucket is configured, otherwise you are silently
interpolating. For **multi-tier latency** ("99% < 300ms AND 99.9% < 1s") define two SLIs
against two buckets and two SLOs — do not average them.

## Data pipeline SLIs — freshness, correctness, coverage

Freshness is the pipeline analog of availability. Specification: *"Proportion of the last
30 days during which the materialized `daily_sales` table was less than 2 hours stale."*
Emit `pipeline_last_success_timestamp_seconds` from the job and evaluate:

```promql
# Fraction of scrapes in the window where data was fresher than 2h.
avg_over_time(
  (
    (time() - pipeline_last_success_timestamp_seconds{pipeline="daily_sales"}) < bool 7200
  )[30d:5m]
)
```

`< bool 7200` yields 1 when fresh, 0 when stale; `avg_over_time` over a 5-minute-step
subquery gives the fraction of time fresh — a windows-based SLI. **Coverage**: emit
`records_processed_total` and `records_received_total`, SLI = processed/received.
**Correctness**: run an independent audit job that recomputes a sample and emit
`records_correct_total / records_audited_total` — never let the pipeline grade its own
homework.

## Request-based vs windows-based SLOs

Two ways to compute the same SLO; they disagree during partial outages, so choose on
purpose.

| | **Request-based (Occurrences)** | **Windows-based (Timeslices)** |
|---|---|---|
| SLI = | good_requests / valid_requests | good_time_slices / total_time_slices |
| A slice/request is good if… | the individual event succeeded | the aggregate over the slice (e.g. 1 min) met a bar (e.g. error rate < 5%) |
| Weights | high-traffic minutes dominate | every minute counts equally |
| Best for | user-facing request paths | uptime-style, low/uneven traffic, "was the system usable this minute" |
| Maps to | OpenSLO `Occurrences`, GCM `requestBased`, Datadog metric-based | OpenSLO `Timeslices`/`RatioTimeslices`, GCM `windowsBased`, Datadog time-slice / monitor-based |

A service that is 100% down for 1% of minutes but firehose-busy the other 99% looks very
different under the two methods: request-based may still pass if the busy minutes were
fine; windows-based fails 1% of slices. For user experience, request-based is usually
truer; for "is it up" contractual uptime, windows-based matches intuition.

## Choosing the target

1. **Measure first.** Instrument the SLI and watch it for 2–4 weeks before setting a
   number. Set the SLO *slightly below* observed performance so the budget is real but not
   born exhausted.
2. **Respect the dependency ceiling.** Your achievable SLO ≤ the product of the SLOs of
   every hard dependency on the critical path. Three dependencies at 99.9% cap you near
   99.7%: `0.999³ ≈ 0.997`. You cannot promise more reliability than you consume.
3. **Tie it to user happiness, not vanity.** The right target is the point past which
   users stop caring. Extra nines beyond that burn money and on-call for no user gain.
4. **Fewer, meaningful SLOs.** One availability + one latency SLO per critical journey
   beats twenty nobody reads.

## Choosing the window

- **Rolling window (e.g., trailing 28–30 days)** — the default. Continuously reflects
  recent reliability; no artificial "budget resets Monday" cliff. 28 days keeps the
  day-of-week mix constant across periods.
- **Calendar window (month/quarter)** — use only when the business genuinely resets
  (contractual monthly SLA, quarterly planning). Beware the end-of-period cliff where a
  late incident has nowhere to amortize.
- Short windows react fast but are noisy; long windows are stable but slow to forgive a
  past incident. 4 weeks rolling is the common compromise.

## The SLO specification document

Write this down per SLO and store it in the repo next to the code. If you cannot fill
every line unambiguously, the SLI is not ready.

```
Service:            checkout-api
User journey:       "place an order"
SLI type:           request-based availability
Valid events:       HTTP requests to /api/v1/orders* at the ingress gateway,
                    excluding /healthz and internal warmup traffic
Good events:        valid events with response code not in 5xx and not a gateway timeout
Measurement point:  ingress gateway access logs (Prometheus http_requests_total)
SLO target:         99.9%
Window:             28 days rolling
Error budget:       0.1%  = 40.32 min of full downtime / 28 days
Owner:              checkout team
Policy:             see error-budget-policy.md (freeze at exhaustion)
```

## Sources

- Google SRE book, ch. 4 "Service Level Objectives" — https://sre.google/sre-book/service-level-objectives/
- Google SRE Workbook, ch. 2 "Implementing SLOs" — https://sre.google/workbook/implementing-slos/
- Prometheus histograms & `histogram_quantile` — https://prometheus.io/docs/practices/histograms/
- OpenSLO budgeting methods — https://github.com/OpenSLO/OpenSLO
