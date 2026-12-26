# Speed

Since 24 Dec 2026 the browser needs about 0.05 seconds instead of 0.4 to open the largest board, and opening it again costs 9 billed rows instead of 3,839. When a page still takes longer than 0.2 seconds, the dashboard shows that it is on its way. This page says where the time went, what was changed, which rules keep it fast, and what is left.

## Where the time went

From the log of the live service on 22 and 23 Dec 2026, time on the server only:

| A person asked for | Usual | One in ten |
| --- | --- | --- |
| The largest board, 1,320 cards | 0.89 s | 1.41 s |
| Its page, opened fresh | 1.89 s | 3.06 s |
| The page of that project | 1.3 to 2.0 s | 2.6 to 3.8 s |
| Home | 0.94 s | 1.26 s |
| Sessions, Devices, Skills, Guide | 0.01 to 0.02 s | up to 0.16 s |
| The first request after the server has slept | 5 to 9 s | |
| The sync status in Knowledge | 4.9 s | 6.7 s |
| Files | 13.6 s for a project, 20.6 s for everything | |

The browser then needed 0.35 s to draw the board, and nothing on the screen moved before that.

Some of the time went to work nobody had asked for. Next prepares every link in view, and to name the tab of a board the server read all its cards: 604 times, 290 seconds in those two days.

## What was changed

- **A press never looks lost.** When the next page takes longer than 0.2 s, a line runs along the top of the window and the old page fades (`shell/PageWait.tsx`). Before, nothing moved until the page was there.
- **Less to send and to draw.** A board travels without descriptions, and a lane draws 50 cards. See [Board totals](Board.md).
- **Less to read.** The server keeps the cards of a board and the list of a project’s pages, and asks only for what changed. See [Database reads](Database%20reads.md).
- **Files shows the names first.** Where each file is used follows in a second answer, and the search for it reads the tables side by side (#card1368). See [Files](Files.md).
- **The name in the browser tab reads one row,** and for a board its lanes as well. So does everything else Next prepares.
- **A server answers before it has loaded every page.** See “After a sleep”.
- **The sync status loads no page text** (27 Dec 2026, #card1369). It compares a fingerprint stored with each page, and reads the apps of a bench side by side. Opening Docs asks for it once. It was twice, and the first answer was thrown away when the list of pages arrived. On a made-up bench of the largest project’s size, with 25 ms for each question to the database, it went from 3.3 s to 0.6 s. See [Documentation sync](Documentation%20sync.md#what-it-costs).

Measured on one Mac with a made-up board of 1,320 cards, from the press until the page is there:

| | Before | After |
| --- | --- | --- |
| The large board | 457 ms | 46 ms |
| The large board, with 80 ms on the line | 395 ms | 118 ms |
| The page of that project | 231 ms | 30 ms |
| The page of that project, with 80 ms on the line | 202 ms | 111 ms |
| Small boards and projects, Home, Boards | 23 to 26 ms | 13 to 27 ms |
| A card opens | 55 ms | 13 to 18 ms |
| A search is cleared | 160 ms | 13 to 14 ms |
| Elements in the page of the board | 18,783 | 1,872 |

The board of that size went from 3,225 KB to 527 KB (911 KB to 115 KB compressed). The time the server needs comes on top. The table above has it for the days before the change.

## Do not give a page a frame

A `loading.tsx` beside a page looks like the obvious way to show something at once. It was built, measured and removed on 24 Dec 2026:

- React keeps such a frame for at least 0.3 s once it is on the screen. Pages that were ready after 0.03 to 0.18 s came after 0.31 s, the large board among them.
- A reload lost the reader's place on Home, on Boards and in a conversation.
- A page that does not exist answered 200 instead of 404.

`test/uiRules.test.ts` fails when one comes back.

## After a sleep

Cloud Run stops the server after about 15 minutes without a visitor. The next person waits for a new one. In the log that took 5 to 9 s.

Part of it was ours. Next loaded the code of all 185 pages and routes when a server started, while the first visitor waited. Now it loads each one when it is asked for the first time (`preloadEntriesOnStart: false` in `next.config.ts`). On a Mac slowed down on purpose, the first two requests went from 1.4 s to 0.25 s. The rest is Cloud Run starting the program.

Until 23 Dec an open tab kept the server awake. Live updates are off since then, so it sleeps more often. Keeping one awake (`--min-instances=1`) removes the wait and costs money each month. That is the owner’s decision.

## What is left

- **Coming back to a project page asks for the board twice,** once with the page and once by itself. Nobody waits for it, because the old board stays on screen, and with the kept lists it is about 18 rows. Using one answer for both would need a rule which of two copies is newer.
