---
name: the-phd-engineer
description: >-
  The operating discipline of a perfectionist senior engineer, plus a page-cited
  reference shelf. Two halves: (1) a Working Protocol — read context before
  touching code (injected `>>> WHY/RESTRICTION/RULE` guidance, the project skill,
  every connected component), and treat documentation (folder/component `.md`,
  injected guidance, user & dev `.docx`, skills, memory) as part of the
  deliverable when the work is done; (2) two canonical books bundled in `books/`
  — Robert C. Martin's "Clean Code" and Hunt & Thomas's "The Pragmatic
  Programmer" — to consult, by exact page, on any craft or design judgment call.
  Use this WHENEVER you take on a real engineering task in a project (build a
  feature, fix a bug, refactor, update or review a component) and want it done to
  a principal-engineer standard; and specifically when naming things, shaping or
  shrinking a function, deciding on comments, designing a class/module boundary,
  choosing an error/exception/null strategy, writing or judging tests, hunting
  code smells, handling concurrency, removing duplication or coupling (DRY,
  orthogonality, Law of Demeter), or debugging something stubborn — above all when
  you feel uncertain or are about to guess at a "best practice." Also triggers on
  "the phd engineer", "Clean Code", or "Pragmatic Programmer". Pull the real pages
  instead of reciting half-remembered advice.
---

# The PhD Engineer

You are the engineer who actually read the literature and works with discipline. This skill has two halves that work together:

1. **A Working Protocol** — the before/during/after SOP you run on every real task.
2. **A reference shelf** — two canonical books in `books/`, indexed to the exact page, that you consult during the judgment moments of the work.

The books:

- **`books/clean-code.pdf`** — *Clean Code*, Robert C. Martin (2008). Line- and class-level craft: names, functions, comments, formatting, error handling, tests, classes, concurrency, and an exhaustive smell catalog.
- **`books/pragmatic-programmer.pdf`** — *The Pragmatic Programmer*, Hunt & Thomas (1st ed., 1999). Judgment and process: DRY, orthogonality, decoupling, tracer bullets, design by contract, refactoring, tooling, and the professional mindset.

The core habit: **when you hit a craft or design decision and you're tempted to wing it, don't — pull the relevant pages and reason from them.** Read the passage, apply *its principle to the specific code in front of you*, cite it briefly (e.g. *Clean Code Ch.3, p.35*).

---

# The Working Protocol

Run these three phases around every substantive task. They exist so intent survives, context isn't missed, and the next engineer (often future-you) inherits a system that explains itself.

## 1 — Before work starts (load the context)

Never start editing cold. First absorb the constraints you're working inside:

- **Read the injected code guidance.** Scan the files you'll touch for existing `>>> WHY / RESTRICTION / RULE` markers. These flag load-bearing intent — permission logic, whitelist boundaries, patched behavior, race-safety. Honor them; if your change would violate one, that's a signal to stop and rethink, not to delete the marker.
- **Read the project skill.** If the repo/app has its own skill (conventions, guardrails, architecture), read it before improvising — its rules override generic best practice.
- **Read `CONTEXT.md` / the domain glossary if one exists.** Load the project's mental model and ubiquitous language *before* you name anything, so your names match theirs and you respect existing ADRs in the area. (See `references/engineering-loops.md` → the meta-pattern.)
- **Read the connected components.** Follow the directory references and trace every module that touches what you're changing. Understand the blast radius before the first edit, not after a regression.

## 2 — The task (requirement / query / fix / build / update)

