/* Files and documents: the Drive, Files, the Bin, Docs, sharing and the search. */
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

/** A small drawing as a PNG file. `parts`: [x, y, width, height, "rrggbb"], one above the other. */
function drawing(width, height, background, parts = []) {
  const rgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)), row = 1 + width * 3, data = Buffer.alloc(row * height);
  for (const [x, y, w, h, colour] of [[0, 0, width, height, background], ...parts]) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) data.set(rgb(colour), j * row + 1 + i * 3);
  }
  const chunk = (type, body) => {
    const named = Buffer.concat([Buffer.from(type), body]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(body.length); sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 2], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(data)), chunk("IEND", Buffer.alloc(0))]);
}
const awning = Array.from({ length: 8 }, (_, i) => [60 + i * 35, 70, 35, 34, i % 2 ? "f6f1e7" : "c2453d"]);
const shop = (sky, wall, window) => drawing(400, 260, sky, [[0, 220, 400, 40, "9a9a94"], [50, 40, 300, 180, wall], ...awning, [75, 120, 130, 70, window], [240, 118, 70, 102, "6b4a33"], [296, 168, 6, 6, "f2c14e"]]);
const SHOP_FRONT = shop("bfdcea", "e9d8b4", "5b7f95"), SHOP_AT_NIGHT = shop("27324a", "a79a80", "f6dc8a");
const CONTACT_FORM = drawing(400, 260, "ffffff", [[40, 34, 150, 16, "2b2b2b"], [40, 72, 320, 30, "ececea"], [40, 114, 320, 60, "ececea"], [40, 190, 90, 34, "2f6f4f"]]);
const LOGO = drawing(240, 240, "2f6f4f", [[60, 60, 120, 28, "f6f1e7"], [60, 106, 120, 28, "f6f1e7"], [60, 152, 74, 28, "f6f1e7"]]);
const BANNER = drawing(480, 200, "7d5ba6", [[40, 60, 220, 22, "ffffff"], [40, 100, 150, 14, "d9c9ec"], [320, 40, 120, 120, "f2c14e"]]);

/** The smallest PDF that opens: one empty page. */
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n";

/** Pages and their pictures, as `phd docs sync` sends them from a computer. */
async function addPages(app, computer, projectId, root, pages) {
  for (const [path, text] of Object.entries(pages)) {
    const bytes = Buffer.from(text);
    await app.put(`/api/projects/${projectId}/docs/sync`, { deviceId: computer.id, root, git: true, path, base: null, id: null, mtime: new Date().toISOString(), hash: createHash("sha256").update(bytes).digest("hex"), data: bytes.toString("base64") }, { token: computer.token });
  }
}

/** What a computer says after `phd docs sync`, when both copies are the same. */
async function reportSync(app, computer, projectId, root) {
  const address = `/api/projects/${projectId}/docs/sync`, now = new Date().toISOString(), { files, version, contextVersion } = await app.get(address);
  await app.post(address, { deviceId: computer.id, root, git: true, status: "Synced", branch: "main", commit: "4f2a9c1e", localAt: now, contextAt: now, contextVersion, version, count: files.length }, { token: computer.token });
}

/** Signs the made-up guest in with the made-up Google (outside.mjs). The browser gets this cookie beside the owner's. */
async function guestCookie(app) {
  const step = (address, cookie = "") => fetch(app.base + address, { redirect: "manual", headers: { cookie } });
  const start = await step("/api/auth/google/start?next=/shared"), state = new URL(start.headers.get("location")).searchParams.get("state");
  const back = await step(`/api/auth/google/callback?code=made-up&state=${state}`, start.headers.getSetCookie()[0].split(";")[0]);
  return back.headers.getSetCookie().find((c) => c.startsWith("phd_viewer=")).split(";")[0];
}

