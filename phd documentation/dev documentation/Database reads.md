# Database reads

Firestore bills each row a query returns, and at least one for each query. A request that lists 1,300 cards to find the id of one lane works, looks right, and shows up weeks later on the bill. This page says what each request may read, how the server avoids reading the same list twice, and how to check it.

## What a request reads

Counted on a made-up project with 1,350 pages, 1,304 cards (1,200 of them in Done), about 2,500 moves, 40 memory notes and 120 sessions. **First time** means on a server that has just started. **After that** means nothing has changed since.

| Request | Before 24 Dec 2026 | First time | After that |
| --- | --- | --- | --- |
| Open a board | 3,839 | 1,310 | 9 |
| The Boards page | 3,840 | 1,311 | 10 |
| The list of pages in Docs, for the owner or a guest | 1,350 | 1,350 | 3 |
| Claude moves a card | 3,991 | 78 | 77 |
| Claude adds a card | 3,889 | 53 | 15 |
| A person accepts a card into Done | 1,322 | 8 | 8 |
| A person drops a card between two others in Done | 2,492 | 1,208 | 13 |
| First prompt of a Claude Code session | 5,278 | 1,385 | 83 |
| Every next prompt, with no new note from a person | 5,278 | 4 | 4 |
| A Claude Code session starts | 5,277 | 1,434 | 132 |
| `phd_project_context` | 5,344 | 1,458 | 154 |
| A documentation sync check | 8,177 | 2,936 | 287 |
| The table of services, a group of five projects | new | 165 | 67 |
| The table of services, a bench with twelve apps | new | 118 | 18 |
| What is in a project, asked before it is disconnected or deleted | new | 1,386 | 39 |

A move wrote 42 to 1,256 rows before, because it numbered the whole lane again. Now it writes four: the card, its history, the time of the board and the lane it goes to. The lane gets nothing new. It is written so that nothing is stored when somebody deletes it in that moment ([Board](Board.md)). A comment from a person adds two for the counter described below. A call of Claude’s that adds something reads one row and writes two more, so that it counts once when it arrives again ([Claude’s calls](Claude%20calls.md)).

An edit of a card or a note on it writes the time of the board as well, and reads the card’s lane to know the board: one row more to read and one more to write than before 27 Dec 2026. Home needs that time. It reads no finished cards, so an edit of one of them did not show in the project’s last time.

A page that shows what somebody else did reads the account of each of these people once in a minute, and nothing for the reader's own entries ([Who did it](Who%20did%20it.md#what-it-costs)).

Files is not in the table. It reads every row of the workspace to find where each file is used: 13,089 rows each time it is opened, in a workspace of about that size with 2,000 files. See [Files](Files.md).

What is in a project (`GET /api/projects/ID/contents`) is counted by the database: one read for up to 1,000 cards, notes or conversations. A project that was linked by mistake costs 34: its board with five lanes, its three folders, its seven standard steps, the three computers and the questions that find nothing. The pages are the exception, and nearly all of the 1,386. A picture is a row of the same table, and rows from before 21 Dec 2026 do not say which they are, so the list of pages is looked at. The server keeps that list. A project without pages does not ask for it.

The counts come from the Firestore driver over a stand-in for the database (`test/firestoreStandIn.ts`), by the rules Firestore bills by. They are not taken from an invoice.

The table of services has data of its own: five projects with 220 cards each, and a bench with 1,300, 100 of them open. It reads the open cards from the list the server keeps, once for each project and not once for each app, and no finished card. Two computers reported each project. `test/pageReads.test.ts` holds the limits.

