/* Skills: the pictures of the section "Skills: teach Claude a subject" and of the user page 04. */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const guide = (name, description, body) => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const PAGE_WRITING = ["page-writing", "How the shop writes its web pages. Use for any text that customers read."];
const CHECKOUT = ["checkout-rules", "What has to be right when a customer pays. Use for the basket and the checkout."];
const PHOTOS = ["photo-sizes", "The sizes of the pictures on the website. Use when a picture is added."];
/** The folder that the user page asks the reader to make. */
const NOTES = {
  "writing-style.txt": "Write short sentences.\nSay \"you\" to the reader.\nWrite the name of the shop in full the first time.\n",
  "examples/contact.md": "# Contact page\n\n- The address and the map come first.\n- Then the opening hours. Sunday says Closed.\n- The button says \"Write to us\".\n",
};

/** One version of a skill, sent as a browser or a computer sends it. The owner's is published at once, a computer's waits. */
async function addVersion(app, name, files, { note, token } = {}) {
  const list = Object.entries(files).map(([file, text]) => ({ path: file, data: new TextEncoder().encode(text), sha256: createHash("sha256").update(text).digest("hex") }));
  const { uploadId, missing } = await app.post("/api/skills/uploads", { name, note, files: list.map((f) => ({ path: f.path, size: f.data.length, sha256: f.sha256 })) }, { token });
  for (const { sha256 } of missing) await app.put(`/api/skills/uploads/${uploadId}/blobs/${sha256}`, list.find((f) => f.sha256 === sha256).data, { token, type: "application/octet-stream" });
  await app.post(`/api/skills/uploads/${uploadId}/commit`, undefined, { token });
}

/** The same folder on this computer, for the window that asks for one. It is gone when the pictures are taken. */
function notesFolder() {
  const dir = mkdtempSync(path.join(tmpdir(), "phd-pictures-")), root = path.join(dir, "Website notes");
  for (const [file, text] of Object.entries(NOTES)) { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); }
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  return root;
}

/** What is added while the pictures are taken is "just now" in one run and "1 min ago" in the next. */
const TIME = ["just now|\\d+ min ago", "2 min ago"];

const skills = {
  async prepare(app, w) {
    await addVersion(app, CHECKOUT[0], { "SKILL.md": guide(...CHECKOUT, "# Checkout rules\n\nShow the total before the customer pays.") });
    await addVersion(app, PAGE_WRITING[0], { "SKILL.md": guide(...PAGE_WRITING, "# Page writing\n\nWrite short sentences.") });
    await addVersion(app, PHOTOS[0], { "SKILL.md": guide(...PHOTOS, "# Photo sizes\n\nThe shop front is 1600 pixels wide.") });
    const fromClaude = { token: w.computers.home.token };
    return {
      folder: notesFolder(),
      requests: async () => {
        await addVersion(app, PAGE_WRITING[0], { "SKILL.md": guide(...PAGE_WRITING, "# Page writing\n\nWrite short sentences.\n\nWrite a price with its currency.") }, { ...fromClaude, note: "Say how a price is written" });
        await addVersion(app, PHOTOS[0], { "SKILL.md": guide(...PHOTOS, "# Photo sizes\n\nThe shop front is 1600 pixels wide. A product is 800.") }, { ...fromClaude, note: "Add the size of a product picture" });
      },
    };
  },
  shots: [
    {
      name: "skill-add", open: "/skills", size: [1040, 800],
      act: async (s, w) => { await s.click("Add skill"); await s.upload("input[webkitdirectory]", [w.folder]); await s.until({ field: "Skill name" }); },
      marks: [{ target: { field: "Skill name" }, number: 3, side: "right" }, { target: "Add skill", number: 4 }],
      crop: { of: { window: true }, by: 8 },
    },
    {
      name: "skills-auto-sync", open: "/skills", size: [1040, 800],
      act: async (s) => {
        await s.click({ css: "input[aria-label='Select checkout-rules']" }); await s.click("Enable auto-sync"); await s.wait(300);
        await s.open("/skills");
        for (const name of ["page-writing", "photo-sizes"]) await s.click({ css: `input[aria-label='Select ${name}']` });
      },
      marks: [{ target: { css: "input[aria-label='Select page-writing']" }, number: 2, side: "before" }, { target: "Enable auto-sync", number: 3, side: "right" }],
      crop: { of: [{ css: "h1" }, "Add skill", { css: ".list" }], by: 14 },
      rewrite: [TIME],
    },
    {
      name: "skill-publish", open: "/skills", size: [1040, 800],
      act: async (s, w) => { await w.requests(); await s.open("/skills"); await s.click("Update requests"); await s.until("Publish"); },
      marks: [{ target: "Update requests", number: 1, side: "right" }, { target: "Review", number: 2, side: "below" }, { target: "Publish", number: 3, side: "below" }],
      crop: { of: [{ css: "h1" }, "Add skill", { css: ".list" }], by: 14 },
      rewrite: [TIME],
    },
  ],
};
export default skills;
