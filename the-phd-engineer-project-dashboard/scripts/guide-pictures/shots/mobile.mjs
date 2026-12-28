/*
  A mobile app with a Frappe app behind it: linking the two, their accounts, what the Frappe app offers, the sign-in, and one wish with a card on each side.
  The words of Terminal and the list of functions come from one run in the made-up folder `~/my-shop`, so the pictures tell the same story.
*/
const FOLDER = "/Users/alex/my-shop", BENCH = `${FOLDER}/frappe-bench`;
/** The apps of the bench: two of Frappe itself, and the shop's own one, which the mobile app asks. */
const APPS = [
  { name: "frappe", version: "16.68.0", branch: "version-16", core: true, remoteUrl: "https://github.com/frappe/frappe.git" },
  { name: "blog", version: "0.0.1", branch: "version-16", core: true, remoteUrl: "https://github.com/frappe/blog.git" },
  { name: "shop_api", version: "0.0.1", branch: "version-16", core: false, remoteUrl: "https://github.com/demo-work/shop_api.git" },
];
const PHONE_REPO = "https://github.com/demo-shop/mobile-app.git";

const text = (name) => ({ name, type: "str | None", default: "None" });
const fn = (name, methods, about, args = [], guest = false) => ({ name: `shop_api.api.orders.${name}`, args, guest, methods, about, file: "shop_api/api/orders.py", line: 5 });
const MY_ORDERS = fn("my_orders", ["GET"], "The orders of the person who is signed in, the newest first.", [text("status")]);
const HOURS = fn("opening_hours", ["GET"], "When the shop is open.", [], true);
const create = (...more) => fn("create_order", ["POST"], "Create an order for the person who is signed in.", [{ name: "items", type: "list" }, text("note"), ...more]);
const DOCTYPES = [
  { name: "Shop Order", module: "Shop Api", single: false, table: false, more: 0, fields: [
    { name: "customer", type: "Link", to: "User", required: true }, { name: "status", type: "Select", choices: ["New", "Packed", "Sent"] },
    { name: "items", type: "Table", to: "Shop Order Item", required: true }, { name: "note", type: "Small Text" },
  ] },
  { name: "Shop Order Item", module: "Shop Api", single: false, table: true, more: 0, fields: [{ name: "product", type: "Data", required: true }, { name: "quantity", type: "Int", required: true }] },
];

