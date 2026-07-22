# The Review Checklist

Two distilled, page-cited checklists to run against code — yours or someone else's. Use these to **name precisely why something is wrong** and to jump straight to the passage that explains the fix. Every item is a real heading in the books; the one-liner is a memory hook, the page is where the argument lives.

- Clean Code items: **PDF page = printed page + 31** (`scripts/read_book.sh clean <printed>`)
- Pragmatic tips: printed page varies; use the section map in `SKILL.md` (`read_book.sh pragmatic <printed>`)

Run the checklist **top-down by category**; stop and read the page only for the items that actually fire on the code in front of you. Naming a smell without reading the reasoning is how cargo-cult review happens — the page is what keeps the judgment honest.

---

## Clean Code — Smells & Heuristics (Ch.17, printed p.285 / PDF 316)

This is the master catalog. It doubles as a code-review rubric: walk the diff, and for each item ask "does this fire?"

### Comments (C) — p.286
- **C1 Inappropriate Information** — history/metadata that belongs in VCS, not a comment. p.286
- **C2 Obsolete Comment** — a comment that has drifted from the code. p.286
- **C3 Redundant Comment** — says exactly what the code already says. p.286
- **C4 Poorly Written Comment** — rambling, imprecise, or misleading. p.287
- **C5 Commented-Out Code** — delete it; VCS remembers. p.287

### Environment (E) — p.287
- **E1 Build Requires More Than One Step** — one command should build it all. p.287
- **E2 Tests Require More Than One Step** — one command should run every test. p.287

### Functions (F) — p.288
- **F1 Too Many Arguments** — 0–2 ideal, 3 suspect, 4+ needs justification. p.288
- **F2 Output Arguments** — arguments mutated as outputs; return instead. p.288
- **F3 Flag Arguments** — a boolean param means the function does >1 thing. p.288
- **F4 Dead Function** — never called; remove it. p.288

### General (G) — p.288–306  *(the heart of the catalog)*
- **G1 Multiple Languages in One Source File** — minimize. p.288
- **G2 Obvious Behavior Is Unimplemented** — least-astonishment violations. p.288
- **G3 Incorrect Behavior at the Boundaries** — off-by-one, edge cases. p.289
- **G4 Overridden Safeties** — ignored warnings, disabled tests. p.289
- **G5 Duplication** — every duplication is a missed abstraction (DRY). p.289
- **G6 Code at Wrong Level of Abstraction** — leaks across the abstraction line. p.290
- **G7 Base Classes Depending on Their Derivatives** — inverted dependency. p.291
- **G8 Too Much Information** — fat interfaces; keep them lean. p.291
- **G9 Dead Code** — unreachable branches; delete. p.292
- **G10 Vertical Separation** — declare variables/functions near use. p.292
- **G11 Inconsistency** — do similar things the same way. p.292
- **G12 Clutter** — empty ctors, unused vars; remove noise. p.293
- **G13 Artificial Coupling** — things bound that needn't be. p.293
- **G14 Feature Envy** — a method that wants another class's data. p.293
- **G15 Selector Arguments** — same as flag args; split the function. p.294
- **G16 Obscured Intent** — dense/cryptic code that hides purpose. p.295
- **G17 Misplaced Responsibility** — put code where a reader expects it. p.295
- **G18 Inappropriate Static** — statics that should be polymorphic. p.296
- **G19 Use Explanatory Variables** — name intermediate results. p.296
- **G20 Function Names Should Say What They Do** — or the call surprises. p.297
- **G21 Understand the Algorithm** — don't fiddle until tests pass. p.297
- **G22 Make Logical Dependencies Physical** — assert what you assume. p.298
- **G23 Prefer Polymorphism to If/Else or Switch/Case** — one switch max. p.299
- **G24 Follow Standard Conventions** — team conventions over personal taste. p.299
- **G25 Replace Magic Numbers with Named Constants** — p.300
- **G26 Be Precise** — don't hand-wave nulls, rounding, concurrency. p.301
- **G27 Structure over Convention** — enforce with structure, not just naming. p.301
- **G28 Encapsulate Conditionals** — extract predicates into named functions. p.301
- **G29 Avoid Negative Conditionals** — positives read easier. p.302
- **G30 Functions Should Do One Thing** — the core rule. p.302
- **G31 Hidden Temporal Couplings** — make call-order explicit in the API. p.302
- **G32 Don't Be Arbitrary** — structure should communicate reasons. p.303
- **G33 Encapsulate Boundary Conditions** — isolate +1/−1 handling. p.304
- **G34 Functions Should Descend Only One Level of Abstraction** — p.304
- **G35 Keep Configurable Data at High Levels** — p.306
- **G36 Avoid Transitive Navigation** — Law of Demeter; don't chain a.b.c.d. p.306

