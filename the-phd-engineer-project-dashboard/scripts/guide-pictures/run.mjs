#!/usr/bin/env node
/*
  Takes the pictures of the Guide and of the user pages.

      PHD_MODE=local npx next build          # the pictures show this build
      npm run pictures                       # all of them, in about a minute
      npm run pictures -- board-add search   # only these
      npm run pictures -- --look /tmp/look   # into another folder, to look at first

  One picture shows a practice Frappe site, which has to run for it: see site.mjs. Without it, that picture stays as it is.

  A picture is described in `shots/`: which page, what is done there, which buttons get a number, what is cut out. Each one is taken twice, for the
  light and the dark look. A file is written only when the picture changed, so a second run leaves Git alone.

  >>> RULE (owner, 27 Dec 2026): every section of the Guide and every user page shows its screens, and a change of a screen takes its pictures again in
  the same commit.
*/
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findBrowser, startBrowser } from "../screens.mjs";
import { startApp } from "./app.mjs";
import { openSite, practiceSite } from "./site.mjs";
import { openStage } from "./stage.mjs";
import { terminalPage } from "./terminal.mjs";
import { fillWorkspace } from "./workspace.mjs";

const HERE = import.meta.dirname, DASHBOARD = path.resolve(HERE, "..", ".."), PICTURES = path.join(DASHBOARD, "src/components/guide/pictures");
const PAGES = path.resolve(DASHBOARD, "../phd documentation/user documentation"), SCREENS = path.join(PAGES, "screen shots");

/** The groups of pictures. Each has an app and a browser of its own, so they run side by side and cannot disturb each other. */
export async function shotFiles() {
  const names = readdirSync(path.join(HERE, "shots")).filter((n) => n.endsWith(".mjs")).sort();
  return Promise.all(names.map(async (n) => ({ file: n, ...(await import(path.join(HERE, "shots", n))).default })));
}

/** Where a picture is named, there it is written: in the Guide (src/lib/guide.ts), in the user pages (GUIDE.md is one of them), or in both. */
const words = () => ({
  guide: readFileSync(path.join(DASHBOARD, "src/lib/guide.ts"), "utf8"),
  pages: [...readdirSync(PAGES).filter((n) => n.endsWith(".md")).map((n) => path.join(PAGES, n)), path.resolve(DASHBOARD, "../GUIDE.md")].map((f) => readFileSync(f, "utf8")).join("\n"),
});

const pad = (b, by) => ({ x: b.x - by, y: b.y - by, width: b.width + 2 * by, height: b.height + 2 * by });
const around = (boxes) => {
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y };
};

/** What is cut out: the whole window, or the parts named in `crop` with some space around them. */
async function clipOf(stage, shot, [width, height]) {
  if (!shot.crop) return { x: 0, y: 0, width, height };
  const { of, by = 16 } = shot.crop.of ? shot.crop : { of: shot.crop };
  const c = pad(around(await Promise.all([of].flat().map((t) => stage.box(t)))), by);
  const x = Math.max(0, Math.floor(c.x)), y = Math.max(0, Math.floor(c.y));
  return { x, y, width: Math.min(width, Math.ceil(c.x + c.width)) - x, height: Math.min(height, Math.ceil(c.y + c.height)) - y };
}

/** Is this the picture that is there already? Compared by what is seen, in the browser: the same screen gives other bytes on another day. */
async function sameAs(stage, file, bytes) {
  if (!existsSync(file)) return false;
  const old = readFileSync(file);
  if (old.equals(bytes)) return true;
  return stage.run(`
    const load = async (b64) => createImageBitmap(await (await fetch("data:image/webp;base64," + b64)).blob());
    const [a, b] = await Promise.all([load(${JSON.stringify(old.toString("base64"))}), load(${JSON.stringify(bytes.toString("base64"))})]);
    if (a.width !== b.width || a.height !== b.height) return false;
    const pixels = (i) => { const c = new OffscreenCanvas(i.width, i.height).getContext("2d", { willReadFrequently: true }); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; };
    const p = pixels(a), q = pixels(b); let far = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 90) far++;
    return far < 60;`);
}

/** The app names its pictures here, so each one is packed with the build and its size is known before it is loaded. */
function writeIndex() {
  const names = readdirSync(PICTURES).filter((n) => n.endsWith(".webp") && !n.endsWith(".dark.webp")).map((n) => n.slice(0, -5)).sort();
  const id = (n) => n.replace(/-(\w)/g, (_m, c) => c.toUpperCase());
  writeFileSync(path.join(PICTURES, "index.ts"), `/* Written by scripts/guide-pictures/run.mjs. Do not edit. */
import type { ShippedPicture } from "../../MarkdownViewer";
${names.map((n) => `import ${id(n)} from "./${n}.webp";\nimport ${id(n)}Dark from "./${n}.dark.webp";`).join("\n")}

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
${names.map((n) => `  "/guide/${n}.webp": { light: ${id(n)}, dark: ${id(n)}Dark },`).join("\n")}
};
`);
}

