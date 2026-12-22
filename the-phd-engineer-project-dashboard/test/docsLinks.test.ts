import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { headingSlug, linksBetween, pathFrom, type LinkedPage } from "../src/lib/docs/links";
import { renderMarkdown } from "../src/lib/markdown";

/*
  Links between documentation pages: where one leads, and what a reader sees when it leads nowhere.
  The last test renders the text the way the Guest Portal does, because a link to a page that was not
  shared must not say that the page exists.
*/

const page = (kind: string, at: string | null, id = at ?? "written"): LinkedPage => ({ id, kind, path: at });
const refund = page("user", "sales_app/returns/refund.md", "refund"), start = page("user", "sales_app/start.md", "start");
const book = [
  page("user", "README.md", "top"), page("user", "sales_app/README.md", "sales"), start, refund,
  page("user", "Guides/Côte d'Ivoire (part 1).md", "accents"), page("dev", "sales_app/api.md", "api"), page("user", null, "written"),
];
const lead = (from: LinkedPage, target: string) => { const to = linksBetween(book)(from, target); return to && (to.heading ? `${to.page}#${to.heading}` : to.page); };

test("a relative link opens the page an editor would open", () => {
  assert.equal(lead(start, "returns/refund.md"), "refund");
  assert.equal(lead(start, "./returns/refund.md"), "refund");
  assert.equal(lead(refund, "../start.md"), "start");
  assert.equal(lead(refund, "../../README.md"), "top");
  assert.equal(lead(refund, "../../../dev%20documentation/sales_app/api.md"), "api");
  assert.equal(lead(start, "../guides/C%C3%B4te%20d'Ivoire%20(part%201).md"), "accents", "spelled as on a Mac, where Guides and guides are one folder");
  assert.equal(lead(start, "../page-written.md"), "written", "a page written in the dashboard, under the name it has in a ZIP");
});

test("a link to a folder opens the page that explains it", () => {
  for (const target of ["../sales_app/", "../sales_app", "./", "."]) assert.equal(lead(start, target), "sales", target);
  assert.equal(lead(refund, "../../"), "top");
  assert.equal(lead(start, "returns/"), null);
});

test("a link can name a heading, on its own page too", () => {
  assert.equal(lead(start, "returns/refund.md#Who%20can%20do%20this?"), "refund#who-can-do-this");
  assert.equal(lead(start, "#steps-1"), "start#steps-1");
  assert.equal(lead(start, "#"), "start");
  assert.equal(headingSlug("Who can do this?"), "who-can-do-this");
  assert.equal(headingSlug("`orders.py`: the API & more"), "orderspy-the-api--more");
  assert.equal(headingSlug("Größe_2"), "größe_2");
});

test("a link that leads nowhere is null, whatever the reason", () => {
  for (const target of ["missing.md", "../../../../etc/passwd", "../../../../../x.md", "%E0%A4%A.md", "returns/refund.md.md", "../../src/x.ts"]) assert.equal(lead(start, target), null, target);
  assert.equal(pathFrom("a/b.md", "../../c.md"), null);
  assert.equal(pathFrom("a/b.md", "../c.md"), "c.md");
});

const links = (wordsOnly: boolean) => ({ wordsOnly, address: (target: string) => { const to = linksBetween(book)(start, target); return to && `/x?id=1&page=${to.page}`; } });

test("the reader turns such links into addresses, in every kind of block, and leaves code alone", () => {
  const html = (md: string) => renderMarkdown(md, links(false));
  const a = '<a href="/x?id=1&amp;page=refund" target="_blank" rel="noreferrer">';
  assert.equal(html("See [Refunds](returns/refund.md)."), `<p>See ${a}Refunds</a>.</p>`);
  assert.match(html("- **[Refunds](returns/refund.md)**"), new RegExp(`<li><strong>${a.replace("?", "\\?")}Refunds</a></strong></li>`));
  assert.match(html("| Page |\n| --- |\n| [`refund`](returns/refund.md) |"), /<td><a href="\/x\?id=1&amp;page=refund"[^>]*><code>refund<\/code><\/a><\/td>/);
  assert.match(html("> 1. [A & B](returns/refund.md)"), /page=refund"[^>]*>A &amp; B<\/a>/);
  for (const code of ["`[Refunds](returns/refund.md)`", "```md\n[Refunds](returns/refund.md)\n```", "\\[Refunds](returns/refund.md)"]) assert.doesNotMatch(html(code), /<a /, code);
  assert.match(html("[web](https://example.com) [app](/devices)"), /href="https:\/\/example.com".*href="\/devices"/);
  assert.doesNotMatch(html("[x](javascript:alert) [y](mailto:a@example.com) [z](see below)"), /<a /);
});

test("a file name with round brackets is a link as well", () => {
  assert.match(renderMarkdown("[Accents](../guides/C%C3%B4te%20d'Ivoire%20(part%201).md) and more", links(true)), /<a href="[^"]*page=accents"[^>]*>Accents<\/a> and more/);
  assert.equal(renderMarkdown("[Gone](gone%20(1).md).", links(true)), "<p>Gone.</p>");
});

test("without pages to link to, every other screen shows such a link as it was typed", () => {
  assert.equal(renderMarkdown("See [Refunds](returns/refund.md)."), "<p>See [Refunds](returns/refund.md).</p>");
});

test("the owner sees a broken link as it was typed, to repair it", () => {
  assert.equal(renderMarkdown("[Gone](old/gone.md#top) and ![Pic](old/pic.png)", links(false)), "<p>[Gone](old/gone.md#top) and ![Pic](old/pic.png)</p>");
});

const guest = await (async () => {
  const root = path.resolve(import.meta.dirname, "..");
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { MarkdownViewer } from "@/components/MarkdownViewer";
        export const guest = (value, address) => renderToStaticMarkup(createElement(MarkdownViewer, {
          value, restricted: "shared", links: { address, wordsOnly: true, follow: () => true, start: null } }));`,
      resolveDir: root, loader: "tsx", sourcefile: "docsLinks-ui.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-page-links-"));
  try {
    writeFileSync(path.join(dir, "ui.cjs"), out.outputFiles[0].text);
    const { guest } = createRequire(import.meta.url)(path.join(dir, "ui.cjs")) as { guest(value: string, address: (target: string) => string | null): string };
    return (md: string) => /<div class="phd-rich ">(.*)<\/div><\/div>$/s.exec(guest(md, (target) => {
      const to = linksBetween([start, refund])(start, target);
      return to && `/shared?id=${"a".repeat(32)}&page=${to.page}${to.heading && `#${to.heading}`}`;
    }))![1];
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

test("a guest opens the pages that were shared, and cannot tell a page that was not from one that does not exist", () => {
  assert.match(guest("[Refunds](returns/refund.md#steps)"), new RegExp(`<a href="/shared\\?id=${"a".repeat(32)}&amp;page=refund#steps"`));
  const [hidden, absent] = ["../README.md", "../nothing.md"].map((target) => guest(`Ask [the owner](${target}).`));
  assert.equal(hidden, "<p>Ask the owner.</p>");
  assert.equal(absent, hidden);
  // An address the owner typed can lead to the web, not into the workspace.
  assert.match(guest("[web](https://example.com)"), /<a href="https:/);
  for (const inside of ["/projects/p1", "/api/shared?id=1&file=x", "/shared?id=short&page=x", "//example.com/x"]) assert.match(guest(`[in](${inside})`), /<a>in<\/a>/, inside);
});
