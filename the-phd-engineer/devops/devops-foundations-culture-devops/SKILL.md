---
name: devops-foundations-culture-devops
description: >-
  Ground DevOps culture and delivery-performance questions in the canonical models:
  CALMS (Culture, Automation, Lean, Measurement, Sharing); the Three Ways (Flow,
  Feedback, Continual Learning and Experimentation); DORA's five delivery metrics
  (lead time, deployment frequency, failed deployment recovery time, change fail
  rate, rework rate), the reliability construct, and DORA Core Model capabilities;
  value-stream mapping (Theory of Constraints, Little's Law); Team Topologies' four
  team types and three interaction modes; platform engineering/internal developer
  platforms; Conway's Law and blameless postmortems; and a
  Linux/networking/Git/CI-CD/containers/IaC/cloud/observability fundamentals map
  from devops-exercises. Use this whenever someone asks what DevOps means, how to
  measure DORA metrics, how to run value-stream mapping, how to structure teams,
  which book fits their problem, or wants a fundamentals refresher — saying only
  "we ship too slowly" or "how should our teams be organized."
  Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# DevOps foundations — culture (CALMS, Three Ways, DORA) and the core technical map

DevOps is not a job title or a tool chain — it is an operating model for the entire
path from idea to running production system, and every practice below traces back to
one of the **Three Ways**: optimize flow across the whole system, amplify feedback
loops, keep learning. **CALMS** is the lens for whether a transformation is real or
cosmetic. **DORA** turns "flow" and "feedback" into numbers you can actually manage
against instead of arguing about anecdotally. **Team Topologies** is the org-design
layer: teams are the unit of delivery, so their shape and interaction mode either
serve fast flow or fight it — and Conway's Law guarantees your system architecture
will end up mirroring however you drew the team boundaries, whether you planned that
or not. Get these four models straight and everything else in the DevOps skills
collection — CI/CD, IaC, containers, observability — is just tooling that implements
them. This file is a map; depth lives in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Thing | State | Notes |
|---|---|---|
| DORA program | Google Cloud research program | dora.dev; DORA Lead Nathen Harvey; founded 2015 (Forsgren, Kim, Humble), now runs inside Google Cloud |
| 2025 DORA report | *State of AI-Assisted Software Development*, released 2025-09-24 | ~5,000 respondents, 100+ hrs qualitative research; headline finding: AI amplifies whatever organizational strengths or dysfunctions already exist |
| DORA delivery metrics | 5 metrics in 2 categories (current canonical model, dora.dev) | **Throughput**: change lead time, deployment frequency, failed deployment recovery time. **Instability**: change fail rate, deployment rework rate. → `references/dora-metrics-and-accelerate.md` |
| "Four keys" | Legacy/colloquial name, still what most tools and blog posts mean | Deployment frequency, lead time for changes, change failure rate, time to restore (≈ old MTTR) — the pre-2023/2024 naming, still fine to use conversationally |
| Reliability | A separate operational-performance construct since 2021 (broadened from "availability") | **Not** one of the 5 delivery metrics — DORA's own history page explicitly flags calling it "the fifth metric" as inaccurate |
| Performance segmentation | 7 data-driven team archetypes (2025 report) now sit alongside the legacy Elite/High/Medium/Low clusters | Archetypes come from cluster analysis over throughput + instability + product performance + individual effectiveness + burnout. E/H/M/L is still what most 3rd-party tooling (GitLab, LinearB, etc.) reports — expect both framings in the wild |
| Platform engineering | 90% of orgs report a platform capability; 76% have a dedicated platform team (2025 DORA) | Platform quality is the gating factor for whether AI adoption helps or hurts org performance |
| DORA AI Capabilities Model | First edition, 2025, companion to the 2025 report | Confirm the exact capability list against the primary PDF before quoting verbatim — this skill's summary is synthesized from secondary coverage, flagged in `references/dora-metrics-and-accelerate.md` |
| CALMS | Culture, Automation, Lean, Measurement, Sharing | CAMS coined 2010 by Damon Edwards & John Willis after the first US-based Devopsdays (Mountain View); Jez Humble added the "L" for Lean |
| The Three Ways | Flow, Feedback, Continual Learning and Experimentation | *The Phoenix Project* (2013, Kim/Behr/Spafford), *The DevOps Handbook* (2016, 2nd ed. 2021) |
| Team Topologies | 4 team types + 3 interaction modes | Matthew Skelton & Manuel Pais, book published 2019; canonical source teamtopologies.com |
| devops-exercises | 2,600+ exercises across ~30 topic areas | `bregman-arie/devops-exercises` on GitHub; community-maintained, count grows over time |

Version-sensitive: DORA's metric taxonomy has changed multiple times (2018, 2021,
2023, 2024) and its performance-segmentation model changed again in 2025 — before
quoting an exact figure or a specific capability list to a client, check the live
pages at `dora.dev` rather than trusting a cached blog summary (including this one).

