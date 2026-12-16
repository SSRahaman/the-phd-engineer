# Tailwind CSS — upgrading a project from version 3 to version 4

This page covers the decision to upgrade, the official upgrade tool, every utility that was renamed or removed, and the behaviour changes that only a look at the page will catch.

## Decide before you start

Upgrading is a change to the whole interface, not a version bump. Three things can stop it:

| Check | If the answer is no |
|---|---|
| Can every user's browser be Safari 16.4, Chrome 111 or Firefox 128, or newer? | Stay on 3.4. Version 4 depends on `@property` and `color-mix()`. |
| Are the project's styles plain CSS (not Sass, Less or Stylus)? | Move them to plain CSS first, or stay. Version 4 is not meant to run behind a preprocessor. |
| Is Node.js 20 or newer available to run the tool? | The upgrade tool needs it. |

It is the owner's decision. If you were asked to fix a button, do not upgrade the framework on the
way. Say that the project is on version 3, do the task the version 3 way, and offer the upgrade
as its own piece of work.

## Run the upgrade tool

```sh
git switch -c upgrade-tailwind-v4
npx @tailwindcss/upgrade
```

The tool updates the dependencies, moves `tailwind.config.js` into CSS, and rewrites the class
names in the templates. Run it **on a new branch with a clean working tree**, because it edits
files all over the project, and read the whole diff afterwards. It does most of the work, not all
of it: everything under "Behaviour changes" below still needs your eyes.

## What changes in the setup

| Version 3 | Version 4 |
|---|---|
| `@tailwind base; @tailwind components; @tailwind utilities;` | `@import "tailwindcss";` |
| `tailwindcss` as the plugin in `postcss.config.js` | `@tailwindcss/postcss`; remove `postcss-import` and `autoprefixer` |
| Vite through PostCSS | The `@tailwindcss/vite` plugin |
| `npx tailwindcss -i … -o …` | `npx @tailwindcss/cli -i … -o …` |
| `tailwind.config.js` found automatically | Not read unless the stylesheet says `@config "../../tailwind.config.js";` |
| `theme.extend` in JavaScript | `@theme { … }` in CSS |
| `darkMode: "class"` | `@custom-variant dark (&:where(.dark, .dark *));` |
| `safelist: [...]` | `@source inline("…");` |
| `prefix: "tw-"` giving `tw-flex` | `@import "tailwindcss" prefix(tw);` giving `tw:flex` |
| `resolveConfig(...)` in JavaScript | Read the CSS variables with `getComputedStyle` |
| `theme(colors.red.500)` in CSS | `var(--color-red-500)` |
| `corePlugins`, `separator` | No longer supported |

## Removed utilities

These were deprecated in version 3 and are gone:

| Removed | Write instead |
|---|---|
| `bg-opacity-*`, `text-opacity-*`, `border-opacity-*`, `divide-opacity-*`, `ring-opacity-*`, `placeholder-opacity-*` | An opacity modifier: `bg-black/50`, `text-black/50` |
| `flex-shrink-*` | `shrink-*` |
| `flex-grow-*` | `grow-*` |
| `overflow-ellipsis` | `text-ellipsis` |
| `decoration-slice`, `decoration-clone` | `box-decoration-slice`, `box-decoration-clone` |

## Renamed utilities

The dangerous rows are the ones where the old name **still exists with a new meaning**. A class
left unchanged does not break; it quietly changes size.

| Version 3 | Version 4 | Still exists with a new meaning? |
|---|---|---|
| `shadow-sm` | `shadow-xs` | Yes |
| `shadow` | `shadow-sm` | — |
| `drop-shadow-sm` | `drop-shadow-xs` | Yes |
| `drop-shadow` | `drop-shadow-sm` | — |
| `blur-sm` | `blur-xs` | Yes |
| `blur` | `blur-sm` | — |
| `backdrop-blur-sm` | `backdrop-blur-xs` | Yes |
| `backdrop-blur` | `backdrop-blur-sm` | — |
| `rounded-sm` | `rounded-xs` | Yes |
| `rounded` | `rounded-sm` | — |
| `outline-none` | `outline-hidden` | Yes: the new `outline-none` sets `outline-style: none` |
| `ring` | `ring-3` | Yes: `ring` is now 1px |
| `bg-gradient-to-r` (and the other directions) | `bg-linear-to-r` | — |

## Syntax that moved

