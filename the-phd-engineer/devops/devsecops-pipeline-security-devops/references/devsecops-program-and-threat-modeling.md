# DevSecOps program: maturity models, threat modeling, risk-based gating, and security champions

Deep dive on: choosing between OWASP DSOMM and OWASP SAMM (and where BSIMM fits),
running a lightweight STRIDE threat-modeling pass, gating on risk rather than raw
CVSS, designing the triage/exception process, and structuring a security-champions
program that keeps the tooling in this skill actually maintained instead of rotting.

## Contents
- [Why the program layer matters more than the tool choice](#why-the-program-layer-matters-more-than-the-tool-choice)
- [DevSecOps maturity models: DSOMM vs SAMM vs BSIMM](#devsecops-maturity-models-dsomm-vs-samm-vs-bsimm)
- [STRIDE threat modeling](#stride-threat-modeling)
- [Threat modeling tools](#threat-modeling-tools)
- [Risk-based gating: severity, confidence, exploitability, reachability](#risk-based-gating-severity-confidence-exploitability-reachability)
- [Triage SLAs by severity](#triage-slas-by-severity)
- [Security champions program](#security-champions-program)
- [Metrics that matter vs vanity metrics](#metrics-that-matter-vs-vanity-metrics)
- [Failure modes and pitfalls](#failure-modes-and-pitfalls)

## Why the program layer matters more than the tool choice

Every reference file in this skill assumes someone decides which checks are
blocking, reviews the exception backlog, tunes a noisy rule, and owns the answer
when a developer asks "why is this blocking me." Without that layer, the tooling
degrades on a predictable timeline: week 1 everything is enabled and blocking, week
3 the first override request arrives with no process to handle it, week 6 someone
adds `continue-on-error: true` to unblock a release, week 12 the security gate is
decorative. The program layer — maturity model, threat modeling cadence, gating
philosophy, champions — is what keeps the tooling in `references/sast-dast-sca.md`
through `references/policy-as-code-and-ci-gates.md` actually enforcing anything six
months from now.

## DevSecOps maturity models: DSOMM vs SAMM vs BSIMM

- **OWASP DevSecOps Maturity Model (DSOMM)** — OWASP **Lab**-status project (not yet
  Flagship). Organizes practices across roughly six dimensions (build/deployment,
  culture/organization, information gathering, implementation, test, and more,
  depending on the model version) and five maturity levels per dimension, with each
  individual activity tied to a specific level and documented risk/measurement/
  difficulty/usefulness. Its character is **technical and activity-based** — it goes
  low into the stack ("do you run SAST on every commit," "do you scan container
  base images on a schedule") rather than staying at a process-abstraction level.
  Best fit: a platform/security-engineering team that wants a checklist of concrete
  pipeline capabilities to build toward, which maps directly onto this skill's
  reference files.
- **OWASP SAMM (Software Assurance Maturity Model)** — OWASP **Flagship** project
  (the higher trust/maturity tier within OWASP's own project classification).
  Organizes around business functions (Governance, Design, Implementation,
  Verification, Operations) and is **process/organizational** in character —
  closer to "do you have a threat-modeling practice" than "which specific scanner
  flags." Best fit: presenting a maturity roadmap to engineering leadership or as
  an audit/assessment framework, where DSOMM's tool-level granularity is more
  detail than the audience needs.
- **BSIMM (Building Security In Maturity Model)** — not an OWASP project; a
  proprietary-but-published, **data-driven** model built from observed practices
  across real (mostly enterprise) software security programs, positioned as
  "here's what similar-sized organizations actually do," rather than a prescriptive
  target. Useful for benchmarking against peers; less useful as a from-scratch
  implementation guide compared to DSOMM.

Pragmatic combination: use **DSOMM** to decide which specific pipeline gate to build
next (it maps almost one-to-one onto this skill's reference files), and **SAMM** (or
a one-page summary of it) when the conversation is with engineering leadership about
overall program maturity rather than which scanner to configure this sprint.

## STRIDE threat modeling

STRIDE decomposes "what could go wrong" into six categories, applied per component
or per trust-boundary-crossing in an architecture diagram:

| Category | Violates | Example question |
|---|---|---|
| **S**poofing | Authentication | Can an attacker impersonate a user or a service? |
| **T**ampering | Integrity | Can data be modified in transit or at rest without detection? |
| **R**epudiation | Non-repudiation | Can an action happen with no reliable audit trail of who did it? |
| **I**nformation disclosure | Confidentiality | Can data be read by someone who shouldn't see it? |
| **D**enial of service | Availability | Can a component be made unavailable to legitimate users? |
| **E**levation of privilege | Authorization | Can an actor do something their permission level shouldn't allow? |

A lightweight, repeatable process (Adam Shostack's four-question framing, which is
the practical version teams actually keep doing, versus a heavyweight one-time
exercise that never gets repeated):

1. **What are we building?** — a data-flow diagram: components, trust boundaries,
   data stores, external entities. Doesn't need to be formal; a whiteboard photo
   attached to the design doc is enough to start.
2. **What can go wrong?** — walk every trust-boundary crossing on the diagram
   against all six STRIDE categories. Most teams find this catches more with a
   second person in the room than solo — different people spot different
   categories.
3. **What are we going to do about it?** — each identified threat gets a
   mitigation, an accepted-risk decision (with an owner and a reason, same
   discipline as the exception process in `references/policy-as-code-and-ci-gates.md`),
   or a transfer (e.g., "the platform team's mTLS handles this").
4. **Did we do a good job?** — a short retro on the threat model itself: did it
   catch something real later that it should have caught up front? Feed that back
   into how the next one is run.

Trigger points to actually run this, since "threat model everything" never survives
contact with a real backlog: **before a new trust boundary is introduced** (a new
external API, a new third-party integration, a new multi-tenancy boundary), **at
initial design of a security-sensitive service** (auth, payments, PII handling), and
**on a fixed cadence (e.g. annually) for existing critical services**, not as a
one-time exercise that's never revisited as the system evolves.

## Threat modeling tools

- **OWASP Threat Dragon** — free, open source, runs as a web app or desktop app
  (Windows/macOS/Linux). Drag-and-drop data-flow diagramming plus a rule engine that
  auto-suggests threats and mitigations from the diagram shape; supports STRIDE and
  several other methodologies (LINDDUN for privacy, CIA, DIE, PLOT4ai). Exports a
  PDF report for design-review/compliance evidence. The right default choice for
  most teams — free, and a markdown file plus Threat Dragon diagrams is enough to
  run a real practice.
- **Threagile** — threat-modeling-as-code: you describe the architecture in YAML
  and it generates the threat analysis programmatically, which is what lets it run
  *in CI* rather than only in a design-review meeting. Reach for this specifically
  when you want the threat model to be versioned and re-evaluated automatically as
  the architecture YAML changes, mirroring the policy-as-code philosophy elsewhere
  in this skill.
- **IriusRisk / ThreatModeler** — commercial, enterprise-scale platforms with
  centralized threat libraries and (increasingly, as of 2026) AI-assisted matching
  that suggests likely threats from an architecture description rather than
  requiring manual STRIDE walk-throughs per component. Reach for these when the
  program has outgrown a per-team Threat Dragon file and needs a central library,
  cross-team reporting, and integration with a GRC tool.

## Risk-based gating: severity, confidence, exploitability, reachability

CVSS base score alone is a poor gating signal because it describes the vulnerability
in the abstract, not in your specific deployment. Four inputs, combined, are what an
actual risk-based block/warn decision should weigh:

- **Severity** — the CVSS/scanner-assigned score, as a starting point only.
- **Confidence** — how likely is this a true positive, given the tool/rule that
  produced it (a taint-analysis finding vs a pattern match — see
  `references/sast-dast-sca.md`).
- **Exploitability** — is there a known public exploit or is it KEV-listed (CISA's
  Known Exploited Vulnerabilities catalog)? A "critical" CVSS score with no known
  exploit path is a different risk than a "medium" score that's actively being
  exploited in the wild.
- **Reachability** — can your code actually execute the vulnerable path (covered in
  depth in `references/sast-dast-sca.md`)? This is usually the single biggest
  noise-reduction lever available, because most dependency trees pull in far more
  code than any given service actually calls.

A practical composite: block on (severity ≥ High) AND (reachable OR no reachability
data available yet) AND (confidence ≥ medium); warn/track everything else. Tune the
exact thresholds against your own false-positive measurements (see the staged
rollout framework in `references/policy-as-code-and-ci-gates.md`) rather than
copying a threshold from another org's blog post — noise tolerance and risk
appetite genuinely differ by team and by how much of your traffic is
externally-exposed versus internal.

## Triage SLAs by severity

A finding with no deadline doesn't get fixed. Typical SLA bands (adjust to your risk
appetite, but *have* explicit numbers, in writing, that engineering leadership has
agreed to):

| Severity | Typical triage/remediation SLA | Escalation if missed |
|---|---|---|
| Critical (actively exploitable, internet-facing) | 24–48 hours | Auto-page on-call; VP-level visibility |
| High | 7 days | Team lead notified; blocks next release if unresolved |
| Medium | 30 days | Tracked in backlog; reported in monthly review |
| Low | Track, batch-fix | No individual escalation; addressed opportunistically |

Tie the SLA to the **triage decision**, not necessarily the fix — for a Critical
finding, 24–48 hours should get you to "rotated/patched/mitigated" OR "confirmed
false positive/not reachable, documented," either of which stops the clock; silence
past the SLA is the actual failure condition to alert on.

## Security champions program

A champions program is how the tooling in this skill stays tuned once the platform
team that rolled it out moves on to the next project — it distributes ownership of
noise-tuning, exception review, and "why did this break" triage out to the teams
generating the findings, instead of centralizing all of it on a small security team
that becomes a bottleneck (and a single point of program failure if headcount
shrinks).

Structure that holds up in practice:

- **One champion per team** (not one champion covering five teams — that's a
  part-time security engineer with extra steps, not a champions program), ideally
  someone who already cares about the area, not a rotation nobody wants.
- **Real, protected time allocation** (a common figure is ~10-20% of a sprint) —
  a champions program with zero allocated time competes with feature deadlines and
  loses every time.
- **A direct line to the central AppSec/platform security team** — a Slack channel,
  a recurring sync — so a champion escalating a real finding or a bad false-positive
  rate gets a fast response, not a ticket queue.
- **Rotation** (e.g., every 2–4 quarters) so the knowledge spreads across the team
  instead of concentrating in one person who becomes a bottleneck or leaves.
- **Visible ownership of the exception backlog** for their team — champions are who
  reviews and re-approves (or finally fixes) their team's waivers from
  `references/policy-as-code-and-ci-gates.md` before they auto-expire.

## Metrics that matter vs vanity metrics

| Track this | Not this |
|---|---|
| MTTR (mean time to remediate) per severity band, against the SLA table above | Total raw finding count (a bigger, more thorough scan produces a bigger number for free — it says nothing about risk) |
| % of gates actually running in **block** mode (vs warn-only, vs shadow) | % of code "covered" by a scanner running in shadow mode with no enforcement |
| Escape rate: findings caught in production that a pre-prod gate should have caught | Number of scanners deployed (breadth of tooling isn't the same as effectiveness) |
| Scanner noise ratio: true positives / total findings, per rule | Alerts fired (a noisy rule firing constantly is a liability to fix, not an achievement to report) |
| Exception backlog age distribution (how many waivers are past their expiry, unrenewed) | Exceptions granted (a low number can mean either a healthy program or an unusable gate everyone works around some other way) |

The unifying theme: measure whether risk is actually going down and whether the
gates are trusted enough to run in blocking mode, not how much scanning activity is
happening. A team can run every tool in this skill in shadow mode forever and reduce
zero real risk — the metrics above are chosen specifically to make that failure mode
visible.

## Failure modes and pitfalls

- **Picking DSOMM for a leadership conversation or SAMM for a sprint-planning
  conversation.** Wrong altitude for the audience — DSOMM's tool-level detail loses
  executives, SAMM's process framing doesn't tell an engineer which scanner to add
  next.
- **Threat modeling once, at initial design, never again.** Architectures drift;
  a threat model from 18 months ago that predates a since-added third-party
  integration is actively misleading, not just outdated.
- **Gating purely on CVSS with no reachability/exploitability input.** The single
  most common cause of alert fatigue in SCA/container gates — see
  `references/sast-dast-sca.md`'s reachability section for the tooling fix.
- **A champions program with no allocated time.** It becomes a title on a slide, not
  a function — champions revert to feature work under any deadline pressure without
  explicit protected time.
- **Reporting raw finding/alert counts to leadership as a program health metric.**
  It rewards turning on more scanners, not fixing more risk, and can even reward
  *worse* tuning (a noisier rule inflates the "coverage" number).
- **No SLA, or an SLA with no consequence for missing it.** A deadline that's never
  enforced trains the org that it's optional; tie missed-Critical-SLA to a real
  escalation path (paging, leadership visibility), not just a dashboard color.
- **Centralizing all triage on one security team indefinitely.** Works at small
  scale, becomes the program's bottleneck and single point of failure as the org
  grows — this is the specific failure a champions program exists to prevent.
