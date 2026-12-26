# components/ui

The building blocks every screen is made of (contract: `docs/ui-spec.md`). Classes live in
`src/app/globals.css`; a component is here only when it has behaviour or wiring.

**Rule:** if a screen needs something that is not here, add it here and in `globals.css` — never
as a one-off inline style.

| component | props |
|---|---|
| `useFileDrop` | Spread `handlers` on the upload target and style `over` with `is-over`. Supply `files` for ordinary uploads or `folder` for the Skills entry reader. [Behaviour](../../../docs/file-drops.md) |
| `PageHeader` | `title`, `meta?`, `back?: { href, label }`, `actions?`, `children?` (a tab bar). Server-safe. |
| `Tabs`, `SubTabs` | `tabs: { id, label, count? }[]`, `value`, `onChange`, `param?` (mirror in `?param=`), `label?`, `idBase?` |
| `useTabParam(param, tabs, fallback)` | `→ [value, set]` — the URL is the state |
| `EmptyState` | `title`, `body?`, `icon?`, `action?` |
| `Badge` | `tone?: "neutral" \| "accent" \| "ok" \| "warn" \| "danger"`, `children` |
| `StatusDot` | `tone: "ok" \| "warn" \| "danger" \| "muted"`, `label`, `hideLabel?` |
| `Field` | `label`, `hint?`, `error?`, one child control (gets `id` and the aria wiring) |
| `Dialog` | `open`, `onClose`, `title`, `children`, `footer?` (primary first), `wide?` |
| `Drawer` | `open`, `onClose`, `title`, `meta?`, `children`, `footer?`, `side?: "right" \| "left"` |
| `MenuButton` | `label`, `items: { id, label, icon?, onSelect, disabled?, danger?, checked? }[]`, `children?`, `className?`, `align?`, `header?`, `showLabel?` |
| `RelativeTime` | `iso`, `className?` — the one way a time is shown |
| `CopyButton` | `text`, `label?` (text button when set, icon button otherwise), `name?` |
| `Pager` | `page`, `pages`, `hrefFor(page)`. Server-safe. |
| `LiveRefresh` | `areas`, `projectId?` — reads a server-rendered page again when its reader comes back to the tab, or to the page with Back and Forward, and on each change with live updates on. Not while someone may be writing: then it is made as soon as they go to another tab or close the card |
| `Swatch` | `color?` — a project's brand colour (the one inline colour) |
| `Spinner` | `label?` |
| `Kbd` | `children` |

Hooks and constants: `useModal(ref, open, onClose)` (focus trap, Esc, scroll lock — used by
`Dialog`, `Drawer` and the command palette; an element with `tabindex="-1"` is not a Tab stop
for the trap), `useHydrated()`, `scrollWithin()` (brings an item into view in its own list, never moving the page), `tokens.ts` (`THEME_COLOR`, `THEME_KEY`).

Put `data-autofocus` on the element a `Dialog` or `Drawer` should focus first.

House components one level up, same system: `Dropdown`, `MultiSelect`, `ConfirmButton`,
`Tooltip` / `HelpTip`, `Toaster` (`toast(message, type)`), `ThemeToggle`, `ProjectPicker`.

## Row pattern

```tsx
<ul className="list card">
  <li className="row">
    <span className="row-main">
      <Link className="row-title row-link" href="…">Title</Link>   {/* stretched over the row */}
      <span className="row-meta"><span>fact</span><span>fact</span></span>
    </span>
    <span className="row-end">…controls, RelativeTime…</span>        {/* add is-inline to keep it on the title's line on a phone */}
  </li>
</ul>
```

A row that is only a link: `<li><Link className="row" href="…">…</Link></li>`.