async function take(group, wanted, look) {
  const shots = group.shots.filter((s) => !wanted.length || wanted.includes(s.name));
  if (!shots.length) return [];
  const app = await startApp(), browser = await startBrowser(findBrowser());
  const said = [];
  try {
    const w = await fillWorkspace(app);
    Object.assign(w, await group.prepare?.(app, w));
    const mine = await openStage(browser, app);
    const { guide, pages } = words();
    for (const shot of shots) {
      const size = shot.size ?? [1040, 680];
      if (shot.site && !practiceSite()) { said.push(`kept  ${shot.name}: it shows a Frappe site, and PHD_PICTURE_SITE names none (site.mjs)`); continue; }
      let own = null;
      try {
        // A browser of its own, because Chrome lets a window wait that lies behind another one, and the next picture would never come.
        if (shot.site) own = await startBrowser(findBrowser());
        const stage = own ? await openSite(own) : mine;
        await stage.size(...size);
        if (shot.terminal) await stage.html(terminalPage(shot.terminal, shot.folder ?? "website"));
        else await stage.open(shot.site ?? (typeof shot.open === "function" ? shot.open(w) : shot.open));
        await shot.act?.(stage, w);
        // Everything here was made just now, however long the pictures before this one took.
        await stage.rewrite([[app.base.replace("localhost", "(?:localhost|127\\.0\\.0\\.1)"), "https://your-dashboard.example.com"], ["\\d+ min ago", "just now"], ...(shot.rewrite ?? [])]);
        await stage.rest();
        if (shot.marks) await stage.mark(shot.marks);
        const clip = await clipOf(stage, shot.terminal ? { crop: { css: ".window" } } : shot, size);
        // A step whose button is not in the picture would send the reader looking for it.
        for (const m of shot.marks ?? []) {
          const r = await stage.box(m.target);
          if (r.x < clip.x || r.y < clip.y || r.x + r.width > clip.x + clip.width || r.y + r.height > clip.y + clip.height) throw new Error(`${JSON.stringify(m.target)} (number ${m.number}) lies outside the picture`);
        }
        for (const theme of ["light", "dark"]) {
          await stage.look(theme);
          const bytes = await stage.picture(clip), name = `${shot.name}${theme === "dark" ? ".dark" : ""}.webp`;
          const places = look ? [look] : [...(guide.includes(`/guide/${shot.name}.webp`) ? [PICTURES] : []), ...(theme === "light" && pages.includes(`screen%20shots/${name}`) ? [SCREENS] : [])];
          if (!places.length && theme === "light") throw new Error("neither the Guide nor a user page names it");
          for (const place of places) {
            const file = path.join(place, name), same = !look && await sameAs(stage, file, bytes);
            if (!same) writeFileSync(file, bytes);
            said.push(`${same ? "same " : "new  "} ${path.relative(process.cwd(), file)}  ${Math.round(clip.width)}×${Math.round(clip.height)}  ${Math.round(bytes.length / 1024)} KB`);
          }
        }
      } catch (e) { said.push(`FAILED ${shot.name}: ${e.message.split("\n")[0]}`); } finally { await own?.stop(); }
    }
  } finally { app.stop(); await browser.stop(); }
  return said;
}

async function main() {
  const args = process.argv.slice(2), at = args.indexOf("--look");
  const look = at >= 0 ? path.resolve(args.splice(at, 2)[1]) : null;
  if (!findBrowser()) throw new Error("no Chrome, Chromium, Edge or Brave was found on this machine. Name one: PHD_BROWSER=/path/to/it");
  const groups = await shotFiles(), known = groups.flatMap((g) => g.shots.map((s) => s.name));
  const unknown = args.filter((a) => !known.includes(a));
  if (unknown.length) throw new Error(`No picture has the name ${unknown.join(", ")}. The names: ${known.join(", ")}`);
  mkdirSync(look ?? PICTURES, { recursive: true });
  const said = (await Promise.all(groups.map((g) => take(g, args, look)))).flat();
  if (!look) for (const n of readdirSync(PICTURES).filter((n) => n.endsWith(".webp"))) {
    if (!words().guide.includes(`/guide/${n.replace(/(\.dark)?\.webp$/, "")}.webp`)) { rmSync(path.join(PICTURES, n)); said.push(`removed ${n}: the Guide does not name it any more`); }
  }
  if (!look) writeIndex();
  console.log(said.join("\n"));
  if (said.some((s) => s.startsWith("FAILED"))) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await main();
