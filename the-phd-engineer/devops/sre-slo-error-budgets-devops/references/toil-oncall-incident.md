# Toil, on-call, and incident response — running the human side of SRE

The error budget is a policy, not a machine — someone has to be paged when it burns fast,
and someone has to have engineering time left to fix the root cause instead of reacting to
the same page next week. That loop is toil measurement (protects the time), on-call design
(routes the page to a sustainable rotation), incident command (coordinates the response),
and blameless postmortems (turns the incident into the next toil-reduction item). This file
covers all four with concrete numbers and templates, not just the philosophy.

## Table of contents
- [What toil is (and isn't)](#what-toil-is-and-isnt)
- [Measuring and capping toil](#measuring-and-capping-toil)
- [On-call rotation design](#on-call-rotation-design)
- [Incident command: roles and when to declare](#incident-command-roles-and-when-to-declare)
- [Severity levels](#severity-levels)
- [Blameless postmortems — template and triggers](#blameless-postmortems--template-and-triggers)
- [Closing the loop](#closing-the-loop)
- [Pitfalls](#pitfalls)
- [Sources](#sources)

## What toil is (and isn't)

Toil is operational work with all of these characteristics — missing one or two usually
means it's just "work you dislike," not toil in the SRE sense:

| Characteristic | Meaning | Example |
|---|---|---|
| **Manual** | A human executes it directly | Logging into a host to delete files off a full disk |
| **Repetitive** | The same task recurs | The disk fills again next week |
| **Automatable** | A machine could do it as well, or the need could be designed away | A script — or better, self-cleaning storage — could do this |
| **Tactical / interrupt-driven** | Reactive, triggered by an alert, not planned | Breaks focus on roadmap work mid-sprint |
| **No enduring value** | Doing it once doesn't prevent the next occurrence | The disk fills again; nothing about the system improved |
| **Scales with the service** | Grows at least linearly with traffic, fleet size, or user count | 2x the hosts ⇒ roughly 2x the hardware-repair tickets |

Two things toil is *not*: **overhead** (email, meetings, expense reports — annoying but a
different category) is not toil, and **engineering work with lasting value** (writing the
automation that deletes-and-alerts instead of a human doing it, fixing the root cause, a
self-service tool that removes the need for the ticket) is the opposite of toil even when
it feels like "ops work."

## Measuring and capping toil

- **Cap: under 50% of every SRE's time**, averaged over a quarter — measured **per person**,
  not just per team. A team can average 40% while one member is pinned at 90%; that
  imbalance is exactly where burnout happens, and a team-level average hides it.
- **How to measure:** pick objective units (tickets, pages, minutes-per-incident, hours),
  tag work by category as it happens (a label on the existing ticket/paging system beats a
  bespoke tracker — the tracking itself must not become toil), and roll up weekly into a
  quarterly trend.
- **Before automating anything:** check the ROI — engineering hours to build the automation
  versus toil-hours it saves per quarter. Not everything under 50% needs eliminating
  immediately, but anything *trending up* does, before it crosses the line.
- **Escalation:** toil above 50% for a person or team, sustained for a quarter, is a
  management signal exactly like an exhausted error budget is a product signal —
  reprioritize the roadmap toward automation; don't just ask people to work faster.

## On-call rotation design

- **Minimum rotation size:** ~8 engineers for a single-site 24/7 primary+secondary
  rotation — enough that each person is on-call about one week per month while respecting
  the on-call time cap below. Running multiple sites and following the sun brings that down
  to roughly 6 engineers per site.
- **The time-budget ceiling:** at least 50% of an SRE's time stays engineering work, and
  **on-call itself should not exceed ~25%** of the total — a hard ceiling, not a target. A
  rotation that's regularly busier than that is a staffing or reliability problem, not a
  scheduling one; adding more toil-tolerance to the rotation is the wrong fix.
- **Shift length:** week-long is the common default. Shorter shifts (a few days) reduce
  fatigue but raise handoff overhead; longer shifts do the opposite. Pick based on your
  actual page volume, not habit.
- **Load per shift:** a full incident lifecycle — detection, mitigation, and its postmortem
  — averages roughly 6 hours of engineering time. A rotation regularly producing more than
  about 2 full incidents per 12-hour on-call block is over budget; the fix is reducing
  incident rate (toil/reliability investment) or relief staffing, not asking the responder
  to move faster.
- **Follow-the-sun tradeoffs:** spreading on-call across time zones avoids 3am pages and
  keeps the responder working (and therefore staying familiar with the system) during their
  normal hours — at the cost of cross-timezone handoff overhead. Every handoff needs an
  explicit, acknowledged transfer of the live incident state; a silent handoff is how
  context gets lost mid-incident.
- **Compensation:** pay for *being* on-call (time-off-in-lieu or capped cash compensation),
  separate from pay for *handling* an incident. Uncompensated on-call quietly turns into
  resented toil even when the page volume itself is reasonable.
- **Escalation path:** primary → secondary → manager, with an explicit unacknowledged-page
  timeout (5–15 minutes is typical) so one missed page never silently becomes an unhandled
  outage.
- **Psychological safety:** the three levers that actually reduce on-call stress are a
  clear escalation procedure, well-defined incident protocols (below), and a genuinely
  blameless postmortem culture — not just lower page volume.

## Incident command: roles and when to declare

**Declare** (open the formal incident process) the moment any one of these is true —
waiting past this point is the single most common incident-response mistake, since
declaring costs almost nothing and *not* declaring costs a slower, uncoordinated response:

- A second team's help is needed to resolve it.
- The impact is customer-visible.
- The problem has resisted an hour of focused, individual analysis.

Roles, once declared:

| Role | Owns | Explicitly does not do |
|---|---|---|
| **Incident Commander (IC)** | Overall coordination; holds the high-level state of the incident; assigns the other roles; removes obstacles for the people fixing it | Does not personally debug — delegates hands-on-keyboard work to Ops |
| **Operations / Ops Lead** | The only role actively modifying the live system during the incident | Does not talk to stakeholders — that's Comms' job |
| **Communications Lead** | Public-facing updates (status page, stakeholders, customers) and keeps the incident document accurate as things change | Does not make mitigation decisions |
| **Planning Lead** (longer incidents) | Filing bugs, tracking temporary workarounds that need reverting later, logistics (shift relief, food) | Does not do hands-on-keyboard work |

For a small incident one person can hold IC and Ops together; split the roles explicitly
the moment it's not solvable within that first focused hour.

Practices that make the roles work:

- **One command post** — a named channel or room, announced once, that everyone routes
  through. No side-channel decisions.
- **One living incident document**, timestamped as things happen — it is the single source
  of truth during the incident *and* becomes the postmortem's timeline raw material. Write
  it during, not after.
- **Explicit handoff** — the outgoing IC states status out loud, the incoming IC confirms
  receipt, before the outgoing person actually leaves. Never assume a handoff happened.
- **Recursive delegation** — the IC can spin up a sub-incident with its own Ops lead for an
  independent workstream (e.g., a data-integrity side issue alongside the main outage)
  instead of overloading one Ops lead with two unrelated problems.

## Severity levels

There's no single industry standard, but a four-level ladder (the shape PagerDuty's public
incident-response documentation uses, and one of the most widely adopted patterns) is a
solid default — adapt the impact language to your own product:

| Severity | Impact | Response |
|---|---|---|
| **SEV1 / Critical** | Core service down for all or most users; revenue or data at risk | Declare immediately, page the IC, all-hands, executive visibility |
| **SEV2 / Major** | Significant degradation for a large user segment; a workaround may exist | Page primary on-call, IC assigned within minutes, status-page update |
| **SEV3 / Minor** | Limited-scope impact, workaround available, no data risk | Ticket, or a low-urgency page depending on trend; often handled in business hours |
| **SEV4 / Low (proactive)** | Near-miss, internal-only, or a risk caught before user impact | Ticket only — feeds the postmortem/action-item backlog without a live incident |

Tie severity to the burn-rate tiers from `burn-rate-alerting.md` directly: a page-tier
burn-rate alert (14.4x/1h or 6x/6h) is evidence for SEV1/SEV2; a ticket-tier alert
(3x/24h or 1x/3d) on its own rarely justifies more than SEV3.

## Blameless postmortems — template and triggers

The blameless premise, in one line: postmortems assume everyone involved acted reasonably
given the information they had, and fix systems rather than people — the moment a
postmortem reads as blame, honest incident reporting stops.

**Require one whenever** (define these thresholds for your org before you need them under
pressure, not while writing one):

- User-visible downtime or degradation crosses an agreed threshold.
- Any data loss occurred, regardless of duration.
- On-call had to intervene manually (rollback, traffic reroute, restart).
- Time-to-resolution crossed an agreed threshold.
- Monitoring failed to catch it — a human found it first.

Template (mirrors the structure of Google's own published example postmortem):

```
# Postmortem: <title> — <date>

Status:       [Draft | In review | Complete]
Authors:      <names>
Severity:     <SEV1-4>
Incident doc: <link to the live incident document>

## Summary
2-3 sentences: what broke, for whom, for how long.

## Impact
Quantified: users affected, requests failed, revenue/data impact, and the error
budget consumed — tie it back to the SLO ("burned 40% of checkout's 28-day budget").

## Root Causes
The underlying system/process condition(s) that let the trigger cause impact.
Usually more than one; resist stopping at the first cause you find.

## Trigger
The specific event that set the incident off — a deploy, a config change, a
traffic spike, a dependency failure.

## Resolution
What actually stopped the user impact, in order, with timestamps.

## Detection
How the incident was found (which alert fired, or "customer reported"). The gap
between Trigger time and Detection time is itself an action item if it's large.

## Action Items
| Action Item | Type (mitigate/prevent/detect) | Owner | Bug/ticket |
|---|---|---|---|
| … | … | … | … |

## Lessons Learned
### What went well
### What went wrong
### Where we got lucky

## Timeline (UTC)
HH:MM  Event
HH:MM  **TRIGGER**
HH:MM  **DETECTED**
HH:MM  **MITIGATED**
HH:MM  **RESOLVED**
```

Action items are the point of the exercise. Track each one like any other ticket, with a
named owner and a linked bug — an action item with neither evaporates. Review completion
rate across postmortems; a team whose action items never ship will have the same incident
again, blameless write-up or not.

## Closing the loop

Postmortem action items and "top pages this quarter" are the direct input to the toil
backlog above: the error-budget policy freed the engineering time (feature freeze), the
postmortem generated the specific work items, and on-call/paging data tells you which toil
is highest-volume. Prioritize the backlog by pages-prevented per engineering-hour spent —
the same ROI lens used for any toil-automation decision.

## Pitfalls

- **Skipping the one-hour declare rule "because it'll probably resolve itself."** That
  hour is exactly what the rule exists to cap — declare, then stand down if it resolves.
- **The IC doing hands-on debugging.** Collapses coordination and execution into one
  overloaded person, and the incident document stops getting updated because no one is
  minding it.
- **Action items with no owner or no ticket.** They quietly evaporate; every action item
  needs both, tracked the same way any other work is tracked.
- **Measuring toil at the team level only.** A healthy 40% team average can hide one person
  burning out at 90% — measure and cap per person.
- **Uncompensated or unbounded on-call.** The fastest way to lose the engineers who know
  the system best; the 25% ceiling and explicit compensation both exist to prevent this.

## Sources

- Google SRE book, ch. 5 "Eliminating Toil" — https://sre.google/sre-book/eliminating-toil/
- Google SRE Workbook, ch. 6 "Eliminating Toil" — https://sre.google/workbook/eliminating-toil/
- Google SRE book, ch. 11 "Being On-Call" — https://sre.google/sre-book/being-on-call/
- Google SRE book, ch. 14 "Managing Incidents" — https://sre.google/sre-book/managing-incidents/
- Google SRE book, ch. 15 "Postmortem Culture" — https://sre.google/sre-book/postmortem-culture/
- Google SRE book, Appendix D "Example Postmortem" — https://sre.google/sre-book/example-postmortem/
- PagerDuty Incident Response Documentation, severity levels — https://response.pagerduty.com/before/severity_levels/
