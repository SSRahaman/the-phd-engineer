# Tailwind CSS — composing classes in components

This page shows how to keep utility classes manageable inside real components, covering whole class names, conditional classes, conflicting classes, variants and class sorting.

## Read the house convention first

Before adding a helper, look at two existing components and the project's `package.json`. A
project already has an answer to each of these, even if the answer is "nothing":

| Question | Where to look |
|---|---|
| Is there a `cn()` (or `cx()`) helper? | `lib/utils.*`, `utils/cn.*`, or imports at the top of a component |
| Are variants made with `cva`? | `class-variance-authority` in `package.json` |
| Are conflicts merged? | `tailwind-merge` in `package.json` |
| Are classes sorted automatically? | `prettier-plugin-tailwindcss` in `package.json` and the Prettier config |

Follow what is there. Do not add a second way of doing the same thing, and do not add a package
to a project that has done without it, unless the task is exactly that and the person agrees.

## Whole class names, always

Tailwind reads files as text and only finds names that appear whole (see
[`setup-and-config-v4.md`](setup-and-config-v4.md)). So a prop is mapped to complete strings:

```tsx
const tone = {
  primary: "bg-blue-600 text-white hover:bg-blue-700",
  quiet: "bg-transparent text-gray-700 hover:bg-gray-100",
  danger: "bg-red-600 text-white hover:bg-red-700",
} as const;

export function Button({ variant = "primary", ...props }: ButtonProps) {
  return <button className={`rounded-md px-3 py-2 text-sm font-medium ${tone[variant]}`} {...props} />;
}
```

The template string here is safe because every class in it appears whole in the file. What is
never safe is building *part of a name*: `bg-${color}-600`, `text-${size}`, `w-${n}/12`.

## Conditional classes: `clsx`

`clsx` builds one class string from pieces, some of them conditional. It only joins strings; it
knows nothing about Tailwind.

```tsx
import clsx from "clsx";

<li className={clsx("px-3 py-2", selected && "bg-blue-50 font-medium", disabled && "opacity-50")} />
```

(Only the version of `clsx` was read on the check date, not its documentation. Its use above is
the plain one: strings and falsy values.)

## Conflicting classes: `tailwind-merge`

A reusable component usually accepts a `className` from its caller. Joining it onto the
component's own classes gives strings like `"px-3 px-6"`: two utilities for the same property.
Which one applies is decided by their order in the generated stylesheet, not by their order in
the string, so the caller's `px-6` may lose. `tailwind-merge` resolves this at run time: it
removes the earlier of two conflicting classes, so the last one wins.

```ts
import { twMerge } from "tailwind-merge";

twMerge("px-3 py-2 rounded-md", "px-6"); // "py-2 rounded-md px-6"
```

**Match its major to Tailwind's.** The release notes of `tailwind-merge` 3.0.0 say it drops
support for Tailwind 3 in favour of Tailwind 4, and that the two should be upgraded together. A
project on Tailwind 4 with `tailwind-merge` 2 can mis-merge the renamed utilities. The registry
keeps a `tailwind-merge-2` tag for projects that stay on Tailwind 3.

**It must know your custom tokens.** `twMerge` recognises the default utilities. A project whose
`@theme` adds its own font sizes, shadows or other scales has to tell it, with the library's
`extendTailwindMerge`, or classes built on those tokens can be merged wrongly. In version 3 of
the library the theme keys in that configuration are named after Tailwind 4's theme variable
namespaces. Read the library's own documentation for the shape of the configuration: it was not
copied here.

**The common helper** joins the two libraries. Many projects (and component kits such as
shadcn/ui) name it `cn`:

```ts
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
```

```tsx
<button className={cn("rounded-md px-3 py-2", tone[variant], className)} />
```

Put the caller's `className` last, so the caller wins.

**When not to add it.** Merging is extra work at run time, and it hides conflicts instead of
removing them. A component that never accepts outside classes does not need it. Inside one
component, write the classes so they do not conflict in the first place.

## Variants: `cva`

`class-variance-authority` describes a component's variants as data and returns the class string
for a given set of them. Every class in it is written whole, so detection works.

