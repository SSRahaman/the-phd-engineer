/*
  The app that is photographed: the production build of this folder, with data in memory and a made-up owner.

  >>> RESTRICTION: it never runs `phd`. That would report this computer's own name and folders, and the pictures are public.
  A made-up computer is a token and a few calls (workspace.mjs).
*/
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { sleep } from "../screens.mjs";

const DASHBOARD = path.resolve(import.meta.dirname, "..", "..");

const freePort = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/** What ends each app that still runs. The groups of pictures run at once, and Node warns about more than ten listeners, so one ends them all (#card1721). */
const running = new Set();
process.once("exit", () => { for (const stop of running) stop(); });

/** `claimed: false` leaves it without an owner, as on its first day. `env` changes a setting for some pictures. */
export async function startApp({ claimed = true, env = {} } = {}) {
  if (!existsSync(path.join(DASHBOARD, ".next", "BUILD_ID"))) throw new Error("There is no build to photograph. Make one first: PHD_MODE=local npx next build");
  const port = await freePort(), base = `http://localhost:${port}`;
  // >>> RESTRICTION: files need a folder even when the data is in memory. The default is `data` in this checkout, and the pictures would
  // show whatever somebody once pasted there.
  const data = mkdtempSync(path.join(tmpdir(), "phd-pictures-data-"));
  const child = spawn(process.execPath, ["--import", path.join(import.meta.dirname, "outside.mjs"), "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: DASHBOARD, stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "production", PORT: String(port), HOSTNAME: "127.0.0.1",
      // Nothing of the person's own settings gets in: no cloud project, no keys, no address of a real dashboard.
      PHD_MODE: "local", PHD_AUTH: "required", PHD_DB_BACKEND: "memory", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: data, PHD_MACHINE_VIEW: "0", PHD_SECRET: "made-up-secret-for-pictures", K_REVISION: "made-up-00001-abc",
      // Without Google sign-in nothing can be shared with a guest. outside.mjs answers in place of Google.
      GOOGLE_OAUTH_CLIENT_ID: "made-up", GOOGLE_OAUTH_CLIENT_SECRET: "made-up",
      // The sign-in page has a button for each way in.
      GITHUB_OAUTH_CLIENT_ID: "made-up", GITHUB_OAUTH_CLIENT_SECRET: "made-up",
      ...env,
    },
  });
  let said = "";
  for (const out of [child.stdout, child.stderr]) out.on("data", (d) => { said = (said + d).slice(-2000); });
  const stop = () => { running.delete(stop); child.kill(); rmSync(data, { recursive: true, force: true }); };
  running.add(stop);
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`The app ended: ${said}`);
    if (await fetch(`${base}/login`).then((r) => r.ok, () => false)) break;
    await sleep(150);
  }

  if (!claimed) return { base, stop };

  const headers = { origin: base, "sec-fetch-site": "same-origin", "content-type": "application/json" };
  const setup = await fetch(`${base}/api/auth/setup`, { method: "POST", headers, body: JSON.stringify({ name: "Sample owner", email: "owner@example.com", password: "a long made-up password 42" }) });
  if (!setup.ok) throw new Error(`The made-up owner could not sign in: ${await setup.text()}`);
  const cookies = setup.headers.getSetCookie().map((c) => c.split(";")[0]);
  headers.cookie = cookies.join("; ");

  /** One call as the owner, or as a made-up computer when `token` is given. A refused call ends the run: the picture would show something else. */
  const call = async (method, address, body, { token, type } = {}) => {
    const own = token ? { authorization: `Bearer ${token}`, "content-type": "application/json" } : headers;
    const raw = body instanceof Uint8Array || typeof body === "string";
    const res = await fetch(base + address, { method, headers: type ? { ...own, "content-type": type } : own, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${address} answered ${res.status}: ${text.slice(0, 300)}`);
    try { return JSON.parse(text); } catch { return text; }
  };
  return {
    base, cookies, stop,
    get: (address, o) => call("GET", address, undefined, o),
    post: (address, body, o) => call("POST", address, body, o),
    put: (address, body, o) => call("PUT", address, body, o),
    patch: (address, body, o) => call("PATCH", address, body, o),
    remove: (address, o) => call("DELETE", address, undefined, o),
  };
}
