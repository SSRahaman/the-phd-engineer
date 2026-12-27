/*
  Claude's rules, conversations and log: the pictures of the sections "Your rules, and how Claude remembers them", "Read and continue
  conversations" and "For Claude", and of the user pages 06 and 07.
*/
const RULES = ["Read the card first. Ask me when something is not clear.", "Explain your plan in plain words and wait for my approval.", "Never delete a file without asking me."];
const NEW_RULE = "Run the tests before you say it is finished.";

/** The starter list of a project is long. Three short rules leave room for the box below them. */
async function shortRules(app, project) {
  for (const step of await app.get(`/api/projects/${project.id}/sop`)) await app.remove(`/api/sop/${step.id}`);
  for (const text of RULES) await app.post(`/api/projects/${project.id}/sop`, { text });
}

/** A conversation that was some hours ago. The ones of the workspace go on now, and a time like "1 min ago" is another one in the next run. */
async function earlier(app, computer, project, folder, hours, id, turns) {
  const at = Date.now() - hours * 3_600_000 - turns.length * 60_000;
  const chunk = turns.map(([who, words], i) => `${JSON.stringify({
    timestamp: new Date(at + i * 60_000).toISOString(), sessionId: id, cwd: folder, uuid: `${id}-${i}`, type: who === "user" ? "user" : "assistant",
    message: who === "user" ? { role: "user", content: words } : { role: "assistant", content: [{ type: "text", text: words }] },
  })}\n`).join("");
  await app.post("/api/claude/sync", { deviceId: computer.id, sessionId: id, projectId: project.id, offset: 0, chunk }, { token: computer.token });
}

const HOURS = "5d1f7b20-6c3e-4a18-9f42-0b7e8d95c613", MAP = "b94e60c2-17d8-4f5a-8e03-62ac7f1d3b59", BUTTON = "8c2e51d7-4a96-4f03-b1de-7390c5f6a248", PHOTOS = "e07a3d94-8b51-4c26-a6f9-15d3c8e2704b";
async function conversations(app, { site, computers: { home, office } }) {
  for (const s of (await app.get("/api/claude/sessions")).sessions) await app.remove(`/api/claude/sessions/${s.id}`);
  const atHome = "/Users/alex/Work/website", atOffice = "/Users/alex/Projects/website";
  await earlier(app, home, site, atHome, 3, HOURS, [
    ["user", "Show the opening hours on the Contact page."],
    ["claude", "I read the rules and the card. The page Contact now has a table with the opening hours, and Sunday says Closed. The card is in UAT."],
  ]);
  await earlier(app, office, site, atOffice, 5, BUTTON, [
    ["user", "Look at the card Add a Contact button. Tell me where the button should go, and wait for my approval."],
    ["claude", "The best place is the top of every page, beside the menu. Shall I build it?"],
    ["user", "Yes. Use the dark green of the shop front."],
    ["claude", "The button is on every page now, in the dark green of the shop front. The card is in Testing."],
  ]);
  await app.patch(`/api/claude/sessions/${BUTTON}`, { name: "Contact button review", starred: true });
  await earlier(app, office, site, atOffice, 26, MAP, [
    ["user", "Find out why the link to the map is broken."],
    ["claude", "The address of the map changed. I put the new one in and tried it on a phone."],
  ]);
  await earlier(app, home, site, atHome, 50, PHOTOS, [
    ["user", "Make the photos on the home page load faster."],
    ["claude", "The photos were far larger than the page shows them. They are the right size now, and the page opens twice as fast."],
  ]);
}

/** What a person asked for and what Claude wrote about it, the first entry first. */
async function log(app, { site }) {
  const say = (actor, action) => app.post(`/api/projects/${site.id}/log`, { actor, action, sessionId: HOURS });
  await say("you", "Show the opening hours on the Contact page.");
  await say("ai", "Read the SOP and #card4. Moved the card to Working on it.");
  await say("ai", "Added a table with the opening hours to the page Contact, because they stood only at the very end of the page. Sunday says Closed.");
  await say("ai", "Moved #card4 to UAT. To check it, open the page Contact and look at Sunday.");
}
/** What is added while the pictures are taken is "just now" in one run and "1 min ago" in the next. */
const TIME = ["just now|\\d+ min ago", "2 min ago"];

const sop = (w) => `/projects/${w.site.id}?tab=sop`;

const claude = {
  async prepare(app, w) {
    await shortRules(app, w.site);
    await conversations(app, w);
    await log(app, w);
    return { addRule: () => app.post(`/api/projects/${w.site.id}/sop`, { text: NEW_RULE }) };
  },
  shots: [
    {
      name: "sop-add-step", open: sop, size: [1040, 900],
      act: async (s) => { await s.type({ field: "What to do in this step" }, NEW_RULE); },
      marks: [{ target: "SOP", number: 1, side: "right" }, { target: { field: "What to do in this step" }, number: 2, side: "right" }, { target: "Add step", number: 3 }],
      crop: { of: [{ css: "h1" }, "Share project", "Add step"], by: 14 },
    },
    {
      name: "sop-edit-step", open: sop, size: [1040, 900],
      act: async (s, w) => { await w.addRule(); await s.open(sop(w)); },
      marks: [{ target: "Edit step 4", number: 1, side: "above" }, { target: "Delete step 4", number: 3, side: "above" }],
      crop: { of: [{ css: "h1" }, "Share project", "Delete step 4"], by: 14 },
    },
    {
      name: "sessions-find", open: "/sessions", size: [1040, 700],
      // The title of a row reaches to its end. The words below it are short, so the number stands beside them and the picture stays narrow.
      marks: [{ target: "Sessions", number: 1, side: "right" }, { target: { field: "Search sessions" }, number: 2, side: "right" }, { target: { css: ".row .row-meta span" }, number: 3, side: "before", ring: false }],
      crop: { of: ["Home", { css: "h1" }, { field: "Search sessions" }, { css: ".row:nth-child(4) .row-meta span" }], by: 22 },
    },
    {
      name: "session-rename", open: `/sessions/${HOURS}`, size: [1040, 700],
      act: async (s) => { await s.click("More options"); },
      marks: [{ target: "More options", number: 1, side: "right" }, { target: "Rename", number: 2 }],
      crop: { of: [{ css: "h1" }, "More options", { css: ".turns" }], by: 16 },
    },
    // The conversation goes from the Office Mac to the Home Mac.
    { name: "phd-sync", terminal: "phd-sync", rewrite: [["alex@home-mac", "alex@office-mac"]] },
    { name: "phd-pull", terminal: "phd-pull" },
    {
      name: "claude-log", open: (w) => `/projects/${w.site.id}?tab=activity`, size: [1040, 800],
      marks: [{ target: "Activity" }],
      crop: { of: [{ css: "h1" }, "Share project", { css: "ol.list" }], by: 14 },
      rewrite: [TIME],
    },
  ],
};
export default claude;
