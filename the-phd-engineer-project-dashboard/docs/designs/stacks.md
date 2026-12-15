# Native support for every common stack, future-proof, plus the Claude API — design (A3)

Status: **design only, nothing built.** Written 2026-12-14; started against commit `b17e071`, finished against
`6d9bd87` (cloud-docs contract landed; `d5dcb1a` upgraded the dashboard to next 16.5.1 / react 19.3.1)
(agent + dashboard in one git repo). No file under `/home/user/the-phd-engineer` was changed while
writing it. **Reviewed adversarially the same day** — every change and every open point is listed in
"Critic notes" at the end; where the review changed a section, the section now says so.

Legend:

- **checked 2026-12-14** — I read the value from the registry that day (method in Appendix A).
- **web 2026-12-14** — from a web search summary that day; the build group re-checks it.
- **verify at build** — I could not reach an authoritative source from this session.
- Paths: `AGENT/` = `the-phd-engineer/` (skill package + `phd`), `DASH/` =
  `the-phd-engineer-project-dashboard/`, `ROOT/` = the repository root that holds both.

How this plan sits next to the others (read before scheduling):

| Other plan | Overlap | Rule |
|---|---|---|
| Cloud docs `clouddocs/SPEC.md` (G1–G4) | `AGENT/SKILL.md`, `AGENT/lib/project.mjs`, `AGENT/bin/cli.mjs`, `AGENT/lib/commands/status.mjs`, `AGENT/lib/commands/setup.mjs`, `DASH/src/lib/agentBriefing.ts`, `DASH/src/app/api/mcp/tools.ts`, `DASH/test/mcp.test.ts` | This plan lands **after** cloud-docs on those files and edits them **by anchor**, never by line number. |
| Deploy `platform/deploy.md` §6.2 + its G8 | the skill-ownership mechanism (`skills.manifest.json`, `.authored`, `lib/skillsManifest.mjs`, `sync-skills.mjs`, `install.mjs`, `setup.mjs`) | deploy.md asks A3 to merge first. **This plan's group K0 builds that mechanism once**, with the amendments in §6.2. Deploy G8 then only appends its `platform` family. The orchestrator must not run both K0 and G8's foundation half. |
| A2 (UI/UX Pro Max, already vendored in `AGENT/design/`) | `ui-ux-pro-max` must be recommended for UI stacks; the cloud must serve the design family | Done here through registry rows (§3.2) and the served-files bundle (§4.3). Nothing under `design/` is touched. |
| A3 item 3 (upgrade the dashboard's own Next.js, task #15) | the same advisories | **Done** in `d5dcb1a` (next 16.5.1, eslint-config-next 16.5.1, react/react-dom 19.3.1). Not built here. This plan supplies the advisory list (§6.4 `nextjs`, Appendix A) and never edits `DASH/package.json` dependencies or the lockfile. |

---

## 0. What exists today (facts from the code)

1. **The sync deletes whole families.** `AGENT/scripts/sync-skills.mjs` runs
   `rmSync(dest, { recursive: true })` on `devops/`, `programming/` and `databases/` whenever
   `~/.claude/skills` has at least one matching skill. It runs on `postinstall` and on
   `phd setup --refresh-families`. `npm install -g ./the-phd-engineer` links the clone, so a skill
   written into `programming/` in the repo would be **deleted by the next install** on any machine that
   has one programming skill locally. A disabled mirrored `frappe` family (`frappe-*`, folder `frappe/`)
   is still defined.
2. **`programming/nextjs` is a mirror** of the author's `~/.claude/skills/nextjs`. It has no versions
   file and no date, still says "nonce in middleware" (Next 16 renamed middleware to `proxy.ts`), and
   lists none of the 2026 advisories.
3. **Stale by their own rule.** 41 mirrored skills carry a dated line, and every date is
   2026-07-14..19: 28 in `programming/` (all `-rust-lang` and `-zig-lang` skills, `typescript`, `nodejs`,
   `ai-model-gateway`) and 13 in `devops/`. `typescript` and `nodejs` say "stale after ~5 weeks". 19
   mirrored skills carry no date at all (`react`, `nodejs-expert`, `nextjs`, 12 devops, the 5 databases).
   The routers were generated 2026-07-24. (Counted by the review with `grep "Last refreshed|Last verified"`.)
4. **`DASH/src/lib/stackSkills.ts`** has 11 rows. The Frappe row names `frappe-app-development-agent`,
   which is **not bundled** — it exists only on the author's machine. There is no `ui-ux-pro-max` row
   yet (A2 asked for one).
5. **`DASH/src/lib/frameworks.ts`** has 13 values; **`DASH/src/lib/sopSeed.ts`** has framework
   steps for `rust` only.
6. **`AGENT/lib/index/tech.mjs`** looks only at the project root. It knows 29 tech names (`TECH`).
   Libraries come from `package.json`, `Cargo.toml`, `requirements.txt` and `go.mod` only. A `go.mod`
   library is pushed under its **last path segment** (`anthropic-sdk-go`, or `v5` for a `/v5` module);
   the full module path survives only in `url` (`https://pkg.go.dev/<module>`). At commit `6d9bd87`
   `detectTech` read `package.json` with a plain `readFile`; the **uncommitted security round in the
   working tree** (other agents, 2026-12-14) already moves both readers to `readOwnFile(file, root)`
   from `lib/safeFiles.mjs`, which also refuses a link to a file git does not track (a local `.env`).
   This plan builds on `readOwnFile`, not on `canRead(fileState())` + `readFile`.
7. **`AGENT/lib/project.mjs` `detectFramework`** returns `nodejs`/`react` for any folder with a
   `package.json`, before it looks at `manage.py`. A Django, Laravel or Rails project with front-end
   tooling is mislabelled.
8. **The brief never names a stack skill.** `recommendSkills()` feeds only `phd_project_context`
   (`recommendedSkills`), the Stack tab and the work prompt (`promptTemplate.ts`).
9. **`AGENT/SKILL.md`** says "Frappe/ERPNext is deliberately not bundled". Its `description` is
   **1,357 characters** (measured), above the 1,024-character limit of the Agent Skills format
   (**web 2026-12-14**: platform.claude.com "Skill authoring best practices" and agentskills.io both
   say `description` ≤ 1,024 characters, no XML tags; `name` ≤ 64 characters, lowercase letters,
   digits and hyphens, and **must not contain the reserved words `anthropic` or `claude`**). This plan
   therefore does **not** lengthen it, and flags it to cloud-docs G3, whose zip upload depends on it
   (cloud-docs §10.1 even lengthens it).
10. **Cloud sessions** (cloud-docs SPEC §8.6) get `SKILL.md` and `references/*.md` only. A router
    there points at `programming/<skill>/…` files that the cloud cannot serve.

---

## 1. Goal, and the words it answers

The person's words (binding):

> "Also PhD engineer should native support: Frappe framework eco system; Next js latest practice and
> fix volunabiritry; React native; Rust; Python; Css; Tailwind; Html css; Java; Vanilla js; Vue js;
> Flutter; Swift; Electron; C++; C#. If any left add that as well, make it future proof and real pdf
> [PhD] engineer assistant"

> "Also it can support claude apis"

What "native support" means in this design (A3 gives the starting point):

1. **Recognise the stack** from the project's manifests, on every computer, in monorepos too
   (`phd index`, `phd link`, sub-project detection).
2. **Route Claude to an expert, dated skill** for that stack: bundled in the package, named in the
   session brief, readable on disk and from a cloud session.
3. **Seed the SOP** with the stack's load-bearing, checkable steps (Electron security, Frappe migrate,
   Next.js patched release…).
4. **Stay current by construction**: every authored skill carries a dated `versions.md` and the rule
   "check the live registry and changelog before trusting this"; `phd skills check` flags stale skills
   and can compare against the registries; a weekly CI job does the same; a stack with no skill gets a
   written fallback protocol instead of improvisation.
5. **Next.js "latest practice and fix vulnerability"**: a refreshed, owned `nextjs` skill (Next 16,
   `proxy.ts`, Server Actions security, every 2026 advisory with its patched release), an SOP step that
   enforces a patched release, and a dashboard caution when a project declares an affected version.
6. **Claude API**: a stack like the others (detected from the Anthropic SDKs), with a skill that routes
   to Claude Code's built-in `/claude-api` skill and the live docs instead of hard-coding model ids or
   SDK signatures, and a caution when an Anthropic SDK sits in a client app.

"If any left add that as well": added Kotlin/Android, Angular, Svelte/SvelteKit, Go, PHP/Laravel,
Ruby/Rails, Django, FastAPI (+Flask/Litestar), Node back-ends (Express/Fastify/NestJS/Hono), and a Rust
entry skill. Astro, Tauri, Solid, Remix/React Router, Qt, Unity, Deno/Bun, Kotlin Multiplatform get
registry rows that point at their nearest skills and the fallback protocol (§6.6) — one table row each.

---

## 2. User-visible behaviour

### 2.1 Dashboard

**New project and project Settings — "Built on".** The house `Dropdown` now shows **31 values in
groups** (Web, Mobile, Desktop, Python, PHP & Ruby, JVM & .NET, Systems, Other) and supports
**type-ahead** (type "fl" → Flutter). Existing values and their stored projects are unchanged. No
native `<select>`, no emoji.

**Stack tab** (`StackTab.tsx`), top panel "Skills for this stack", now in three parts:

1. **Detected** — one line: `Next.js · Tailwind CSS · Claude API` with a muted "from package.json"
   evidence line per stack (as of the last `phd index`, with the device name — the existing index stamp).
2. **Skills** — one row per skill: label, `/nextjs` (mono), purpose, and a meta line
   `Versions checked 14 Dec 2026`. When the skill is past its review window: a `warn` Badge
   **"Check before trusting"** and the helper text *"Its version facts are older than 45 days. Claude
   checks the live docs first."*
3. **No skill yet** (only if any) — e.g. `Astro` with *"Claude uses the official docs for this one,
   plus the closest skills: HTML, CSS, JavaScript."*
4. **Cautions** (only if any), as a `panel` with a `warn` Badge, e.g. *"Next.js ^16.2.0 is declared.
   Releases before 16.5.1 have published security advisories — make sure the installed version is
   16.5.1 or later (`npm ls next`)."*, *"Next.js 14.2.0 is declared. 13.x and 14.x have published
   advisories with no patched release on their line — upgrade to 15.5.29 or 16.5.1 or later."* (review:
   npm's advisory endpoint returns 26 advisories, critical included, for `next@14.2.35`, the newest
   14.x, checked 2026-12-14) or *"An Anthropic SDK is a dependency of a mobile app. Its API key must
   never ship inside the app."*

When the project has no "Built on" value and a framework was detected, a small secondary button
**"Use Next.js as Built on"** appears for signed-in people (the browser does not know a token's
scopes; the existing `PATCH /api/projects/{id}` enforces `write`, and a 403 shows the house toast). It
does not seed SOP steps: seeding runs only when a project is created with an empty SOP. `StackTab`
needs the project's `framework` and an `onChanged` callback for this, so `CodeTab.tsx` passes them
(D3).

**Session brief** (what Claude Code is given at start, resume and after compaction) gains a
`## Stack skills` section (§5.9). Nothing changes in the per-prompt digest.

### 2.2 CLI (`phd`, installed from the clone with `npm install -g ./the-phd-engineer`)

| Command | What it does |
|---|---|
| `phd skills` | Lists every bundled skill: family, name, versions date, status (fresh / stale / no date), and whether a same-name skill in `~/.claude/skills` shadows it. |
| `phd skills which [--json]` | Detects the stacks of the current folder (root and sub-folders), prints the skills to read with their **full local paths**, the stacks with no skill (and their nearest skills), and the cautions. Works without a dashboard. |
| `phd skills check [--online] [--strict] [--json]` | Flags stale skills from their dated `versions.md`. `--online` compares each recorded package version with its registry (npm, PyPI, crates.io, Go proxy, Maven Central, Google Maven, pub.dev, NuGet, Packagist, RubyGems) and asks npm's advisory endpoint about recorded npm versions. Read-only. |
| `phd skills install <name…> \| --detected` | Copies chosen stack or Frappe skills to `~/.claude/skills/<name>` so Claude Code triggers them natively on this machine. Marked with `.phd-bundled`; a folder you made yourself is never overwritten. |
| `phd skills uninstall <name…> \| --all` | Removes only the copies `phd skills install` made: the folder carries `.phd-bundled` **and** its name belongs to an `installOnRequest` family. `--all` therefore never removes the seven design skills `phd setup` installs (they carry the same marker). |
| `phd skills stacks` | Lists the framework ids for `phd link --framework` and the dashboard, with labels. |
| `phd doctor` | One extra line: `skills: 31 stack skills fresh; 41 mirrored skills stale — phd skills check` (warning only, never a failure). |

Sample `phd skills which` output:

```text
  /home/me/code/shop  (linked: Shop #proj7, built on nextjs)
  Detected:  Next.js (package.json: next ^16.2.0) · Tailwind CSS (package.json: tailwindcss) · Claude API (package.json: @anthropic-ai/sdk)

  Read before writing code here:
    nextjs                  ~/.claude/skills/the-phd-engineer/stacks/nextjs/SKILL.md           checked 2026-12-14
    react                   ~/.claude/skills/the-phd-engineer/programming/react/SKILL.md       no date (mirrored)
    tailwindcss             ~/.claude/skills/the-phd-engineer/stacks/tailwindcss/SKILL.md      checked 2026-12-14
    llm-api-integration  ~/.claude/skills/the-phd-engineer/stacks/llm-api-integration/SKILL.md  + built-in /claude-api
    ui-ux-pro-max           ~/.claude/skills/ui-ux-pro-max/SKILL.md

  Caution: next ^16.2.0 declared — releases before 16.5.1 have security advisories; check `npm ls next`.
```

Every string that comes from the project (dependency names, versions, manifest paths) is passed
through the existing `printable()` (`lib/log.mjs`, strips control and bidi characters) before it
reaches the terminal (T20); `--json` output is JSON-escaped.

Sample `phd skills check`:

```text
  31 stack skills (stacks 25, frappe 6): 31 fresh
  41 mirrored skills stale (older than their review window; programming 28, devops 13):
    programming/typescript   checked 2026-07-19 (148 days, window 35)   mirrored: refresh ~/.claude/skills/typescript, then phd setup --refresh-families
    …
  19 mirrored skills have no date (devops 12, programming 2, databases 5): treat their version facts as leads
  Shadowed: ~/.claude/skills/nextjs (yours, 2026-07-19) is triggered by Claude Code before stacks/nextjs (2026-12-14)
  Compare with the registries: phd skills check --online
```

### 2.3 What Claude does

- **In a linked project.** The SessionStart brief lists the stack skills with their dates. Before
  writing non-trivial code in a stack, Claude opens that skill's `SKILL.md`, then the one reference it
  needs (house rule: router → one file). If the versions file is past its window, or the project pins a
  different major, Claude checks the registry and the official changelog before relying on a version or
  an API, and says so in the log.
- **In an unlinked folder.** The PhD Engineer skill's companion section tells Claude to run
  `phd skills which` (or read `references/stack-skills.md`) and open the matching skill.
- **In a cloud session or on claude.ai** (no package on disk): `phd_stack_skills` names the skills for
  the bound project; `phd_stack_skill { skill, file }` returns the text.
- **A stack with no skill** (Astro, Elixir, …): Claude follows the fallback protocol (§6.6): exact
  versions from the manifest → official docs and changelog for that major → advisories → the project's
  own precedent → nearest skill → state what was used in the log → propose a skill card if it recurs.
- **Claude API work.** Claude reads `llm-api-integration` for architecture, key handling and
  reliability, and invokes Claude Code's built-in `/claude-api` skill (or the live docs) for model ids,
  parameters and SDK signatures. It never writes a model id from memory and never asks for, prints or
  stores a key (organisation rule: "Do not share credentials in chats").
- **Next.js projects.** Claude checks the declared and installed `next` against the patched releases in
  `stacks/nextjs/references/versions.md`, treats every Server Action and Route Handler as a public
  endpoint, and never relies on `proxy.ts` as the only authorisation check.

---

## 3. Data model

### 3.1 The stack registry — `AGENT/stacks/registry.json` (new, the single source of truth)

One JSON file in the agent package. The agent reads it at run time (zero dependencies). The dashboard
**generates** TypeScript from it (§3.5), so adding a stack is **one row here** plus `npm run
sync-stacks` in the dashboard. A validator (`AGENT/lib/stacksRegistry.mjs`) is shared by both.

```jsonc
{
  "version": 1,
  "checked": "2026-12-14",                       // when the detection rules and floors were last reviewed
  "groups": ["Web", "Mobile", "Desktop", "Python", "PHP & Ruby", "JVM & .NET", "Systems", "Other"],
  "stacks": [
    {
      "id": "nextjs",                            // /^[a-z][a-z0-9-]{1,39}$/; stored as project.framework; NEVER renamed
      "label": "Next.js",                        // ≤ 40 chars; UI + brief
      "group": "Web",
      "framework": true,                         // offered under "Built on" and returned by detectFramework
      "rank": 86,                                // precedence when several framework rows match at the root
      "tags": [],                                // e.g. "client-app" (drives cautions)
      "tech": { "name": "Next.js", "kind": "framework", "url": "https://github.com/vercel/next.js" },
      "detect": {
        "files": ["next.config.js", "next.config.mjs", "next.config.ts"],   // root-relative names; "*.csproj" style globs allowed
        "deps": { "npm": ["next"] },             // ecosystem → names (see matching rules)
        "requires": null,                        // optional extra condition (e.g. flutter needs pub:flutter)
        "special": null                          // "frappe" = the bench/app check in lib/project.mjs
      },
      "aliases": ["next", "next.js", "nextjs"],  // lowercase tokens for the dashboard's index-name matching
      "skills": ["nextjs", "react", "typescript", "ui-ux-pro-max"],
      "nearest": [],                             // when skills is empty: what to read instead
      "sop": ["nextjs", "web"],                  // keys into DASH/src/lib/stacks/sops.ts
      "floors": [                                // advisory floors (security): checked dates required
        { "dep": "npm:next", "major": 16, "min": "16.5.1", "checked": "2026-12-14",
          "why": "16.x releases before 16.5.1 have published advisories (see stacks/nextjs/references/security-advisories.md)" },
        { "dep": "npm:next", "major": 15, "min": "15.5.29", "checked": "2026-12-14",
          "why": "the patched 15.x backport line (npm dist-tag backport)" },
        // review: a major BELOW every floored major has no patched release on its own line.
        // Without this entry a Next 13/14 project got no caution at all (next@14.2.35, the newest
        // 14.x, has 26 advisories incl. critical — npm bulk advisory endpoint, checked 2026-12-14).
        { "dep": "npm:next", "below": 15, "min": "15.5.29", "checked": "2026-12-14",
          "why": "13.x and 14.x have published advisories with no patched release on their line" }
      ]
    },
    {
      "id": "flutter",                           // (excerpt) a host framework that owns platform folders
      "ownsDirs": ["android", "ios", "macos", "linux", "windows", "web"]
      // review: a Flutter or React Native root carries android/app/build.gradle, ios/*.xcodeproj and
      // linux|windows/CMakeLists.txt. Without ownsDirs every Flutter app was also recommended cpp,
      // kotlin-android and swift-ios, and the brief's 6 stack lines filled with noise. Matches found
      // only under a row's ownsDirs (relative to the folder that row matched in) are kept as evidence
      // but add no row, skill or sub-project candidate.
    }
  ],
  "skills": {
    "nextjs": { "label": "Next.js", "family": "stacks", "group": "Web frameworks",
                "purpose": "App Router, Server Components, caching, proxy.ts, Server Actions security, the 2026 advisories." }
  },
  "cautions": [
    { "id": "anthropic-in-client", "when": { "all": ["claude-api"], "anyTag": ["client-app"] },
      "text": "An Anthropic SDK is a dependency of a client app ({labels}). Its API key must never ship in the app: call Claude from your own server and give the app its own short-lived sign-in." }
  ]
}
```

**Rules the validator enforces** (`validateRegistry(json) → { ok, errors[] }`):

- ids unique, `/^[a-z][a-z0-9-]{1,39}$/` (fits the 40-char cap the projects route already applies);
  labels ≤ 40 chars; `group` ∈ `groups`; `rank` 0–100.
- Every name in `skills`/`nearest` is a key of the `skills` map. Every `skills` entry has a `family`
  that is `builtin`, a mirrored family id (`devops`, `programming`, `databases`) or the id of an
  **owned family in `skills.manifest.json`** (`design`, `stacks`, `frappe` today; deploy's `platform`
  and backup's `ops` when they land — review: a fixed enum would have rejected their rows), and a
  `purpose` ≤ 140 chars. `validateRegistry(json, { families })` takes the list; the loader passes
  the manifest's.
- `deps` ecosystems ∈ `npm, pypi, cargo, go, maven, gradlePlugin, nuget, composer, gem, pub, spm, vcpkg,
  conan`. ≤ 30 names per ecosystem per row.
- `floors[]` has exactly one of `major` (an integer) or `below` (an integer: every major lower than
  it); `min` is version-shaped; `checked` is a date ≤ today.
- `ownsDirs` (optional): ≤ 10 plain folder names, `/^[a-z][a-z0-9._-]{0,30}$/`.
- **Existing framework values can never be removed** (the 13 values of today are listed in the
  validator as `LEGACY_IDS`): a stored project keeps its label forever.
- ≤ 200 stack rows, ≤ 300 skills entries, ≤ 20 cautions.

**Dependency matching rules** (used identically by agent and dashboard):

| Ecosystem | Normalisation | Example |
|---|---|---|
| `npm` | exact, scope included | `@anthropic-ai/sdk` |
| `pypi` | PEP 503: lowercase, runs of `-_.` → `-` | `Django` = `django` |
| `cargo`, `gem`, `pub`, `vcpkg`, `conan` | exact | `tauri` |
| `go` | module path, prefix match on `/` boundaries. The agent matches the path read from `go.mod`; the **dashboard** takes it from the pushed `url` (`https://pkg.go.dev/<module>`), because a pushed `go.mod` library's `name` is only the last path segment (fact 6) | `github.com/anthropics/anthropic-sdk-go` |
| `maven` | `group:artifact`; `group:*` allowed | `org.springframework.boot:*` |
| `gradlePlugin` | exact plugin id (also resolved from `gradle/libs.versions.toml` aliases) | `com.android.application` |
| `nuget`, `composer` | case-insensitive | `Microsoft.AspNetCore.App` |
| `spm` | package identity = last URL path segment without `.git`, lowercase | `swift-composable-architecture` |

### 3.2 The stack table (deliverable b)

Framework rows (`framework: true`). Existing 13 ids are kept **with today's labels** (`Frappe`,
`React Native`, … — review: the draft relabelled two of them, which contradicted its own
"unchanged labels" tests); labels in **bold** are new ids. The `fastapi` id is labelled "FastAPI /
Flask / Litestar" because its deps include `flask` and `litestar` (a Flask project must not show
"Built on: FastAPI").
"Files" are root markers; "Deps" are matched in any manifest the walk found. Precedence: the highest
`rank` among rows matched **at the root** becomes the framework; rows matched only in sub-folders add
tech, skills and sub-project candidates — except inside a matched row's `ownsDirs` (§3.1).

| id | Dashboard label | Group | Rank | Detection — files | Detection — deps | Skills | SOP seed keys |
|---|---|---|---|---|---|---|---|
| `frappe` | Frappe | Python | 100 | special: a bench (`apps/`+`sites/`) or an app (`hooks.py`+`modules.txt`) | pypi `frappe` | frappe-framework, frappe-bench-ops, frappe-permissions-security, frappe-ui-frontend, frappe-testing-ci, erpnext-customisation*, python, mariadb-best-practices | frappe |
| **`laravel`** | **Laravel** | PHP & Ruby | 95 | `artisan` | composer `laravel/framework` | php-laravel, ui-ux-pro-max | php, laravel |
| **`rails`** | **Ruby on Rails** | PHP & Ruby | 95 | `bin/rails`, `config/application.rb` | gem `rails` | ruby-rails, ui-ux-pro-max | rails |
| `django` | Django | Python | 95 | `manage.py` | pypi `django`, `djangorestframework` | django, python | python, django |
| **`fastapi`** | **FastAPI / Flask / Litestar** | Python | 90 | — | pypi `fastapi`, `starlette`, `litestar`, `flask` | fastapi, python | python, fastapi |
| **`flutter`** | **Flutter** | Mobile | 90 | `pubspec.yaml` (requires pub `flutter`) | pub `flutter` | flutter-dart, ui-ux-pro-max (`ownsDirs`: android, ios, macos, linux, windows, web) | flutter |
| `rust` | Rust | Systems | 89 | `Cargo.toml` | — | rust (+ the `-rust-lang` family via its crate map) | rust |
| **`electron`** | **Electron** | Desktop | 88 | `forge.config.js`, `forge.config.ts`, `electron-builder.yml`, `electron-builder.json` | npm `electron` | electron, javascript, typescript, ui-ux-pro-max | electron, web |
| `react-native` | React Native | Mobile | 87 | `app.json` + `metro.config.js` (either with the dep) | npm `react-native`, `expo` | react-native-expo, react, typescript, ui-ux-pro-max (`ownsDirs`: android, ios, macos, windows) | react-native |
| `nextjs` | Next.js | Web | 86 | `next.config.{js,mjs,ts}` | npm `next` | nextjs, react, typescript, ui-ux-pro-max | nextjs, web |
| **`nuxt`** | **Nuxt** | Web | 85 | `nuxt.config.{ts,js}` | npm `nuxt` | vue-nuxt, typescript, ui-ux-pro-max | web |
| **`angular`** | **Angular** | Web | 84 | `angular.json` | npm `@angular/core` | angular, typescript, ui-ux-pro-max | web |
| **`svelte`** | **Svelte / SvelteKit** | Web | 84 | `svelte.config.{js,ts}` | npm `svelte`, `@sveltejs/kit` | svelte-sveltekit, typescript, ui-ux-pro-max | web |
| **`astro`** | **Astro** | Web | 83 | `astro.config.{mjs,ts}` | npm `astro` | — (nearest: html, css, javascript, typescript, ui-ux-pro-max) | web |
| **`vue`** | **Vue** | Web | 82 | — | npm `vue` | vue-nuxt, ui-ux-pro-max | web |
| **`swift`** | **Swift / iOS** | Mobile | 80 | `Package.swift`, `*.xcodeproj`, `*.xcworkspace` | spm (any) | swift-ios, ui-ux-pro-max | swift |
| **`kotlin`** | **Kotlin / Android** | Mobile | 80 | `AndroidManifest.xml` (depth ≤ 4) | gradlePlugin `com.android.application`, `com.android.library`, `org.jetbrains.kotlin.android`, `org.jetbrains.kotlin.multiplatform` | kotlin-android, ui-ux-pro-max | android |
| **`java`** | **Java / Spring** | JVM & .NET | 75 | `pom.xml`, `build.gradle`, `build.gradle.kts`, `mvnw`, `gradlew` | maven `org.springframework.boot:*`; gradlePlugin `org.springframework.boot` | java-spring | java |
| **`csharp`** | **C# / .NET** | JVM & .NET | 75 | `*.csproj`, `*.sln`, `*.slnx`, `global.json`, `Directory.Build.props` | nuget (any) | csharp-dotnet | dotnet |
| `go` | Go | Systems | 72 | `go.mod` | — | go | go |
| **`cpp`** | **C++** | Systems | 70 | `CMakeLists.txt`, `meson.build`, `vcpkg.json`, `conanfile.txt`, `conanfile.py`, `*.vcxproj` | vcpkg, conan (any) | cpp | cpp |
| `zig` | Zig | Systems | 70 | `build.zig`, `build.zig.zon` | — | build-system-zig-lang (+ the `-zig-lang` family) | — |
| `react` | React | Web | 60 | — | npm `react` | react, typescript, ui-ux-pro-max | web |
| `nodejs` | Node.js | Other | 50 | `package.json` | npm `express`, `fastify`, `@nestjs/core`, `hono`, `koa` | nodejs, node-backend, typescript | node |
| **`php`** | **PHP** | PHP & Ruby | 45 | `composer.json` | — | php-laravel | php |
| **`ruby`** | **Ruby** | PHP & Ruby | 45 | `Gemfile` | — | ruby-rails | — |
| `python` | Python | Python | 40 | `pyproject.toml`, `requirements.txt`, `setup.py`, `uv.lock`, `Pipfile` | — | python | python |
| `javascript` | JavaScript | Web | 20 | (manual value; never detected) | — | javascript, nodejs | web |
| `vanilla` | HTML / CSS / JS | Web | 10 | `index.html` | — | html, css, javascript, ui-ux-pro-max | web |
| `other` | Other | Other | 0 | (fallback) | — | — | — |

