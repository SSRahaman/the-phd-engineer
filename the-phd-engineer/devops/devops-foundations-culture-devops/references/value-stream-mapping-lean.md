# Value stream mapping and Lean — running the workshop, the math, and Theory of Constraints

Value stream mapping (VSM) is how the First Way ("optimize the whole system") stops
being a slogan and becomes a measured artifact. This file is the practical method:
what to draw, what numbers to write on it, how to run the workshop that produces it,
and how to combine it with Theory of Constraints so you know what to fix first
instead of trying to fix everything at once.

## Table of contents
- [What a value stream is](#what-a-value-stream-is)
- [Little's Law — the one formula that explains why WIP limits work](#littles-law--the-one-formula-that-explains-why-wip-limits-work)
- [How to run a VSM workshop](#how-to-run-a-vsm-workshop)
- [The numbers you write on the map](#the-numbers-you-write-on-the-map)
- [WIP limits and batch size](#wip-limits-and-batch-size)
- [Theory of Constraints — the Five Focusing Steps](#theory-of-constraints--the-five-focusing-steps)
- [Worked example — code review as the constraint](#worked-example--code-review-as-the-constraint)
- [Common failure modes](#common-failure-modes)
- [Sources](#sources)

## What a value stream is

The end-to-end sequence of activities that carry a request — a product idea, a
ticket, a bug report — from trigger to delivered value. For a software delivery
value stream specifically, the typical steps are: idea/ticket → design → code →
review → test → deploy → operate/support, with a feedback loop back to idea. A
value stream map makes this sequence, and critically the *time spent at each step*,
visible on a single artifact that a cross-functional group builds together — it is
not an org chart and not an architecture diagram, though it will expose problems in
both.

## Little's Law — the one formula that explains why WIP limits work

```
Lead Time = WIP / Throughput
```

(equivalently `WIP = Throughput × Lead Time`). This is a queueing-theory identity,
not a rule of thumb or a best practice — it holds for any stable system observed
over a long-enough window, regardless of what the system is or how the work inside
it is organized.

The consequence that matters for software teams: if you cannot durably raise
throughput (adding people has diminishing and often negative returns per Brooks's
Law — onboarding cost and communication overhead grow faster than output), **the
only lever left for lead time is reducing WIP.** This is the actual mathematical
justification for Kanban WIP limits and for keeping batch sizes small — it is
arithmetic, not a cultural preference, and it is why "just add more people to make
it faster" and "just work on more things at once" both reliably make lead time
worse, not better.

## How to run a VSM workshop

1. **Pick one real, specific, recent request to trace** — an actual ticket that
   shipped last week or last month, not a hypothetical "typical" one. Opinions about
   what "usually happens" are unreliable; a traced real example is data.
2. **Get the actual people who touch each step in the room**, cross-functionally —
   the developer, the reviewer, the person who runs QA, the person who approves the
   deploy, support if they're in the loop. Managers alone cannot reliably supply
   process-time and wait-time numbers; only the people who did the step can.
3. **Walk the flow left to right**, one sticky note (physical or virtual) per step.
   For each step, capture two numbers (below) and who owns it.
4. **Sum the numbers across the whole map** and compute process efficiency (below).
5. **Mark the map** with the largest lead-time gaps and the lowest %C&A steps —
   these are your candidate constraints. Resist fixing everything; Theory of
   Constraints (below) exists specifically to pick the one or two steps that
   actually dominate total lead time.
6. **Design a future-state map** with a specific, dated target, and treat it as a
   hypothesis to test, not a final answer — re-measure after the change lands.
   VSM is a recurring practice (quarterly, or after any major process change), not
   a one-time poster that goes on a wall and is never updated.

## The numbers you write on the map

For every step:

- **Process Time (PT)** — the actual hands-on-keyboard time to do the step, if
  nothing interrupted it. For "code review," this is the minutes actually spent
  reading the diff, not the hours it sat in a queue.
- **Lead Time (LT)** — the wall-clock time from when work arrives at a step until
  the next step picks it up, including all queueing/waiting. For "code review,"
  this is from PR-opened to PR-approved.
- **%Complete & Accurate (%C&A)** — the percentage of the time the *next* step can
  use this step's output as-is, without clarification or rework. A low %C&A is a
  hidden constraint: it doesn't show up as extra time on the map directly, it shows
  up as a rework loop that silently re-enters an earlier step — always ask "how
  often does this come back?"

Roll the whole map up into one number:

```
Process Efficiency = ΣPT / (ΣPT + ΣLT)
```

Software and other knowledge-work value streams routinely score **5–15%** process
efficiency. The near-universal "aha" of running this exercise for the first time is
that Process Time is a small fraction of total Lead Time — most lead time is
queueing and waiting, not working — which is exactly what Little's Law predicts once
you notice how much WIP is sitting in queues between steps.

## WIP limits and batch size

**WIP limits** (Kanban): cap the count of in-flight items allowed in a column at
once. When a column hits its limit, upstream work physically stops flowing into it
— a real stop-the-line mechanism (Second Way), not a suggestion. This directly
implements Little's Law: capping WIP caps lead time, given roughly stable
throughput. It also makes a stuck step visible immediately (a full column is a loud
signal) instead of silently accumulating for weeks.

**Batch size**: the size of a unit moving through the pipeline — one PR, one
feature, one release. Smaller batches:

- Lower risk per change (smaller blast radius when something goes wrong).
- Faster feedback (Second Way) — you find out something is wrong in hours, not
  weeks.
- Easier root-causing — fewer confounded changes landed at once means fewer
  candidate causes when something breaks.

The trade-off is real: smaller batches raise the *per-item transaction cost*
(every deploy has some fixed overhead — build, test run, review round-trip).
DevOps automation (CI/CD pipelines, deployment automation, test automation) exists
specifically to drive that per-item overhead toward zero, which is what keeps
making "smaller batches" the right answer as automation matures — the math only
favors small batches once the fixed cost per batch is low enough not to dominate.

## Theory of Constraints — the Five Focusing Steps

Eliyahu Goldratt's Theory of Constraints treats any system's throughput as capped by
its single tightest constraint — improving anything else does not increase total
throughput, it only shortens that step's own idle time. The **Five Focusing Steps**
(the "Process of On-Going Improvement"):

1. **Identify** the constraint — the one step capping total system throughput.
   On a value stream map, it's usually the step with the largest queue built up in
   front of it, or the lowest %C&A generating the most rework.
2. **Exploit** the constraint — get the maximum output from it *without spending
   money*: never let it sit idle waiting on upstream work, feed it perfectly, strip
   low-value work out of its queue first so it never wastes a cycle on something
   that didn't need doing.
3. **Subordinate** everything else to that decision — every other step's local
   optimization becomes subordinate to keeping the constraint fed and unblocked,
   even if that leaves non-constraint steps with visible idle capacity. This is the
   counterintuitive step: **100% utilization everywhere is usually the wrong goal**
   — a busy non-constraint step is not helping, because Little's Law says pushing
   more WIP into a system at or above the constraint's capacity increases lead time
   without increasing throughput.
4. **Elevate** the constraint — if exploiting and subordinating aren't enough,
   invest directly at the constraint: more people, better tooling, more capacity,
   specifically there.
5. **Repeat, and guard against inertia** — once a constraint is fixed, the
   bottleneck moves somewhere else in the system. Go back to step 1 rather than
   assuming the step you just fixed is still the one to manage everything around;
   Goldratt's own warning is that organizational habits (processes, incentives)
   built around managing the old constraint tend to outlive the constraint itself
   and quietly become the new one.

## Worked example — code review as the constraint

A team's VSM shows code review has the largest queue (PRs wait a median of two days
for a first review) and a low %C&A (30% of reviews bounce back with change
requests that themselves take another day to address).

1. **Identify**: confirmed — review queue depth and rework loop both point here.
2. **Exploit**: reviewers do reviews first thing each morning, before writing new
   code, so the queue never sits untouched for a full day. Cap PR size (small
   batches — see above) so each review is fast to do properly. A bot handles style
   nits so humans only review substance, which raises %C&A directly.
3. **Subordinate**: developers deliberately cap their own WIP — no opening a third
   PR while two are already waiting on review — even though this leaves them
   idle for a few minutes some mornings. The reviewer's throughput is what matters
   here, not the author's utilization.
4. **Elevate**: if the queue is still too deep, add a second reviewer rotation, or
   invest in pairing so review happens continuously instead of in batches, or
   invest in better review tooling (diff quality, CI status visible in the review
   UI).
5. **Repeat**: once review time drops from two days to two hours, re-run the VSM.
   The constraint has very likely moved — commonly to staging-environment
   availability or QA capacity next — and the team should measure again rather than
   assume review is permanently the bottleneck.

## Common failure modes

- **Mapping the process people wish they had**, not the one that actually happened
  on a specific, real, recent ticket.
- **A workshop with only managers in the room** — PT, LT, and %C&A are only
  reliable coming from the people who actually did each step.
- **Treating utilization as the goal.** A fully busy non-constraint step is waste,
  not efficiency — see step 3 of Theory of Constraints above.
- **Fixing the constraint found six months ago** instead of re-measuring — the
  bottleneck moves once you fix it (step 5).
- **A map with no numbers.** A value stream map without PT/LT/%C&A on it is a
  flowchart, not a value stream map — it can describe the process but cannot tell
  you where to focus, which is the entire point of building one.
- **Running VSM once and framing it.** It's a repeated practice (quarterly, or
  after any major process change), because both the process and the constraint
  drift over time.

## Sources

- Umbrex, "Theory of Constraints Five Focusing Steps" and Theory of Constraints
  Institute, "Five Focusing Steps, a Process of On-Going Improvement" —
  tocinstitute.org — for the canonical Five Focusing Steps and Goldratt's "FOCUS!"
  framing.
- Kanban Tool and Lean Production, "Theory of Constraints (TOC)" — for the
  Little's-Law / WIP-limit connection (`Lead Time = WIP / Throughput`) and how TOC's
  subordination step aligns with queueing-theory dynamics.
- *The Phoenix Project* and *The DevOps Handbook* — Theory of Constraints applied
  specifically to a software/IT value stream is a running theme of both books;
  synthesized here, not reproduced. See `references/foundational-books-guide.md`.
- Process Time / Lead Time / %C&A as VSM metrics — standard Lean value-stream-mapping
  practice (Rother & Shook's *Learning to See* is the classical manufacturing-VSM
  reference these metrics originate from; not independently re-verified in this
  session, flagged for completeness).
