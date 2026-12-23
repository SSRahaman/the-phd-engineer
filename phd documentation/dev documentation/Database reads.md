# Database reads

Firestore bills each row a query returns, and at least one for each query. A request that lists 1,300 cards to find the id of one lane works, looks right, and shows up weeks later on the bill. This page says what each request may read, and how to check it.

## What a request reads

Counted on a made-up project with 1,350 pages, 1,304 cards (1,200 of them in Done), about 2,500 moves, 40 memory notes and 120 sessions.

| Request | Before 24 Dec 2026 | Now | Written before | Written now |
| --- | --- | --- | --- | --- |
| Open the board | 3,838 | 1,310 | 0 | 0 |
| Claude moves a card | 3,990 to 4,034 | 76 | 42 to 63 | 2 |
| Claude adds a card | 3,887 | 50 | 2 | 2 |
| A person accepts a card into Done | 1,323 | 8 | 56 | 2 |
| A person drops a card on top of Done | 2,523 | 8 | 1,256 | 2 |
| First prompt of a Claude Code session | 5,276 | 1,383 | 3 | 3 |
| Every next prompt, with no new note from a person | 5,276 | 3 | 3 | 1 |
| A Claude Code session starts | 5,275 | 1,432 | 0 | 0 |
| `phd_project_context` | 5,342 | 1,499 | 0 | 0 |
| A documentation sync check | 8,175 | 2,982 | 0 | 0 |

These are counts on the memory backend, made by the rules Firestore bills by. They are not taken from an invoice.

## Rules

- **To find a lane, ask `listColumns`.** `getBoard` brings every card.
- **Finished cards are most of an old board.** Ask `currentWork` in `src/lib/boardWork.ts` when the reader shows none of them, as Home and Features do.
- **Read once and hand on.** `listHumanFeedback` takes the boards the caller already has. `manifest` and `contextSnapshot` take the pages.
- **No card history on the board.** `listCardMoves` reads the history of one card, when it is opened.
- **A move writes one card.** Its neighbours keep their numbers.
- **A prompt gets `promptDigest`, not the whole brief.** It runs each time a person types.
- **No timer may ask for a list.** An open guest tab asks for `check=1`, which answers only whether the link still works.

## How a prompt knows there is nothing new

`countHumanNotes` is a counter that grows each time a person leaves a note on a card, in any project. A session remembers the number it saw. When the number is the same, no card is read. The count is taken before the notes are read, so a note that arrives in between is looked for again. `writeEvent` in `rowStore.ts` is the only place that writes a new note, and it counts after the write. Restoring a card from the Bin counts too.

## Check it

`test/readMeter.ts` counts the reads of a piece of code. `test/readCost.test.ts` holds the limits, on a project with 400 finished cards and 300 pages. From the dashboard:

```sh
node --import ./test/resolve-ts.mjs --test test/readCost.test.ts
```

Add a case there for every new request that runs on a timer, on a prompt or on a card move.