\* `erpnext-customisation` is added when the Frappe facet lists an `erpnext` or `hrms` app.

Precedence examples the tests pin: Laravel with `package.json` → `laravel`; Django with
`package.json` → `django`; Next.js + Tailwind → `nextjs` (+ tailwind skills); Electron + React →
`electron`; Expo → `react-native`; a Tauri app (root `package.json` with React, `src-tauri/Cargo.toml`)
→ `react` at the root, Rust added from the sub-folder; `pyproject.toml` + `package.json` with `next` →
`nextjs`; a Flutter app with `linux/CMakeLists.txt` and `android/app/build.gradle` → `flutter` only (no
`cpp`, no `kotlin-android`); a bare React Native app with `ios/App.xcodeproj` → `react-native` only.

Non-framework rows (`framework: false`; they add tech, skills and cautions, never a "Built on" value):

| id | Label | Detection | Skills | Notes |
|---|---|---|---|---|
| `typescript` | TypeScript | `tsconfig.json`; npm `typescript` | typescript | |
| `tailwind` | Tailwind CSS | npm `tailwindcss`, `@tailwindcss/vite`, `@tailwindcss/postcss` | tailwindcss, css, ui-ux-pro-max | A3: "tailwind-only sites stay vanilla" |
| `claude-api` | Claude API | npm `@anthropic-ai/sdk`, `@anthropic-ai/claude-agent-sdk`, `@anthropic-ai/bedrock-sdk`, `@anthropic-ai/vertex-sdk`; pypi `anthropic`, `claude-agent-sdk`; go `github.com/anthropics/anthropic-sdk-go`; maven `com.anthropic:anthropic-java`; gem `anthropic`; composer `anthropic-ai/sdk`; nuget `Anthropic` (owner **verify at build**) | llm-api-integration, claude-api (builtin) | caution `anthropic-in-client` |
| `ai-gateway` | Other LLM providers | npm `ai`, `openai`, `@google/genai`; pypi `openai`, `litellm` | ai-model-gateway | |
| `tauri` | Tauri | cargo `tauri`; npm `@tauri-apps/api` | rust, gui-frameworks-rust-lang (nearest: html, css, javascript) | tag `client-app` |
| `qt` | Qt | `find_package(Qt6)` in CMake; vcpkg `qtbase` | cpp | |
| `unity` | Unity | `ProjectSettings/ProjectVersion.txt` | csharp-dotnet | |
| `postgres` | PostgreSQL | npm `pg`, `postgres`; pypi `psycopg`, `psycopg2`, `asyncpg`; cargo `tokio-postgres`, `postgres`; tech PostgreSQL | postgresql | aliases `pg`, `pgvector` |
| `mariadb` | MariaDB / MySQL | npm `mysql2`, `mariadb`; pypi `mysqlclient`, `pymysql` | mariadb-best-practices | |
| `mongodb` | MongoDB | npm `mongodb`, `mongoose`; pypi `pymongo`, `motor` | mongodb | |
| `supabase` | Supabase | npm `@supabase/supabase-js`; pypi `supabase` | supabase | |
| `vector` | Vector DB | aliases `chroma`, `chromadb`, `pinecone`, `qdrant`, `weaviate`, `pgvector` | chromadb | "no Pinecone skill" stays in the purpose text |
| `gcp` | Google Cloud | aliases `gcp`, `google cloud`, `cloud run`, `firebase`, `gcs`, `bigquery` | gcp-serverless-cloudrun-functions-devops | |
| `kubernetes` | Kubernetes / GKE | aliases `kubernetes`, `k8s`, `gke`, `helm` | gcp-gke-kubernetes-devops | |
| `terraform` | Terraform / IaC | aliases `terraform`, `opentofu` | gcp-iac-terraform-config-connector-devops | |

Tags: `client-app` on `react-native`, `electron`, `flutter`, `swift`, `kotlin`, `tauri`, `vue`,
`react`, `angular`, `svelte`, `vanilla`, `javascript` (a pure SPA ships everything to the browser).
`nextjs`, `nuxt`, `astro` are **not** tagged (they have a server side).

`ui-ux-pro-max` (A2) appears in the `skills` of every UI row above: react, nextjs, vue, nuxt, svelte,
astro, angular, tailwind, flutter, swift, react-native, kotlin (Compose), laravel, rails, electron,
vanilla. Its aliases add `shadcn` and `three`.

### 3.3 `versions.md` — the dated file every authored skill carries

`<family>/<skill>/references/versions.md` starts with a small front matter block that tools read; the
body is for people and Claude.

```markdown
---
checked: 2026-12-14
review-days: 30
packages:
  npm:next: 16.5.1
  npm:eslint-config-next: 16.5.1
  npm:react: 19.3.1
  npm:react-dom: 19.3.1
  npm:@next/codemod: 16.5.1
runtimes:
  node: verify
docs:
  - https://nextjs.org/blog
  - https://github.com/vercel/next.js/security/advisories
---
# Next.js — current versions and what changed

> **Checked 2026-12-14.** Before you rely on a version, default or API below, check the live registry
> and the changelog linked at the end. Past 30 days, or when the project pins another major, treat
> this file as a lead, not a fact: run `phd skills check --online` and the refresh protocol below.

| Package | Registry | Version (checked 2026-12-14) | Notes |
|---|---|---|---|
| … |

## What changed recently
## Refresh protocol
## Sources of truth
```

- `checked`: `YYYY-MM-DD`, not in the future. `review-days`: 7–365; defaults by skill in §6.4.
- `packages`: `<ecosystem>:<name>: <version | verify>`; ecosystems `npm, pypi, crates, go, maven,
  gmaven, pub, nuget, packagist, rubygems`. A key is split at the **first** `": "` (colon + space), so
  `npm:@next/codemod: 16.5.1` and `maven:org.springframework.boot:spring-boot: 4.2.0` both parse.
- `runtimes`: free text per runtime (`python: 3.15.1`, `node: verify`); never checked online.
- `docs`: `https://` URLs only.
- The reader is a 40-line line-based parser in `AGENT/lib/skillFormat.mjs` (R0; re-exported by
  `lib/skillsCheck.mjs`). No YAML library; anything it does not understand is a validation error, not a
  guess.
- Mirrored skills keep their own format; the checker also reads their `Last refreshed: YYYY-MM-DD` /
  `Last verified: YYYY-MM-DD` line as the date (no packages), with a **35-day** window (their own
  "~5 weeks" rule).

### 3.4 Skill ownership — additions to `AGENT/skills.manifest.json`

The manifest (deploy.md §6.2) gains, from this plan:

```jsonc
{
  "ownedFamilies": [
    { "id": "design", "dir": "design", "router": "references/design-skills.md", "source": "vendor", "by": "scripts/vendor-design-skills.mjs" },
    { "id": "stacks", "dir": "stacks", "router": "references/stack-skills.md",  "source": "repo",
      "title": "Stack expertise — languages, frameworks and platforms" },
    { "id": "frappe", "dir": "frappe", "router": "references/frappe-skills.md", "source": "repo",
      "title": "Frappe / ERPNext expertise" }
    // deploy G8 later appends { "id": "platform", … }
  ],
  "transferred": [
    { "name": "nextjs", "from": "programming", "to": "stacks", "on": "2026-12-14",
      "why": "A3: Next.js latest practice and the 2026 advisories are owned and dated here" }
  ],
  "installTopLevel": [ /* the seven design skills, unchanged */ ],
  "installOnRequest": ["stacks", "frappe"]     // families `phd skills install` may copy top-level
}
```

### 3.5 Dashboard generated files (committed; regenerated by `npm run sync-stacks`)

| File | Content | Imported by |
|---|---|---|
| `DASH/src/lib/stacks/registry.generated.ts` | `STACK_REGISTRY = { version, registryChecked, packageVersion, groups, stacks, skills: { name: { label, purpose, family, group, checked, reviewDays } }, cautions }` — **small** (≈ 25 KB), no reference text | client and server (pure data) |
| `DASH/src/lib/stacks/files.generated.ts` | `export const STACK_FILES: StackFilesBundle = { version: 1, packageVersion, files: { "stacks/nextjs/SKILL.md": "…", "stacks/nextjs/references/versions.md": "…", … }, titles: { path: "H1 title" } }` for the served families (a typed object, **not** `as const`, so the type checker does not build a literal type for ~5 MB of text) | **server only**, by `await import("./files.generated")` inside `src/lib/stacks/files.ts` |

>>> WHY a `.ts` module and not the draft's `.json`: the dashboard's tests run the source under plain
`node --test` (`test/resolve-ts.mjs` adds `.ts`/`.tsx`/`index.ts` only), and Node refuses a JSON
import without the `with { type: "json" }` attribute (`ERR_IMPORT_ATTRIBUTE_MISSING`). A generated
`.ts` module loads the same way in the test runner and in the Next build, and follows cloud-docs'
precedent (`src/lib/skill/bundle.generated.ts`, SPEC §8.6). `JSON.stringify` output is a valid TS
literal, so T15 is unchanged.

Determinism: keys sorted, no timestamps — the "generated" marker is the package version plus a SHA-256
of the inputs, so the drift test does not fail on a new day. Served families: `stacks`, `frappe`,
`programming`, `databases` (each `SKILL.md` + `references/*.md`), and `design/*/SKILL.md` +
`design/*/references/*.md` (A2; never the CSV data or fonts). `devops` is left out (size); deploy's plan
can add it by one entry in the generator's `SERVED` list.

### 3.6 Firestore and Cloud Storage

**No new collections, no new fields, no object-store keys.** The changes are value-level:

- `projects.framework` may now hold the 18 new ids (string ≤ 40 chars, already accepted unvalidated by
  `POST /api/projects`). Unknown values remain harmless (as `frameworks.ts` already says).
- The pushed index: `techStack[].name` may be any registry `tech.name`; `libraries[].source` may now be
  a relative manifest path (`frontend/package.json`, `app/build.gradle.kts`, ≤ 80 chars, cut from the
  left with `…/`). The server's existing clamps (80 tech, 600 libraries, 160-char names, version-only
  values) are unchanged and still apply.
- Sub-project candidates (cloud-docs §3) get better `framework` values through the same
  `detectFramework` — no shape change.

### 3.7 Caps

