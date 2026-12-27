#!/usr/bin/env node
/*
  Look at the screens: photograph pages of a RUNNING dashboard with a browser this machine
  already has, at the sizes docs/ui-spec.md §4b names, in light and dark.

      PHD_DB_BACKEND=memory npm run dev                      # one terminal (or `npm run start`)
      node scripts/seed-dev.mjs                              # believable data
      node scripts/screens.mjs --out /tmp/phd-screens        # the main pages, desktop + phone, light + dark
      node scripts/screens.mjs --pages /skills,/projects --sizes desktop --themes dark
      node scripts/screens.mjs --pages "/projects/ID?tab=board" --click "text=Add card"

  For each page it writes `<page>.<size>.<theme>.png` (the whole page, not only the first screen)
  and says what a picture cannot: errors the page's scripts threw, requests that failed, and
  whether the page scrolls sideways (§4b: nothing may, at phone width).

  >>> WHY this exists (20 Dec 2026): until that day no screen of this app had been looked at. The
  build machine could not download a browser, so pages were checked by types, lint and `next build`
  only, and "world class" was claimed blind. This needs NO download and NO package: it starts the
  Chrome, Chromium, Edge or Brave already installed, headless, and speaks the DevTools protocol to
  it over Node's own WebSocket (Node 22+).

  >>> RESTRICTION: the browser runs with a profile folder of its own, made in the temporary folder
  and removed at the end. It never opens the person's own profile: no cookies, history or
  extensions of theirs are read, and nothing is written there.
  >>> RESTRICTION: only http://127.0.0.1 and http://localhost are photographed. The profile has no
  sign-in, and a script that walks a deployed dashboard would be a way to hammer one by mistake.

  Not a test: it asserts nothing about how a page LOOKS. A person (or Claude, reading the
  pictures) does that. `--strict` exits 1 when a page threw an error or scrolls sideways.
*/
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** docs/ui-spec.md §4b: "Every screen is checked at …". */
export const SIZES = {
  phone: { width: 390, height: 844, mobile: true },
  tablet: { width: 820, height: 1180, mobile: true },
  "tablet-wide": { width: 1180, height: 820, mobile: true },
  desktop: { width: 1440, height: 900, mobile: false },
  large: { width: 2168, height: 1150, mobile: false },   // a full window on a 27-inch screen
};
export const THEMES = ["light", "dark"];
/** The pages of the navigation (ui-spec §4), and a Guide section with long titles on both sides of it.
    A project's own pages need its id: pass --pages. */
export const DEFAULT_PAGES = ["/", "/projects", "/boards", "/sessions", "/devices", "/skills", "/connect", "/drive", "/files", "/guide", "/guide?section=board", "/settings", "/bin"];

const BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge",
];

/**
 * The first Chromium-family browser on this machine, or null. `PHD_BROWSER` names one outright.
 * @param {Record<string, string | undefined>} [env]
 */
export function findBrowser(env = process.env) {
  if (env.PHD_BROWSER) return existsSync(env.PHD_BROWSER) ? env.PHD_BROWSER : null;
  for (const b of BROWSERS) {
    if (b.startsWith("/")) { if (existsSync(b)) return b; continue; }
    for (const dir of (env.PATH ?? "").split(path.delimiter)) if (dir && existsSync(path.join(dir, b))) return path.join(dir, b);
  }
  return null;
}

/** "/projects/abc?tab=board" → "projects-abc-tab-board"; "/" → "home". A file name on any disk. */
export function slugOf(page) {
  const s = page.replace(/^\/+/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  return s.slice(0, 80) || "home";
}

/** Only this machine's own address (see the header). */
export function isLocal(url) {
  try { const u = new URL(url); return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost"); }
  catch { return false; }
}

export function parseArgs(argv) {
  const o = { url: "http://127.0.0.1:4319", out: "", pages: DEFAULT_PAGES, sizes: ["desktop", "phone"], themes: THEMES, click: [], strict: false, wait: 700 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${a} needs a value`); return x; };
    if (a === "--url") o.url = v().replace(/\/+$/, "");
    else if (a === "--out") o.out = v();
    else if (a === "--pages") o.pages = v().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--sizes") o.sizes = v().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--themes") o.themes = v().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--click") o.click.push(v());
    else if (a === "--wait") o.wait = Number(v());
    else if (a === "--strict") o.strict = true;
    else throw new Error(`unknown option ${a}`);
  }
  for (const s of o.sizes) if (!(s in SIZES)) throw new Error(`--sizes takes ${Object.keys(SIZES).join(", ")}, not ${s}`);
  for (const t of o.themes) if (!THEMES.includes(t)) throw new Error(`--themes takes light, dark, not ${t}`);
  for (const p of o.pages) if (!p.startsWith("/")) throw new Error(`a page starts with "/", not ${p}`);
  if (!Number.isFinite(o.wait) || o.wait < 0 || o.wait > 30_000) throw new Error("--wait takes milliseconds, 0 to 30000");
  if (!isLocal(o.url)) throw new Error(`--url must be this machine's own address (http://127.0.0.1:PORT), not ${o.url}`);
  return o;
}

/* ── the DevTools protocol, over one WebSocket ───────────────────────────────────────────────── */

export class Page {
  constructor(ws) {
    this.ws = ws; this.next = 1; this.waiting = new Map(); this.listeners = new Map();
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id && this.waiting.has(m.id)) {
        const { resolve, reject } = this.waiting.get(m.id); this.waiting.delete(m.id);
        if (m.error) reject(new Error(`${m.error.message}`)); else resolve(m.result);
      } else if (m.method) for (const fn of this.listeners.get(m.method) ?? []) fn(m.params);
    });
  }
  send(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  on(method, fn) { this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn]); }
  once(method, ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), ms);
      this.on(method, (p) => { clearTimeout(t); resolve(p); });
    });
  }
  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openSocket(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", () => reject(new Error("could not reach the browser")), { once: true }); });
  return ws;
}

