/** What the reader adds to a text for the page: a picture that opens large with a click (#card1663, the click itself was tried in Chrome), and options of commands in one piece. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
type Props = { rich?: boolean; restricted?: "shared" | "file"; pictures?: object };
const { withLarge, withOptions, draw } = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { MarkdownViewer, withLarge, withOptions } from "@/components/MarkdownViewer";
        export { withLarge, withOptions };
        export const draw = (value, props) => /<div class="phd-rich ">(.*?)<\\/div><\\/div>$/s.exec(renderToStaticMarkup(createElement(MarkdownViewer, { value, ...props })))[1];`,
      resolveDir: root, loader: "tsx", sourcefile: "large-picture.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"production"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-large-picture-"));
  try {
    writeFileSync(path.join(dir, "ui.cjs"), out.outputFiles[0].text);
    return createRequire(import.meta.url)(path.join(dir, "ui.cjs")) as { withLarge(html: string): string; withOptions(html: string): string; draw(value: string, props?: Props): string };
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();
const button = (img: string) => `<button type="button" class="shot" title="Show large">${img}</button>`;

test("a picture in a page, a card and a shared page is a button", () => {
  assert.equal(draw("![The board](/api/uploads/board.png)"), `<p>${button('<img src="/api/uploads/board.png" alt="The board">')}</p>`);
  assert.equal(draw('<p>Look:</p><img src="/api/uploads/a.png" onerror="alert(1)">', { rich: true }), `<p>Look:</p>${button('<img src="/api/uploads/a.png">')}`);
  const shared = `/api/shared?id=${"a".repeat(32)}&page=p1&file=board.png`;
  assert.match(draw(`![The board](${shared})`, { restricted: "shared" }), /^<p><button type="button" class="shot" title="Show large"><img src="\/api\/shared\?id=a{32}&(?:amp;)?page=p1&(?:amp;)?file=board\.png" alt="The board"><\/button><\/p>$/);
});

test("an icon in a line, a picture that is a link, and one that is not shown stay as they are", () => {
  for (const icon of ["/api/gcp-icons/gcp:cloud_run", "/api/icon-catalog/primitive/queue", "/api/flow/icon/queue"]) assert.doesNotMatch(draw(`Runs on ![Cloud Run](${icon}) here.`), /<button/, icon);
  assert.doesNotMatch(draw('<p><a href="https://example.com"><img src="/a.png" alt="Plan"></a></p>', { rich: true }), /<button/);
  assert.match(draw('<p><a href="https://example.com">Plan</a> <img src="/a.png" alt="Plan"></p>', { rich: true }), /<\/a> <button/, "after the link it is a picture again");
  assert.equal(draw("![Tracker](https://example.com/t.png)", { restricted: "shared" }), "<p>[image]</p>");
  assert.equal(draw("![Mine](/a.png)", { restricted: "file" }), "<p>[image]</p>");
});

test("a screen of the Guide is one button, not two", () => {
  const file = { src: "/_next/a.webp", width: 1480, height: 900 }, guide = draw("![The board](/guide/board.webp)", { pictures: { "/guide/board.webp": { light: file, dark: { ...file, src: "/_next/b.webp" } } } });
  assert.equal(guide.match(/<button/g)?.length, 1);
  assert.match(guide, /<button type="button" class="shot" data-picture="\/guide\/board\.webp" title="Show large"><img class="shot-light" [^>]*width="740"[^>]*><img class="shot-dark" /);
});

test("the addresses of icons are the ones that the style sheet draws small", () => {
  const styles = readFileSync(path.join(root, "src/app/globals.css"), "utf8"), icons = [...new Set([...styles.matchAll(/\.phd-rich img\[src\^="([^"]+)"\]/g)].map((m) => m[1]))];
  assert.equal(icons.length, 3);
  for (const at of icons) assert.doesNotMatch(withLarge(`<img src="${at}x" alt="x">`), /<button/, at);
});

test("a line never ends inside an option of a command (#card1665)", () => {
  const option = (s: string) => `<span class="option">${s}</span>`;
  assert.equal(draw("Type `node --version`, then `phd link --project proj3 -v`."), `<p>Type <code>node ${option("--version")}</code>, then <code>phd link ${option("--project")} proj3 ${option("-v")}</code>.</p>`);
  assert.equal(draw("`--name=Sam`"), `<p><code>${option("--name")}=Sam</code></p>`);
  // a name, a number, a dash in words and a list are no options, and a block of code has lines of its own
  for (const text of ["`my-app`", "`a - b`", "`-1`", "`1--2`", `\`--${"x".repeat(60)}\``]) assert.doesNotMatch(draw(text), /option/, text);
  assert.doesNotMatch(draw("```\nnode --version\n```"), /option/);
  const styles = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
  assert.match(styles, /\.phd-rich \.option \{ white-space: nowrap; \}/);
});

test("a text with links, pictures and commands that never close costs one pass", () => {
  for (const part of ["<code>", "<pre><code>", "<code>--a", "<code>-", " --a", "<a>", '<a href="/x">', '<img src="/a.png"', '<img src="', '<img src="/a.png" alt="x">', "</a>", "<a "]) {
    const long = part.repeat(Math.ceil(2_000_000 / part.length)), begin = process.cpuUsage().user;
    withOptions(withLarge(long));
    assert.ok(process.cpuUsage().user - begin < 2_000_000, `${part}: ${Math.round((process.cpuUsage().user - begin) / 1000)} ms`);
  }
});
