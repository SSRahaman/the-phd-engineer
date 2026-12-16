# Tailwind CSS — setup and configuration in version 4

This page says which package to install for which build tool, what the entry stylesheet holds, and how Tailwind decides which files to scan for class names.

## Pick the integration by the build tool

| The project builds with | Install | Wire it in |
|---|---|---|
| Vite (and frameworks built on it) | `tailwindcss` and `@tailwindcss/vite` | Add the plugin to `vite.config.*` |
| PostCSS (Next.js, and anything with a `postcss.config`) | `tailwindcss`, `@tailwindcss/postcss` and `postcss` | Add the plugin to `postcss.config.mjs` |
| No bundler | `@tailwindcss/cli` | Run the command and link the output file |

Keep `tailwindcss` and its `@tailwindcss/*` companion on the same version: they are released
together. Read the current version in [`versions.md`](versions.md).

**Vite:**

```ts
// vite.config.ts
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwindcss()],
});
```

**PostCSS:**

```js
// postcss.config.mjs
export default {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};
```

In version 3 the plugin's name in this file was `tailwindcss`. In version 4 that name is wrong:
the PostCSS plugin lives in `@tailwindcss/postcss`. Remove `postcss-import` and `autoprefixer` from
the file too, because version 4 bundles imports and adds vendor prefixes itself.

**Command line:**

```sh
npx @tailwindcss/cli -i input.css -o output.css
```

## The entry stylesheet

One line turns Tailwind on:

```css
@import "tailwindcss";
```

That one import stands for four things: the declaration of the layer order
(`@layer theme, base, components, utilities;`), the default theme in the `theme` layer, the base
reset (called Preflight) in the `base` layer, and the utilities in the `utilities` layer.

Everything else that used to be in `tailwind.config.js` now follows in the same file:

```css
@import "tailwindcss";

@theme {
  --color-brand: #1d4ed8;
  --font-display: "Inter", sans-serif;
}

@custom-variant dark (&:where(.dark, .dark *));

@utility content-auto {
  content-visibility: auto;
}
```

`@theme` is covered in [`theme-and-design-tokens.md`](theme-and-design-tokens.md), and `@utility`
and `@custom-variant` in [`custom-utilities-and-variants.md`](custom-utilities-and-variants.md).

**A prefix for every class**, when Tailwind must share a page with other CSS:

```css
@import "tailwindcss" prefix(tw);
```

The prefix is written like a variant, at the front: `tw:flex`, `tw:hover:bg-red-500`. Theme
variables get the prefix too (`--tw-color-red-500`).

## How Tailwind finds your classes

Tailwind scans the project's files **as plain text** and collects every token that looks like a
class name. It does not run or parse your code. Two consequences:

- A class name must appear whole somewhere in a scanned file.
- A name built at run time is invisible.

```jsx
// Wrong: neither "bg-red-600" nor "bg-blue-600" appears in the file.
<button className={`bg-${color}-600`} />

// Right: map the prop to whole class names.
const tone = { danger: "bg-red-600", primary: "bg-blue-600" };
<button className={tone[color]} />
```

**What is scanned without any setup:** every file in the project, except files ignored by
`.gitignore`, the `node_modules` folder, binary files such as images and archives, CSS files, and
package manager lock files.

**Changing what is scanned:**

| To | Write in the entry stylesheet |
|---|---|
| Add a source that is skipped by default, such as a component library in `node_modules` | `@source "../node_modules/@acmecorp/ui-lib";` |
| Set the folder scanning starts from (a monorepo, where the build runs from the root) | `@import "tailwindcss" source("../src");` |
| Leave a folder out | `@source not "../src/components/legacy";` |
| Turn automatic detection off and list every source yourself | `@import "tailwindcss" source(none);` then `@source` lines |
| Force classes to exist that appear in no file (the old safelist) | `@source inline("underline");` |
| Force a class with variants, or a range | `@source inline("{hover:,focus:,}underline");` and `@source inline("bg-red-{50,{100..900..100},950}");` |
| Make sure a class is never generated | `@source not inline("container");` |

Paths are relative to the stylesheet that holds the line.

## Stylesheets that are compiled on their own

A Vue, Svelte or Astro `<style>` block and a CSS module are each processed separately from the
entry stylesheet. They do not know your theme, your custom utilities or your custom variants. Two
ways to deal with that, in order of preference:

1. **Use the theme's CSS variables directly.** `background-color: var(--color-blue-500);` needs
   nothing from Tailwind at build time, and it is faster to build.
2. **Reference the entry stylesheet** when `@apply` or `@variant` is really needed. `@reference`
   makes the theme and utilities known without copying any CSS into the output:

```css
@reference "../../app.css";

h1 {
  @apply text-2xl font-bold text-red-500;
}
```

With only the default theme, `@reference "tailwindcss";` is enough.

The official guidance is to avoid CSS modules with Tailwind where you can: every module is
compiled separately, which slows the build, and utility classes already scope styles to the
element.

`@import`, `@reference`, `@plugin` and `@config` accept Node subpath imports, so a long relative
path can be replaced by an alias defined in `package.json`
(`"imports": { "#app.css": "./src/css/app.css" }`, then `@reference "#app.css";`).

## Sass, Less and Stylus

Version 4 is not designed to be used with a CSS preprocessor. Tailwind itself is the
preprocessor: it bundles `@import`, and it flattens nested rules. A project whose styles are
written in Sass must either stay on version 3 or move those styles to plain CSS first.

## Loading an old JavaScript config or a plugin

Both still work, as a bridge:

```css
@import "tailwindcss";
@config "../../tailwind.config.js";
@plugin "@tailwindcss/typography";
```

Limits to know before relying on the bridge:

- The `corePlugins`, `safelist` and `separator` options of a JavaScript config are not supported.
  The safelist's replacement is `@source inline()`.
- `resolveConfig` is gone. Read theme values in JavaScript from the CSS variables instead
  (`getComputedStyle(document.documentElement).getPropertyValue("--color-brand")`).
- A value defined in CSS wins over the same value from a config file or a plugin.
- `@plugin` and `@config` run JavaScript in the build. Load only packages the project trusts.

## What the base reset changed

Preflight is part of the import. Four of its defaults differ from version 3, and each can surprise
a page that was written against the old ones:

- Placeholder text uses the current text colour at 50% opacity, not a fixed grey.
- Buttons have `cursor: default`, not `cursor: pointer`.
- `dialog` elements have their margins reset, so a dialog is no longer centred by default.
- The `hidden` attribute wins over a display class: an element with `hidden` stays hidden even
  with `block` or `flex` on it.

## Sources

- https://tailwindcss.com/docs/installation/using-postcss
- https://tailwindcss.com/docs/upgrade-guide
- https://tailwindcss.com/docs/functions-and-directives
- https://tailwindcss.com/docs/detecting-classes-in-source-files
- https://tailwindcss.com/docs/theme
- https://tailwindcss.com/docs/compatibility
