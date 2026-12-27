# When the connection is gone

A list that could not be loaded says so and offers **Try again**. Nothing on a page says "nothing here" unless the server said it. When the server is back, the open page reads again by itself, once (#card1370).

## What a person sees

| Situation | On the screen |
|---|---|
| The first request of a list fails | "The memory could not be loaded.", the reason, and **Try again** |
| A list on the screen cannot be read again | The list stays, with "The memory could not be read again. You see what was loaded before." |
| The server was looked for more than once and is not there | One line at the top of every page: "The server cannot be reached. What you see here may be old." |
| The server is there and cannot draw the page, for example because its database is still away | "This page could not be loaded." and **Try again**, with the menu around it |
| The sign-in has expired | "You do not have permission for this, or your sign-in has expired." Where a page shows the server's own reason: "Your sign-in has expired. Reload the page and sign in again." (`src/proxy.ts`). Neither is called a lost connection |

## The parts

| File in the dashboard | What it does |
|---|---|
| `src/lib/liveConnection.ts` | Notices that the connection was gone, looks for the server, and tells the page once that it is back |
| `src/components/ui/useFetched.ts` | Reads a list. `failed` says why there is none, `failed.stale` that an older one is on the screen |
| `src/components/ui/LoadFailed.tsx` | The one message for all of them |
| `src/app/error.tsx` | The same message in place of a page that the server could not draw |
| `src/components/shell/ServerAway.tsx` | The line at the top. Pages that the server renders have no request of their own that could fail |

## How the server is looked for

The browser's `online` event says only that there is a network. So does a request that reached nobody, the other way round. In both cases the page asks `/api/live`, at once or after 1, 2, 4, 8 and 15 seconds, and then stops. It starts again when the reader comes back to the page, when the browser finds a network, or with **Try again**. The first answer sends every listener one `resync` with `lost: true`.

The browser reports a network that returns, so the page asks at once. Nothing reports a server that returns: it is found at the next look, up to 15 seconds later, and not by itself when it was away for longer than half a minute.

With live updates on (`PHD_LIVE_UPDATES=1`) the page holds a line, and the browser opens it again every few seconds while the server is away. That finds a server at any time. A request that reached nobody while the line seems to stand has it opened anew.

`/api/live` reads nothing from the database. The lists read once each, and only those on the screen.

## Rules

- `data ?? []` on its own makes a failed request look like an empty list. Show `failed`.
- No editor opens before the stored text is known. Until 27 December 2026 the notes of a product opened empty after a request that failed, and saving them replaced what was there.
- Nothing is read again under words that somebody may be typing (`mayBeWriting`). The read is owed, and made as soon as the editor or the window is closed and the field is left (`onceFree`). A page of the server follows the same rule.
- Memory and the SOP always have an empty text field on the page. Their form sets `data-empty` while nothing is typed in it. Without that they would never be read again by themselves.
- A page of the server is never asked for before the server has answered: when that request fails, Next loads the whole page and typed words are gone. The **Try again** of such a page asks first too (`useAskAgain` in `src/lib/useRefresh.ts`). A proxy that answers 502 counts as nobody.
- A page that is read again comes without the frame around it, which says who is signed in. `src/components/ui/LiveRefresh.tsx` brings that along.

## How to check it

`test/loadFailed.test.ts`, `test/liveUpdates.test.ts` and `test/pageRefresh.test.ts` hold the rules. In a browser: open a project, choose **Offline** in the network panel of the developer tools, and go through the tabs. Choose **No throttling**: the open tab reads again. Then stop the server of a local dashboard, come back to an open page after half a minute, and start the server again.
