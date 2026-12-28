/* People: the first sign-in, invitations, guests, browsers, and the checks of a new dashboard. */
import { startApp } from "../app.mjs";
import { guestCookie } from "../workspace.mjs";

const PASSWORD = "a long made-up password 42", GUEST = "reader@example.com";
/** The time and the place of a sign-in are other ones each time. The address is one that is kept for examples. */
const SIGNED_IN = [["\\d+ min ago", "just now"], ["127\\.0\\.0\\.1", "203.0.113.7"]];

/** A dashboard as the deploy leaves it: online, checked, and nobody has signed in yet. Its data is in a file of the temporary folder. */
const NEW_DASHBOARD = {
  PHD_MODE: "hosted", PHD_DISK_DURABLE: "1", PHD_DB_BACKEND: "sqlite", PHD_SETUP_CODE: "made-up-setup-code", PHD_CRON_SECRET: "made-up",
  GOOGLE_OAUTH_CLIENT_ID: "", GOOGLE_OAUTH_CLIENT_SECRET: "", GITHUB_OAUTH_CLIENT_ID: "", GITHUB_OAUTH_CLIENT_SECRET: "",
};
async function fillSetup(s) {
  for (const [field, text] of [["Setup code", "made-up-setup-code"], ["Name", "Sample owner"], ["Email", "owner@example.com"], ["Password", PASSWORD]]) await s.type({ field }, text);
}

