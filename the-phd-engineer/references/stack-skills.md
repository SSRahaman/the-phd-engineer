# Stack expertise: languages, frameworks and platforms — skills written in this package

5 skills live in [`stacks/`](../stacks/).

This package is the source of truth for these skills. If a same-name copy exists in
`~/.claude/skills`, compare the `checked:` dates in both `references/versions.md` files and say
which you used.

## Read this file, then ONE topic

This is a **router**. Find the skill, pick the **one topic file** whose line describes what you
need, and open only that path. Open a skill's own `SKILL.md` for its overall conventions.

## Which skill for which stack

The rows come from `stacks/registry.json`. Read a stack's skills in the order given. A skill marked
_not written yet_ has no folder in this package: use the nearest ones instead, and say so.

| Stack | Skills, in reading order | Nearest, when its own are not written |
|---|---|---|
| Frappe (`frappe`) | `frappe-framework` _(not written yet)_, `frappe-bench-ops` _(not written yet)_, `frappe-permissions-security` _(not written yet)_, `frappe-ui-frontend` _(not written yet)_, `frappe-testing-ci` _(not written yet)_, `python` _(not written yet)_, `databases/mariadb-best-practices` | — |
| Laravel (`laravel`) | `php-laravel` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Ruby on Rails (`rails`) | `ruby-rails` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Django (`django`) | `django` _(not written yet)_, `python` _(not written yet)_ | — |
| FastAPI / Flask / Litestar (`fastapi`) | `fastapi` _(not written yet)_, `python` _(not written yet)_ | — |
| Flutter (`flutter`) | `flutter-dart` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Rust (`rust`) | `rust` _(not written yet)_ | — |
| Electron (`electron`) | `electron` _(not written yet)_, `javascript` _(not written yet)_, `programming/typescript`, `design/ui-ux-pro-max` | — |
| React Native (`react-native`) | `react-native-expo` _(not written yet)_, `programming/react`, `programming/typescript`, `design/ui-ux-pro-max` | — |
| Next.js (`nextjs`) | `stacks/nextjs`, `programming/react`, `programming/typescript`, `design/ui-ux-pro-max` | — |
| Nuxt (`nuxt`) | `vue-nuxt` _(not written yet)_, `programming/typescript`, `design/ui-ux-pro-max` | — |
| Angular (`angular`) | `angular` _(not written yet)_, `programming/typescript`, `design/ui-ux-pro-max` | — |
| Svelte / SvelteKit (`svelte`) | `svelte-sveltekit` _(not written yet)_, `programming/typescript`, `design/ui-ux-pro-max` | — |
| Astro (`astro`) | — | `html`, `css`, `javascript`, `typescript`, `ui-ux-pro-max` |
| Vue (`vue`) | `vue-nuxt` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Swift / iOS (`swift`) | `swift-ios` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Kotlin / Android (`kotlin`) | `kotlin-android` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Java / Spring (`java`) | `java-spring` _(not written yet)_ | — |
| C# / .NET (`csharp`) | `csharp-dotnet` _(not written yet)_ | — |
| Go (`go`) | `go` _(not written yet)_ | — |
| C++ (`cpp`) | `cpp` _(not written yet)_ | — |
| Zig (`zig`) | `programming/build-system-zig-lang` | — |
| React (`react`) | `programming/react`, `programming/typescript`, `design/ui-ux-pro-max` | — |
| Node.js (`nodejs`) | `programming/nodejs`, `stacks/node-backend`, `programming/typescript` | — |
| PHP (`php`) | `php-laravel` _(not written yet)_ | — |
| Ruby (`ruby`) | `ruby-rails` _(not written yet)_ | — |
| Python (`python`) | `python` _(not written yet)_ | — |
| JavaScript (`javascript`) | `javascript` _(not written yet)_, `programming/nodejs` | — |
| HTML / CSS / JS (`vanilla`) | `stacks/html`, `stacks/css`, `javascript` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Other (`other`) | — | — |
| TypeScript (`typescript`) | `programming/typescript` | — |
| Tailwind CSS (`tailwind`) | `stacks/tailwindcss`, `stacks/css`, `design/ui-ux-pro-max` | — |
| Claude API (`claude-api`) | `llm-api-integration` _(not written yet)_, `claude-api` (built into Claude Code) | — |
| Other LLM providers (`ai-gateway`) | `programming/ai-model-gateway` | — |
| Tauri (`tauri`) | `rust` _(not written yet)_, `programming/gui-frameworks-rust-lang` | `html`, `css`, `javascript` |
| Qt (`qt`) | `cpp` _(not written yet)_ | — |
| Unity (`unity`) | `csharp-dotnet` _(not written yet)_ | — |
| PostgreSQL (`postgres`) | `databases/postgresql` | — |
| MariaDB / MySQL (`mariadb`) | `databases/mariadb-best-practices` | — |
| MongoDB (`mongodb`) | `databases/mongodb` | — |
| Supabase (`supabase`) | `databases/supabase` | — |
| Vector DB (`vector`) | `databases/chromadb` | — |
| Google Cloud (`gcp`) | `devops/gcp-serverless-cloudrun-functions-devops` | — |
| Kubernetes / GKE (`kubernetes`) | `devops/gcp-gke-kubernetes-devops` | — |
| Terraform / IaC (`terraform`) | `devops/gcp-iac-terraform-config-connector-devops` | — |

