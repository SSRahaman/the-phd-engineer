# Board totals

`isOpen` in `src/lib/boardLanes.ts` excludes the review lane by its `uat` role and the final lane by position. Older untyped lanes use the exact UAT title. A single ordinary lane is still open. Keep review distinct from acceptance. The owner can return a card for rework.

Apply the rule to the summary, project context, list API and kind badges. Use the full board for lane counts, filters, search, history and the Home review queue. The app picker scopes the badges. The board header covers the whole board.

## How an open board is brought up to date

The project and standalone routes each own a single `useBoard` snapshot. The project keeps its snapshot when switching tabs. Live updates are off by default (see [Releases](../../phd%20documentation/dev%20documentation/Releases.md)). `useBoard` fetches a fresh board through the authenticated API after each change made on the page, when the reader comes back to the tab, and on **Refresh**. An open board nobody touches asks for nothing. One read of a large board is thousands of billed rows in Firestore, so never add a timer here.

With `PHD_LIVE_UPDATES=1` the board also follows the shared `/api/live` stream. Hidden tabs disconnect. Group bursts over 150 ms. A Bin restore emits a board or card event because it bypasses normal creation.

Refresh cancels any queued reload and reads immediately. Only the latest request can replace the board, after parsing and outside a drag. Keep the last snapshot on failure and show a retry message. Search, app scope and kind filters stay local.

To test, move a card to UAT from a second client. Verify the badge decreases and the card remains visible. Restore a deleted card and check it reappears. Move a card from a second client, wait 30 seconds, switch to another tab and back, and check that the card has moved. Block the board request, use Refresh, then unblock and retry. Check that an idle visible board makes no periodic board requests.

## Where a moved card lands

`toPosition` is a place in the lane, not counting the card itself: 0 is the top, `"end"` is the end. One card is written. The stored `position` only sorts: it can have gaps, be negative or be a fraction, and `getBoard` turns it into 0, 1, 2… for every reader. The top and the end of another lane are taken from the clock, so that lane is not read. Send `"end"`, not a number, when a card goes last. See `moveCard` in `src/lib/store/rowStore.ts`.
