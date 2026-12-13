# DORA metrics and Accelerate — history, current definitions, and how to measure them

DORA's metric set has changed shape four separate times since the original research
(2018, 2021, 2023, 2024), and the performance-segmentation model changed again in
2025. Most blog posts and dashboards still describe a version from one of the
earlier iterations. This file gives the verified current model, the full history so
you can recognize which version you're looking at, and a concrete guide to actually
computing the metrics against real CI/CD and incident data.

## Table of contents
- [The DORA program](#the-dora-program)
- [Metric evolution timeline](#metric-evolution-timeline)
- [The current 5 metrics — exact definitions](#the-current-5-metrics--exact-definitions)
- [The "four keys" — legacy naming still in wide use](#the-four-keys--legacy-naming-still-in-wide-use)
- [Reliability — the separate construct](#reliability--the-separate-construct)
- [Elite/High/Medium/Low vs the 2025 seven archetypes](#elitehighmediumlow-vs-the-2025-seven-archetypes)
- [The DORA Core Model and Accelerate's capabilities](#the-dora-core-model-and-accelerates-capabilities)
- [Platform engineering findings (2025)](#platform-engineering-findings-2025)
- [The AI Capabilities Model (2025)](#the-ai-capabilities-model-2025)
- [How to actually measure DORA metrics](#how-to-actually-measure-dora-metrics)
- [Sources](#sources)

## The DORA program

DORA (DevOps Research and Assessment) was founded in 2015 by Nicole Forsgren, Gene
Kim, and Jez Humble, and ran the annual *State of DevOps* survey independently
before joining Google. It now operates as **a Google Cloud research program**,
published at `dora.dev`, led by **Nathen Harvey** (DORA Lead) with researcher Derek
DeBellis contributing to the 2025 report. Treat `dora.dev` as the canonical,
living source — it is updated more often than the annual PDF report, and this file
is a snapshot of it as of 2026-07-18.

## Metric evolution timeline

| Period | What changed |
|---|---|
| 2014–2015 | Original research identified deployment frequency, lead time, MTTR, and change fail rate; change fail rate initially didn't correlate strongly enough and was dropped from the 2014 model, then reinstated. By 2015 the model settled into two categories: **Throughput** (deployment frequency, lead time) and **Stability** (MTTR, change fail rate). |
| 2016–2018 | These four metrics standardized across the industry as "the four keys." In 2018 DORA added **availability** as a measure of operational health, shifting the frame from "IT performance" to "Software Delivery and Operational (SDO) performance." |
| 2021 | Availability broadened to **reliability** (latency, performance, scalability, and availability together, self-reported against the team's own targets). The 2021 report itself flagged calling this addition "the fifth metric" as inaccurate — reliability measures *operational* performance, not *delivery* performance, so it does not sit inside the same additive metric set. |
| 2023 | **MTTR renamed to "failed deployment recovery time"** specifically to exclude recovery from causes unrelated to a deployment (a cloud-provider outage, for instance) — the old "mean time to *recover*" language conflated all incidents with deployment-caused ones. |
| 2024 | **Deployment rework rate** added as a genuine fifth delivery metric, and the whole set reorganized into two renamed categories: **Throughput** (change lead time, deployment frequency, failed deployment recovery time) and **Instability** (change fail rate, deployment rework rate) — "Stability" was renamed "Instability" because the metrics measure how often things go wrong, not how often they go right. Reliability remained outside this set, confirmed as a separate operational-performance construct. |
| 2025 | *State of AI-Assisted Software Development* report (released 2025-09-24): the Elite/High/Medium/Low performance-cluster model was superseded in DORA's own primary research by **seven data-driven team archetypes**; DORA published its first **AI Capabilities Model**; platform engineering became a headline finding. |

## The current 5 metrics — exact definitions

**Throughput** — how much change is moving through the system:

1. **Change lead time** (was "lead time for changes") — time from a change being
   committed to version control to that change running successfully in production.
   Report the **median**, plus a tail percentile (p85 or p90) — never a mean, this
   distribution has a heavy right tail (the rare multi-week change drags a mean up
   and makes "typical" look worse than it is).
2. **Deployment frequency** — how often the organization successfully deploys to
   production, or the time between deploys. Define "deployment" once, in writing,
   before measuring: with feature flags and dark launches, code can reach
   production without being *released* to users. DORA's metric counts code reaching
   production (the deploy), not the flag flip (the release) — keep those two events
   distinct in your data model even if you only report on one of them.
3. **Failed deployment recovery time** (was MTTR) — time to restore service after a
   deployment-caused failure that required immediate intervention. Only count
   incidents you can trace back to a specific deploy; an unrelated infrastructure
   outage is not a deployment failure and inflating this metric with it hides the
   real signal.

**Instability** — how often things go wrong:

4. **Change fail rate** — the percentage of deployments to production that result
   in degraded service requiring remediation (rollback, hotfix, or an equivalent
   "immediate intervention"). Denominator is all deployments in the window;
   numerator is deployments tagged as having caused an incident.
5. **Deployment rework rate** — the percentage of deployments that are themselves
   *unplanned*, i.e., deployed specifically to fix a production incident caused by
   an earlier deploy. This is distinct from change fail rate: change fail rate
   counts the bad deploy; rework rate counts the follow-up fix deploys that bad
   deploy generates. A team can have a low change fail rate but a high rework rate
   if fixes routinely take several follow-up deploys to land.

## The "four keys" — legacy naming still in wide use

Most blog posts, conference talks, and tools (including the Elite/High/Medium/Low
benchmark table many teams still quote) mean the pre-2023/2024 model when they say
"DORA metrics" or "the four keys": deployment frequency, lead time for changes,
change failure rate, and time to restore service (≈ the old MTTR). This is not
wrong to use conversationally — it's simply an earlier snapshot of the same
research program. When precision matters (a measurement program you're building,
a report you're publishing externally), use the current 5-metric Throughput/
Instability framing above and note which one a client's existing dashboard is
actually reporting before comparing numbers across tools.

## Reliability — the separate construct

Reliability is **not** one of the 5 delivery metrics. It is a distinct operational-
performance construct, introduced in 2018 as "availability" and broadened in 2021
to reliability (encompassing availability, latency, performance, and scalability),
measured by asking practitioners how well they meet or exceed their own reliability
targets. It correlates strongly with the delivery metrics in DORA's Core Model —
teams with strong delivery performance tend to also have strong operational
performance, and vice versa — but it is reported and tracked separately, and
DORA's own history page explicitly corrects the common claim that it's "the fifth
metric." This is the natural bridge into SLO practice: an SLO is exactly a written
commitment to a reliability target, and error-budget policy is exactly the
mechanism DORA is measuring when it asks "do you meet your reliability targets" —
see `sre-slo-error-budgets-devops` for the full SLI/SLO/error-budget implementation.

## Elite/High/Medium/Low vs the 2025 seven archetypes

**Legacy model** (used in DORA's own reports through 2024, and still what most
third-party tooling reports — GitLab's Value Streams Dashboard, for instance,
buckets projects into High/Medium/Low): four performance clusters derived from the
four/five delivery metrics alone. Approximate historical Elite-tier figures quoted
across secondary sources: on-demand multiple deploys per day, under one day change
lead time, single-digit-percent change failure rate, under one hour recovery time —
**flag: confirm the exact current thresholds against a live DORA or GitLab source
before quoting them to a client; this skill did not re-derive them from a primary
table this session, and the thresholds have shifted slightly by report year.**

**2025 model**: DORA's own primary research replaced this four-cluster view with
**seven team archetypes** built from cluster analysis across a much wider feature
set — software delivery throughput, software delivery instability, team
performance, product performance, individual effectiveness, valuable work, and
friction/burnout, not just the four delivery metrics in isolation:

| Archetype | Rough share (2025) | Character |
|---|---|---|
| Harmonious High-Achievers | ~20% | Sustainable excellence across throughput, stability, and wellbeing |
| Pragmatic Performers | ~20% | Strong speed in a functional environment |
| Stable and Methodical | ~15% | Deliberate, high-quality, lower cadence |
| Constrained by Process | ~17% | Slowed by inefficient workflow, not people |
| Legacy Bottleneck | ~11% | Constantly reacting to unstable systems |
| Foundational Challenges | ~10% | Survival mode, significant process/environment gaps, high burnout |
| High Impact, Low Cadence | ~7% | Quality work produced slowly |

**Flag**: the exact archetype names, definitions, and percentages above were
compiled from secondary summaries of the 2025 report, not extracted directly from
the primary PDF in this session. Confirm against
`services.google.com/fh/files/misc/2025_state_of_ai_assisted_software_development.pdf`
or `dora.dev/dora-report-2025/` before presenting these as an exact quote in a
client-facing deliverable — the shares in particular are easy to mis-transcribe
from a chart.

**Practical guidance**: it's fine to keep reporting Elite/High/Medium/Low internally
as a simple scorecard on the 5 (or 4) delivery metrics — it's still meaningful and
it's what most tooling gives you. Just don't claim it's still DORA's own current
performance-segmentation model; say explicitly which framing you're using.

## The DORA Core Model and Accelerate's capabilities

Two generations worth knowing:

**1. The original Accelerate capability model (2016–2023 research)** — 24
capabilities across 5 categories, the empirical backbone of *Accelerate*
(Forsgren, Humble, Kim, 2018), built using structural equation modeling on
multi-year survey data (a method that lets the research claim these capabilities
*predict* performance, not just correlate with it):

| Category | Representative capabilities |
|---|---|
| Continuous Delivery | Version control for all production artifacts, trunk-based development with short-lived branches, comprehensive test automation, test data management, deployment automation, continuous integration, shift-left security |
| Architecture | Loosely coupled architecture, empowered teams able to choose and change their own tools without heavyweight central approval |
| Product and Process | Working in small batches, gathering and acting on customer feedback, team experimentation, visibility of work across the value stream |
| Lean Management and Monitoring | Lightweight change approval processes, monitoring and observability across apps and infrastructure, proactive notification |
| Cultural | Westrum generative organizational culture, support for learning, job satisfaction, transformational leadership |

**2. The DORA Core Model (v2, published July 2024, at `dora.dev/research`)** — a
simplified, interactive capabilities → organizational performance → organizational
outcomes model, intended to be easier to navigate than the original 24-capability
list. Secondary sources describe roughly 18 core capabilities grouped into three
higher-level categories referred to as **Climate for Learning**, **Fast Flow**, and
**Fast Feedback** — directly mirroring the Three Ways. **Flag**: this skill could
not fully enumerate the current, complete capability-to-category mapping from
static page fetches; the interactive diagram at `dora.dev/research` is the
authoritative source and should be checked directly before citing a specific
capability's category in a deliverable. Individual capability pages do exist and
are stable to link to directly, e.g. `dora.dev/capabilities/platform-engineering/`.

## Platform engineering findings (2025)

- **90%** of organizations report at least one internal developer platform; **76%**
  have a dedicated platform team.
- The central 2025 finding: **platform quality gates whether AI adoption helps or
  hurts organizational performance.** When platform quality is high, AI adoption's
  effect on performance is strong and positive; when platform quality is low, the
  effect is negligible — AI does not compensate for a weak platform, it just makes
  the weak platform's friction more visible faster.
  Full depth: `references/platform-engineering-team-topologies.md`.
- The platform capability most correlated with good developer experience in the
  2025 data was giving developers **clear feedback on the outcome of their own
  actions** — logs, diagnostics, and status, not just self-service provisioning.
  Build observability into the self-service surface itself; don't bolt it on after.

## The AI Capabilities Model (2025)

DORA's first AI Capabilities Model, released alongside the 2025 report, is built
around the central finding that **AI is an amplifier**: it magnifies whatever
organizational strengths and dysfunctions already exist rather than creating new
ones. Reported themes from secondary coverage include a clear organizational AI
policy/stance, grounding AI in internal context (codebase and documentation, not
just general knowledge), a strong platform-engineering foundation, robust automated
testing and quality gates as the safety net that lets AI-assisted changes move fast
without moving recklessly, version-control discipline, and keeping AI use
user-centered rather than tool-centered. **Flag**: this skill was not able to
extract the official, numbered 7-item capability list verbatim from the primary
source in this session (it lives in an infographic, not page text); confirm the
exact list against `dora.dev/research/2025/ai-capabilities-model/` or
`services.google.com/fh/files/misc/2025_dora_ai_capabilities_model.pdf` before
presenting it as a canonical enumeration.

DORA's 2025 data found AI adoption's largest effect was on individual
effectiveness, with its second-largest effect on delivery **instability** — meaning
individual productivity gains are frequently lost to downstream friction (testing,
review, and deployment bottlenecks) unless the underlying system is already sound.
This is the data-level version of the "AI is an amplifier" headline.

## How to actually measure DORA metrics

### Data you need, from three systems

1. **Version control** — commit timestamps, and ideally PR/MR open and merge
   timestamps (useful for a finer-grained lead-time breakdown: coding time vs.
   review-wait time vs. deploy-wait time).
2. **CI/CD system** — every deployment event to production, with a timestamp and
   the exact commit SHA/version deployed (Jenkins, GitHub Actions, GitLab CI,
   CircleCI, Cloud Build, Argo CD — any of them work as long as they emit a
   structured deploy event).
3. **Incident/issue tracker** — incident open and resolve timestamps, and critically,
   **a link from the incident back to the deploy that caused it**. This link is the
   single hardest and most consequential piece of data hygiene in the whole
   pipeline — nearly every "our DORA numbers don't mean anything" complaint traces
   back to nobody reliably tagging which deploy an incident belongs to.

### Formulas (pseudocode)

```text
change_lead_time(deploy)
  = deploy.timestamp - min(commit.timestamp for commit in deploy.commits)
  # report median across a window, plus p85/p90

deployment_frequency(window)
  = count(deploys in window) / window_length_in_days

change_fail_rate(window)
  = count(deploys in window where deploy.caused_incident) / count(deploys in window)

failed_deployment_recovery_time(incident)
  = incident.resolved_at - incident.detected_at
  # only for incidents linked to a specific deploy; report median

deployment_rework_rate(window)
  = count(deploys in window where deploy.is_unplanned_fix) / count(deploys in window)
```

Gotchas:
- Use the **median**, not the mean, for change lead time and recovery time — both
  distributions have a heavy right tail; a mean makes rare disasters look like the
  new normal.
- Define "deployment" once, in writing, before anyone starts reporting numbers:
  a merge to main? a tag push? the last stage of a CD pipeline reaching production?
  Most cross-team measurement disputes are definitional disagreements, not data
  problems.
- Decide up front whether a deploy behind a feature flag counts as a "deployment"
  for frequency purposes even before the flag is flipped on — DORA's own definition
  counts code reaching production, which is the deploy event, not the release event.

### Tooling

- **`dora-team/fourkeys`** (the open-source reference implementation, originally
  published under `GoogleCloudPlatform/fourkeys` and now maintained under the
  `dora-team` GitHub organization) — a webhook-ingestion pipeline: Cloud Run
  receives GitHub/GitLab/Cloud Build webhooks, publishes to Pub/Sub, a Cloud Run
  worker parses events into BigQuery, and a Looker Studio dashboard reads BigQuery
  views for the four/five metrics. Ships with Terraform for the whole stack; any
  system that can POST a webhook can be added as a new event source.
- **GitLab** — DORA metrics are native if you already run GitLab CI: the **Value
  Streams Dashboard** (a DORA metrics comparison panel plus a High/Medium/Low
  "DORA Performers" panel), **Value Stream Analytics**, and a dedicated **DORA
  metrics API** (both REST and GraphQL) documented at
  `docs.gitlab.com/api/dora/metrics/`.
- **GitHub** — no first-party DORA dashboard; combine the REST/GraphQL API
  (deployments, commits, PR timestamps) with either a Four-Keys-style pipeline you
  build, or a commercial platform.
- **Commercial DevEx/DORA platforms** — Sleuth, LinearB, Faros AI, Swarmia,
  Jellyfish, DX (getdx.com), Haystack. They trade setup effort for automatic deploy/
  incident detection and richer dashboards (often layering SPACE/DevEx metrics on
  top of the DORA set). Evaluate them specifically on how well they auto-link an
  incident to the deploy that caused it — that link is where both commercial tools
  and homegrown pipelines are weakest.
- **Minimal manual approach for a first pass** — tag every production deploy with
  its commit SHA and timestamp in whatever tracker you already use; tag every
  incident with the deploy SHA it followed; run a weekly script or even a
  spreadsheet pivot over those two tag sets. This gets all 5 metrics without buying
  or building anything, and is often enough to prove the exercise is worth
  automating further.

## Sources

- `dora.dev/insights/dora-metrics-history/` — the full, dated evolution of the
  metric set; primary source for the timeline table above.
- `dora.dev/guides/dora-metrics/` — current metric definitions, Throughput/
  Instability categories.
- `dora.dev/dora-report-2025/` and `cloud.google.com/blog/products/ai-machine-learning/announcing-the-2025-dora-report`
  — 2025 report release date, respondent count, headline findings, DORA program
  leadership.
- `cd.foundation/blog/2025/10/16/dora-5-metrics/` — community write-up of the 4→5
  metric reorganization.
- `dora.dev/capabilities/` and `dora.dev/capabilities/platform-engineering/` —
  capability catalog and the platform-engineering capability specifically.
- `github.com/dora-team/fourkeys` (formerly `GoogleCloudPlatform/fourkeys`) —
  OSS reference implementation.
- `docs.gitlab.com/api/dora/metrics/` and `docs.gitlab.com/user/analytics/value_streams_dashboard/`
  — GitLab's native DORA implementation.
- *Accelerate* (Forsgren, Humble, Kim, 2018) — the 24-capability model and the
  structural-equation-modeling methodology; synthesized here, not reproduced.
