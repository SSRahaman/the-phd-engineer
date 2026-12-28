# The PhD Engineer — UI spec (the redesign)

The owner's words: "fix the UI … improve the UI … remove the AI slop". This file is the single
definition of how the dashboard looks and reads. Every screen — existing and new — is built to it.
If a screen needs something this file does not provide, ADD IT TO THE SYSTEM (globals.css +
`src/components/ui/`), never as a one-off inline style.

**Held by a test.** Eight of this file's rules can be checked by reading the source, and
`test/uiRules.test.ts` checks them over every `.tsx` under `src/` on each `npm test`: no inline
`style={{ }}`, no native `<select>`, no native `alert` / `confirm` / `prompt`, no hex colour, no
key drawn as a glyph, `method="post"` on a form that takes a password, an address or a code (sent
before the page's script runs, it would put them into the web address), and a button on such a form
that waits for the script (`ui/useEarlyWords.ts`: on a slow line the words are typed before it is
there, and were lost), and no `fetch` written by hand (`send`, `sendFile` and `refusal` in
`board/api.ts`, `getJson` in `ui/useFetched.ts`: they notice that the sign-in has ended, where a
button of its own said "try again"). The check and its short lists of exceptions live in
`src/lib/ui/rules.ts`. Apart from the last rule, whose list says why the helpers do not do, an
exception is allowed for one of two reasons only:

- **A value known only while the page runs:** where a menu opens (the pointer or the caret), the
  offset of a card being dragged, a width or size the caller passes in, a tree row's depth handed
  to the stylesheet as a custom property.
- **A colour that is the user's content, not the app's chrome:** the colours a writer can give
  text in a document, and the starting value of the browser's colour well.

A list entry for a file that no longer needs it fails the same test, so the lists cannot rot. The
test reads text; it does not open a page, so it says nothing about how a screen looks.

## 0. What "AI slop" means here (the things being removed)

Seen in the current UI and banned from now on:
- Slogans and self-description: "Big-brain dashboard", "The visual memory for your codebase…",
  "Everything you can configure, grouped by topic. Pick a tab."
- Promises and placeholders: "arrives in a later pass", "lands in a later pass", "coming soon".
- Helper sentences that restate the control ("Yours to manage — Claude works this board too…").
- Indigo/purple-everything, coloured pill chips for plain metadata, a tinted H1.
- Shadowed rounded cards for every block; cards inside cards.
- Decoration that moves: hover "lifts", breathing dots, pulsing red halos, twinkles, shimmer.
- An icon in front of every label; 18 tabs in two wrapped rows; 14 different font sizes.
- Uppercase letter-spaced micro-labels; "CRITICAL" shouting.

The replacement is a quiet, dense, tool-grade interface: flat surfaces, hairline borders, one
accent used only for interaction, a 5-step type scale, real hierarchy, short concrete copy.

## 1. Tokens (`src/app/globals.css`, `:root` and `[data-theme="dark"]`)

```css
:root {
  --bg: #fafaf9;  --surface: #ffffff;  --sunken: #f2f2f0;  --hover: #ededea;
  --line: #e6e5e1;  --line-strong: #d3d2cd;
  --ink: #1b1b19;  --ink-2: #46453f;  --muted: #6f6e68;
  --accent: #2f5bd3;  --accent-ink: #ffffff;  --accent-soft: #e9eefb;
  --ok: #1a7f37;  --ok-soft: #e6f4ea;
  --warn: #8a5a00;  --warn-soft: #fbf1d7;
  --danger: #c62828;  --danger-soft: #fbe9e7;
  --radius-sm: 4px;  --radius: 6px;  --radius-lg: 10px;
  --shadow-pop: 0 10px 30px rgba(0,0,0,.12), 0 1px 3px rgba(0,0,0,.08);
  --text-xs: .75rem;  --text-sm: .8125rem;  --text-md: .875rem;  --text-lg: 1rem;  --text-xl: 1.25rem;  --text-2xl: 1.5rem;
  --font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  --s-1: .25rem; --s-2: .5rem; --s-3: .75rem; --s-4: 1rem; --s-5: 1.5rem; --s-6: 2rem;
  --sidebar-w: 232px;  --reading-max: 760px;
}
[data-theme="dark"] {
  --bg: #111112;  --surface: #18181a;  --sunken: #202023;  --hover: #26262a;
  --line: #2a2a2e;  --line-strong: #3b3b41;
  --ink: #ededeb;  --ink-2: #c5c5c1;  --muted: #909095;
  --accent: #8aa9ff;  --accent-ink: #0d1226;  --accent-soft: #1c2440;
  --ok: #3fb950;  --ok-soft: #12261a;  --warn: #d29922;  --warn-soft: #2a2210;  --danger: #f85149;  --danger-soft: #2d1616;
  --shadow-pop: 0 12px 34px rgba(0,0,0,.5), 0 1px 3px rgba(0,0,0,.4);
}
```
Compatibility aliases kept so untouched code still renders: `--shadow` → `none` (static cards no
longer cast shadows), `--fg` → `var(--ink)`, `--warning` → `var(--warn)`.

Rules:
- Colour comes ONLY from tokens. No hex in TSX except user-chosen swatches (brand colour, note
  colours, the dir-bubble palette). `#d97706`, `#22c55e`, `#16a34a`, `#fff` literals are bugs.
- The accent is for interaction and selection only: links, the focus indicator, the active nav /
  tab marker, selected rows. Never for decoration, never as a text colour for headings.
- A project's `brandColor` appears as a 10px square swatch next to its name — never as text colour.
- Type: body `--text-md`/400. Weights are 400, 500, 600 only (replace 550 → 500, 650/700 → 600).
  Sizes are the six tokens only. Page title `--text-xl`/600. Section title `--text-lg`/600.
  Meta `--text-xs` in `--muted`. Code and refs in `--font-mono` at `--text-sm`.
- Radius: controls `--radius`, small tags `--radius-sm`, overlays `--radius-lg`. No 12px cards, no pills
  (the only fully-round things are avatars, status dots and the count bubble on a tab).
- Shadow: ONLY on things that float (menus, dialogs, drawers, toasts, tooltips).
- Motion: 120ms opacity/transform on overlays appearing; a spinner; nothing else. No hover
  translate, no pulse, no shimmer. `prefers-reduced-motion` turns the rest off.
- Icons: lucide, 16px in nav/buttons, 14px inline. An icon must add recognition — nav items, icon-only
  buttons (with `aria-label` + Tooltip), status. Not in front of every heading or row.
- No emoji, no Unicode glyphs as icons (⚠ ↑ ↓ ⌘) — use lucide or the `.kbd` class.

## 2. Classes (globals.css). Existing names keep working; new names are the vocabulary going forward.

Width (owner, 22 Dec 2026): **every screen uses the whole width of the window.** Do not cap or centre a page.
A form field on a page keeps a limit (`.form-narrow`, 560px; a panel around it still reaches the edge), and so does a
line of help (`--reading-max`). In a drawer a field fills the drawer, which has a limit of its own. Long text has the full-screen reader. Only a page with one form and no menu beside it
is centred (`.page-focus`: approving a sign-in).

Layout: `.page` (full width, padding `--s-5 --s-6`; ≤ 640px: `--s-4`), `.stack` (column, gap `--s-4`; `.stack-sm` `--s-2`; `.stack-lg` `--s-5`),
`.cluster` (row, wrap, centre-aligned, gap `--s-2`), `.spread` (row, space-between, centre-aligned, gap `--s-3`),
`.grid-cards` (auto-fill minmax(260px,1fr), gap `--s-3`), `.split` (two columns, collapses ≤ 880px; each panel
keeps its own height — a short panel is never stretched into an empty box beside a long one), `.split-wide` (the
same, side by side only where each column gets 520px: commands and tables).

Surfaces: `.card` (surface, 1px `--line`, `--radius`, NO shadow, no padding), `.panel` (= card + padding `--s-4`),
`.panel-header` (spread, bottom hairline, padding `--s-3 --s-4`), `.divider`.
`.notice` (a sentence on `--sunken`; says something the page needs you to know), `.notice-action` (the sentence
takes the room, its buttons follow and wrap under it on a narrow screen), `.notice-accent` (`--accent-soft`: the
ONE notice on a page that leads to its main action, e.g. "3 skills have updates waiting" → Update all).

Text: `.page-title`, `.section-title`, `.muted`, `.meta` (xs + muted), `.mono`, `.truncate`, `.sr-only`,
`.link` (accent, underline on hover), `.page-intro` (what a page is for, in a sentence or two: muted, kept
to `--reading-max`, passed as a child of `PageHeader`; never a bare paragraph between the header and the content).

Controls: `.btn` (secondary: surface, 1px `--line-strong`, `--radius`, `--text-sm`/500, height 32px, padding 0 `--s-3`),
`.btn-primary` (ink background, bg-coloured text) — `.btn-accent` is kept as an alias of `.btn-primary`,
`.btn-ghost` (no border, hover `--hover`), `.btn-danger` (danger text; solid danger only as the confirm state),
`.btn-sm` (height 26px, `--text-xs`), `.icon-btn` (32×32, ghost, for icon-only), `.btn[disabled]` 50% opacity.
Hover = background step only. `:focus-visible` on every interactive element: `outline: 2px solid var(--accent); outline-offset: 2px`.

Fields: `.field` (label above control, gap `--s-1`), `.label` (`--text-sm`/500), `.hint` (`--text-xs` muted),
`.input` — the house rule stays: inputs are BORDERLESS on `--sunken` and "lift" to `--surface` on focus; the
lift now also draws `box-shadow: 0 0 0 1px var(--line-strong)` so focus is visible on every background.
`.input-sm`, `textarea.input`, `.input[aria-invalid="true"]` (danger hairline), `.error-text`.
No native `<select>` — the house `Dropdown` / `MultiSelect`.

Data: `.list` + `.row` (rows separated by hairlines, padding `--s-3 --s-4`, hover `--hover` when clickable),
`.table` (plain: header row `--text-xs`/500 muted, hairline rows, no zebra),
`.badge` (inline, `--radius-sm`, `--text-xs`/500, padding 1px 6px; tones `.badge-neutral` (default, sunken bg),
`.badge-accent`, `.badge-ok`, `.badge-warn`, `.badge-danger` — soft bg + strong text),
`.tag` (like badge-neutral but with a 1px line; for user tags), `.chip` kept as an alias of `.tag`,
`.count` (the small number bubble on a tab), `.dot` (8px status dot; `.dot-ok/.dot-warn/.dot-danger/.dot-muted`),
`.kbd`, `.code` (inline code), `.empty` (centred column, padding `--s-6`, muted; one sentence + one action),
`.facts` (a `dl` of label and value) and `.fact-mark` on a `dt` whose fact carries a verdict: the label gets a
tick or a triangle, `.is-look` (amber) or `.is-block` (red) when it did not pass. The shape says it; the tone
only repeats it.

**Before a new class is named, search `globals.css` for it.** `.check` is a checkbox there. A list that reused
the name (20 Dec 2026) inherited `width: 16px`, and its text ran down the page one letter a line. Types, lint
and the build all passed; only the picture showed it (`npm run screens`).

Navigation: `.tabs` (single row, horizontal scroll on overflow, NEVER wraps) + `.tab` (`--text-sm`/500, muted;
active = ink + 2px ink underline), `.subtabs` + `.subtab` (segmented: sunken track, active = surface; as
buttons through `SubTabs`, or as links with `.is-active` + `aria-current="page"` on a server page whose views
live in the address — the Skills list),
`.nav-item` (sidebar link; active = `--hover` bg + ink + 500), `.nav-group-label` (`--text-xs` muted, not uppercase).

Overlays: `.menu` / `.menu-item` (the existing `.phd-menu*` restyled), `.dialog` (+ `.dialog-backdrop`),
`.drawer` (right side, 45% of the window, 480 to 900px; the whole screen ≤ 640px), `.toast`, `.tip`.
A toast stands beside an open drawer, or under its head where there is no room: never over its Close button.
On a phone it stands at the bottom, and under the head of an open window: never over the window's buttons.

Rich text (`.phd-rich`, `.phd-doc`) keeps its typography; align its sizes to the tokens. A word in a table is
never broken: a table with no room scrolls inside itself.

## 3. Components (`src/components/ui/`) — use these, do not re-implement

- `PageHeader({ title, meta?, back?, actions?, children? })` — the ONE page header: optional back link,
  `.page-title`, a one-line `meta` (muted), actions on the right; children = a tab bar under it.
- `Tabs({ tabs, value, onChange, param? })` — `.tabs`; with `param` it syncs to the URL (`?tab=x`) so a
  reload or a shared link lands on the same tab. `SubTabs` — same API, `.subtabs`.
- `EmptyState({ icon?, title, body?, action? })`.
- `LoadFailed({ what, line?, silent?, ...failed })` — in place of a list that could not be loaded, with **Try again** (§6).
  `silent` where the page reads the words out itself, in a live region that was there before.
- `Badge({ tone, children })`, `StatusDot({ tone, label })`.
- `Field({ label, hint?, error?, children })`.
- `Dialog({ open, onClose, title, children, footer })`, `Drawer({ open, onClose, title, children })` — focus
  trap, Esc closes, backdrop click closes, `aria-modal`.
- `RelativeTime({ iso })` — "4 min ago", absolute time in `title`; one formatter (`lib/fmt.ts`).
- `CopyButton({ text, label? })`, `Spinner`, `Kbd`.
- `useDraft` / `useEdit` with `Unsaved` and `OtherText` (`src/components/`) — a field where a person writes more
  than a word. The words stay until they are saved, **Cancel** becomes **Discard**, and nobody's text is replaced
  without a question ([Drafts](drafts.md)).
- Existing house components stay and are restyled: `Dropdown`, `MultiSelect`, `ConfirmButton`
  (two-step destructive), `Tooltip`, `Toaster` (`toast()`), `AppScope`.

## 4. Shell (`src/app/layout.tsx` + `src/components/AppShell.tsx`)

Sidebar (`--sidebar-w`, surface, right hairline), top to bottom:
1. Brand: mark + "PhD Engineer" (`--text-md`/600).
1b. Search: a button that looks like a field (`.nav-search`), with the key beside it. It opens the
   command palette (§4c).
2. Nav groups (labels are quiet, sentence case):
   - (no label) Home `/` · Projects `/projects` · Boards `/boards`
   - Claude: Sessions `/sessions` · Devices `/devices` · Machine `/machine` (only where the server has a machine view: `navVisible.ts`) · Skills `/skills` · Connect `/connect`
   - Library: Drive `/drive` · Files `/files` · Guide `/guide`
3. Bottom: Access `/access` (shown when sign-in is on) · Settings `/settings` · Bin `/bin`, then a footer row:
   live indicator (`.dot` + "Live" / "Reconnecting"; not drawn while live updates are off, the default), theme toggle (icon button), user menu (name → Sign out).
Active item via `usePathname()`. Abbreviations move INTO Settings. `/claude` becomes `/sessions`.

≤ 880px: the sidebar is off-canvas; a 48px top bar shows a menu button, the page title, a Search
button and, with live updates on, the live dot.
The menu button opens the sidebar as a `.drawer` from the left. See §4b for the full phone/tablet rules.

Theme: `data-theme` is set by a tiny inline script in `<head>` BEFORE paint (localStorage `phd-theme`,
else `prefers-color-scheme`) — no flash of the wrong theme.

## 4b. Phone and tablet (the owner checks the dashboard remotely — this is a first-class target)

Three layouts, driven by width only (no user-agent sniffing). Breakpoints live in globals.css as
`@media (max-width: 640px)` (phone), `@media (max-width: 1024px)` (tablet and below).

| | phone ≤ 640px | tablet 641–1024px | desktop > 1024px |
|---|---|---|---|
| navigation | 48px top bar (menu button, page title, Search); sidebar is a left drawer | same as phone in portrait (≤ 880px); from 881px a 64px icon rail with tooltips | full sidebar |
| page padding | `--s-4` | `--s-5` | `--s-5 --s-6` |
| page header | title on its own line, actions wrap below (primary action full-width) | one line | one line |
| tab bars | one row, horizontal scroll with edge fade, active tab scrolled into view | same | same |
| `.split`, `.grid-cards` | one column | two columns | as designed |
| `.table` | each row becomes a stacked block: first cell is the title, the rest are `label: value` lines | table | table |
| `.table.services` | the same block | a block too: it goes by its own room, a table from 860px. An account is chosen in it, and a box that scrolls inside itself cuts off the menu | table, or blocks where the sidebar leaves less than 860px |
| board | lanes scroll horizontally with scroll-snap, one lane ≈ 86vw; lane picker in the header to jump | lanes ≈ 44vw | lanes share the width |
| drawer / dialog | full-screen sheet | 480px drawer / centred dialog | drawer 45% of the window, at most 900px / centred dialog |
| editors (notes, docs, SOP, prompt) | toolbar scrolls horizontally; editor is full-width; side lists collapse above it | two-pane | two-pane |
| touch | targets ≥ 40px, row actions always visible (never hover-only), no hover-only tooltips for meaning | same | hover allowed |

Also:
- `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`, safe-area
  insets respected by the top bar and bottom sheets (`env(safe-area-inset-*)`).
- Inputs use `font-size: 16px` on phone so iOS does not zoom the page on focus.
- Installable: `src/app/manifest.ts` (name, short_name "PhD", `display: "standalone"`, theme/background colour
  from the tokens, an SVG + PNG icon) so the dashboard can live on a phone's home screen.
- Nothing may scroll horizontally at 360px except a tab bar, a board, a code block or a wide table inside
  its own scroller.
- Every screen is checked at 390×844 (phone), 820×1180 (tablet portrait), 1180×820 (tablet landscape),
  1440×900 (desktop) and 2168×1150 (a large window), in light and dark. `npm run screens` takes those pictures of a dashboard
  running on this machine and names the pages that throw a script error or scroll sideways
  (`scripts/screens.mjs`). A screen is not "done" until its picture has been looked at.

## 4c. Search (the command palette: `shell/CommandPalette.tsx` + `shell/paletteModel.ts`, globals.css §22)

One box that finds anything in the workspace and jumps to any page. Design: `docs/designs/search.md`.

- **Opening.** Ctrl K (Cmd K on a Mac: exactly one of the two, because Ctrl K on a Mac deletes to the
  end of a line in a text field), the Search button in the sidebar, the Search button in the top bar.
  The same key closes it. A key that something under the cursor already used is left alone.
- **Shape.** A `.dialog` pinned near the top (`.palette`), 640px wide; ≤ 640px it is the full-screen
  sheet with a Close button beside the field. The field has no box of its own: the head row is the field.
- **Rows.** Nothing typed: "Recent" (what this person opened from the palette, kept in this browser,
  six at most, cleared on sign-out), then "Go to" with every page of the navigation. Typed: up to three
  matching pages, then the hits grouped by kind, the group of the best hit first. A row is one line
  (icon, title, ref and project at the end) plus the excerpt on a second, quieter line when there is one.
- **One highlight.** The selected row is the only row with a ground (`--hover`). The pointer MOVES the
  selection; it never shows a second "hovered" row beside the selected one.
- **Keys.** Up and Down move and wrap; Page Up and Page Down move by eight; Home and End go to the
  first and last row only while the field is empty (with words in it they are the caret's). Enter opens;
  Ctrl or Cmd with Enter opens in a new tab; Esc closes. Focus never leaves the field,
  except with Tab to **Try again**, which gives it back when it is pressed.
- **A row is a link** (`<a role="option">`): middle click and "open in a new tab" work as on any link.
- **Matches** are marked with `<mark>`: weight plus `--accent-soft`, never colour alone. Titles and
  excerpts are drawn as text; nothing stored in the workspace is ever turned into markup.
- **Honesty.** While the answer for the typed words is on its way, the old hits stay (no flicker), a
  `Spinner` shows in the head, and Enter does not open an old hit. An answer that is not whole says so
  under the list ("Not searched just now: …", "Only the newest part was searched: …"). A failure
  says why under the list, with **Try again** beside it (`LoadFailed`), and the page rows still work.
- **Screen readers.** The field is a `combobox` that controls a `listbox` of `option`s in labelled
  `group`s; the selected option is announced through `aria-activedescendant`; the count, or why it
  failed, is spoken from a polite live region once the answer is in, and never while typing. The button names its key with
  `aria-keyshortcuts`.
- **Copy.** Keys are written in words (`Kbd`): "Up", "Down", "Enter", "Esc", "Ctrl K".

## 4c2. Lists that open: the highlight follows the mouse only when it moves

`Dropdown`, `MultiSelect`, the block menu, the skill list, the abbreviation menu and the icon picker mark one row, and
Enter picks it. A list can open right below a mouse at rest. The row there must not take the mark from the current
choice, so a row listens to `onMouseMove` and never to `onMouseEnter` (rule `resting-mouse` in `lib/ui/rules.ts`).

## 4d. The `//` skill picker (`MarkdownEditor.tsx` + `skills/skillPicker.ts`, globals.css `.skill-menu`)

In the Prompt tab's parts (the editor's `skillPicker`), `//` names a skill from the App global skills.

- **Opening.** `//` at the start of a word (after a space, a line start, `(`, `[` or a backtick).
  Never inside a word (`https://`) and never in a fenced code block. The list opens under the caret
  and stays there while the name is typed.
- **Rows.** The published skills only: the title over one line of the description, the name at the
  end in mono. Eight rows; the name's start, then the name, then the title, then the description.
- **Keys.** Up and Down move and wrap; Enter or Tab inserts; Esc closes. Enter with no rows is a new
  line. Focus never leaves the text field.
- **What is inserted:** `` `skill:<name>` `` and a space (bare `skill:<name>` inside inline code).
- **Screen readers.** The field names the list (`aria-controls`) and the active option
  (`aria-activedescendant`); the editor's polite status line says how many match and the keys, in
  words; with nothing to show it says why (loading, nothing published, no match, could not load).
- The block menu (`/`) and the skill list are one positioned element: the caret position is the
  editor's one allowed inline style.

The library's page is titled **App global skills** (the owner's name for it); the navigation keeps
the plain noun **Skills**.

