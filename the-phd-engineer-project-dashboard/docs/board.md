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

## What is typed in a card is kept

The title, the tags, the description, the note under **Review** and a new card stay in the browser until the server has them. Closing the panel in any way, a reload, a lost connection and a refused save do not touch them. [Drafts](drafts.md) explains how, and what a new field has to do.

**Escape** in a longer text leaves the editor, and the next one closes the panel (`src/components/ui/useModal.ts`). A menu or a question that is open takes a press of its own. **Edit** puts the cursor into the editor, and **Save** and **Cancel** give the focus back to **Edit**.

## Two people write one description

An edit remembers the text it began with and sends it along (`titleWas`, `bodyWas`, `tagsWas`). When the card holds another text by then, usually Claude’s, the answer is 409 and nothing is saved. The panel shows the other text, and the person keeps theirs or takes the other. A move of the card in the meantime does not matter. A caller that sends no older text, like `phd_update_card`, replaces it as before.

## Where a moved card lands

`toPosition` is a place in the lane, not counting the card itself: 0 is the top, `"end"` is the end. One card is written. The stored `position` only sorts: it can have gaps, be negative or be a fraction, and an answer that holds a whole board turns it into 0, 1, 2…. An answer about one card holds the stored number: do not send that back as `toPosition`. Claude’s tools leave it out. The top and the end of another lane are taken from the clock, so that lane is not read. Send `"end"`, not a number, when a card goes last.

Cards dropped on the same spot again and again leave no number between two neighbours, after 14 to 53 of them. Then up to 64 cards on each side get new numbers (`makeRoom`), in one commit. The whole lane is never rewritten: Firestore commits 400 rows at a time, and a lane cut in two came out scrambled.

A lane or a card that does not exist is refused with 404, for **Request rework** as well: its panel empties the text on success, so an answer that nothing was stored must not be one. A move to another lane also sets the board’s `updatedAt`. When a card is already in the lane, for example because another tab moved it, the comment is kept as feedback. See `moveCard` in `src/lib/store/rowStore.ts`.

When a move fails, the card goes back to its old place at once (`withCardBack`), and a message says so. The board is read again as well, but that fails too when the connection is gone. A request that gets no answer is given up after 30 seconds (`LIMIT_MS`). If only the answer was lost, the next read shows the card in its new lane.

To test, turn the network off in the browser’s tools and drag a card to another lane. The card returns and the message names the connection.
