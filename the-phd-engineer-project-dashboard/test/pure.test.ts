import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, renderRich } from "../src/lib/markdown";
import { wrapSelection } from "../src/lib/mdInline";
import { markdownToHtml } from "../src/lib/mdToHtml";
import { sanitizeHtml, sanitizeSvg } from "../src/lib/sanitize";

/*
  Tests for the PURE logic — no DOM, no network, no framework.

  >>> WHY these two modules and not a browser suite: everything in this app was
  verified by clicking through it, which flaked constantly and still let two silent bugs
  reach the user — renderMarkdown breaking every hard-wrapped paragraph, and a card move
  that failed unnoticed. The modules below are where a regression is both LIKELY (they
  parse messy input) and EXPENSIVE (the sanitiser is the security boundary), and they are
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

/*
  Bold with italics inside. The standard prompt of every project has such a sentence, and it showed
  its asterisks: "**ONE card in *Working on it* at a time.**" (#card1298).
*/
const INLINE: [string, string][] = [
  ["**ONE card in *Working on it* at a time.** Then", "<strong>ONE card in <em>Working on it</em> at a time.</strong> Then"],
  ["*italic with **bold** inside*", "<em>italic with <strong>bold</strong> inside</em>"],
  ["***both***", "<em><strong>both</strong></em>"],
  ["**a** and **b**", "<strong>a</strong> and <strong>b</strong>"],
  ["_a note_, `_code_` and snake_case or __init__", "<em>a note</em>, <code>_code_</code> and snake_case or __init__"],
  ["`a*b` and `c*d`", "<code>a*b</code> and <code>c*d</code>"],
  ["**bold `code*` end**", "<strong>bold <code>code*</code> end</strong>"],
  ["2 * 3 * 4 and **not closed", "2 * 3 * 4 and **not closed"],
  ["**388 pass, 1 fail \\*, 50 skipped**", "<strong>388 pass, 1 fail *, 50 skipped</strong>"],
  ["**a*b**", "<strong>a*b</strong>"],
];
for (const [source, html] of INLINE) test(`markdown: ${source}`, () => {
  assert.equal(renderMarkdown(source), `<p>${html}</p>`);
  assert.equal(markdownToHtml(source), `<p>${html}</p>`, "text pasted into a document looks the same");
});

test("markdown: bold that runs over a line break keeps the italics inside it", () => {
  assert.equal(renderMarkdown("Passed → **move it to *UAT*\nin the same session**, with a note."),
    "<p>Passed → <strong>move it to <em>UAT</em> in the same session</strong>, with a note.</p>");
});

test("markdown: the text of a link is formatted, its address and a picture's name are not", () => {
  assert.match(renderMarkdown("[the **bold** one](https://example.com/a_b_c*d*)"),
    /<a href="https:\/\/example\.com\/a_b_c\*d\*"[^>]*>the <strong>bold<\/strong> one<\/a>/);
  assert.equal(renderMarkdown('![a "b" *c*](/api/x.png)'), '<p><img src="/api/x.png" alt="a &quot;b&quot; *c*"></p>');
});

test("markdown: a list item holds a quote, a second paragraph, a command and a list of its own", () => {
  assert.equal(renderMarkdown("1. one\n\n   > **A quote** that\n   > goes on\n2. two").replace(/\n/g, ""),
    "<ol><li><p>one</p><blockquote><strong>A quote</strong> that goes on</blockquote></li><li>two</li></ol>");
  assert.equal(renderMarkdown("- one\n  ```sh\n  cd app\n    make\n  ```\n- two").replace(/\n(?! )/g, "|"),
    "<ul>|<li>one|<pre><code>cd app\n  make</code></pre></li>|<li>two</li>|</ul>");
  for (const nested of ["- a\n  - b\n- c", "- a\n\t- b\n- c", "* a\n    * b\n* c"])
    assert.equal(renderMarkdown(nested).replace(/\n/g, ""), "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>");
});

test("markdown: steps with a line between them are one list, and text that is not indented ends it", () => {
  const html = renderMarkdown("1. one\n\n2. two\n\nAfter.").replace(/\n/g, "");
  assert.equal(html, "<ol><li>one</li><li>two</li></ol><p>After.</p>");
  assert.match(renderMarkdown("- one\nAfter."), /<\/ul>\n<p>After\.<\/p>/);
});

test("markdown: a number that opens a wrapped line stays in its sentence", () => {
  assert.equal(renderMarkdown("- The default is 90, the maximum\n  365. It also sets a date."), "<ul>\n<li>The default is 90, the maximum 365. It also sets a date.</li>\n</ul>");
  assert.equal(renderMarkdown("Arriving later in\n2026. None of that is here."), "<p>Arriving later in 2026. None of that is here.</p>");
  assert.match(renderMarkdown("Do this:\n1. Open it\n2. Save it"), /<p>Do this:<\/p>\n<ol>\n<li>Open it<\/li>\n<li>Save it/);
});

