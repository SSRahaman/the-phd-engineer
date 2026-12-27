# Board totals

`isOpen` in `src/lib/boardLanes.ts` excludes the review lane by its `uat` role and the final lane by position. Older untyped lanes use the exact UAT title. A single ordinary lane is still open. Keep review distinct from acceptance. The owner can return a card for rework.

A board that ends with its review lane has no finished lane. Apply the rule to the summary, project context, list API and kind badges. Lane counts, filters and search use every card of the board. Home’s review queue asks `currentWork`, which leaves finished cards out, and history is read for one card when it is opened. The app picker scopes the badges. The board header covers the whole board.

## How an open board is brought up to date

The project and standalone routes each own a single `useBoard` snapshot. The project keeps its snapshot when switching tabs. Live updates are off by default (see [Releases](../../phd%20documentation/dev%20documentation/Releases.md)). `useBoard` fetches a fresh board through the authenticated API after each change made on the page, when the reader comes back to the tab, and on **Refresh**. An open board nobody touches asks for nothing. The first read of a board on a server costs a billed row for each card (see [Database reads](../../phd%20documentation/dev%20documentation/Database%20reads.md)), so never add a timer here.

With `PHD_LIVE_UPDATES=1` the board also follows the shared `/api/live` stream. Hidden tabs disconnect. Group bursts over 150 ms. A Bin restore emits a board or card event because it bypasses normal creation.

Refresh cancels any queued reload and reads immediately. Only the latest request can replace the board, after parsing and outside a drag. Keep the last snapshot on failure and show a retry message. Search, app scope and kind filters stay local.

To test, move a card to UAT from a second client. Verify the badge decreases and the card remains visible. Restore a deleted card and check it reappears. Move a card from a second client, wait 30 seconds, switch to another tab and back, and check that the card has moved. Block the board request, use Refresh, then unblock and retry. Check that an idle visible board makes no periodic board requests.

## What an open board downloads and draws

`GET /api/boards/ID?list=1` brings every card without its description. On a board of 1,320 cards that is 527 KB in place of 3.2 MB, before compression. `usePageText` asks `GET /api/cards/ID/text` for one description when its card is opened, and again when someone else has changed the card. An edit made in the panel answers with the text, so it is not asked for (`isCurrent` in `PageText.tsx`). Without `list=1` the answer still holds the descriptions: a tab from before 24 Dec 2026 needs them.

`phd_get_board` asks with `list=1` too, and puts the totals of the lanes first. An answer to Claude is cut at 60,000 characters (`MAX_RESULT_CHARS`), and with the descriptions a board of 30 cards lost its last cards and every total. The cards come in the order Claude needs them (`activeFirst` in `boardLanes.ts`): work in hand, the backlog, UAT, then what is finished.

`phd_project_context` is not left to that cut (`src/lib/contextForModel.ts`). The file index of a real project alone is 98,000 characters or more. It came first, so Claude got no SOP, no note from a person, no open card and no memory. Now the index stays out, each list holds its first entries, and `leftOut` names the rest and the tool that gives it. A new part of the context gets its room there.

A lane draws its first 50 cards (`LANE_STEP`), then **Show 50 more**. Counts, search and filters use all of them. A drop is placed among the cards that are drawn (`drawnIn`), never among cards the person cannot see.

A lane is drawn to its end after a card was added to it, so that the new card is there. Picking a card up with the keyboard draws all of them: the arrow keys go from card to card, and past the last one drawn the next is in another lane. After **Show 50 more** the focus is on the first new card.

To test, use a board with more than 50 cards in one lane. Drag a card below the last one shown and check that it stays on screen. Search for a card that is not drawn. Open a card, edit its description and save. Pick up the 49th card with **Space** and press the down arrow four times: it stays in its lane.

## Two people write one description

A draft remembers the text it began with and sends it along (`bodyWas`). When the card holds another text by then, usually Claude’s, the answer is 409 and nothing is saved. The editor stays open with what was typed, and a message says what to do. A move of the card in the meantime does not matter. `phd_update_card` is held to the same: Claude names the version of the text it began with (see [Claude’s calls](../../phd%20documentation/dev%20documentation/Claude%20calls.md)). A caller that sends no `bodyWas` replaces the text as before.

## Where a moved card lands

`toPosition` is a place in the lane, not counting the card itself: 0 is the top, `"end"` is the end. One card is written. The stored `position` only sorts: it can have gaps, be negative or be a fraction, and an answer that holds a whole board turns it into 0, 1, 2…. An answer about one card holds the stored number: do not send that back as `toPosition`. Claude’s tools leave it out. The top and the end of another lane are taken from the clock, so that lane is not read. Send `"end"`, not a number, when a card goes last.

Cards dropped on the same spot again and again leave no number between two neighbours, after 14 to 53 of them. Then up to 64 cards on each side get new numbers (`makeRoom`), in one commit. The whole lane is never rewritten: Firestore commits 400 rows at a time, and a lane cut in two came out scrambled.

A lane or a card that does not exist is refused with 404, also when somebody deletes it in that very moment, and for **Request rework** as well: its panel empties the text on success, so an answer that nothing was stored must not be one. Whatever writes a line into a card’s history (a new card, an edit, a note, a move to another lane) also sets the board’s `updatedAt`: Home does not read finished cards, and learns only from it that one of them has changed. When a card is already in the lane, for example because another tab moved it, the comment is kept as feedback. See `moveCard` in `src/lib/store/rowStore.ts`.

**A lane that is deleted takes along the cards that are in it when the deletion begins.** They go into the Bin with it. A card that comes in after that, moved or new, must not end up on no board, where nobody finds it again (#card1567):

- A move and a new card write the lane along, with nothing new in it (`laneStays`). When the lane is gone by then, nothing is stored and the answer is 404. A moved card stays where it was.
- A card that got in just before the lane went is put into the first lane of the board, and its history says why (`placeLate`). When the board has no lane left, or is deleted itself, the card goes into the Bin.
- A card that comes back from the Bin writes its lane along too (`restoreTrash`). When the lane is gone by then, the card stays in the Bin and the message says so.
- A card that is moved out or edited in that moment makes the deletion begin again, so that it is not deleted where it is now. That holds for a lane of up to 380 cards and history rows together, because Firestore commits 400 rows at a time. A longer lane goes without this check, its history first. So a deletion that stops half way can be started again, and the Bin gives every card back.

No page deletes a lane or a board today, only `DELETE /api/columns/ID` and `DELETE /api/boards/ID`. `test/storeSuite.ts` plays a deletion and a change in every order their calls can come.

A caller can send `fromColumnId`, the lane it saw the card in. When the card is in another one by now, the answer is 409 and nothing is moved. Claude’s moves send it. The board does not yet: a person drags the card they see.

When a move fails, the card goes back to its old place at once (`withCardBack`), and a message says so. The board is read again as well, but that fails too when the connection is gone. A request that gets no answer is given up after 30 seconds (`LIMIT_MS`). If only the answer was lost, the next read shows the card in its new lane.

To test, turn the network off in the browser’s tools and drag a card to another lane. The card returns and the message names the connection.