`phd_project_context` and the sync check were counted again on 27 Dec 2026. A sync check used to load the text of every page as well, 19 MB. It now compares a fingerprint stored with each page: [Documentation sync](Documentation%20sync.md#what-it-costs).

## Lists the server keeps

A board is opened again and again, and hardly anything has changed in between. So the server keeps the cards of a board and the list of a project’s pages in memory, without their text, and asks only for what is new (`src/lib/store/firestore/kept.ts`). A reader asks for it with `keep: true`. `getBoardInfo`, `listDocInfo` and `listDocHashes` do. The project context that every linked computer asks for holds whole cards, so for it `getBoard` keeps the descriptions too, as a list of its own.

Each time it asks the database two questions:

1. Which rows were written since I last asked? Every write of a card or a page leaves the time Firestore took it in, in the field `_at`.
2. How many rows does the list have? A deleted row is in no answer, but then the number differs, and the list is read again in full.

**The answer is as true as a query sent now,** also when another server or Claude made the change. Nothing runs on a timer.

Keep these rules when you change it:

- **Both questions are asked at one moment**, in one read-only transaction. Asked one after the other, a deleted card and a new one cancel out in the count, and the deleted card is shown.
- **Nobody joins a question that is already on its way.** It may have been answered before a change this reader was told is saved. Everyone who arrives meanwhile shares the next one.
- **It looks two minutes further back** than the last answer. A write gets its time when it arrives and is visible only when it is finished. The client waits up to a minute for that.
- **When a question fails or takes ten seconds, every reader sends the ordinary query.** Nobody sees an error, and a line in the log says that a list was read in full.
- **Write cards and pages through the driver.** A change typed into the Firebase console, or brought in with `gcloud firestore import`, has no new `_at`. It is seen after up to 12 hours, when the lists are read in full. To see it at once, deploy a new revision: a server that has just started keeps nothing.
- **A new table joins** with one entry in `KEPT` in `firestore/rows.ts`. Release that first and use `keep` one release later: until every server writes `_at`, a change can be missed for up to 12 hours.
- **What is kept is limited by its size,** ten million characters for each choice of columns. Past that all of it is let go, and only the list that is asked for is read again.

The limit was 15 minutes until 27 Dec 2026, because the releases before 24 Dec write no `_at`. If one of those has to serve again, see `Releases.md`.

`test/keptRows.test.ts` plays 400 random runs with three servers and five people. Every question and every write waits its turn by lot, some writes take 100 seconds, and one question in twelve fails. Each answer must have been true at some moment between question and answer. Breaking any one of the rules above makes a test fail.

## Rules

- **To find a lane, ask `listColumns`.** `getBoard` brings every card with its description.
- **A list of cards asks `getBoardInfo`, a list of pages `listDocInfo`.** They read the kept list. `getBoard` and `listDocs` are for an answer that holds the text.
- **To know how many, ask `count`.** The rows take a filter as `find` does, the documents the values they hold. A thousand cost one read. On Firestore a `null` in the filter counts only rows that were written with it, and `find` sees a missing column too. So ask for a `null` only on a column that every row has had from the start.
- **A screen that shows no finished cards asks `currentWork`** in `src/lib/boardWork.ts`, as Home and Features do. Cards in UAT are read: Home lists them. When something happens to a finished card, such a screen sees it in the time of the board (`updatedAt`), which `writeEvent` in `rowStore.ts` sets with every line of a card’s history.
- **Read once and hand on.** `listHumanFeedback` takes the boards the caller already has. `manifest` and `contextSnapshot` take the pages. `phd_move_card` moves with `brief: false`, because the card it reads next brings the brief.
- **No card history on the board.** `listCardMoves` reads the history of one card, when it is opened.
- **A move writes one card.** Its neighbours keep their numbers. When there is no number left between two of them, up to 64 cards on each side get new ones ([Board](Board.md#where-a-moved-card-lands)).
- **The name of a page in the browser tab reads one row.** Next works it out for every link in view (`test/pageReads.test.ts`).
- **To compare pages, ask `listDocHashes`.** It is the kept list of pages, with the fingerprint of each text.
- **To see that a project exists, or to name it, ask `getProjectInfo`.** It is one row. `getProject` brings the file tree and the code graph, up to 2 MB in several rows. Four places need those: the project’s own page, `GET /api/projects/ID`, the whole context (`GET /api/projects/ID/context` without `list=1`) and the copy on a computer. Until 27 Dec 2026 every prompt, every piece of a conversation and every call of Claude’s read them too. On a project with a file tree of 1.5 MB each of these read 5 to 7 rows and 1.5 MB. Now it is 1 to 3 rows and 1 KB (`test/readCost.test.ts`).
- **A composed prompt reads one row more:** the list of skills used in the project (`usedSkills`). The names of the published skills are kept for a minute (`publishedSkillNames`), because each skill in the library is a billed row. The first prompt in that minute reads them all. `phd_move_card`, `phd_project_context` and the sync check compose a prompt too, and a session start reads the list. The table counts these reads by adding them to the measured numbers, for a library without skills. `contextSnapshot` reads the skills once for all apps, and hands each prompt the project, its rules, its notes and its connections (`PromptFacts`).
- **A prompt gets `promptDigest`, not the whole brief.** It runs each time a person types.
- **What a Frappe app offers is read where it is asked for.** The page and `phd_app_api` read three rows. A brief reads one row more, only in a project that is connected to such an app ([What a Frappe app offers](What%20a%20Frappe%20app%20offers.md#what-it-costs)).
- **A list of files asks `listFileInfo`.** It reads one row for each file and no text. Only a caller that must know what is unused starts the search through all tables (`usageIndex` in `src/lib/files.ts`).
- **A walk over a whole table leaves behind the columns it does not need** (`omit` in `readAfter`). A big column lies in parts of its own, and each part is a billed row.
- **Deleting for good reads the entry, not the Bin.** One card or note costs 1 to 4 reads, a project about 30, and a night with nothing to remove 21 ([Deleting for good](Deleting%20for%20good.md)).
- **No timer may ask for a list.** An open guest tab asks for `check=1`, which answers only whether the link, and the page it shows, still work.
- **On a computer only background sync has a timer,** and it runs only where a person switched it on (#card1407). Instead, the start of a Claude Code session makes one documentation sync check in the background, beside its brief.

## How a prompt knows there is nothing new

`countHumanNotes` is a counter that grows each time a person leaves a note on a card, in any project. A session remembers the number it saw, for each project and caller. When the number is the same, no card is read (`newsFor` in `src/lib/agentBriefing.ts`).

- **A note is counted before and after it is saved.** `writeEvent` in `rowStore.ts` is the only place that writes a new note. If the first count fails, nothing is stored and the person can try again. The second one is for a prompt that arrives between the first count and the note. Restoring a card from the Bin counts too.
- **An unchanged number is trusted for 15 minutes.** Then the notes are looked up once more, in case one was never counted.
- **A prompt shows two notes, the oldest first,** and says how many more there are. The rest come with the next prompt. A session start shows five.
- **All notes are asked for,** not the newest 20 (`ALL_NOTES`). With a limit, the note under 20 newer ones was never told and counted as told.
- **Cards accepted one after another without a word are one line,** such as "on “Login” and 29 more: Accepted." (`acceptedTogether`). Otherwise an evening of review would keep the one card that was sent back waiting for many prompts.
- **A caller nothing is recorded for gets the newest notes.** That is a read-only token, or a call without a session.
- **Every note is shown in two answers.** The second time it stands under "Shown once before", after the new ones. The first answer may have come too late: a sleeping server needs longer to start than the hook waits, and Cloud Run [does not tell the server](https://docs.cloud.google.com/run/docs/troubleshooting) that the caller has gone. Do not go back to one showing.

## Check it

`test/readMeter.ts` counts the reads of a piece of code. `test/readCost.test.ts` holds the limits, on a project with 400 finished cards and 300 pages, and for a sync check in rows and bytes on one with 1,350 pages. From the dashboard:

```sh
node --import ./test/resolve-ts.mjs --test test/readCost.test.ts test/pageReads.test.ts test/keptRows.test.ts test/docHashes.test.ts
```

Add a case there for every new request that runs on a timer, on a prompt or on a card move.

To check the kept lists against the real database, compare `GET /api/boards/ID?list=1` (kept) with `GET /api/boards/ID` (read in full) after a change. Every card must be the same in both, apart from the description.