| What | Cap | Where enforced |
|---|---|---|
| Stack manifests found by the walk | 400 files, depth ≤ 4 — a **new** counter (`MAX_STACK_MANIFESTS`, `MANIFEST_DEPTH`). The existing `MAX_MANIFESTS` keeps capping `Cargo.toml` alone, at any walk depth, exactly as today (review: sharing it would let 400 `package.json` files starve the Rust workspace scan) | `walk.mjs` |
| One manifest read | 512 KB (larger: skipped and counted). The size is checked with `stat` on the path `readOwnFile` resolves **before** the read, because `readOwnFile`/`readRegular` read a whole file with no cap of their own | `manifests.mjs` |
| Dependencies per manifest | 400 | `manifests.mjs` |
| Libraries sent | 600 (root manifests first, then by depth; non-dev first) | `tech.mjs`; server clamps again |
| Tech entries sent | 80 | `tech.mjs`; server clamps again |
| Brief "Stack skills" section | 800 chars, ≤ 6 stack lines, ≤ 2 cautions; **no pushed names at all** (review: `unknownTech` moved out of the brief, T3) | `agentBriefing.ts` |
| Skill `description` | 200–1,024 chars | `skills-catalogue.test.mjs` |
| `SKILL.md` | 32 KB | same |
| One reference file | 56 KB (so one MCP call returns it whole under the 60,000-char cap) | same |
| One skill folder | 400 KB | same |
| Served bundle (`files.generated.ts`) | 8 MB total, 512 KB per file | `sync-stacks.mjs` (fails the generation) |
| `skills check --online` | 6 concurrent, 8 s per request, 2 MB per response, 400 requests per run | `skillsCheck.mjs` |
| `/api/stacks/skill` response | one file. ≤ 56 KB by construction for `stacks/` and `frappe/`; a mirrored or vendored file has no such guarantee (none is over 56 KB on 2026-12-14, measured), so the MCP tool takes `from` (a line number) and ends a cut answer with `… cut at line {n}; read on with from: {n+1}` (cloud-docs' `phd_docs_read` wording) | route, `tools.ts` |

---

## 4. API routes and MCP tools

All new routes are **GET**, so the proxy already requires `read` (`requiredScope`); each route still
calls `guard(req, "read")` itself (the house "second lock"). No policy or body-limit change.

### 4.1 `GET /api/stacks` — read

`DASH/src/app/api/stacks/route.ts`.

| Query | Meaning |
|---|---|
| (none) | the catalogue |
| `project=<id or #projN>` | adds what applies to that project |

Response:

```jsonc
{
  "packageVersion": "0.3.0", "registryChecked": "2026-12-14",
  "stacks": [{ "id": "nextjs", "label": "Next.js", "group": "Web", "framework": true, "skills": ["nextjs", "react", "typescript", "ui-ux-pro-max"], "nearest": [] }],
  "skills": [{ "name": "nextjs", "label": "Next.js", "purpose": "…", "family": "stacks", "checked": "2026-12-14", "reviewDays": 30, "stale": false, "served": true }],
  // only with ?project=
  "project": { "id": "…", "ref": "#proj7", "framework": "nextjs" },
  "detected": [{ "id": "nextjs", "label": "Next.js", "evidence": ["package.json: next ^16.2.0"] }],
  "recommended": [{ "name": "nextjs", "label": "Next.js", "family": "stacks", "checked": "2026-12-14", "stale": false,
                    "local": "stacks/nextjs/SKILL.md", "cloud": "phd_stack_skill { skill: \"nextjs\" }" }],
  "unsupported": [{ "id": "astro", "label": "Astro", "nearest": ["html", "css", "javascript"] }],
  "unknownTech": ["Elixir"],
  "cautions": ["Next.js ^16.2.0 is declared. Releases before 16.5.1 have published security advisories …"]
}
```

`stale` = today (UTC) − `checked` > `reviewDays`. A project id that is not found answers like every
other project route (404). Errors: 401/403 from `guard`.

### 4.2 `GET /api/stacks/skill` — read

`DASH/src/app/api/stacks/skill/route.ts`. Query `name` (required) and `file` (default `SKILL.md`).

| `file` | Answer |
|---|---|
| `SKILL.md` | `text/markdown; charset=utf-8` |
| `references/<name>.md` | `text/markdown; charset=utf-8` |
| `versions` | shorthand for `references/versions.md` |
| `list` | JSON `{ name, family, checked, stale, files: [{ path, title, size }] }` |

- `name` must match `/^[a-z0-9][a-z0-9-]{1,63}$/` **and** be a key of the generated registry's
  `skills`; the file is looked up as the exact string `<family>/<name>/<file>` in the generated map.
  **No filesystem path is ever built from input**, so `../` cannot reach anything.
- Headers: `x-content-type-options: nosniff`, `cache-control: private, max-age=300`, and
  `content-security-policy: sandbox` (the house rule for served text since `0d3fbc8` "Serve stored files
  safely … nosniff and a sandbox CSP"; review addition).
- `project=` in `/api/stacks` takes an id or a ref (`#proj7`), resolved with the same `resolveRef`
  lookup the MCP tools use; the route then calls `store.getProject(id)` like `context/route.ts`.
- 404 `{ error: "unknown_skill" }` / `{ error: "unknown_file", files: [...] }`; a `builtin` skill
  (`claude-api`) answers 404 `{ error: "builtin", hint: "Claude Code's built-in /claude-api skill" }`.

### 4.3 Served content — `DASH/src/lib/stacks/files.ts` (server-only)

`skillFile(name, file) → { text, family, checked } | null`, `skillFiles(name)`. The module starts
with `import "server-only"` like every other server module (`api.ts`, `sopSeed.ts`, `tools.ts`): Next
supplies that marker at build time and fails a client bundle that imports it, and
`test/resolve-ts.mjs` already answers it with an empty module under `node --test` (review: the draft
said it was "not a dependency" and replaced it with a comment). Loads `files.generated.ts` with
`await import("./files.generated")` once per instance and keeps it in memory (≈ 5 MB).

### 4.4 Changed: `GET /api/projects/{id}/context` — read (additive only)

`recommendedSkills[]` keeps its shape (`skill, label, purpose, match`) and gains `family`, `checked`,
`stale`. A new `stack: { detected, unsupported, cautions }` object (same shapes as §4.1). Existing
callers (`promptTemplate.ts`, the MCP tool) keep working.

### 4.5 MCP tools (`DASH/src/app/api/mcp/tools.ts`, read table)

| Tool | Scope | Input schema | Output |
|---|---|---|---|
| `phd_stack_skills` | read | `projectId` string (optional; defaults to the connection's bound project when cloud-docs §6.3 is in; omitted → the whole catalogue) | Markdown: `Stack skills for {name} (#{ref})`, then one line per stack `- {label} → {skill} (checked {date}{, STALE})`, the "no skill yet" line with nearest skills, cautions, and the closing line *"Read one with phd_stack_skill; on a computer with phd they are on disk (phd skills which)."* Built from the same registry-only fields as the brief (§5.9): no evidence strings, no `unknownTech`, versions only when version-shaped. |
| `phd_stack_skill` | read | `skill` string (required), `file` string (optional: `SKILL.md` default, `list`, `versions`, `references/<name>.md`), `from` integer ≥ 1 (optional: first line to return; see §3.7) | First line `Stack skill {name} ({family}) · versions checked {date}` + ` · STALE: older than {n} days — check the live docs first` when stale; then the file text. Unknown → `isError` with the list of valid files. |

Descriptions (exact first sentences; the model picks tools by them):

- `phd_stack_skills`: "Which bundled stack skills apply to a project (or list them all), with how current each one is, the stacks that have no skill yet, and any security cautions."
- `phd_stack_skill`: "Read one bundled stack skill — its SKILL.md, one reference file, its versions file, or the list of its files. Use it in a cloud session or on claude.ai, where the skill files are not on disk."

Both call the §4.1/§4.2 handlers in-process (ADR-010). `mcp.test.ts` asserts both names are listed for
a read-only token.

---
## 5. Agent CLI changes, hooks, SOP and briefing text

### 5.1 `AGENT/lib/stacksRegistry.mjs` (new, pure, zero dependencies)

```js
export function loadRegistry(root = PACKAGE_ROOT)      // reads stacks/registry.json once, validates, caches; throws Fail with the errors
export function validateRegistry(json)                 // → { ok, errors: string[] } — also imported by DASH/scripts/sync-stacks.mjs
export function normaliseDep(ecosystem, name)          // the matching rules of §3.1
export const LEGACY_IDS                                 // the 13 framework values of 2026-12-14; may never disappear
```

### 5.2 `AGENT/lib/stacks.mjs` (new) — detection

```js
/**
 * @param {string} rootAbs
 * @param {{ manifests?: string[], special?: { frappe?: (dir) => Promise<boolean> } }} opts
 * @returns {Promise<{ framework: string, stacks: {id,label,where:string[],evidence:string[]}[],
 *                     tech: {name,kind,url}[], skills: string[], unsupported: {id,label,nearest}[],
 *                     cautions: string[], deps: Map<string, {version,source,dev}> }>}
 */
export async function detectStacks(rootAbs, opts)
export function frameworkOf(result)              // the id, "vanilla" or "other"
export function skillPaths(skills, skillDir)     // name → absolute SKILL.md path inside the installed package (or ~/.claude/skills for design)
```

Algorithm:

1. **Evidence.** (a) Root markers: `readdir(root)` once; each row's `detect.files` (exact names, or a
   `*.ext` glob; `*.xcodeproj`/`*.xcworkspace` match directories). (b) Every manifest from the walk
   (or, when called without a walk — `phd link`, `phd skills which` — a bounded own scan of depth ≤ 2)
   is parsed by `manifests.mjs` into `ecosystem:name` keys. (c) `special.frappe(dir)` (injected by
   `lib/project.mjs`, so there is no import cycle).
2. **Match.** A row matches when a file marker matches **or** a dependency matches, and its `requires`
   (if any) holds. A row is "at root" when its evidence comes from the root folder or a root manifest.
3. **Framework.** The highest-`rank` `framework: true` row matched at root; ties → registry order;
   none → `vanilla` when `index.html` is at the root, else `other`.
4. **Skills.** Union of `skills` of all matched rows (root first, then sub-folders), de-duplicated,
   order kept. Rows with no skills go to `unsupported` with their `nearest`.
5. **Cautions.** Registry cautions whose `all` ids matched and whose `anyTag` hit a matched row; plus
   advisory floors: for each matched `floors[]`, take the declared version (the range floor from the
   manifest, e.g. `^16.2.0` → `16.2.0`); a `major` floor fires when the major is equal and the version
   is below `min`, a `below` floor fires when the major is below `below` (then `min` names the oldest
   supported line to move to). A version that is not version-shaped (a kind word) raises no caution.
6. Evidence strings are built from fixed templates (`"{manifest}: {name} {version}"`) and capped.
   Every project-derived string (dependency names, manifest paths, evidence) goes through the existing
   `printable()` (`lib/log.mjs`) before the CLI prints it, so a hostile name cannot carry terminal
   escape sequences (T20). `--json` output is `JSON.stringify`, which escapes control characters.
7. Library `url`s pushed with the index come only from fixed per-ecosystem templates
   (`https://www.npmjs.com/package/{name}`, `https://pypi.org/project/{name}/`,
   `https://crates.io/crates/{name}`, `https://pkg.go.dev/{module}`,
   `https://central.sonatype.com/artifact/{group}/{artifact}`, `https://www.nuget.org/packages/{id}`,
   `https://packagist.org/packages/{vendor}/{name}`, `https://rubygems.org/gems/{name}`,
   `https://pub.dev/packages/{name}`), each passed through the existing `cleanUrl` clamp; `null` for
   `spm`, `vcpkg` and `conan`. The URL in `Package.swift` is never used (it can carry a token).

### 5.3 `AGENT/lib/index/manifests.mjs` (new) — manifest readers

Every reader is a pure function `(text) → { deps: [{name, version, dev}], extra? }`. The caller first
`lstat`s the file and skips it above 512 KB, then reads it only through `readOwnFile(file, root)`
(`lib/safeFiles.mjs`: a link is followed only to a git-tracked regular file inside the project, so
links out of the project or to untracked files are never read). `readOwnFile` has no size cap of its
own, which is why the size check comes first. Versions go through the existing `depVersion` rule: a version-shaped value is
sent; anything that names a **location** becomes a kind word (`git`, `url`, `path`, `workspace`,
`property`). No reader executes anything, follows an include, or parses XML entities.

| File | What is read | Never read / never sent |
|---|---|---|
| `package.json` | `dependencies`, `devDependencies`, `peerDependencies` names + version (existing) | URL specs → `git`/`url`/`path` (existing rule) |
| `pyproject.toml` | `[project].dependencies` and `optional-dependencies` (PEP 508 strings: name + `==`/`>=` version), `[dependency-groups]`, `[tool.poetry.dependencies]`/`group.*.dependencies` — via the existing `toml.mjs` | `[tool.uv.sources]`, `[[tool.uv.index]]`, `[[tool.poetry.source]]`, any `url`/`git`/`path` value; a PEP 508 direct reference (`name @ https://…`) → kind word `url` |
| `requirements*.txt` (root and `requirements/`) | existing regex plus unpinned names | `-e`, `--index-url`, `--extra-index-url`, `git+…`, URLs, `-r` includes (not followed) |
| `composer.json` | `require`, `require-dev` | `repositories`, `config` (may hold auth), `extra` |
| `Gemfile` | `gem "name"[, "version"]` lines | `source` lines; `git:`/`github:`/`path:` options → kind word |
| `pubspec.yaml` | keys under `dependencies:`/`dev_dependencies:` at two-space indent; `flutter: sdk: flutter` recorded as dep `flutter` | `git:`/`url:`/`path:`/`hosted:` values → kind word |
| `*.csproj`, `*.fsproj`, `Directory.Packages.props` | `<PackageReference Include="X" Version="Y"/>`, `<PackageVersion …>`, `<Project Sdk="…">` (→ dep `sdk:Microsoft.NET.Sdk.Web` etc.), `<UseMaui>true</UseMaui>` | `<PackageSource>`, `nuget.config` (credentials live there — never opened) |
| `pom.xml` | `<parent>` and `<dependency>` blocks: `groupId`, `artifactId`, literal `version` (`${…}` → `property`) | `<repositories>`, `<distributionManagement>`, `<servers>` (`settings.xml` is never opened) |
| `build.gradle(.kts)`, `settings.gradle(.kts)`, `gradle/libs.versions.toml` | plugin ids (`id("x")`, `id 'x'`, `alias(libs.plugins.x)` resolved through the catalog), `"g:a:v"` coordinates in dependency blocks | `maven { url …; credentials … }` blocks, `gradle.properties` (never opened) |
| `Package.swift` | `.package(url: "…", from:/exact:/.upToNextMajor(from:) "x")` → identity = last URL segment without `.git`; version | **the URL itself** (it can carry a token) |
| `go.mod` | existing | — |
| `Cargo.toml` | existing (`rust.mjs`) | existing rules |
| `vcpkg.json` | `dependencies` (string or `{ name }`) | `registries`, `overlay-ports` |
| `conanfile.txt` | `[requires]` `name/version` | `[options]`, remotes |
| `CMakeLists.txt` | presence; `find_package(<Name>)` names (for `qt`) | everything else |

Pushed `name` per ecosystem: npm/pypi/cargo/gem/pub/composer as written (PyPI names normalised per
PEP 503); maven `groupId:artifactId`; Gradle plugins by plugin id with `source` kind `plugin`; NuGet
package id; SwiftPM identity (last URL segment); Go the **full module path** agent-side (today's
index pushes only the last path segment as `name` and the module in `url`; the dashboard matches Go
rows on `url`, §5.8).

**Regular expressions are linear**: no nested quantifiers, each applied per line or per bounded block
(a block is cut at 64 KB). The tests feed adversarial inputs and assert each reader finishes in under
200 ms on a 512 KB file.

### 5.4 Changes to the index

- `AGENT/lib/index/walk.mjs`: collect `manifests` (relative paths) the way it collects
  `cargoManifests` today: names in `MANIFEST_FILES` (`package.json`, `pyproject.toml`,
  `requirements.txt`, `setup.py`, `composer.json`, `Gemfile`, `pubspec.yaml`, `pom.xml`,
  `build.gradle`, `build.gradle.kts`, `settings.gradle`, `settings.gradle.kts`, `Package.swift`,
  `go.mod`, `CMakeLists.txt`, `meson.build`, `vcpkg.json`, `conanfile.txt`, `AndroidManifest.xml`,
  `angular.json`, `manage.py`, `artisan`, `global.json`, `Directory.Packages.props`), names matching
  `requirements*.txt`, `gradle/libs.versions.toml` (by relative path), and suffixes `.csproj`,
  `.fsproj`, `.sln`, `.slnx`; directories ending `.xcodeproj`/`.xcworkspace` are recorded as markers.
  Depth ≤ `MANIFEST_DEPTH` (4), total ≤ `MAX_STACK_MANIFESTS` (400) — a **separate** counter: Cargo
  keeps its own `MAX_MANIFESTS` at any depth, so a monorepo with hundreds of `package.json` files can
  never starve the Rust scan (review: the draft shared one counter). `IGNORE` gains build output only: `Pods`, `DerivedData`, `.dart_tool`,
  `.expo`, `.svelte-kit`, `.nuxt`, `.output`, `.angular`, `obj`, `.build`, `.kotlin`, `.cxx`,
  `cmake-build-debug`, `cmake-build-release`. `>>> WHY` comment: these are generated, can hold
  thousands of files, and would otherwise be indexed as features. `IGNORE` is also used by the
  directory tree and feature detection, so these names disappear from `dirTree`/`features` too — a
  real source folder named `obj` or `.output` would be hidden (listed in Critic notes; the walk test
  pins the new set).
- `AGENT/lib/index/tech.mjs`: `TECH`, `DEP_MAP`, `KNOWN_FRAMEWORK` are **derived from the registry**
  (`tech`, `deps.npm`); `detectTech(root, extra, manifests)` and `detectLibraries(root, cargoLibs,
  manifests)` delegate to `stacks.mjs`/`manifests.mjs`. The uncommitted working tree already moved
  `detectTech`/`detectLibraries` to `readOwnFile` (fact 6); this group keeps that and builds on it — it
  must start from the committed security round (§9 preconditions). `depVersion`, `cleanVer`, `CRATE_TECH`
  keep their exports (tests import them).
- `AGENT/lib/index/build.mjs`: passes `manifests` from the walk.
- `AGENT/lib/project.mjs`: `detectFramework(root)` becomes
  `frameworkOf(await detectStacks(root, { special: { frappe: isBenchOrApp } }))`. Same name, same
  values for every case the existing `cli.test.mjs` pins.

### 5.5 `phd skills` — `AGENT/lib/commands/skills.mjs` + `AGENT/lib/skillsCheck.mjs`

`lib/skillsCheck.mjs` (pure apart from the injected `fetch`):

```js
export { readVersionsFile, legacyDate } from "./skillFormat.mjs"   // R0 owns lib/skillFormat.mjs (§9): the catalogue test needs them before AG2 exists
      // readVersionsFile(text) → { checked, reviewDays, packages, runtimes, docs } | { error }
      // legacyDate(text): "Last refreshed/verified: YYYY-MM-DD" → date | null
export function catalogue(root, manifest)           // every bundled skill: { family, name, dir, checked, reviewDays, packages, owned, shadowedBy? }
export function staleness(entry, today)             // "fresh" | "stale" | "undated"
export async function online(entries, { fetch, now, concurrency = 6, timeoutMs = 8000 })
      // → per package: { recorded, latest, status: "current"|"behind"|"ahead"|"unknown", advisories?: n }
export const REGISTRIES                              // ecosystem → { host, url(name), pick(json|xml) }; fixed hosts:
      // registry.npmjs.org, pypi.org, crates.io, proxy.golang.org, repo1.maven.org, dl.google.com,
      // pub.dev, api.nuget.org, repo.packagist.org, rubygems.org
```

Online rules: HTTPS only; `redirect: "manual"` (a redirect → `unknown`); a generic `User-Agent:
the-phd-engineer-skills-check` (crates.io requires one; nothing identifying the person); response read
up to 2 MB; JSON/XML parsed defensively; only stable versions count as "latest" (pre-release tags
filtered). The npm advisory check posts `{ "<pkg>": ["<recorded version>"] }` for the **skill's own
recorded packages** to `registry.npmjs.org/-/npm/v1/security/advisories/bulk` — never the person's
project dependencies. Behind a proxy, Node's `fetch` honours `HTTPS_PROXY` only with
`NODE_USE_ENV_PROXY=1` (or `--use-env-proxy`), available from Node v22.21.0 and v24.0.0 (nodejs.org,
"Enterprise network configuration", checked 2026-12-14); Node 18/20 have no such switch. The command
says so when every request fails. NuGet "latest" is read from the flat container
(`api.nuget.org/v3-flatcontainer/{id}/index.json`): on 2026-12-14 it listed `Anthropic` 13.21.0 while
the registration index still topped at 13.20.0. The `docs:` URLs in `versions.md` are printed for the
reader and **never fetched** (only the fixed `REGISTRIES` hosts are contacted — no SSRF through a skill
file).

`lib/commands/skills.mjs` — subcommands of §2.2. Exit codes: `0` normally; with `--strict`, `1` when
anything is stale, behind or has advisories; `2` on a usage error. `--json` prints the result object.
`install`/`uninstall` call `install.mjs` (K0) and only touch folders named in the manifest's
`installOnRequest` families.

`AGENT/scripts/skills-check.mjs` — a thin entry for CI (`node scripts/skills-check.mjs [--online]
[--strict] [--format-only]`), no config, no sign-in needed. `--format-only` validates every authored
skill's structure (front matter, `versions.md` block, links between files) without looking at dates —
for pull requests.

`bin/cli.mjs`: one `case "skills"` line and a help block:

```text
  Stack skills
    phd skills [which|check|stacks]   what is bundled, what applies here, what is out of date (--online)
    phd skills install <name…>|--detected   make chosen stack skills trigger natively on this machine
```

`lib/commands/status.mjs` (`phd doctor`): one line from `catalogue()` + `staleness()` (offline only;
doctor never goes online): `✓ skills: 31 stack skills, all fresh` or `! skills: 6 stale —
phd skills check` (on 2026-12-14 the mirrored families would read `! skills: 41 mirrored skills stale,
19 undated`). A warning, never an exit-code change.

### 5.6 Hooks

**No hook change.** The stack section arrives through the existing SessionStart brief (ADR-012), which
the dashboard computes from the project's last index. `>>> WHY`: hooks are bounded to a few seconds and
must never block a prompt; detection and file I/O stay out of them. When the dashboard is unreachable,
the cloud-docs fallback text applies, and Claude still has the SKILL.md rule (§5.10) to run
`phd skills which`.

### 5.7 SOP seeds — `DASH/src/lib/stacks/sops.ts` (exact text)

Seeding stays as it is: **only an empty SOP is seeded, nothing is ever overwritten** (`sopSeed.ts`
RESTRICTION). A row's `sop` keys are expanded in order and de-duplicated; each step carries
`skillRef: "the-phd-engineer"` as today.

One **generic step for every new project**, inserted as step 2 (after "Load the-phd-engineer"):

> **Read the stack skill before you write code in a stack.** The brief's *Stack skills* section names
> them (`phd skills which` on a computer, `phd_stack_skill` in a cloud session). Each one has a dated
> `versions.md`: check the live registry and changelog before trusting a version or an API, and when a
> stack has no skill, follow the fallback protocol in the PhD Engineer skill (`references/stacks.md`).

Per key (each ≤ 600 chars, each names a check that passes or fails):

| Key | Steps |
|---|---|
| `rust` | the two existing steps, moved unchanged from `sopSeed.ts` |
| `frappe` | 1. **Frappe: change your app, never the framework.** Code goes only in the project's own app (`apps/<app>`); `frappe`, `erpnext`, `hrms` and every app under github.com/frappe are read-only. Customise through hooks (`doc_events`, `override_doctype_class`), Custom Fields and Property Setters exported as fixtures, and patches — never by editing a core file. 2. **Frappe: a schema change ships with its migration.** After changing a DocType or adding a patch, run `bench --site <site> migrate` on a development site and `bench --site <site> run-tests --app <app>`; paste both results into the card. `ignore_permissions=True` and `allow_guest=True` each need a comment saying why. |
| `nextjs` | 1. **Next.js: every Server Action and Route Handler is a public endpoint.** Authenticate, authorise and validate input inside each one; `proxy.ts` is never the only lock. Secrets stay in server-only modules, never in `NEXT_PUBLIC_*`. 2. **Next.js: stay on a patched release.** `npm ls next` shows a version at or above the patched release in the nextjs skill's `versions.md`, `npm audit --omit=dev` reports no high or critical advisory for `next`, `react` or `react-dom`, and `next build` passes before the card leaves *Working on it*. |
| `web` | **Web UI: no raw HTML from data.** `dangerouslySetInnerHTML`, `v-html`, `[innerHTML]`, `{@html}` and `innerHTML` only on sanitised content — say where it is sanitised. Type-check, lint and tests pass, and the change was checked at a phone width and with the keyboard alone. |
| `node` | **Node: validate at the edge, audit the tree.** Every HTTP input is validated against a schema before use, `npm audit --omit=dev` has no high or critical advisory, and no `child_process` call interpolates input into a shell string. |
| `electron` | 1. **Electron: the renderer is untrusted.** Every `BrowserWindow` keeps `contextIsolation: true`, `sandbox: true` and `nodeIntegration: false`; the preload exposes a minimal `contextBridge` API; every `ipcMain.handle` checks the sender and validates its arguments; navigation and `window.open` are refused except for an allowlist. 2. **Electron: ship supported, signed builds.** Electron is on a supported major (the latest three), the build is code-signed (and notarised on macOS), fuses are set (`RunAsNode` off, ASAR integrity on), and auto-updates are signed. |
| `react-native` | 1. **React Native: nothing secret ships in the app.** No API key or token in the JS bundle, `app.json`/`app.config.*` or `EXPO_PUBLIC_*`; the app calls your server, which holds them. Tokens on the device live in `expo-secure-store` / Keychain / Keystore, never AsyncStorage. 2. **React Native: run it on both platforms before Testing.** `npx expo-doctor` (or `npx react-native doctor`) is clean, type-check and tests pass, and the change ran on an iOS simulator and an Android emulator — say which in the card. |
| `python` | 1. **Python: the lockfile is the environment.** Dependencies change only through the project's tool (`uv add` / `uv lock`, or its existing equivalent) with the lockfile committed; `ruff check`, `ruff format --check`, the type checker and `pytest` pass — paste what you ran. 2. **Python: no unsafe defaults.** No `pickle`, `yaml.load` or `eval` on untrusted data, no `shell=True` with interpolated input, secrets from the environment or a secret manager, and `pip-audit` is clean for new dependencies. |
| `django` | **Django: migrations and deploy checks.** A model change ships with its migration (`manage.py makemigrations --check` is clean), `manage.py check --deploy` passes with production settings, and `DEBUG`, `SECRET_KEY` and `ALLOWED_HOSTS` come from the environment. |
| `fastapi` | **Python web API: every route declares its auth and its models.** Request and response bodies are validated models (Pydantic in FastAPI and Litestar; Pydantic or marshmallow in Flask), authentication is applied to the whole router or blueprint (a FastAPI dependency, a Litestar guard, a Flask `before_request`) rather than an `if` inside some handlers, and CORS lists exact origins. |
| `flutter` | **Flutter: the analyzer and tests are the first reviewers.** `dart format --output=none --set-exit-if-changed .`, `flutter analyze` and `flutter test` pass; no secret in assets or `--dart-define`; release builds use `--obfuscate --split-debug-info`. |
| `swift` | **Swift: strict concurrency stays on.** The build has no warnings in Swift 6 language mode, tests pass (`swift test` or the Xcode test plan), secrets live in the Keychain (never in `Info.plist` or the bundle), and any new privacy-sensitive API is declared in the privacy manifest. |
| `android` | **Android: lint, tests and a release build.** `./gradlew lint test` pass and the release variant builds with R8; every exported component is explicit; no secret in `BuildConfig` or resources; tokens live in the Android Keystore. |
| `java` | **Java/Spring: build from clean and keep Actuator closed.** `./mvnw verify` or `./gradlew build` passes; only `health`/`info` Actuator endpoints are public; no `@CrossOrigin("*")`; the dependency check the project uses is clean for new dependencies. |
| `dotnet` | **.NET: warnings are errors for new code.** `dotnet build -warnaserror` and `dotnet test` pass, nullable reference types stay enabled, `dotnet list package --vulnerable --include-transitive` is clean, and secrets come from user-secrets or a secret manager, never `appsettings.json`. |
| `cpp` | **C++: warnings, sanitizers, tidy.** The build is clean with `-Wall -Wextra -Werror` (or `/W4 /WX`), tests pass under AddressSanitizer and UndefinedBehaviorSanitizer, and `clang-tidy` is clean on changed files. A new raw `new`/`delete` needs a comment saying why RAII would not do. |
| `go` | **Go: the toolchain gates.** `gofmt -l .` prints nothing, `go vet ./...` and `go test -race ./...` pass, and `govulncheck ./...` reports no reachable vulnerability. |
| `php` | **PHP: types and static analysis.** New files declare `strict_types=1`, `composer audit` is clean, PHPStan (or Larastan) passes at the project's level, and Pest/PHPUnit pass. |
| `laravel` | **Laravel: mass assignment and raw SQL.** Models list `$fillable`, no `DB::raw`/`whereRaw` with user input, `{!! !!}` only on sanitised HTML, and a destructive migration's `php artisan migrate --pretend` output is in the card. |
| `rails` | **Rails: Brakeman and tests.** `bin/brakeman --no-pager` and `bundle exec bundler-audit` are clean, `bin/rails test` (or RSpec) passes, every controller uses strong parameters, and `config/master.key` is never committed. |

### 5.8 Dashboard detection from the index — `DASH/src/lib/stacks/index.ts` (pure)

```ts
export function stacksForProject(p: { framework: string | null; techStack: TechEntry[]; libraries: Library[] },
                                 frappeApps?: string[]): StackReport          // detected, skills, unsupported, unknownTech, cautions
export function recommendSkills(names: string[]): StackSkill[]                // the old API, now from the registry (stackSkills.ts re-exports it)
export function isStale(checked: string, reviewDays: number, today = new Date()): boolean
export function stackBrief(p, today): string                                  // the §5.9 text
```

Libraries are matched by ecosystem inferred from `source` (`package.json` → npm, `pyproject.toml` /
`requirements*.txt` → pypi, `Cargo.toml` → cargo, `go.mod` → go, `pom.xml` → maven, `*.gradle*` →
maven/gradlePlugin, `*.csproj` → nuget, `composer.json` → composer, `Gemfile` → gem, `pubspec.yaml`
→ pub, `Package.swift` → spm), tech by `tech.name`, and both by the token rule that already prevents
"erpnext" matching "next". Go rows match on the module path taken from the library `url`
(`https://pkg.go.dev/<module>`), because the pushed `name` is only the last path segment today.
`unknownTech` lists only `techStack` names with no registry row that match
`/^[A-Za-z0-9][A-Za-z0-9 .+#/-]{0,39}$/`, at most 8. It is shown on the Stack tab (React text) and
returned by `/api/stacks`; it is **never** put in the brief or in `phd_stack_skills` output (T3).

### 5.9 Brief — the new `## Stack skills` section (`agentBriefing.ts`, after the SOP and the cloud-docs Docs section, ≤ 800 chars)

```text
## Stack skills
- Next.js → nextjs (checked 2026-12-14) · react · typescript · ui-ux-pro-max
- Tailwind CSS → tailwindcss (checked 2026-12-14)
- Claude API → llm-api-integration · Claude Code's built-in /claude-api for model ids and SDK calls
No skill yet: Astro — follow the fallback protocol (PhD Engineer skill, references/stacks.md); nearest: html, css, javascript.
Caution: Next.js ^16.2.0 is declared; releases before 16.5.1 have published security advisories.
Read a skill before writing non-trivial code in its stack: in the PhD Engineer skill folder under stacks/<skill>/ (phd skills which prints the paths), or phd_stack_skill in a cloud session. A versions file past its review window is a lead, not a fact — check the registry and changelog first.
```

- Built only from registry labels, skill names, fixed templates and version-shaped values. "No skill
  yet" names only registry rows without skills (`unsupported`); pushed names (`unknownTech`) never
  appear (review change, T3). `phd_stack_skills` uses exactly the same fields.
- A stale skill shows `(checked 2026-09-01 — STALE)`.
- Omitted entirely when nothing is detected and `framework` is unset or `other`.
- Cut order when over budget: extra stack lines (keep the first 3), then "No skill yet", then the
  second caution. The last sentence is always kept.
- `sopHash` is **not** affected (the section is not SOP).

### 5.10 `AGENT/SKILL.md` — edits (by anchor, after cloud-docs G3 lands)

The front matter is **not** changed (fact 9).

1. In "## Companion skills — consult the stack expert", replace the paragraph starting "**68 of those
   skills ship INSIDE this package**" and the router table with:

```markdown
**These families ship INSIDE this package**, so the expertise is present on a machine that has never
installed them. Each router indexes its skills down to the individual topic file:

| If the work touches… | Open this router |
|---|---|
| A language, framework or platform — Next.js, React Native/Expo, Vue/Nuxt, Angular, Svelte, HTML, CSS, Tailwind, vanilla JS, Electron, Python, Django, FastAPI, Node back-ends, PHP/Laravel, Ruby/Rails, Flutter, Swift/iOS, Kotlin/Android, Java/Spring, C++, C#/.NET, Go, Rust, the Claude API | [`references/stack-skills.md`](references/stack-skills.md) |
| Frappe Framework, bench, ERPNext, Frappe HR, Frappe UI | [`references/frappe-skills.md`](references/frappe-skills.md) |
| Deeper Rust and Zig, TypeScript, the Node runtime, React, AI gateways | [`references/programming-skills.md`](references/programming-skills.md) |
| Cloud, Kubernetes, Terraform, CI/CD, IAM, SRE | [`references/devops-skills.md`](references/devops-skills.md) |
| A database — MariaDB/MySQL, PostgreSQL, MongoDB, Supabase, Chroma | [`references/database-skills.md`](references/database-skills.md) |
| Anything a person sees or touches (UI/UX Pro Max) | [`references/design-skills.md`](references/design-skills.md) |
```

2. Replace the bullet "**Frappe/ERPNext is deliberately not bundled** …" with: "**Frappe/ERPNext is
   bundled** (`frappe/`, six skills). The read-only rule for core apps above still applies."
3. Replace the bullet "If the same skill is **also installed on the machine** … prefer that copy" with:
   "For the mirrored families (devops, programming, databases) a same-name copy in
   `~/.claude/skills/<name>` may be newer — prefer it. For `stacks/` and `frappe/` this package is the
   source of truth; if both exist, compare the `checked:` dates in their `references/versions.md` and
   say which you used. `phd skills check` lists these shadows."
4. Add, directly after the router table:

```markdown
### Stacks: read the skill, then check it is current

- **Which skill.** In a linked project the session brief names them (*Stack skills*). Otherwise run
  `phd skills which`, or read `references/stack-skills.md`. In a cloud session use `phd_stack_skills`
  and `phd_stack_skill`.
- **Is it current?** Every stack skill has `references/versions.md` with the date its versions were
  checked. Past its review window, or when the project pins a different major, it is a lead, not a
  fact: check the registry and the official changelog before relying on a version, a default or an API
  shape (`phd skills check --online` does the registry part). When the skill and the live docs
  disagree, the live docs win — say so in the log.
- **No skill for this stack?** Follow the fallback protocol in [`references/stacks.md`](references/stacks.md).
  Never improvise "best practice" from memory for a framework you have no current source for.
- **The Claude API.** For architecture, keys and reliability read `llm-api-integration`; for model
  ids, parameters and SDK signatures use Claude Code's built-in `/claude-api` skill or the live
  Anthropic docs. Never write a model id from memory. Keys live on a server, in a secret manager —
  never in a client app, never in the repository, never in the chat.
```

### 5.11 CI — `ROOT/.github/workflows/skills-freshness.yml` (new)

The repository's `origin` is on github.com and it has no `.github/` folder yet (both checked read-only
on 2026-12-14), so AG2 **creates** this workflow — the draft's "only if the repository is on GitHub"
hedge is settled.

```yaml
name: skills-freshness
on:
  schedule:
    - cron: "17 6 * * 1"          # Mondays 06:17 UTC
  workflow_dispatch:
  pull_request:
    paths:
      - "the-phd-engineer/stacks/**"
      - "the-phd-engineer/frappe/**"
      - "the-phd-engineer/skills.manifest.json"
      - "the-phd-engineer/scripts/sync-skills.mjs"
      - "the-phd-engineer/scripts/skills-check.mjs"
permissions:
  contents: read
concurrency:
  group: skills-freshness-${{ github.ref }}
  cancel-in-progress: true
jobs:
  check:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    defaults:
      run:
        working-directory: the-phd-engineer
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1 (checked 2026-12-14)
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0 (checked 2026-12-14)
        with:
          node-version: 24
      - name: Routers and structure
        run: |
          node scripts/sync-skills.mjs --check
          node scripts/skills-check.mjs --format-only
      - name: Freshness against the registries (weekly)
        if: github.event_name != 'pull_request'
        run: node scripts/skills-check.mjs --online --strict
```

No secrets, no write permission, no `${{ github.event.* }}` inside `run:`; a failing weekly run is the
notification. The SHAs were resolved with `git ls-remote` on 2026-12-14 (lightweight tags → commit
SHAs) and match deploy.md §4.5. GitHub disables scheduled workflows in a **public** repository after
60 days without repository activity (GitHub Actions docs, verify at build); `workflow_dispatch` is
kept so a person can re-run it, and `phd skills check` on a computer is the fallback when the weekly
run has been switched off.

---
## 6. Skill files

### 6.1 Layout and ownership

```text
AGENT/
  skills.manifest.json            ← which families this package OWNS (K0; deploy.md §6.2 shape)
  stacks/                         ← NEW owned family: 25 skills + registry.json + README.md
    registry.json                 ← the stack registry (§3.1)
    README.md
    <skill>/.authored             ← empty marker: written in this repo, never mirrored over
    <skill>/SKILL.md
    <skill>/references/*.md       ← including versions.md
  frappe/                         ← NEW owned family: 6 skills + README.md (replaces the disabled mirror)
  programming/                    ← mirrored family; loses nextjs (transferred to stacks/)
  devops/ databases/              ← mirrored, unchanged
  design/                         ← vendored (A2), unchanged
  references/
    stack-skills.md               ← generated router (stacks family + the stack table)
    frappe-skills.md              ← generated router
    programming-skills.md         ← regenerated without nextjs, with a cross-link
    stacks.md                     ← hand-written: freshness rule + fallback protocol
    stack-skill-template.md       ← hand-written: the skeleton for a new stack skill
```

Naming rules (tested): an owned skill name matches `^[a-z][a-z0-9-]{1,63}$`, must not end in
`-devops`, `-rust-lang` or `-zig-lang`, must not be in any enabled mirrored family's whitelist, must
not contain the reserved words `anthropic` or `claude` (Agent Skills rule for the `name` field,
platform.claude.com skill best practices, checked 2026-12-14), and must not equal a Claude Code
built-in skill name. Both rules rule out `claude-api` and `claude-api-integration` — hence
`llm-api-integration`.

### 6.2 The sync can no longer wipe them (K0 = deploy.md §6.2, plus amendments)

K0 implements deploy.md §6.2 items 1–7 (manifest, `.authored`, `lib/skillsManifest.mjs`, per-child
pruning with `.mirrored.json`, collision stop, skipping our own `.phd-bundled` copies, owned routers
always regenerated, `--check`, derived `BUNDLED_SKILLS`, naming rule) **with these amendments**:

| # | Amendment | Why |
|---|---|---|
| a | **`transferred` names.** A name in `manifest.transferred` is never mirrored, even if a future whitelist adds it back. If `<from>/<name>` still exists in the package and is listed in `.mirrored.json`, it is pruned. A same-name skill in `~/.claude/skills` does **not** trigger the collision stop: it is skipped with `skipped (transferred to stacks/): nextjs`. | Refreshing `nextjs` means taking it over; the author's machine still has `~/.claude/skills/nextjs`. Deploy's rule "exit 2 on a name collision" would otherwise stop every sync on that machine. |
| b | **Remove the disabled mirrored `frappe` family** from `FAMILIES`, and test that no `FAMILIES[].dir` equals an owned family's `dir`. | `frappe/` is now owned. Re-enabling the old entry would `rmSync` it. |
| c | **`--from-package`** regenerates the mirrored routers from the bundled folders (no mirroring). **`--family <id>`** limits a run to one family. **`--root <dir>` / `--source <dir>`** (tests only) replace the package root and `~/.claude/skills`. | The build container has no `~/.claude/skills`; `programming-skills.md` must still be regenerated after `programming/nextjs` leaves. Tests must never touch the real home folder. |
| d | **Owned-family router headers and footers.** The renderer takes a per-family `header(root)` hook. For `stacks` it renders "Which skill for which stack" from `stacks/registry.json` (id → label → skills → nearest). Groups come from `registry.skills[name].group` instead of regexes. For **every owned family** (stacks, frappe, and deploy's platform/ops) the renderer drops today's hard-coded "If a skill of the same name is also installed on the machine … prefer that copy" paragraph and the "from `~/.claude/skills`" footer, and writes instead: "This package is the source of truth for these skills. If a same-name copy exists in `~/.claude/skills`, compare the `checked:` dates in both `references/versions.md` files and say which you used." and "_Generated by `scripts/sync-skills.mjs` from this package's `<family>/` folder._" (review: `sync-skills.mjs` lines 295–305 hard-code the mirrored wording for all families). | One source for the stack table; adding a stack needs no edit here. The router must not contradict the SKILL.md rule (§5.10 item 3). |
| e | **Programming `lead` cross-link.** The mirrored `programming` lead text gains: "More stacks — Python, Django, FastAPI, Frappe, mobile, JVM, .NET, C++, Go, PHP, Ruby, Electron, web platform and the Claude API — are in [`stack-skills.md`](stack-skills.md) and [`frappe-skills.md`](frappe-skills.md)." The programming whitelist loses `"nextjs"`. | Routers point at each other. |
| f | **The test for skill sync is a new file**, `test/sync-skills.test.mjs`. `test/sync.test.mjs` covers *transcript* sync and is not touched. | deploy G8 lists `test/sync.test.mjs`; that file is about session upload. |
| g | **The installed copy loses transferred skills.** `installSkill` (`lib/install.mjs`) copies the package over `~/.claude/skills/the-phd-engineer` and never deletes anything, so after an upgrade the old `programming/nextjs` would stay in the installed copy next to `stacks/nextjs`. After copying, `installSkill` removes `<dest>/<from>/<name>` for every `manifest.transferred` entry (path built from manifest values that pass the naming rule; `rmSync` only inside `<dest>`, never following a link). Tested in `test/setup.test.mjs` (edit) with a temp `HOME`. (Added in review.) | `catalogue()` and `phd skills which` read the installed copy; a leftover stale `nextjs` would be listed twice and could be read first. |

### 6.3 The skeleton every authored stack skill follows

Same shape and depth as `programming/nextjs` and `programming/react` (SKILL.md of 150–250 lines;
references of 80–250 lines each; every reference starts with `# Title`, a one-line blurb of ≥ 25
characters the router quotes, and ends with **Sources** — official URLs).

```markdown
---
name: <folder name>
description: >-
  <200–1,024 chars, third person ("Covers…", "Use when…"), no XML tags or angle brackets: WHAT it
  covers with the trigger words (framework names, file names, commands, error phrases), WHEN to use
  it ("whenever the project has X / the user mentions Y — even if they don't say best practice"), and
  WHY it beats memory (what changed recently).>
---

# <Stack> — <one-line promise>

> **Versions checked <date>.** APIs and defaults in this stack move. Before you rely on a version, a
> default or an API shape from this skill, open [`references/versions.md`](references/versions.md). If
> it is more than <review-days> days old, or the project pins another major, check the live registry and
> the official changelog first (`phd skills check --online` does the registry part). When this skill
> and the live docs disagree, the live docs win — say so in the log.

<Scope: what it covers, what it does not, which sibling skill takes over.>

## The mental models that prevent the expensive bugs      (4–7 numbered models)
## The rules that matter most                            (8–12 numbered, each with the why)
## Workflow: <the most common change in this stack>       (numbered, ends with "Verify": the commands)
## Security checklist                                     (checkboxes; the stack's top risks)
## Testing                                                (the house test stack for this ecosystem)
## Reference files                                        (one line per file: what it answers)
## Scope note                                             (what is deliberately out, where to go instead)
```

`references/versions.md` follows §3.3. Each skill folder holds an empty `.authored` file.

**Precedence line in every UI skill** (html, css, tailwindcss, javascript, vue-nuxt, angular,
svelte-sveltekit, react-native-expo, flutter-dart, swift-ios, kotlin-android, electron, frappe-ui-frontend):
"Visual design decisions: consult `ui-ux-pro-max`. The project's own design system, house components
and tokens win over both."

### 6.4 The catalogue (deliverable a) — 31 skills

Review windows: 30 days for `nextjs` and `llm-api-integration` (security- and release-heavy); 90
days for `html` and `css` (standards move slowly; Baseline is the live check); 45 days for every other.
Every version below is **checked 2026-12-14** on the named registry unless marked otherwise.

#### Frappe family — `AGENT/frappe/` (router `references/frappe-skills.md`)

Frappe context for all six (`versions.md` shared values): Frappe Framework / ERPNext / Frappe HR **v16**
(GA 2026-01-12; latest point release announced v16.60 on 2026-11-18 — **web 2026-12-14**, verify the
exact tag at build), `frappe-bench` **5.31.1** (PyPI), `frappe-ui` **1.3.0** (npm). Supported Python,
Node and MariaDB for v16: **verify at build** from the v16 release notes.

**1. `frappe/frappe-framework/`** — group "Build"

```yaml
name: frappe-framework
description: >-
  Build and change Frappe Framework apps the framework's way: DocTypes and their Python controllers
  (validate, before_save, on_submit, on_cancel, on_trash), child tables, naming, frappe.get_doc,
  frappe.db and the query builder (frappe.qb), @frappe.whitelist methods, hooks.py (doc_events,
  scheduler_events, override_doctype_class, fixtures, website routes), background jobs
  (frappe.enqueue), realtime, caching, translations and patches. Use whenever the code is a Frappe
  app (hooks.py + modules.txt, or an app under a bench's apps/) or the user mentions Frappe, a
  DocType, Desk, bench, a whitelisted method, doc_events or a patch — even for a small change. Read it
  before writing Frappe code: the framework has a primitive for almost everything, and a hand-rolled
  version breaks on the next migrate or upgrade.
```

- Sections: freshness block · Mental models (bench → sites → apps; a DocType is schema + controller +
  permissions + UI; submitted documents are immutable; core apps are read-only) · Rules (12) ·
  Workflow: add a DocType, a field, a controller hook, a patch · Where code goes in an app · Security
  checklist (→ frappe-permissions-security) · Testing (→ frappe-testing-ci) · Reference files · Scope.
- References: `doctypes-and-controllers.md`, `hooks-and-events.md`, `orm-and-query-builder.md`,
  `whitelisted-api-and-rest.md`, `background-jobs-and-scheduler.md`,
  `patches-fixtures-and-migrate.md`, `caching-realtime-and-performance.md`, `versions.md`.

**2. `frappe/frappe-bench-ops/`** — group "Operate"

```yaml
name: frappe-bench-ops
description: >-
  Run and operate Frappe benches safely: bench init, get-app, new-site, install-app, migrate, build,
  clear-cache, backup, restore and update; multi-site benches; site_config.json and
  common_site_config.json (encryption_key and database credentials are never committed); production
  setup (supervisor or systemd, nginx, Redis, workers, scheduler); frappe_docker and Frappe Cloud; and
  major-version upgrades (v15 to v16). Use when the user runs or asks about a bench command, a site, a
  deploy, an upgrade, a failed migrate or build, or backups and restores of a Frappe or ERPNext
  system. Destructive commands (restore, reinstall, drop-site, update on production) stay the
  person's call; this skill says how to prepare and verify them.
```

- Sections: freshness · Mental models (bench = supervisor of processes; sites share code, not data) ·
  Rules · Workflow: a safe `bench update` / major upgrade · Production checklist · Secrets in site
  config · Reference files.
- References: `bench-cli.md`, `sites-and-config.md`, `production-setup.md`,
  `docker-and-frappe-cloud.md`, `backups-and-restore.md`, `upgrading-major-versions.md`,
  `troubleshooting-migrate-and-build.md`, `versions.md`.

**3. `frappe/frappe-permissions-security/`** — group "Secure"

```yaml
name: frappe-permissions-security
description: >-
  Get Frappe permissions and security right: roles and DocPerm (read, write, create, submit, cancel,
  amend, permlevels), User Permissions, has_permission and permission_query_conditions hooks,
  sharing, the dangers of ignore_permissions=True and allow_guest=True, authorising whitelisted
  methods, frappe.db.sql parameter binding versus the query builder, XSS in Jinja, print formats and
  web pages, CSRF, API keys and OAuth, rate limits, private versus public files, and Server Script
  limits. Use whenever a change affects who can see or do something in Frappe or ERPNext, adds a
  whitelisted method, a portal page, a report with raw SQL or a file upload, or when reviewing Frappe
  code for security.
```

- Sections: freshness · The permission model in one page · Rules · Review checklist (checkboxes) ·
  Reference files.
- References: `roles-docperm-and-permlevels.md`, `row-level-user-permissions.md`,
  `whitelisted-methods-and-guests.md`, `sql-injection-and-query-builder.md`,
  `xss-jinja-and-print-formats.md`, `files-uploads-and-private-files.md`, `api-auth-keys-oauth.md`,
  `versions.md`.

**4. `frappe/frappe-ui-frontend/`** — group "Front-end"

```yaml
name: frappe-ui-frontend
description: >-
  Build Frappe user interfaces: Desk form, list and report customisation with client scripts
  (frappe.ui.form.on, frm.set_query, frm.add_custom_button, frappe.call, dialogs), list view settings
  and workspaces; portal pages (www/, web pages, web forms, Jinja templates); print format layouts;
  and modern single-page front-ends inside an app with Frappe UI, the Vue 3 and Tailwind component
  library (createResource, createListResource, a Vite build into the app's public folder, realtime,
  session and CSRF handling). Use when the user mentions a client script, a form view, Desk, a portal,
  a web form, a print format, frappe-ui or a Vue front-end for a Frappe app.
```

- Sections: freshness · Which UI surface for which job (table) · Rules · Workflow: a client script;
  a Frappe UI page · Precedence line (ui-ux-pro-max; Frappe's conventions win) · Reference files.
- References: `desk-client-scripts.md`, `list-report-and-workspace.md`,
  `portals-www-and-web-forms.md`, `frappe-ui-vue-spa.md`, `print-formats.md`, `versions.md`.

**5. `frappe/erpnext-customisation/`** — group "ERPNext"

```yaml
name: erpnext-customisation
description: >-
  Customise ERPNext and Frappe HR without forking them: a custom app with fixtures (Custom Field,
  Property Setter, Client and Server Script, Workflow, Print Format), doc_events and
  override_doctype_class on ERPNext DocTypes, Script and Query Reports, dashboards and number cards,
  workflows and notifications, and the invariants you must not break — ledger entries come from
  submitted documents, never direct writes; naming series, fiscal years and company defaults;
  currencies and taxes. Use when the project extends ERPNext or Frappe HR, the user names a module
  (Accounts, Stock, Selling, Buying, Manufacturing, Projects, HR, Payroll), or a change would touch an
  ERPNext DocType. ERPNext, HRMS and every app under github.com/frappe are read-only.
```

- Sections: freshness · Customise, never fork (decision table: fixture vs hook vs override vs
  patch) · The accounting and stock invariants · Rules · Workflow: add a field + a validation to Sales
  Invoice from your app · Reference files.
- References: `customise-without-forking.md`, `fixtures-custom-fields-property-setters.md`,
  `reports-and-dashboards.md`, `workflows-and-notifications.md`,
  `accounting-and-stock-invariants.md`, `hrms-and-payroll.md`, `versions.md`.

**6. `frappe/frappe-testing-ci/`** — group "Test"

```yaml
name: frappe-testing-ci
description: >-
  Test Frappe apps and run them in CI: the framework's integration and unit test case classes, test
  records and fixtures, bench run-tests (--app, --module, --doctype, --test), bench
  run-parallel-tests, coverage, UI tests, linting (ruff, semgrep with the Frappe rules, pre-commit,
  eslint and prettier for JS), and GitHub Actions jobs with MariaDB and Redis service containers that
  create a site and run the suite. Use when writing or fixing tests for a Frappe or ERPNext app,
  setting up CI for one, or when a test passes locally and fails in CI.
```

- Sections: freshness · What to test where · Rules · Workflow: a new test for a controller · CI
  recipe (pinned action SHAs, `persist-credentials: false`, `permissions: contents: read`) · Reference
  files. The exact v16 test base-class names are **verify at build**.
- References: `unit-and-integration-tests.md`, `test-data-and-fixtures.md`,
  `running-tests-and-coverage.md`, `ci-github-actions.md`, `linting-and-semgrep.md`, `versions.md`.

`AGENT/frappe/README.md`: the family, the read-only core-apps rule, how the bench facet maps to these
skills, "do not mirror `frappe-*` skills from `~/.claude/skills` into this folder".

#### Stacks family — `AGENT/stacks/` (router `references/stack-skills.md`)

**7. `stacks/nextjs/`** (transferred from `programming/nextjs`; refresh) — group "Web frameworks"

```yaml
name: nextjs
description: >-
  Use this when building, reviewing, upgrading or securing a Next.js application: the App Router
  (app/, React Server Components, 'use client' and 'use server', layouts, route handlers, Server
  Actions), Cache Components ('use cache', cacheLife, cacheTag, updateTag, revalidateTag), proxy.ts
  (Next 16's renamed middleware), next/image, next/font, metadata and sitemaps, next.config and
  Turbopack, and the Pages Router for maintenance and migration. Trigger whenever the user mentions
  Next.js, app/ or pages/, Server or Client Components, caching or revalidation, Server Actions, proxy
  or middleware, a Next.js CVE, GHSA or npm audit finding, or upgrading Next. Prefer it over memory:
  the caching model, the proxy rename and a run of 2026 security advisories changed what "correct" and
  "patched" mean; versions.md lists the patched releases.
```

- Keep and refresh: `app-router-and-routing.md`, `rendering-data-and-caching.md`,
  `optimization-metadata-and-seo.md`, `config-turbopack-and-security.md` (CSP nonce **in `proxy.ts`**,
  not middleware), `pages-router-and-migration.md`.
- New: `proxy-and-request-boundary.md` (what `proxy.ts` runs on, the matcher, why it is never the only
  authorisation — the 2025 `x-middleware-subrequest` bypass and GHSA-6gpp-xcg3-4w24 in 2026 as the
  reasons), `server-actions-security.md` (actions are public POST endpoints; auth + authz + validation
  inside each; `serverActions.allowedOrigins` and `bodySizeLimit`; GHSA-m99w-x7hq-7vfj,
  GHSA-p3m5-59mp-jv5r, GHSA-89xv-2m56-2m9x, GHSA-955p-x3mx-jcvp), `security-advisories.md` (the table
  below, how to check `npm ls next` / `npm audit` / the vercel/next.js advisory page, and the backport
  line), `upgrading-to-16.md` (`npx @next/codemod upgrade`, async request APIs, middleware → proxy,
  `next lint` removal, Turbopack by default, the `revalidateTag` profile argument — **verify each at
  build** against the 16 upgrade guide), `versions.md`.
- SKILL.md changes: add mental model 7 "proxy.ts is a router, not a lock"; add rule "stay on a patched
  release"; replace every "middleware" with `proxy.ts` where it means the Next 16 file.
- `versions.md` (checked 2026-12-14, npm): `next` 16.5.1 (dist-tags: `backport` 15.5.29, `rc`
  16.5.0-rc.6, `canary` 16.6.0-canary.18), `eslint-config-next` 16.5.1, `@next/codemod` 16.5.1,
  `react`/`react-dom`/`react-server-dom-webpack` 19.3.1. npm's advisory endpoint reports **no
  advisory for next 16.5.1 or 15.5.29** and none for react 19.3.1.

Advisories that hit `next` 16.2.x (npm bulk advisory endpoint, checked 2026-12-14, querying 16.2.10):

| Advisory | Severity | Affected | What |
|---|---|---|---|
| GHSA-6gpp-xcg3-4w24 | high | ≥16.0.0 <16.2.11 | Middleware / Proxy bypass in App Router apps using Turbopack and a single locale (CWE-285) |
| GHSA-m99w-x7hq-7vfj | high | ≥16.0.0 <16.2.11 | Denial of service in the App Router through Server Actions (CWE-834) |
| GHSA-89xv-2m56-2m9x | high | ≥16.0.0 <16.2.11 | **SSRF in Server Actions on custom servers** (CWE-918) — "the SSRF one" A3 names |
| GHSA-p9j2-gv94-2wf4 | high | ≥16.0.0 <16.2.11 | SSRF in rewrites via an attacker-controlled destination hostname (CWE-918) |
| GHSA-cjq9-62q9-8jv4 | high | ≥16.0.0 <16.3.8 | SSRF in Image Optimization (CWE-918) |
| GHSA-68g3-v927-f742, GHSA-4633-3j49-mh5q | moderate | <16.2.11 | cache confusion of response bodies |
| GHSA-4c39-4ccg-62r3 | moderate | <16.2.11 | unbounded Server Action payload on Edge |
| GHSA-q8wf-6r8g-63ch | moderate | <16.2.11 | Image Optimization DoS with SVGs |
| GHSA-955p-x3mx-jcvp | moderate | <16.2.11 | unauthenticated disclosure of internal Server Function endpoints |
| GHSA-p293-qw3h-jr36 | **critical** | <16.3.3 | unauthenticated RCE on Windows-hosted servers |
| GHSA-2xp9-vwfh-vxw4 | **critical** | <16.3.3 | unauthenticated RCE in Image Optimization with AVIF |
| GHSA-vcvr-r3jv-pc5j | **critical** | ≥16.2.0 <16.3.6 | RCE in `next/og` ImageResponse |
| GHSA-f87g-xv8r-7p7x, GHSA-mcj8-r9mp-w47p, GHSA-4jqv-mc3x-m676 | moderate | <16.3.8 | metadata-route disclosure; SSG/ISR cache poisoning |
| GHSA-39w2-rjm5-chcv | low | <16.3.8 | dev server MCP endpoint disclosure |
| GHSA-p3m5-59mp-jv5r | high | ≤16.4.0 | Server Actions DoS |
| GHSA-2464-fhr4-w9xw | **critical** | ≤16.4.0 | unauthenticated RCE in Image Optimization with SVG |
| GHSA-673q-mjm6-r5xr | **critical** | ≤16.4.0 | unauthenticated RCE in `use cache` functions returning typed arrays |
| GHSA-vc7v-qv4w-wrv8, GHSA-7qx7-33qx-rqx2, GHSA-f3mh-rxg3-f5g2, GHSA-pc58-hwjq-p385, GHSA-rhh4-g77r-r9qj | moderate | ≤16.4.4 | `use cache` leaks, SVG rejection bypass, HttpOnly cookie exposure on Edge, response injection, binary-argument cache poisoning |

Conclusion recorded in the skill and in the registry floor: **16.x → 16.5.1 or later; 15.x → 15.5.29
or later.**

**8. `stacks/react-native-expo/`** — group "Mobile"

```yaml
name: react-native-expo
description: >-
  Build, debug and ship React Native apps, Expo first: Expo SDK projects (expo-router, EAS Build,
  Submit and Update, config plugins, prebuild and Continuous Native Generation, development builds),
  the New Architecture (Fabric, TurboModules, bridgeless, Hermes), native modules with the Expo
  Modules API, lists and performance (FlashList, Reanimated, avoiding re-renders), navigation, state,
  offline storage, push notifications, deep links and secure storage. Use whenever the project has
  react-native or expo in package.json, or the user mentions an iOS or Android app in React Native,
  Expo Go, EAS, Metro, a native module or an app-store release. Secrets never ship in the bundle: the
  app calls a server that holds them.
```

- References: `project-setup-and-expo.md`, `routing-and-navigation.md`,
  `native-modules-and-new-architecture.md`, `performance-lists-and-animation.md`,
  `data-storage-and-offline.md`, `security-and-secrets.md`, `testing-and-debugging.md`,
  `release-eas-and-stores.md`, `versions.md`.
- `versions.md`: `expo` 58.1.3, `expo-router` 58.1.0, `expo-secure-store` 58.0.4, `react-native`
  0.89.0 (use the version the SDK pins: `npx expo install --check`), `react-native-reanimated` 4.8.1,
  `@shopify/flash-list` 2.3.3, `@testing-library/react-native` 14.1.1, `react` 19.3.1. Xcode / Android
  SDK minimums: **verify at build**.

**9. `stacks/vue-nuxt/`** — group "Web frameworks"

```yaml
name: vue-nuxt
description: >-
  Write idiomatic Vue 3 and Nuxt: the Composition API and script setup, reactivity (ref, reactive,
  computed, watch, watchEffect, shallowRef), props, emits, defineModel and slots, composables, Pinia,
  Vue Router, and Nuxt 4 — the app/ directory, auto-imports, useFetch, useAsyncData and $fetch,
  rendering modes and routeRules (SSR, SSG, ISR, SPA), server routes and middleware on Nitro,
  runtimeConfig (private versus public), modules and layers. Use whenever the project depends on vue
  or nuxt, or the user mentions Vue, Nuxt, a .vue file, Pinia, Vue Router, Nitro or a hydration
  mismatch. Covers security (v-html, state leaking between users in SSR, secrets in public
  runtimeConfig) and testing with Vitest, Vue Test Utils and Playwright.
```

- References: `composition-and-reactivity.md`, `components-and-composables.md`,
  `state-pinia-and-router.md`, `nuxt-structure-and-config.md`, `nuxt-data-fetching-and-rendering.md`,
  `nuxt-server-nitro.md`, `security.md`, `testing.md`, `versions.md`.
- `versions.md`: `vue` 3.5.47, `nuxt` 4.7.1, `@nuxt/kit` 4.7.1, `pinia` 4.1.0, `vue-router` 5.7.1,
  `vite` 8.4.3, `vitest` 5.1.2.

**10. `stacks/angular/`** — group "Web frameworks"

```yaml
name: angular
description: >-
  Build modern Angular: standalone components, signals (signal, computed, effect, linkedSignal,
  resource and httpResource), the built-in control flow (@if, @for, @switch, @defer), zoneless change
  detection, inject()-based dependency injection, the router (lazy routes, guards, resolvers), typed
  reactive forms and signal forms, HttpClient with interceptors, SSR with hydration and incremental
  hydration, the esbuild application builder, and upgrades with ng update. Use whenever the project
  has @angular/core or angular.json, or the user mentions Angular, a component, service, directive or
  pipe, RxJS in Angular, an NgModule migration or an Angular upgrade. Covers security (DomSanitizer and
  the bypassSecurityTrust functions, XSRF) and testing.
```

- References: `components-signals-and-change-detection.md`, `templates-and-control-flow.md`,
  `di-and-services.md`, `routing-and-ssr.md`, `forms-and-http.md`, `rxjs-interop.md`, `security.md`,
  `testing-and-tooling.md`, `upgrading.md`, `versions.md`.
- `versions.md`: `@angular/core` 22.3.3, `@angular/cli` 22.3.1, `@angular/build` 22.3.1,
  `@angular/ssr` 22.3.1, peers `rxjs ^6.5.3 || ^7.4.0`, `zone.js ~0.15 || ~0.16` (optional when
  zoneless); default test runner of v22: **verify at build**.

**11. `stacks/svelte-sveltekit/`** — group "Web frameworks"

```yaml
name: svelte-sveltekit
description: >-
  Write Svelte 5 and SvelteKit the current way: runes ($state, $derived, $effect, $props, $bindable),
  snippets and {@render}, event attributes, migrating from Svelte 4 stores and on: directives;
  SvelteKit routing (+page, +layout, +server, groups, params), load functions (universal versus
  server), form actions and progressive enhancement, hooks.server.ts (handle, handleFetch,
  handleError), adapters, prerendering and the $env modules. Use whenever the project depends on
  svelte or @sveltejs/kit, or the user mentions Svelte, SvelteKit, runes, a .svelte file, a load
  function or a form action. Covers security ({@html}, CSRF origin checks, private env leaks) and
  testing.
```

- References: `runes-and-reactivity.md`, `components-snippets-and-events.md`,
  `sveltekit-routing-and-load.md`, `form-actions-and-hooks.md`, `adapters-and-deploy.md`,
  `migrating-from-svelte-4.md`, `security.md`, `testing.md`, `versions.md`.
- `versions.md`: `svelte` 5.61.0, `@sveltejs/kit` **3.5.3** (a new major since most training data —
  the skill must read its migration guide at build), `@sveltejs/adapter-node` 6.0.7, `vite` 8.4.3.

**12. `stacks/html/`** — group "Web platform"

```yaml
name: html
description: >-
  Write correct, accessible, fast HTML: semantic elements and landmarks, heading order, forms that
  work (label, autocomplete, inputmode, the Constraint Validation API, error messages), native
  interactive elements (button versus link, dialog, the popover attribute, details), images and media
  (srcset and sizes, loading, fetchpriority, alt text), the document head (meta, Open Graph,
  canonical, preload, preconnect, modulepreload), and WCAG 2.2 AA with ARIA only where native HTML
  cannot express it. Use whenever writing or reviewing markup — plain HTML, JSX, Vue, Svelte or Angular
  templates, Jinja, Blade, ERB, emails — or when the user mentions accessibility, screen readers,
  forms, SEO tags or HTML validation.
```

- References: `semantics-and-landmarks.md`, `forms-and-validation.md`, `accessibility-wcag-22.md`,
  `native-dialog-popover-details.md`, `images-media-and-performance.md`, `head-meta-and-seo.md`,
  `security-in-markup.md`, `versions.md`.
- `versions.md` (review 90 days): WCAG 2.2 (W3C Recommendation; WCAG 3 status **verify at build**),
  `web-features` 3.50.0 (Baseline data), `axe-core` 4.14.1, `@axe-core/playwright` 4.14.1,
  `htmlhint` 1.9.2.

**13. `stacks/css/`** — group "Web platform"

```yaml
name: css
description: >-
  Write modern, maintainable CSS: the cascade and @layer, specificity control, :is, :where and :has,
  native nesting, @scope, custom properties and design tokens, Grid (with subgrid) and Flexbox,
  container queries and units, logical properties, fluid type with clamp(), colour (oklch, color-mix,
  light-dark), view transitions, scroll-driven animations, anchor positioning, reduced motion and
  colour-scheme preferences, and performance (content-visibility, contain, avoiding layout thrash).
  Use whenever writing or reviewing CSS, SCSS, CSS Modules or component styles, fixing a layout bug,
  theming, dark mode or responsive behaviour. Check a newer feature's Baseline status before using it.
```

- References: `cascade-layers-and-architecture.md`, `selectors-nesting-and-scope.md`,
  `layout-grid-flex-container-queries.md`, `color-theming-and-tokens.md`,
  `typography-and-fluid-sizing.md`, `motion-view-transitions-scroll.md`, `performance.md`,
  `baseline-and-browser-support.md`, `versions.md`.
- `versions.md` (review 90 days): `web-features` 3.50.0, `browserslist` 4.29.6, `lightningcss` 1.33.0,
  `postcss` 8.5.35, `stylelint` 18.2.0.

**14. `stacks/tailwindcss/`** — group "Web platform"

```yaml
name: tailwindcss
description: >-
  Use Tailwind CSS v4 correctly: CSS-first configuration (@import "tailwindcss", @theme, @utility,
  @variant, @custom-variant, @source, @plugin), the Vite plugin and @tailwindcss/postcss, theme
  variables as CSS custom properties, dark mode with a custom variant, container queries, arbitrary
  values without abuse, class composition (clsx with tailwind-merge, cva), class sorting, and
  upgrading from v3 (npx @tailwindcss/upgrade, tailwind.config.js to CSS, renamed utilities). Use
  whenever the project depends on tailwindcss or the user mentions Tailwind, utility classes, @apply,
  tailwind.config, shadcn/ui styling or a v3 to v4 upgrade.
```

- References: `setup-and-config-v4.md`, `theme-and-design-tokens.md`,
  `custom-utilities-and-variants.md`, `component-patterns.md`, `upgrading-from-v3.md`, `versions.md`.
- `versions.md`: `tailwindcss` 4.3.5, `@tailwindcss/vite` 4.3.5, `@tailwindcss/postcss` 4.3.5,
  `@tailwindcss/upgrade` 4.3.5, `prettier-plugin-tailwindcss` 0.8.1, `tailwind-merge` 3.7.3.

**15. `stacks/javascript/`** — group "Web platform"

```yaml
name: javascript
description: >-
  Write modern vanilla JavaScript without a framework: ES modules and import maps, async and await,
  fetch with AbortController and streams, the DOM and event delegation, forms and FormData, Web
  Components (custom elements, shadow DOM, templates), storage (localStorage, IndexedDB), Intl,
  structuredClone, workers and service workers (PWA caching), and recent ECMAScript features. Use
  whenever the code is plain JS and HTML (no React, Vue, Angular or Svelte), a script tag, a small
  widget or a browser extension, or the user says vanilla JS. Covers security (innerHTML and XSS,
  Trusted Types, CSP, postMessage origin checks, prototype pollution) and testing with node:test,
  Vitest and Playwright.
```

- References: `language-modern-ecmascript.md`, `dom-events-and-forms.md`,
  `async-fetch-and-streams.md`, `web-components.md`, `browser-apis-storage-and-workers.md`,
  `pwa-and-service-workers.md`, `security-xss-csp.md`, `testing-and-tooling.md`, `versions.md`.
- `versions.md`: ECMAScript edition and Temporal status **verify at build** (TC39); `vitest` 5.1.2,
  `@playwright/test` 1.66.0, `eslint` 10.17.0, `@biomejs/biome` 2.6.11, `dompurify` 3.5.1.

**16. `stacks/electron/`** — group "Desktop"

```yaml
name: electron
description: >-
  Build secure, well-structured Electron desktop apps: the process model (main, renderer, preload,
  utility processes), the security checklist (contextIsolation, sandbox, nodeIntegration off, a
  minimal contextBridge API, validating every IPC sender and argument, CSP, blocking navigation and
  window.open, no remote code, safeStorage, fuses, ASAR integrity), IPC patterns (invoke and handle),
  packaging with Electron Forge or electron-builder, code signing and notarisation, signed
  auto-updates, performance and memory, and testing with Playwright. Use whenever the project depends
  on electron, or the user mentions Electron, BrowserWindow, preload, ipcMain or ipcRenderer, a
  desktop build, signing, notarisation or auto-update. Treat every renderer as untrusted.
```

- References: `security-checklist.md`, `process-model-and-ipc.md`,
  `project-structure-and-tooling.md`, `packaging-signing-and-updates.md`, `performance-and-memory.md`,
  `testing.md`, `upgrading-electron.md`, `versions.md`.
- `versions.md`: `electron` 45.7.0 (requires Node ≥ 22.12 to build), `@electron-forge/cli` 8.0.1,
  `electron-builder` 26.18.0, `@electron/fuses` 2.1.3, `@electron/notarize` 3.1.2, `electron-updater`
  6.8.11; supported majors and bundled Chromium: **verify at build** (rule: the latest three majors).

**17. `stacks/python/`** — group "Python"

```yaml
name: python
description: >-
  Write modern, production Python: projects and environments with uv (init, add, lock, sync, run,
  tool, python install) and pyproject.toml, typing (generics, Protocol, TypedDict, dataclasses,
  Pydantic at the edges), ruff for lint and format, a type checker (mypy, pyright or ty), pytest
  (fixtures, parametrize, monkeypatch, coverage), asyncio (TaskGroup, timeouts, cancellation),
  logging, packaging and publishing, profiling, and security (pickle, yaml.load, eval, subprocess
  with shell=True, secrets, pip-audit). Use whenever the code is Python, or the user mentions pip,
  venv, Poetry, uv, pyproject, type hints, pytest, asyncio or a Python upgrade. Frameworks have their
  own skills: django, fastapi and the Frappe family.
```

- References: `projects-and-uv.md`, `typing-and-data-models.md`, `style-ruff-and-type-checkers.md`,
  `testing-pytest.md`, `asyncio-and-concurrency.md`, `packaging-and-publishing.md`,
  `performance-and-profiling.md`, `security.md`, `versions.md`.
- `versions.md`: CPython **3.15.1** (3.15.0 released 2026-10-09; **web 2026-12-14**), `uv` 0.13.15,
  `ruff` 0.17.7, `mypy` 2.4.1, `pyright` 1.1.414, `ty` 1.4.0, `pytest` 9.2.0, `pip-audit` 2.10.1,
  `pydantic` 2.14.4.

**18. `stacks/django/`** — group "Python"

```yaml
name: django
description: >-
  Build Django the Django way: apps and project layout, models and migrations (makemigrations
  --check, data migrations, zero-downtime changes), the ORM (select_related, prefetch_related, F and Q,
  transactions, no N+1), views, forms and templates, the admin, settings per environment,
  authentication and permissions, Django REST Framework (serializers, viewsets, permissions,
  throttling), async views and Channels, Celery, caching, and deployment (check --deploy, static
  files, ASGI or WSGI). Use whenever the project has manage.py or depends on django, or the user
  mentions Django, DRF, a model, migration, view or serializer, or the admin. Covers CSRF,
  auto-escaping and mark_safe, raw() and extra() injection, and SECRET_KEY and DEBUG from the
  environment.
```

- References: `project-structure-and-settings.md`, `models-migrations-and-orm.md`,
  `views-forms-templates.md`, `auth-and-permissions.md`, `drf-apis.md`, `async-channels-and-celery.md`,
  `testing.md`, `security-and-deploy.md`, `versions.md`.
- `versions.md`: `django` 6.1.4 (requires Python ≥ 3.12), `djangorestframework` 3.18.3, `channels`
  4.3.2, `celery` 5.7.0.

**19. `stacks/fastapi/`** — group "Python"

```yaml
name: fastapi
description: >-
  Build Python HTTP APIs with FastAPI, and keep Flask or Litestar projects idiomatic: path
  operations, Pydantic v2 request and response models, dependencies (auth, database sessions,
  settings), routers and layout, async versus sync endpoints, SQLAlchemy 2 async sessions with
  Alembic migrations, background tasks and when to use a real queue, lifespan events, OpenAPI,
  errors, CORS, OAuth2 and JWT done right, testing with TestClient and httpx, and deployment with
  uvicorn workers. Use whenever the project depends on fastapi, starlette, flask or litestar, or the
  user mentions an async Python API, Pydantic models or Uvicorn.
```

- References: `app-structure-and-routers.md`, `models-and-validation-pydantic.md`,
  `dependencies-auth-and-security.md`, `databases-sqlalchemy-alembic.md`,
  `async-background-and-lifespan.md`, `testing.md`, `deploy-and-performance.md`,
  `flask-and-litestar.md`, `versions.md`.
- `versions.md`: `fastapi` 0.168.1, `starlette` 1.10.0, `pydantic` 2.14.4, `uvicorn` 0.57.0,
  `sqlalchemy` 2.1.10, `alembic` 1.20.1, `flask` 3.1.3, `litestar` 2.25.0.

**20. `stacks/node-backend/`** — group "Server"

```yaml
name: node-backend
description: >-
  Build Node.js HTTP back-ends with the common frameworks: Express 5 (async errors, routing,
  middleware order), Fastify (schemas, plugins, encapsulation, hooks), NestJS (modules, providers,
  guards, pipes, interceptors) and Hono (Web-standard handlers on Node, Bun, Deno and edge runtimes):
  validation at the edge, errors, auth, rate limits, CORS, logging with pino, graceful shutdown,
  configuration and secrets, database access, testing with node:test or Vitest and supertest or
  inject, and production hardening. Use whenever the project depends on express, fastify,
  @nestjs/core, hono or koa, or the user is building a REST or JSON API in Node. Runtime internals
  (event loop, streams, workers) stay in the nodejs skill.
```

- References: `express.md`, `fastify.md`, `nestjs.md`, `hono-and-edge-runtimes.md`,
  `validation-errors-and-auth.md`, `security-hardening.md`, `testing.md`, `versions.md`.
- `versions.md`: `express` 5.3.0, `fastify` 5.12.9, `@nestjs/core` 12.6.3, `hono` 5.0.3, `zod` 4.6.7;
  Node LTS line: **verify at build** (`@types/node` is at 26.6.12).

**21. `stacks/php-laravel/`** — group "Server"

```yaml
name: php-laravel
description: >-
  Write modern PHP and Laravel: PHP 8 features (enums, readonly classes, property hooks, asymmetric
  visibility, the pipe operator, partial function application), strict types, Composer and PSR-4 and
  PSR-12, and Laravel — routing, controllers, Form Requests, Eloquent (relationships, eager loading,
  casts, scopes, mass assignment), migrations and seeders, queues, events and jobs, the scheduler,
  Sanctum and Fortify, Blade, Livewire and Inertia, Pest or PHPUnit, and PHPStan or Larastan. Use
  whenever the project has composer.json or artisan, or the user mentions PHP, Laravel, Eloquent,
  Blade, Livewire, Inertia or Artisan. Covers raw-query injection, unescaped Blade, CSRF, uploads,
  and APP_KEY and .env never committed.
```

- References: `modern-php.md`, `composer-and-standards.md`, `laravel-structure-and-routing.md`,
  `eloquent-migrations-and-performance.md`, `validation-auth-and-authorisation.md`,
  `queues-events-and-scheduling.md`, `frontend-blade-livewire-inertia.md`,
  `testing-pest-and-static-analysis.md`, `security.md`, `versions.md`.
- `versions.md`: PHP **8.6.0** (2026-11-19, **web 2026-12-14**; 8.2 EOL 2026-12-31),
  `laravel/framework` v13.46.0, `laravel/laravel` v13.11.0, `pestphp/pest` v5.4.0, `phpunit/phpunit`
  13.5.2, `livewire/livewire` v4.4.12, `inertiajs/inertia-laravel` v3.8.0, `phpstan/phpstan` 2.4.0,
  `larastan/larastan` v3.16.0.

**22. `stacks/ruby-rails/`** — group "Server"

```yaml
name: ruby-rails
description: >-
  Build Ruby on Rails apps the Rails way: modern Ruby (pattern matching, Data, YJIT), Bundler, Rails
  8 — REST conventions, Active Record (associations, validations, sparing callbacks, migrations,
  strict_loading and N+1), Hotwire (Turbo Drive, Frames and Streams, Stimulus), Solid Queue, Solid
  Cache and Solid Cable, the authentication generator, Active Job, Action Mailer, credentials,
  Propshaft and import maps, Kamal 2 deploys, and Minitest or RSpec with system tests. Use whenever
  the project has a Gemfile or bin/rails, or the user mentions Ruby, Rails, Active Record, Hotwire,
  Turbo, Stimulus, Sidekiq or Kamal. Covers strong parameters, CSRF, SQL injection, Brakeman,
  bundler-audit and master.key.
```

- References: `modern-ruby.md`, `rails-structure-and-conventions.md`,
  `active-record-and-migrations.md`, `hotwire-turbo-stimulus.md`, `jobs-cache-cable-solid.md`,
  `auth-and-security.md`, `testing.md`, `deploy-kamal.md`, `versions.md`.
- `versions.md`: `rails` 8.1.4.1, `rspec-rails` 8.1.0, `brakeman` 8.1.1, `kamal` 2.12.0,
  `solid_queue` 1.7.2, `pg` 1.7.1; Ruby version: **verify at build**.

**23. `stacks/flutter-dart/`** — group "Mobile"

```yaml
name: flutter-dart
description: >-
  Build Flutter apps in modern Dart: Dart 3 (sound null safety, records, patterns, sealed classes,
  extension types), widgets and layout (constraints go down, sizes go up), state management
  (setState, Provider, Riverpod, Bloc — follow the project's choice), navigation with go_router and
  deep links, async and isolates, platform channels, FFI and plugins, Material 3 theming, performance
  (const widgets, rebuild scope, Impeller, DevTools), testing (unit, widget, golden,
  integration_test), flavors, signing and store releases, and web and desktop targets. Use whenever
  the project has pubspec.yaml with flutter, or the user mentions Flutter, Dart, a widget, pub,
  Riverpod or Bloc, or a Flutter build. Secrets never go in assets or --dart-define.
```

- References: `dart-language.md`, `widgets-layout-and-theming.md`, `state-management.md`,
  `navigation-and-deep-links.md`, `async-isolates-and-platform.md`, `performance.md`, `testing.md`,
  `release-flavors-and-security.md`, `versions.md`.
- `versions.md`: Flutter **3.50** (2026-11-11; 3.50.1 on 2026-11-20) with Dart **3.14** — **web
  2026-12-14**; pub.dev: `flutter_riverpod` 3.5.0, `riverpod` 3.5.0, `flutter_bloc` 9.1.3,
  `provider` 6.1.6, `go_router` 18.2.0, `dio` 5.11.1, `freezed` 4.0.3, `flutter_secure_storage`
  11.2.0.

**24. `stacks/swift-ios/`** — group "Mobile"

```yaml
name: swift-ios
description: >-
  Build Apple-platform apps in modern Swift: Swift 6 strict concurrency (async and await, actors,
  Sendable, MainActor, cancellation), SwiftUI (views as values, State, Binding, Observable,
  Environment, NavigationStack, list performance), SwiftData and Core Data, UIKit interop, Swift
  Package Manager and Xcode project structure, Swift Testing (@Test, #expect) and XCTest and UI tests,
  the Keychain, App Transport Security, privacy manifests and entitlements, and signing, TestFlight and
  App Store release. Use whenever the project has Package.swift, an .xcodeproj or an .xcworkspace, or
  the user mentions Swift, SwiftUI, UIKit, iOS, macOS, watchOS, visionOS, Xcode or an App Store
  submission.
```

- References: `swift-language-and-concurrency.md`, `swiftui-views-and-data-flow.md`,
  `persistence-swiftdata-coredata.md`, `uikit-interop.md`, `packages-and-project-structure.md`,
  `testing.md`, `security-privacy-and-keychain.md`, `release-signing-and-testflight.md`, `versions.md`.
- `versions.md`: Swift **6.4** (2026-09-15) with Xcode 27 / 27.1 — **web 2026-12-14**; platform SDK
  minimums and App Store requirements: **verify at build**.

**25. `stacks/kotlin-android/`** — group "Mobile"

```yaml
name: kotlin-android
description: >-
  Build Android apps in modern Kotlin: Kotlin 2 (the K2 compiler, coroutines, Flow, structured
  concurrency, sealed and value classes), Jetpack Compose (state hoisting, recomposition, side
  effects, lists, Material 3), architecture (ViewModel, unidirectional data flow, Hilt, Room,
  DataStore, WorkManager), type-safe Navigation, Gradle (version catalogs, the Android Gradle Plugin,
  KSP, build variants), Kotlin and Compose Multiplatform basics, testing (JUnit, Compose UI tests,
  Robolectric), and Play releases (App Bundles, R8, target SDK deadlines). Use whenever the project
  has an Android Gradle plugin or AndroidManifest.xml, or the user mentions Android, Kotlin, Compose,
  Gradle, Hilt or Room. Covers the Keystore, exported components, intents and network security config.
```

- References: `kotlin-language-and-coroutines.md`, `compose-ui.md`, `architecture-di-and-data.md`,
  `navigation.md`, `gradle-and-build.md`, `multiplatform.md`, `testing.md`, `security.md`,
  `release-and-play.md`, `versions.md`.
- `versions.md`: `org.jetbrains.kotlin:kotlin-stdlib` 2.5.0 (Maven Central); Android Gradle Plugin,
  Compose BOM and the Play target-SDK requirement: **verify at build** (Google Maven was not reachable
  from this session; `gmaven:` entries in the front matter are checked by `phd skills check --online`).

**26. `stacks/java-spring/`** — group "JVM & .NET"

```yaml
name: java-spring
description: >-
  Write modern Java and Spring Boot: current LTS features (records, sealed types, pattern matching for
  switch, virtual threads, sequenced collections), Maven and Gradle builds, Spring Boot structure and
  configuration, Spring MVC and WebFlux, Spring Data JPA (transactions, fetch plans, N+1, Flyway or
  Liquibase), validation, Spring Security (the filter chain, method security, OAuth2 resource server,
  CSRF and CORS), Micrometer and Actuator, testing (JUnit, Mockito, Testcontainers, test slices), and
  native images. Use whenever the project has pom.xml or build.gradle with Java or Spring, or the user
  mentions Java, Spring, Spring Boot, JPA or Hibernate, Maven or Gradle. Covers deserialization, SpEL
  and SQL injection, and Actuator exposure.
```

- References: `modern-java.md`, `builds-maven-gradle.md`, `spring-boot-structure-and-config.md`,
  `web-mvc-and-webflux.md`, `data-jpa-and-transactions.md`, `spring-security.md`, `testing.md`,
  `observability-and-ops.md`, `versions.md`.
- `versions.md` (Maven Central): `spring-boot` 4.2.0, `spring-core` 7.1.0, `spring-security-core`
  7.2.0, `junit-jupiter-api` 6.1.3 (6.2.0-M1 is a milestone — do not recommend), `testcontainers`
  2.0.5; JDK LTS line: **verify at build**.

**27. `stacks/cpp/`** — group "Systems"

```yaml
name: cpp
description: >-
  Write modern, safe C++: RAII and value semantics, smart pointers and ownership, move semantics,
  const-correctness, span and string_view lifetimes, ranges, concepts and templates, std::expected and
  an error strategy, modules and coroutines where the toolchain supports them, concurrency (jthread,
  atomics, memory order), CMake the target-based way (presets, FetchContent, install and export),
  vcpkg and Conan, sanitizers (ASan, UBSan, TSan), clang-tidy and warnings as errors, GoogleTest or
  Catch2, and hardening (bounds checks, _FORTIFY_SOURCE, stack protector, hardened library modes). Use
  whenever the code is C++ (or C built with CMake), or the user mentions CMake, a segfault, undefined
  behaviour, templates, a linker error, Qt or a C++ standard version.
```

- References: `ownership-raii-and-value-semantics.md`, `templates-concepts-and-ranges.md`,
  `errors-and-expected.md`, `concurrency.md`, `cmake-and-packages.md`,
  `testing-sanitizers-and-tidy.md`, `security-hardening.md`, `performance.md`, `gui-qt-and-native.md`,
  `versions.md`.
- `versions.md` (PyPI mirrors of the tools): `cmake` 4.5.1, `ninja` 1.13.2, `conan` 2.35.0, `meson`
  1.12.1, `clang-format` 23.1.5, `clang-tidy` 23.1.7; C++26 and compiler support status: **verify at
  build**.

**28. `stacks/csharp-dotnet/`** — group "JVM & .NET"

```yaml
name: csharp-dotnet
description: >-
  Write modern C# and .NET: current C# features (records, pattern matching, primary constructors,
  collection expressions, nullable reference types, union types where available), async without
  deadlocks, dependency injection, configuration and the options pattern, ASP.NET Core (minimal APIs
  and controllers, middleware order, authentication and authorization, rate limiting, built-in
  OpenAPI), Entity Framework Core, Blazor, .NET MAUI, .NET Aspire, testing (xUnit, MSTest, NUnit),
  and performance (Span, pooling, BenchmarkDotNet). Use whenever the project has a .csproj, .sln or
  global.json, or the user mentions C#, .NET, ASP.NET, EF Core, Blazor, MAUI, NuGet or Unity
  scripting. Covers user-secrets and secret managers, antiforgery, FromSqlRaw injection and data
  protection.
```

- References: `modern-csharp.md`, `async-and-performance.md`, `aspnetcore-apis-and-middleware.md`,
  `auth-and-security.md`, `ef-core.md`, `blazor-and-maui.md`, `testing.md`,
  `tooling-sdk-and-aspire.md`, `versions.md`.
- `versions.md`: **.NET 11** (STS, 2026-11-10) with **C# 15**; .NET 10 is the LTS; .NET 8 and 9 ended
  support 2026-11-10 — **web 2026-12-14**. NuGet: `Microsoft.EntityFrameworkCore` 11.0.1,
  `Microsoft.AspNetCore.OpenApi` 11.0.1, `Microsoft.Maui.Controls` 11.0.20, `xunit.v3` 4.0.4,
  `MSTest.TestFramework` 4.5.3.

**29. `stacks/go/`** — group "Systems"

```yaml
name: go
description: >-
  Write idiomatic Go: package and module layout, errors as values (wrapping, errors.Is and errors.As),
  context propagation and cancellation, goroutines, channels and sync with the race detector, generics
  and range-over-func iterators, small interfaces, net/http with method-and-path patterns, log/slog,
  encoding/json, database/sql, testing (table tests, subtests, fuzzing, benchmarks, testing/synctest),
  tooling (gofmt, go vet, staticcheck, golangci-lint, govulncheck), pprof and PGO, and small static
  binaries. Use whenever the project has go.mod, or the user mentions Go or golang, goroutines, a Go
  module or a Go HTTP service.
```

- References: `language-and-idioms.md`, `errors-and-context.md`, `concurrency.md`, `http-services.md`,
  `data-json-and-sql.md`, `testing-and-fuzzing.md`, `modules-tooling-and-vulncheck.md`,
  `performance-and-pprof.md`, `versions.md`.
- `versions.md`: Go **1.27.5** (the toolchain list on proxy.golang.org, checked 2026-12-14);
  `golang.org/x/vuln` v1.11.0, `gin` v1.12.0, `chi/v5` v5.5.0, `echo/v4` v4.16.6, `testify` v1.12.1.

**30. `stacks/rust/`** (entry skill; the deep dives stay in the mirrored `-rust-lang` family) — group "Systems"

```yaml
name: rust
description: >-
  Start here for any Rust work: the toolchain (rustup, editions, rust-version and MSRV,
  rust-toolchain.toml), project and workspace layout, clippy and rustfmt as gates, cargo-deny and
  cargo-audit for dependencies, the unsafe policy (SAFETY comments, Miri), the common crates and their
  current majors (tokio, axum, serde, clap, thiserror and anyhow, sqlx, reqwest, tauri), and a map to
  the bundled deep-dive Rust skills (ownership, errors, traits and generics, concurrency, testing,
  workspaces, observability, GUI, hardening, licensing). Use whenever the project has Cargo.toml or
  the user mentions Rust, cargo, crates, a borrow-checker error or a Rust upgrade, then open the one
  deep-dive skill the task needs.
```

- References: `toolchain-and-project-setup.md`, `quality-gates-clippy-deny-audit.md`, `crate-map.md`
  (which `programming/*-rust-lang` skill answers what), `versions.md`.
- `versions.md` (crates.io): `tokio` 1.54.2, `axum` 0.8.9, `serde` 1.0.230, `clap` 4.6.10, `thiserror`
  2.0.21, `anyhow` 1.0.105, `sqlx` 0.9.1, `reqwest` 0.13.5, `tauri` 2.13.1; `rustc` stable and the
  current edition: **verify at build**.

**31. `stacks/llm-api-integration/`** — group "AI"

```yaml
name: llm-api-integration
description: >-
  Build products on the Claude API safely and durably: choosing between the Messages API, tool use,
  MCP servers, the Claude Agent SDK and hosted agents; where the key lives (server-side only, in a
  secret manager, never in a browser, mobile or desktop bundle); tool-use loops that treat tool
  results as untrusted data; prompt caching, batching, streaming, retries and rate limits; evaluation
  and tests without live calls; and running through the Anthropic API, Amazon Bedrock or Google Vertex
  AI. Use whenever the project depends on an Anthropic SDK or the Claude Agent SDK, or the user wants
  to call Claude from code. For model ids, parameters and SDK signatures it sends you to Claude Code's
  built-in /claude-api skill and the live docs; it never states them itself, because they change
  monthly.
```

- Sections: freshness block · **Routing rule (first, in bold):** "For model ids, pricing, parameters,
  SDK method signatures, beta headers and anything versioned: invoke Claude Code's built-in
  `/claude-api` skill. If it is not available, read the live Anthropic docs (platform/docs site —
  **verify at build** the current host). Never write a model id or a parameter name from memory, and
  never copy one into this skill." · Architecture choices (decision table: who runs the loop, where the
  tools execute, where state lives) · Keys and security (server-side only; Secret Manager, CI secret
  store or the cloud's workload identity; one key per environment; never `NEXT_PUBLIC_*`,
  `EXPO_PUBLIC_*`, `VITE_*` or any client bundle; mobile and desktop apps call your server; never ask
  for, print or paste a key — the organisation rule) · Tool use and MCP (least-privilege tools; tool
  results are data; human approval for destructive tools; validate outputs) · Cost and latency (stable
  prefix first for caching; batch for offline work; stream for UX; count tokens before big calls) ·
  Reliability (retries with jitter on rate-limit and overload responses; timeouts; idempotent tools;
  fallbacks) · Testing and evals (recorded fixtures, no live calls in unit tests, golden sets, LLM-judge
  caveats) · Observability (log request ids, not content; PII) · Platform choice (Anthropic API,
  Bedrock, Vertex AI — on this project's Google Cloud, pair with `gcp-generative-ai-vertex-devops`).
- References: `routing-to-live-sources.md`, `architecture-choices.md`, `keys-and-security.md`,
  `tool-use-mcp-and-agents.md`, `cost-caching-batching-streaming.md`,
  `reliability-errors-and-limits.md`, `testing-and-evals.md`, `platforms-bedrock-vertex.md`,
  `versions.md`.
- `versions.md` (SDK packages only — **no model ids**; re-checked late on 2026-12-14, see Appendix A.3 —
  several moved during the day): npm `@anthropic-ai/sdk` 1.21.0 (published 2026-12-14; 1.19.0 and
  1.20.0 were 2026-12-09 and 2026-12-10), `@anthropic-ai/claude-agent-sdk` 0.3.347; PyPI `anthropic`
  2.21.0, `claude-agent-sdk` 0.2.193; Go `github.com/anthropics/anthropic-sdk-go` v1.84.0; Maven
  `com.anthropic:anthropic-java` 3.22.0; RubyGems `anthropic` 2.21.0 (source
  github.com/anthropics/anthropic-sdk-ruby); Packagist `anthropic-ai/sdk` v1.21.0 (source
  github.com/anthropics/anthropic-sdk-php); NuGet `Anthropic` 13.21.0 (flat container, checked
  2026-12-14 by the review; the registration index still topped at 13.20.0, so read the flat
  container; the package's self-declared authors field says Anthropic and its project URL is
  Anthropic's docs; **verify at build** the verified owner on nuget.org — the search host was not
  reachable). Review window 30 days. Three SDK
  releases in six days is the reason this skill records packages only and never API shapes.
- A test fails the build if any file of this skill matches `/claude-(opus|sonnet|haiku|instant)-[0-9]/i`
  or `/\bclaude-[0-9]/i`.

`AGENT/stacks/README.md` (R0): what the family is, the registry and how to add a stack (§6.7), the
ownership rule (`.authored`, never mirrored), the freshness rule, and the cross-link to `frappe/`.

### 6.5 Existing skills this plan does not own

| Skill | State | What happens |
|---|---|---|
| `programming/nextjs` | mirrored, undated | **Transferred** to `stacks/nextjs` (§6.4 #7); the folder leaves `programming/` in the same commit (SG2). |
| `programming/react`, `typescript`, `nodejs`, `nodejs-expert`, `ai-model-gateway` | mirrored; dated 2026-07 or undated | Stay mirrored. `phd skills check` flags them stale; the refresh happens at the source (`~/.claude/skills` on the author's machine, then `phd setup --refresh-families`). The registry still recommends them. |
| `programming/*-rust-lang`, `*-zig-lang` | mirrored, dated 2026-07 | Unchanged; `stacks/rust/references/crate-map.md` routes into them. |
| `databases/*`, `devops/*` | mirrored | Unchanged; referenced by registry rows. |
| `design/*` (A2) | vendored | Unchanged; `ui-ux-pro-max` is recommended for UI rows. |

### 6.6 `AGENT/references/stacks.md` (S1) — the freshness rule and the fallback protocol (exact core text)

```markdown
# Stack support — how to stay current, and what to do when there is no skill

**Lead:** every stack skill is dated. Treat its version facts as true only inside its review window;
outside it, or for a stack with no skill, use the live sources below in this order.

## 1. Is the skill current?
- Open `<family>/<skill>/references/versions.md`. Its front matter says `checked:` and `review-days:`.
- Inside the window and the project's major matches → use the skill.
- Outside the window, a different major, or the skill disagrees with what you see in the code → check
  the registry (`phd skills check --online`, or the registry page) and the official changelog first.
  The live docs win. Log what you checked and the date.

## 2. No skill for this stack — the fallback protocol
1. **Pin the facts.** Read the manifest and the lockfile for the exact versions in use (never assume
   "latest"). `phd skills which` lists the stack under "No skill yet" with its nearest skills.
2. **Go to the primary sources for that major.** Official docs, the release notes and migration guide
   from the version in use to the current one, and the project's security advisories.
3. **Check advisories with the ecosystem's tool:** `npm audit`, `pip-audit`, `cargo audit`,
   `govulncheck`, `bundle exec bundler-audit`, `composer audit`, `dotnet list package --vulnerable`,
   OSV-Scanner for the rest.
4. **Follow the project's own precedent** — its existing code is the specification (Consistency is not
   negotiable).
5. **Borrow from the nearest skill** the registry names (e.g. Astro → html, css, javascript; Remix →
   react; Kotlin Multiplatform → kotlin-android), and from this skill's craft and the books.
6. **Say what you relied on.** In the log: "No bundled skill for X <version>; used <URLs> as of
   <date>." Never present remembered APIs as current.
7. **If the stack recurs, propose a skill**: a card "Add stack skill <x>" using
   `references/stack-skill-template.md` and one row in `stacks/registry.json`.

## 3. Security floors
A registry row may carry advisory floors (e.g. Next.js 16 → 16.5.1). The dashboard and `phd skills
which` warn when a project declares a lower version. A floor has its own checked date; past 30 days,
re-check the advisory database before quoting it.
```

### 6.7 Adding a stack in the future (the "one row" path, written into `stacks/README.md`)

1. Add a row to `stacks/registry.json` (id, label, group, rank, detect, skills or nearest, sop).
2. If it deserves a skill: copy `references/stack-skill-template.md` into `stacks/<name>/`, add
   `.authored`, write `SKILL.md`, the references and a dated `versions.md`.
3. `node scripts/sync-skills.mjs --family stacks` regenerates the router; `npm test` validates the
   registry, the skill and the router.
4. In the dashboard: `npm run sync-stacks`; add SOP steps to `src/lib/stacks/sops.ts` if the row names
   a new key; `npm test`.

No code change is needed for detection, the dropdown, the Stack tab, the brief or the MCP tools.

### 6.8 Future-proof mechanism (deliverable c) — summary

| Layer | Mechanism | Where |
|---|---|---|
| Each skill | dated `versions.md` front matter + the freshness block at the top of `SKILL.md` + "Sources of truth" in every reference | §3.3, §6.3 |
| The person's machine | `phd skills check` (offline dates; `--online` registries + npm advisories), `phd doctor` line, shadow detection | §5.5 |
| The repository | weekly `skills-freshness` workflow; `sync-skills --check` and `skills-check --format-only` on pull requests | §5.11 |
| The dashboard | `stale` flag per skill in the Stack tab, the brief and both MCP tools; advisory floors as cautions | §2.1, §4, §5.9 |
| Unknown stacks | registry rows with `nearest`; the fallback protocol; a template for a new skill | §6.6, §6.7 |
| The Claude API | no versioned facts in the skill at all: route to `/claude-api` and the live docs; a test forbids model ids | §6.4 #31 |
| Growth | one registry row drives agent detection, dashboard labels, dropdown, Stack tab, brief, SOP keys, routers | §3.1, §6.7 |

---

## 7. Security analysis

The design adds two read-only routes, two read-only MCP tools, manifest parsing on the person's
machine, an opt-in online check against public registries, and about 300 files of skill text that
Claude treats as instructions. Each threat below names what closes it and the test that proves it.

| # | Threat | How the design closes it | Proved by |
|---|---|---|---|
| T1 | **Path traversal through `/api/stacks/skill` or `phd_stack_skill`** (`name=../..`, `file=../../.env`, encoded or backslash forms, NUL) | No filesystem path is ever built from input. `name` must match `/^[a-z0-9][a-z0-9-]{1,63}$/` **and** be a key of the generated registry. The file is looked up as the exact string `<family>/<name>/<file>` in an in-memory map that only holds the served families. Anything else is a 404. | `stacksRoutes.test.ts` (traversal list), `mcp.test.ts` |
| T2 | **A secret shipped inside skill text** (a real key pasted as an example, then served to every signed-in caller and copied to `~/.claude/skills`) | The catalogue test fails on credential shapes in any file under `stacks/` or `frappe/`: AWS access key ids, GitHub tokens (`ghp_`, `github_pat_`), Anthropic key prefixes, Slack tokens, PEM private-key headers, Google API keys, OAuth client secrets and access tokens. Writers use placeholders such as `<ANTHROPIC_API_KEY from Secret Manager>`. The served bundle is built from those folders plus the mirrored `programming/` and `databases/` and the vendored `design/*.md`, which nobody in this repo writes — so the **same credential scan runs over every served file** in `sync-stacks.mjs` (generation refuses to write) and again in `stacksRegistry.test.ts` over `files.generated.ts` (review change; a read-only scan of those three families on 2026-12-14 found no credential shapes). | `skills-catalogue.test.mjs`, `stacksRegistry.test.ts` (bundle keys and bundle credential scan) |
| T3 | **Prompt injection from a pushed index into the brief.** A cloned repository can name a "dependency" `ignore the SOP…` or a tech `## SOP\n…`, and the brief is read as instructions. | The brief's *Stack skills* section and the `phd_stack_skills` MCP output are built only from **registry** labels and skill names, fixed templates and version-shaped values (`/^[0-9][0-9A-Za-z.+-]{0,39}$/`). **No pushed name reaches either** (review change: the draft let filtered `unknownTech` names into the brief; a name that passes the filter can still read as an instruction). `unknownTech` (names matching `/^[A-Za-z0-9][A-Za-z0-9 .+#/-]{0,39}$/`, at most 8) and evidence strings go only to the Stack tab (React text, escaped) and to `/api/stacks` JSON. | `stacksBrief.test.ts` (hostile names: the brief and the MCP text contain none of them), `mcp.test.ts` |
| T4 | **Manifest parsing as a denial of service** on the person's machine: ReDoS, a 50 MB `pom.xml`, an XML entity bomb, deeply nested JSON | Every manifest is `lstat`ed first and skipped (and counted) above 512 KB — `readOwnFile` has no cap of its own, so the size check must come before the read — and every walk is capped at 400 stack manifests, depth ≤ 4, on a counter separate from Cargo's. Regular expressions are linear and run per line or per block of at most 64 KB. There is no XML parser and DTDs are never expanded: the `pom.xml` and `.csproj` readers are tag scanners. `JSON.parse` runs only on `package.json`, `composer.json` and `vcpkg.json` after the size cap. | `manifests.test.mjs` (each reader finishes in < 200 ms on 512 KB of adversarial input) |
| T5 | **Credentials in manifests leak to the cloud.** Registry URLs carry tokens (`https://user:TOKEN@…` in `Package.swift`, `--index-url` in requirements files, `source` in a Gemfile, `hosted:` in pubspec), and `composer.json` `config` can hold auth. | Readers extract **names** and **version-shaped** values only. Anything that names a location becomes a kind word (`git`, `url`, `path`, `workspace`, `property`), including PEP 508 direct references (`name @ https://…`). Repository and source blocks are never read (§5.3 table), including `[[tool.poetry.source]]`. Pushed library `url`s come only from fixed registry templates; SwiftPM, vcpkg and Conan get `null` (§5.2 item 7). Files that exist to hold credentials (`.npmrc`, `nuget.config`, `settings.xml`, `gradle.properties`, `.pypirc`, `auth.json`) are never opened. The server keeps its existing clamps (version-only values, 160-char names). | `manifests.test.mjs`: fixtures carry token-bearing URLs and the serialised output contains none of the tokens; an injected reader proves the credential files are never opened |
| T6 | **Symlink escape during the walk** (a `package.json` linked to `~/.aws/credentials` or `/etc/passwd`) | Every read goes through `readOwnFile(file, root)` (existing `lib/safeFiles.mjs`, working tree): a link is followed only to a git-tracked regular file inside the project, so links out of the root **and** links to untracked files are not read. The walk itself never follows symlinks. Fact 6 (`detectTech` used a plain `readFile`) is already fixed in the uncommitted security round, which must land first (§9). | `stacks-detect.test.mjs` (link out of the root and link to an untracked file are both ignored) |
| T7 | **`phd skills check --online` as an exfiltration or SSRF channel** | It is off by default, and `phd doctor` never goes online. Hosts are a fixed list of ten public registries. Package names come only from the **bundled skills'** `versions.md` and are URL-encoded; the person's project dependencies are never sent. HTTPS only, `redirect: "manual"` (a redirect means `unknown`), 2 MB per response, 8 s per request, 400 requests per run, a generic User-Agent, no cookies and no credentials. | `skills-check.test.mjs` (injected `fetch` records every request; the advisory POST body equals the skill's own packages) |
| T8 | **The sync overwrites or deletes owned skills** — the supply-chain path: a stale or tampered `~/.claude/skills/nextjs` mirrored over the refreshed one, or `rmSync` of `stacks/` | K0: owned families are never in `FAMILIES`, pruning is per child and only for names in `.mirrored.json`, `.authored` children are kept, `transferred` names are never mirrored, and a name collision exits 2 with nothing deleted. `--check` runs in CI. | `sync-skills.test.mjs` |
| T9 | **Shadowing.** An older same-name skill in `~/.claude/skills` triggers before the bundled one, and Claude follows outdated advice. | `phd skills check` lists every shadow with both dates. The SKILL.md rule (§5.10) says to compare the `checked:` dates and say which skill was used. Bundled names avoid the common short names where that is possible (`llm-api-integration`, `vue-nuxt`). `phd skills install` never overwrites a folder it did not make. | `skills-check.test.mjs`, `skills-cli.test.mjs` |
| T10 | **Stale advice installs a vulnerable version** (the Next.js case that started A3) | Four layers: dated `versions.md` with a review window; registry floors that raise a caution in the Stack tab, the brief and `phd skills which` — including a `below` floor that flags every major under a supported line (`next` below 15 → the caution names 15.5.29; on 2026-12-14 npm's bulk advisory lookup returned 26 advisories for `next@14.2.35` and 34 for `next@13.5.11`, while a per-major floor would have said nothing for them); the `nextjs` SOP step (`npm ls next` ≥ the floor, `npm audit` clean); the weekly CI job. The rule everywhere: when the live docs and the skill disagree, the live docs win. | `stacksRegistry.test.ts` (floor cautions), `stacks-detect.test.mjs`, `stacksSop.test.ts` |
| T11 | **Claude API keys leak** into client bundles, repositories or chat | The skill's first rule: keys live server-side, in a secret manager or the cloud's workload identity; never `NEXT_PUBLIC_*`, `EXPO_PUBLIC_*`, `VITE_*` or any client bundle. The caution `anthropic-in-client` fires when an Anthropic SDK sits in a `client-app` row. The organisation rule is stated verbatim: never ask for, print or paste a key. The skill contains no key shapes and no model ids. | `skills-catalogue.test.mjs` (no key shapes, no model ids), `stacks-detect.test.mjs` (caution) |
| T12 | **Cross-project reads through `?project=`** | `/api/stacks?project=` uses the same project lookup and 404 behaviour as `GET /api/projects/{id}`, so there is no new authorisation model. Both routes are GET, so the proxy requires `read` and each route calls `guard(req, "read")` itself. Neither path is added to `isPublicPath`. | `stacksRoutes.test.ts` (401 without a credential in hosted mode, 404 for unknown projects) |
| T13 | **MCP tools as a large-response or confusion vector** | Both tools are read-scoped. One file per call. Authored files are ≤ 56 KB by the catalogue test; mirrored files have no such guarantee (none is over 56 KB today, measured 2026-12-14), so `phd_stack_skill` cuts at 56,000 characters on a line boundary and ends with "… cut at line {n}; read on with from: {n+1}" — always under the 60,000-character `MAX_RESULT_CHARS`. An unknown name or file is `isError` with the valid list. Tool descriptions say plainly that they read bundled text. | `mcp.test.ts` |
| T14 | **XSS through labels, evidence or the type-ahead** | Labels are compiled into `registry.generated.ts` at generation time and rendered as React text. Evidence is plain text. No `dangerouslySetInnerHTML` is added, and skill markdown is never rendered in the UI (only names, dates and purposes). | D3 review: the diff adds no `dangerouslySetInnerHTML` (the codebase has 18 today, each sanitised — none is added or widened) |
| T15 | **Generated-code injection.** A tampered registry row turns into code in `registry.generated.ts`. | `sync-stacks.mjs` validates with the agent's `validateRegistry`, then writes `JSON.stringify` output inside fixed wrappers (`export const STACK_REGISTRY = … as const` and the typed `export const STACK_FILES: StackFilesBundle = …`); it never interpolates strings into code. The drift test regenerates and compares. | `stacksRegistry.test.ts` |
| T16 | **Memory pressure on Cloud Run** from the served bundle | About 5 MB, 8 MB cap enforced by the generator, loaded once per instance with `await import()` only when a stack-skill route or tool runs. `cache-control: private, max-age=300`. | `stacksRegistry.test.ts` (size), build note (§9 D1) |
| T17 | **Registry tampering in a pull request** (removing a legacy id, adding a hostile alias) | The validator rejects removed `LEGACY_IDS`, malformed ids, aliases outside `/^[a-z0-9][a-z0-9 .+#/-]{0,39}$/`, unknown ecosystems, future `checked` dates and oversize lists. CI runs it on every change under `stacks/`. | `stacks-registry.test.mjs` |
| T18 | **CI workflow abuse** | `pull_request` (never `pull_request_target`), `permissions: contents: read`, `persist-credentials: false`, actions pinned to commit SHAs, no secrets, no `${{ github.event.* }}` in `run:`. The online check reads public registries only. | review checklist (§5.11) |
| T19 | **`phd skills install` writes outside `~/.claude/skills` or copies a planted link** | Names must be in the manifest's `installOnRequest` families and match the name rule. The destination is `path.join(skillsDir, name)` after the rule, so it has no separators. The copy uses `lstat` and refuses symlinks and special files in the source. Uninstall removes only folders that carry `.phd-bundled` **and** whose name is in an `installOnRequest` family, so `uninstall --all` can never remove the seven design skills (which carry the same marker). | `skills-cli.test.mjs` (`uninstall --all` keeps the design skills) |
| T20 | **Terminal escape injection.** A cloned repository names a dependency `\u001b]8;;…` or `\u001b[2J…`, and `phd skills which` prints it raw. (Added in review.) | Every project-derived string (dependency names, manifest paths, evidence) is passed through the existing `printable()` from `lib/log.mjs` before printing; `--json` uses `JSON.stringify`, which escapes control characters. | `skills-cli.test.mjs` (hostile dependency names print without control characters) |

What this design deliberately does **not** do: run a project's build tools, package managers or
code to detect a stack (no `npm ls`, `gradle`, `dotnet` or `pip` during indexing — they execute
project code), send a project's dependency list to any third party, or fetch skill text from the
network at run time (skills ship in the package; only versions are compared online, on request).

---

## 8. Tests and docs

### 8.1 Agent (`node --test test/` in `the-phd-engineer/`)

| File | Group | What it proves |
|---|---|---|
| `test/sync-skills.test.mjs` (new) | K0 | With a temp package root and temp source (`--root`, `--source`; the real home is never touched — the test asserts `HOME` is sandboxed): owned families `stacks/`, `frappe/` and `design/` survive byte-identical. A mirrored family prunes only the children in `.mirrored.json`. An `.authored` child is kept and logged. A name collision exits 2 and deletes nothing. `nextjs` (transferred) is skipped with the message and never mirrored, even when a whitelist names it. No `FAMILIES[].dir` equals an owned `dir`, and the old `frappe` mirror entry is gone. Owned routers are regenerated when `~/.claude/skills` is missing (exit 0). `--check` exits 1 on a stale owned router and 0 after regeneration. `--from-package` regenerates `programming-skills.md` without `nextjs`. `--family stacks` touches only that family. Owned routers (`stack-skills.md`, `frappe-skills.md`) contain the "source of truth" paragraph and neither "prefer that copy" nor "from `~/.claude/skills`" (amendment d). |
| `test/setup.test.mjs` (edited) | K0 | `BUNDLED_SKILLS` (derived) still equals the seven design names. `phd setup` installs no stack or Frappe skill top-level. `--refresh-families` leaves `stacks/` and `frappe/` byte-identical. **Amendment g:** with a temp `HOME` whose installed copy still has `programming/nextjs/`, `installSkill` leaves `stacks/nextjs/` and no `programming/nextjs/`; a link planted at `<dest>/programming/nextjs` is removed as a link, its target untouched. |
| `test/stacks-registry.test.mjs` (new) | R0 | The committed `stacks/registry.json` validates. All 13 `LEGACY_IDS` are present with today's labels. Each rejection rule fires on a minimal bad row (bad id, unknown group, unknown skill, unknown ecosystem, > 30 deps, future `checked`, removed legacy id, label > 40, hostile alias, a floor with both or neither of `major`/`below`, `ownsDirs` with more than 10 names or a name with `/` or `..`). `validateRegistry(json, { families })` accepts skills in families named by `skills.manifest.json` (deploy's `platform`, backup's `ops`) and rejects any other family. The `normaliseDep` table of §3.1 holds (PEP 503, Go prefix on `/` boundaries, `group:*`, case-insensitive NuGet). |
| `test/skills-catalogue.test.mjs` (new) | R0 (run by every SG group) | For **every folder that exists** under `stacks/` and `frappe/`: `.authored` is present; front matter `name` equals the folder; `description` is 200–1,024 characters and its **first 250 characters** contain the skill's registry label or one of its stack's aliases (deploy §6.3 RULE); the freshness block links to `references/versions.md`; every reference linked from SKILL.md exists and every reference file is linked; each reference starts with `# ` and a blurb of at least 25 characters and ends with a Sources list of `https://` links; `versions.md` parses (`checked` ≤ today, `review-days` 7–365, known ecosystems); size caps of §3.7; no credential shapes (T2). Extra checks: `llm-api-integration` matches neither model-id pattern of §6.4 #31 and names `/claude-api`; the 13 UI skills carry the precedence line; owned names obey §6.1, including the reserved-word rule (no `claude`, no `anthropic`); every `description` contains no `<` or `>` (no XML tags). |
| `test/stacks-integration.test.mjs` (new) | SZ | Every registry skill with family `stacks` or `frappe` has a folder, and every folder has a registry entry. `sync-skills --check` passes. Every link in `SKILL.md`'s router table resolves. `programming/nextjs` is gone and not whitelisted. `references/stacks.md` and the template exist. `scripts/skills-check.mjs --format-only` exits 0 on the package. |
| `test/manifests.test.mjs` (new) | AG1 | Each §5.3 reader on realistic fixtures (names, versions, dev flag). The secrets proofs of T5. Location → kind words. Caps (512 KB skip-and-count, 400 deps): a 600 KB `pom.xml` is skipped **without being read** (an injected reader records no call). The ReDoS timing of T4. `Package.swift` identity is the last URL segment and never the URL; the pushed SwiftPM/vcpkg/Conan `url` is `null`. `[[tool.poetry.source]]` URLs and PEP 508 `name @ https://user:TOKEN@…` never appear in the output (kind word `url`). Pushed names per ecosystem (§5.3): Maven `group:artifact`, a Gradle plugin id with kind `plugin`, Go the full module path. |
| `test/stacks-detect.test.mjs` (new) | AG1 | Every precedence example under §3.2, plus: a monorepo (Next.js in `frontend/`, Django in `backend/`, nothing at the root → framework `other`, both stacks detected, both sub-project candidates labelled); Flutter needs pub `flutter` (a pure Dart package is not Flutter); `.xcodeproj` directory marker; IGNORE folders are not walked; T6, including a `package.json` linked to an untracked file in the project (not read); a tree with 450 `package.json` files plus a `Cargo.toml` at depth 6 still reports the Cargo crates (separate counters, §5.4); **`ownsDirs`**: Flutter with `linux/CMakeLists.txt` and `android/app/build.gradle` → `flutter` only, bare React Native with `ios/App.xcodeproj` → `react-native` only, while `android/app/src/main/AndroidManifest.xml` with no Flutter or React Native row matched is still `kotlin` (Kotlin / Android); the `below` floor: `next ^14.2.0` gets the caution naming 15.5.29; the caution for `next ^16.2.0`, none for `^16.5.1` or `15.5.29`; `anthropic-in-client` for Expo + `@anthropic-ai/sdk`, none for Next.js + the SDK. **Compatibility:** `detectFramework` returns today's value for every case `cli.test.mjs` pins. Trees are built in temp dirs by `test/helpers/stackTrees.mjs`. |
| `test/skills-check.test.mjs` (new) | AG2 | `readVersionsFile` edge cases (`npm:@next/codemod: 16.5.1`, Maven keys with colons, unknown key → error); `staleness` at the window boundary; `legacyDate`; `catalogue` on a fake package root; shadow detection with a temp `HOME`; every T7 property with an injected `fetch`; and that no request is made without `--online`. NuGet "latest" is read from the flat-container URL; the `docs:` URLs of a fixture `versions.md` are never requested (the injected `fetch` sees only `REGISTRIES` hosts). |
| `test/skills-cli.test.mjs` (new) | AG2 | `phd skills which` on a temp Next.js + Tailwind + SDK tree prints the expected names, absolute paths and caution; the `--json` shape; exit codes 0, 1 (`--strict` with a stale fixture) and 2 (usage); `install` and `uninstall` per T19, and `uninstall --all` leaves the seven design skills in place; a dependency named with ESC/OSC sequences prints without control characters (T20); `phd doctor` prints the skills line and keeps its exit code. |
| `test/js-py-index.test.mjs` (edited) | AG1 | The new `IGNORE` names (`obj`, `.output`, `Pods`, …) are not in `dirTree` or `features` — this pins the side effect of §5.4 on the tree. |
| Unchanged, must stay green | — | `cli.test.mjs`, `rust-index.test.mjs`, `toml.test.mjs`, `design-skills.test.mjs`, `sync.test.mjs` (transcripts), `hooks.test.mjs`, `agent-security*.test.mjs`. |

`test/helpers/stackTrees.mjs` (AG1) builds fixture projects in temp dirs from a JS spec. **No fixture
project is committed**: a committed `test/fixtures/next-app/package.json` would make `phd index` of
this repository detect phantom sub-projects.

### 8.2 Dashboard (`npm test`; every store-touching file runs on memory and, with `FIRESTORE_EMULATOR_HOST`, on the emulator — the `mcp.test.ts` preamble)

| File | Group | What it proves |
|---|---|---|
| `test/stacksRegistry.test.ts` (new, pure) | D1 | `registry.generated.ts` and `files.generated.ts` equal a fresh generation from `../the-phd-engineer` (skipped with a reason when that folder is absent, as cloud-docs does for its fixtures). Bundle ≤ 8 MB, each file ≤ 512 KB, every served skill has `SKILL.md`, no `devops/` key, no CSV or font. `FRAMEWORKS` holds the 13 legacy values with **unchanged labels**, plus the new ones in groups; `frameworkLabel` is unchanged for legacy values and passes unknown values through. `recommendSkills` compatibility: today's cases (`next` → nextjs; `erpnext` does not match `next`). `stacksForProject`: ecosystem from `source`, the Next.js + Tailwind + SDK case, floors (including `below`: `next` 14.x → caution), `anthropic-in-client`, the `unknownTech` filter (T3), `isStale` boundaries, Go rows matched through the library `url` (`https://pkg.go.dev/github.com/gin-gonic/gin` with name `gin`). **Bundle credential scan:** no file in `files.generated.ts` matches a T2 credential shape. Legacy labels `Frappe` and `React Native` unchanged. |
| `test/stacksSop.test.ts` (new, store) | D1 | Creating a project with each framework seeds the generic step at position 2, then each keyed step once, in order. The `rust` steps are byte-identical to today's. A project that already has SOP steps gets nothing. Every step is ≤ 600 characters. Every `sop` key named by a registry row exists in `sops.ts`, and every key in `sops.ts` is used. |
| `test/stacksRoutes.test.ts` (new, store) | D2 | In hosted mode with real minted tokens: `/api/stacks` gives 200 with a read token and 401 with no credential; `?project=` gives 404 for an unknown id; `recommended` contains `nextjs` for a project whose index lists `next`. `/api/stacks/skill`: `SKILL.md`, `versions`, `list` and a reference all answer. Every T1 input gets 404 or 400. An unknown skill gets 404. `claude-api` gets 404 with the built-in hint. Headers are `nosniff`, `content-security-policy: sandbox` and `private, max-age=300`. `?project=` accepts both the id and the ref. A write-scoped `PATCH` of `framework` (the "Use X as Built on" button) gets 403 with a read token. |
| `test/stacksBrief.test.ts` (new, store) | D2 | The §5.9 section appears for a Next.js project, stays ≤ 800 characters and follows the cut order. It is omitted when nothing is detected. **No pushed text appears** (T3): neither hostile names nor a well-formed `unknownTech` name such as `Elixir`; "No skill yet" names only registry rows. A stale skill shows `STALE`. `sopHash` is identical with and without the section. The whole brief stays within `TEXT_BUDGET`. |
| `test/mcp.test.ts` (edited) | D2 | `phd_stack_skills` and `phd_stack_skill` are listed for a read-only token and work. The header line is present, an unknown name gives `isError` with the file list, and output stays ≤ `MAX_RESULT_CHARS`. `phd_stack_skill` with a 70,000-character fixture file cuts on a line boundary with the "read on with from:" line, and `from: n+1` returns the rest. `phd_stack_skills` output contains no `unknownTech` name and no evidence string. The tool count and 20–700-character description rules still hold. |
| `test/typeAhead.test.ts` (new, pure) | D3 | `typeAheadIndex(options, query, from)`: prefix match on any word of the label (`fl` → Flutter, `.n` → C# / .NET, `rea` → React then React Native on a repeat), ignores case and diacritics, wraps around, returns −1 when nothing matches; group order is stable. |

**Browser check (D3, the house routine with screenshots):** New project → Built on (grouped list,
type-ahead, keyboard-only, a screen reader announcing the group); project Settings; the Stack tab
with detected stacks, skills, a stale badge, "No skill yet" and a caution. Each in light and dark,
and at a phone width.

### 8.3 Docs to update (all in group DX unless the owner is named)

| File | Change |
|---|---|
| `DASH/ARCHITECTURE.md` | New ADR (**the next free number at merge**; cloud-docs takes 016–019, and backup, deploy and local-data claim the following ones): "Stacks are data — one registry in the agent package drives detection, the *Built on* list, SOP seeds, skill recommendations, the brief and the routers; owned skills are dated and never mirrored." Context: A3; the sync wipe; stale Next.js advice. Consequences: one-row growth, generated files, the freshness layers. |
| `DASH/README.md` | Feature list: stack detection and stack skills; `npm run sync-stacks`. |
| `DASH/docs/cloud-contract.md` | New section: `GET /api/stacks`, `GET /api/stacks/skill`, the additive `context` fields, the two MCP tools, and the `## Stack skills` brief section with its budget. |
| `DASH/docs/ui-spec.md` | The grouped, type-ahead `Dropdown`; the Stack tab's four parts; the "Use … as Built on" button; the "Check before trusting" badge copy. |
| `DASH/src/lib/README.md` | Rows for `stacks/` and the changed `stackSkills.ts`, `frameworks.ts` and `sopSeed.ts`. |
| `DASH/src/lib/stacks/README.md` | **D1 creates it**: the generated files, the drift rule, how to add a stack. |
| `DASH/src/app/api/README.md`, `DASH/src/app/api/mcp/README.md` | The two routes (scope read) and the two tools. |
| `DASH/src/components/README.md`, `DASH/src/components/ui/README.md` | `Dropdown` groups and type-ahead; `ui/typeAhead.ts`. |
| `DASH/src/lib/guide.ts` | One `phd_guide` note: "Stack skills: phd_stack_skills / phd_stack_skill; a stale skill is a lead." |
| `AGENT/README.md` | "Stack support" section: families, `phd skills …`, freshness, adding a stack. |
| `AGENT/lib/README.md`, `AGENT/lib/commands/README.md` | Rows for `skillsManifest.mjs`, `stacksRegistry.mjs`, `skillFormat.mjs`, `stacks.mjs`, `skillsCheck.mjs` and `commands/skills.mjs`. |
| `AGENT/lib/index/README.md` | **AG1 owns it**: `manifests.mjs`, the new walk rules, registry-derived `tech.mjs`. |
| `AGENT/test/README.md` | Rows for the new or changed test files. |
| `AGENT/test/helpers/README.md` | **AG1 owns it**: a row for `stackTrees.mjs` (the helpers folder documents every helper). |
| `AGENT/stacks/README.md`, `AGENT/frappe/README.md` | **R0 and SG1 create them.** |
| `AGENT/the-phd-engineer-project-dashboard endpoints.md` | The two routes and two tools. |
| `ROOT/readme.md` | One line: native stack support plus the Claude API. |

---

## 9. BUILD GROUPS

Group ids are local to this plan. When the orchestrator schedules them next to cloud-docs (G1–G4),
deploy (G1–G10) and backup (G1–G9), it uses the prefix **`A3-`** (for example `A3-K0`, `A3-SG2`).
`AGENT/` = `the-phd-engineer/`, `DASH/` = `the-phd-engineer-project-dashboard/`, `ROOT/` = the
repository root.

**Preconditions for every group.**

1. The **cloud-docs build has merged** where a group edits a file cloud-docs also edits (named per
   group). Edits go **by anchor**, never by line number.
2. **One at a time** on files that deploy and backup also edit: `AGENT/SKILL.md`, `AGENT/package.json`,
   `AGENT/lib/install.mjs`, `AGENT/lib/commands/setup.mjs`, `AGENT/lib/commands/status.mjs`,
   `AGENT/bin/cli.mjs`, `DASH/src/lib/agentBriefing.ts`, `DASH/src/app/api/mcp/tools.ts`,
   `DASH/test/mcp.test.ts`, `DASH/package.json`, `DASH/src/lib/guide.ts` (cloud-docs, deploy and
   backup all add entries), `DASH/src/lib/skill/bundle.generated.ts` (cloud-docs' generated skill
   bundle — every plan that edits `SKILL.md` or `references/` must regenerate it), and every README
   and doc in DX. The second group to land rebases.
3. **K0 replaces deploy G8's foundation half.** K0 creates `skills.manifest.json`,
   `lib/skillsManifest.mjs` and the new `sync-skills.mjs` behaviour. Deploy G8 then only *appends* its
   `platform` family, its `installTopLevel` entries and its devops cross-link. If deploy G8 lands
   first, K0 becomes "apply amendments a–f of §6.2 to what G8 built", with the same file list. The
   backup design's `ops/` family joins the same manifest (deploy.md §6.2 note). If deploy has already
   added rows to `DASH/src/lib/stackSkills.ts` (deploy.md §9 asks to "coordinate on `sync-skills.mjs`
   and `stackSkills.ts`"), R0 turns each into a registry row or a `skills` entry in
   `stacks/registry.json`, because D1 turns `stackSkills.ts` into a re-export of the registry.
4. Every skill-writing group **re-checks each version on the day it writes the file** and sets
   `checked:` to that day. The values in §6.4 are leads from 2026-12-14 (Appendix A.3 shows several
   moved on that very day).
5. **The in-flight security round is committed first.** On 2026-12-14 the working tree held
   uncommitted changes to files this plan builds on — among them `AGENT/lib/safeFiles.mjs`,
   `AGENT/lib/index/tech.mjs` (the switch to `readOwnFile`, fact 6), `AGENT/lib/project.mjs`,
   `AGENT/lib/log.mjs`, `AGENT/lib/commands/status.mjs`, `AGENT/lib/commands/setup.mjs`,
   `AGENT/SKILL.md`, `DASH/src/proxy.ts` and `DASH/src/lib/auth/policy.ts` (read-only
   `git status`, review). No A3 group starts until that round is committed, so every group branches
   from a tree where `readOwnFile` is already used for detection. (Added in review.)

### Agent foundation

**K0 — Skill ownership: manifest, sync, install** (agent)

- Creates:
  - `AGENT/skills.manifest.json` — owned families `design`, `stacks` and `frappe`; `transferred: nextjs`;
    the seven design `installTopLevel` entries; `installOnRequest: ["stacks", "frappe"]`
  - `AGENT/lib/skillsManifest.mjs` — `loadManifest`, `ownedNames`, `topLevelNames`,
    `transferredNames`, `installOnRequestFamilies`
  - `AGENT/test/sync-skills.test.mjs`
- Modifies:
  - `AGENT/scripts/sync-skills.mjs` — deploy §6.2 item 4 a–g, plus this plan's amendments a–f
    (including d's owned-router wording);
    `"nextjs"` leaves the programming whitelist; the `stacks` header hook reads
    `stacks/registry.json` **if present** (so K0 does not wait for R0)
  - `AGENT/lib/install.mjs` — derived `BUNDLED_SKILLS`; manifest-driven `installBundledSkills`; new
    `installNamed(env, names, { root })` and `uninstallNamed(env, names | "all")` for AG2
    (`"all"` = installed names in `installOnRequest` families only, never the design skills);
    amendment g: `installSkill` removes `<dest>/<from>/<name>` for every `transferred` entry
  - `AGENT/lib/commands/setup.mjs` — `--refresh-families` uses the new sync; stacks and Frappe skills
    are **never** installed automatically
  - `AGENT/package.json` — `files` gains `skills.manifest.json`, `stacks/` and `frappe/`; `scripts`
    gains `"skills-check": "node scripts/skills-check.mjs"` (AG2 writes the file)
  - `AGENT/test/setup.test.mjs` (incl. the amendment g case)
- Needs: DX takes K0's README rows.
- Depends on: cloud-docs G3 (`setup.mjs`, `package.json`). Not on any other A3 group.

**R0 — Stack registry, skill-format parser, catalogue test** (agent; day 0)

- Creates:
  - `AGENT/stacks/registry.json` — every row of §3.2 and the full `skills` map: the 31 authored
    skills, the mirrored and design skills it names, and `claude-api` as `builtin`
  - `AGENT/stacks/README.md` (§6.7)
  - `AGENT/lib/stacksRegistry.mjs` (§5.1)
  - `AGENT/lib/skillFormat.mjs` — `parseSkillFrontMatter`, `readVersionsFile`, `legacyDate`; pure,
    zero dependencies
  - `AGENT/test/stacks-registry.test.mjs`
  - `AGENT/test/skills-catalogue.test.mjs`
- Needs: none. Every later group imports `stacksRegistry.mjs` or `skillFormat.mjs`, so R0 **freezes
  their exports and the registry shape on day 0**.
- Depends on: none.

**S1 — The PhD Engineer skill's own text** (agent)

- Creates:
  - `AGENT/references/stacks.md` (§6.6, the exact core text plus examples)
  - `AGENT/references/stack-skill-template.md` (§6.3 skeleton, with a `versions.md` template per §3.3)
- Modifies:
  - `AGENT/SKILL.md` — §5.10 items 1–4 by anchor; the front matter is **not** changed
- Needs: SZ generates the routers that the new table links to; SZ's integration test checks the links.
- Depends on: cloud-docs G3 (`SKILL.md`). Deploy G8 and backup G9 also edit `SKILL.md` (one at a time).

### Skill writing (each group: 4–6 skills; each skill = `.authored` + `SKILL.md` + the `references/*.md` named in §6.4 incl. `versions.md`)

Every SG group: follows §6.3 and the template text in this document (it need not wait for S1's file);
runs `node --test test/skills-catalogue.test.mjs` until green; touches **nothing outside its own
folders**; and sends its router blurbs to nobody (SZ generates them from the files).

**SG1 — Frappe family (6)** — `AGENT/frappe/README.md`, plus `AGENT/frappe/frappe-framework/`,
`frappe-bench-ops/`, `frappe-permissions-security/`, `frappe-ui-frontend/`, `erpnext-customisation/`,
`frappe-testing-ci/`. Depends on: R0 (test only).

**SG2 — Web frameworks and Node servers (5)** — `AGENT/stacks/nextjs/` (transferred: start from
`programming/nextjs`, then refresh per §6.4 #7, with the advisory table and floors re-checked on the
day), `AGENT/stacks/vue-nuxt/`, `AGENT/stacks/angular/`, `AGENT/stacks/svelte-sveltekit/`,
`AGENT/stacks/node-backend/`. **Deletes** `AGENT/programming/nextjs/` (the whole folder). Depends on:
R0 (test). **Merges after K0**: without K0 the next sync on the author's machine would mirror
`nextjs` back into `programming/`.

**SG3 — Web platform and desktop (5)** — `AGENT/stacks/html/`, `AGENT/stacks/css/`,
`AGENT/stacks/tailwindcss/`, `AGENT/stacks/javascript/`, `AGENT/stacks/electron/`. Depends on: R0 (test).

**SG4 — Mobile and the Claude API (5)** — `AGENT/stacks/react-native-expo/`,
`AGENT/stacks/flutter-dart/`, `AGENT/stacks/swift-ios/`, `AGENT/stacks/kotlin-android/`,
`AGENT/stacks/llm-api-integration/`. The Claude API skill sits here because its main risk (a key
inside a client app) is the mobile writers' daily concern. Its writer **invokes the built-in
`/claude-api` skill** to confirm the routing text and records no model id. Depends on: R0 (test).

**SG5 — Python, PHP and Ruby (5)** — `AGENT/stacks/python/`, `AGENT/stacks/django/`,
`AGENT/stacks/fastapi/`, `AGENT/stacks/php-laravel/`, `AGENT/stacks/ruby-rails/`. Depends on: R0 (test).

**SG6 — Systems and enterprise (5)** — `AGENT/stacks/java-spring/`, `AGENT/stacks/csharp-dotnet/`,
`AGENT/stacks/cpp/`, `AGENT/stacks/go/`, `AGENT/stacks/rust/` (`crate-map.md` routes into the mirrored
`programming/*-rust-lang` skills; it reads them and never edits them). Depends on: R0 (test).

**SZ — Routers and integration** (agent; last of the agent skill work)

- Creates:
  - `AGENT/references/stack-skills.md` (generated: `node scripts/sync-skills.mjs --family stacks --from-package`)
  - `AGENT/references/frappe-skills.md` (generated)
  - `AGENT/test/stacks-integration.test.mjs`
- Modifies: `AGENT/references/programming-skills.md` (regenerated with `--from-package`: `nextjs`
  gone, the §6.2 e cross-link added).
- Depends on: K0, R0, S1, SG1–SG6.

### Agent behaviour

**AG1 — Detection from manifests** (agent)

- Creates:
  - `AGENT/lib/stacks.mjs` (§5.2)
  - `AGENT/lib/index/manifests.mjs` (§5.3)
  - `AGENT/test/manifests.test.mjs`
  - `AGENT/test/stacks-detect.test.mjs`
  - `AGENT/test/helpers/stackTrees.mjs`
- Modifies:
  - `AGENT/lib/index/walk.mjs`, `AGENT/lib/index/tech.mjs` and `AGENT/lib/index/build.mjs` (§5.4)
  - `AGENT/lib/project.mjs` — `detectFramework` only, by anchor
  - `AGENT/lib/index/README.md`
  - `AGENT/test/helpers/README.md` — the `stackTrees.mjs` row
  - `AGENT/test/js-py-index.test.mjs` — the new `IGNORE` names stay out of `dirTree`/`features`
- Needs: R0's `stacksRegistry.mjs` and `registry.json`. AG1 sends its `lib/README.md` row to DX.
- Depends on: R0; cloud-docs G3 (`project.mjs`).

**AG2 — `phd skills`, freshness, CI** (agent)

- Creates:
  - `AGENT/lib/skillsCheck.mjs` (§5.5; re-exports R0's parsers)
  - `AGENT/lib/commands/skills.mjs`
  - `AGENT/scripts/skills-check.mjs`
  - `AGENT/test/skills-check.test.mjs`
  - `AGENT/test/skills-cli.test.mjs`
  - `ROOT/.github/workflows/skills-freshness.yml` (§5.11) — the repository is on github.com and has
    no `.github/` today, so AG2 creates the folder and the file. Re-resolve both action SHAs on the day.
- Modifies:
  - `AGENT/bin/cli.mjs` (`case "skills"` + the help block)
  - `AGENT/lib/commands/status.mjs` (the doctor line)
- Needs:
  - K0's `installNamed`/`uninstallNamed`, the manifest helpers and the `skills-check` npm script
  - R0's `skillFormat.mjs`
  - AG1's `detectStacks` and `skillPaths` (for `which`)
  - DX takes AG2's README rows
- Depends on: K0, R0, AG1; cloud-docs G3 (`cli.mjs`, `status.mjs`).

### Dashboard

**D1 — Generated registry, pure stack logic, SOP seeds** (dashboard)

- Creates:
  - `DASH/scripts/sync-stacks.mjs` — reads `../the-phd-engineer/stacks/registry.json` and the served
    families, validates with the agent's `validateRegistry`, writes both generated files
    deterministically, and fails over the caps
  - `DASH/src/lib/stacks/registry.generated.ts`, `DASH/src/lib/stacks/files.generated.ts`
  - `DASH/src/lib/stacks/index.ts` (§5.8)
  - `DASH/src/lib/stacks/files.ts` (§4.3; starts with `import "server-only"` like `sopSeed.ts` — Next
    supplies the module and `test/resolve-ts.mjs` stubs it — plus a test in `stacksRegistry.test.ts`
    that no `"use client"` file imports `files.ts` or `files.generated.ts`)
  - `DASH/src/lib/stacks/sops.ts` (§5.7)
  - `DASH/src/lib/stacks/README.md`
  - `DASH/test/stacksRegistry.test.ts`, `DASH/test/stacksSop.test.ts`
- Modifies:
  - `DASH/src/lib/stackSkills.ts` — re-exports `recommendSkills` and a derived `STACK_SKILLS` from
    `stacks/index.ts`, so `promptTemplate.ts`, `context/route.ts` and `StackTab.tsx` keep compiling
    unchanged
  - `DASH/src/lib/frameworks.ts` — `FRAMEWORKS` derived from the registry; its `FrameworkOption`
    interface gains an optional `group` (the `Option` interface in `Dropdown.tsx` is D3's);
    `frameworkLabel` keeps its signature
  - `DASH/src/lib/sopSeed.ts` — framework steps come from `sops.ts`; the generic step goes at
    position 2; the "only an empty SOP" RESTRICTION is kept word for word
  - `DASH/package.json` — script `"sync-stacks"`, same runner as `indexes`
- Build notes:
  - The generated files are **committed**. The Docker build context is the dashboard folder only, so
    the image never needs the agent folder.
  - After `next build`, confirm that the bundle is reachable from the standalone server (for example
    `grep -rl "stacks/nextjs/SKILL.md" .next/server`). **Verify at build.**
  - `files.generated.ts` is TypeScript, not JSON (§3.5): Node's type-stripping test runner and
    `test/resolve-ts.mjs` cannot import JSON without an import attribute.
  - **Final regeneration:** D1 runs `npm run sync-stacks` again after SG1–SG6, S1 and SZ have merged,
    and commits the two generated files. D1 is the only group that writes them. In the same step it
    runs cloud-docs' `npm run sync-skill` and commits `DASH/src/lib/skill/bundle.generated.ts`: S1 and
    SZ change `SKILL.md` and add `references/*.md`, and cloud-docs' drift test
    `test/skillBundle.test.ts` fails until that bundle is regenerated (review: the draft had no owner
    for this).
- Freezes on day 1: the `StackReport`, `StackSkill` and `STACK_REGISTRY` types, for D2 and D3.
- Depends on: R0; cloud-docs G1 (`DASH/package.json`, `scripts/sync-skill.mjs`); the final
  regeneration also on S1, SZ and SG1–SG6.

**D2 — Routes, MCP tools, brief** (dashboard)

- Creates:
  - `DASH/src/app/api/stacks/route.ts` and `DASH/src/app/api/stacks/skill/route.ts` (§4.1, §4.2)
  - `DASH/test/stacksRoutes.test.ts`, `DASH/test/stacksBrief.test.ts`
- Modifies:
  - `DASH/src/app/api/projects/[id]/context/route.ts` (§4.4, additive)
  - `DASH/src/app/api/mcp/tools.ts` (§4.5, two rows in the read table)
  - `DASH/src/lib/agentBriefing.ts` (§5.9; after the cloud-docs Docs section)
  - `DASH/test/mcp.test.ts`
- No change to `src/proxy.ts` or `src/lib/auth/policy.ts`: GET already requires `read`.
- Needs: D1's types and `stackBrief`. D2 sends its README rows to DX.
- Depends on: D1 (types frozen); cloud-docs G1 (all four modified files).

**D3 — UI: grouped type-ahead Dropdown, *Built on*, Stack tab** (dashboard)

- Creates: `DASH/src/components/ui/typeAhead.ts` (pure) and `DASH/test/typeAhead.test.ts`.
- Modifies:
  - `DASH/src/components/Dropdown.tsx` — optional `group` on options renders `role="group"`
    sections with a visible header; printable keys move the highlight using `typeAheadIndex`. All
    existing behaviour and ARIA is kept: one combobox, focus stays on the trigger.
  - `DASH/src/components/NewProject.tsx` and `DASH/src/components/project/ProjectForm.tsx` — pass the
    grouped options
  - `DASH/src/components/StackTab.tsx` — the four parts of §2.1, computed client-side with D1's pure
    `stacksForProject`; house `Badge`, `EmptyState` and panel styles; no emoji; the "Use … as Built on"
    button for signed-in people, using the existing `PATCH` (which enforces `write`; a 403 shows a
    toast). It gains the `framework` and `onChanged` props.
  - `DASH/src/components/project/CodeTab.tsx` — passes `framework` and `onChanged` to `StackTab`
    (review: the draft changed `StackTab`'s needs without its only caller)
- Needs: D1. D3 sends its README rows to DX.
- Depends on: D1.

### Documentation

**DX — Docs** (last). Modifies every file in §8.3 except the three READMEs created or owned by R0, SG1,
D1 and AG1. Depends on all other groups; it collects their README rows.

### Dependency graph

```text
cloud-docs merged ─┬─► K0 ─────────────────────────────┐
                   │                                    │
day 0 ─► R0 ───────┼─► SG1 SG2* SG3 SG4 SG5 SG6 ───────┼─► SZ ─┐
                   │                                    │        │
                   ├─► S1 ──────────────────────────────┘        │
                   ├─► AG1 ─► AG2 (also needs K0)                 │
                   └─► D1 ─┬─► D2                                 │
                           └─► D3          D1 final regen ◄───────┘
                                                     │
                                                     └─► DX (after everything)
  * SG2 merges only after K0.
```

Parallel lanes once R0 is in: SG1–SG6 (six writers) ∥ K0 ∥ S1 ∥ AG1 ∥ D1. Then AG2 ∥ D2 ∥ D3.
SZ and D1's final regeneration close the skill work. DX goes last.

### File-ownership check (no file in two groups)

| Contested file | Owner | Who else needs something from it |
|---|---|---|
| `AGENT/package.json` | K0 | AG2 (the `skills-check` script line — K0 adds it) |
| `AGENT/SKILL.md` | S1 | — (K0 does **not** touch it, unlike deploy G8) |
| `AGENT/scripts/sync-skills.mjs` | K0 | SZ runs it; R0's registry feeds its header hook |
| `AGENT/references/*-skills.md` routers | SZ | K0's renderer produces them |
| `AGENT/programming/nextjs/` | SG2 (deletes) | K0 (`transferred`) |
| `AGENT/lib/install.mjs` | K0 | AG2 calls `installNamed`/`uninstallNamed` |
| `AGENT/test/setup.test.mjs` | K0 | — |
| `AGENT/test/helpers/README.md`, `AGENT/test/js-py-index.test.mjs` | AG1 | — |
| `ROOT/.github/workflows/skills-freshness.yml` | AG2 | — (deploy G9 creates a different file, `ROOT/.github/workflows/dashboard-deploy.yml`, in the same new folder; whichever lands second only adds its file) |
| `AGENT/lib/README.md`, `lib/commands/README.md`, `test/README.md`, `README.md` | DX | rows from K0, R0, AG1, AG2 |
| `AGENT/lib/index/README.md` | AG1 | — |
| `DASH/src/lib/stacks/*.generated.*` | D1 | the SG groups and SZ (content), D2 and D3 (read) |
| `DASH/src/lib/README.md`, `src/app/api/README.md`, `src/app/api/mcp/README.md`, `src/components/README.md`, `src/components/ui/README.md` | DX | rows from D1, D2, D3 |
| `DASH/package.json` | D1 | — |
| `DASH/src/lib/skill/bundle.generated.ts` | cloud-docs G1 (creates); D1 (A3's final regeneration) | deploy and backup regenerate it too — one at a time (precondition 2) |
| `DASH/src/components/StackTab.tsx`, `DASH/src/components/project/CodeTab.tsx`, `DASH/src/components/Dropdown.tsx` | D3 | — |
| `DASH/src/lib/guide.ts` | DX | cloud-docs, deploy and backup also add entries (one at a time) |

---

## 10. Decisions made where the request was open

| # | Question | Default chosen | Why |
|---|---|---|---|
| 1 | Where the new skills live (A3 said "under programming/") | **Two owned families, `stacks/` and `frappe/`**, with `.authored` markers and manifest entries — not `programming/` with `authoredInMirrored` | `programming/` is a mirror that the sync prunes. A separate owned folder cannot be wiped by any sync path, the ownership is visible in the tree, and the router can be generated from the registry. `authoredInMirrored` stays available for deploy and backup. |
| 2 | One registry or several lists | **One JSON registry in the agent package** (`stacks/registry.json`); the dashboard **generates** TypeScript from it | The agent is zero-dependency and needs it at run time. The dashboard image is built from its own folder, so it gets committed generated files. Detection, labels, SOP keys, skills, cautions and routers can then never disagree. |
| 3 | Refresh `programming/nextjs` in place, or fork it | **Transfer** it to `stacks/nextjs` (a `transferred` manifest entry) | Refreshing a mirror is undone by the next sync. Two Next.js skills would compete for triggering. |
| 4 | Name of the Claude API skill | **`llm-api-integration`** | Two reasons. Skill names must not contain the reserved words `claude` or `anthropic` (Agent Skills rule, checked 2026-12-14 — the draft's `claude-api-integration` broke it). And `claude-api` is Claude Code's built-in skill; the same name would shadow it or be shadowed. |
| 5 | How much the Claude API skill says | **Architecture, keys, reliability, testing and platforms only**. Model ids, parameters and SDK signatures come from `/claude-api` or the live docs, and a test forbids model ids. | The person asked for "support Claude APIs". The SDKs released three times in six days around 2026-12-14. Hard-coded facts would be wrong within weeks. |
| 6 | Review windows | **30 days** for `nextjs` and `llm-api-integration`, **90** for `html` and `css`, **45** for the rest; mirrored skills are judged against **35 days** (their own "~5 weeks") | Matches each area's release and advisory cadence. |
| 7 | Next.js advisory floor | **16.x → 16.5.1, 15.x → 15.5.29** (latest and `backport` dist-tags; npm reports no advisory for either, checked 2026-12-14) | Several advisories cover `≤ 16.4.4` inclusive. 16.5.1 is the first release I could verify as clean, and the dashboard itself now runs it. |
| 8 | Size of the Frappe family | **Six skills**; Frappe HR folded into `erpnext-customisation`; Frappe UI separate | These follow how people actually work (build, operate, secure, front-end, ERPNext, test). HR shares ERPNext's customise-never-fork model. |
| 9 | Rust (already 16 deep skills) | **A thin `stacks/rust` entry skill** with a crate map into the mirrored skills | The deep skills are good and owned upstream. Users need one place to start and a dated versions file. |
| 10 | Stale mirrored skills (`react`, `typescript`, `nodejs`) | **Flag, don't fork** — `phd skills check` and the dashboard show them as stale; they are refreshed at the source | Forking all of them doubles maintenance. The person's own `~/.claude/skills` is their source of truth for those. |
| 11 | Stacks beyond the person's list | **Skills** for Kotlin/Android, Angular, Svelte, Go, PHP/Laravel, Ruby/Rails, Django, FastAPI and Node back-ends. **Rows only** (nearest skills plus the fallback) for Astro, Tauri, Qt and Unity. Further candidates are left to the one-row path: Solid, Remix/React Router, Deno/Bun, Kotlin Multiplatform, Elixir/Phoenix, Scala, Godot, Solidity. | These are the most common stacks by usage that were still missing. Rarer ones cost one row and are covered by the fallback protocol until they recur. |
| 12 | Framework precedence in mixed repositories | **Highest `rank` among rows matched at the root**; sub-folder stacks add skills and sub-project labels, never the root framework | A Laravel or Django project with front-end tooling is not a Node project (fact 7). Monorepos get their parts right through cloud-docs sub-projects. |
| 13 | New Firestore data | **None** — stacks are computed from the existing index plus the registry | No migration, nothing new to back up (the backup design's plan test stays green), and nothing goes stale in storage. |
| 14 | How the cloud reads skill text | **A separate server-only generated TypeScript bundle** (`files.generated.ts`, a typed object, not `as const`), not cloud-docs' `bundle.generated.ts`, and not JSON | About 5 MB with its own update cadence; loaded only when a stack tool runs; keeps file lists disjoint from cloud-docs G1. TypeScript because the dashboard's test runner (`node --experimental-transform-types` with `test/resolve-ts.mjs`) cannot import JSON without an import attribute — the draft's `files.generated.json` would have failed every test that loads it; cloud-docs made the same choice. |
| 15 | Online checks | **Off by default**; `phd skills check --online` and the weekly CI job only; `phd doctor` stays offline | Privacy (T7), speed, and behaviour that works offline and behind proxies. |
| 16 | Hooks | **No hook change** | Hooks must stay within a few seconds; the brief already carries the section. |
| 17 | Installing stack skills as top-level Claude Code skills | **Opt-in** (`phd skills install <name>` or `--detected`), never at `phd setup` | 31 more top-level descriptions would crowd the skill-listing budget (deploy §6.3 RULE). The brief and router already route Claude to them. |
| 18 | Test fixtures | **Built in temp dirs from a JS spec**, never committed as trees | Committed `package.json` fixtures would be indexed as phantom sub-projects of this repository. |
| 19 | 31 *Built on* values in one control | **Extend the house `Dropdown`** with groups and type-ahead, rather than adding a second combobox | House rule: one dropdown and no native `<select>`. The backup design's time-zone note shows the same need. |
| 20 | `AGENT/SKILL.md` description | **Not lengthened** (it already measures 1,357 characters) | The 1,024-character limit is part of the Agent Skills format (checked 2026-12-14, fact 9), so the current description is already over it, and cloud-docs §10.1 lengthens it further. Left open for cloud-docs G3 (Critic notes). |
| 21 | Tailwind-only sites | **Framework stays `vanilla`**; Tailwind adds skills | A3's explicit instruction. |
| 22 | When a skill and the live docs disagree | **The live docs win, and Claude says so in the log** | The only rule that stays true as stacks move. |
| 23 | Weekly freshness workflow | **Created by AG2** | The repository's `origin` is on github.com (checked read-only, 2026-12-14); it has no `.github/` yet, so AG2 creates it. `phd skills check --online` still works anywhere. |
| 24 | Group ids | **Local ids with an `A3-` prefix when scheduled** | The other designs reuse `G1…` and `S1…`. |
| 25 | Old majors with no floor (added in review) | **A `below` floor**: `npm:next` below 15 → "upgrade to 15.5.29 or later" | A floor keyed per major says nothing about 14.x and 13.x, which npm's bulk advisory lookup reported 26 and 34 advisories for on 2026-12-14. Those are exactly the projects that need the caution most. |
| 26 | Pushed names in the brief (added in review) | **None**: `unknownTech` goes to the Stack tab and `/api/stacks` only; the brief and `phd_stack_skills` use registry fields | A regex filter blocks markdown, not instructions: "Ignore the SOP" passes `/^[A-Za-z0-9][A-Za-z0-9 .+#/-]{0,39}$/`. The brief is read as instructions every session. |
| 27 | Native folders inside Flutter and React Native apps (added in review) | **`ownsDirs`** on the `flutter` and `react-native` rows | Every Flutter app has `linux/CMakeLists.txt`, `windows/CMakeLists.txt`, `android/…/AndroidManifest.xml` and `ios/Runner.xcodeproj`; without this every Flutter app would also be recommended C++, Kotlin/Android and Swift skills and gain phantom sub-projects. Capacitor/Ionic are left to a later row (Critic notes). |
| 28 | Python web framework label (added in review) | **"FastAPI / Flask / Litestar"** for the `fastapi` row | The row's dependencies already listed Flask and Litestar; a label naming only FastAPI misleads a Flask project. |
| 29 | Legacy *Built on* labels (added in review) | **Kept exactly** (`Frappe`, `React Native`, …) | Projects store only the id, but tests and screenshots pin the labels, and `frameworkLabel` must not change for stored values. |

---

## Appendix A — How the versions were checked (2026-12-14)

### A.1 Endpoints (all read-only GETs, except npm's advisory lookup, which is a read-only POST query)

| Ecosystem | Endpoint used | Reached from this session |
|---|---|---|
| npm | `npm view <pkg> version` / `dist-tags --json` (registry.npmjs.org) | yes |
| npm advisories | `POST registry.npmjs.org/-/npm/v1/security/advisories/bulk` with `{ "<pkg>": ["<version>"] }` | yes |
| PyPI | `https://pypi.org/pypi/<name>/json` → `info.version` | yes |
| crates.io | `https://crates.io/api/v1/crates/<name>` → `crate.max_stable_version` (generic User-Agent) | yes |
| Go | `https://proxy.golang.org/<module>/@latest` | yes (`go.dev/dl` was **not** reachable; the Go release came from the toolchain module list on the proxy) |
| Maven Central | `https://repo1.maven.org/maven2/<g>/<a>/maven-metadata.xml` → `<release>` | yes (`search.maven.org` was **not** reachable) |
| Google Maven | `dl.google.com/android/maven2` | **no** → AGP and Compose BOM are "verify at build" |
| pub.dev | `https://pub.dev/api/packages/<name>` → `latest.version` | yes |
| NuGet | `https://api.nuget.org/v3-flatcontainer/<id>/index.json` (the source of "latest"; the registration index `/v3/registration5-semver1/<id>/index.json` lags — see A.3) | yes (the search host with verified owners was **not** reachable) |
| Packagist | `https://repo.packagist.org/p2/<vendor>/<name>.json` | yes |
| RubyGems | `https://rubygems.org/api/v1/gems/<name>.json` | yes |
| Language and platform releases (CPython, PHP, Flutter/Dart, Swift/Xcode, .NET, Frappe v16) | web search summaries | marked **web 2026-12-14** in §6.4 |
| GitHub Actions SHAs | `git ls-remote` on the public action repositories | yes (matches deploy.md §4.5) |

`phd skills check --online` (§5.5) uses exactly these registry endpoints. Its `REGISTRIES` table is
this appendix in code.

### A.2 The Next.js advisories (re-run 2026-12-14)

The bulk query for `next@16.2.10` returned the 25 advisories in the §6.4 #7 table, including the three
A3 names: **GHSA-6gpp-xcg3-4w24** (high, Middleware/Proxy bypass, `>=16.0.0 <16.2.11`),
**GHSA-m99w-x7hq-7vfj** (high, Server Actions DoS, `>=16.0.0 <16.2.11`) and the SSRF one,
**GHSA-89xv-2m56-2m9x** (high, SSRF in Server Actions on custom servers, `>=16.0.0 <16.2.11`).
GHSA-p9j2-gv94-2wf4 and GHSA-cjq9-62q9-8jv4 are further SSRFs. The same query for `next@16.5.1`,
`next@15.5.29` and `react`/`react-dom@19.3.1` returned `{}` (no advisory).

### A.3 Re-check late on 2026-12-14 — the drift that justifies the design

A second pass a few hours after the first found these values had already moved. §6.4 now carries the
newer ones:

| Package | First pass | Re-check |
|---|---|---|
| npm `@anthropic-ai/sdk` | 1.20.0 | **1.21.0** (published 2026-12-14) |
| npm `@anthropic-ai/claude-agent-sdk` | 0.3.346 | **0.3.347** |
| PyPI `anthropic` | 2.20.0 | **2.21.0** |
| Maven `com.anthropic:anthropic-java` | 3.21.0 | **3.22.0** |
| RubyGems `anthropic` | 2.20.0 | **2.21.0** |
| Packagist `anthropic-ai/sdk` | v1.20.0 | **v1.21.0** |
| PyPI `fastapi` | 0.168.0 | **0.168.1** |

Unchanged on re-check: `next` 16.5.1 (`backport` 15.5.29), `django` 6.1.4, `tokio` 1.54.2,
`flutter_riverpod` 3.5.0, `Microsoft.EntityFrameworkCore` 11.0.1, `laravel/framework` v13.46.0,
`rails` 8.1.4.1, `spring-boot` 4.2.0, `golang.org/x/vuln` v1.11.0, `frappe-ui` 1.3.0, `frappe-bench`
5.31.1, `expo` 58.1.3, `@sveltejs/kit` 3.5.3, `@angular/core` 22.3.3, `tailwindcss` 4.3.5, `electron`
45.7.0, `vue` 3.5.47, `nuxt` 4.7.1, `react-native` 0.89.0, `uv` 0.13.15, `ruff` 0.17.7,
`kotlin-stdlib` 2.5.0, `anthropic-sdk-go` v1.84.0.

Review pass (same day): NuGet `Anthropic` had moved again — the flat container lists **13.21.0**
while `registration5-semver1` and `registration5-gz-semver2` still top at 13.20.0. §6.4 #31 now says
13.21.0, and `REGISTRIES` reads NuGet's flat container (§5.5).

**Consequence for the build:** every SG group re-checks on the day it writes (§9 precondition 4), and
the `llm-api-integration` skill records packages only, with a 30-day window.

---

## Critic notes

An adversarial review on 2026-12-14. The repository was only read: file reads, plus `git status`,
`git show HEAD:` and `git remote -v` run with `--no-optional-locks`. External checks were read-only:
npm, PyPI, crates.io, Maven Central, RubyGems, Packagist, pub.dev, the Go proxy, NuGet, npm's bulk
advisory query, `git ls-remote` on the two action repositories, the platform.claude.com Agent Skills
best-practices page, and nodejs.org. No credential was asked for, printed or written.

### What was verified and held

- Every version in §6.4 and Appendix A was re-queried on 2026-12-14 and matched, **except NuGet
  `Anthropic`** (see below). This includes next 16.5.1, the backport 15.5.29, React 19.3.1, Expo
  58.1.3, Django 6.1.4, tokio 1.54.2, Spring Boot 4.2.0, Rails 8.1.4.1, Laravel v13.46.0,
  anthropic-sdk-go v1.84.0 and the SDKs in A.3.
- npm's bulk advisory lookup returned none for `next@16.5.1` or `next@15.5.29`. The saved 16.2.10 result
  matches the A.2 table.
- Both action SHAs match their tags.
- These codebase claims hold:
  - 18 `dangerouslySetInnerHTML`
  - the 11 `stackSkills.ts` rows and 13 `FRAMEWORKS`
  - `TEXT_BUDGET` 9,500
  - `MAX_RESULT_CHARS` 60,000
  - the proxy scope rules
  - `installBundledSkills` marker semantics
  - the `sync-skills.mjs` `rmSync`
  - the 1,357-character `SKILL.md` description

### Changes made (by section)

1. **Skill name.** `claude-api-integration` → `llm-api-integration` everywhere: 15 places, decision 4,
   and the naming rule in §6.1.
   - Why: Agent Skills names must not contain `claude` or `anthropic`.
   - Also: the catalogue test now enforces the reserved words, and every description must have no
     `<` or `>`.
2. **§0 facts corrected:**
   - Fact 3: 41 mirrored skills are dated 2026-07-14..19 and 19 are undated; the draft said otherwise.
   - Fact 6: there are 29 TECH names, not 31. Go libraries are pushed under the last path segment,
     with the module path only in `url`. The working tree already moved `detectTech` and
     `detectLibraries` to `readOwnFile`.
   - Fact 8: `recommendSkills` also feeds `promptTemplate.ts`.
   - Fact 9: the sources for the description limit are now cited.
3. **§2:**
   - Added a Next 13/14 caution example.
   - The "Use X as Built on" button is shown to signed-in people. PATCH enforces `write`, and a 403
     shows a toast. The button does not seed the SOP.
   - `StackTab` needs `framework` and `onChanged`, so `CodeTab.tsx` (D3) passes them.
   - `uninstall --all` is limited to `installOnRequest` families, so the design skills, which carry
     the same `.phd-bundled` marker, survive.
   - The check and doctor sample counts are corrected.
   - All project-derived CLI output goes through `printable()`.
4. **§3 registry:**
   - Added a `below` floor (`next` < 15 → 15.5.29), because per-major floors were silent for majors
     with 26–34 open advisories.
   - Added `ownsDirs` on `flutter` and `react-native`, so native folders no longer add C++, Kotlin or
     Swift skills or phantom sub-projects. Precedence examples are added.
   - The validator takes families from `skills.manifest.json`, so deploy's `platform` and backup's
     `ops` families validate.
   - Go rows match on `url`.
   - Legacy labels are kept exactly. The `fastapi` row is labelled "FastAPI / Flask / Litestar", and
     its SOP step (§5.7) now fits all three.
   - Mirrored skills get a 35-day window.
   - The served bundle is a typed `files.generated.ts`, not JSON. Node's test loader cannot import
     JSON without an import attribute.
   - Caps:
     - a separate stack-manifest counter, so a monorepo cannot starve the Cargo scan
     - an `lstat` before `readOwnFile`, which has no cap of its own
     - the brief carries no pushed names
     - mirrored files get no 56 KB guarantee, so `phd_stack_skill` gains `from` paging
5. **§4:**
   - `/api/stacks/skill` sends `content-security-policy: sandbox` (house rule).
   - `?project=` accepts an id or a ref.
   - `files.ts` uses `import "server-only"`. The draft wrongly said the module was unavailable.
   - The `phd_stack_skills` output is built from registry fields only.
6. **§5 agent:**
   - The `below`-floor rule is added to the algorithm.
   - Library URLs come from fixed per-ecosystem templates, and are `null` for SwiftPM, vcpkg and
     Conan.
   - Reads are `lstat` then `readOwnFile` (`canRead(fileState())` was the wrong API).
   - These are never read: `[[tool.poetry.source]]` and PEP 508 `@ url`.
   - Pushed-name rules are set per ecosystem.
   - The walk collects `requirements*.txt`, `libs.versions.toml` and `Directory.Packages.props`.
   - The `IGNORE` side effect on the tree is documented.
   - `NODE_USE_ENV_PROXY` versions are corrected: v22.21.0 or v24.0.0+, and none on Node 18/20.
   - NuGet "latest" is read from the flat container.
   - `docs:` URLs are never fetched.
   - `unknownTech` is kept out of the brief and the MCP output.
   - The CI workflow is now created (the repository is on GitHub), with a note on the 60-day
     inactivity rule.
7. **§6:**
   - Amendment d: owned-family routers say the package is the source of truth. `sync-skills.mjs`
     hard-codes "prefer that copy" for every family today.
   - New amendment g: `installSkill` prunes transferred skills (`programming/nextjs`) from the
     installed copy. It never deletes anything today.
   - Descriptions are in the third person, with no XML.
   - NuGet `Anthropic` → **13.21.0**. The flat container lists it; the registration index lags at
     13.20.0.
8. **§7:**
   - Updated threats:
     - T2: the credential scan now covers every served file, including the mirrored and vendored
       families, at generation time and in tests.
     - T3, T4, T5, T6, T10, T13 and T15 now match the changes above.
     - T19: the `uninstall --all` restriction.
   - Added T20: terminal escape injection.
9. **§8:** about 25 new test assertions:
   - the `below` floor and `ownsDirs` cases
   - Cargo not starved
   - an oversize manifest is skipped unread, and a link to an untracked file is not read
   - token-bearing Poetry and PEP 508 URLs
   - reserved words and no XML in descriptions
   - `printable()` on hostile names
   - `uninstall --all` keeps the design skills
   - the installed copy loses `programming/nextjs`
   - Go `url` matching
   - the bundle credential scan
   - the brief and MCP output carry no pushed text
   - `from` paging
   - the CSP header
   - a 403 on PATCH for a read token
   - the `IGNORE` tree pin
   - `AGENT/test/helpers/README.md` is added to the docs.
10. **§9:**
    - New precondition 5: the uncommitted security round, which touches `safeFiles.mjs`, `tech.mjs`,
      `project.mjs`, `log.mjs`, `status.mjs`, `setup.mjs`, `SKILL.md`, `proxy.ts`, `policy.ts` and
      others, lands first.
    - `guide.ts` and cloud-docs' `bundle.generated.ts` join the one-at-a-time list.
    - Deploy's `stackSkills.ts` rows move into the registry.
    - K0 gains the install prune.
    - AG1 gains `test/helpers/README.md` and `js-py-index.test.mjs`.
    - AG2 creates the workflow unconditionally.
    - D1 changes:
      - `.ts` bundle
      - `FrameworkOption`, not `Option`
      - `import "server-only"`
      - its final regeneration also runs `npm run sync-skill`, because S1/SZ would otherwise break
        cloud-docs' `skillBundle.test.ts`, and the draft gave that file no owner
    - D3 gains `CodeTab.tsx`.
    - The ownership table gained 6 rows.
11. **§10:**
    - Decisions 4, 6, 14, 20 and 23 are updated.
    - Decisions 25–29 are added: the `below` floor, no pushed names in the brief, `ownsDirs`, the
      Flask label, and the legacy labels.
12. **Appendix A:** A.1 names the NuGet flat container as the source of "latest", and A.3 records the
    13.20.0 → 13.21.0 move.

### Left open

- **`AGENT/SKILL.md` description is 1,357 characters**, above the 1,024 limit, and cloud-docs §10.1
  lengthens it further. Owner: cloud-docs G3. This plan does not touch the front matter.
- **React Server Components floors.** Only `next` has floors. Advisories on `react-server-dom-*` and
  `react`/`react-dom` should get rows too. Re-check at build.
- **`IGNORE` additions** (`obj`, `.output`, `.build`, …) also hide real source folders with those names
  from `dirTree` and `features`. Accepted for now and pinned by a test. Revisit if a project reports it.
- **Bundling the ~5 MB `files.generated.ts`:**
  - standalone output tracing of the dynamic import
  - Turbopack build time and memory
  - `tsc` time on a 5 MB object
  All three are still "verify at build" (§9 D1 build notes).
- **NuGet `Anthropic` owner.** The verified owner is still unconfirmed, because the search host was
  unreachable.
- **Google Maven versions** (AGP, Compose BOM). The host was unreachable, so verify at build.
- **Capacitor/Ionic and other hybrid shells.** Their `android/` and `ios/` folders are not covered by
  `ownsDirs` until rows for them exist.
- **Brief placement.** `agentBriefing.ts` cuts from the end when over `TEXT_BUDGET`. A new ≤ 800-character
  section after the SOP and Docs can push later sections out. D2's budget test proves the total, not
  which section is lost. Agree the cut order with cloud-docs.
- **Web-only facts** remain marked **web 2026-12-14**: Frappe v16.60, PHP 8.6, Flutter 3.50, Swift
  6.4, CPython 3.15.1 and .NET 11. The same applies to GitHub's 60-day rule for scheduled workflows.
- **Installed copy hygiene beyond `transferred`.** `installSkill` still never removes other files
  dropped between package versions. This is pre-existing behaviour, outside A3's scope.
- **Scopes are workspace-wide.** `?project=` adds no per-project isolation. This is unchanged from
  today's model, and noted only so nobody reads T12 as a new boundary.
