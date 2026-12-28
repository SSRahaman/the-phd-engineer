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
| `EmptyState` | `title`, `body?`, `icon?`, `action?` — only where an answer said that there is nothing |
| `LoadFailed` | `what` ("The memory"), `line?` (inside a panel), `silent?` (the caller reads it out itself, as the search does), and `failed` of `useFetched` — what could not be loaded, why, and "Try again" |
| `PartFailed` | `what` — the same line for a part that a page of the server could not read |
| `Badge` | `tone?: "neutral" \| "accent" \| "ok" \| "warn" \| "danger"`, `children` |
| `StatusDot` | `tone: "ok" \| "warn" \| "danger" \| "muted"`, `label`, `hideLabel?` |
| `Field` | `label`, `hint?`, `error?`, one child control (gets `id` and the aria wiring) |
| `TagField` | `ref?`, `label`, `onAdd: (tag) => boolean \| Promise<boolean>` — the small field behind the tags of a note or a file. Enter and leaving the field take the tag, and another window in front does not. It stays in the field until `onAdd` says yes. While a button is pressed the tag waits until it is let go, or the row would grow and the button move away under the pointer (#card1801) |
| `Dialog` | `open`, `onClose`, `title`, `children`, `footer?` (primary first), `wide?` |
| `Drawer` | `open`, `onClose`, `title`, `meta?`, `children`, `footer?`, `side?: "right" \| "left"` |
| `MenuButton` | `ref?` (the trigger, for `useFocusBack`), `label`, `items: { id, label, icon?, onSelect, disabled?, danger?, checked? }[]`, `children?`, `className?`, `align?`, `header?`, `showLabel?` |
| `RelativeTime` | `iso`, `className?` — the one way a time is shown |
| `CopyButton` | `text`, `label?` (text button when set, icon button otherwise), `name?` |
| `Pager` | `page`, `pages`, `hrefFor(page)`. Server-safe. |
| `LiveRefresh` | `areas`, `projectId?` — reads a server-rendered page again when its reader comes back to the tab, or to the page with Back and Forward, and on each change with live updates on. Not while someone may be writing: then it is made as soon as they go to another tab or close the card. The page comes without the frame around it, so it also brings who is signed in. `PageRefresh` is its half in the browser |
| `Swatch` | `color?` — a project's brand colour (the one inline colour) |
| `Spinner` | `label?` |
| `Kbd` | `children` |

`useFetched<T>(url)` `→ { data, failed, reload, setData }` reads a list. `data` is `undefined` while it loads
and `null` when it could not be loaded. Show `failed`, or a request that failed looks like an empty list:

```tsx
const { data, failed } = useFetched<Note[]>(url);
if (data === undefined) return <Spinner label="Loading notes" />;
return <>
  {failed && <LoadFailed what="The notes" {...failed} />}   {/* also when an older list stays on the screen */}
  {data?.length === 0 && <EmptyState title="No notes yet." />}
  …
</>;
```

`useFetched(url, first)` shows `first`, which the server has rendered, and asks for nothing until `reload()`.
`anyFailed(a, b)` makes one message of several lists that are one part of the page. A form that is always on the
page sets `data-empty` on its section while nothing is typed in it (`mayBeWriting` in `lib/useLive.ts`).

When the connection was gone it reads once more by itself ([lib/liveConnection.ts](../../lib/liveConnection.ts)).
A list with a request of its own uses `getJson()`, which has the server looked for when nobody answered, and
listens with `useLive`.

`useFocusBack()` `→ [section, button, closing]` gives the focus back to the button that opened an editor or a form. Both refs go on
the elements, and `closing()` is called as it closes. A button that comes later than that, such as a product that a search does
not find, leaves the focus to whoever has gone on by then (`test/keepFocus.test.ts`, #card1721).

**A button that waits for the server** needs `disabled={busy}` and nothing more. `test/uiRules.test.ts` finds the button of a
form without it (#card1720). The browser forgets the focus of a button that is switched off, so the shell watches for it
(`watchFocus` in `keepFocus.ts`, #card1677):

| When the answer is there | The keyboard is on |
| --- | --- |
| The button is switched on again | The button |
| It is gone, as after **Restore** in the Bin | The next control of its row, else of the row below or above. Never of another panel |
| It went away without waiting for anything, as **Cancel** under **Access → Sign-in**, **Clear** on the **Skills** page, **Discard** in a note and **Use it** under **Code → Git** | The same. Such a button calls `keepFocus(e.currentTarget)` as it is pressed (#card1721) |
| **Cancel**, **Discard**, Escape or a save closed an editor or a form, as **Add card** on a board | The button that opened it (`useFocusBack`). Under **Settings → Git credentials** that is **Add account**, or **Update access** of the row |
| The last row took its whole list along, as on the **Roadmap** and under **Access → People → Invitations** | What the button has named: `orElse` of `ConfirmButton`, or of `keepFocus`. It is a `ref`: the field **New roadmap item**, the button **Invite person** (#card1795) |
| Enter or Escape closed the field for a new name, of a lane and of a file or folder in the **Drive** | The button that opened it (`useFocusBack`, #card1795). Leaving the field saves too, and calls nobody back. Enter needs `preventDefault`, or the same press opens the menu or the field again |
| The open page of **Docs** was deleted | The next page in the list, or **New page** after the last one (#card1795) |
| The **x** took a tag out of a note | The field **Add a tag**, also when it only comes back with that. Never the **x** of the next tag: an Enter that is held down would take all of them away. Only after a key: on a phone the field would open the keyboard (#card1795) |
| The last tag that fits took the field for tags away, in a note | The sentence that stands there then, with `ref={takeFocus}` and `tabIndex={-1}`. The next control is the **x** of that tag, and one more Enter took it away (#card1797) |
| A question stands in its way: someone changed the text meanwhile (`OtherText`) | The question. Its box is `ref={takeFocus}` with `tabIndex={-1}` (#card1721). Of several questions, as in the form of a project, the first has it, and an answer hands on to the next |
| Nothing is left to save, as in **Settings**, after **Grant view access**, **Enable auto-sync** and **Open pull request** | The button. It is dimmed with `aria-disabled` and not switched off, and the save does nothing then |
| The person went on meanwhile, with Tab or the mouse | Whatever they chose |

A list that is closed gets the focus on its heading (`summary`): Chrome refuses it to what is inside. Before that was known, the
keyboard was on nothing after the last entry of Memory was removed.

`keepFocus(el)` does the same for a button that is new on the page: `ConfirmButton` after its question, and whatever opened a dialog.
`useFocusBack` holds its button in the same way, as in `PromptButton` after its field: an SOP step that Claude deleted goes as its editor closes.
A product under **Settings → Resources** stands in place of the list: `takeFocus` on **All products** has the keyboard, and the same product
in the list has it again afterwards. `takeFocus` gives it only to who was held: the field of **Add product** goes with the list too, so
`PromptButton` holds it on Enter, as `TagField` does (#card1795).
It also stands in a button that goes away as it is pressed: the choice between two texts (`OtherText`).
While nothing waits, only the attribute `disabled` is watched. On a board with 300 cards that is nine short calls for a search, three
refreshes and an opened card (measured on 28 December 2026).

`watchLimits` (`fieldLimits.ts`) runs once in the shell too. A field with `maxLength` takes the beginning of a longer text that is pasted,
and no letter more once it is full. The browser says nothing of either. A message counts what is missing (#card1796), or says that the
field is full, once until there is room again (#card1801).

`startHere` is the `ref` of a form that opens inside a page: its first field takes the keyboard, so the window goes there. The form
that connects a project opens below the services of a product, and was out of sight (#card1611). When it closes, the button that
opened it has the focus again (`useFocusBack`, `test/uiRules.test.ts`).

`useEarlyWords(form)` `→ ready` is for a form that the server sends with its fields, such as the sign-in: words that were typed
before the page's script was there are kept. Put `ref={form}` on the form and `disabled={busy || !ready}` on its button.

Other hooks and constants: `useModal(ref, open, onClose)` (focus trap, Esc, scroll lock — used by
`Dialog`, `Drawer` and the command palette; an element with `tabindex="-1"` is not a Tab stop
for the trap), `useHydrated()`, `scrollWithin()` (brings an item into view in its own list, never moving the page), `tokens.ts` (`THEME_COLOR`, `THEME_KEY`).

Put `data-autofocus` on the element a `Dialog` or `Drawer` should focus first.

House components one level up, same system: `Dropdown`, `MultiSelect`, `ConfirmButton`,
`Tooltip` / `HelpTip`, `Toaster` (`toast(message, type)`), `ThemeToggle`.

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
