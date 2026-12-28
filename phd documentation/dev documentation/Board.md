# Board totals

`isOpen` in `src/lib/boardLanes.ts` excludes the review lane by its `uat` role and the final lane by position. Older untyped lanes use the exact UAT title. A single ordinary lane is still open. Keep review distinct from acceptance. The owner can return a card for rework.

A board that ends with its review lane has no finished lane. Apply the rule to the summary, project context, list API and kind badges. Lane counts, filters and search use every card of the board. Home’s review queue asks `currentWork`, which leaves finished cards out, and history is read for one card when it is opened. The app picker scopes the badges. The board header covers the whole board.

## How an open board is brought up to date

The project and standalone routes each own a single `useBoard` snapshot. The project keeps its snapshot when switching tabs. Live updates are off by default (see [Releases](Releases.md)). `useBoard` fetches a fresh board through the authenticated API after each change made on the page, when the reader comes back to the tab, and on **Refresh**. An open board nobody touches asks for nothing. The first read of a board on a server costs a billed row for each card (see [Database reads](Database%20reads.md)), so never add a timer here.

With `PHD_LIVE_UPDATES=1` the board also follows the shared `/api/live` stream. Hidden tabs disconnect. Group bursts over 150 ms. A Bin restore emits a board or card event because it bypasses normal creation.

**What is shown is the server’s newest answer, with the moves made on this page on top of it** (`boardStore.ts`). An answer takes a move off the pile only when the move was saved before the board was asked for. So an answer that is older than a move cannot put its card back. While a card is in the hand the board stands still, and what came meanwhile is shown after the drop.

Moves go to the server in the order they were made, each when the one before is answered: the server counts a place as it finds the lane. After the last one the board is read once. A page that is closed sends what still waits at once. The order counts for the board, not for the page: a page that was left goes on sending, and the same board on the next page waits for it.

After the browser’s **Back**, Next shows a page with the last answer it got, however old. `useBoard` finds the board of that visit by this very answer, so it keeps the board under each answer the page gets. The moves are there at once, and one read brings what else has changed. Home reads its page once more for the same reason (`LiveRefresh`). A page opened by a link is new. It reads once more only when moves of the page before were still on their way.

