---
name: tailwindcss
description: >-
  Covers Tailwind CSS v4 as it is written today: CSS-first configuration (@import "tailwindcss",
  @theme, @utility, @variant, @custom-variant, @source, @reference, @plugin, @config), the Vite
  plugin and @tailwindcss/postcss, theme variables as CSS custom properties, dark mode with a
  custom variant, how classes are detected and safelisted, arbitrary values, class composition
  (clsx, tailwind-merge, cva), class sorting with the Prettier plugin, and upgrading from v3 with
  npx @tailwindcss/upgrade. Use whenever the project depends on tailwindcss or the user mentions
  Tailwind, utility classes, @apply, tailwind.config.js, shadcn/ui styling or a v3 to v4 upgrade,
  even if they do not say best practice. Version 4 moved configuration from JavaScript into CSS
  and renamed common utilities, so remembered v3 habits produce classes that silently do nothing.
---

# Tailwind CSS — version 4 written the version 4 way, so every class you type does something

> **Versions checked 2026-12-16.** APIs and defaults in this stack move. Before you rely on a
> version, a default or an API shape from this skill, open
> [`references/versions.md`](references/versions.md). If it is more than 45 days old,
> or the project pins another major, check the official registry and the official changelog first.
> When this skill and the live docs disagree, the live docs win, and you say so in the log.

This skill covers Tailwind CSS version 4: setting it up, configuring it in CSS, design tokens,
custom utilities and variants, composing classes in components, and moving a project up from
version 3. It does not teach CSS itself (layout, the cascade, selectors are the `css` skill's
subject) and it does not decide what a good interface looks like.
Visual design decisions: consult `ui-ux-pro-max`. The project's own design system, house components and tokens win over both.

**Find out which major the project is on before anything else.** Read `tailwindcss` in
`package.json` and in the lockfile. Versions 3 and 4 are configured differently and give common
class names different meanings. This skill describes 4. A project on 3 keeps its
`tailwind.config.js` and its version 3 class names until someone decides to upgrade, and
[`references/upgrading-from-v3.md`](references/upgrading-from-v3.md) is the page for that decision.

## The mental models that prevent the expensive bugs

1. **The configuration is a stylesheet.** Version 4 is set up in CSS: one `@import "tailwindcss";`
   and then `@theme`, `@utility`, `@custom-variant` and `@source` in the same file. There is no
   `tailwind.config.js` unless the stylesheet loads one with `@config`. So the first file to read
   in any project is its entry stylesheet, not a JavaScript file.
2. **A theme variable is a value and a switch.** `--color-brand: …` inside `@theme` is a normal
   CSS custom property (`var(--color-brand)`) and it also creates the utilities `bg-brand`,
   `text-brand`, `border-brand` and the rest. The name's prefix (`--color-`, `--text-`,
   `--radius-` …) decides which utilities appear. A variable that should create no utility
   belongs in `:root`, not in `@theme`.
3. **Tailwind reads your files as plain text.** It does not run your code. It looks for whole
   class names in the files it scans. A name assembled at run time (`"bg-" + color + "-500"`) is
   never seen, so its CSS is never generated and the element is silently unstyled.
4. **Styles live in four cascade layers: `theme, base, components, utilities`.** Utilities come
   last, which is why a utility class can override a class you put in `@layer components`.
5. **Variants stack left to right.** `*:first:pt-0` reads in order: for each child, when it is the
   first one. Version 3 read stacked variants the other way round.
6. **`hover:` applies only where the device can hover.** Version 4 wraps it in
   `@media (hover: hover)`, so a tap on a touch screen no longer leaves a hover style stuck. An
   interface that depended on tap-to-hover needs another trigger.
7. **Version 4 is for modern browsers only:** Safari 16.4, Chrome 111 and Firefox 128 or newer. It
   relies on `@property` and `color-mix()`. A product that must serve older browsers stays on
   version 3.4.

## The rules that matter most

1. **State the major before you advise.** Version 3 answers applied to a version 4 project (and
   the reverse) are the commonest source of classes that do nothing.
2. **Start the entry stylesheet with `@import "tailwindcss";`.** The three `@tailwind base;
   @tailwind components; @tailwind utilities;` lines are version 3 and are gone.
3. **Use the integration that matches the build tool:** `@tailwindcss/vite` with Vite,
   `@tailwindcss/postcss` where the framework runs PostCSS (Next.js does), `@tailwindcss/cli`
   with no bundler. The `tailwindcss` package is no longer a PostCSS plugin itself, and
   `postcss-import` and `autoprefixer` are no longer needed beside it.
4. **Put design values in `@theme`, once.** A colour typed as `bg-[#1d4ed8]` in twenty places has
   twenty homes. `--color-brand: #1d4ed8;` in `@theme` has one, gives you `bg-brand`, and can be
   changed for dark mode or a rebrand in one line.
5. **Write every class name whole.** Map a prop to complete strings
   (`{ primary: "bg-blue-600 text-white", quiet: "bg-transparent text-gray-700" }`). Interpolated
   names are never detected (model 3).
