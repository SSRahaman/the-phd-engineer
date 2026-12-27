# src/components/board

BoardView renders the card lanes and filters. Keep the open badge totals separate from search results and per-lane counts. Refresh, coming back to the tab and live changes (off by default) share `useBoard`. See [the board guide](../../../docs/board.md).

What a person types in a card is kept until the server has it: the title and the tags in `CardField.tsx`, the description and the note in `CardDrawer.tsx`, a new card in `AddCard.tsx`. See [Drafts](../../../docs/drafts.md).
