---
checked: 2026-12-16
review-days: 45
packages:
  npm:tailwindcss: 4.3.5
  npm:@tailwindcss/vite: 4.3.5
  npm:@tailwindcss/postcss: 4.3.5
  npm:@tailwindcss/cli: 4.3.5
  npm:@tailwindcss/upgrade: 4.3.5
  npm:prettier-plugin-tailwindcss: 0.8.1
  npm:tailwind-merge: 3.7.3
  npm:clsx: 2.1.1
  npm:class-variance-authority: 0.7.1
runtimes:
  node: 20 or newer to run the upgrade tool
  browsers: Safari 16.4, Chrome 111, Firefox 128 or newer
docs:
  - https://tailwindcss.com/docs/upgrade-guide
  - https://tailwindcss.com/blog/tailwindcss-v4-3
  - https://tailwindcss.com/blog/tailwindcss-v4-1
  - https://tailwindcss.com/docs/compatibility
---
# Tailwind CSS — current versions and what changed

This page lists the versions read from the official registry on the check date, what changed in each release line, and how to check again.

> **Checked 2026-12-16.** Before you rely on a version, default or API below, check the official
> registry and the changelog linked at the end. Past 45 days, or when the project pins
> another major, treat this file as a lead, not a fact.

| Package | Registry | Version (checked 2026-12-16) | Notes |
|---|---|---|---|
| `tailwindcss` | npm | 4.3.5 | The framework. The registry also carries a `v3-lts` tag, at 3.4.19, for projects that stay on version 3. |
| `@tailwindcss/vite` | npm | 4.3.5 | The Vite plugin. Released together with the framework, so keep the two on the same version. |
| `@tailwindcss/postcss` | npm | 4.3.5 | The PostCSS plugin. In version 4 the `tailwindcss` package is not a PostCSS plugin itself. |
| `@tailwindcss/cli` | npm | 4.3.5 | The command line build, for a project with no bundler. |
| `@tailwindcss/upgrade` | npm | 4.3.5 | The version 3 to 4 upgrade tool. Run with `npx`, not installed. |
| `prettier-plugin-tailwindcss` | npm | 0.8.1 | Sorts classes. Needs Prettier 3 and is loaded as an ES module. |
| `tailwind-merge` | npm | 3.7.3 | Version 3 is the line for Tailwind 4. The registry keeps a `tailwind-merge-2` tag, at 2.6.2, which is the line for Tailwind 3. |
| `clsx` | npm | 2.1.1 | Builds a class string from conditions. Only its version was read on the check date, not its documentation. |
| `class-variance-authority` | npm | 0.7.1 | `cva`. Its site says the short name `cva` becomes the package name from version 1. |

`@tailwindcss/webpack` also exists since 4.2. Its version was not read on the check date: read it
before you name one.

## What changed recently

The dates are the registry's publish dates for the first release of each line.

- **4.0 (2025-01-21) — the rewrite.** Configuration moved from `tailwind.config.js` into CSS
  (`@theme`, `@utility`, `@custom-variant`, `@source`). `@import "tailwindcss";` replaced the
  three `@tailwind` lines. Separate packages appeared for Vite, PostCSS and the command line.
  Many utilities were renamed or removed, and several defaults changed (border and ring colour,
  ring width, the `hover` variant). All of it is in
  [`upgrading-from-v3.md`](upgrading-from-v3.md).
- **4.1 (2025-04-01).** `text-shadow-*`, `mask-*`, coloured drop shadows, `wrap-break-word` and
  `wrap-anywhere`, `pointer-fine` and `pointer-coarse`, safe alignment (`justify-center-safe`),
  the `user-valid`, `user-invalid`, `noscript`, `inverted-colors` and `details-content` variants,
  and `@source not` and `@source inline()`, which replaced the old safelist.
- **4.2 (2026-02-18).** Four more colour palettes (`mauve`, `olive`, `mist`, `taupe`), the
  `@tailwindcss/webpack` package, logical property utilities (`pbs-*`, `mbs-*`, `inline-*`,
  `block-*`, `inset-s-*`, `inset-e-*`, `inset-bs-*`, `inset-be-*`) and `font-features-*`. The
  older `start-*` and `end-*` are deprecated in favour of the logical ones.
- **4.3 (2026-05-08).** Scrollbar utilities (`scrollbar-thin`, `scrollbar-none`,
  `scrollbar-thumb-*`, `scrollbar-track-*`, `scrollbar-gutter-stable`), `@container-size`,
  `zoom-*`, a built-in `tab-*`, stacked and compound `@variant` rules, and a default value for
  functional utilities.

## Refresh protocol

1. Read each version from the registry, on the day:
   `npm view tailwindcss version dist-tags --json`, and the same for every package in the table.
   This reads the registry and installs nothing.
2. Read the release posts on the official blog for every minor since the last check, and the
   upgrade guide if the major changed.
3. Update the table, the `packages:` lines above, both dates, and "What changed recently".
4. If a rule in `SKILL.md` or a table in `upgrading-from-v3.md` is affected, change it in the same
   commit. Then run `npm run check-skills`.

## Sources of truth

- https://tailwindcss.com/docs/upgrade-guide
- https://tailwindcss.com/blog/tailwindcss-v4-3
- https://tailwindcss.com/blog/tailwindcss-v4-1
- https://tailwindcss.com/docs/compatibility
- https://github.com/dcastil/tailwind-merge/releases/tag/v3.0.0
- https://github.com/tailwindlabs/prettier-plugin-tailwindcss/blob/main/README.md
- https://cva.style/getting-started/installation/
