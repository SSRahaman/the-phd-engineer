/* Where the data is kept: the Bin, the backup and the setup of a Mac that loads one. */
import { readFileSync } from "node:fs";
import path from "node:path";

const WIZARD = path.resolve(import.meta.dirname, "../../../deploy/macmini/wizard");

/**
 * The first page of the setup of a Mac, put together as deploy/macmini/wizard/server.mjs does it.
 * >>> RESTRICTION: a made-up Mac answers. The real setup reads the disks, the settings and the address of this computer.
 */
function macSetup() {
  const read = (name) => readFileSync(path.join(WIZARD, name), "utf8");
  const mac = JSON.stringify({ disks: [], tailscale: "", sshKeys: false, remoteLogin: "off", screenSharing: "off", previous: {}, running: false });
  return read("page.html").replace("/*@@CSS@@*/", () => read("page.css"))
    .replace("/*@@JS@@*/", () => `const real = window.fetch; window.fetch = async (address, o) => (String(address).startsWith("/api/") ? new Response(${JSON.stringify(mac)}) : real(address, o));\n${read("page.js")}`)
    .replaceAll("@@NONCE@@", "made-up");
}

async function prepare(app, w) {
  // The second list takes the place of the first one, which goes to the Bin.
  for (const list of ["The old prices", "The new prices"]) await app.post("/api/drive/upload?parent=&name=Price%20list.pdf", list);
  await app.remove(`/api/cards/${w.cards.home.id}`);
}

const data = {
  prepare,
  shots: [
    {
      name: "bin-restore", open: "/bin", size: [740, 480], rewrite: [["\\d+ min ago", "just now"]],
      marks: [{ target: "Restore", number: 2, side: "above" }],
      crop: { of: [{ css: "h1" }, "Empty bin", { control: "Delete forever", nth: 1 }], by: 24 },
    },
    {
      name: "backup-download", open: "/settings?tab=backup", size: [740, 900],
      act: async (s) => { await s.scroll("Copy command", "end"); },
      marks: [{ target: "Download backup", number: 2 }, { target: "Copy command", number: 4 }],
      crop: { of: [{ text: "The whole list" }, "Download backup", "Copy command"], by: 18 },
    },
    {
      name: "credentials-file", open: "/settings?tab=backup", size: [740, 1000],
      act: async (s) => {
        await s.type({ field: "Passphrase" }, "seven green boats at noon");
        await s.type({ field: "Passphrase again" }, "seven green boats at noon");
        await s.run("document.activeElement.blur()");
        await s.scroll("Download credentials file", "center");
      },
      marks: [{ target: { field: "Passphrase" }, number: 3, side: "after" }, { target: { field: "Passphrase again" }, number: 3, side: "after" }, { target: "Download credentials file", number: 4 }],
      crop: { of: [{ text: "Credentials file" }, { text: "With it, a restored dashboard works at once. Without it, people set new passwords and you add the git accounts again." }, "Download credentials file"], by: 18 },
    },
    { name: "backup-check", terminal: "backup-check", folder: "the-phd-engineer-project-dashboard" },
    { name: "mac-restore", terminal: "mac-restore", folder: "~" },
    {
      name: "mac-setup-backup", open: "/login", size: [740, 900],
      act: async (s) => {
        await s.html(macSetup());
        await s.click({ text: "With a backup that I downloaded" });
        await s.type({ css: "#restore_from" }, "phd-backup-2026-12-27.tar.gz");
        await s.type({ css: "#restore_credentials" }, "phd-credentials-2026-12-27.txt");
        await s.type({ css: "#restore_passphrase" }, "a made-up passphrase");
        await s.run("document.activeElement.blur(); document.body.style.padding = '0 16px'");
      },
      marks: [{ target: { css: "label:has(input[value=backup])" }, number: 3, side: "right" }, ...["#restore_from", "#restore_credentials", "#restore_passphrase"].map((css) => ({ target: { css }, number: 4, side: "right" }))],
      crop: { of: [{ css: "#h-start" }, { css: "label:has(input[value=backup])" }, { starts: "You chose it when" }], by: 14 },
    },
  ],
};
export default data;