## The mental models that drive everything

1. **The Three Ways are the operating principle; everything else is an implementation
   of one of them.** First Way (Flow) — optimize the whole system, not your silo.
   Second Way (Feedback) — shorten and amplify the loop from "something is wrong" to
   "someone who can fix it knows." Third Way (Continual Learning and Experimentation)
   — treat mastery as the product of practice and safe failure, not talent.
   → `references/culture-calms-three-ways.md`
2. **CALMS is a diagnostic lens, not a scorecard.** Ask, per letter, "is this actually
   true here" (Culture, Automation, Lean, Measurement, Sharing) rather than assigning
   a maturity score — the moment CALMS becomes a number to game, it stops finding
   real gaps. → `references/culture-calms-three-ways.md`
3. **DORA metrics make Flow and Feedback measurable.** Five metrics in two categories
   (Throughput, Instability) plus a separate Reliability construct. The metrics only
   mean something if "deployment" and "caused a failure" are defined once, in
   writing, and applied consistently — most measurement disputes are definitional,
   not technical. → `references/dora-metrics-and-accelerate.md`
4. **Lead time is a queueing problem, and Little's Law is the proof.**
   `Lead Time = WIP / Throughput`. If you cannot durably raise throughput, the only
   lever left for lead time is cutting WIP — which is the mathematical justification
   for WIP limits and small batch sizes, not a cultural preference.
   → `references/value-stream-mapping-lean.md`
