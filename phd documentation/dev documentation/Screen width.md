# Screen width

Every screen uses the whole width of the window. The owner asked for this on 22 December 2026, because a large window showed the content in half its width.

| Part | Width |
| --- | --- |
| A page (`.page`) | The whole window, with the normal page margin |
| The panel a card opens in (`.drawer`) | 45% of the window, from 480 to 900px. The whole screen on a phone |
| A form field on a page (`.form-narrow`, `.form-card`) | At most 560px. The panel around it reaches the edge of the page |
| A form field in a drawer | The whole drawer, because the drawer has its own limit |
| A line of help (`.hint`) | At most 760px |
| Two columns of commands or tables (`.split-wide`) | Side by side where each gets 520px |
| A page with one form and no menu (`.page-focus`) | 520px, centred |
| The full-screen reader | A narrow column, for long text |

Do not add a maximum width to a page. The rule is in `src/app/globals.css` and `docs/ui-spec.md`.

A word in a Markdown table is never broken. A table with no room scrolls inside itself, and the page does not. The document editor is the exception: its table cannot scroll, so a long word breaks.

The line below a title breaks a long word too, in a list (`.row-meta`) and on a card of the board (`.card-meta`). Until 28 Dec 2026 the name of an app with more than about 20 letters ran over the edge of its card.

`npm run screens -- --sizes large` takes pictures of a 2168 by 1150 window. Look at that size as well as a phone, a tablet and a laptop.
