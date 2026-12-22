# Board totals

`isOpen` in `src/lib/boardLanes.ts` excludes the review lane by its `uat` role and the final lane by position. Older untyped lanes use the exact UAT title. A single ordinary lane is still open. Keep review distinct from acceptance. The owner can return a card for rework.

Apply the rule to the summary, project context, list API and kind badges. Use the full board for lane counts, filters, search, history and the Home review queue. The app picker scopes the badges. The board header covers the whole board.

## Live changes and manual refresh

The project and standalone routes each own a single `useBoard` snapshot. The project keeps its snapshot when switching tabs. Both reuse the shared `/api/live` stream. Hidden tabs disconnect. On connection and relevant events, fetch a fresh board through the authenticated API. Group bursts over 150 ms. A Bin restore emits a board or card event because it bypasses normal creation.

Refresh cancels any queued reload and reads immediately. Only the latest request can replace the board, after parsing and outside a drag. Keep the last snapshot on failure and show a retry message. Search, app scope and kind filters stay local.

To test, move a card to UAT from a second client. Verify the badge decreases and the card remains visible. Restore a deleted card and check it reappears. Hide and reopen the tab to check reconnection. Block the board request, use Refresh, then unblock and retry. Check that an idle visible board makes no periodic board requests.
