import { test } from "node:test";
import assert from "node:assert/strict";
import { cardText } from "../src/lib/sanitize";
import { editorHtml, renderRich } from "../src/lib/markdown";

/*
  A description that Claude wrote is Markdown, and the rich-text editor reads HTML (#card1660). What the editor is given is
  what the page shows: before, one press on Edit and Save description turned every list and paragraph into one line of signs.
*/

const CLAUDE = [
  "**What.** Orders are saved *once*.", "", "- first", "- second with `code`", "", "1. open", "2. check", "",
  "| Case | Answer |", "|---|---|", "| twice | `409` |", "", "```", "npm test", "```", "", "A [link](https://example.com/a) and ![a picture](/api/uploads/a.png).",
].join("\n");

test("the editor gets a text of Claude as the page shows it", () => {
  const html = editorHtml(CLAUDE);
  assert.equal(html, renderRich(CLAUDE));
  for (const part of ["<strong>What.</strong>", "<em>once</em>", "<ul>\n<li>first</li>", "<ol>\n<li>open</li>", "<th>Case</th>", "<td><code>409</code></td>", "<pre><code>npm test</code></pre>",
    '<a href="https://example.com/a"', '<img src="/api/uploads/a.png" alt="a picture">']) assert.ok(html.includes(part), part);
  assert.ok(!/\*\*|\|---|```|^- /m.test(html), "no sign of Markdown is left");
});

test("a checklist is drawn with boxes, as the editor makes one", () => {
  const box = (done: boolean, words: string) => `<li data-type="taskItem" data-checked="${done}"><label><input type="checkbox" disabled${done ? " checked" : ""}></label><div>${words}</div></li>`;
  const list = (...items: string[]) => `<ul data-type="taskList">\n${items.join("\n")}\n</ul>`;
  assert.equal(renderRich("- [ ] **paint** it\n- [x] buy it\n* [X] carry it"), list(box(false, "<strong>paint</strong> it"), box(true, "buy it"), box(true, "carry it")));
  assert.equal(renderRich("- [ ] the door\n  - [x] its frame"), list(box(false, `the door\n${list(box(true, "its frame"))}`)));
  // The editor knows no list of both kinds, and none with numbers.
  for (const md of ["- [ ] a box\n- none", "1. [ ] a number", "- [] no box", "- [ ]", "- [ ](https://example.com/a)", "- [y] no box"]) assert.ok(!renderRich(md).includes("taskList"), md);
  assert.match(renderRich("- [ ] a box\n- none"), /<li>\[ \] a box<\/li>/);
});

test("each heading becomes one that the editor has", () => {
  assert.equal(editorHtml("# One\n## Two\n### Three\n#### Four\n###### Six"), "<h2>One</h2>\n<h2>Two</h2>\n<h3>Three</h3>\n<h3>Four</h3>\n<h3>Six</h3>");
  assert.equal(editorHtml('<h1 style="text-align: center">One</h1><hr><h4>Four</h4>'), '<h2 style="text-align: center">One</h2><hr><h3>Four</h3>');
});

test("what a person wrote in the editor comes back as it was, and nothing stays nothing", () => {
  const own = '<p>Two <strong>words</strong></p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" disabled checked></label><div><p>done</p></div></li></ul>';
  assert.equal(editorHtml(own), own);
  assert.equal(editorHtml(cardText(own)), cardText(own));
  // `---` as the first thing in the editor. The card showed "<hr><p>Words</p>" with its signs.
  for (const read of [renderRich, editorHtml]) assert.equal(read(cardText("<hr><p>Words</p>")), "<hr><p>Words</p>");
  assert.equal(editorHtml(""), "");
  assert.equal(editorHtml("<p>2 ** 3 and # no heading</p>"), "<p>2 ** 3 and # no heading</p>", "signs inside HTML are words");
});

test("a text of Claude cannot bring a program into the editor", () => {
  const html = editorHtml('A <img src=x onerror="alert(1)"> and [x](javascript:alert(1))\n\n<script>alert(1)</script>');
  assert.ok(!/<img|<script|href="javascript/i.test(html), html);
});
