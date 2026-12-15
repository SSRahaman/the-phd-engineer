# Brief: write stack guides (one of six writers, SG1–SG6 of the stacks design)

Your prompt names your group (SG1 … SG6), your worktree `/home/claude/wt/sgN` and your branch `sgN`.
Package: `the-phd-engineer/` (zero dependencies). You write Markdown skill folders, nothing else.

## The goal
The owner's roadmap: "Native stack guides for Frappe, Next.js, React Native, Vue, Angular, Svelte,
Node, HTML, CSS, Tailwind, JavaScript, Electron, Python, Django, FastAPI, PHP, Ruby, Flutter, Swift,
Kotlin, Java, C#, C++, Go, Rust and the Claude API." Each guide is a skill that an AI coding
assistant reads before writing code in that stack. The owner asked for deep research and the best
quality possible: these must read like the notes of the most careful senior engineer in that stack —
specific, current, checked — not a summary of what everyone already knows.

## Read first
1. `docs/build/briefs/COMMON.md` (rules; binding).
2. `../the-phd-engineer-project-dashboard/docs/designs/stacks.md`: §1, §3.3 (the dated
   `versions.md`), §3.7 (caps), §6.1, §6.3 (the skeleton every guide follows), in §6.4 the entries
   of YOUR skills in full (each gives the exact front matter, the sections, the reference file
   names and the facts to carry), §6.5, §7 (the threats T1–T20 that concern skill text), §9
   (your group's lines and "Preconditions" item 4), Appendix A (where versions are checked), and the
   "Critic notes" at the end (they override the body).
3. `stacks/README.md`, `stacks/registry.json` (your skills' entries), `test/skills-catalogue.test.mjs`
   (every rule in it is a rule for you), `lib/skillFormat.mjs`.
4. For shape and depth: `programming/nextjs/` and `programming/react/` (SKILL.md and two references).
   If your design entry says "invoke the built-in /claude-api skill" (SG4, `llm-api-integration`),
   you may use the Skill tool `claude-api` to read it; you record package versions only and never a
   model name or identifier anywhere (the test refuses them).

## Your groups (folders you own; touch nothing else)
- SG1: `frappe/README.md`, `frappe/{frappe-framework,frappe-bench-ops,frappe-permissions-security,frappe-ui-frontend,erpnext-customisation,frappe-testing-ci}/`
- SG2: `stacks/{nextjs,vue-nuxt,angular,svelte-sveltekit,node-backend}/`; `stacks/nextjs` starts from
  `programming/nextjs` and is refreshed per §6.4 #7; then DELETE the folder `programming/nextjs/`
  (`git rm -r`; it is the one deletion any writer makes).
- SG3: `stacks/{html,css,tailwindcss,javascript,electron}/`
- SG4: `stacks/{react-native-expo,flutter-dart,swift-ios,kotlin-android,llm-api-integration}/`
- SG5: `stacks/{python,django,fastapi,php-laravel,ruby-rails}/`
- SG6: `stacks/{java-spring,csharp-dotnet,cpp,go,rust}/` (`rust/references/crate-map.md` routes into
  the mirrored `programming/*-rust-lang` skills; read them, never edit them)

Each skill folder: an empty `.authored` file, `SKILL.md`, and every `references/*.md` the design
names, including `references/versions.md`.

## Research rules (this is where the quality comes from)
- **Check every version on the day you write it** (`date -u +%F` is the day; `checked:` is that day,
  never a future date). The design's numbers are leads from 2026-12-14. Use the read-only registry
  endpoints of Appendix A with WebFetch (or `curl -sS` — reading a registry's JSON or XML page is
  allowed; downloading, installing or running a package is NOT, see COMMON rule 3). A value you
  could not check from a registry or an official page is written `verify` in the front matter and
  marked "not checked" in the table — never guessed, never copied from memory as if checked.
- **Check the claims that matter against the official source** — the framework's own docs, release
  notes, changelog or security advisories — and put those URLs under **Sources** at the end of each
  reference. Prefer primary sources; a blog is not a source. Where the official docs and your memory
  disagree, the docs win. Where you could not confirm something, leave it out or say "verify".
- Requests to outside sites carry package or framework names only: nothing about this repository,
  its owner or this build.
- Write what changes behaviour: mental models, the rules with their reasons, the exact commands to
  verify a change, the security checklist for that stack, what changed recently and what breaks on
  upgrade. No filler, no generic advice a reader could not act on, no emoji. Code samples are short,
  correct for the checked version, and use obvious placeholders for anything secret-shaped.
- Respect the caps the test enforces (SKILL.md ≤ 32 KB; one reference ≤ 56 KB; a folder ≤ 400 KB;
  description 200–1,024 characters, third person, no angle brackets) and the design's target sizes
  (SKILL.md 150–250 lines; references 80–250 lines each; each reference starts with `# Title` and a
  one-line blurb of at least 25 characters).

## Checks
`cd <worktree>/the-phd-engineer && node --test test/skills-catalogue.test.mjs` until green, and
`node --test test/stacks-registry.test.mjs`. Before finishing, `npm test` once (SG2: if a test fails
only because `programming/nextjs` is gone, name the test in your report — the integrator lands the
ownership change that expects it; do not edit tests or code).
Commit one skill per commit.

## Report (as COMMON says), plus
- a table: skill → `checked` date → how many versions checked from a registry / marked `verify`;
- every design fact you found to be out of date, with the source;
- the registry rows (`stacks/registry.json`) you think need a change (floors, versions) — as text;
  you do not edit the registry.