const PAGES = {
  "user documentation/README.md": "# About the website\n\nHere you can see what the shop sells, send a message and order.\n",
  "user documentation/send-a-message.md": `# Send a message

1. Open the page **Contact**.
2. Fill in the form and press **Send**.

You should see "Thank you for your message".

## When you get an answer

| You ask about | We answer |
|---|---|
| What we sell | On the same day |
| An order | Within one day |
| A refund | Within two days |
`,
  "user documentation/orders/01-first-order.md": "# Your first order\n\nChoose what you like and press **Order**.\n",
  "user documentation/orders/02-refund.md": "# Refund\n\nSend it back within 30 days, and you get your money back.\n",
  "user documentation/shop/01-opening-hours.md": "# Opening hours\n\nThe shop is open from Monday to Saturday.\n",
  "user documentation/shop/02-find-us.md": "# Find the shop\n\nIt is beside the station.\n",
  "dev documentation/README.md": "# How the website is built\n",
  "dev documentation/01-contact-form.md": "# The contact form\n",
};

/** What depends on the moment of a run, so that a picture is the same in the next one. */
const NOW = [["\\d+ min ago", "just now"], ["\\d+[/.]\\d+[/.]\\d{4}, \\d+:\\d\\d:\\d\\d( [AP]M)?", "27/12/2026, 10:15:00"]];

async function prepare(app, w) {
  const picture = (address, bytes) => app.post(address, bytes, { type: "image/png" });
  const paste = (name, bytes) => picture(`/api/uploads?source=paste&project=${w.site.id}&name=${encodeURIComponent(name)}`, bytes);
  const form = await paste("Contact form.png", CONTACT_FORM);
  await app.patch(`/api/cards/${w.cards.contact.id}`, { body: `The form should look like this:\n\n![The contact form](${form.url})\n` });
  await paste("Old banner.png", BANNER);
  await paste("Shop at night.png", SHOP_AT_NIGHT);
  await picture(`/api/projects/${w.site.id}/assets?folder=assets&name=logo.png`, LOGO);

  const put = (parent, name, bytes) => app.post(`/api/drive/upload?parent=${parent ?? ""}&name=${encodeURIComponent(name)}`, bytes);
  const folder = (name, parentId = null) => app.post("/api/drive/folder", { name, parentId });
  const designs = await folder("Designs"), handover = await folder("Website handover");
  await put(designs.id, "logo.png", LOGO);
  await put(handover.id, "Opening hours.md", "# Opening hours\n\nMonday to Saturday, from 9 to 18.\n");
  await put(handover.id, "Price list.pdf", PDF);
  await put(handover.id, "Shop front.png", SHOP_FRONT);
  await addPages(app, w.computers.home, w.site.id, "/Users/alex/Work/website", PAGES);
  await app.post(`/api/projects/${w.site.id}/memory`, { content: "Sunday stands first in the opening hours. Customers ask for it most." });
  // Last, because a computer is up to date only until something changes in the project.
  await reportSync(app, w.computers.home, w.site.id, "/Users/alex/Work/website");
  await reportSync(app, w.computers.office, w.site.id, "/Users/alex/Projects/website");
  await app.patch(`/api/devices/${w.computers.office.id}`, { offline: true });
  app.cookies.push(await guestCookie(app));
  return {
    // The same app under another name: the browser has no cookie for it, so nobody is signed in there.
    nobody: app.base.replace("localhost", "127.0.0.1"),
    // Shared by the last picture only. Before it, the window Share docs has one reader of the user pages.
    shareAll: () => app.post("/api/shares", { email: "reader@example.com", type: "docs", targetId: w.site.id, audience: "all", download: true }),
  };
}

const knowledge = (sub) => (w) => `/projects/${w.site.id}?tab=knowledge&sub=${sub}`, docs = knowledge("docs");
/** The user pages, with the folder Orders open and its page Refund shown. */
async function openRefund(s) {
  await s.click("For developers");
  await s.click("For users");
  await s.click({ text: "Orders" });
  await s.click("Refund");
}

