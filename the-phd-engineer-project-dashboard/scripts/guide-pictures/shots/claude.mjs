/*
  Claude's rules, conversations and log: the pictures of the sections "Your rules, and how Claude remembers them", "Read and continue
  conversations" and "For Claude", and of the user pages 06 and 07.
*/
import { shopSkills } from "./skills.mjs";

const RULES = ["Read the card first. Ask me when something is not clear.", "Explain your plan in plain words and wait for my approval.", "Never delete a file without asking me."];
const NEW_RULE = "Run the tests before you say it is finished.";

/** The starter list of a project is long. Three short rules leave room for the box below them. */
async function shortRules(app, project) {
  for (const step of await app.get(`/api/projects/${project.id}/sop`)) await app.remove(`/api/sop/${step.id}`);
  for (const text of RULES) await app.post(`/api/projects/${project.id}/sop`, { text });
}

/** A conversation that was some hours ago. The ones of the workspace go on now, and a time like "1 min ago" is another one in the next run.
    `turns`: `["user" | "claude", words, the skills Claude used]`. */
async function earlier(app, computer, project, folder, hours, id, turns) {
  const at = Date.now() - hours * 3_600_000 - turns.length * 60_000;
  const skill = (name) => ({ type: "tool_use", id: `use-${name}`, name: "Skill", input: { skill: name } });
  const chunk = turns.map(([who, words, skills = []], i) => `${JSON.stringify({
    timestamp: new Date(at + i * 60_000).toISOString(), sessionId: id, cwd: folder, uuid: `${id}-${i}`, type: who === "user" ? "user" : "assistant",
    message: who === "user" ? { role: "user", content: words } : { role: "assistant", content: [...skills.map(skill), { type: "text", text: words }] },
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
    // "my-old-notes" is in nobody's library, so the Prompt tab says why it is not in the prompt.
    ["claude", "The address of the map changed. I put the new one in and tried it on a phone.", ["checkout-rules", "page-writing", "my-old-notes", "photo-sizes"]],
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

/** What `phd index` and `phd git` report from the Office Mac. The branch on the made-up GitHub (outside.mjs) ends with this commit. */
const HEAD = "4f1c2b7a9d3e5f60718293a4b5c6d7e8f9012345", REPO = "https://github.com/demo-work/website";
async function reports(app, { site, computers: { office } }) {
  const root = "/Users/alex/Projects/website", from = { token: office.token }, size = 640_000, files = 31;
  const languages = [{ name: "TypeScript", bytes: 125_000, files: 13 }, { name: "Python", bytes: 55_000, files: 6 }, { name: "CSS", bytes: 20_000, files: 4 }];
  await app.patch(`/api/projects/${site.id}`, { repoUrl: REPO });
  await app.put(`/api/projects/${site.id}/index`, { deviceId: office.id, root, index: { sizeBytes: size, fileCount: files, dirTree: { name: "website", path: "", size, files, languages } } }, from);
  const lastCommit = { hash: "9b27e4c1".repeat(5), short: "9b27e4c1", subject: "Add a Contact button", author: "alex", date: new Date(Date.now() - 86_400_000).toISOString() };
  await app.put(`/api/projects/${site.id}/git/snapshot`, { deviceId: office.id, repos: [{
    root, isRepo: true, remoteUrl: REPO, branch: "main", upstream: "origin/main", trackedBranch: "main", upstreamHash: HEAD, statusKnown: true, comparisonKnown: true,
    ahead: 1, behind: 0, fetchedAt: new Date().toISOString(), lastCommit, log: [lastCommit],
    committedDiff: { count: 1, files: [{ code: "A", path: "src/ContactButton.tsx" }] }, changed: [{ code: "M", path: "styles/button.css" }],
  }] }, from);
}

/** A Frappe bench with three apps of the shop. */
async function bench(app, { computers: { home } }) {
  const project = await app.post("/api/projects", { name: "Practice bench", framework: "frappe", description: "The Frappe apps of the shop." });
  const stock = (name, version) => ({ name, version, branch: "version-16", core: true, remoteUrl: `https://github.com/frappe/${name}.git` });
  const own = (name, version) => ({ name, version, branch: "main", core: false, remoteUrl: `https://github.com/demo-work/${name}.git` });
  const apps = [stock("frappe", "16.2.0"), stock("erpnext", "16.1.0"), own("hr_app", "0.4.0"), own("sales_app", "1.8.0"), own("stock_app", "1.2.0")];
  const folder = "/Users/alex/Work/practice-bench", as = { token: home.token };
  await app.put(`/api/projects/${project.id}/facets/frappe`, { deviceId: home.id, data: { bench: folder, sites: ["practice.localhost"], apps } }, as);
  await app.put(`/api/projects/${project.id}/git/snapshot`, { deviceId: home.id, at: new Date().toISOString(), repos: apps.map(({ name, branch, remoteUrl }) => (
    { app: name, root: `${folder}/apps/${name}`, isRepo: true, branch, upstream: `origin/${branch}`, remoteUrl, statusKnown: true, changed: [], changedCount: 0 })) }, as);
  await app.patch(`/api/projects/${project.id}`, { frappeApp: "sales_app" });
  return project;
}

/** What is added while the pictures are taken is "just now" in one run and "1 min ago" in the next. */
const TIME = ["just now|\\d+ min ago", "2 min ago"];

const sop = (w) => `/projects/${w.site.id}?tab=sop`, prompt = (w) => `/projects/${w.site.id}?tab=prompt`, code = (project, view) => `/projects/${project.id}?tab=code&sub=${view}`;
const REQUEST = "Look at the “Add a Contact button” card on the My website board. Tell me where the button should go and how you would test it on a phone and a laptop. Wait for my approval before editing any files.";
const panel = (heading) => ({ css: `section[aria-labelledby=${heading}]` });

const claude = {
  async prepare(app, w) {
    await shortRules(app, w.site);
    await conversations(app, w);
    await log(app, w);
    await shopSkills(app);
    await app.post(`/api/projects/${w.site.id}/skills`, { name: "photo-sizes", shown: false });
    await reports(app, w);
    return { bench: await bench(app, w), addRule: () => app.post(`/api/projects/${w.site.id}/sop`, { text: NEW_RULE }) };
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
      crop: { of: ["Home", { css: "h1" }, { field: "Search sessions" }, { css: ".check-label" }, { css: ".row:nth-child(4) .row-meta span" }], by: 22 },
    },
    {
      name: "session-rename", open: `/sessions/${HOURS}`, size: [1040, 700],
      act: async (s) => { await s.click("More options"); },
      marks: [{ target: "More options", number: 1, side: "right" }, { target: "Rename", number: 2 }],
      crop: { of: [{ css: "h1" }, "More options", { css: ".turns" }], by: 16 },
    },
    // The conversation goes from the Office Mac to the Home Mac.
    { name: "phd-sync", terminal: "phd-sync", rewrite: [["alex@home-mac", "alex@office-mac"]] },
    { name: "sessions-list", terminal: "sessions-list", folder: "~", rewrite: [["alex@home-mac", "alex@office-mac"]] },
    { name: "sessions-cloud", terminal: "sessions-cloud", folder: "~" },
    {
      name: "session-continue", open: `/sessions/${BUTTON}`, size: [1040, 700],
      marks: [{ target: "Copy command", number: 1, side: "right" }],
      crop: { of: [{ css: "h1" }, "More options", { css: ".command" }, { css: ".turn:first-child" }], by: 16 },
    },
    { name: "session-not-saved", terminal: "session-not-saved", folder: "My product" },
    {
      name: "claude-log", open: (w) => `/projects/${w.site.id}?tab=activity`, size: [1040, 800],
      marks: [{ target: "Activity" }],
      crop: { of: [{ css: "h1" }, "Share project", { css: "ol.list" }], by: 14 },
      rewrite: [TIME],
    },
    {
      name: "prompt-copy", open: prompt, size: [1040, 900],
      marks: [{ target: "Prompt", number: 1, side: "right" }, { target: "Copy whole prompt", number: 3 }],
      crop: { of: [{ css: "h1" }, "Share project", { text: "1. Before work starts" }], by: 14 },
    },
    {
      // A little wider than the others: here the line of hints above the box ends inside the box.
      name: "prompt-request", open: prompt, size: [1100, 2800],
      act: async (s) => { await s.type({ css: "section[aria-labelledby=prompt-request] textarea" }, REQUEST); await s.until({ text: "Saved to dashboard" }); },
      marks: [{ target: { css: "section[aria-labelledby=prompt-request] textarea" }, number: 2, side: "right", gap: -2 }, { target: { text: "Saved to dashboard" } }],
      crop: { of: panel("prompt-request"), by: 14 },
    },
    {
      name: "prompt-skills", open: prompt, size: [1040, 2800],
      marks: [{ target: "Remove page-writing", number: 2 }, { target: "Add back photo-sizes", number: 3 }],
      crop: { of: panel("prompt-skills"), by: 14 },
    },
    {
      name: "frappe-apps", open: (w) => code(w.bench, "frappe"), size: [1040, 1200],
      marks: [{ target: "Frappe", number: 1, side: "right" }, { target: { control: "Set as project app", nth: 1 }, number: 2, side: "after" }],
      crop: { of: [{ css: ".subtabs" }, panel("frappe-apps")], by: 14 },
      rewrite: [TIME],
    },
    {
      name: "languages", open: (w) => code(w.site, "languages"), size: [1040, 900],
      marks: [{ target: "Languages", number: 1, side: "right" }, { target: "Show GitHub", number: 3 }],
      crop: { of: [{ css: ".subtabs" }, panel("languages-heading")], by: 14 },
      rewrite: [TIME],
    },
    {
      name: "git-report", open: (w) => code(w.site, "git"), size: [1040, 1100],
      act: async (s) => { await s.click("Check GitHub"); await s.until({ starts: "Compared with" }); await s.click({ starts: "Committed differences" }); await s.click({ starts: "Changed files" }); },
      marks: [{ target: "Check GitHub", number: 4, side: "right" }, { target: { starts: "Committed differences" }, number: 5 }, { target: { starts: "Changed files" }, number: 6 }],
      crop: { of: { css: "section[aria-label='Office Mac']" }, by: 14 },
      rewrite: [TIME],
    },
  ],
};
export default claude;