### Java (J) — p.307  *(idiom-specific; generalize the intent to other languages)*
- **J1 Avoid Long Import Lists by Using Wildcards** — p.307
- **J2 Don't Inherit Constants** — p.307
- **J3 Constants versus Enums** — prefer enums. p.308

### Names (N) — p.309
- **N1 Choose Descriptive Names** — 90% of readability. p.309
- **N2 Choose Names at the Appropriate Level of Abstraction** — p.311
- **N3 Use Standard Nomenclature Where Possible** — patterns, conventions. p.311
- **N4 Unambiguous Names** — p.312
- **N5 Use Long Names for Long Scopes** — short names for short scopes. p.312
- **N6 Avoid Encodings** — no Hungarian, no type prefixes. p.312
- **N7 Names Should Describe Side-Effects** — don't hide them. p.313

### Tests (T) — p.313
- **T1 Insufficient Tests** — test everything that could break. p.313
- **T2 Use a Coverage Tool!** — coverage exposes gaps. p.313
- **T3 Don't Skip Trivial Tests** — they document. p.313
- **T4 An Ignored Test Is a Question about an Ambiguity** — p.313
- **T5 Test Boundary Conditions** — p.314
- **T6 Exhaustively Test Near Bugs** — bugs cluster. p.314
- **T7 Patterns of Failure Are Revealing** — p.314
- **T8 Test Coverage Patterns Can Be Revealing** — p.314
- **T9 Tests Should Be Fast** — slow tests get skipped. p.314

---

## The Pragmatic Programmer — the 70 Tips

The famous tear-out card. Each tip is a one-line imperative backed by a full section; find the discussion via the section map in `SKILL.md` (match the tip's theme to a numbered section). Use this list as a fast conscience-check before shipping.

1. Care About Your Craft
2. Think! About Your Work
3. Provide Options, Don't Make Lame Excuses
4. Don't Live with Broken Windows
5. Be a Catalyst for Change
6. Remember the Big Picture
7. Make Quality a Requirements Issue
8. Invest Regularly in Your Knowledge Portfolio
9. Critically Analyze What You Read and Hear
10. It's Both What You Say and the Way You Say It
11. DRY—Don't Repeat Yourself
12. Make It Easy to Reuse
13. Eliminate Effects Between Unrelated Things
14. There Are No Final Decisions
15. Use Tracer Bullets to Find the Target
16. Prototype to Learn
17. Program Close to the Problem Domain
18. Estimate to Avoid Surprises
19. Iterate the Schedule with the Code
20. Keep Knowledge in Plain Text
21. Use the Power of Command Shells
22. Use a Single Editor Well
23. Always Use Source Code Control
24. Fix the Problem, Not the Blame
25. Don't Panic
26. "select" Isn't Broken (assume your code before the platform)
27. Don't Assume It—Prove It
28. Learn a Text Manipulation Language
29. Write Code That Writes Code
30. You Can't Write Perfect Software
31. Design with Contracts
32. Crash Early
33. If It Can't Happen, Use Assertions to Ensure That It Won't
34. Use Exceptions for Exceptional Problems
35. Finish What You Start (resource ownership)
36. Minimize Coupling Between Modules
37. Configure, Don't Integrate
38. Put Abstractions in Code, Details in Metadata
39. Analyze Workflow to Improve Concurrency
40. Design Using Services
41. Always Design for Concurrency
42. Separate Views from Models
43. Use Blackboards to Coordinate Workflow
44. Don't Program by Coincidence
45. Estimate the Order of Your Algorithms
46. Test Your Estimates
47. Refactor Early, Refactor Often
48. Design to Test
49. Test Your Software, or Your Users Will
50. Don't Use Wizard Code You Don't Understand
51. Don't Gather Requirements—Dig for Them
52. Work with a User to Think Like a User
53. Abstractions Live Longer than Details
54. Use a Project Glossary
55. Don't Think Outside the Box—Find the Box
56. Listen to Nagging Doubts—Start When You're Ready
57. Some Things Are Better Done than Described
58. Don't Be a Slave to Formal Methods
59. Expensive Tools Do Not Produce Better Designs
60. Organize Around Functionality, Not Job Functions
61. Don't Use Manual Procedures
62. Test Early. Test Often. Test Automatically.
63. Coding Ain't Done 'Til All the Tests Run
64. Use Saboteurs to Test Your Testing
65. Test State Coverage, Not Code Coverage
66. Find Bugs Once
67. Treat English as Just Another Programming Language
68. Build Documentation In, Don't Bolt It On
69. Gently Exceed Your Users' Expectations
70. Sign Your Work
