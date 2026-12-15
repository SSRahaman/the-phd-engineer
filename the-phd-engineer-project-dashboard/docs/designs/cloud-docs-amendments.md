# Amendments to SPEC.md (from the person, after the design pass started)

## A1. Component docs stay a hard SOP rule — and stay next to the code

The person's words: "in the SOP this should exist: every component should have an .md file that gives a new
developer understanding of the specific module or folder or code file."

Decision (stated to the person; they may redirect):
- **Rule (SOP + SKILL.md §3, step 1, unchanged in force):** every folder/module carries a `README.md` overview;
  every non-trivial code file/component gets its own `.md` beside it (e.g. `PeopleTab.md` next to `PeopleTab.tsx`),
  or a section in its folder's README when that is clearer. Written for a NEW developer: what it does, why it
  exists, what it connects to (with paths), how to change it safely, the load-bearing rules.
- **Location: in the repository, next to the code.** They are small text, never the 100 MB problem; a new developer
  sees them on clone; GitHub renders them. Only BULKY documentation moves to the cloud project: user & dev guides,
  ADRs, design notes, research, generated references, .docx/.pdf, screenshots and images.
- **Mirror to the cloud (read-only there):** the device agent sends these component `.md` files (bounded: only `.md`
  next to code, each <= 256 KB, total per sync bounded, no symlinks out of the checkout) so the project's cloud Docs
  shows them under a read-only `code/` view and Claude in a cloud session / claude.ai can read them through the
  dashboard without a checkout. Edits happen in the repo, not in the cloud copy.
- **The repo-docs guard (PreToolUse hook) must ALLOW:** `README.md` anywhere, a `<name>.md` beside a code file of the
  same base name, `CLAUDE.md`, `AGENTS.md`, `.claude/**`, LICENSE/CHANGELOG/CONTRIBUTING/SECURITY, `.github/**`.
  It stops only new bulky documentation in the repo (a `docs/` or `documentation/` tree, `.docx`, `.pdf`, images
  under a docs folder, long-form guides) and tells Claude to write it to the cloud project instead.
- The SOP digest line and the session-start brief must state both halves: component `.md` beside the code (always),
  long-form docs in the cloud project.

## A2. The PhD Engineer skill bundles UI/UX Pro Max by default (done by the orchestrator, not a build group)

The person: "This skill includes by default https://github.com/nextlevelbuilder/ui-ux-pro-max-skill in the app."

Checked: MIT licence (Copyright (c) 2024 Next Level Builder); upstream commit dc798091282c826f85948d65968ac75492e62b9d,
version 2.15.0. The plugin's skills root is `.claude/skills/` with 7 skills: ui-ux-pro-max (3.9 MB, CSV data + Python
search), ui-styling (5.8 MB, mostly canvas fonts), design, design-system, brand, banner-design, slides (~11 MB total).
Scripts: local helpers; `design/scripts/logo|icon/generate.py` call third-party image APIs (Gemini, AtlasCloud, MuAPI,
UberLLM) only when their API keys are set, reading `.env` from the skill folder, `~/.claude/skills/.env`, `~/.claude/.env`.

Plan:
- Vendor all 7 into `the-phd-engineer/design/<skill>/` (a new family next to devops/, programming/, databases/), keeping
  CSV data and fonts, excluding `scripts/tests/`. Keep the MIT licence: `design/LICENSE.ui-ux-pro-max` + `design/VENDORED.md`
  (upstream URL, commit, version, date, what was excluded, how to refresh).
- `scripts/vendor-design-skills.mjs <path to an upstream checkout>`: regenerates `design/` and the router; never runs
  upstream code. sync-skills.mjs only rmSyncs its own families, so `design/` survives `phd setup`.
- Router `references/design-skills.md` (same shape as the other routers: read the router, then ONE file).
- SKILL.md: companion-skills table row for UI/UX/visual design → the router; a rule that any work that changes how
  something looks, feels or is interacted with consults ui-ux-pro-max first (priority table, pre-delivery checklist),
  while the project's own UI philosophy, palette and house components win when they conflict.
- `phd setup`: also install `ui-ux-pro-max` as a top-level skill (~/.claude/skills/ui-ux-pro-max) so Claude Code triggers it
  natively — only if the person has no skill of that name already (never overwrite theirs).
- Dashboard `src/lib/stackSkills.ts`: a STACK_SKILLS row for ui-ux-pro-max matching UI stacks (react, next, vue, nuxt,
  svelte, astro, angular, tailwind, shadcn, flutter, swiftui, react native, jetpack compose, laravel, three).
