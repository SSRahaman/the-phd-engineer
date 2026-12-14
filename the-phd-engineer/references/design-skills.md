# UI and UX design expertise — the bundled design family

Seven skills from **UI/UX Pro Max** ship inside this package under [`design/`](../design/)
(MIT; see [`design/VENDORED.md`](../design/VENDORED.md) for where they come from and how to
refresh them). `phd setup` also installs each one as its own skill in `~/.claude/skills/<name>`
when that name is not already taken, so Claude Code can invoke them directly.

## Read this file, then ONE topic — not the family

This is a router. Pick the skill whose line matches the job, then open the one file it points
to. The family is about 10 MB, most of it data the search script reads for you; never read the
CSV files or a whole skill to find one answer.

## Precedence — who wins

1. **The project's own UI rules win.** A project that already has a design system, house
   components, tokens or a UI philosophy (its SOP, `CLAUDE.md`, `docs/ui-spec.md`, a
   `components/` README) keeps it. Use these skills to check and improve work inside that system,
   not to replace it. In the PhD Engineer dashboard itself: house components only, no native
   `<select>`, no emoji in UI chrome.
2. **This skill (The PhD Engineer) decides craft and process** — consistency, docs, tests, review.
3. **UI/UX Pro Max decides design specifics** where the project has no rule: accessibility
   checks, touch targets, type scale, palette, motion timing, chart choice, stack idioms.

When a design skill and the project disagree, follow the project and say what the skill would
have done differently if it matters.

## When to consult it

Consult **`ui-ux-pro-max`** before any work that changes how something looks, feels, moves or is
interacted with: a new page or screen, a component, a layout or responsive fix, a UI review,
accessibility, colour or typography choices, charts, animation. Skip it for backend, API,
database or infrastructure work.

## The skills

| Skill | Use it for | Open first |
|---|---|---|
| `ui-ux-pro-max` | The main one. Priority rules (accessibility, touch, performance, layout, type, colour, motion, forms, navigation, charts) and a local search over styles, palettes, font pairings, UX guidelines, icons and 23 stacks | [`design/ui-ux-pro-max/SKILL.md`](../design/ui-ux-pro-max/SKILL.md) |
| `design-system` | Design tokens in three layers (primitive, semantic, component), component specs, states and variants, Tailwind integration | [`design/design-system/SKILL.md`](../design/design-system/SKILL.md) |
| `ui-styling` | shadcn/ui on Radix and Tailwind: components, theming, accessibility, responsive utilities; canvas visual designs with bundled fonts | [`design/ui-styling/SKILL.md`](../design/ui-styling/SKILL.md) |
| `design` | Routing across brand identity, logos, icons, corporate identity, social images and slides | [`design/design/SKILL.md`](../design/design/SKILL.md) |
| `brand` | Brand voice, visual identity, messaging, asset rules, consistency checks | [`design/brand/SKILL.md`](../design/brand/SKILL.md) |
| `banner-design` | Banners for social, ads, web heroes and print, with size presets | [`design/banner-design/SKILL.md`](../design/banner-design/SKILL.md) |
| `slides` | Strategic HTML presentations with Chart.js and design tokens | [`design/slides/SKILL.md`](../design/slides/SKILL.md) |

## Topic files worth opening directly

### ui-ux-pro-max
- [`references/quick-reference.md`](../design/ui-ux-pro-max/references/quick-reference.md) — the full rule set for all ten categories; open for a UI review or audit pass.
- [`references/pro-rules.md`](../design/ui-ux-pro-max/references/pro-rules.md) — native and mobile app polish (icons, touch feedback, dark-mode contrast, safe areas) and the pre-delivery checklist.
- The search tool: from the skill's folder run `python3 scripts/search.py "<2-5 words>" --domain <ux|style|color|typography|chart|icons|landing|product|react|web|google-fonts|gsap>`, or `--stack <nextjs|react|vue|svelte|react-native|flutter|swiftui|...>`, or `--design-system -p "<name>"` for a whole new product. Python 3, no packages needed.

### design-system
- [`references/token-architecture.md`](../design/design-system/references/token-architecture.md) — how the three token layers fit.
- [`references/tailwind-integration.md`](../design/design-system/references/tailwind-integration.md) — tokens into a Tailwind theme.
- [`references/states-and-variants.md`](../design/design-system/references/states-and-variants.md) — hover, focus, disabled, loading, error states.
- [`references/component-specs.md`](../design/design-system/references/component-specs.md) — specifying a component.

### ui-styling
- [`references/shadcn-accessibility.md`](../design/ui-styling/references/shadcn-accessibility.md), [`references/shadcn-theming.md`](../design/ui-styling/references/shadcn-theming.md), [`references/shadcn-components.md`](../design/ui-styling/references/shadcn-components.md)
- [`references/tailwind-responsive.md`](../design/ui-styling/references/tailwind-responsive.md), [`references/tailwind-customization.md`](../design/ui-styling/references/tailwind-customization.md), [`references/tailwind-utilities.md`](../design/ui-styling/references/tailwind-utilities.md)

### brand, design, banner-design, slides
Open the skill's `SKILL.md`; each names the reference file for the deliverable you are making.

## Scripts that reach the network

Most scripts are local. Three are not, and none runs unless you run it:
- `design/scripts/logo|icon|cip/generate.py` call image-generation APIs, and only when that
  provider's API key is set in the environment or in a `.env` file the script reads
  (`~/.claude/skills/.env`, `~/.claude/.env`, or the skill folder). Never write a key into a file
  in the project, and never paste one into chat; the user sets it in their own environment.
- `design-system/scripts/fetch-background.py` downloads stock photos.
- `ui-styling` mentions `npx shadcn` to add components to a project — that installs from npm into
  the project, so ask first as for any new dependency.
