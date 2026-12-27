# src/components/board

The board of a project: its lanes, its cards, and the panel of the open card.

| File | What it holds |
| --- | --- |
| `model.ts` | The rules, without React and without requests: filters, which lane and which place a dragged card gets, the words for a screen reader. |
| `drag.ts` | What dnd-kit asks during a drag, answered with those rules. The mouse and pen sensor and the arrow keys. |
| `boardStore.ts` | The board on the screen: the server’s newest answer with the moves made here on top. It sends the moves in their order, across the pages that show the same board. |
| `useBoard.ts` | The store for React. It finds the board of a visit again after the browser’s **Back**. |
| `BoardView.tsx`, `Lane.tsx`, `CardTile.tsx`, `CardFace.tsx` | The toolbar, the lanes and the cards. |
| `CardDrawer.tsx`, `CardHistory.tsx`, `AddCard.tsx` | The open card with its history, and the form for a new card. On a bench it asks for the app too. |
| `api.ts` | One way to send a request, and what to tell the person when it fails. |

The tests are `boardDrag`, `boardModel`, `boardStore` and `benchCards` in `test/`.

BoardView renders the card lanes and filters. Keep the open badge totals separate from search results and per-lane counts. Refresh, coming back to the tab and live changes (off by default) share `useBoard`. See [the board guide](../../../docs/board.md).

What a person types in a card is kept until the server has it: the title and the tags in `CardField.tsx`, the description and the note in `CardDrawer.tsx`, a new card in `AddCard.tsx`. See [Drafts](../../../docs/drafts.md).