- The cloud skill-serving work (cloud projects) must include the design family in what it can serve on demand.

## A3. Native support for every common stack, future-proof (person's 4th and 5th messages)

The person: "PhD engineer should native support Frappe framework eco system; Next js latest practice and fix
vulnerability; React native; Rust; Python; CSS; Tailwind; HTML css; Java; Vanilla js; Vue js; Flutter; Swift; Electron;
C++; C#. If any left add that as well, make it future proof and a real PhD engineer assistant." Then: "Also it can
support claude apis."

What "native support" means here (both halves):
1. **Skill side** — a bundled, expert stack skill per stack (SKILL.md + references/<topic>.md, the same shape as
   programming/nextjs and programming/react: idioms, project structure, testing, security, performance, tooling, and a
   dated "current versions and what changed" file with a rule to check the live docs/changelog before trusting it).
   Already bundled: Rust (16), Zig (11), TypeScript, Node (2), React, Next.js, AI gateway; databases (5); devops (25).
   To add (each its own skill folder under programming/, or frappe/ for the Frappe family):
   Frappe ecosystem (framework, ERPNext, HRMS, Frappe UI, bench/deploy, testing, security — a family of several),
   Next.js refresh (16.x current practice + the security advisories), React Native (+Expo), Python (+Django,
   FastAPI, packaging/uv), CSS (modern CSS), Tailwind CSS v4, HTML (semantics, accessibility, forms), Java (+Spring
   Boot), Kotlin/Android, vanilla JavaScript (browser platform APIs), Vue (+Nuxt), Angular, Svelte/SvelteKit,
   Flutter/Dart, Swift/SwiftUI (+iOS), Electron (security model!), C++ (modern C++, CMake), C#/.NET (ASP.NET Core,
   MAUI), Go, PHP/Laravel, Ruby/Rails, SQL-side items stay in databases/, and **Claude API** (the Anthropic SDKs,
   Messages API, tool use, MCP, caching, Managed Agents vs Agent SDK; it routes to Claude Code's built-in
   `/claude-api` skill and the live docs rather than copying them — that area changes monthly).
   Routers: programming-skills.md regenerated; a new frappe-skills.md if the Frappe family is its own folder.
2. **Dashboard side** — data-driven stack registry so a new stack is one table row:
   - src/lib/frameworks.ts FRAMEWORKS gains the stacks (vue, nuxt, angular, svelte, flutter, swift, kotlin, java,
     csharp, cpp, electron, php/laravel, ruby/rails, tailwind-only sites stay "vanilla"...).
   - src/lib/stackSkills.ts STACK_SKILLS rows for every new skill (and ui-ux-pro-max for UI stacks, claude-api for
     @anthropic-ai/sdk / anthropic / claude-agent-sdk).
   - the agent's lib/index/tech.mjs TECH/DEP_MAP/KNOWN_FRAMEWORK detect them from manifests: pubspec.yaml, Package.swift
     / *.xcodeproj, build.gradle(.kts)/pom.xml, *.csproj/*.sln, CMakeLists.txt, composer.json, Gemfile, go.mod,
     pyproject/requirements, electron in package.json, vue/nuxt/angular/svelte deps, tailwindcss, Anthropic SDKs.
   - SOP seeds per framework (lib/sopSeed) where a stack has load-bearing steps (Electron security, Frappe migrate).
3. **"Next.js latest practice and fix vulnerability" in the dashboard itself:** npm audit today: 52 (2 critical,
   43 high, 7 moderate). next 16.2.10 is critical (GHSA-6gpp-xcg3-4w24 Middleware/Proxy bypass with Turbopack,
   GHSA-m99w-x7hq-7vfj Server Actions DoS, an SSRF); tiptap <=3.30.4 (GHSA-j95f-988m-3j2f ReDoS, GHSA-cp6q-959q-f8rh
   __proto__ attribute), prosemirror-view <1.42.3 paste XSS, zod <4.6.6, postcss, sharp, nanoid(<3.3.18 transitive),
   cross-spawn, js-yaml, brace-expansion, minimatch, source-map-js, typescript-eslint. Upgrade to next 16.5.1 (latest),
   eslint-config-next 16.5.1, react/react-dom 19.3.1, tiptap latest 3.x, zod latest 4.x, then npm audit fix / overrides
   for transitive ones; re-run every test incl. secLimits (uses next/dist/server/body-streams internals) and the
   bodyGuard; rebuild the image; re-run browser checks. Do this right after round two is committed.