6. **Use the version 4 names.** `shadow-sm` now means what `shadow` meant, `rounded-sm` what
   `rounded` meant, `outline-hidden` replaces the old `outline-none`, `ring` is 1px not 3px
   (write `ring-3`), and opacity is a modifier (`bg-black/50`), not `bg-opacity-50`. The full
   table is in the upgrading reference. A remembered version 3 name either changes size or does
   nothing.
7. **Name the colour of every border and ring.** The default border colour is now the text colour
   (`currentColor`), and so is the ring's. `border` alone draws a border in the text colour.
8. **Create custom classes with `@utility`.** Only a class registered with `@utility` works with
   variants such as `hover:`, `lg:` and `dark:`. A class written inside `@layer utilities { … }`
   was the version 3 way and no longer gets them.
9. **For a dark mode switch, declare the variant once:**
   `@custom-variant dark (&:where(.dark, .dark *));`. Without it `dark:` follows the operating
   system setting only. `darkMode: "class"` in a JavaScript config is version 3.
10. **In a component's own style block or a CSS module, prefer `var(--color-…)` to `@apply`.**
    Those files are compiled on their own and do not know your theme. If `@apply` is needed there,
    the file must start with `@reference "../app.css";`.
11. **Treat `[…]` values as an escape hatch.** A one-off `top-[117px]` is fine. The second use of
    the same value is a token for `@theme`. A CSS variable goes in round brackets:
    `bg-(--brand-color)`, not `bg-[--brand-color]`.
12. **Never remove a focus outline without a replacement.** Use `outline-hidden` with a visible
    `focus-visible:` ring. The new `outline-none` really removes the outline, including in
    forced-colours mode, where people rely on it.

## Workflow: add or restyle a component

1. **Read the setup.** `package.json` for the major and the integration; `vite.config.*` or
   `postcss.config.mjs`; then the entry stylesheet from top to bottom: its `@theme` tokens,
   `@custom-variant` lines, `@utility` classes and `@source` lines.
2. **Read two existing components.** Find the house conventions before adding any: is there a
   `cn()` helper, are variants made with `cva`, are classes sorted by Prettier?
3. **Use the tokens that exist.** Add a token to `@theme` only when the design needs a value the
   theme does not have, and name it by role (`--color-surface`), not by look (`--color-light-gray`).
4. **Write the classes whole,** with every state the element has: `hover:`, `focus-visible:`,
   `disabled:`, the responsive steps, and `dark:` if the project has a dark mode.
5. **If a class does nothing, check in this order:** is the name a version 4 name; was it built
   by interpolation; is the file inside what Tailwind scans (see `@source`); is the token defined
   in `@theme` and not in `:root`; is an old stylesheet outside the layers overriding it.
6. **Verify.** Run the project's build and its format and lint commands. Open the page at a narrow
   and a wide width, in light and in dark, and move through it with the keyboard to see every
   focus ring. Say in the log what you looked at and what you could not.

## Security checklist

- [ ] `@plugin` and `@config` run JavaScript during the build. Load only packages the project
      already trusts, and keep them pinned in the lockfile.
- [ ] Run `npx @tailwindcss/upgrade` on a clean branch and read the whole diff. It rewrites
      templates and stylesheets across the project.
- [ ] The small script that sets the `dark` class before the page paints is inline. On a site
      with a Content Security Policy, give it a nonce or a hash; do not loosen the policy for it.
- [ ] Theme variables are sent to every visitor. Nothing secret goes in a stylesheet.
- [ ] Class names come from your source code. Do not build them from user input: the class will
      not exist (model 3), and the habit hides real injection bugs elsewhere.

## Testing

Tailwind has no test runner of its own. The build is the first test, because it compiles the
stylesheet and resolves every `@apply`, `@reference` and `@source`. After that, test behaviour and
accessible names in component tests, not class strings: a test that asserts
`class="px-4 py-2 …"` breaks on every harmless restyle and proves nothing about what a person
sees. Use the project's own visual tool where it has one, and where it has none, look at the page
yourself and say so.

## Reference files

- [`references/versions.md`](references/versions.md) — current versions, what changed, and how to
  re-check them.
- [`references/setup-and-config-v4.md`](references/setup-and-config-v4.md) — which package to
  install for which build tool, what the entry stylesheet holds, and how Tailwind decides which
  files to scan.
- [`references/theme-and-design-tokens.md`](references/theme-and-design-tokens.md) — how `@theme`
  works, which variable name creates which utility, and how to do dark mode.
- [`references/custom-utilities-and-variants.md`](references/custom-utilities-and-variants.md) —
  arbitrary values, `@utility`, `@custom-variant`, `@variant` and `@apply`, and when each is right.
- [`references/component-patterns.md`](references/component-patterns.md) — composing classes in
  components: whole names, `clsx`, `tailwind-merge`, `cva` and class sorting.
- [`references/upgrading-from-v3.md`](references/upgrading-from-v3.md) — the upgrade tool, every
  renamed and removed utility, and the behaviour changes to check by eye.

## Scope note

Left out on purpose: the full utility list (the official docs are the reference, and they are
searchable), CSS fundamentals (the `css` skill), framework wiring beyond the Tailwind package
itself (the framework's own skill), and visual design judgement (`ui-ux-pro-max`). Version 3
projects are covered only as the starting point of an upgrade.
