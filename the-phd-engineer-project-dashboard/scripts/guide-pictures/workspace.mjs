/*
  The made-up workspace of all pictures: a shop's website, an app and a handbook, two computers, some conversations.

  >>> RULE: made-up names only, and the same ones everywhere: the owner is "Sample owner", the computers are "Home Mac" and "Office Mac",
  the person on them is "alex", the GitHub accounts are "demo-work" and "demo-shop", addresses end with example.com.
*/
import { readFileSync } from "node:fs";
import path from "node:path";

/** The version that is packed with this dashboard, so a made-up computer is up to date. */
export const AGENT = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../../the-phd-engineer/package.json"), "utf8")).version;

export async function lanesOf(app, projectId) {
  const board = (await app.get("/api/boards")).find((b) => b.projectId === projectId);
  const { columns } = await app.get(`/api/boards/${board.id}`);
  return Object.fromEntries(columns.map((c) => [c.title, c.id]));
}

/** A made-up computer: signed in with a key of its own, and linked to folders. → `{ id, token }` */
export async function addComputer(app, name, { version = AGENT, folders = {}, backgroundSync } = {}) {
  const token = (await app.post("/api/access/tokens", { name, scope: "write" })).secret;
  const id = `dev_${Buffer.from(name).toString("hex").padEnd(24, "0").slice(0, 24)}`;
  await app.post("/api/devices", { id, name, hostname: `${name.toLowerCase().replaceAll(" ", "-")}.local`, platform: "darwin", agentVersion: version, ...(backgroundSync === undefined ? {} : { backgroundSync }) }, { token });
  if (Object.keys(folders).length) await app.patch(`/api/devices/${id}`, { paths: folders });
  return { id, token };
}

/** One conversation with Claude Code, as a computer sends it. `turns`: `["user" | "claude", words]`. */
export async function addSession(app, computer, projectId, folder, sessionId, turns) {
  const at = Date.now() - turns.length * 60_000;
  const chunk = turns.map(([who, words], i) => `${JSON.stringify({
    timestamp: new Date(at + i * 60_000).toISOString(), sessionId, cwd: folder, uuid: `${sessionId}-${i}`,
    ...(who === "user" ? { type: "user", message: { role: "user", content: words } } : { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: words }] } }),
  })}\n`).join("");
  await app.post("/api/claude/sync", { deviceId: computer.id, sessionId, projectId, offset: 0, chunk }, { token: computer.token });
}

/** Signs the made-up guest in with the made-up Google (outside.mjs). The browser gets this cookie beside the owner's. */
export async function guestCookie(app) {
  const step = (address, cookie = "") => fetch(app.base + address, { redirect: "manual", headers: { cookie } });
  const start = await step("/api/auth/google/start?next=/shared"), state = new URL(start.headers.get("location")).searchParams.get("state");
  const back = await step(`/api/auth/google/callback?code=made-up&state=${state}`, start.headers.getSetCookie()[0].split(";")[0]);
  return back.headers.getSetCookie().find((c) => c.startsWith("phd_viewer=")).split(";")[0];
}

export async function fillWorkspace(app) {
  const site = await app.post("/api/projects", { name: "My website", framework: "nextjs,react", description: "A small website for a shop." });
  const shopApp = await app.post("/api/projects", { name: "Shop app", framework: "react-native", description: "The app that customers have on their phone." });
  const handbook = await app.post("/api/projects", { name: "Team handbook", framework: "other", description: "How we work." });
  const lanes = await lanesOf(app, site.id);
  const card = (lane, title, kind, body) => app.post("/api/cards", { columnId: lanes[lane], title, kind, ...(body ? { body } : {}) });
  const cards = {
    home: await card("To do", "Update the home page", "task", "Show the new pictures of the shop.\n\nIt is right when the first picture is the shop front."),
    contact: await card("To do", "Add a Contact button", "task"),
    link: await card("Working on it", "Fix the broken link", "bug"),
    hours: await card("UAT", "Show the opening hours", "task", "The page **Contact** shows when the shop is open.\n\nIt is right when Sunday says Closed."),
    name: await card("Done", "Choose a site name", "task"),
  };
  const computers = {
    home: await addComputer(app, "Home Mac", { folders: { [site.id]: "/Users/alex/Work/website" }, backgroundSync: true }),
    office: await addComputer(app, "Office Mac", { version: "0.3.6", folders: { [site.id]: "/Users/alex/Projects/website" } }),
  };
  await addSession(app, computers.home, site.id, "/Users/alex/Work/website", "0a1b2c3d-1111-4222-8333-444455556666", [
    ["user", "Show the opening hours on the Contact page."],
    ["claude", "I read the rules and the card. The page Contact now has a table with the opening hours, and Sunday says Closed. The card is in UAT."],
  ]);
  await addSession(app, computers.office, site.id, "/Users/alex/Projects/website", "0a1b2c3d-2222-4222-8333-444455556666", [
    ["user", "Find out why the link to the map is broken."],
    ["claude", "The address of the map changed. I put the new one in and tried it on a phone."],
  ]);
  return { site, shopApp, handbook, lanes, cards, computers };
}
