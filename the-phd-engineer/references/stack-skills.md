# Stack expertise: languages, frameworks and platforms — skills written in this package

1 skill lives in [`stacks/`](../stacks/).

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
| Next.js (`nextjs`) | `nextjs` _(not written yet)_, `programming/react`, `programming/typescript`, `design/ui-ux-pro-max` | — |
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
| Node.js (`nodejs`) | `programming/nodejs`, `node-backend` _(not written yet)_, `programming/typescript` | — |
| PHP (`php`) | `php-laravel` _(not written yet)_ | — |
| Ruby (`ruby`) | `ruby-rails` _(not written yet)_ | — |
| Python (`python`) | `python` _(not written yet)_ | — |
| JavaScript (`javascript`) | `javascript` _(not written yet)_, `programming/nodejs` | — |
| HTML / CSS / JS (`vanilla`) | `html` _(not written yet)_, `css` _(not written yet)_, `javascript` _(not written yet)_, `design/ui-ux-pro-max` | — |
| Other (`other`) | — | — |
| TypeScript (`typescript`) | `programming/typescript` | — |
| Tailwind CSS (`tailwind`) | `stacks/tailwindcss`, `css` _(not written yet)_, `design/ui-ux-pro-max` | — |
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

### Web platform

#### `tailwindcss`

Covers Tailwind CSS v4 as it is written today: CSS-first configuration (@import "tailwindcss", @theme, @utility, @variant, @custom-variant, @source, @reference, @plugin, @config), the Vite plugin and @tailwindcss/postcss, theme variables as…

_Topics — open only what you need:_
  - `stacks/tailwindcss/references/component-patterns.md` — **Tailwind CSS — composing classes in components**: This page shows how to keep utility classes manageable inside real components, covering whole class names, conditional classes, conflicting classes,…
  - `stacks/tailwindcss/references/custom-utilities-and-variants.md` — **Tailwind CSS — arbitrary values, custom utilities and custom variants**: This page answers what to reach for when the built-in classes are not enough, from a one-off value up to a new utility or variant of your own.
  - `stacks/tailwindcss/references/setup-and-config-v4.md` — **Tailwind CSS — setup and configuration in version 4**: This page says which package to install for which build tool, what the entry stylesheet holds, and how Tailwind decides which files to scan for class…
  - `stacks/tailwindcss/references/theme-and-design-tokens.md` — **Tailwind CSS — theme variables, design tokens and dark mode**: This page explains how @theme works, which variable name creates which utility, how to replace or extend the default theme, and how to build dark mode…
  - `stacks/tailwindcss/references/upgrading-from-v3.md` — **Tailwind CSS — upgrading a project from version 3 to version 4**: This page covers the decision to upgrade, the official upgrade tool, every utility that was renamed or removed, and the behaviour changes that only a…
  - `stacks/tailwindcss/references/versions.md` — **Tailwind CSS — current versions and what changed**: This page lists the versions read from the official registry on the check date, what changed in each release line, and how to check again.

---

_Generated by `scripts/sync-skills.mjs` from this package's `stacks/` folder. Do not edit it by hand._
