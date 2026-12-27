# src/components/board

The board of a project: its lanes, its cards, and the panel of the open card.

| File | What it holds |
| --- | --- |
| `model.ts` | The rules, without React and without requests: filters, which lane and which place a dragged card gets, the words for a screen reader. |
| `drag.ts` | What dnd-kit asks during a drag, answered with those rules. The mouse and pen sensor and the arrow keys. |
| `boardStore.ts` | The board on the screen: the server’s newest answer with the moves made here on top. It sends the moves in their order. After the browser’s **Back** the board of the first visit is found again (`boardOf`). |
| `useBoard.ts` | That store for React, read again when the person comes back to the tab. |
| `BoardView.tsx`, `Lane.tsx`, `CardTile.tsx`, `CardFace.tsx` | The toolbar, the lanes and the cards. |
| `CardDrawer.tsx`, `CardHistory.tsx`, `AddCard.tsx` | The open card with its history, and the form for a new card. |
| `api.ts` | One way to send a request, and what to tell the person when it fails. |

The tests are `boardDrag`, `boardModel` and `boardStore` in `test/`.

BoardView renders the card lanes and filters. Keep the open badge totals separate from search results and per-lane counts. Refresh, coming back to the tab and live changes (off by default) share `useBoard`. See [the board guide](../../../docs/board.md).