test("markdown: a step that follows text or a picture is still a step", () => {
  const text = (html: string) => html.replace(/<img [^>]*>/g, "[picture]").replace(/\n/g, "");
  assert.equal(text(renderMarkdown("1. Open it\n![pic](/x.png)\n2. Save it\n3. Close it")), '<ol><li>Open it</li></ol><p>[picture]</p><ol start="2"><li>Save it</li><li>Close it</li></ol>');
  assert.equal(text(renderMarkdown("1. Open it\nand sign in.\n2. Save it")), '<ol><li>Open it</li></ol><p>and sign in.</p><ol start="2"><li>Save it</li></ol>');
  assert.equal(text(renderMarkdown("4. Many\n\n```\nx\n```\n\n   The same\n5. Sync\n6. Open")), '<ol start="4"><li>Many</li></ol><pre><code>x</code></pre><p>The same</p><ol start="5"><li>Sync</li><li>Open</li></ol>');
  assert.match(text(renderMarkdown("1. One\n  2. Two\n  3. Three")), /<li>One<ol start="2"><li>Two<\/li><li>Three/);
  assert.equal(text(renderMarkdown("- One\n- It fits up to\n  2. No more")), "<ul><li>One</li><li>It fits up to 2. No more</li></ul>");
  assert.equal(text(renderMarkdown("1. One\n2. Two\n\nThe limit is\n365. It counts days.")), "<ol><li>One</li><li>Two</li></ol><p>The limit is 365. It counts days.</p>");
});

test("a pasted text follows the same rule for numbers", () => {
  assert.equal(markdownToHtml("Arriving later in\n2026. None of that is here."), "<p>Arriving later in 2026. None of that is here.</p>");
  assert.equal(markdownToHtml("1. One\n\n```\nx\n```\n\n2. Two\n3. Three\nand more\n4. Four"), '<ol><li>One</li></ol><pre><code>x</code></pre><ol start="2"><li>Two</li><li>Three</li></ol><p>and more</p><ol start="4"><li>Four</li></ol>');
  assert.equal(markdownToHtml("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
});

test("markdown: a list keeps the number it starts with", () => {
  assert.match(renderMarkdown("- 12. December: shipped"), /<ol start="12">\n<li>December: shipped/);
  assert.match(renderMarkdown("> 3. Click **Save**"), /<blockquote><ol start="3">\n<li>Click <strong>Save/);
  assert.match(renderMarkdown("1. One\n2. Two"), /^<ol>\n<li>One/);
  assert.equal(sanitizeHtml('<ol start="4" onclick="x"><li>a</li></ol><ol start="x"></ol><ul start="4"></ul>'), '<ol start="4"><li>a</li></ol><ol></ol><ul></ul>');
});

test("markdown: bold and italics are put around the words of a selection, not around the spaces at its ends", () => {
  const bold = ["**", "**", "bold"] as const;
  const wrap = (value: string, picked: string) => { const at = value.indexOf(picked); return wrapSelection(value, at, at + picked.length, bold); };
  assert.equal(wrap("Note: text", "Note: ").value, "**Note:** text");
  assert.match(renderMarkdown(wrap("Press Save now", " Save ").value), /Press <strong>Save<\/strong> now/);
  const { value, select } = wrap("Press Save now", " Save ");
  assert.equal(value.slice(...select), "Save", "the words stay selected");
  assert.equal(wrapSelection("a b", 1, 2, bold).value, "a **bold**b", "only a space was selected");
  assert.equal(wrapSelection("", 0, 0, bold).value, "**bold**");
  assert.equal(wrapSelection("  one\n  two", 0, 11, ["```\n", "\n```", "code"]).value, "```\n  one\n  two\n```", "a block of code keeps its indent");
});

test("markdown: \\\\| is a bar inside a table cell", () => {
  assert.match(renderMarkdown("| a | b |\n| --- | --- |\n| `x\\|y` | 2 |"), /<td><code>x\|y<\/code><\/td><td>2<\/td>/);
});

test("markdown: nothing in the source becomes a tag, an attribute or a script address", () => {
  for (const source of ["**<img src=x onerror=a>**", "\\<script>a</script>", "> - <svg onload=a>", "`<b>`", '[a](/x"onclick="a)',
    '![a" onerror="b](/x.png)', "[a](javascript:b)", "[**a**](data:text/html,b)", "\u00000\u0000 **a** \u00001\u0000"]) {
    const tags = renderMarkdown(source).match(/<[^>]*>/g) ?? [];
    for (const tag of tags) assert.match(tag, /^<\/?(p|strong|em|code|ul|li|blockquote|a|img)( (href|src|alt|target|rel)="[^"]*")*>$/, `${source} → ${tag}`);
    assert.doesNotMatch(tags.join(), /javascript:|data:|script|svg/i);
  }
});

test("markdown: a page of unfinished marks is read in moments", () => {
  const page = (unit: string) => unit.repeat(Math.ceil(100000 / unit.length));
  const pages = ["*", "*a **b ", "a**", "_x ", "[a](https://x", "`", "> ", "- ", "  - a\n", "1. a\n\n", "> - "].map(page);
  pages.push("a**b " + " _x".repeat(16000) + " " + "c* ".repeat(16000));
  for (const text of pages) {
    const started = performance.now();
    renderMarkdown(text);
    assert.ok(performance.now() - started < 2000, `${JSON.stringify(text.slice(0, 12))} took too long`);
  }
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