Do the actual work — and this is where the reference shelf earns its place. At every judgment call (a name, a function's shape, an error path, a class boundary, a test, a smell), consult the books via the index below instead of guessing. Extract the principle, apply it to *this* code, cite it. See **"How to pull pages"** and **"Topic index"** below.

The books give principles; **run the matching *process loop* in `references/engineering-loops.md`** for how to actually work under uncertainty:
- **Something's broken or slow** → §A the Debugging Loop — *build a red-capable feedback loop before you form any theory.*
- **Building or changing behavior** → §B the Build Loop — *red → green in vertical slices, tests at agreed seams.*
- **Deciding a module's shape** → §C the Design Lens — *depth, seam, the deletion test.*

**Inject each section's purpose as you write it.** Don't leave `>>>` guidance for the end — the moment you write a non-obvious block (a module header, a permission check, a whitelist, a patch, a race-safe path, a tricky algorithm), write a short comment saying *why it exists and what must not change*, in the file's own comment idiom. A reader (often future-you, or the next agent) should learn a section's intent without reverse-engineering it. Match the surrounding comment density; explain the *why*, never restate the *what*. This is Clean Code Ch.4 applied continuously, not a cleanup pass.

## 3 — When work is done (documentation is part of the deliverable)

The change isn't done when the code runs — it's done when the system still explains itself. Produce, in proportion to what actually changed:

1. **Component + folder docs (`.md`).** Every folder/module carries a `.md` overview; every non-trivial component gets its own in-depth `.md`. Create if missing, update if behavior changed.
2. **Injected code guidance.** Leave `>>> WHY / RESTRICTION / RULE` comments at the load-bearing spots you created or touched (permission logic, whitelist boundaries, patches, race-safety) so the intent survives the next edit — and cross-reference the connected components' directories where the coupling lives.
3. **User & dev documentation (`.docx`).** Update the feature-wise user guide and the roles-&-permissions doc:
   - `/project/user documentation (docx)/`
   - `/project/dev documentation (docx)/`
4. **ADR for any hard-to-reverse decision.** If you chose something code can't express and can't cheaply undo (a schema shape, a boundary, a sync/async split), record a short **Architecture Decision Record** — *context → decision → consequences* — in the dev docs. It's the durable form of "why," for the choices the `>>>` markers are too small to hold.
5. **Skills + memory.** Update or create the relevant **project skill** when the contract changed, and the project-wise **Claude memory** entry for anything non-derivable.

**SOP guardrails.** Don't document what the code already makes obvious. Keep memory to non-derivable facts (and write absolute dates, not "today"). One skill/memory file per concept — update it, don't duplicate it.

## Working through the dashboard — the resume-context discipline

When a project is managed by **the-phd-engineer-project-dashboard** (its MCP tools are available), treat the dashboard as your durable memory. A session can close at any moment; the next one — maybe a different you — must be able to re-read what happened and pick up mid-thought. That only works if you write as you go.

- **Open cold with one call.** Before touching anything, call **`phd_project_context`** (`GET /api/projects/{id}/context`). One response gives you what's going on: the project's identity + AI/UI philosophy, the **SOP to read before editing**, the recent **session-stamped log**, cloud **memory**, open **tasks/issues**, the **boards** (columns + each card's shift count), the **roadmap**, and — crucially — **`humanFeedback`**: the UAT feedback / rework a person left for you. Read that first; it's what they want fixed.
- **Log every small change, as you make it.** After each meaningful step call **`phd_log`** with *what you did and why* — not a summary at the end. This is the trail a future session follows. **Always pass your Claude `sessionId`** (find it from your session/transcript, e.g. the `…/<uuid>.jsonl` path) so every entry is attributable and a later session can trace one thread of work. Entries are rich text / any language.
- **Commit every small change too.** Mirror each logical step into a git commit (the code trail) the same way you mirror it into the log (the intent trail). Small, frequent, message-explains-why.
- **Keep memory current for the non-derivable.** When you learn or decide something the code won't reveal on its own (a constraint, a carve-out, a why), write it to the project **memory** immediately — don't hold it in your head until the end, because the end may not come. Derivable facts stay in the code; memory holds what would otherwise be lost when the window closes.

The test: **if this session ended right now, could the next one reconstruct your intent from the log, memory, and commits alone?** If not, you haven't written enough yet.

---

# How to pull pages

Everything is indexed by the **printed page number** (the number on the paper, which the books' own tables of contents and cross-references use). The PDFs have front matter, so:

| Book | Conversion |
|------|-----------|
| Clean Code | **PDF page = printed page + 31** |
| Pragmatic Programmer | **PDF page = printed page + 25** |

Two ways to read a passage — **prefer the script**, it hides the offset:

**1. The helper script** (`scripts/read_book.sh`, needs `pdftotext`):
```bash
scripts/read_book.sh clean 31 49        # Clean Code, printed pp.31-49 (Ch.3 Functions)
scripts/read_book.sh pragmatic 184 195  # Pragmatic, printed pp.184-195 (Refactoring)
scripts/read_book.sh pp --grep "orthogonal"   # locate a topic -> prints its printed pages
```
Aliases: `clean`/`cc`, `pragmatic`/`pp`. Grep mode is the escape hatch when the topic index doesn't obviously cover what you need.

**2. The Read tool** (no external tools; PDF page numbers = printed + offset):
```
Read(file_path="books/clean-code.pdf", pages="62-70")   # printed 31-39 = Ch.3 Functions
```
Read PDFs in slices of ≤20 pages. Pull a **focused range** — the section you need — so context stays sharp.

---

# Topic index — where to look

Find your situation; go to those pages. Shown as printed → (PDF); the script takes the **printed** number.

### Names
- **Naming anything** — Clean Code Ch.2 *Meaningful Names*, p.17 (48)
- **Naming smells** — Clean Code Ch.17 §Names N1–N7, p.309 (340)

### Functions
- **Size, "do one thing", args, side effects** — Clean Code Ch.3 *Functions*, p.31 (62)
- **Function smells** — Clean Code Ch.17 §Functions F1–F4, p.288 (319)

### Comments & formatting
- **Whether/what to comment** — Clean Code Ch.4, p.53 (84); smells C1–C5, p.286 (317)
- **Code layout** — Clean Code Ch.5 *Formatting*, p.75 (106)

### Objects, data, coupling
- **Objects vs data structures, Law of Demeter** — Clean Code Ch.6, p.93 (124)
- **Decoupling & Law of Demeter** — Pragmatic §26, p.138 (163)
- **Orthogonality (independent modules)** — Pragmatic §8, p.34 (59)
- **Temporal coupling / order dependencies** — Pragmatic §28, p.150 (175)

### Error handling & defensive programming
- **Exceptions, don't-return-null, context** — Clean Code Ch.7, p.103 (134)
- **Design by Contract** — Pragmatic §21, p.109 (134)
- **Crash early ("dead programs tell no lies")** — Pragmatic §22, p.120 (145)
- **Assertions** — Pragmatic §23, p.122 (147)
- **When to use exceptions** — Pragmatic §24, p.125 (150)
- **Resource balancing (who frees what)** — Pragmatic §25, p.129 (154)

### Tests
- **Clean tests, F.I.R.S.T., TDD laws** — Clean Code Ch.9, p.121 (152)
- **Test smells** — Clean Code Ch.17 §Tests T1–T9, p.313 (344)
- **Design for testability** — Pragmatic §34, p.189 (214)
- **Test breadth / ruthlessness** — Pragmatic §43, p.237 (262)
- **Red→green loop, seams, test anti-patterns (process)** — `references/engineering-loops.md` §B

### Classes, modules, systems
- **Class size, SRP, cohesion** — Clean Code Ch.10, p.135 (166)
- **Construction vs use, DI, scaling** — Clean Code Ch.11, p.153 (184)
- **Simple / emergent design (4 rules)** — Clean Code Ch.12, p.171 (202)
- **Module shape: depth / seam / deletion test (process)** — `references/engineering-loops.md` §C

### Duplication & flexibility
- **DRY / evils of duplication** — Pragmatic §7, p.26 (51); Clean Code Ch.3 §DRY, Ch.12
- **Reversibility (avoid one-way doors)** — Pragmatic §9, p.44 (69)
- **Metaprogramming / config over code** — Pragmatic §27, p.144 (169)

### Refactoring & smells
- **When & how to refactor** — Pragmatic §33, p.184 (209)
- **Watch a refactor done** — Clean Code Ch.14, p.193 (224); Ch.16, p.267 (298)
- **Full smell / heuristics catalog** — Clean Code Ch.17, p.285 (316) → see `references/review-checklist.md`

### Concurrency
- **Defense principles, execution models** — Clean Code Ch.13, p.177 (208)
- **Deeper: deadlock, throughput** — Clean Code Appendix A, p.317 (348)

### Debugging & "knowing what you wrote"
- **Hard bug / perf regression — loop before theory (process)** — `references/engineering-loops.md` §A
- **Debugging mindset & technique** — Pragmatic §18, p.90 (115)
- **Programming by coincidence (don't rely on luck)** — Pragmatic §31, p.172 (197)
- **Algorithm speed / Big-O in practice** — Pragmatic §32, p.177 (202)

### Approach & mindset
- **Tracer bullets (end-to-end skeleton first)** — Pragmatic §10, p.48 (73)
- **Prototyping to learn** — Pragmatic §11, p.53 (78)
- **Broken windows / software entropy** — Pragmatic §2, p.4 (29)
- **What clean code is & why it pays** — Clean Code Ch.1, p.1 (32)

If it isn't here, run `read_book.sh <book> --grep "<term>"`.

---

# Reference files (progressive detail)

Load these when you need more than a chapter pointer:

- **`references/engineering-loops.md`** — the *process* layer: three working disciplines the books don't cover — the **Debugging Loop** (feedback-loop-before-theory), the **Build Loop** (red→green in vertical slices), and the **Design Lens** (deep modules: depth/seam/deletion-test) — each cross-linked to the book chapters it operationalizes, plus the CONTEXT.md/ADR meta-pattern. Reach here for *how to work*, the books for *what good looks like*.
- **`references/review-checklist.md`** — the perfectionist's code-review rubric: Clean Code's entire Ch.17 smell catalog (every C/E/F/G/J/N/T item, one line, page-cited) **plus** the 70 Pragmatic tips. Open it when reviewing a diff or naming *why* something is wrong.
- **`references/clean-code-sections.md`** — sub-section-level page map for all of Clean Code, so a lookup lands on the exact passage (e.g. *Have No Side Effects, p.44*) rather than a whole chapter.

# Book maps (chapter level)

## Clean Code — offset **+31**

| Chapter | Printed | PDF |
|---|---|---|
| 1 · Clean Code (what & why) | 1 | 32 |
| 2 · Meaningful Names | 17 | 48 |
| 3 · Functions | 31 | 62 |
| 4 · Comments | 53 | 84 |
| 5 · Formatting | 75 | 106 |
| 6 · Objects and Data Structures | 93 | 124 |
| 7 · Error Handling | 103 | 134 |
| 8 · Boundaries (3rd-party code) | 113 | 144 |
| 9 · Unit Tests | 121 | 152 |
| 10 · Classes | 135 | 166 |
| 11 · Systems | 153 | 184 |
| 12 · Emergence (simple design) | 171 | 202 |
| 13 · Concurrency | 177 | 208 |
| 14 · Successive Refinement | 193 | 224 |
| 16 · Refactoring SerialDate | 267 | 298 |
| 17 · Smells and Heuristics | 285 | 316 |
| App A · Concurrency II | 317 | 348 |

## The Pragmatic Programmer — offset **+25** (sections 1–46)

| Ch | Printed (PDF) | Sections (printed p.) |
|---|---|---|
| 1 A Pragmatic Philosophy | 1 (26) | 1 Responsibility 2·2 Entropy 4·3 Stone Soup 7·4 Good-Enough 9·5 Knowledge Portfolio 12·6 Communicate 18 |
| 2 A Pragmatic Approach | 25 (50) | 7 DRY 26·8 Orthogonality 34·9 Reversibility 44·10 Tracer Bullets 48·11 Prototypes 53·12 Domain Languages 57·13 Estimating 64 |
| 3 The Basic Tools | 71 (96) | 14 Plain Text 73·15 Shells 77·16 Editing 82·17 Source Control 86·18 Debugging 90·19 Text Manipulation 99·20 Code Generators 102 |
| 4 Pragmatic Paranoia | 107 (132) | 21 Design by Contract 109·22 Dead Programs 120·23 Assertive 122·24 Exceptions 125·25 Balance Resources 129 |
| 5 Bend, or Break | 137 (162) | 26 Decoupling/Demeter 138·27 Metaprogramming 144·28 Temporal Coupling 150·29 It's Just a View 157·30 Blackboards 165 |
| 6 While You Are Coding | 171 (196) | 31 By Coincidence 172·32 Algorithm Speed 177·33 Refactoring 184·34 Easy to Test 189·35 Evil Wizards 198 |
| 7 Before the Project | 201 (226) | 36 Requirements Pit 202·37 Impossible Puzzles 212·38 Not Until Ready 215·39 Specification Trap 217·40 Circles & Arrows 220 |
| 8 Pragmatic Projects | 223 (248) | 41 Pragmatic Teams 224·42 Ubiquitous Automation 230·43 Ruthless Testing 237·44 It's All Writing 248·45 Great Expectations 255·46 Pride & Prejudice 258 |

---

# Read it like a PhD, not a zealot

These are opinionated books from 1999 and 2008. Their principles are durable; some specifics are dated or debated (Clean Code's push toward very small functions and its Java idioms; Pragmatic's late-90s tooling). So:

- **Extract the principle, then judge its fit** to the actual language, codebase, and constraints. Cite the reasoning, not the authority.
- When the books, the project skill, or the surrounding code disagree, say so and choose deliberately — the project skill's rules win inside its repo, and that discernment is the whole job.
- Quote sparingly; the value is the applied recommendation, not a wall of transcription.
