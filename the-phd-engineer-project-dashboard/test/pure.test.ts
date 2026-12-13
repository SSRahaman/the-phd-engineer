import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, renderRich } from "../src/lib/markdown";
import { sanitizeHtml, sanitizeSvg } from "../src/lib/sanitize";
import { validateScene } from "../src/lib/flow/scene";

/*
  Tests for the PURE logic — no DOM, no network, no framework.

  >>> WHY these three modules and not a browser suite: everything in this app was
  verified by clicking through it, which flaked constantly and still let two silent bugs
  reach the user — renderMarkdown breaking every hard-wrapped paragraph, and a card move
  that failed unnoticed. The modules below are where a regression is both LIKELY (they
  parse messy input) and EXPENSIVE (two of them are the security boundary), and they are
  pure functions, so testing them costs nothing to set up.

  Run with `npm test`. Node strips the TypeScript itself — deliberately no test
  framework, no transpile step, nothing to keep up to date.
*/

test("markdown: consecutive lines are ONE paragraph, not one per line", () => {
  // the bug the user reported: hard-wrapped prose rendered as fragments
  const html = renderMarkdown("The quick brown fox\njumps over the lazy dog.");
  assert.equal(html.match(/<p>/g)?.length, 1, "a soft wrap must not start a new paragraph");
  assert.match(html, /fox jumps over/, "wrapped lines are joined with a space");
});

test("markdown: a blank line does start a new paragraph", () => {
  const html = renderMarkdown("First para.\n\nSecond para.");
  assert.equal(html.match(/<p>/g)?.length, 2);
});

test("markdown: a wrapped list item stays ONE item", () => {
  const html = renderMarkdown("1. Read the log first. The last entries say what\n   the previous session was doing.");
  assert.equal(html.match(/<li>/g)?.length, 1, "an indented continuation belongs to the item");
  assert.doesNotMatch(html, /<\/li>\s*<p>/, "and must not leave a stray paragraph after it");
});

test("markdown: headings, lists and tables still render", () => {
  assert.match(renderMarkdown("## Title"), /<h2>Title<\/h2>/);
  assert.match(renderMarkdown("- one\n- two"), /<ul>\s*<li>one<\/li>\s*<li>two<\/li>\s*<\/ul>/);
  assert.match(renderMarkdown("| A | B |\n| --- | --- |\n| 1 | 2 |"), /<table>/);
});

test("markdown: images render, but only safe URLs", () => {
  assert.match(renderMarkdown("![Cloud Run](/api/gcp-icons/gcp:cloud_run)"), /<img src="\/api\/gcp-icons\/gcp:cloud_run"/);
  assert.match(renderMarkdown("![x](https://example.com/a.png)"), /<img/);
  // a javascript: payload must not become an image
  assert.doesNotMatch(renderMarkdown("![x](javascript:alert(1))"), /<img/);
});

test("renderRich: an HTML entry renders as formatting, NOT literal tags", () => {
  // the "formatting not working" bug: a log entry stored as HTML showed raw <p>/<strong>
  const html = renderRich("<p><strong>Done.</strong> shipped <code>adc1d0e</code></p>");
  assert.match(html, /<strong>Done\.<\/strong>/, "the tag becomes bold, not the text '<strong>'");
  assert.doesNotMatch(html, /&lt;strong&gt;/, "it must not be escaped into visible tags");
});

test("renderRich: a markdown entry still renders as markdown", () => {
  const html = renderRich("**Done.** shipped `adc1d0e`\n\n- one\n- two");
  assert.match(html, /<strong>Done\.<\/strong>/);
  assert.match(html, /<li>one<\/li>/);
});

test("renderRich: HTML path is still sanitised", () => {
  assert.doesNotMatch(renderRich('<p onclick="bad()">hi</p><script>bad()</script>'), /onclick|script/i);
});

test("sanitizeHtml: strips script, handlers and javascript: links", () => {
  assert.doesNotMatch(sanitizeHtml("<script>alert(1)</script><p>ok</p>"), /alert\(1\)/);
  assert.doesNotMatch(sanitizeHtml('<img src="x" onerror="alert(1)">'), /onerror/i);
  assert.doesNotMatch(sanitizeHtml('<a href="javascript:alert(1)">x</a>'), /javascript:/i);
});

test("sanitizeHtml: keeps the formatting the editors actually emit", () => {
  const html = sanitizeHtml("<p><strong>b</strong> <em>i</em> <code>c</code></p><ul><li>x</li></ul>");
  for (const tag of ["<strong>", "<em>", "<code>", "<ul>", "<li>"]) assert.ok(html.includes(tag), `${tag} should survive`);
});

test("sanitizeHtml: an <img> keeps only a validated src", () => {
  const html = sanitizeHtml('<img src="/api/uploads/a.png" class="x" width="99" onload="bad()">');
  assert.match(html, /src="\/api\/uploads\/a\.png"/);
  assert.doesNotMatch(html, /onload|class=|width=/, "attributes beyond src/alt are dropped by design");
});

test("sanitizeSvg: removes script and event handlers", () => {
  const svg = sanitizeSvg('<svg><script>alert(1)</script><rect onclick="bad()" fill="#f00"/></svg>');
  assert.doesNotMatch(svg, /script|onclick/i);
  assert.match(svg, /fill="#f00"/, "the drawing itself is preserved");
});

test("validateScene: accepts a real scene and keeps its fields", () => {
  const scene = validateScene({ els: [
    { id: "a", kind: "rect", x: 0, y: 0, w: 160, h: 90, text: "App", path: "src/app", tag: "ui" },
    { id: "b", kind: "icon", gcp: "gcp:cloud_run", x: 200, y: 0, w: 76, h: 92 },
    { id: "e1", kind: "arrow", from: "a", to: "b", anim: true },
  ] });
  assert.equal(scene.els.length, 3);
  assert.equal(scene.els[0].path, "src/app");
  assert.equal(scene.els[1].gcp, "gcp:cloud_run", "a real GCP code is whitelisted");
});

test("validateScene: rejects unknown kinds, bad colours and dangling arrows", () => {
  assert.throws(() => validateScene({ els: [{ id: "x", kind: "iframe" }] }), /unknown kind/);
  assert.throws(() => validateScene({ els: [{ id: "a", kind: "rect" }, { id: "e", kind: "arrow", from: "a", to: "nope" }] }), /does not match any element/);
  // a colour that could smuggle markup into an SVG attribute is dropped, not kept
  const s = validateScene({ els: [{ id: "a", kind: "rect", stroke: 'url(#x)"onload="bad()' }] });
  assert.notEqual(s.els[0].stroke, 'url(#x)"onload="bad()');
});

test("validateScene: an invented icon code is dropped", () => {
  const s = validateScene({ els: [{ id: "a", kind: "icon", gcp: "gcp:not_a_real_product" }] });
  assert.equal(s.els[0].gcp, undefined, "only codes in the shipped catalogue survive");
});
