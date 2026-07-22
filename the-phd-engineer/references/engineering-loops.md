# Engineering Loops — the process disciplines

The books teach **principles** (what good code *is*). These teach **loops** (how to *work* so you arrive at it under uncertainty). Strategy adapted from the aihero.dev / Matt Pocock engineering skills (`diagnosing-bugs`, `tdd`, `codebase-design`); each loop is cross-linked back to the book chapters it operationalizes, so principle and process reinforce.

Pick the loop by the shape of the task:
- **Something's broken / slow** → the Debugging Loop.
- **Building or changing behavior** → the Build Loop (red→green).
- **Deciding a module's shape** → the Design Lens (deep modules).

---

## A · The Debugging Loop — a feedback loop *before* a theory

> The one rule: **do not hypothesize until you hold a tight, red-capable feedback loop.** If you catch yourself reading code to build a theory before a command that goes red on *this* bug exists — stop. Jumping to a hypothesis is the exact failure this prevents.

With a loop that reliably goes red on the bug, bisection/hypothesis-testing/instrumentation all just consume it and the bug is ~90% dead. Without one, staring at code won't save you. Spend disproportionate effort here — be aggressive, be creative, refuse to give up.

**The loop must be:** *red-capable* (drives the real code path and asserts the **user's exact symptom**, not "didn't crash") · *deterministic* (same verdict every run) · *fast* (seconds) · *agent-runnable* (unattended).

**Ways to build one, roughly in order:** failing test at the seam → curl/HTTP script against a dev server → CLI + fixture, diff stdout vs known-good → headless browser (Playwright) asserting DOM/console/network → replay a captured trace (HAR/payload/event log) → throwaway harness (one function call, mocked deps) → property/fuzz loop (1000 random inputs) → bisection harness (`git bisect run`) → differential loop (old vs new, diff outputs).

**Tighten it like a product:** faster (skip unrelated init), sharper signal (assert the specific symptom), more deterministic (pin time, seed RNG, freeze network/filesystem). A 2-second deterministic loop is a superpower; a 30-second flaky one barely helps. **Non-deterministic bugs:** don't chase a clean repro — raise the *reproduction rate* (loop 100×, parallelize, add stress, narrow timing) until it's debuggable (~50% is; ~1% isn't).

Then, in order:
1. **Reproduce + minimise** — watch it go red; confirm it's the user's failure mode, not a nearby one. Shrink to the smallest scenario still red, cutting inputs/callers/config **one at a time**. Done when every remaining element is load-bearing.
2. **Hypothesise** — generate **3–5 ranked, falsifiable** hypotheses *before* testing any ("If X is the cause, changing Y makes it disappear"). No prediction = a vibe; discard it. Show the list to the user — they often re-rank it instantly.
3. **Instrument** — one variable at a time. Debugger/REPL > targeted boundary logs > never "log everything and grep". Tag every log `[DEBUG-a4f2]` so cleanup is one grep. Perf bugs: measure a baseline and bisect — logs mislead.
4. **Fix + regression test** — write the test **before** the fix, *only if a correct seam exists* (one that exercises the real bug pattern at the call site). **No correct seam is itself the finding** — the architecture is preventing lockdown; note it. Then: red → fix → green → re-run the full (un-minimised) loop.
5. **Cleanup + post-mortem** — original repro gone; all `[DEBUG-]` removed; throwaways deleted; the *correct* hypothesis written into the commit so the next debugger learns. Then ask: **what would have prevented this?** If the answer is architectural (no seam, tangled callers, hidden coupling), that's a design task, not a patch.

*Operationalizes:* Pragmatic §18 Debugging (p.90), §27 *Don't Assume It—Prove It*, §26 *"select" Isn't Broken* (suspect your code before the platform); Clean Code Ch.9 (a test is the natural loop).

---

## B · The Build Loop — red → green in vertical slices

- **Red before green.** Write the failing test first, then only enough code to pass it. No speculative features, no anticipating future tests.
- **Vertical slices, not horizontal.** One test → one implementation → repeat, each test a **tracer bullet** that responds to what the last cycle taught. Writing *all* tests then *all* code tests imagined behavior and locks in structure before you understand it.
- **Test at pre-agreed seams.** A seam is the public interface where you observe behavior without reaching inside. Name the seams under test up front (confirm with the user); never test internals. Effort then lands on critical paths, not every edge case.
- **A good test reads like a spec** ("user can checkout with valid cart") and survives refactors because it ignores internal structure.
- **Refactoring is a separate stage** (review), *not* part of the red→green cycle.

**Test anti-patterns** (the tells):
- *Implementation-coupled* — mocks internal collaborators or checks a side channel; **breaks on refactor though behavior is unchanged.**
- *Tautological* — the assertion recomputes the expected value the way the code does (`expect(add(a,b)).toBe(a+b)`); passes by construction, can never disagree. Expected values come from an **independent** source: a known-good literal, a worked example, the spec.
- *Horizontal slicing* — all tests, then all code (see above).

*Operationalizes:* Clean Code Ch.9 — Three Laws of TDD (p.122), F.I.R.S.T. (p.132), one-assert-per-test (p.130); Pragmatic §48 *Design to Test*, §34 *Code That's Easy to Test*, §62 *Test Early, Often, Automatically*.

---

## C · The Design Lens — deep modules

Aim for **a lot of behaviour behind a small interface at a clean seam, testable through that interface** — *leverage* for callers, *locality* for maintainers.

**Vocabulary** (use exactly; don't blur into "component/service/API/boundary"):
- **Interface** — *everything a caller must know*: signature **plus** invariants, ordering constraints, error modes, required config, performance. Not just the type surface.
- **Depth** — behaviour a caller/test can exercise per unit of interface they must learn. **Deep** = small interface, large implementation. **Shallow** (avoid) = interface nearly as complex as the implementation; a pass-through.
- **Seam** (Feathers) — a place you can alter behaviour *without editing there*; the *location* of the interface. **One adapter means a hypothetical seam; two means a real one** — don't introduce a seam until something actually varies across it.

**Sharpening questions & tests:**
- Can I cut methods? simplify params? hide more complexity inside?
- **The deletion test** — imagine deleting the module. If complexity vanishes, it was a pass-through. If it reappears across N callers, it earned its keep.
- **The interface is the test surface** — callers and tests cross the same seam. If you need to test *past* the interface, the module is the wrong shape.

**Design for testability:** *accept dependencies, don't create them* (pass the gateway in) · *return results, don't cause side effects* (compute a value, don't mutate in place) · *small surface* (fewer methods = fewer tests, fewer params = simpler setup).

*Operationalizes:* Clean Code Ch.10 Classes (SRP, cohesion, p.135), Ch.11 Systems (separate construction from use, DI, p.153), Ch.6 Objects vs Data (p.93); Pragmatic §8 Orthogonality (p.34), §26 Decoupling & Law of Demeter (p.138), §36 *Minimize Coupling Between Modules*.

---

## The meta-pattern — CONTEXT.md & ADRs

Threaded through all three loops, and dovetailing with this skill's Working Protocol:

- **Before exploring**, read the project's `CONTEXT.md` / domain glossary if one exists, so your names and mental model match the project's ubiquitous language (Pragmatic §54 *Use a Project Glossary*; Clean Code Ch.2). This is the "read connected components" step done well.
- **After a hard-to-reverse decision**, record a short **ADR** (Architecture Decision Record: context → decision → consequences) in the dev docs. It's the durable form of Phase-3 documentation for choices code can't express (Pragmatic §14 *There Are No Final Decisions* — capture the ones that effectively are).
