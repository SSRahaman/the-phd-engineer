/* Start here: the pictures of the sections "What this app does", "Your first steps" and "Words you will see", and of the first user pages. */
/** One column of the board, counted from the left. */
const LANE = (n) => ({ css: `.lane:nth-child(${n})` });
/** The project that the step before made is still empty, so it is the empty one of the workspace under its name. */
const NEW = ["Team handbook", "My website"];
/** In a low window the columns are short, and their lower edge has to be scrolled to. */
const toTheEnd = (s) => s.scroll({ css: ".board" }, "end");

const start = {
  /** What was done today, as the Home page tells it. */
  async prepare(app, w) {
    const log = (actor, action) => app.post(`/api/projects/${w.site.id}/log`, { actor, action });
    await log("you", "Show the opening hours on the Contact page.");
    await log("ai", "Added a table with the opening hours to the page Contact.");
    await log("ai", "Tried the page on a phone and on a laptop. The card is in UAT.");
    // The browser is signed in at localhost only, so the same app at its number asks who is there.
    return { signedOut: app.base.replace("localhost", "127.0.0.1") };
  },
  shots: [
    // High enough for the whole menu: the first page of the book tells the reader to choose Guide in it.
    { name: "home", open: "/", size: [1040, 684] },
    {
      name: "guide-page", open: "/guide?section=first-steps", size: [1040, 720],
      // Rings without numbers: the page on the picture shows a picture that has its own.
      marks: [{ target: "Guide" }, { target: "Your first steps" }],
    },
    { name: "sign-in", open: (w) => `${w.signedOut}/login`, size: [640, 620], crop: { of: { css: ".auth-box" }, by: 20 } },
    {
      name: "new-project", open: "/projects", size: [900, 700],
      act: async (s) => { await s.click("New project"); await s.type({ field: "Name" }, "My website"); },
      marks: [{ target: { field: "Name" }, number: 2, side: "right" }, { target: "Create project", number: 3 }],
      crop: { of: { window: true }, by: 20 },
    },
    {
      name: "built-on", open: "/projects", size: [900, 760],
      act: async (s) => {
        await s.click("New project");
        await s.type({ field: "Name" }, "My website");
        await s.click({ field: "Built on" });
        await s.click({ text: "Next.js" });
        await s.click({ text: "React" });
      },
      marks: [
        // The same field opens the list in step 1 and closes it in step 3.
        { target: { field: "Built on" }, number: "1, 3", side: "right" },
        { target: { css: "[role=option]" }, number: 2, side: "right", gap: 0 },
        { target: "Create project", number: 4 },
      ],
      crop: { of: { window: true }, by: 20 },
    },
    {
      name: "add-card", open: (w) => `/projects/${w.handbook.id}?tab=board`, size: [1040, 600], act: toTheEnd,
      // The reader left Built on alone, so nothing stands beside the short name.
      rewrite: [NEW, ["^Other$", ""]],
      marks: [{ target: "Board", number: 1 }, { target: "Add card", number: 2 }],
      crop: { of: [{ css: "h1" }, LANE(1), LANE(3)], by: 14 },
    },
    {
      name: "card-form", open: (w) => `/projects/${w.handbook.id}?tab=board`, size: [1040, 560], rewrite: [NEW],
      act: async (s) => {
        await s.click("Add card");
        await s.type({ field: "Card title" }, "Add a Contact button");
        await s.click({ css: ".add-card [role=combobox]" });
        await s.click("Task");
        await s.run("scrollTo(0, document.body.scrollHeight)");      // the lower edge of the lane, with the button in it
      },
      marks: [
        { target: { field: "Card title" }, number: 3, side: "right" },
        { target: { css: ".add-card [role=combobox]" }, number: 4 },
        { target: { css: ".add-card [type=submit]" }, number: 5, side: "right" },
      ],
      crop: { of: [LANE(1), LANE(2)], by: 12 },
    },
    {
      name: "board-words", open: (w) => `/projects/${w.site.id}?tab=board`, size: [1140, 560],
      // Three lanes are enough. With more of them the labels are too small to read on a phone.
      act: (s) => s.run(`stage.need({ css: ".board" }).parentElement.style.maxWidth = "624px"; scrollTo(0, document.body.scrollHeight)`),
      marks: [
        { target: { css: ".board" }, number: "Board", gap: 6 },
        { target: LANE(2), number: "Lane", gap: 1 },
        { target: { css: ".card-tile" }, number: "Card", side: "right", gap: 1 },
      ],
      crop: { of: [{ css: ".board-toolbar" }, { css: ".board" }], by: 20 },
    },
  ],
};
export default start;
