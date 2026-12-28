/*
  A product with four services in one master folder: linking it in Terminal, its table, and the account of each service.
  The words of Terminal come from one run in `~/My product`, so the pictures and the made-up projects below tell the same story.
*/
const FOLDER = "/Users/alex/My product";
const SERVICES = [
  { folder: "backend", framework: "nodejs", repo: "demo-work/backend", login: "demo-work" },
  { folder: "desktop app", framework: "javascript", repo: "demo-work/desktop-app", login: "demo-work", changed: 3 },
  { folder: "mobile app", framework: "react-native", repo: "demo-shop/mobile-app", login: "demo-shop" },
  { folder: "website", framework: "nextjs,react", repo: "demo-shop/website", login: "demo-work", chosen: "demo-shop" }, // the wrong account, for the warning in the table
];

/** The project of one folder, as `phd link --all` leaves it: in the group, and reported by the computer. */
async function addService(app, mac, group, { folder, name, role, framework, repo, login, changed = 0 }) {
  const project = await app.post("/api/projects", { name, framework });
  await app.patch(`/api/projects/${project.id}`, { groupId: group.id, groupRole: role });
  const files = Array.from({ length: changed }, (_, i) => ({ code: "??", path: `src/file-${i + 1}.js` }));
  await app.put(`/api/projects/${project.id}/git/snapshot`, {
    deviceId: mac.id, at: new Date().toISOString(),
    repos: [{ app: null, root: folder, isRepo: true, branch: "main", upstream: repo && "origin/main", remoteUrl: repo && `https://github.com/${repo}.git`, account: login, statusKnown: true, changed: files, changedCount: changed }],
  }, { token: mac.token });
  return project;
}

const services = {
  async prepare(app, w) {
    const mac = w.computers.home, saved = {};
    for (const [login, label, token] of [["demo-work", "Work", "made-up-key-work"], ["demo-shop", "Shop", "made-up-key-shop"]]) saved[login] = await app.post("/api/settings/forge", { label, host: "github", tokenType: "fine-grained", token });
    const group = await app.post("/api/groups", { name: "My product" });
    const master = await addService(app, mac, group, { folder: FOLDER, name: "My product", role: "master folder", framework: "other" });
    const made = [];
    for (const s of SERVICES) made.push(await addService(app, mac, group, { ...s, folder: `${FOLDER}/${s.folder}`, name: `My product ${s.folder}`, role: s.folder }));
    /** What the owner has done when the steps are finished: every service has its account. */
    const chooseAll = () => Promise.all(SERVICES.map((s, i) => app.put(`/api/projects/${made[i].id}/git/account`, { app: null, repoUrl: `https://github.com/${s.repo}`, forgeCredentialId: saved[s.chosen ?? s.login].id })));
    /** Some weeks later there is one service more, as after `phd link --all` in "Add a service later". */
    let later;
    const addLater = () => (later ??= addService(app, mac, group, { folder: `${FOLDER}/booking`, name: "My product booking", role: "booking", framework: "nodejs", repo: "demo-work/booking", login: "demo-work" }));
    return { master, chooseAll, addLater };
  },
  shots: [
    { name: "link-all-plan", terminal: "link-all-plan", folder: "My product" },
    { name: "link-all-done", terminal: "link-all-done", folder: "My product" },
    { name: "link-all-one", terminal: "link-all-one", folder: "My product" },
    { name: "git-account-new", terminal: "git-account-new", folder: "desktop app", size: [760, 840] },
    { name: "git-account", terminal: "git-account", folder: "backend" },
    { name: "first-push", terminal: "first-push", folder: "backend" },
    {
      name: "service-account", open: (w) => `/projects/${w.master.id}`, size: [1200, 1300],
      act: async (s) => {
        await s.click("Choose account for My product backend");
        await s.press("Enter");
        await s.click({ starts: "Work ·", anywhere: true });
      },
      marks: [{ target: "Choose account for My product desktop app", number: 3, side: "before" }, { target: "Use it", number: 5, side: "below" }],
      crop: { of: [{ text: "Connected projects" }, "Connect a project", { css: ".services tbody", nth: 2 }], by: 13 },
    },
    { name: "service-later-plan", terminal: "service-later-plan", folder: "My product", size: [760, 840] },
    { name: "service-later-done", terminal: "service-later-done", folder: "My product" },
    { name: "service-later-line", terminal: "service-later-line", folder: "booking" },
    // after the pictures above, because it chooses the accounts that they ask for
    {
      name: "services-table", open: (w) => `/projects/${w.master.id}`, size: [1200, 1600],
      act: async (s, w) => { await w.chooseAll(); await s.open(`/projects/${w.master.id}`); },
      crop: { of: { css: "section[aria-labelledby=connections-title]" }, by: 8 },
    },
    {
      name: "service-later-table", open: (w) => `/projects/${w.master.id}`, size: [1200, 1600],
      act: async (s, w) => { await w.addLater(); await s.open(`/projects/${w.master.id}`); },
      marks: [{ target: "Choose account for My product booking" }],
      crop: { of: [{ text: "Connected projects" }, "Connect a project", { css: ".services tbody", nth: 2 }], by: 13 },
    },
    // last: the browser keeps the words that are not saved, and would open the editor in the pictures above
    {
      name: "services-share", open: (w) => `/projects/${w.master.id}`, size: [640, 2600],
      act: async (s) => {
        await s.click("Write what they share");
        await s.type({ css: "section[aria-labelledby=group-text] textarea" }, "The backend owns the sign-in. The website and the apps ask it, and keep no passwords.\n\n- **An order** has the fields `order_no`, `customer` and `total`. Only the backend changes them.\n- **The colours** come from the website.");
      },
      marks: [{ target: { css: "section[aria-labelledby=group-text] .editor-panes" }, number: 3, side: "right" }, { target: "Save text", number: 4, side: "below" }],
      crop: { of: { css: "section[aria-labelledby=group-text]" }, by: 30 },
    },
  ],
};
export default services;
