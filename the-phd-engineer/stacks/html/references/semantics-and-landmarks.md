# HTML — semantic elements, headings and landmarks

This page explains how to choose an element, how headings and landmarks give a page its structure, and when a link, a button, a list or a table is the right tool.

> Read on 2026-12-16: MDN's pages on the heading elements, the `a` and `button` elements and
> "Text labels and names", MDN's article on landmark roles (written in early 2023), and W3C's
> "ARIA in HTML" Recommendation. The sections on lists and tables are long-standing practice
> and were not re-read on that date.

## Choosing an element

Ask what the content is, not how it should look. The look is the stylesheet's job.

| The content is | Use | Not |
|---|---|---|
| The page's main content | `main` (one per page) | `div id="main"` |
| Site or section navigation | `nav` | `div class="nav"` |
| A self-contained item (post, card, comment) | `article` | `div` |
| A titled part of a page | `section` with a heading | `div` |
| Loosely related side content | `aside` | `div class="sidebar"` |
| A title for what follows | `h1` to `h6` | bold text |
| A set of items | `ul`, `ol` or `dl` | lines separated by `br` |
| Rows and columns of data | `table` | nested `div` elements |
| Navigation to a URL | `a href` | `button` or `span` with a click handler |
| An action on this page | `button type="button"` | `a href="#"` or `div` |
| A site search form | `search` around the form | `div` |
| Nothing: a hook for styling only | `div` or `span` | a semantic element used for its default look |

`div` and `span` are correct when the content has no meaning of its own. Reaching for them for
something that does is where the problems start.

## Headings

MDN's rules, as read:

- Do not use a heading to make text large, and do not pick a level for its size. Size is CSS.
- Do not skip levels. After an `h2` comes another `h2` or an `h3`, never an `h4`.
- Prefer one `h1` per page, describing the page the way its `title` does.

```html
<!-- Wrong: the level was chosen for its size -->
<h1>Orders</h1>
<h4>Open orders</h4>

<!-- Right -->
<h1>Orders</h1>
<h2>Open orders</h2>
<h3>Awaiting payment</h3>
```

The reason is navigation. People using a screen reader commonly jump from heading to heading
to learn what a page holds, and most screen readers can list every heading. A skipped level
reads as a missing part.

Closing a subsection may "skip" upward: after an `h4`, the next section can start with an `h2`.
What is not allowed is skipping on the way down.

**The outline algorithm never existed in browsers.** Older tutorials say each `section` can
start again at `h1`. MDN is plain that this was never a best practice and is now
non-conforming. Until May 2025 the standard at least styled such an `h1` smaller; that default
was removed, so a nested `h1` now also looks like a page title. Write the real level.

In a component that does not know where it will be placed, take the heading level as a
parameter. MDN names two new global attributes, `headingoffset` and `headingreset`, that adjust
computed levels; their support status was not on the page read, so do not rely on them yet.

Every heading must have text. An empty heading, or one hidden with `display: none` or
`aria-hidden="true"`, leaves a hole in the list a screen reader builds.

## Landmarks

Landmarks are the regions assistive technology can jump between. The right elements create
them without any `role` attribute.

| Element | Landmark role | Condition |
|---|---|---|
| `header` | banner | Only when it is not inside `article`, `aside`, `main`, `nav` or `section` |
| `nav` | navigation | Always |
| `main` | main | One per page |
| `aside` | complementary | No condition in the pages read; check a nested `aside` |
| `footer` | contentinfo | Same condition as `header` |
| `section` | region | Only when it has an accessible name |
| `form` | form | Only when it has an accessible name |

A basic page:

```html
<body>
  <a class="skip-link" href="#main">Skip to main content</a>
  <header>…site name, logo…</header>
  <nav aria-label="Primary">…</nav>
  <main id="main">
    <h1>Orders</h1>
    <section aria-labelledby="open-heading">
      <h2 id="open-heading">Open orders</h2>
      …
    </section>
  </main>
  <footer>
    <nav aria-label="Footer">…</nav>
  </footer>
</body>
```