5. **Team shape is architecture, whether you design it or not (Conway's Law).**
   Team Topologies gives four team types (stream-aligned, platform, enabling,
   complicated-subsystem) and three interaction modes (collaboration, X-as-a-Service,
   facilitating) so you can draw team boundaries on purpose instead of discovering
   your architecture by accident. → `references/platform-engineering-team-topologies.md`
6. **Foundational books teach different layers — match the book to the gap.**
   Buy-in, practice, evidence, org design, and technical depth are five different
   problems with five different books; reaching for *Accelerate* to build executive
   buy-in (or *The Phoenix Project* to design a measurement program) is a category
   error. → `references/foundational-books-guide.md`

## The Three Ways, in one line each

| Way | Question it answers | Core practices |
|---|---|---|
| First — Flow | How fast can one unit of work cross the entire value stream? | Trunk-based/short-lived branches, CI on every commit, small batch sizes, eliminating handoffs, making WIP visible |
| Second — Feedback | How fast does a problem reach someone who can act on it? | Shift-left testing and monitoring, you-build-it-you-run-it, stop-the-line (andon cord) culture, peer review |
| Third — Continual Learning and Experimentation | How does the organization get measurably better over time? | Blameless postmortems, dedicated improvement time, chaos engineering/fault injection, psychological safety |

Full depth, concrete practices per Way, and the Westrum generative-culture research
behind "Culture" in CALMS: `references/culture-calms-three-ways.md`.

## CALMS as a health check

| Letter | Diagnostic question | Common failure |
|---|---|---|
| **C**ulture | Do failures trigger inquiry or blame? (Westrum generative vs pathological) | "Blameless" postmortems that still name-and-shame in the room |
| **A**utomation | Is build/test/deploy/provisioning automated end to end? | Automating a bad process — it now fails faster, not better |
| **L**ean | Is work pulled in small batches, or pushed in large ones? | Large-batch releases justified as "efficient" |
| **M**easurement | Are DORA/flow metrics visible to the people doing the work, not just leadership? | Vanity metrics (lines of code, hours logged) standing in for outcome metrics |
| **S**haring | Does knowledge cross team boundaries, or live in one person's head? | A single on-call hero who is the only one who understands the deploy process |

Full letter-by-letter depth, Conway's Law, blameless-postmortem template, and
you-build-it-you-run-it: `references/culture-calms-three-ways.md`.

## DORA / Accelerate metrics — what to measure and how

DORA's canonical metric set has changed shape four times since 2015; know the current
one and the legacy one, because both are in active use:

- **Current (dora.dev, verified 2026-07-18) — 5 metrics, 2 categories.**
  Throughput: change lead time, deployment frequency, failed deployment recovery
  time. Instability: change fail rate, deployment rework rate.
- **Legacy "four keys"** (deployment frequency, lead time for changes, change
  failure rate, time to restore) — what most dashboards, talks, and the classic
  Elite/High/Medium/Low benchmark table still mean.
- **Reliability** is tracked separately (availability, latency, MTBF, "do you meet
  your own reliability targets") and correlates with, but is not counted inside,
  either metric set above. It is the bridge to SLOs — see
  `sre-slo-error-budgets-devops`.

For exact formulas, the full evolution timeline, the 2025 seven-archetype
performance model, the DORA Core Model capabilities, and a concrete implementation
guide (data sources, pseudocode, the `dora-team/fourkeys` OSS pipeline, GitLab's
native DORA API, and commercial platforms):
`references/dora-metrics-and-accelerate.md`.

## Value stream & Lean

A value stream is the actual sequence a request travels — idea → design → code →
review → test → deploy → operate — with two numbers recorded at every step: **Process
Time** (hands-on-keyboard work) and **Lead Time** (wait until the next step picks it
up). Most software value streams score 5–15% **process efficiency**
(`ΣPT / (ΣPT + ΣLT)`) — the map's real finding is almost always that queueing, not
working, dominates lead time. Pair the map with Theory of Constraints' **Five
Focusing Steps** (identify, exploit, subordinate, elevate, repeat — and repeat means
go back to step one, the constraint moves once you fix it) to decide what to change
first instead of optimizing everything at once.
Workshop steps, WIP-limit math, and a worked constraint example:
`references/value-stream-mapping-lean.md`.

## Team structure — Team Topologies and platform engineering

Team Topologies' core claim: a team can only hold so much **cognitive load**
(intrinsic + extraneous + germane), so org design is the act of sizing each team's
remit to fit inside that budget and systematically driving extraneous load toward
zero. Four team types do that:

| Team type | Purpose | Anti-pattern |
|---|---|---|
| Stream-aligned | Owns a single valuable stream (product/service/journey) end to end | "Stream-aligned" in name but still needs four teams' sign-off to ship |
| Platform | Internal product that removes cognitive load via self-service | Becomes a ticket queue instead of a product with a roadmap and real UX |
| Enabling | Temporarily uplifts a stream-aligned team's capability, then leaves | Never leaves; becomes a permanent gatekeeper |
| Complicated-subsystem | Owns a piece that genuinely needs specialist expertise | Used to justify a silo that doesn't actually need rare expertise |

Three interaction modes connect them: **Collaboration** (time-boxed, discovering
something new together), **X-as-a-Service** (one team consumes another through a
clean interface, the steady-state default), **Facilitating** (one team coaches
another toward a capability, then stops). Full depth — fracture planes, the Team
API concept, 2025 platform-engineering findings, and a worked reorg example:
`references/platform-engineering-team-topologies.md`.

## Foundational books — match the book to the gap

| Book | Authors / year | Reach for it when |
|---|---|---|
| The Phoenix Project | Kim, Behr, Spafford — 2013 | Building buy-in with a skeptical or non-technical audience |
| The DevOps Handbook | Kim, Debois, Willis, Humble, Allspaw — 2016 (2nd ed. 2021) | You already believe it; need the concrete "how" |
| Accelerate | Forsgren, Humble, Kim — 2018 | Need evidence, not anecdote, or you're designing a measurement program |
| Continuous Delivery | Humble, Farley — 2010 | Designing or debugging the actual deployment pipeline |
| Site Reliability Engineering | Beyer, Jones, Petoff, Murphy (eds.), Google — 2016 | Operating what you've built — SLOs, toil, on-call (full depth: `sre-slo-error-budgets-devops`) |
| The Unicorn Project | Kim — 2019 | Same message, developer/product audience instead of ops |
| Team Topologies | Skelton, Pais — 2019 | Any reorg or "who owns this" fight |
| Infrastructure as Code | Morris — 1st ed. 2016, 2nd ed. 2021 | Designing your Terraform/Ansible repo layout and workflow |

What each book actually teaches, a recommended reading order, and why reaching for
the wrong book at the wrong layer is a common mistake: `references/foundational-books-guide.md`.

## Technical fundamentals map

The devops-exercises corpus (`bregman-arie/devops-exercises`) spans Linux, networking,
Git, CI/CD, containers, IaC, cloud service models, observability, databases/caching,
and security — treat it as an interview-prep breadth list, not a production depth
source. This skill gives the production framing for each area in one paragraph and
routes to the sibling skill in this collection that has full depth (postgresql,
mariadb-best-practices, mongodb, kubernetes-core-devops, cloudnative-cncf-devops,
gcp-compute-networking-devops, gcp-iac-terraform-config-connector-devops,
gcp-serverless-cloudrun-functions-devops, gcp-security-iam-policy-devops,
gcp-gitops-cloudbuild-devops, devops-cli-toolbox-devops, devops-bash-automation-devops,
sre-slo-error-budgets-devops). Full map: `references/technical-fundamentals-map.md`.

## Modern org trends

- **Platform engineering** is Team Topologies' platform-team concept productized at
  industry scale: an internal developer platform (IDP) treated as a product, with a
  PM and a developer-journey roadmap, not a shared-services cost center.
- **DevEx (developer experience)** is the outcome platform engineering is optimizing
  for — feedback clarity on a developer's own actions correlated most strongly with
  good DevEx in DORA's 2025 data.
- **You build it, you run it** (Amazon/Vogels-style ownership) collapses the Second
  Way's feedback loop by removing the dev/ops handoff entirely; platform teams exist
  to make this viable at scale by absorbing the parts of "run it" that shouldn't be
  bespoke per team.
- **Inverse Conway Maneuver** — since Conway's Law guarantees the architecture will
  mirror the org chart eventually, deliberately design the team structure you want
  the architecture to become, rather than discovering the mapping after the fact.

Depth on all four: `references/culture-calms-three-ways.md` (Conway's Law,
you-build-it-you-run-it) and `references/platform-engineering-team-topologies.md`
(platform engineering, DevEx).

## Production checklist / pitfalls that actually bite

- **Treating CALMS as a maturity scorecard.** The moment it becomes a number
  leadership tracks, teams optimize the number instead of the gap it was supposed to
  reveal.
- **Gaming DORA metrics.** Splitting one large deploy into many trivial ones to
  inflate deployment frequency, or simply not tagging a rollback as a failure so
  change fail rate looks good, defeats the entire point — these are diagnostic
  signals, not KPIs to hit.
- **Averaging lead time or recovery time instead of taking the median.** Both are
  heavy-right-tailed distributions; one multi-day outlier silently drags a mean up
  and hides what's actually normal.
- **Folding "reliability" into "the five DORA metrics."** It is a separate
  operational-performance construct — conflating them misreports both.
- **Copying another org's team topology wholesale.** Spotify's (or anyone else's)
  team shapes are contextual, re-derived from their own value streams and fracture
  planes — Team Topologies is explicit that cloning a topology without redoing the
  cognitive-load analysis just imports someone else's constraints.
  **Note**: this specific claim about Team Topologies' guidance was not independently
  re-verified against the book text in this pass — treat as high-confidence but
  confirm before quoting it as a direct citation.
- **A platform team with no product mindset.** No roadmap, no developer-journey
  mapping, ships what engineering wants to build rather than what removes the most
  friction — the exact anti-pattern Team Topologies' own 2024 "Revisiting" post
  calls out.
- **Value-stream-mapping the process people wish they had.** Only trust a map built
  from a real, recent, specific request, walked by the people who actually did each
  step.
- **100% utilization as a goal.** Little's Law says pushing more WIP into a
  system at or above capacity increases lead time, it does not increase throughput —
  a fully busy non-constraint step is waste, not efficiency.
- **Presenting Elite/High/Medium/Low as "the" current DORA model without caveat.**
  It is still what most tooling reports, but DORA's own 2025 primary research moved
  to seven data-driven archetypes — know both, and say which one you're citing.
- **Blameful postmortems.** One name-and-shame session and honest incident
  reporting stops — this is Third Way and CALMS Culture failing at the same moment.
- **Ignoring Conway's Law when reorganizing.** You cannot get a decoupled
  architecture from a tightly coupled org chart, or vice versa — use the Inverse
  Conway Maneuver on purpose instead of discovering the mismatch a year later.

## Reference index — read the one you need

| File | Read it when you are… |
|---|---|
| `references/culture-calms-three-ways.md` | Explaining or diagnosing culture: the Three Ways in depth, CALMS letter by letter with a health-check method, Westrum generative culture, Conway's Law and the Inverse Conway Maneuver, blameless-postmortem template, you-build-it-you-run-it, breaking dev/ops silos. |
| `references/dora-metrics-and-accelerate.md` | Measuring or improving delivery performance: full DORA metric evolution and current formulas, reliability as a separate construct, Elite/High/Medium/Low vs the 2025 seven archetypes, the DORA Core Model and Accelerate's 24-capability model, the 2025 AI Capabilities Model, and a concrete measurement implementation guide (data sources, pseudocode, `dora-team/fourkeys`, GitLab's DORA API, commercial tooling). |
| `references/value-stream-mapping-lean.md` | Running a value-stream-mapping workshop: Little's Law, the workshop steps, Process Time/Lead Time/%C&A, WIP limits and batch size, Theory of Constraints' Five Focusing Steps with a worked software-pipeline example. |
| `references/platform-engineering-team-topologies.md` | Structuring or reorganizing teams: cognitive load, all four team types with anti-patterns, the three interaction modes, fracture planes, the Team API concept, 2025 platform-engineering findings, a worked reorg example. |
| `references/foundational-books-guide.md` | Picking the right book for the gap: what each of the eight foundational books actually teaches, who it's for, and a recommended reading order. |
| `references/technical-fundamentals-map.md` | Needing the production-framing (not trivia) version of the devops-exercises fundamentals: Linux, networking, Git workflows, CI/CD, containers, IaC, cloud service models, observability, databases/caching, security — each routed to the sibling skill with full depth. |

Cite primary sources for authoritative answers: **dora.dev** (DORA, a Google Cloud
research program) for metrics and capabilities, **teamtopologies.com** and
**itrevolution.com** for Team Topologies and the Three Ways/DevOps Handbook material,
and the books themselves for anything beyond a summary — and re-check dora.dev before
quoting a specific number, since DORA's own model has changed on roughly a yearly
cadence.