## The skills

### Web frameworks

#### `nextjs`

Use this when building, reviewing, upgrading or securing a Next.js application: the App Router (the app/ directory, React Server Components, 'use client' and 'use server', layouts, pages, Route Handlers, Server Actions), Cache Components…

_Topics — open only what you need:_
  - `stacks/nextjs/references/app-router-and-routing.md` — **Next.js — App Router file conventions, routing and navigation**: This page lists the special files of the app/ directory, the folder syntax for every routing shape, how params reach a component in version 16, and…
  - `stacks/nextjs/references/config-turbopack-and-security.md` — **Next.js — configuration, Turbopack, environment variables, security headers and debugging**: This page covers the next.config options you reach for most, what the move to Turbopack means for a build, the line between server and browser…
  - `stacks/nextjs/references/optimization-metadata-and-seo.md` — **Next.js — images, fonts, scripts, CSS, metadata and SEO**: This page covers the built-in components that protect loading speed and layout stability, what version 16 changed in next/image, and the file…
  - `stacks/nextjs/references/pages-router-and-migration.md` — **Next.js — the Pages Router, static exports and moving to the App Router**: This page is for keeping a pages/ application healthy, for deciding whether a static export fits, and for moving routes to the App Router one at a…
  - `stacks/nextjs/references/proxy-and-request-boundary.md` — **Next.js — proxy.ts and where the request boundary really is**: This page says what proxy.ts (the file that was middleware.ts) is for, what it must not be trusted to do, how its matcher works, and where…
  - `stacks/nextjs/references/rendering-data-and-caching.md` — **Next.js — rendering, data fetching and the caching model**: This page covers where code runs, how to fetch without waterfalls, how Cache Components cache and invalidate, the older caching model, Route Handlers,…
  - `stacks/nextjs/references/security-advisories.md` — **Next.js — security advisories and how to stay patched**: This page says which Next.js releases carry the security fixes, what the December 2026 advisories are and how to work around each one that can be…
  - `stacks/nextjs/references/server-actions-security.md` — **Next.js — Server Actions and Route Handlers are public endpoints**: This page says why every Server Action and Route Handler must authenticate, authorize and validate for itself, what the framework protects and what it…
  - `stacks/nextjs/references/upgrading-to-16.md` — **Next.js — upgrading to version 16**: This page lists what version 16 requires, the codemods that do the mechanical part, every breaking change from the official upgrade guide, and the…
  - `stacks/nextjs/references/versions.md` — **Next.js — current versions, patched releases and what changed**: This page lists the versions read from the official registry on the check date, which releases carry the security fixes, what changed in each release…

### Web platform

#### `css`

Covers CSS as it is written today: the cascade and @layer, specificity control with :is, :where and :has, native nesting, @scope, custom properties and @property, Grid with subgrid, Flexbox, container queries and their units, logical…