Any other page hears of such a move too. Somebody moves a card and clicks **Home** at once: Home was read before the move was saved, and showed the old count until they came back to it. Now `boardStore.ts` tells the open page when the last move is saved (`savedHere` in `src/lib/liveConnection.ts`), and that page reads once more. It costs that one read, and only for a move that was saved after the open page was asked for (#card1655). With live updates on, the server says it.

When the last of these moves reached nobody, the server is looked for first ([Lost connection](Lost%20connection.md)). A page that reads into a dead line gives its place to the browser’s own error page.

**Refresh** cancels any queued reload and reads immediately. Keep the last board on failure and show a message. Search, app scope and kind filters stay local.

To test, move a card to UAT from a second client. Verify the badge decreases and the card remains visible. Restore a deleted card and check it reappears. Move a card from a second client, wait 30 seconds, switch to another tab and back, and check that the card has moved. Move a card, go to another page and press the browser’s **Back**: the card is in its new lane. Do the same on a project’s page after you were away from the tab for 30 seconds, because that page has read itself again by then. Block the board request, use Refresh, then unblock and retry. Check that an idle visible board makes no periodic board requests.

## What an open board downloads and draws

`GET /api/boards/ID?list=1` brings every card without its description. On a board of 1,320 cards that is 527 KB in place of 3.2 MB, before compression. `usePageText` asks `GET /api/cards/ID/text` for one description when its card is opened, and again when someone else has changed the card. An edit made in the panel answers with the text, so it is not asked for (`isCurrent` in `PageText.tsx`). Without `list=1` the answer still holds the descriptions: a tab from before 24 Dec 2026 needs them.

`phd_get_board` asks with `list=1` too, and puts the totals of the lanes first. An answer to Claude is cut at 60,000 characters (`MAX_RESULT_CHARS`), and with the descriptions a board of 30 cards lost its last cards and every total. The cards come in the order Claude needs them (`activeFirst` in `boardLanes.ts`): work in hand, the backlog, UAT, then what is finished.

`phd_project_context` is not left to that cut (`src/lib/contextForModel.ts`). The file index of a real project alone is 98,000 characters or more. It came first, so Claude got no SOP, no note from a person, no open card and no memory. Now the index stays out, each list holds its first entries, and `leftOut` names the rest and the tool that gives it. A new part of the context gets its room there.

A lane draws its first 50 cards (`LANE_STEP`), then **Show 50 more**. Counts, search and filters use all of them. A drop is placed among the cards that are drawn (`drawnIn`), never among cards the person cannot see.

A lane is drawn to its end after a card was added to it, so that the new card is there. The arrow keys go from card to card, so the lane draws 50 more before they reach its last one (`drawAhead`). After **Show 50 more** the focus is on the first new card.

To test, use a board with more than 50 cards in one lane. Drag a card below the last one shown and check that it stays on screen. Search for a card that is not drawn. Open a card, edit its description and save. Pick up the 49th card with **Space** and press the down arrow four times: it stays in its lane.

## What is typed in a card is kept

The title, the tags, the description, the note under **Review** and a new card stay in the browser until the server has them. Closing the panel in any way, a reload, a lost connection and a refused save do not touch them. [Drafts](Drafts.md) explains how, and what a new field has to do.

**Escape** in a longer text leaves the editor, and the next one closes the panel (`src/components/ui/useModal.ts`). A menu or a question that is open takes a press of its own. **Edit** puts the cursor into the editor, and **Save** and **Cancel** give the focus back to **Edit**.

## Which app of a bench a card is for

One board serves every app. A card names its app (`appRef`), or none, and then it is about the bench itself. Until #card1658 nothing asked for it: with all apps on the board a new card belonged to none, and no session in an app heard of it.

- **Add card** has a menu **App** beside **Kind**, only on a bench. It begins with the app that the board shows, and with **The bench itself** while the board shows all apps. What somebody chose or typed for holds until the board shows another app. It is kept with the title, so a reload does not lose it (`NewCard` in `AddCard.tsx`).
- **The bench itself** is the one name for no app: here, in the open card, in the menu above the board and on every tab (`appOptions` in `AppScope.tsx`).
- **Claude in an app** gets the cards of that app, and one line with the open cards that name none: “2 open cards are about the bench itself, or nobody chose their app yet: #card12, #card15”. The brief has it under the open cards, `phd_project_context` in `cardsWithoutApp`, and the copy for a session without a connection too (`noAppLine` in `boardWork.ts`, and in the agent’s `offlineBrief.mjs`). The boards are read already, so it costs nothing.
- **A project that is one app** (`phd link` in the folder of an app) has no menu of apps, so its cards name none. All of them are cards of that app, also for a tool that names it, and all are counted in the table of services (`cardScope` in `appScope.ts`).
- **Without an app nothing is added.** The copy on a computer is loaded again as soon as one character in it is another one.

To test, open the board of a bench, choose one app in the menu above it and press **Add card**: **App** names that app. Choose **The bench itself** and add the card. Then start Claude Code in the folder of an app: the brief names the card.

## Two people write one description

An edit remembers the text it began with and sends it along (`titleWas`, `bodyWas`, `tagsWas`). When the card holds another text by then, usually Claude’s, the answer is 409 and nothing is saved. The panel shows the other text, and the person keeps theirs or takes the other. A move of the card in the meantime does not matter. `phd_update_card` is held to the same: Claude names the version of the text it began with (see [Claude’s calls](Claude%20calls.md)). A caller that sends no older text replaces it as before.

## Which lane and which place a dragged card gets

**The pointer decides the lane, and the nearest card only the place in it** (`laneAt` and `placesFor` in `model.ts`). The lane is the one the pointer is over, or the nearest one beside it. How tall it is and what it holds does not matter. In the lane the card gets the place it would lie nearest to, and that is where the lane draws the gap.

Until 27 Dec 2026 the nearest corner of any card or lane decided both. In the middle of an empty lane the cards beside it were nearer, so the card was saved there. Between two lanes the page could end with “This page couldn’t load”. The card was drawn in the other lane, and from its new place a card on the first side was nearer again. It went back and forth until React stopped the page. Any rule that asks where the card itself lies can do that, so keep it out of the choice of the lane.

Corners do not decide the place either, because cards are as tall as their titles. A tall card between short ones is always nearest to its own corners: no arrow key could move it, and with the mouse it stayed up to two places behind the hand.

- **Before the drop nothing is moved.** The card in the hand is only drawn in the lane it was carried to (`inHand` in `BoardView.tsx`). **Escape** leaves nothing to put back.
- **The place is where the button was let go**, also when the hand was quicker than the screen (`MousePenSensor` in `drag.ts`).
- **With a filter or a search on**, the cards on the screen count (`dropMove`). A card that is put back in its place stays there, and nothing is sent. Dropped between two cards, it goes right under the upper one, before any hidden card.
- **The arrow keys** go one place up or down, whatever the cards’ height, or one lane to the side, also into an empty one (`byArrow`). A screen reader hears the place when the card is picked up, at each step and at the end: “Place 3 of 8 in To do.” (`placeText`). The cards on the screen are counted.
- **“Move to…”**, the button of a card on a phone, says the same place, and the focus goes on to the card that takes its place, or to the options of the lane when that is empty (`sendTo` in `BoardView.tsx`). The button that was pressed is gone with the card.
- **Leaving the board ends the drag.** dnd-kit goes on listening when its page is gone. A space typed on another tab was swallowed and saved the card in the lane it had been carried to.

The checks are in `boardDrag.test.ts` (which lane, with the old back and forth played again), `boardModel.test.ts` (which place, and the words) and `boardStore.test.ts` (which answer counts, and the order of the moves).

To test, let a card go in the middle of an empty lane, slowly, near its top. Put one back in its place with **Bugs** on, and look with **All** whether it still lies there. Press **Space** on a card, an arrow key three times and **Space** again. Do both once more with a card whose title fills ten lines.

## Where a moved card lands

`toPosition` is a place in the lane, not counting the card itself: 0 is the top, `"end"` is the end. One card is written. The stored `position` only sorts: it can have gaps, be negative or be a fraction, and an answer that holds a whole board turns it into 0, 1, 2…. An answer about one card holds the stored number: do not send that back as `toPosition`. Claude’s tools leave it out. The top and the end of another lane are taken from the clock, so that lane is not read. Send `"end"`, not a number, when a card goes last.

Cards dropped on the same spot again and again leave no number between two neighbours, after 14 to 53 of them. Then up to 64 cards on each side get new numbers (`makeRoom`), in one commit, and not the whole lane: Firestore commits 400 rows at a time, and a lane cut in two came out scrambled. It reaches further, four times as far with each step, only when the cards further out share one number as well.

**A card stays on its board.** A lane of another board is refused, because the number, the app and the history of a card belong to its project (#card1797).

A lane or a card that does not exist is refused with 404, also when somebody deletes it in that very moment, and for **Request rework** as well: its panel empties the text on success, so an answer that nothing was stored must not be one. Whatever writes a line into a card’s history (a new card, an edit, a note, a move to another lane) also sets the board’s `updatedAt`: Home does not read finished cards, and learns only from it that one of them has changed. When a card is already in the lane, for example because another tab moved it, the comment is kept as feedback. See `moveCard` in `src/lib/store/rowStore.ts`.

**A lane that is deleted takes along the cards that are in it when the deletion begins.** They go into the Bin with it. A card that comes in after that, moved or new, must not end up on no board, where nobody finds it again (#card1567):

- A move and a new card write the lane along, with nothing new in it (`laneStays`). When the lane is gone by then, nothing is stored and the answer is 404. A moved card stays where it was.
- A card that got in just before the lane went is put into the first lane of the board, and its history says why (`placeLate`). When the board has no lane left, or is deleted itself, the card goes into the Bin.
- A card that comes back from the Bin writes its lane along too (`restoreTrash`). When the lane is gone by then, the card stays in the Bin and the message says so.
- A card that is moved out or edited in that moment makes the deletion begin again, so that it is not deleted where it is now. That holds for a lane of up to 380 cards and history rows together, because Firestore commits 400 rows at a time. A longer lane goes without this check, its history first. So a deletion that stops half way can be started again, and the Bin gives every card back.

No page deletes a lane or a board today, only `DELETE /api/columns/ID` and `DELETE /api/boards/ID`. `test/storeSuite.ts` plays a deletion and a change in every order their calls can come.

A caller can send `fromColumnId`, the lane it saw the card in. When the card is in another one by now, the answer is 409 and nothing is moved. Claude’s moves send it. The board does not yet: a person drags the card they see.

When a move fails, the card goes back to its old place at once, and a message says so. The board is read again as well, but that fails too when the connection is gone. A request that gets no answer is given up after 30 seconds (`LIMIT_MS`). A move that waited behind such a one gets 10 seconds (`NEXT_MS`), so that three moves on a dead line are not held up for a minute and a half. Behind a move whose line broke off, a move keeps its 30 seconds, because the server may be asleep still. If only the answer was lost, the next read shows the card in its new lane.

To test, turn the network off in the browser’s tools and drag a card to another lane. The card returns and the message names the connection.