- **Name repeated landmarks.** Two `nav` elements need `aria-label` each so they can be told
  apart. Leave the word "navigation" out of the label: a screen reader announces
  `aria-label="Primary"` on a `nav` as "Primary navigation".
- **Name a `section` from its heading** with `aria-labelledby`, as above. Without a name it is
  not a landmark, which is usually fine. Not every section deserves to be one: a landmark is a
  place a person would want to jump to.
- **Put a skip link first.** A link placed as early as possible in `body` that points at the
  start of the main content. CSS usually hides it off screen until it receives focus.
- **Do not add the role the element already has.** `nav role="navigation"` and
  `main role="main"` are redundant, and "ARIA in HTML" marks such repeats as not recommended.
  Old code added them for browsers that are gone.

The `search` element wraps a search form and gives it the search landmark. It is in web.dev's
Baseline 2023 list. MDN's landmark article predates its support and still shows
`form role="search"`; the element's own page was not read for this skill, so confirm how it is
exposed in the browsers you support before removing a `role="search"` that already works.

## Links and buttons

MDN's guidance on the `a` element, as read:

- **Only use a link for navigation to a real URL.** Anchors are "often abused as fake buttons"
  with `href="#"` or `href="javascript:void(0)"`. Use a `button` instead.
- **The link text says where the link goes, even out of context.** Link text is often read
  on its own, away from the sentence around it. Ten links that all read "click here" or "more"
  tell nothing.
- **Say when a link does something unexpected.** A link that opens a new tab or starts a
  download should say so in its text.
- An `a` without `href` is not a link: its role is generic.

```html
<!-- Wrong -->
<a href="#" onclick="openMenu()">Menu</a>
<p>To read the report, <a href="/reports/q3.pdf">click here</a>.</p>

<!-- Right -->
<button type="button" id="menu-button">Menu</button>
<p><a href="/reports/q3.pdf">Read the third-quarter report (PDF)</a>.</p>
```

And on `button`:

- **Set `type`.** For a button associated with a form the default is `submit`. MDN's warning:
  a button that is not for submitting must be `type="button"`, or it will try to submit the
  form and may destroy the page's current state.
- **An icon-only button has no name.** Put text inside it. The text can be hidden visually
  with the project's visually-hidden class, but it must be in the element.
- **`disabled` removes the button from focus.** A disabled button "cannot be pressed or
  focused", so a keyboard user cannot reach it to learn why it is disabled. Where the reason
  matters, keep the button enabled and explain on activation.
- Clicking a button does not focus it in Safari, by design. Do not build behaviour on a button
  holding focus after a click.

```html
<button type="button" class="icon-button">
  <svg aria-hidden="true">…</svg>
  <span class="visually-hidden">Close</span>
</button>
```

## Lists and tables

This section is long-standing practice, not re-read on the check date.

- A group of links in a `nav` is a `ul`. A screen reader then announces how many items there
  are. Steps in order are an `ol`. Name and value pairs are a `dl`.
- Use `table` for data that has rows and columns, and only for that. Give it a `caption`,
  mark header cells with `th`, and set `scope="col"` or `scope="row"` on them so each data
  cell is announced with its headers. Layout belongs to CSS Grid, never to a table.

## In templates and components

The rules apply to the HTML that reaches the browser. A component named `Card` that renders a
`div` with a click handler has the same fault as the raw `div`.

- Inspect the rendered DOM, not the template, when checking structure. Wrappers a framework
  adds can put a `div` between a `ul` and its `li`, which is invalid.
- JSX renames two attributes, `class` to `className` and `for` to `htmlFor`. `aria-*`
  attributes keep their hyphenated names. This is long-standing behaviour, not re-read.
- Give a reusable component its heading level, its landmark name and its link text as
  parameters. The component cannot know them.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/Heading_Elements
- https://developer.mozilla.org/en-US/blog/aria-accessibility-html-landmark-roles/
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/a
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button
- https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Understanding_WCAG/Text_labels_and_names
- https://www.w3.org/TR/2026/REC-html-aria-20260811/
- https://web.dev/baseline/2023
