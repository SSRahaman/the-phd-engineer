import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  The page list both readers show (components/DocPageList.tsx) and the lists of paths under it
  (components/PathTree.tsx), rendered for real with esbuild and react-dom/server: what is on the page
  before anyone presses anything. The order of pages and what
  a search finds are tested without React in docsPageTree.test.ts.
*/

const root = path.resolve(import.meta.dirname, "..");
const { list, paths, folders: noReadme, pictures } = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { DocPageList } from "@/components/DocPageList";
        import { folderPaths, PathTree, Screenshots } from "@/components/PathTree";
        export const paths = (paths) => renderToStaticMarkup(createElement(PathTree, { paths, noun: "file" }));
        export const folders = (dirs) => renderToStaticMarkup(createElement(PathTree, { paths: folderPaths(dirs), noun: "folder" }));
        export const pictures = (images) => renderToStaticMarkup(createElement(Screenshots, { images }));
        export const list = (pages, selected) => renderToStaticMarkup(createElement(DocPageList, { pages, selected, onSelect() {} }));`,
      resolveDir: root, loader: "tsx", sourcefile: "docPageList-ui.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-page-list-"));
  try {
    const file = path.join(dir, "ui.cjs");
    writeFileSync(file, out.outputFiles[0].text);
    return createRequire(import.meta.url)(file) as {
      list(pages: unknown[], selected?: string): string; paths(paths: string[]): string; folders(dirs: string[]): string;
      pictures(images: { name: string; url: string }[]): string;
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

const page = (p: string | null, title: string) => ({ id: title, title, path: p, updatedAt: "2026-12-01T10:00:00.000Z" });
const bench = [
  page("README.md", "Welcome"), page("sales_app/start.md", "First order"),
  page("sales_app/returns/refund.md", "Refund"), page("stock_app/receive.md", "Receive goods"),
];
/** Each folder's button: its name, and whether it is open. */
const folders = (html: string) => [...html.matchAll(/aria-expanded="(true|false)"[^>]*>.*?<span class="row-title">([^<]*)<\/span>/g)].map((m) => `${m[2]}: ${m[1] === "true" ? "open" : "closed"}`);

test("folders start closed, and say how many pages they hold", () => {
  const html = list(bench);
  assert.deepEqual(folders(html), ["Sales app: closed", "Stock app: closed"]);
  assert.match(html, /Sales app<\/span><span class="meta push-end">2 pages/);
  assert.match(html, /Stock app<\/span><span class="meta push-end">1 page</);
  assert.match(html, /Welcome/);
  assert.doesNotMatch(html, /First order|Refund|Receive goods/);
  assert.match(html, /Expand all/);
});

test("the folders around the open page are open, and no others", () => {
  const html = list(bench, "Refund");
  assert.deepEqual(folders(html), ["Sales app: open", "Returns: open", "Stock app: closed"]);
  assert.match(html, /aria-current="page">Refund</);
  assert.equal(html.match(/aria-current/g)?.length, 1);
});

test("a folder that is the whole list is open, because there is nothing else to choose", () => {
  assert.deepEqual(folders(list([page("only_app/a.md", "A"), page("only_app/more/b.md", "B")])), ["Only app: open", "More: closed"]);
});

test("a project with no folders has a plain list and no folder controls", () => {
  const html = list([page("b.md", "Second"), page("a.md", "First"), page(null, "Written here")], "First");
  assert.deepEqual(folders(html), []);
  assert.doesNotMatch(html, /Expand all|Collapse all|docs-folder/);
  assert.deepEqual([...html.matchAll(/row-link"[^>]*>([^<]*)</g)].map((m) => m[1]), ["First", "Second", "Written here"]);
});

test("one folder needs no button for all of them; no pages says so", () => {
  assert.doesNotMatch(list([page("guides/a.md", "A"), page("b.md", "B")]), /Expand all/);
  assert.match(list([]), /No pages yet\./);
});

/** A PathTree as lines: "docs (2 files)" is a folder, two spaces a level, a bare name is one path. */
const lines = (html: string) => {
  const out: string[] = [];
  let depth = -1;
  for (const [tag, name, count] of html.matchAll(/<ul[^>]*>|<\/ul>|<summary>(.*?) <span class="meta">(.*?)<\/span><\/summary>|<li>(?!<details)(?:<a[^>]*>)?[^<]+/g)) {
    if (tag.startsWith("<ul")) depth++;
    else if (tag === "</ul>") depth--;
    else out.push("  ".repeat(depth) + (name ? `${name} (${count})` : tag.replace(/<[^>]*>/g, "")));
  }
  return out;
};

test("the repository's files are folders that start closed, with names as they are on disk", () => {
  const html = paths(["README.md", "apps/sales_app/README.md", "apps/sales_app/docs/start.md", ".claude/agents/api-dev.md"]);
  assert.deepEqual(lines(html), [".claude/agents (1 file)", "  api-dev.md", "apps/sales_app (2 files)", "  docs (1 file)", "    start.md", "  README.md", "README.md"]);
  assert.doesNotMatch(html, /<details open/);
  assert.match(paths(["apps/a.md", "apps/b/c.md"]), /^<ul[^>]*><li><details open/);
  assert.equal(paths([]), "");
});

test("a listed folder that holds another listed folder keeps its own place in the list", () => {
  assert.deepEqual(lines(noReadme(["apps/sales", "apps/sales/api", "apps/stock"])), ["apps (3 folders)", "  sales (2 folders)", "    (this folder)", "    api", "  stock"]);
});

test("pictures open from their folders, and two with one name are both listed", () => {
  const html = pictures([{ name: "sales_app/order.png", url: "/a" }, { name: "sales_app/start.png", url: "/b" }, { name: "home.png", url: "/c" }]);
  assert.match(html, /Screenshots \(3\)/);
  assert.deepEqual(lines(html.replace(/^<details><summary class="link">.*?<\/summary>/, "")), ["sales_app (2 pictures)", "  order.png", "  start.png", "home.png"]);
  assert.match(html, /href="\/b"[^>]*>start\.png/);
  const twins = pictures([{ name: "start.png", url: "/a" }, { name: "start.png", url: "/b" }]);
  assert.deepEqual([...twins.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ["/a", "/b"]);
  assert.equal(pictures([]), "");
});
