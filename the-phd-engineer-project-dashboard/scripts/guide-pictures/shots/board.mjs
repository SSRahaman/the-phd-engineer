/* The board: the pictures of the section "The board: follow the work" and of the user pages 02 and "Drag and drop". */
/** The text box of the open card. */
const NOTE = { css: "[role=dialog] [contenteditable=true]" };
const board = {
  /** Claude moves a card as it works, and says how to check it. */
  async prepare(app, w) {
    const claude = { token: w.computers.home.token };
    const move = (lane, note) => app.patch(`/api/cards/${w.cards.hours.id}`, { toColumnId: w.lanes[lane], toPosition: "end", note, brief: false }, claude);
    await move("Working on it");
    await move("Testing", "Every day of the week is in the table.");
    await move("UAT", "**How to check this:** open the page **Contact** on your phone and look at Sunday.");
  },
  shots: [
    {
      name: "board", open: (w) => `/projects/${w.site.id}?tab=board`, size: [1360, 750],
      crop: { of: [{ css: "[role=tablist]" }, { css: ".board-toolbar" }, { css: ".card-tile", nth: 1 }], by: 8 },
    },
    {
      name: "check-card", open: (w) => `/projects/${w.site.id}?tab=board&card=${w.cards.hours.id}`, size: [1040, 620],
      act: async (s) => {
        await s.type(NOTE, "On my phone the last column is cut off.");
        await s.scroll({ starts: "It is right when" });
      },
      marks: [
        { target: "Accept", number: 4, gap: 2 },
        { target: { css: "[role=dialog] .editor-body" }, number: 5, side: "right", gap: 0 },
        { target: "Request rework", number: 6, side: "right", gap: 2 },
      ],
      crop: { of: { window: true }, by: 0 },
    },
  ],
};
export default board;
