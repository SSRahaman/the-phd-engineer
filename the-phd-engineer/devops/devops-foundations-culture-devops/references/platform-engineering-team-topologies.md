# Platform engineering and Team Topologies — structuring teams for fast flow

Team Topologies (Matthew Skelton and Manuel Pais, 2019) is the org-design layer of
DevOps: it treats team shape and team interaction as first-class engineering
decisions, not HR accidents, and it gives Conway's Law (`references/culture-calms-three-ways.md`)
a set of concrete tools to use on purpose. This file covers the four team types,
the three interaction modes, how to actually find team boundaries (fracture
planes), and the 2025 platform-engineering research that validates the platform-team
concept at industry scale.

## Table of contents
- [Cognitive load — the central constraint](#cognitive-load--the-central-constraint)
- [The four team types](#the-four-team-types)
- [The three interaction modes](#the-three-interaction-modes)
- [Fracture planes — finding team boundaries](#fracture-planes--finding-team-boundaries)
- [The Team API](#the-team-api)
- [Platform engineering and internal developer platforms](#platform-engineering-and-internal-developer-platforms)
- [Common misuses](#common-misuses)
- [Worked example — reorganizing a mid-size org](#worked-example--reorganizing-a-mid-size-org)
- [Sources](#sources)

## Cognitive load — the central constraint

Team Topologies' core claim is that a team has a finite budget of **cognitive
load**, and organization design is the discipline of sizing each team's remit to
fit inside that budget. Three kinds of load:

- **Intrinsic** — the inherent difficulty of the domain/task itself (a pricing
  engine is intrinsically harder than a CRUD form).
- **Extraneous** — load imposed by poor tooling, unclear documentation, unnecessary
  process, or having to understand systems outside the team's own remit just to get
  work done. This is the load a good platform should drive toward zero.
- **Germane** — load specific to actually designing and building the solution —
  the load you *want* the team spending its budget on.

The practical design question for every reorg or new team is not "does this team
have enough people" but "does this team's remit fit inside one team's cognitive
load, once extraneous load is minimized" — which is why platform investment and
team-sizing decisions are the same conversation, not two separate ones.

## The four team types

| Team type | Purpose | Default interaction posture | Anti-pattern |
|---|---|---|---|
| **Stream-aligned** | Aligned to a single valuable stream of work — a product, a service, a set of features, or a user journey/persona. Builds and delivers value quickly, safely, and independently, without routine handoffs to other teams. This should be the **primary team type** — most of an org's teams should be this. | X-as-a-Service consumer of platform/complicated-subsystem teams | A team labeled "stream-aligned" that still needs sign-off from four other teams before it can ship — autonomous in name only |
| **Platform** | A grouping of other team types (often internally composed of its own stream-aligned, complicated-subsystem, and enabling teams) that provides a compelling **internal product** — self-service APIs, tools, and support — to reduce stream-aligned teams' cognitive load. | X-as-a-Service provider | Becomes a ticket queue / shared-services cost center instead of a product team with a roadmap, a PM, and developers as its actual customers |
| **Enabling** | Specialists who cross-cut to stream-aligned teams with the bandwidth for research and experimentation that a delivery-focused team doesn't have. Helps a team overcome an obstacle or detects a missing capability, acting as a servant-leader/coach — **temporary by design**. | Facilitating (time-boxed) | Never leaves; becomes a permanent gatekeeper or the only people allowed to touch a given practice |
| **Complicated-subsystem** | Owns a component that genuinely requires deep specialist knowledge — significant math, a codec, a matching/pricing/ranking engine — where embedding that expertise in every stream-aligned team would blow their cognitive-load budget. Reduces cognitive load for the teams that consume it, more cost-effectively than duplicating the expertise everywhere. | X-as-a-Service provider | Used to justify a silo for something that doesn't actually require rare expertise — a "complicated-subsystem" team that's really just an org boundary nobody wants to dissolve |

## The three interaction modes

| Mode | What it is | When to use it | Cost |
|---|---|---|---|
| **Collaboration** | Two teams work closely together for a **defined, time-boxed period** to discover something neither team knows yet — a new API shape, a feasibility spike, an unclear requirement. | Genuine discovery only — the moment the unknown is resolved, plan to exit into X-as-a-Service. | High bandwidth, high coordination cost; do not leave a team pair in this mode indefinitely |
| **X-as-a-Service** | One team consumes another's output through a well-defined interface (an API, a self-service portal, a published package) with minimal ongoing communication required. | The steady-state mode for most inter-team dependencies — this is what makes teams actually independent. | Low ongoing cost once the interface is built; the interface itself is the investment |
| **Facilitating** | One team (usually enabling) helps and coaches another team toward a capability, explicitly planning to stop once the capability transfers. | Skill or practice uplift — a testing-practice coach, a security-champions rotation. | Time-boxed, low-to-moderate cost, but only if it actually ends |

Team Topologies' own guidance: teams should interact via **X-as-a-Service** by
default (cheap, decoupled, scales), dip into **Collaboration** narrowly when
genuinely discovering something new, and use **Facilitating** for time-boxed
capability transfer. An org where most teams are stuck in Collaboration mode with
everyone else is a coordination-overhead org — high communication cost, not fast
flow — even if every individual team is competent.

## Fracture planes — finding team boundaries

A fracture plane is a natural seam in the domain or codebase along which ownership
can split so each resulting piece is independently stream-aligned. Common fracture
planes:

- **Bounded context** (Domain-Driven Design) — the most common fracture plane in
  practice, and Team Topologies' default recommendation for splitting a monolith:
  find the natural domain boundaries (checkout vs. inventory vs. fulfillment) and
  split teams along them before or alongside splitting the code.
- **Regulatory boundary** — data or functionality subject to different compliance
  regimes (PCI scope, data residency) often forces a natural seam regardless of
  domain logic.
- **Change cadence** — parts of the system that change together belong together;
  parts that rarely change can be split off even if they're domain-adjacent to
  something that changes constantly.
- **Risk boundary** — high-blast-radius functionality (payments, auth) separated
  from lower-risk functionality so release cadence and review rigor can differ.
- **User-persona boundary** — different user types (admin vs. end user vs.
  API-consumer) sometimes fracture more cleanly than the underlying domain model
  does.

Whichever plane you use, the point of naming it explicitly is to make the org-design
decision auditable — "why does this team own exactly this" should have an answer
that isn't "historical accident."

## The Team API

Team Topologies' device for making X-as-a-Service interaction concrete: every team
should be able to state what it expects from, and offers to, any team it interacts
with, as a documented **Team API** — analogous to a software API contract. In
practice this covers:

- Documentation of what the team owns and how to consume it.
- On-call/support model — who to page, and what response time to expect.
- Published SLAs or SLOs for anything the team exposes as a service (cross-ref
  `sre-slo-error-budgets-devops`).
- Versioning and deprecation policy — how consumers find out about breaking
  changes before they break.
- A genuine self-service path that does not require a Slack message to a specific
  human to get started.

A team without a written Team API is implicitly forcing every interaction into
Collaboration mode (ad hoc, high-bandwidth) even for requests that should be cheap
X-as-a-Service lookups.

## Platform engineering and internal developer platforms

Platform engineering is the industry-scale productization of the Team Topologies
platform-team concept, and DORA's 2025 research quantifies it directly (full stats:
`references/dora-metrics-and-accelerate.md`):

- **90%** of organizations report at least one internal developer platform (IDP);
  **76%** have a dedicated platform team.
- **Platform quality is the gating factor for AI value**: strong platforms make AI
  adoption's effect on organizational performance strong and positive; weak
  platforms make that effect negligible.
- The platform capability most correlated with good developer experience: **clear
  feedback on the outcome of a developer's own action** — logs, diagnostics, status
  — not merely self-service provisioning. A platform that lets you spin up a
  service in one click but gives no useful signal when that service breaks has
  optimized the wrong half of the journey.

Building a platform as a genuine **internal product** means:

- Assigning a **product manager** whose job is the platform's developer experience,
  not just its infrastructure correctness.
- Mapping actual **developer journeys** — "spin up a new service," "debug a
  production issue," "roll back a bad deploy" — and measuring and reducing
  friction specifically along those journeys, rather than building capability the
  platform team assumes is useful.
- Treating adoption as something the platform earns (because it's genuinely better
  than the alternative) rather than something mandated top-down.

## Common misuses

Team Topologies' own 2024 follow-up material ("Revisiting Team Topologies: Misuses
of Platform Teams") calls out several recurring failure patterns, corroborated by
the broader platform-engineering literature:

- **Renaming without changing the model.** Calling every pre-existing shared-
  services or infrastructure team a "platform team" without adopting the product
  mindset (PM, roadmap, developer-journey research) behind the label.
- **Building a platform nobody asked for.** No discovery, no developer-journey
  mapping, then mandating adoption — this reliably produces shadow IT as teams
  route around the platform to get their actual job done.
- **Sizing for a large org too early.** A ten-engineer startup does not need all
  four team types; it typically needs one or two stream-aligned teams and, at most,
  a thin platform slice (shared CI config, a couple of Terraform modules) — standing
  up a dedicated platform team, an enabling team, and a complicated-subsystem team
  before there's enough cognitive load to justify splitting them is itself a
  Conway's-Law mistake, just in the opposite direction (fragmenting too early
  instead of failing to fragment at all).
- **Platform team as a permanent gatekeeper.** Every request routed through a
  human approval step in the platform team, rather than self-service — this is
  functionally an Enabling team that never left, wearing a Platform team's name.

## Worked example — reorganizing a mid-size org

A ~120-engineer product org splitting a monolith:

1. **Find fracture planes.** Identify bounded contexts in the domain — checkout,
   catalog, fulfillment, pricing/rating, account management.
2. **Stream-aligned teams**, one per major bounded context (4–5 teams), each owning
   its slice end to end: code, deploys, on-call, roadmap.
3. **One complicated-subsystem team** for the shared pricing/rating engine — it
   involves genuinely hard math (dynamic pricing, tax rules across jurisdictions)
   that would blow the cognitive-load budget of every stream-aligned team if
   duplicated five times; instead it's exposed to the stream-aligned teams as
   X-as-a-Service via a well-documented API (Team API, above).
4. **One platform team** providing CI/CD, a paved-path deployment pipeline,
   observability, and environment provisioning as genuine self-service — treated
   as an internal product with its own roadmap and a PM.
5. **One enabling team** — a rotating "DevEx strike team" that spends a quarter
   embedded (Collaboration mode) with each stream-aligned team in turn, raising its
   testing and observability maturity, then explicitly moves on to the next team
   rather than staying attached.

This shape is not the "right" answer for every org of this size — it's an
illustration of the *method* (fracture planes → stream-aligned as default →
complicated-subsystem only where genuinely justified → platform as a product →
enabling as temporary), which is the part that transfers even when the specific
domain and team count don't.

## Sources

- IT Revolution, "The Four Team Types from Team Topologies" — itrevolution.com —
  for the canonical team-type definitions and purposes.
- `teamtopologies.com/key-concepts` and `teamtopologies.com/key-concepts-content/team-interaction-modeling-with-team-topologies`
  — for the three interaction modes and cognitive-load framing directly from the
  authors' own site.
- Team Topologies, "Revisiting Team Topologies: Misuses of Platform Teams" (2024) —
  teamtopologies.com/news-blogs-newsletters — for the common-misuses section;
  synthesized here, not reproduced.
- *Team Topologies* (Skelton, Pais, 2019) — the book itself for anything beyond
  this summary; see `references/foundational-books-guide.md`.
- `dora.dev/capabilities/platform-engineering/` and the 2025 DORA report — for the
  platform-engineering statistics; full citation trail in
  `references/dora-metrics-and-accelerate.md`.
