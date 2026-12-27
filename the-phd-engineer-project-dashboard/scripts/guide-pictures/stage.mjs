/*
  One browser window, driven by what a person sees: "choose Add card", "type into Name". And the numbers that stand beside the
  buttons in a picture.

  A target is
    "Add card"             a button, link, tab, menu item or option with exactly these words
    { field: "Name" }      the box below this label
    { text: "Every day" }  the smallest part of the page with exactly these words
    { starts: "Reported" } the same, for words that begin so
    { window: true }       the open window (a dialog) itself
    { css: "nav a" }       anything else
  In an open window (a dialog) only the window is searched. `in` limits a target to another one, `nth` counts from 0.
*/
import { openSocket, Page, sleep } from "../screens.mjs";

const IN_PAGE = `window.stage = (() => {
  const shown = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.opacity !== "0"; };
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const words = (e) => { const n = e.querySelector(":scope > .count"); return clean(n ? e.innerText.slice(0, e.innerText.lastIndexOf(n.innerText)) : e.innerText); };
  const names = (e) => [words(e), clean(e.getAttribute("aria-label")), clean(e.getAttribute("title"))];
  const open = () => [...document.querySelectorAll("[role=dialog]")].filter(shown).at(-1) ?? document.body;
  const CONTROLS = "button, a, [role=tab], [role=menuitem], [role=option], [role=switch], [role=checkbox], [role=radio], summary";
  function find(target) {
    const t = typeof target === "string" ? { control: target } : target;
    const root = t.in ? find(t.in) : t.anywhere ? document.body : open();
    if (!root || t.window) return root;
    let hits;
    if (t.css) hits = [...root.querySelectorAll(t.css)].filter(shown);
    else if (t.field) {
      const label = [...root.querySelectorAll("label, .label")].filter(shown).find((e) => clean(e.innerText) === t.field);
      const box = label?.closest(".field") ?? label?.parentElement;
      hits = box ? [...box.querySelectorAll("input, textarea, [contenteditable=true], button")].filter(shown).slice(0, 1) : [];
      if (!hits.length) hits = [...root.querySelectorAll("input, textarea, [contenteditable=true]")].filter((e) => shown(e) && [e.placeholder, e.getAttribute("aria-label")].map(clean).includes(t.field));
    } else if (t.control) hits = [...root.querySelectorAll(CONTROLS)].filter((e) => shown(e) && names(e).includes(t.control));
    else {
      const is = t.text ? (s) => s === t.text : (s) => s.startsWith(t.starts);
      hits = [...root.querySelectorAll("*")].filter((e) => shown(e) && is(clean(e.innerText)) && ![...e.children].some((c) => shown(c) && is(clean(c.innerText))));
    }
    return hits[t.nth ?? 0] ?? null;
  }
  const need = (t) => { const e = find(t); if (!e) throw new Error("Not on the page: " + JSON.stringify(t)); return e; };
  const box = (t) => { const r = need(t).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };

  /* A ring around what is meant, and its number at the corner, or a word for a part of the screen. Drawn above everything, so a window or a menu cannot cover it. */
  function mark(marks) {
    document.getElementById("stage-marks")?.remove();
    const layer = document.createElement("div");
    layer.id = "stage-marks";
    layer.style.cssText = "position:fixed;inset:0;z-index:2147483600;pointer-events:none;font:700 13px/22px system-ui,sans-serif";
    for (const { target, number, side = "left", ring = true, gap = 3 } of marks) {
      const r = box(target), x = r.x - gap, y = r.y - gap, w = r.width + 2 * gap, h = r.height + 2 * gap;
      if (ring) {
        const line = document.createElement("div");
        line.style.cssText = "position:absolute;border:2px solid #d6336c;border-radius:8px;box-sizing:border-box;left:" + x + "px;top:" + y + "px;width:" + w + "px;height:" + h + "px";
        layer.append(line);
      }
      if (number === undefined) continue;
      const at = { left: [x - 11, y - 11], right: [x + w - 11, y - 11], before: [x - 26, y + h / 2 - 11], after: [x + w + 4, y + h / 2 - 11], below: [x + w / 2 - 11, y + h + 4], above: [x + w / 2 - 11, y - 26] }[side];
      const dot = document.createElement("div");
      dot.textContent = number;
      dot.style.cssText = "position:absolute;min-width:22px;height:22px;padding:0 6px;box-sizing:border-box;white-space:nowrap;border-radius:11px;background:#d6336c;color:#fff;text-align:center;box-shadow:0 0 0 2px #fff;left:" + at[0] + "px;top:" + at[1] + "px";
      layer.append(dot);
    }
    document.body.append(layer);
  }

  /* This computer's address and anything private to one run is written as an example. */
  function rewrite(pairs) {
    const change = (s) => pairs.reduce((t, [from, to]) => t.replace(new RegExp(from, "g"), to), s);
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) { const s = change(n.nodeValue); if (s !== n.nodeValue) n.nodeValue = s; }
    for (const e of document.querySelectorAll("input, textarea")) { const s = change(e.value); if (s !== e.value) e.value = s; }
  }
  return { find, need, box, mark, rewrite };
})()`;

