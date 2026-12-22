import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPageTree, chooseFolders, choosePage, findPages, firstPage, folderLabel, foldersOf, foldersTo, folderTrail, openFolders, pagePath, pagesInOrder,
  type FolderChoices, type PageNode, type TreePage,
} from "../src/lib/docs/pageTree";

/*
  How documentation pages become folders. Both readers (Knowledge → Docs and the Guest Portal) draw
  what these functions return, so a page that is lost, or filed under the wrong folder, is the
  failure these tests are for.
*/

const page = (path: string | null, title = path?.split("/").at(-1)?.replace(".md", "") ?? "Untitled"): TreePage => ({ id: path ?? title, title, path });
/** One line per row, indented by level: "Guides (2)" is a folder, "- Start" is a page. */
const draw = (tree: readonly PageNode<TreePage>[], depth = 0): string[] => tree.flatMap((n) => (n.kind === "folder"
  ? [`${"  ".repeat(depth)}${n.label} (${n.count})`, ...draw(n.children, depth + 1)]
  : [`${"  ".repeat(depth)}- ${n.page.title}`]));

test("a page's place is its path inside the audience; a page written in the dashboard has none", () => {
  assert.equal(pagePath("user documentation/sales_app/guides/start.md"), "sales_app/guides/start.md");
  assert.equal(pagePath("dev documentation/start.md"), "start.md");
  for (const none of [undefined, null, "", "dev documentation"]) assert.equal(pagePath(none), null);
});

test("one folder per app, with folders inside it, at any depth", () => {
  const tree = buildPageTree([
    page("stock_app/reports/ageing.md", "Ageing"), page("sales_app/start.md", "Start"), page("welcome.md", "Welcome"),
    page("sales_app/orders/returns/refund.md", "Refund"), page("sales_app/orders/new.md", "New order"), page("stock_app/receive.md", "Receive"),
  ]);
  assert.deepEqual(draw(tree), [
    "Sales app (3)", "  Orders (2)", "    Returns (1)", "      - Refund", "    - New order", "  - Start",
    "Stock app (2)", "  Reports (1)", "    - Ageing", "  - Receive",
    "- Welcome",
  ]);
});

test("pages with no folder are a plain list, as they were before folders", () => {
  const tree = buildPageTree([page("board.md", "Board"), page("releases.md", "Releases"), page(null, "Written here")]);
  assert.deepEqual(draw(tree), ["- Board", "- Releases", "- Written here"]);
  assert.deepEqual(foldersOf(tree), []);
  assert.deepEqual(buildPageTree([]), []);
});

test("pages follow the file names, so chapters and the parts of a long guide stay in order", () => {
  const tree = buildPageTree([
    page("guide/10-faq.md", "Questions"), page("guide/02-orders (part 2 of 2).md"), page("guide/README.md", "What this guide is"),
    page("guide/02-orders (part 1 of 2).md", "Orders, from quote to invoice"), page("guide/1-start.md", "Zero to first order"), page("guide/README (part 2 of 2).md"),
  ]);
  assert.deepEqual(pagesInOrder(tree).map((p) => p.path), [
    "guide/README.md", "guide/README (part 2 of 2).md", "guide/1-start.md", "guide/02-orders (part 1 of 2).md", "guide/02-orders (part 2 of 2).md", "guide/10-faq.md",
  ]);
});

test("README leads its folder, ahead of the folders inside; only a file can be one", () => {
  const tree = buildPageTree([page("a/zed.md", "Zed"), page("a/sub/x.md", "X"), page("a/readme.md", "About A"), page("a/readmeter.md", "Meter"), page(null, "README of nothing")]);
  assert.deepEqual(draw(tree), ["A (4)", "  - About A", "  Sub (1)", "    - X", "  - Meter", "  - Zed", "- README of nothing"]);
});

test("folders that each hold only the next one are one row, and still open and count as one", () => {
  const tree = buildPageTree([page("sales_app/docs/guides/a.md", "A"), page("sales_app/docs/guides/b.md", "B"), page("top.md", "Top")]);
  assert.deepEqual(draw(tree), ["Sales app / Docs / Guides (2)", "  - A", "  - B", "- Top"]);
  assert.deepEqual(foldersTo(tree, page("sales_app/docs/guides/a.md")), ["sales_app/docs/guides"]);
  // One more page higher up, and the chain is no longer empty.
  assert.deepEqual(draw(buildPageTree([page("sales_app/docs/guides/a.md", "A"), page("sales_app/start.md", "Start")])), ["Sales app (2)", "  Docs / Guides (1)", "    - A", "  - Start"]);
});

test("two spellings of one folder are one folder, as they are on a Mac", () => {
  const tree = buildPageTree([page("Guides/a.md", "A"), page("guides/b.md", "B")]);
  assert.deepEqual(draw(tree), ["Guides (2)", "  - A", "  - B"]);
  assert.deepEqual(foldersTo(tree, page("guides/b.md")), ["Guides"]);
});

test("a folder whose name starts like another is not taken for its parent", () => {
  const tree = buildPageTree([page("sales/a.md"), page("sales_app/b.md")]);
  assert.deepEqual(foldersTo(tree, page("sales_app/b.md")), ["sales_app"]);
  assert.deepEqual(foldersTo(tree, page(null, "Loose")), []);
  assert.deepEqual(foldersTo(tree, undefined), []);
});