## 5. Page patterns

Every page: `<div class="page">` → `PageHeader` → content. Titles are plain nouns: "Home", "Projects",
"Boards", "Sessions", "Devices", "Connect", "Drive", "Files", "Guide", "Access", "Settings", "Bin".

Guide (`/guide`) — each section shows the screens it speaks of. A picture stands below its list of steps, with the numbers of the
steps beside the buttons, in the look (light or dark) that the page has. A click opens it in its own size. It is taken by
`npm run pictures`, never by hand, with made-up names.

Home (`/`) — what needs attention, not counts:
1. "Waiting for you" — cards sitting in a UAT lane (title, project, since when) → opens the card.
2. "Sessions" — Claude Code sessions active in the last 24 h across devices (project, device, last activity).
3. "Recent activity" — the latest log lines across projects (who, what, project, when).
4. "Projects" — compact rows: swatch, name, open cards, last activity.
Each section is a `.panel` with a `.panel-header`; an empty section collapses to one muted line.

Project page (`/projects/[id]`) — ONE row of primary tabs, URL-synced (`?tab=`):

| tab | holds | sub-tabs (`?sub=`) |
|---|---|---|
| Overview | repo + setup facts, description, AI philosophy, connected projects, tech stack, key numbers | — |
| Board | the project's board (cards; filter All / Tasks / Bugs) | — |
| SOP | the SOP steps, "Copy for Claude" | — |
| Prompt | the prompt template | — |
| Sessions | Claude Code sessions of this project across devices | Sessions · Memory & skills |
| Code | what the index knows | Features · Stack · Directory · Git · Frappe (a bench or one app) · Rust (Rust only) |
| Knowledge | written context | Memory · Docs · Notes · Roadmap |
| Files | binary things | Attachments · Assets |
| Activity | the AI log | — |

