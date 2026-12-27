/*
  A Frappe bench: making an app, giving it its place on GitHub, linking the bench, its apps with their accounts, a card and a rule for one app.
  The words of Terminal come from runs in one made-up bench, so the pictures and the made-up project below tell the same story.
*/
import { lanesOf } from "../workspace.mjs";

const BENCH = "/Users/alex/frappe-bench";
/** The apps of the made-up bench: two of Frappe itself, and two of the shop's own in the repositories of two accounts. */
const APPS = [
  { name: "frappe", version: "16.68.0", branch: "version-16", core: true, remoteUrl: "https://github.com/frappe/frappe.git" },
  { name: "blog", version: "0.0.1", branch: "version-16", core: true, remoteUrl: "https://github.com/frappe/blog.git" },
  { name: "sales_app", version: "0.0.1", branch: "version-16", core: false, remoteUrl: "https://github.com/demo-work/sales_app.git" },
  { name: "hr_tools", version: "0.0.1", branch: "version-16", core: false, remoteUrl: "https://github.com/demo-shop/hr_tools.git" },
];

const frappe = {
  async prepare(app, w) {
    const account = (label, token) => app.post("/api/settings/forge", { label, host: "github", tokenType: "fine-grained", token });
    await account("Work", "made-up-key-work");
    await account("Shop", "made-up-key-shop");

    const bench = await app.post("/api/projects", { name: "frappe-bench", framework: "frappe", description: "The shop's own apps on Frappe." });
    const mac = w.computers.home, as = { token: mac.token };
    await app.patch(`/api/devices/${mac.id}`, { paths: { [w.site.id]: "/Users/alex/Work/website", [bench.id]: BENCH } });
    await app.put(`/api/projects/${bench.id}/facets/frappe`, { deviceId: mac.id, data: { bench: BENCH, sites: ["shop.localhost"], apps: APPS } }, as);
    await app.put(`/api/projects/${bench.id}/git/snapshot`, {
      deviceId: mac.id, at: new Date().toISOString(),
      repos: APPS.map(({ name, branch, remoteUrl }) => ({ app: name, root: `${BENCH}/apps/${name}`, isRepo: true, branch, upstream: `origin/${branch}`, remoteUrl, statusKnown: true, changed: [], changedCount: 0 })),
    }, as);
    await app.patch(`/api/projects/${bench.id}`, { frappeApp: "sales_app" });

    const lanes = await lanesOf(app, bench.id);
    await app.post("/api/cards", { columnId: lanes["To do"], title: "Show the total of the year on the invoice", kind: "task", app: "sales_app" });
    await app.post(`/api/projects/${bench.id}/sop`, { text: "Try every change on shop.localhost before you commit it." });
    return { bench };
  },
  shots: [
    { name: "bench-site", terminal: "bench-site", folder: "frappe-bench" },
    { name: "bench-new-app", terminal: "bench-new-app", folder: "frappe-bench" },
    { name: "bench-github", terminal: "bench-github", folder: "sales_app", size: [760, 800] },
    { name: "bench-link", terminal: "bench-link", folder: "frappe-bench", size: [760, 800] },
    {
      name: "bench-apps", open: (w) => `/projects/${w.bench.id}?tab=code&sub=frappe`, size: [1200, 1000],
      act: async (s) => {
        await s.click("Choose account for hr_tools");
        await s.press("Enter");
        await s.click({ starts: "Shop ·", anywhere: true });
      },
      marks: [{ target: "Frappe", number: 1, side: "after" }, { target: "Choose account for sales_app", number: 2, side: "before" }, { target: "Use it", number: 4, side: "below" }],
      crop: { of: [{ css: "[role=tablist]" }, { css: ".services thead" }, { css: ".services tbody", nth: 2 }], by: 13 },
    },
    {
      name: "bench-card", open: (w) => `/projects/${w.bench.id}?tab=board`, size: [1640, 560],
      act: async (s) => {
        await s.click("Add card");
        await s.type({ field: "Card title" }, "A night shift counts as one day");
        await s.click({ css: ".add-card [role=combobox]", nth: 1 });
        await s.click({ text: "hr_tools", anywhere: true });
      },
      marks: [{ target: { field: "Card title" }, number: 2, side: "right" }, { target: { css: ".add-card [role=combobox]", nth: 1 }, number: 3, side: "right" }, { target: { css: ".add-card button[type=submit]" }, number: 4 }],
      crop: { of: [{ text: "To do" }, { css: ".add-card" }], by: 16 },
    },
    { name: "bench-git", terminal: "bench-git", folder: "frappe-bench" },
    {
      name: "bench-rule", open: (w) => `/projects/${w.bench.id}?tab=sop`, size: [1040, 900],
      act: async (s) => {
        await s.click({ css: "main [role=combobox]" });
        await s.click({ text: "hr_tools", anywhere: true });
        await s.type({ css: "main textarea" }, "Ask before you change a shift of the past.");
      },
      marks: [{ target: { css: "main [role=combobox]" }, number: 2, side: "right" }, { target: { css: "main textarea" }, number: 3, side: "right" }, { target: "Add step", number: 4, side: "right" }],
      crop: { of: [{ css: "main [role=combobox]" }, "Add step", { css: "main textarea" }], by: 24 },
    },
    { name: "bench-second", terminal: "bench-second", folder: "my-bench", size: [760, 900] },
  ],
};
export default frappe;