const people = {
  async prepare(app, w) {
    // The same browser shows both dashboards. Cookies do not look at the port, so the new one gets the other name of this computer.
    const fresh = await startApp({ claimed: false, env: NEW_DASHBOARD }), stop = app.stop;
    app.stop = () => { stop(); fresh.stop(); };

    const { link } = await app.post("/api/access/invites", { email: "colleague@example.com", role: "member" });
    await app.post("/api/auth/join", { code: new URL(link).searchParams.get("invite"), name: "Sample colleague", password: PASSWORD });
    const phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    const json = { origin: app.base, "sec-fetch-site": "same-origin", "content-type": "application/json" };
    const signIn = (email, headers) => fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify({ email, password: PASSWORD }) });
    await signIn("owner@example.com", { "user-agent": phone });
    // A card on which the colleague, Claude and the owner have each done something. It stays an open one, so the numbers in the last picture stay too.
    const cookie = (await signIn("colleague@example.com")).headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), card = `/api/cards/${w.cards.link.id}`;
    const theirs = await fetch(`${app.base}${card}/feedback`, { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ note: "The link to the map opens an empty page." }) });
    if (!theirs.ok) throw new Error(`The colleague could not write on the card: ${await theirs.text()}`);
    await app.patch(card, { toColumnId: w.lanes.Testing, note: "Both links open the right page now." }, { token: w.computers.home.token });
    await app.post(`${card}/feedback`, { note: "Please try the link at the end of the page too." });

    const folder = await app.post("/api/drive/folder", { name: "Website handover", parentId: null });
    for (const [type, targetId] of [["folder", folder.id], ["project", w.site.id]]) await app.post("/api/shares", { type, targetId, email: GUEST });
    app.cookies.push(await guestCookie(app));
    return { fresh: fresh.base.replace("localhost", "127.0.0.1") };
  },
  shots: [
    {
      name: "first-sign-in", open: (w) => `${w.fresh}/setup`, size: [740, 760], act: fillSetup,
      marks: [{ target: { field: "Setup code" }, number: 2, side: "right" }, { target: "Create owner account", number: 3, side: "right" }],
      crop: { of: [{ text: "PhD Engineer" }, { css: ".panel" }], by: 20 },
    },
    {
      name: "cloud-checks", open: (w) => `${w.fresh}/setup`, size: [640, 1500], rewrite: [["in \\d+ ms", "in 4 ms"]],
      act: async (s, w) => { await fillSetup(s); await s.click("Create owner account"); await s.until("New project"); await s.open(`${w.fresh}/settings?tab=cloud`); await s.until({ text: "Checks" }); },
      marks: [{ target: "Cloud" }],
      crop: { of: [{ css: "main h1" }, { css: "main [role=tablist]" }, { text: "Needs attention" }], by: 16 },
    },
    {
      name: "invite-person", open: "/access?tab=people", size: [740, 620],
      act: async (s) => { await s.click("Invite person"); await s.type({ field: "Email" }, "sam@example.com"); },
      marks: [{ target: { field: "Email" }, number: 2, side: "right" }, { target: "Create invitation", number: 3, side: "right" }],
      crop: { of: { window: true }, by: 20 },
    },
    {
      name: "change-name", open: "/", size: [1040, 560],
      act: async (s) => { await s.click({ css: ".user-btn" }); await s.until("Change name"); },
      marks: [{ target: { css: ".user-btn" }, number: 1, side: "right" }, { target: "Change name", number: 2, side: "right" }],
      crop: { of: [{ css: ".sidenav-bottom" }, { css: ".sidenav-foot" }, { css: "[role=menu]" }], by: 16 },
    },
    {
      name: "access-people", open: "/access?tab=people", size: [560, 620], rewrite: SIGNED_IN,
      marks: [{ target: { control: "Sign-ins", nth: 1 } }, { target: "Turn off" }, { target: { control: "Remove", nth: 1 } }],
      crop: { of: [{ css: "main h1" }, { css: "main [role=tablist]" }, { css: "main ul.list" }], by: 16 },
    },
    {
      name: "who-did-it", open: (w) => `/projects/${w.site.id}?tab=board&card=${w.cards.link.id}`, size: [1040, 720],
      act: async (s) => { await s.scroll({ text: "History" }); },
      marks: [{ target: { css: ".history > li:nth-child(1) .meta" } }, { target: { css: ".history > li:nth-child(2) .meta" } }, { target: { css: ".history > li:nth-child(3) .meta" } }],
      crop: { of: [{ text: "History" }, { css: ".history" }], by: 16 },
    },
    {
      name: "guest-links", open: "/access?tab=guest", size: [640, 620], rewrite: SIGNED_IN, marks: [{ target: "Revoke", number: 2, side: "right" }],
      crop: { of: [{ css: "main h1" }, { css: "main [role=tablist]" }, { control: "Revoke", nth: 1 }], by: 16 },
    },
    {
      name: "guest-portal", open: "/shared", size: [600, 214],
      // The app lists what is shared in the order of its random ids, so it is another order each time.
      act: (s) => s.run(`const links = [...document.querySelectorAll("main a")].filter((a) => a.innerText.includes(" · ")), rows = links.map((a) => a.closest("li") ?? a).sort((a, b) => a.innerText < b.innerText ? -1 : 1); for (const r of rows) r.parentElement.append(r);`),
      marks: [{ target: { starts: "My website" }, number: 3, side: "right" }, { target: "Sign out", number: 4 }],
    },
    {
      name: "share-project", open: (w) => `/projects/${w.shopApp.id}`, size: [740, 700],
      act: async (s) => { await s.click("Share project"); await s.type({ field: "Google account email" }, GUEST); },
      marks: [{ target: { field: "Google account email" }, number: 3, side: "right" }, { target: "Grant view access", number: 4, side: "right" }],
      crop: { of: { window: true }, by: 20 },
    },
    {
      // This browser signed in with a call of its own, and the app does not know that one by name.
      name: "browser-sessions", open: "/access?tab=sessions", size: [560, 620], rewrite: [...SIGNED_IN, ["^Browser$", "Chrome on macOS"]],
      marks: [{ target: "Sign out everywhere else", number: 2 }],
      crop: { of: [{ css: "main h1" }, { css: "main [role=tablist]" }, { css: "main ul.list" }], by: 16 },
    },
    // Last, because nobody is signed in after it.
    {
      name: "sign-in-ended", open: (w) => `/projects/${w.site.id}?tab=board`, size: [640, 560],
      act: async (s) => {
        await s.run(`await fetch("/api/auth/logout", { method: "POST" }); window.dispatchEvent(new Event("online"));`);
        await s.until("Sign in again");
      },
      marks: [{ target: "Sign in again" }],
      crop: { of: [{ css: ".notice" }, { field: "Search cards" }], by: 12 },
    },
  ],
};
export default people;