/** Start the browser headless on a profile of its own; answers with its DevTools port and a stop(). */
export async function startBrowser(binary) {
  const profile = mkdtempSync(path.join(os.tmpdir(), "phd-screens-profile-"));
  const child = spawn(binary, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking",
    "--hide-scrollbars", "--mute-audio", "about:blank",
  ], { stdio: "ignore" });
  const stop = async () => {
    child.kill();
    await new Promise((r) => { child.once("exit", r); setTimeout(r, 3000); });
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  // The browser writes the port it chose into its profile folder.
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  if (!existsSync(portFile)) { await stop(); throw new Error("the browser did not start (no DevTools port after 10 s)"); }
  const port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
  return { port, stop };
}

/*
  A click, by what a person would see: "text=Add card" (a button, link or tab with exactly that
  text) or a CSS selector. Answers false when nothing matched, and the caller says so.
*/
const clickScript = (target) => `(() => {
  const t = ${JSON.stringify(target)};
  const el = t.startsWith("text=")
    ? [...document.querySelectorAll("button, a, [role=tab], [role=menuitem], [role=option], summary")].find((e) => e.textContent.trim() === t.slice(5))
    : document.querySelector(t);
  if (!el) return false;
  el.scrollIntoView({ block: "center" });
  el.click();
  return true;
})()`;

async function shoot(port, o, page, sizeName, theme) {
  const size = SIZES[sizeName];
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = await openSocket(target.webSocketDebuggerUrl);
  const p = new Page(ws);
  const problems = [];
  try {
    await p.send("Page.enable"); await p.send("Runtime.enable"); await p.send("Log.enable"); await p.send("Network.enable");
    p.on("Runtime.exceptionThrown", (e) => problems.push(`script error: ${(e.exceptionDetails.exception?.description ?? e.exceptionDetails.text).split("\n")[0]}`));
    p.on("Log.entryAdded", (e) => { if (e.entry.level === "error") problems.push(`${e.entry.source} error: ${e.entry.text}${e.entry.url ? ` (${e.entry.url})` : ""}`); });
    p.on("Runtime.consoleAPICalled", (e) => { if (e.type === "error") problems.push(`console.error: ${e.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`); });
    await p.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
    if (size.mobile) await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await p.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    const loaded = p.once("Page.loadEventFired", 30_000);
    const nav = await p.send("Page.navigate", { url: o.url + page });
    if (nav.errorText) throw new Error(nav.errorText);
    if (!(await loaded)) problems.push("the page had not finished loading after 30 s");
    await sleep(o.wait);
    for (const c of o.click) {
      if (!(await p.evaluate(clickScript(c)))) problems.push(`nothing to click for ${c}`);
      await sleep(Math.max(300, o.wait / 2));
    }
    const m = await p.evaluate(`({ w: document.documentElement.scrollWidth, h: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0), title: document.title, theme: document.documentElement.dataset.theme || "" })`);
    // Against the size asked for, not window.innerWidth: on a phone that grows with a page that is too wide.
    if (m.w > size.width + 1) problems.push(`scrolls sideways: the page is ${m.w}px wide in a ${size.width}px window`);
    if (m.theme && m.theme !== theme) problems.push(`asked for the ${theme} theme, the page shows ${m.theme}`);
    const height = Math.min(Math.max(m.h, size.height), 12_000);
    const shot = await p.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.width, height, scale: 1 } });
    const file = path.join(o.out, `${slugOf(page)}.${sizeName}.${theme}.png`);
    writeFileSync(file, Buffer.from(shot.data, "base64"));
    return { file, title: m.title, height, problems: [...new Set(problems)] };
  } finally {
    ws.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
  }
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const binary = findBrowser();
  if (!binary) throw new Error("no Chrome, Chromium, Edge or Brave was found on this machine. Name one: PHD_BROWSER=/path/to/it");
  if (typeof WebSocket !== "function") throw new Error("this needs Node 22 or newer (its built-in WebSocket)");
  o.out = o.out ? path.resolve(o.out) : mkdtempSync(path.join(os.tmpdir(), "phd-screens-"));
  mkdirSync(o.out, { recursive: true });
  const up = await fetch(o.url + "/api/health").then((r) => r.ok, () => false);
  if (!up) throw new Error(`no dashboard answers at ${o.url}. Start one first: PHD_DB_BACKEND=memory npm run dev`);

  const browser = await startBrowser(binary);
  let bad = 0;
  try {
    for (const page of o.pages) for (const size of o.sizes) for (const theme of o.themes) {
      const r = await shoot(browser.port, o, page, size, theme).catch((e) => ({ file: null, title: "", height: 0, problems: [`could not be photographed: ${e.message}`] }));
      console.log(`${r.file ? path.basename(r.file) : `${slugOf(page)}.${size}.${theme}`}  ${r.title ? `"${r.title}"` : ""}${r.height ? `  ${r.height}px tall` : ""}`);
      for (const problem of r.problems) { bad++; console.log(`   ! ${problem}`); }
    }
  } finally {
    await browser.stop();
  }
  console.log(`\nPictures are in ${o.out}${bad ? `  (${bad} thing${bad === 1 ? "" : "s"} to look at, marked "!")` : ""}`);
  if (o.strict && bad) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