_Topics — open only what you need:_
  - `stacks/css/references/baseline-and-browser-support.md` — **CSS — Baseline and browser support**: This page explains what a Baseline status means, gives the status of each newer CSS feature as read on the check date, and shows how to set a…
  - `stacks/css/references/cascade-layers-and-architecture.md` — **CSS — the cascade, layers and stylesheet architecture**: This page explains the order in which the cascade picks a winner, how @layer works in full, how custom properties and @property behave, and how to…
  - `stacks/css/references/color-theming-and-tokens.md` — **CSS — colour, theming and design tokens**: This page explains how to write colours in oklch(), derive variants with color-mix() and relative colour syntax, build light and dark themes with…
  - `stacks/css/references/layout-grid-flex-container-queries.md` — **CSS — layout: Grid, Flexbox, container queries, logical properties and anchor positioning**: This page explains when to use Grid and when Flexbox, how subgrid and container queries work, why to write logical properties, and how to tether one…
  - `stacks/css/references/motion-view-transitions-scroll.md` — **CSS — motion: entry transitions, view transitions and scroll-driven animations**: This page explains how to animate an element's first appearance with @starting-style, how to honour the reduced-motion preference, how view…
  - `stacks/css/references/performance.md` — **CSS — rendering performance**: This page explains how containment and content-visibility cut rendering work, which selectors and properties are costly, and how to check whether a…
  - `stacks/css/references/selectors-nesting-and-scope.md` — **CSS — selectors, specificity, nesting and `@scope`**: This page explains how selector weight is counted, how :is(), :where(), :not() and :has() behave, how native nesting works and where it differs from…
  - `stacks/css/references/typography-and-fluid-sizing.md` — **CSS — typography and fluid sizing**: This page explains which units to size text in, how to make a size fluid with clamp() without breaking zoom, how text-wrap improves headings and…
  - `stacks/css/references/versions.md` — **CSS — current tool versions, the Baseline timeline, and how to check again**: This page lists the tool versions read from the official registry on the check date, which CSS features reached every major browser in each year since…

#### `html`