Header: back link, brand swatch, project name (`.page-title`, ink — NOT brand-coloured), `#ref` in mono muted.

Board: lanes are plain columns (sunken track, hairline), cards are `.card` rows: title (500), then one
meta line: `#ref` · kind badge (Bug = `.badge-danger`, Task = `.badge-neutral`) · priority (text, only when set)
· app (bench) · tags as `.tag`. No coloured card backgrounds, no left colour bars, no halos, no "CRITICAL".
The card opens in a `Drawer`.

Files (`/files`, and the project's Files tab pre-filtered to that project) — every uploaded file in one
list, whatever put it there: pasted into a prompt or a card, dropped into the Drive, attached to a project.
The names come at once (`GET /api/files?list=1`), where each file is used some seconds later
(`GET /api/files/places`). Until then the summary line ends with a `Spinner` and "Looking up where each file is
used", and no row, count or filter says "unused". If it fails, a `.notice` above the summary says so and offers
"Try again"; the list stays. Toolbar: project filter, kind filter (All · Pasted · Assets · Drive),
"Unused only", search; all of them narrow down the list the page already has. Rows: thumbnail (images) or type
icon, name, project, where it is used ("Card #card12", or "Not used" in muted), who added it and how (`source`),
size, `RelativeTime`. Row checkbox + a bulk bar: "Delete N files". Deleting a file that is still used asks once,
naming where, and says so when it is not known yet. A summary line above the list: "214 files · 96 MB · 31 unused
(12 MB)" and, when a retention is set, "Unused pasted files are removed after 30 days" with a link to the setting.
An image row opens a `Dialog` preview.

Uploads into Drive and Assets (`useUpload.tsx`): when a name is taken, one `Dialog` names all of them before the first
file is sent. **Replace** (primary) · **Keep both** · **Cancel**, and Escape cancels. The receipt says when an older file
went to the Bin. No file ever takes the place of another one without this question. While files are on their way, the
drop zone says "Uploading files", and what is dropped meanwhile follows after them. Files that did not arrive are told in
one toast for each reason: three names, then "and 24 more". A name that the server writes in
another way is shown both ways.

Skills (`/skills`) — the App global skills. ONE segmented control says which list is showing: **All skills** ·
**Update requests** (`?show=waiting`) · **Deleted** (`?show=deleted`, only when there are any), each with its
count. It sits first in the toolbar, then the search (which searches the view it is in), then the tags.
- **All skills**: a row is a skill: title, `name` in mono, version, files, size, changed; the description
  (two lines); a badge for what waits on it.
- **Update requests**: a row is a REQUEST to decide, and answers what the owner asks before opening it:
  `v1 → v2` (or "new skill"), who sent it, when, how much changed; the sender's note (or "No note says what
  changed."); the verdict against the standard checks as one badge (green "Passed every check", amber or
  red "N things to look at") followed by the label of each finding. Actions: Review · Reject · Publish.
  Publish is offered on the row only when no finding blocks; none of the three is primary (the banner's
  **Update all** is the view's one primary action).
- The banner above (`.notice-accent`, the page's one leading notice): "N update requests are waiting", then
  **Review** (not on the requests view: it would lead where the person is) and **Update all** for the owner.
  A team member is told the owner decides, and is shown no publish button anywhere.

A skill's page (`/skills/[name]`, `?v=` for one version) — sections a panel's gap apart (`.stack`):
the state notice with its actions; **Standard checks** (a waiting version only): the verdict badge in the
panel header, then EVERY check as a fact (`.facts`, the label carrying a tick or a triangle through
`.fact-mark`), passed ones muted and findings in ink, so a clean version visibly shows that it was checked;
SKILL.md; Use it; Files (the tree, with each file's change against the published version); Versions;
Devices; Settings (the owner).

Lists (projects, boards, sessions, devices, keys, attachments): `.list`/`.table` rows by default; a card
grid only where a thumbnail carries information (Drive grid, assets).

Forms: one column, `Field`s, primary action bottom-left, destructive actions separated and two-step.

## 6. Copy

- Sentence case everywhere. Buttons are verbs ("Add card", "Create key", "Copy command").
- Say what a thing IS or DOES in the fewest words; no adjectives ("powerful", "seamless", "smart",
  "big-brain"), no exclamation marks, no "simply/just", no talking about the product's roadmap.
- Helper text only when a consequence is not obvious (destructive, irreversible, security-relevant,
  or "shown once"); one line, under the control.
- Empty state = one sentence + one action ("No cards yet." [Add card]).
- **An empty state stands only where an answer said that there is nothing.** A person who reads "Nothing in
  memory yet" after a request that failed believes that the work is gone (#card1370). While it loads, show a
  `Spinner`. When it failed, show `LoadFailed`: what could not be loaded, why, and **Try again** beside it. A
  count follows the same rule: no number until it is known.
- What was on the screen stays when it could not be read again, with one line that says so.
  A page that the server cannot draw at all says it in the same words, with the menu around it (`src/app/error.tsx`).
  An address that leads nowhere names the Bin, in the theme the person chose (`src/app/not-found.tsx`).
- **The hint of an editor** (`.editor-hint`: "Drop images here", "Uploading image") stands beside the tools, and below
  them where there is no room. On a phone it is shown only while a picture is on its way.
- **An editor opens only when the stored text is known.** An empty one after a request that failed replaces what
  was written with the first words saved in it.
- Errors: what happened + what to do next. Never a raw exception string. "Try again" only where another try can
  help. What is gone was deleted by somebody: "This was deleted meanwhile. Copy any text you need, then load the
  page again." (`failure` in `board/api.ts`.)
- What the server refuses as it stands is told in its own words, because they name the text and the number: "The title was
  not saved. The title is too long: 412 characters, and 300 is the most." `failure` puts what did not work in front,
  `refusal` gives the server's words alone. A page writes no sentence of its own for it (#card1796).
- A field or a form closes when the server has what was typed, not when the button is pressed. After a refusal or a lost
  connection it is still open with the words, says why, and what is sent again is only what is left.
- A field with `maxLength` takes the beginning of a longer text that is pasted, and no letter more once it is full. The shell
  says how much is missing, or once that the field is full (`ui/fieldLimits.ts`), for every field, so a form does nothing for
  it. A new password has no `maxLength`: the server says it.
- Times are relative with the absolute time on hover; dates `13 Dec 2026`.
- Numbers get units and context ("267 files · indexed 4 min ago by macbook").
- Refs (`#card34`, `#proj1`) are mono, muted, copyable.

## 7. Accessibility + behaviour

- Every interactive element is reachable by Tab, shows `:focus-visible`, and has an accessible name.
- Colour is never the only signal (a Bug badge says "Bug"; a status dot has a text label).
- Contrast ≥ 4.5:1 for text (the tokens above satisfy this in both themes).
- Targets ≥ 32px (≥ 40px on touch widths).
- A button is switched off with `disabled` while its request runs, and the shell keeps the place of the keyboard: the button
  has the focus again afterwards, or the next control of its row or list when it is gone (`ui/keepFocus.ts`). When the last row
  goes with its whole list, the button has named who has it then: the field or the button that adds a new one.
- A refusal stands under the field it is about. Any other one has a line of its own above the buttons of its form.
- After a refused save the question **Someone changed … after you began** has the focus, unless the person is elsewhere by then.
- A button that is off because there is nothing to save is `aria-disabled`, so that it keeps the focus after a save (#card1721).
- A question that is answered gives the focus back to its button (`ConfirmButton`), and **All notes** to the note that was open.
  An editor that closes gives it back to the button that opened it (`ui/useFocusBack.ts`): the texts of a card, the pages in Docs,
  the text of a group, the words of a connection and the form **Connect a project** (**Connected projects**). The choice between two
  texts (`OtherText`) hands on to the field below it. The field for a new name of a lane, a file or a folder does the same after
  Enter and Escape, and not when the person leaves it: that saves too.
- Overlays trap focus and restore it on close; Esc closes. An element with `tabindex="-1"` (a listbox
  option, an unselected tab) is not a Tab stop and is not counted as one by the trap.
- Loading inside a page that is open: keep the previous content and show a small `Spinner` in the
  header; skeletons only for first paint of a long list. Never a full-page spinner.
- While the server cannot be reached, one line at the top of the page says it (`shell/ServerAway`). When it is
  back, the open page reads again by itself, once. Never under words that somebody may be typing: that read is
  owed, and made when the editor is closed. A form that is always on the page marks itself with `data-empty`
  while nothing is typed in it, or the page around it would never be read again.
- When the sign-in has ended, the same place says that, with **Sign in again** (`shell/SignedOut`). Never both lines.
  Both stay in view while the page is scrolled (`.shell-line`).
- A press never looks lost. When the next page takes longer than 0.2 seconds, a line runs along the top
  of the window and the old page fades until the new one is there (`shell/PageWait.tsx`). That covers
  the menu, links, the search palette and Back. No page has a `loading.tsx`: React keeps such a frame for
  at least 0.3 seconds, which makes a quick page slower.
- A lane of a board draws its first 50 cards, then **Show 50 more**. Counts, search and filters cover all of them.
- A page keeps current when its reader comes back to it, after their own changes and on a Refresh button. No
  timer: anything on a timer runs only where live updates are on (`useRuntime().live`). There are three
  exceptions. A page shared with a guest asks once a minute whether its link still works, so that it
  leaves the screen soon after the owner ends the access. The Machine page shows a computer’s load as it
  is now, and exists only on a computer. The GitHub sign on a project asks once an hour.
- **Show 40 more** goes away with the last rows. It hands the focus to the first new row, on the board and in every other list (rule
  `more-rows` in `lib/ui/rules.ts`).
- An update from outside must not steal focus, move the scroll position, or clobber a field being edited.
