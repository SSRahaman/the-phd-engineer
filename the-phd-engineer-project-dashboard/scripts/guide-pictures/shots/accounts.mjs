/* GitHub accounts: saving one, choosing one for a project, renewing its token, and comparing a computer with GitHub. */
const FOLDER = "/Users/alex/Work/website", ADDRESS = "https://github.com/demo-work/website";
/** The newest version on the made-up GitHub (outside.mjs), so the computer has the same one. */
const HEAD = "4f1c2b7a9d3e5f60718293a4b5c6d7e8f9012345";
/** The made-up token ends five days from now, so its date is another one on each day. */
const DATE = [["\\d+ \\w+ \\d{4}, \\d\\d:\\d\\d", "1 Jan 2027, 09:00"]];

const accounts = {
  async prepare(app, w) {
    const add = (label, token) => app.post("/api/settings/forge", { label, host: "github", tokenType: "fine-grained", token });
    const work = await add("Work", "made-up-key-work"), shop = await add("Shop", "made-up-key-ends");
    await app.patch(`/api/projects/${w.site.id}`, { framework: "nextjs,react", repoUrl: ADDRESS, forgeCredentialId: work.id });
    await app.patch(`/api/projects/${w.shopApp.id}`, { repoUrl: "https://github.com/demo-shop/shop-app", forgeCredentialId: shop.id });
    const at = new Date().toISOString(), mac = w.computers.home;
    const commit = { hash: HEAD, short: HEAD.slice(0, 7), subject: "Show the opening hours", author: "Alex", date: at };
    await app.put(`/api/projects/${w.site.id}/git/snapshot`, {
      deviceId: mac.id, at,
      repos: [{ app: null, root: FOLDER, isRepo: true, branch: "main", upstream: "origin/main", trackedBranch: "main", upstreamHash: HEAD, comparisonKnown: true, remoteUrl: `${ADDRESS}.git`, account: "demo-work", statusKnown: true, changed: [], changedCount: 0, fetchedAt: at, lastCommit: commit, log: [commit] }],
    }, { token: mac.token });
  },
  shots: [
    {
      name: "add-account", open: "/settings?tab=git", size: [760, 1000],
      act: async (s) => { await s.click("Add account"); await s.type({ field: "Name" }, "Work"); await s.type({ field: "Token" }, "made-up-key-work"); },
      marks: [{ target: { field: "Name" }, number: 2, side: "right" }, { target: { field: "Token" }, number: 3, side: "right" }, { target: "Check and save", number: 4 }],
      crop: { of: [{ css: "h1" }, { css: "main form" }], by: 20 },
    },
    {
      name: "project-account", open: (w) => `/projects/${w.site.id}`, size: [1040, 640],
      act: async (s) => { await s.click("Edit"); await s.scroll({ field: "GitHub account" }, "center"); },
      marks: [{ target: { field: "Repository" }, number: 2, side: "right" }, { target: { field: "GitHub account" }, number: 3, side: "right" }, { target: "Save", number: 4 }],
      crop: { of: { window: true }, by: 0 },
    },
    {
      name: "account-renew", open: "/settings?tab=git", size: [760, 760],
      marks: [{ target: "Update access", number: 2 }],
      crop: { of: { css: "main .panel" }, by: 12 },
      rewrite: DATE,
    },
    {
      name: "account-status", open: "/settings?tab=git", size: [760, 760],
      marks: [{ target: "Check status", number: 4, side: "after" }],
      crop: { of: { css: "main .panel" }, by: 12 },
      rewrite: DATE,
    },
    { name: "account-warning", open: "/projects", size: [760, 700], crop: { of: [{ css: ".github-reminder .notice" }, { css: "h1" }, "New project"], by: 14 } },
    {
      name: "code-git", open: (w) => `/projects/${w.site.id}?tab=code&sub=git`, size: [780, 1200],
      act: async (s) => { await s.click("Check GitHub"); await s.until({ starts: "GitHub · main" }); },
      marks: [{ target: "Code", number: 2, side: "right" }, { target: "Git", number: 3, side: "after" }, { target: "Check GitHub", number: 4, side: "after" }],
      crop: { of: [{ css: "h1" }, "Overview", { css: "section[aria-label='Home Mac']" }], by: 14 },
    },
  ],
};
export default accounts;
