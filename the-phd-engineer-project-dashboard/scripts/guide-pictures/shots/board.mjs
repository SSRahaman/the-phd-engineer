/* The board: the pictures of the section "The board: follow the work" and of the user pages 02 and "Drag and drop". */
/** The text box of the open card. */
const NOTE = { css: "[role=dialog] [contenteditable=true]" };
const CARD = (n) => ({ css: `.lane:nth-child(1) .card-open`, nth: n });
const LANE = (n) => ({ css: `.lane:nth-child(${n})` });

/** Files that somebody holds over a place with the mouse. What they are is not told before they are let go. */
const holdFiles = (s, target) => s.run(`
  const over = stage.need(${JSON.stringify(target)}), dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(["made up"], "made-up.txt", { type: "text/plain" }));
  for (const type of ["dragenter", "dragover"]) over.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  await new Promise((done) => setTimeout(done, 200));`);

/** A card that somebody holds over another column. */
const holdCard = (s, card, lane) => s.run(`
  // The tool moves the real pointer away before each picture. It must not carry the card along.
  addEventListener("pointermove", (e) => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);
  const from = stage.box(${JSON.stringify(card)}), to = stage.box(${JSON.stringify(lane)}), wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const at = (part) => ({ clientX: from.x + 60 + (to.x + 30 - from.x) * part, clientY: from.y + 20 + (to.y + 120 - from.y) * part });
  const send = (el, type, part) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, ...at(part) }));
  send(stage.need(${JSON.stringify(card)}), "pointerdown", 0); await wait(50);
  for (let i = 1; i <= 8; i++) { send(document, "pointermove", i / 8); await wait(40); }
  await wait(250);`);

const board = {
  /** Claude moves a card as it works, and says how to check it. */
  async prepare(app, w) {
    const claude = { token: w.computers.home.token };
    const move = (lane, note) => app.patch(`/api/cards/${w.cards.hours.id}`, { toColumnId: w.lanes[lane], toPosition: "end", note, brief: false }, claude);
    await move("Working on it");
    await move("Testing", "Every day of the week is in the table.");
    await move("UAT", "**How to check this:** open the page **Contact** on your phone and look at Sunday.");
    await app.patch(`/api/cards/${w.cards.contact.id}`, { body: "<p>Pressing Contact opens the contact form.</p>" });
    for (const name of ["Design notes", "Photos"]) await app.post("/api/drive/folder", { parentId: null, name });
    return { claudeWrites: (body) => app.patch(`/api/cards/${w.cards.contact.id}`, { body }, claude) };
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
    {
      name: "other-text", open: (w) => `/projects/${w.site.id}?tab=board&card=${w.cards.contact.id}`, size: [1040, 900],
      act: async (s, w) => {
        await s.click("Edit");
        await s.type(NOTE, " The Send button is easy to see.");
        await w.claudeWrites("<p>Pressing Contact opens the contact form, on every page.</p>");
        await s.click("Save description");
        await s.click({ text: "See the other text" });
      },
      crop: { of: { css: "[aria-labelledby=card-description]" }, by: 14 },
    },
    {
      name: "move-card", open: (w) => `/projects/${w.site.id}?tab=board`, size: [1040, 600],
      act: (s) => holdCard(s, CARD(1), LANE(2)),
      crop: { of: [LANE(1), LANE(3)], by: 12 },
    },
    {
      name: "move-card-phone", open: (w) => `/projects/${w.site.id}?tab=board`, size: [390, 844],
      act: (s) => s.click({ css: ".card-move button" }),
      marks: [{ target: { css: ".card-move button" }, gap: 0 }],
      crop: { of: [{ css: "[role=tablist]" }, { css: "[role=menu]" }], by: 8 },
    },
    {
      name: "drop-folder", open: "/drive", size: [1040, 640],
      act: (s) => holdFiles(s, { css: "[data-drive-folder]" }),
      crop: { of: [{ css: "h1" }, { starts: "Drop files into" }, { css: "[data-drive-folder]" }], by: 20 },
    },
    {
      name: "drop-note", open: (w) => `/projects/${w.site.id}?tab=knowledge`, size: [1040, 900],
      act: async (s) => {
        await s.click("Notes");
        await s.click("New document");
        await s.type({ field: "Title" }, "Ideas for the home page");
        await holdFiles(s, { css: "main [contenteditable=true]" });
      },
      marks: [{ target: { field: "Title" }, number: 3, side: "right" }, { target: { css: "main .editor" }, number: 4, side: "right", ring: false, gap: 0 }, { target: "Create note", number: 5 }],
      crop: { of: [{ css: "[role=tablist]" }, { css: "main .editor" }, "Create note"], by: 14 },
    },
    {
      name: "drop-icon", open: "/settings?tab=resources", size: [1040, 640],
      act: async (s) => {
        await s.type({ field: "Search products" }, "Cloud Storage");
        await s.click("Cloud Storage");
        await holdFiles(s, { css: ".dropzone-inline" });
      },
      marks: [{ target: "Resources", number: 1 }, { target: { css: ".dropzone-inline" }, number: 3, ring: false, gap: 0 }],
      crop: { of: [{ css: "h1" }, { css: "[role=tablist]" }, { css: ".dropzone-inline" }], by: 14 },
    },
  ],
};
export default board;
