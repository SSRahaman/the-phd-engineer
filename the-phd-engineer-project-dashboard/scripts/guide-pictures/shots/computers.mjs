/* Computers: the pages Connect and Devices, the approval of a computer, and what `phd` says in Terminal. */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { AGENT } from "../workspace.mjs";

const DASHBOARD = path.resolve(import.meta.dirname, "../../..");

/** A row of Devices, found by the button that names the computer. */
const row = (name) => `li:has([aria-label="Rename ${name}"])`;
const SEEN = ["Seen \\d+ min ago", "Seen just now"];

/** The board of the made-up website after somebody typed, while the server has a newer version. The page asks for it when the connection is back. */
const NEW_VERSION = `
  window.EventSource = class extends EventTarget {
    static CLOSED = 2; readyState = 1;
    constructor() { super(); setTimeout(() => { this.onopen?.(); this.dispatchEvent(new MessageEvent("release", { data: "0123456789abcdef0123" })); this.readyState = 2; this.onerror?.(); }); }
    close() {}
  };
  window.dispatchEvent(new Event("online"));`;

const computers = {
  async prepare(app) {
    // Connect offers the download, and Devices the update, only when `phd` is packed with the dashboard. That file is not in Git.
    execFileSync(process.execPath, ["deploy/pack-agent.mjs"], { cwd: DASHBOARD, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, npm_config_update_notifier: "false" } });
    // A computer asks to be let in, as `phd login` does it. Nobody has approved it yet.
    const asked = await app.post("/api/oauth/device/code", { client_name: "phd on home-mac.local", scope: "read write" });
    return { code: asked.user_code };
  },
  shots: [
    {
      name: "connect-commands", open: "/connect", size: [740, 1500],
      // The pass in the first command lets anybody download for 15 minutes, and it is another one each time.
      rewrite: [["X-PhD-Download: [\\w.-]+", "X-PhD-Download: PRIVATE"]],
      marks: [1, 2, 3, 4].map((number) => ({ target: { css: "#agent > .stack-sm .command button", nth: number - 1 }, number })),
      crop: { of: [0, 3].map((nth) => ({ css: "#agent > .stack-sm", nth })), by: 12 },
    },
    {
      name: "approve-device", open: (w) => `/activate?code=${w.code}`, size: [740, 700],
      act: (s) => s.type({ field: "Device name (optional)" }, "Home Mac"),
      rewrite: [["\\b[A-Z0-9]{4}-[A-Z0-9]{4}\\b", "DDQJ-VCRF"], ["127\\.0\\.0\\.1", "203.0.113.7"]],
      marks: [{ target: "Approve", number: 3, side: "right" }],
      crop: { of: [{ css: "main h1" }, { css: "main .panel" }], by: 16 },
    },
    { name: "link-folder", terminal: "link-folder" },
    { name: "doctor-good", terminal: "doctor-good" },
    { name: "doctor-fix", terminal: "doctor-fix" },
    { name: "sync-once", terminal: "sync-once" },
    { name: "docs-not-sent", terminal: "docs-not-sent" },
    {
      name: "devices-update", open: "/devices", size: [560, 760], rewrite: [SEEN],
      marks: [{ target: `Update to ${AGENT} in Connect`, number: 1, side: "after" }],
      crop: { of: [{ css: "main h1" }, { css: "main ul.list" }], by: 16 },
    },
    {
      name: "dashboard-update", open: (w) => `/projects/${w.site.id}?tab=board`, size: [640, 560],
      act: async (s) => { await s.type({ field: "Search cards" }, "contact"); await s.run(NEW_VERSION); await s.until("Reload dashboard"); },
      marks: [{ target: "Reload dashboard" }],
      crop: { of: [{ css: ".notice-action" }, { field: "Search cards" }], by: 12 },
    },
    {
      name: "device-remove", open: "/devices", size: [560, 760], rewrite: [SEEN],
      act: async (s) => { await s.click("Remove Home Mac"); await s.until("Remove device"); },
      marks: [{ target: "Remove Office Mac", number: 1 }, { target: "Remove device", number: 2 }],
      crop: { of: [{ css: "main h1" }, { css: "main ul.list" }], by: 16 },
    },
    // Last, because Home Mac stays offline after it.
    {
      name: "device-offline", open: "/devices", size: [560, 760], rewrite: [SEEN],
      act: async (s) => { await s.click({ css: `${row("Home Mac")} button[title^="Pause"]` }); await s.until("Resume device"); },
      marks: [{ target: "Mark offline", number: 1 }, { target: "Resume device", number: 2 }],
      crop: { of: [{ css: "main h1" }, { css: "main ul.list" }], by: 16 },
    },
  ],
};
export default computers;