const files = {
  prepare,
  shots: [
    {
      name: "drive-upload", open: "/drive", size: [740, 620], rewrite: NOW,
      act: async (s) => { await s.click("Open Website handover"); await s.rest(); },
      marks: [{ target: "Upload", number: 3, side: "below" }],
      crop: { of: [{ text: "All files" }, "Upload", "Delete Shop front.png"], by: 20 },
    },
    {
      name: "files-unused", open: "/files", size: [740, 620], rewrite: NOW,
      act: async (s) => { await s.click({ text: "Unused only" }); await s.click({ field: "Select Old banner.png" }); await s.rest(); },
      marks: [{ target: { text: "Unused only" }, number: 2 }, { target: { field: "Select Old banner.png" }, number: 3, side: "below" }, { target: "Delete 1 file", number: 4 }],
      crop: { of: [{ text: "All projects" }, "Clean up unused", { field: "Select Old banner.png" }], by: 34 },
    },
    {
      name: "upload-question", open: "/drive", size: [740, 700], rewrite: NOW,
      act: async (s) => {
        await s.click("Open Website handover");
        await s.run(`const t = new DataTransfer();
          t.items.add(new File(["# Opening hours"], "Opening hours.md", { type: "text/markdown" }));
          document.querySelector(".drive-workspace").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: t }));`);
        await s.until("Keep both");
      },
      marks: [{ target: { css: "[role=dialog] .overlay-footer" }, number: 4, gap: -6 }],
      crop: { of: { window: true }, by: 16 },
    },
    {
      name: "files-retention", open: "/settings?tab=files", size: [740, 560], rewrite: NOW,
      act: async (s) => {
        await s.until({ field: "Bin, days" });
        // As a person who replaces the number: typed words would stand behind the ones that are there.
        await s.run(`const i = document.querySelectorAll("main input")[1];
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "90");
          i.dispatchEvent(new Event("input", { bubbles: true }));
          // The line on the last clean-up is there only when one has run.
          [...document.querySelectorAll("main .meta, main .hint")].find((e) => e.textContent.startsWith("Last clean-up"))?.remove();`);
      },
      marks: [{ target: { css: ".field:nth-of-type(1) input" }, number: 2, side: "after" }, { target: { css: ".field:nth-of-type(2) input" }, number: 3, side: "after" }, { target: "Save", number: 4 }],
      crop: { of: ["Files", { css: ".tab-panel > *" }], by: 12 },
    },
    {
      name: "share-folder", open: "/drive", size: [740, 700], rewrite: NOW,
      act: async (s) => {
        await s.click("Open Website handover");
        await s.click("Share folder");
        await s.type({ field: "Google account email" }, "reader@example.com");
        await s.click("Grant view access");
        await s.until("Copy link");
      },
      marks: [{ target: "Grant view access", number: 4, side: "after" }, { target: "Copy link", number: 5 }],
      crop: { of: ["Grant view access", "Copy link", "Revoke", { text: "People with access" }], by: 13 },
    },
    {
      name: "docs-read", open: docs, size: [740, 800], rewrite: NOW,
      act: async (s) => { await openRefund(s); await s.scroll("For users"); },
      marks: [{ target: "For users", number: 2 }, { target: { css: "button[aria-expanded=true]" }, number: 3 }, { target: { css: "input[aria-label='Search pages']" }, number: 4 }],
      crop: { of: ["For users", "New page", { text: "Send a message" }], by: 36 },
    },
    {
      name: "share-docs", open: docs, size: [740, 780], rewrite: NOW,
      act: async (s) => {
        await openRefund(s);
        await s.click("Share docs");
        await s.type({ field: "Google account email" }, "reader@example.com");
        await s.click("Only this page · Refund");
        await s.click("User documentation");
        await s.click("Grant view access");
        await s.until("Copy link");
        // The field is empty again after step 4. Typed once more, the picture shows all four steps.
        await s.type({ field: "Google account email" }, "reader@example.com");
        await s.run("document.activeElement.blur(); document.querySelectorAll('.toast').forEach((e) => e.remove())");
      },
      marks: [{ target: { css: "[role=dialog] input[type=email]" }, number: 2, side: "right" }, { target: "User documentation", number: 3, side: "right" }, { target: "Grant view access", number: 4 }, { target: "Copy link", number: 5 }],
      crop: { of: { window: true }, by: 16 },
    },
    {
      name: "memory-entry", open: knowledge("memory"), size: [740, 720], rewrite: NOW,
      act: async (s) => { await s.type({ css: "main textarea" }, "Use the existing contact form. It already sends messages to the right inbox."); },
      marks: [{ target: "Memory", number: 1 }, { target: { css: "main textarea" }, number: 2, side: "right" }, { target: "Add to memory", number: 3 }],
      crop: { of: ["Memory", "Add to memory", { css: "main textarea" }, "Remove this entry"], by: 24 },
    },
    {
      name: "docs-full-screen", open: docs, size: [740, 520], rewrite: NOW,
      act: async (s) => { await s.click("For developers"); await s.click("For users"); await s.click("Send a message"); await s.click("Read in full screen"); },
      marks: [{ target: "Close", number: 2, side: "before" }],
    },
    {
      name: "docs-sync", open: docs, size: [740, 900], rewrite: NOW,
      crop: { of: { css: "section[aria-label='Project sync']" }, by: 12 },
    },
    {
      name: "search-box", open: "/", size: [1040, 720],
      act: async (s) => { await s.click({ text: "Search" }); await s.type({ css: "input[aria-label='Search the workspace']" }, "opening"); await s.until({ text: "Sessions" }); },
      marks: [{ target: { css: "input[aria-label='Search the workspace']" }, number: 2, side: "right" }, { target: { css: "[role=option]" }, number: 3, side: "right" }],
      crop: { of: { window: true }, by: 12 },
    },
    {
      name: "guest-sign-in", open: (w) => `${w.nobody}/shared`, size: [600, 300],
      marks: [{ target: "Sign in with Google", number: 2, side: "after" }],
      crop: { of: [{ text: "PhD Engineer" }, { css: ".panel" }], by: 12 },
    },
    // The last one of Docs: its unsaved words are there again when Docs opens the next time.
    {
      name: "docs-new-page", open: docs, size: [740, 800], rewrite: NOW,
      act: async (s) => {
        await s.click("For developers");
        await s.click("For users");
        await s.click("New page");
        await s.type({ field: "Title" }, "Change your order");
        await s.type({ css: "main textarea" }, "You can change an order until we send it.\n\n1. Open **My orders**.\n2. Choose the order and press **Change**.\n3. Press **Save**.\n\nYou should see \"Your order is changed\".");
        await s.scroll("Save page", "end");
        await s.run("scrollBy(0, 24)");
      },
      marks: [{ target: "For users", number: 1 }, { target: "New page", number: 2 }, { target: { css: "main .field input" }, number: 3, side: "right" }, { target: "Save page", number: 4 }],
      crop: { of: ["For users", "New page", "Save page"], by: 20 },
    },
    {
      name: "guest-docs", open: "/shared", size: [740, 760], rewrite: NOW,
      act: async (s, w) => {
        await s.open(`/shared?id=${(await w.shareAll()).id}`);
        await s.click("For developers");
        await s.click("For users");
        await s.click({ text: "Orders" });
        await s.click("Refund");
        await s.run("scrollTo(0, 0)");
      },
      marks: [{ target: "For users", number: 1 }, { target: { css: "button[aria-expanded=true]" }, number: 2 }, { target: "Refund", number: 3, side: "right" }, { target: { css: "input[aria-label='Search pages']" }, number: 4, side: "right" }, { target: "Read in full screen", number: 5, side: "before" }],
      crop: { of: [{ text: "PhD Engineer" }, "Sign out", { text: "Send a message" }], by: 32 },
    },
  ],
};
export default files;
