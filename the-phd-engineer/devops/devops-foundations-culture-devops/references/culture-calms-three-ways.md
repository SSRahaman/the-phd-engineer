# Culture — CALMS, the Three Ways, Conway's Law, and blameless practice

Culture is the part of DevOps that resists a checklist, which is exactly why it needs
one. This file gives the operational version of "culture": the Three Ways as concrete
practices (not slogans), CALMS as a letter-by-letter diagnostic, Conway's Law as a
design tool instead of a trivia fact, and templates for the two practices — blameless
postmortems and you-build-it-you-run-it — that make the rest of this stick.

## Table of contents
- [The Three Ways in full](#the-three-ways-in-full)
- [CALMS, letter by letter](#calms-letter-by-letter)
- [Westrum's organizational culture typology](#westrums-organizational-culture-typology)
- [Conway's Law and the Inverse Conway Maneuver](#conways-law-and-the-inverse-conway-maneuver)
- [Blameless postmortems](#blameless-postmortems)
- [You build it, you run it](#you-build-it-you-run-it)
- [Breaking dev/ops silos — practical steps](#breaking-devops-silos--practical-steps)
- [Sources](#sources)

## The Three Ways in full

The Three Ways are the organizing principle of *The Phoenix Project* and *The DevOps
Handbook* (Gene Kim, Kevin Behr, George Spafford; and Kim, Patrick Debois, John
Willis, Jez Humble, John Allspaw for the Handbook). Every DevOps practice is an
implementation of one of them — if you can't say which Way a practice serves, it's
probably cargo-culted.

### First Way — Flow

Optimize the performance of the **entire system**, never a single silo, department,
or individual's local metrics. Concretely:

- Make all work visible (a kanban board or the value stream map itself —
  `references/value-stream-mapping-lean.md`).
- Reduce batch size — a smaller unit of work moves through the whole pipeline faster
  and fails smaller when it fails.
- Reduce the number of handoffs — every handoff is a queue, and every queue is where
  lead time actually goes (Little's Law again).
- Continually identify and elevate the constraint — don't optimize a non-bottleneck
  step; it doesn't change total flow time (Theory of Constraints,
  `references/value-stream-mapping-lean.md`).
- Eliminate hardships in the daily work of engineers — flaky tests, slow CI, manual
  environment setup are all Flow taxes paid on every single change.

Trunk-based development with short-lived branches, CI running on every commit, and
deployment automation are the concrete engineering practices that serve Flow.

### Second Way — Feedback

Create fast, amplified feedback loops running **right to left** — from operations
back to development, from production back to the person who wrote the change, from
the customer back to the team. The goal of nearly every process-improvement effort
is to shorten and amplify these loops so corrections happen while they're still
cheap. Concretely:

- Put monitoring and alerting in front of the people who wrote the code (see
  you-build-it-you-run-it, below) instead of routing it to a separate ops team first.
- Build "stop the line" authority into the pipeline — anyone can halt a release over
  a quality signal, the same way an andon cord halts a physical assembly line. A
  build that's red blocks everyone from building on top of it; that's the point.
  Fast Feedback is a canonical component of DORA's own Core Model for exactly this
  reason.
- Shift testing and security left — a feedback loop that fires in code review is
  cheaper than one that fires in a postmortem.
- Peer review and pairing are feedback loops too, just faster and higher-bandwidth
  than any dashboard.

### Third Way — Continual Learning and Experimentation

Build a culture that treats experimentation and risk-taking as part of daily work,
not an exception to it, and that treats repetition and practice — not raw talent —
as the prerequisite for mastery. Concretely:

- Allocate explicit time for improving daily work, not just doing it (Toyota kaizen;
  Google's historical 20%-time is the same idea applied to individuals).
- Create rituals that reward taking risk and surfacing bad news early, rather than
  punishing the person who reports it.
- Inject faults into the system deliberately (chaos engineering, game days) so
  resilience is trained under controlled conditions instead of discovered during a
  real incident.
- Turn every incident into organizational learning via blameless postmortems (below)
  — this is the mechanism, not just the intention.

## CALMS, letter by letter

CAMS (Culture, Automation, Measurement, Sharing) was coined by Damon Edwards and John
Willis after the first US-based Devopsdays in Mountain View, 2010; Jez Humble later
added the "L" for Lean, making it CALMS. It is best used as a **diagnostic lens** —
walk an org through the five questions below and write down what's actually true,
rather than computing a maturity score. Turning CALMS into a number is the fastest
way to make people optimize the number instead of the underlying gap.

| Letter | What it means | Diagnostic questions | Typical failure signal |
|---|---|---|---|
| **C**ulture | Collaboration and shared responsibility replace silos; failures trigger inquiry, not blame | When something breaks at 2 a.m., does the postmortem look for a person or a system gap? Can an engineer say "I don't know" in a design review without cost? | A "DevOps team" that is just Ops renamed, sitting between Dev and Prod as a new silo |
| **A**utomation | Build, test, deploy, and provisioning are automated end to end, not just scripted individually | Can a new engineer ship to production on day one using only documented, automated steps? | A "one-click deploy" that still requires a manual runbook and a Slack ping to someone who remembers the gotchas |
| **L**ean | Small batch sizes, pull systems, waste elimination, continuous improvement | Is work pulled in small units, or pushed in large releases because "that's more efficient"? | Quarterly release trains defended as risk-reduction when they're actually risk-concentration |
| **M**easurement | Instrument the pipeline and the system; make flow and outcome data visible to the people doing the work | Do engineers see the same DORA/flow dashboards leadership sees, in something close to real time? | Metrics that exist only in a monthly leadership slide deck |
| **S**haring | Knowledge crosses team boundaries by default — runbooks, postmortems, on-call knowledge | Could a second engineer run the on-call rotation solo tomorrow, or does it live in one person's head? | A single "hero" engineer who is the only one who understands the deploy process |

Automation without the other four is the classic failure mode: it makes a bad,
un-observed, siloed process fail faster and more consistently, which is strictly
worse than a slow bad process.

## Westrum's organizational culture typology

DORA's research (via *Accelerate*) found that Ron Westrum's typology of
organizational culture is one of the strongest predictors of software delivery and
organizational performance in the whole capability set — stronger than most
technical practices in isolation. Three types:

| Type | Characteristic | Response to failure |
|---|---|---|
| **Pathological** (power-oriented) | Low cooperation, information hoarded or distorted, messengers punished | Blame, cover-ups |
| **Bureaucratic** (rule-oriented) | Departments protect their own turf, information passed through channels | Rules applied narrowly; "not my department" |
| **Generative** (performance-oriented) | High cooperation, information flows freely, failures lead to inquiry, novelty welcomed | Blameless investigation, systemic fixes |

A **Generative** culture is what CALMS's "Culture" letter and the Third Way's
"psychological safety" are both pointing at. It is measurable (DORA's surveys use a
short Likert-scale instrument based on Westrum's typology) and is worth measuring
directly rather than assuming from the org chart.

## Conway's Law and the Inverse Conway Maneuver

Conway's 1968 observation, in short: organizations that design systems end up
producing designs that mirror their own communication structure. In practice this
means a team boundary is never *just* an org-chart line — it's a prediction about
where an API, a service boundary, or an unwanted coupling will show up in the
architecture, whether or not anyone intended it.

The actionable consequence is the **Inverse Conway Maneuver**: instead of designing
an architecture and hoping the org adapts to it, deliberately design the team
structure you want the architecture to *become*, and let Conway's Law pull the
system toward it. This is the mechanism behind most successful monolith-to-services
transitions — the team split (usually along Domain-Driven-Design bounded contexts,
see `references/platform-engineering-team-topologies.md`) happens *before* or
*alongside* the code split, not after it. Trying to decouple a codebase while
leaving one team responsible for all of it, or trying to keep one team but decouple
the code, both fight the Law instead of using it.

## Blameless postmortems

A postmortem's job is to extract every possible lesson from an incident while
making it psychologically safe for the people closest to it to report the full,
honest sequence of events. That safety is the whole design constraint — a
postmortem that damages trust once will make people minimize what they report next
time, and the organization's incident data quietly degrades from then on.

Minimum viable template:

1. **Timeline** — every relevant event with a timestamp, built from logs/chat/commit
   history, not memory. Include what people *believed* was happening at each point,
   not only what was actually happening — the gap between the two is usually the
   real finding.
2. **Impact** — who/what was affected, for how long, quantified (users affected,
   revenue, SLO budget burned — see `sre-slo-error-budgets-devops` for the budget
   math).
3. **Contributing factors**, not "root cause" — incidents are almost always
   multi-causal; naming a single root cause tends to stop the investigation at the
   first plausible culprit (often a person's action) instead of the systemic
   conditions that made that action possible. "5 Whys" is a fine starting technique
   as long as it's used to find multiple contributing branches, not a single blamed
   endpoint.
4. **What went well** — the monitoring that did fire, the runbook that did help;
   skipping this turns every postmortem into a purely negative ritual, which erodes
   the willingness to hold them.
5. **Action items**, each with a single owner and a due date, tracked in the normal
   backlog (not a postmortem doc that nobody revisits) — an SLO error-budget policy
   is the natural place to force these to actually get prioritized over feature work.
6. **Publish it internally**, broadly, by default. Restricting postmortems to a
   need-to-know list defeats the Third Way's whole point: turning one team's
   incident into everyone's learning.

Language check: no names attached to mistakes in the narrative ("the deploy script
did not validate X" rather than "Alice forgot to validate X"), no counterfactual
scolding ("should have caught this" is a postmortem smell — nobody has the
counterfactual information they'd have needed to act differently in the moment).

## You build it, you run it

The phrase comes from Amazon's operating model (Werner Vogels, Amazon CTO, in a
mid-2000s description of how Amazon organized service teams): the team that writes
a service also operates it in production — carries the pager, reads the dashboards,
gets woken up by its own bugs. Two direct consequences:

- It collapses the Second Way's feedback loop to the shortest possible path: the
  person who can fix the bug is the person who gets paged for it, with nothing lost
  in a handoff to a separate ops team.
- It removes the classic "throw it over the wall" incentive problem, where a dev
  team is rewarded for shipping features and an ops team is rewarded for stability,
  and the two goals fight each other by design.

It does not mean "no ops function exists." It means ops expertise moves into
**platform** and **enabling** teams (Team Topologies —
`references/platform-engineering-team-topologies.md`) whose job is to make
you-build-it-you-run-it survivable at scale: paved-path deployment pipelines,
self-service observability, on-call tooling, and incident-response process, so that
each product team doesn't have to reinvent operational maturity from scratch.

## Breaking dev/ops silos — practical steps

- **Shared on-call.** If ops carries the pager alone for something dev built, the
  feedback loop is already broken — see you-build-it-you-run-it above.
- **One incident channel, one incident process**, regardless of which "side" an
  engineer normally sits on.
- **Time-boxed embedding** (Team Topologies' Collaboration interaction mode) when a
  dev team is taking over operational ownership of something an ops team used to
  run solo — a defined start and end date, not an indefinite "extra hands" loan.
- **One backlog** that includes reliability and toil-reduction work alongside
  features, with an error-budget policy (`sre-slo-error-budgets-devops`) that can
  actually halt feature work when the budget is spent — otherwise reliability work
  always loses the prioritization fight to visible feature work.
- **Rotate people across the boundary deliberately** rather than hiring two
  permanently separate career tracks that never cross-train.

## Sources

- IT Revolution, "The Three Ways: The Principles Underpinning DevOps" and "The
  Three Ways Revisited: The DevOps Handbook, Second Edition" — itrevolution.com.
- *The Phoenix Project* (Kim, Behr, Spafford, 2013) and *The DevOps Handbook* (Kim,
  Debois, Willis, Humble, Allspaw, 2016; 2nd ed. 2021) — for the Three Ways and
  CALMS in their original framing; synthesized here, not reproduced.
- Atlassian, "CALMS Framework" — atlassian.com/devops/frameworks/calms-framework —
  for the current, widely-cited letter-by-letter breakdown.
- TechTarget, "What is CALMS for DevOps?" — for the CAMS→CALMS origin (Edwards,
  Willis, Humble) and Devopsdays Mountain View 2010 attribution.
- DORA's Core Model and *Accelerate* (Forsgren, Humble, Kim, 2018) — for the
  Westrum generative-culture research finding — see also
  `references/dora-metrics-and-accelerate.md`.
- `sre-slo-error-budgets-devops` skill — blameless postmortem practice overlaps
  directly with its `toil-oncall-incident.md` reference; read that for the incident
  command/on-call rotation mechanics this file does not duplicate.