| Version 3 | Version 4 | Note |
|---|---|---|
| `!flex` | `flex!` | The important mark goes at the end. |
| `bg-[--brand-color]` | `bg-(--brand-color)` | A CSS variable takes round brackets. |
| `first:*:pt-0` | `*:first:pt-0` | Stacked variants now read left to right. |
| `grid-cols-[max-content,auto]` | `grid-cols-[max-content_auto]` | Commas are no longer turned into spaces. |
| `outline outline-2` | `outline-2` | A width now also sets the style to solid. |
| `@layer utilities { .x { … } }` | `@utility x { … }` | Needed for variants to work on the class. |
| `@layer components { .btn { … } }` | `@utility btn { … }` | The upgrade guide moves component classes here too. |

## Behaviour changes to check by eye

No tool can decide these for you. Each one changes how an unchanged class looks or behaves.

1. **Border colour.** The default is now the text colour, not `gray-200`. Every `border` and
   `divide-*` without a colour beside it changes. Add a colour to each, or restore the old default
   for the whole project while you migrate:

   ```css
   @layer base {
     *,
     ::after,
     ::before,
     ::backdrop,
     ::file-selector-button {
       border-color: var(--color-gray-200, currentColor);
     }
   }
   ```

2. **Ring width and colour.** `ring` was 3px and `blue-500`; it is 1px and the text colour. Write
   `ring-3 ring-blue-500` where the old look is wanted, or restore the defaults:

   ```css
   @theme {
     --default-ring-width: 3px;
     --default-ring-color: var(--color-blue-500);
   }
   ```

3. **`space-x-*`, `space-y-*` and `divide-*`** use a different selector (`:not(:last-child)`),
   which puts the margin on the other side of each child. Lists of inline elements, and children
   with their own margins, can shift. The lasting fix is `flex` or `grid` with `gap-*`.
4. **Hover on touch screens.** `hover:` now applies only where the device can hover. Anything that
   was revealed by a tap-as-hover needs a real control. To get the old behaviour back:
   `@custom-variant hover (&:hover);`.
5. **Gradients with variants.** A variant that changes one colour stop no longer resets the
   others. `dark:from-blue-500` keeps the existing `to-*`. To remove a middle stop in one state,
   write `via-none`.
6. **`outline-color` is now part of `transition`.** An outline that appears on focus with a
   colour set only on focus will fade in from the default colour. Set the outline colour on the
   element itself, not only in the focus state.
7. **`rotate-*`, `scale-*` and `translate-*`** now set the individual CSS properties, not
   `transform`. So `transform-none` no longer resets them (use `scale-none`, `rotate-none`,
   `translate-none`), and a transition that listed `transform` must list the property:
   `transition-[opacity,scale]`.
8. **The base reset.** Placeholders are the text colour at 50%, buttons have the default cursor,
   dialogs are not centred, and the `hidden` attribute beats display classes.
9. **`container`.** Its `center` and `padding` options are gone. Customise it as a utility:

   ```css
   @utility container {
     margin-inline: auto;
     padding-inline: 2rem;
   }
   ```

## Component style blocks and CSS modules

Any `@apply` inside a Vue, Svelte or Astro `<style>` block, or in a CSS module, stops working
until the file starts with `@reference "../../app.css";` (the path to the entry stylesheet). Where
you can, replace the `@apply` with the theme's CSS variables instead; see
[`setup-and-config-v4.md`](setup-and-config-v4.md).

## Companion packages to move at the same time

- `tailwind-merge` 2 → 3: version 3 supports Tailwind 4 only.
- `prettier-plugin-tailwindcss`: set `tailwindStylesheet` to the entry stylesheet in place of
  `tailwindConfig`.
- Tailwind plugins loaded from the old config: load each with `@plugin "…";` and check that it
  supports version 4.

Read the current versions in [`versions.md`](versions.md).

## After the upgrade: verify

1. Search the project for the old names in the tables above. The tool can miss names inside
   strings it does not understand.
2. Build. Fix every error before looking at anything.
3. Open every distinct screen, narrow and wide, light and dark, and compare with the version 3
   build: borders, rings, shadows, rounding, focus outlines, spacing between list items, dialogs,
   placeholders, hover-only controls on a touch device.
4. Move through each screen with the keyboard and confirm that every focus ring is visible.
5. Write down what you checked and what you could not check. An upgrade that "builds" is not
   verified.

## Sources

- https://tailwindcss.com/docs/upgrade-guide
- https://tailwindcss.com/docs/compatibility
- https://tailwindcss.com/docs/functions-and-directives
- https://tailwindcss.com/docs/detecting-classes-in-source-files
- https://github.com/dcastil/tailwind-merge/releases/tag/v3.0.0
- https://github.com/tailwindlabs/prettier-plugin-tailwindcss/blob/main/README.md