Covers HTML as it is written today: semantic elements and landmarks, heading order, forms that work (label, autocomplete, inputmode, constraint validation, error messages), native interactive elements (button versus link, dialog, the…

_Topics — open only what you need:_
  - `stacks/html/references/accessibility-wcag-22.md` — **HTML — accessibility to WCAG 2.2 AA**: This page explains what WCAG 2.2 asks of markup, what it added in 2023, how names and roles work, when ARIA is the right tool, and where WCAG 3…
  - `stacks/html/references/forms-and-validation.md` — **HTML — forms, input types and validation**: This page explains how to label and describe form controls, which type, autocomplete and inputmode to set, how the browser's own validation works, and…
  - `stacks/html/references/head-meta-and-seo.md` — **HTML — the head, metadata, canonical URLs and script loading**: This page covers what belongs in a document's head and in what order, what search engines and link previews read from it, how to name one canonical…
  - `stacks/html/references/images-media-and-performance.md` — **HTML — images, media and loading performance**: This page explains how to write alt text, serve the right image file to each screen, reserve space so the page does not jump, and load video and…
  - `stacks/html/references/native-dialog-popover-details.md` — **HTML — native dialog, popover, details and inert**: This page explains the four built-in ways to show, hide and block content, which one fits which job, and what each gives you without script.
  - `stacks/html/references/security-in-markup.md` — **HTML — security in the markup**: This page covers the part of web security that is decided in templates and markup: how untrusted text reaches a page safely, what raw-HTML switches…
  - `stacks/html/references/semantics-and-landmarks.md` — **HTML — semantic elements, headings and landmarks**: This page explains how to choose an element, how headings and landmarks give a page its structure, and when a link, a button, a list or a table is the…
  - `stacks/html/references/versions.md` — **HTML — the standards in force, current tool versions, and when each newer feature arrived**: This page lists the accessibility standard and tool versions read on the check date, the support status of the HTML features that arrived since 2022,…

#### `tailwindcss`

Covers Tailwind CSS v4 as it is written today: CSS-first configuration (@import "tailwindcss", @theme, @utility, @variant, @custom-variant, @source, @reference, @plugin, @config), the Vite plugin and @tailwindcss/postcss, theme variables as…

_Topics — open only what you need:_
  - `stacks/tailwindcss/references/component-patterns.md` — **Tailwind CSS — composing classes in components**: This page shows how to keep utility classes manageable inside real components, covering whole class names, conditional classes, conflicting classes,…
  - `stacks/tailwindcss/references/custom-utilities-and-variants.md` — **Tailwind CSS — arbitrary values, custom utilities and custom variants**: This page answers what to reach for when the built-in classes are not enough, from a one-off value up to a new utility or variant of your own.
  - `stacks/tailwindcss/references/setup-and-config-v4.md` — **Tailwind CSS — setup and configuration in version 4**: This page says which package to install for which build tool, what the entry stylesheet holds, and how Tailwind decides which files to scan for class…
  - `stacks/tailwindcss/references/theme-and-design-tokens.md` — **Tailwind CSS — theme variables, design tokens and dark mode**: This page explains how @theme works, which variable name creates which utility, how to replace or extend the default theme, and how to build dark mode…
  - `stacks/tailwindcss/references/upgrading-from-v3.md` — **Tailwind CSS — upgrading a project from version 3 to version 4**: This page covers the decision to upgrade, the official upgrade tool, every utility that was renamed or removed, and the behaviour changes that only a…
  - `stacks/tailwindcss/references/versions.md` — **Tailwind CSS — current versions and what changed**: This page lists the versions read from the official registry on the check date, what changed in each release line, and how to check again.

### Server

#### `node-backend`

Covers Node.js back-ends built on Express 5, Fastify 5, NestJS 12 or Hono 5: how a request travels through each framework, validating every input at the edge, one error handler that never leaks internals, authentication and authorisation…

_Topics — open only what you need:_
  - `stacks/node-backend/references/express.md` — **Express 5 — what changed from 4, and the settings a production service needs**: This page covers Express 5: the changes from version 4 that break remembered code, how errors travel, where the error middleware goes, and the…
  - `stacks/node-backend/references/fastify.md` — **Fastify 5 — plugins, the request lifecycle, schemas, errors and server options**: This page covers Fastify 5: how encapsulation scopes everything you register, the fixed order of hooks, JSON-schema validation and serialisation, type…
  - `stacks/node-backend/references/hono-and-edge-runtimes.md` — **Hono 5 — middleware order, validators, the Node adapter and other runtimes**: This page covers Hono 5: how middleware and handlers run, validating input, the handler helpers its guide now recommends, running on Node.js with…
  - `stacks/node-backend/references/nestjs.md` — **NestJS 12 — the request lifecycle, guards, pipes, filters and what version 12 changed**: This page covers NestJS 12: the order a request passes through middleware, guards, interceptors, pipes and filters, how each is bound, validation with…
  - `stacks/node-backend/references/security-hardening.md` — **Security hardening — limits, headers, origins, proxies, logs and shutdown**: This page lists the settings a Node.js HTTP service needs before it faces the internet, with where each one lives in Express 5, Fastify 5, NestJS 12…
  - `stacks/node-backend/references/testing.md` — **Testing a Node.js back-end — requests in memory, real dependencies swapped, every refusal covered**: This page shows how to test routes in Express 5, Fastify 5, NestJS 12 and Hono 5 without opening a port where the framework allows it, how to replace…
  - `stacks/node-backend/references/validation-errors-and-auth.md` — **Validation, error shape and authentication — one approach across four frameworks**: This page shows where input validation, the error response and the identity check go in Express 5, Fastify 5, NestJS 12 and Hono 5, so the same three…
  - `stacks/node-backend/references/versions.md` — **Node.js back-ends — current versions, supported lines and what each major changed**: This page lists the versions read from the npm registry on the check date, which Node.js lines each framework runs on, what the newest major of each…

---

_Generated by `scripts/sync-skills.mjs` from this package's `stacks/` folder. Do not edit it by hand._