test("a folder name reads as words, and keeps what the author meant", () => {
  const cases: [string, string][] = [
    ["sales_app", "Sales app"], ["01-getting-started", "01 getting started"], ["module maps and ADRs", "Module maps and ADRs"],
    ["iOS notes", "iOS notes"], ["HRMS", "HRMS"], ["2026-10-24", "2026-10-24"], ["sales_app-dev", "Sales app dev"], ["_drafts", "Drafts"], ["___", "___"], ["রিপোর্ট", "রিপোর্ট"],
  ];
  for (const [name, label] of cases) assert.equal(folderLabel(name), label);
  assert.equal(folderTrail("sales_app/user-guides/start.md"), "Sales app / User guides");
  for (const none of ["start.md", null, undefined]) assert.equal(folderTrail(none), "");
});

test("a reader starts on the README, else the first loose page, else the first page of the first folder", () => {
  const first = (...paths: string[]) => firstPage(buildPageTree(paths.map((p) => page(p))))?.path;
  assert.equal(first("sales_app/a.md", "z.md", "README.md"), "README.md");
  assert.equal(first("sales_app/a.md", "z.md", "b.md"), "b.md");
  assert.equal(first("stock_app/a.md", "sales_app/deep/a.md", "sales_app/README.md"), "sales_app/README.md");
  assert.equal(first(), undefined);
});

test("a search finds every word in a title, a file name or a folder, titles first", () => {
  const tree = buildPageTree([
    page("sales_app/orders/refund.md", "Give money back"), page("sales_app/start.md", "Start here"),
    page("stock_app/sales_forecast.md", "Sales forecast"), page(null, "Refund policy"),
  ]);
  const found = (q: string) => findPages(tree, q).map((p) => p.title);
  assert.deepEqual(found("refund"), ["Refund policy", "Give money back"]);
  assert.deepEqual(found("  Orders  APP "), ["Give money back"]);
  assert.deepEqual(found("sales_app start"), ["Start here"]);
  assert.deepEqual(found("sales"), ["Sales forecast", "Give money back", "Start here"]);
  assert.deepEqual(found("nothing here"), []);
  // ".md" is how a page is stored, not something a reader looks for.
  assert.deepEqual(found("md"), []);
});

const none: FolderChoices = new Map();
const [order, refund, receive] = [page("sales_app/order.md"), page("sales_app/returns/refund.md"), page("stock_app/receive.md")];

test("choosing a page never closes a folder", () => {
  const tree = buildPageTree([order, refund, receive]);
  assert.deepEqual(openFolders(tree, undefined, none), []);
  assert.deepEqual(openFolders(tree, refund, none), ["sales_app", "sales_app/returns"]);
  const after = choosePage(tree, refund, receive, none);
  assert.deepEqual(openFolders(tree, receive, after), ["sales_app", "sales_app/returns", "stock_app"]);
  // A folder the reader closed stays closed, until they choose a page inside it.
  const closed = chooseFolders(after, ["sales_app"], false);
  assert.deepEqual(openFolders(tree, receive, closed), ["sales_app/returns", "stock_app"]);
  assert.deepEqual(openFolders(tree, order, choosePage(tree, receive, order, closed)), ["sales_app", "sales_app/returns", "stock_app"]);
});

test("the reader can close the folder of the page they are reading, and all folders at once", () => {
  const tree = buildPageTree([order, refund, receive]);
  assert.deepEqual(openFolders(tree, refund, chooseFolders(none, ["sales_app/returns"], false)), ["sales_app"]);
  const all = foldersOf(tree).map((f) => f.path);
  assert.deepEqual(openFolders(tree, refund, chooseFolders(none, all, true)), all);
  assert.deepEqual(openFolders(tree, refund, chooseFolders(none, all, false)), []);
});

test("a sync that adds a level above an open folder does not hide it", () => {
  const before = buildPageTree([page("sales_app/docs/guides/a.md"), receive]);
  assert.deepEqual(foldersOf(before).map((f) => f.path), ["sales_app/docs/guides", "stock_app"]);
  const chosen = chooseFolders(none, ["sales_app/docs/guides"], true);
  const after = buildPageTree([page("sales_app/docs/guides/a.md"), page("sales_app/start.md"), receive]);
  assert.deepEqual(openFolders(after, undefined, chosen), ["sales_app", "sales_app/docs/guides"]);
});

test("a folder that is the whole list is open until the reader closes it", () => {
  const tree = buildPageTree([order, refund]);
  assert.deepEqual(openFolders(tree, undefined, none), ["sales_app"]);
  assert.deepEqual(openFolders(tree, undefined, chooseFolders(none, ["sales_app"], false)), []);
});

test("no page is lost or shown twice in a large, deep set", () => {
  const pages = Array.from({ length: 600 }, (_, i) => page(`app_${i % 3}/${Array.from({ length: i % 7 }, (_, d) => `level ${d}`).join("/")}${i % 7 ? "/" : ""}page-${i}.md`));
  const tree = buildPageTree(pages);
  assert.deepEqual(new Set(pagesInOrder(tree).map((p) => p.id)), new Set(pages.map((p) => p.id)));
  assert.equal(pagesInOrder(tree).length, 600);
  assert.equal(tree.reduce((n, t) => n + (t.kind === "folder" ? t.count : 1), 0), 600);
});