const mobile = {
  async prepare(app, w) {
    const mac = w.computers.home, as = { token: mac.token }, at = new Date().toISOString();
    const account = (label, token) => app.post("/api/settings/forge", { label, host: "github", tokenType: "fine-grained", token });
    const work = await account("Work", "made-up-key-work"), shop = await account("Shop", "made-up-key-shop");

    const repo = (root, extra) => ({ app: null, root, isRepo: true, branch: "main", upstream: "origin/main", statusKnown: true, changed: [], changedCount: 0, ...extra });
    const send = (project, repos) => app.put(`/api/projects/${project.id}/git/snapshot`, { deviceId: mac.id, at, repos }, as);
    const phoneRepo = (root) => [repo(root, { remoteUrl: PHONE_REPO, account: "demo-shop" })];
    const makeBench = async (name, folder) => {
      const bench = await app.post("/api/projects", { name, framework: "frappe", description: "The shop's own app on Frappe." });
      await app.put(`/api/projects/${bench.id}/facets/frappe`, { deviceId: mac.id, data: { bench: folder, sites: ["shop.localhost"], apps: APPS } }, as);
      await app.patch(`/api/projects/${bench.id}`, { frappeApp: "shop_api" });
      return bench;
    };
    const makePhone = (name) => app.post("/api/projects", { name, framework: "react-native", description: "The app that customers have on their phone." });

    // Both in one folder, as `phd link --all` leaves them.
    const group = await app.post("/api/groups", { name: "my-shop" });
    const master = await app.post("/api/projects", { name: "my-shop", framework: "other" });
    const bench = await makeBench("my-shop frappe-bench", BENCH), phone = await makePhone("my-shop mobile-app");
    await send(master, [repo(FOLDER, { upstream: null, remoteUrl: null })]);
    await send(bench, APPS.map(({ name, branch, remoteUrl, core }) => repo(`${BENCH}/apps/${name}`, { app: name, branch, upstream: `origin/${branch}`, remoteUrl, account: core ? null : "demo-work" })));
    await send(phone, phoneRepo(`${FOLDER}/mobile-app`));
    for (const [project, more] of [[master, { groupRole: "master folder" }], [bench, { groupRole: "frappe-bench", groupAppRef: "shop_api" }], [phone, { groupRole: "mobile-app" }]]) await app.patch(`/api/projects/${project.id}`, { groupId: group.id, ...more });
    await app.put(`/api/projects/${bench.id}/git/account`, { app: "shop_api", repoUrl: APPS[2].remoteUrl, forgeCredentialId: work.id });
    await app.put(`/api/projects/${phone.id}/git/account`, { app: null, repoUrl: PHONE_REPO, forgeCredentialId: shop.id });

    // In two places, linked one by one and not connected yet.
    const lonePhone = await makePhone("Mobile app");
    await makeBench("frappe-bench", "/Users/alex/frappe-bench");

    /** What the Frappe app offers. The second list is the one after the change, and the mobile app hears of the difference. */
    const offer = (functions) => app.put(`/api/projects/${bench.id}/app-api`, { deviceId: mac.id, data: { app: "shop_api", branch: "version-16", commitAt: at, commits: [], functions, docTypes: DOCTYPES, left: { functions: 0, docTypes: 0 } } }, as);
    await offer([create(), MY_ORDERS, HOURS]);
    const change = () => offer([create(text("delivery_day")), fn("delivery_days", ["GET"], "The next days on which the shop delivers."), MY_ORDERS, HOURS]);
    return { bench, phone, lonePhone, change };
  },
  shots: [
    { name: "mobile-link", terminal: "mobile-link", folder: "my-shop", size: [760, 1000] },
    {
      name: "mobile-connect", open: (w) => `/projects/${w.lonePhone.id}`, size: [1200, 1400],
      act: async (s) => {
        await s.click("Connect a project");
        await s.click({ field: "Project" });
        await s.click({ text: "frappe-bench (Frappe)", anywhere: true });
        await s.until({ field: "Apps of frappe-bench" });
        await s.click({ field: "Apps of frappe-bench" });
        await s.click({ text: "shop_api", anywhere: true });
        await s.click({ text: "Connected projects" });
      },
      marks: [{ target: { field: "Project" }, number: 7, side: "right" }, { target: { field: "Apps of frappe-bench" }, number: 8, side: "right" }, { target: { css: "section[aria-labelledby=connections-title] button[type=submit]" }, number: 9, side: "below" }],
      crop: { of: { css: "section[aria-labelledby=connections-title]" }, by: 16 },
    },
    { name: "mobile-accounts", open: (w) => `/projects/${w.phone.id}`, size: [1200, 1500], crop: { of: { css: "section[aria-labelledby=connections-title]" }, by: 8 } },
    { name: "mobile-functions", open: (w) => `/projects/${w.bench.id}?tab=code&sub=frappe`, size: [1040, 2000], crop: { of: { css: "section[aria-labelledby=app-api]" }, by: 8 } },
    // The form on the site itself, before it is saved: so no secret is ever in the picture.
    {
      name: "mobile-oauth", site: "/app/oauth-client", size: [1280, 1010],
      act: async (s) => {
        const field = (name) => ({ css: `.form-page [data-fieldname="${name}"] :is(input,textarea,select)` });
        await s.until("Add OAuth Client"); await s.click("Add OAuth Client");
        await s.until(field("allowed_roles")); await s.wait(1500);
        await s.type(field("allowed_roles"), "Customer Shop"); await s.wait(1200); await s.press("Enter"); await s.wait(500);
        await s.type(field("default_redirect_uri"), "com.example.shop://signed-in");
        await s.type(field("app_name"), "Shop mobile app");
        await s.type(field("redirect_uris"), "com.example.shop://signed-in");
        await s.click({ text: "Advanced Settings", anywhere: true });
        await s.run(`const e=document.querySelector('.form-page [data-fieldname="token_endpoint_auth_method"] select'); e.value="None"; e.dispatchEvent(new Event("change",{bubbles:true}));
          for (const t of document.querySelectorAll('.form-page textarea')) t.style.height="64px"`);
        await s.wait(400);
      },
      marks: [[3, "allowed_roles"], [4, "default_redirect_uri"], [5, "app_name"], [6, "redirect_uris"], [8, "token_endpoint_auth_method"]].map(([number, name]) => ({ target: { css: `.form-page .frappe-control[data-fieldname="${name}"] .control-input` }, number, side: "right" }))
        .concat({ target: { text: "Advanced Settings", anywhere: true }, number: 7, side: "after" }, { target: "Save", number: 9, side: "before" }),
      crop: { of: [{ css: ".page-head" }, { css: `.form-page .frappe-control[data-fieldname="token_endpoint_auth_method"]` }], by: 10 },
    },
    {
      name: "mobile-card-frappe", open: (w) => `/projects/${w.bench.id}?tab=board`, size: [1640, 560],
      act: async (s) => {
        await s.click("Add card");
        await s.type({ field: "Card title" }, "Orders have a delivery day");
        await s.click({ css: ".add-card [role=combobox]", nth: 1 });
        await s.click({ text: "shop_api", anywhere: true });
      },
      marks: [{ target: { field: "Card title" }, number: 3, side: "right" }, { target: { css: ".add-card [role=combobox]", nth: 1 }, number: 4, side: "right" }, { target: { css: ".add-card button[type=submit]" }, number: 5 }],
      crop: { of: [{ text: "To do" }, { css: ".add-card" }], by: 16 },
    },
    {
      name: "mobile-card-app", open: (w) => `/projects/${w.phone.id}?tab=board`, size: [1640, 560],
      act: async (s) => {
        await s.click("Add card");
        await s.type({ field: "Card title" }, "Choose the delivery day");
      },
      marks: [{ target: { field: "Card title" }, number: 3, side: "right" }, { target: { css: ".add-card button[type=submit]" }, number: 4 }],
      crop: { of: [{ text: "To do" }, { css: ".add-card" }], by: 16 },
    },
    // last, because the change adds to the list that the pictures above show
    {
      name: "mobile-news", open: (w) => `/projects/${w.phone.id}`, size: [1040, 800],
      act: async (s, w) => { await w.change(); await s.open(`/projects/${w.phone.id}?tab=activity`); },
      marks: [{ target: "Activity", number: 4, side: "after" }],
      crop: { of: [{ css: "[role=tablist]" }, { css: "main ol.list li" }], by: 14 },
    },
  ],
};
export default mobile;