/** Pages of a self-hosted machine show the machine: its entry in the menu is left out. Nothing blinks or moves while a picture is taken. */
const STYLE = `a[href="/machine"]{display:none!important}*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}`;

export async function openStage(browser, app) {
  const tab = await (await fetch(`http://127.0.0.1:${browser.port}/json/new?about:blank`, { method: "PUT" })).json();
  const page = new Page(await openSocket(tab.webSocketDebuggerUrl));
  for (const domain of ["Page", "Runtime", "Network", "DOM"]) await page.send(`${domain}.enable`);
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "Etc/UTC" });
  await page.send("Emulation.setLocaleOverride", { locale: "en-GB" });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `document.addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(STYLE)};document.head.append(s)});${IN_PAGE}` });
  for (const c of app.cookies) {
    const at = c.indexOf("=");
    await page.send("Network.setCookie", { name: c.slice(0, at), value: c.slice(at + 1), url: app.base, path: "/", secure: c.startsWith("__"), httpOnly: true, sameSite: "Lax" });
  }
  const run = (js) => page.evaluate(`(async()=>{${js}})()`);
  const say = (t) => JSON.stringify(t);
  const mouse = async (type, x, y, extra = {}) => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });

  const stage = {
    run,
    async size(width, height) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width < 500 });
    },
    async look(theme) {
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
      // With the button of the app, or its icon keeps the look of the picture before.
      await run(`const root=document.documentElement;if(root.dataset.theme!==${say(theme)})document.querySelector('[aria-label="Use ${theme} theme"]')?.click();root.dataset.theme=${say(theme)}`);
      await sleep(150);
    },
    async open(address) {
      const loaded = page.once("Page.loadEventFired", 20_000);
      await page.send("Page.navigate", { url: address.startsWith("/") ? app.base + address : address });
      await loaded;
      await stage.quiet();
    },
    /** Waits until the page has asked for nothing and shown no spinner for a moment. */
    async quiet() {
      for (let i = 0, still = 0; i < 80 && still < 4; i++) {
        await sleep(100);
        // A button answers only after React has taken the page over.
        still = await run(`return !document.querySelector(".spinner,[aria-busy=true]") && document.readyState==="complete"
          && [...document.querySelectorAll("main button")].every((b) => Object.keys(b).some((k) => k.startsWith("__reactProps")))`) ? still + 1 : 0;
      }
    },
    async wait(ms) { await sleep(ms); },
    async until(target) {
      for (let i = 0; i < 60; i++) { if (await run(`return !!stage.find(${say(target)})`)) return; await sleep(100); }
      throw new Error(`Not on the page after 6 seconds: ${say(target)}`);
    },
    async click(target) {
      await stage.until(target);
      await run(`stage.need(${say(target)}).scrollIntoView({block:"nearest"})`);
      const r = await run(`return stage.box(${say(target)})`), x = r.x + r.width / 2, y = r.y + r.height / 2;
      await mouse("mouseMoved", x, y); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y);
      await stage.quiet();
    },
    /** Moves the pointer away, so no button looks chosen. */
    async rest() { await mouse("mouseMoved", 1, 1); },
    async type(target, text) {
      await stage.click(target);
      await page.send("Input.insertText", { text });
      await sleep(100);
    },
    async press(key) {
      const code = { Escape: 27, Enter: 13, Tab: 9, ArrowDown: 40, ArrowUp: 38 }[key];
      for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
      await sleep(150);
    },
    async upload(css, files) {
      const { result } = await page.send("Runtime.evaluate", { expression: `document.querySelector(${say(css)})` });
      await page.send("DOM.setFileInputFiles", { files, objectId: result.objectId });
      await stage.quiet();
    },
    async scroll(target, block = "start") { await run(`stage.need(${say(target)}).scrollIntoView({block:${say(block)}})`); await sleep(100); },
    async html(document) {
      const { frameTree } = await page.send("Page.getFrameTree");
      await page.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html: document });
      await run(`${IN_PAGE};return 1`);
      await sleep(100);
    },
    async rewrite(pairs) { await run(`stage.rewrite(${say(pairs)})`); },
    async mark(marks) { await run(`stage.mark(${say(marks)})`); },
    async box(target) { return run(`return stage.box(${say(target)})`); },
    /** `clip` is measured in the window, as `box` is. The browser cuts from the top of the page, so what is scrolled away is added. */
    async picture(clip) {
      const gone = await run("return { x: scrollX, y: scrollY }");
      const shot = await page.send("Page.captureScreenshot", { format: "webp", quality: 82, clip: { ...clip, x: clip.x + gone.x, y: clip.y + gone.y, scale: 1 } });
      return Buffer.from(shot.data, "base64");
    },
  };
  return stage;
}