```ts
import { cva, type VariantProps } from "class-variance-authority";

const button = cva(["font-semibold", "border", "rounded"], {
  variants: {
    intent: {
      primary: ["bg-blue-500", "text-white", "border-transparent"],
      secondary: ["bg-white", "text-gray-800", "border-gray-400"],
    },
    size: {
      small: ["text-sm", "py-1", "px-2"],
      medium: ["text-base", "py-2", "px-4"],
    },
    disabled: {
      false: null,
      true: ["opacity-50", "cursor-not-allowed"],
    },
  },
  compoundVariants: [
    { intent: "primary", disabled: false, class: "hover:bg-blue-600" },
    { intent: "secondary", disabled: false, class: "hover:bg-gray-100" },
  ],
  defaultVariants: {
    intent: "primary",
    size: "medium",
    disabled: false,
  },
});

export type ButtonVariants = VariantProps<typeof button>;

button({ intent: "secondary", size: "small" });
```

- `variants` lists each choice; a variant with `true` and `false` keys is a boolean.
- `compoundVariants` adds classes when several choices hold at once.
- `defaultVariants` is what you get when a choice is not passed.
- `VariantProps` gives you the TypeScript type of the choices, so the component's props cannot
  drift from the variants.

To settle conflicts, the library's own site wraps the result in `twMerge(...)`. With a caller's
classes added that becomes `twMerge(button(variants), className)`, or with the helper above,
`cn(button(variants), className)`.

For editor autocomplete inside `cva(...)` calls, the Tailwind CSS IntelliSense extension must be
told about the function. In VS Code's settings:

```json
{
  "tailwindCSS.classFunctions": ["cva", "cx"]
}
```

## Class sorting: the Prettier plugin

`prettier-plugin-tailwindcss` sorts the classes in every file Prettier formats, in the order
Tailwind recommends. A fixed order removes a whole kind of review comment and makes diffs smaller.

```sh
npm install -D prettier prettier-plugin-tailwindcss
```

```json
{
  "plugins": ["prettier-plugin-tailwindcss"],
  "tailwindStylesheet": "./src/app/globals.css",
  "tailwindFunctions": ["clsx", "cn", "cva"]
}
```

- **`tailwindStylesheet` is the Tailwind 4 setting**: it points at the entry stylesheet, so the
  plugin knows your theme and custom utilities. The path is relative to the Prettier config.
  (`tailwindConfig` is the Tailwind 3 setting, and points at the JavaScript config.)
- **`tailwindFunctions`** makes it sort classes inside calls to those functions. Without it only
  `class`, `className`, `:class`, `[ngClass]` and `@apply` are sorted.
- **`tailwindAttributes`** adds other attributes to sort, by name or by a pattern in slashes
  (`"/data-.*/"`).
- **It must be the last plugin** in the `plugins` list when the project uses others.
- It needs Prettier 3 and is an ES module, so it cannot be loaded with `require()`.
- It removes extra whitespace and duplicate classes by default. `tailwindPreserveWhitespace` and
  `tailwindPreserveDuplicates` turn that off, which some template languages need.

Installing it is a new development dependency: ask before adding it to a project that does not
have it.

## States every interactive element needs

Whatever the composition tool, an interactive element is not finished until these are written:

- **`hover:`** — remember it applies only on devices that can hover.
- **`focus-visible:`** — a visible ring for keyboard users. Pair `outline-hidden` with
  `focus-visible:ring-2 focus-visible:ring-blue-600` (or the project's focus token). Do not use
  the new `outline-none` alone: it removes the outline for everyone, including people in
  forced-colours mode.
- **`disabled:`** — and the real `disabled` attribute on the element, not only the look.
- **`dark:`** — or role tokens that change with the theme (see
  [`theme-and-design-tokens.md`](theme-and-design-tokens.md)).
- **Borders and rings with a named colour.** In version 4 `border` and `ring` alone take the text
  colour.

## When a class string gets long

Length alone is not a problem to solve: a long class list on one element in one component file is
easy to change and impossible to break from elsewhere. Act when the same list is *repeated*:

1. Repeated in a loop or a list → it is already one place. Leave it.
2. Repeated across files → make a component in the framework, and put the classes there.
3. Repeated on markup you do not control → a class in `@layer components` or with `@apply` (see
   [`custom-utilities-and-variants.md`](custom-utilities-and-variants.md)).

## Sources

- https://tailwindcss.com/docs/detecting-classes-in-source-files
- https://tailwindcss.com/docs/upgrade-guide
- https://tailwindcss.com/docs/adding-custom-styles
- https://github.com/dcastil/tailwind-merge/releases/tag/v3.0.0
- https://cva.style/getting-started/variants/
- https://cva.style/getting-started/installation/
- https://github.com/tailwindlabs/prettier-plugin-tailwindcss/blob/main/README.md
