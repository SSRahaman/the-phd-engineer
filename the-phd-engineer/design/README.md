# design/ — UI and UX skills that ship with The PhD Engineer

Seven design skills from UI/UX Pro Max, bundled so that every machine with the PhD Engineer also
has design expertise, whether or not the user installed anything else.

| Folder | What it is |
|---|---|
| `ui-ux-pro-max/` | The main skill: prioritised UI rules and a local search over styles, palettes, fonts, UX guidelines, icons and stack idioms (`scripts/search.py`, Python 3, no packages) |
| `design-system/` | Design tokens and component specs |
| `ui-styling/` | shadcn/ui, Tailwind, canvas designs and fonts |
| `design/` | Brand identity, logos, icons, social images, slides |
| `brand/` | Brand voice and visual identity |
| `banner-design/` | Banners |
| `slides/` | HTML presentations |

How Claude finds them:
- [`../references/design-skills.md`](../references/design-skills.md) is the router SKILL.md points
  to. It says when to consult them and that the project's own UI rules win over them.
- `phd setup` copies each skill to `~/.claude/skills/<name>/` when no skill of that name is there
  yet, and marks the copy with a `.phd-bundled` file so a later setup may refresh it. A skill the
  user installed themselves (no marker) is never overwritten.

Provenance, licences and how to refresh: [`VENDORED.md`](VENDORED.md). The copy itself is made by
[`../scripts/vendor-design-skills.mjs`](../scripts/vendor-design-skills.mjs); do not edit the
skill folders by hand.
