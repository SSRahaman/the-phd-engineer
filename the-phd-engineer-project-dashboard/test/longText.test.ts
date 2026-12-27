/**
 * A long text costs time in step with its length (#card1565). One line of 40 KB of letters in a skill's file took
 * 2.6 seconds to check, a line of 2 MB would have taken two hours, and the server answers nobody meanwhile.
 *
 * >>> RULE: code that reads a person's or a file's text gets a line in `COSTLY`, with the text that is worst for it.
 * >>> WHY processor time and not the clock: on a busy computer the clock counts what other programs do.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPrompt } from "../src/lib/claude/transcript";
import { rewriteScreenshots } from "../src/lib/docs/images";
import { mapUploads } from "../src/lib/docs/download";
import { noteToDocx } from "../src/lib/docx";
import { csrfOk } from "../src/lib/auth/policy";
import { renderMarkdown } from "../src/lib/markdown";
import { looksLikeMarkdown, markdownToHtml } from "../src/lib/mdToHtml";
import { firstHeading, headingOf } from "../src/lib/noteDoc";
import { elements, replaceElements, stripTags, withoutEndSlashes } from "../src/lib/longText";
import { inferBenchFromApp } from "../src/lib/projectPaths";
import { sanitizeHtml } from "../src/lib/sanitize";
import { plain } from "../src/lib/search/text";
import { words } from "../src/lib/search/words";
import { checkSkillMd, looksSecret, missingLinks } from "../src/lib/skills/content";
import { globMatcher } from "../src/lib/skills/read";

/** `piece` repeated up to `size` characters. */
const run = (piece: string, size: number) => piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
const skillMd = (front: string, body: string) => new TextEncoder().encode(`---\nname: demo\ndescription: Does X.\n${front}\n---\n${body}`);
/** A line with a gap that a pattern reads twice, and a sign at the end that no `.` takes. */
const gap = (start: string) => (size: number) => `${start}${run(" ", size)}\u2028a\u2028`;

type Costly = [what: string, read: (text: string) => unknown, text: (size: number) => string, most?: number];
const COSTLY: Costly[] = [
  ["a skill's file: one line of letters", looksSecret, (n) => run("a", n), 2_000_000],
  ["a skill's file: starts of a signed token", looksSecret, (n) => run("eyJ-", n), 2_000_000],
  ["a skill's file: starts of an address", looksSecret, (n) => run("a://b:", n), 2_000_000],
  ["SKILL.md: a heading of signs", (t) => checkSkillMd("demo", skillMd("", t)), (n) => `# ${run("#", n)}\u0000`, 120_000],
  ["SKILL.md: a gap in the front matter", (t) => checkSkillMd("demo", skillMd(t, "# A")), (n) => `${gap("a: ")(n)}`, 120_000],
  ["SKILL.md: a gap one level down", (t) => checkSkillMd("demo", skillMd(t, "# A")), (n) => `m:\n ${gap("a: ")(n)}`, 120_000],
  ["SKILL.md: links that never end", (t) => missingLinks([{ path: "SKILL.md", text: t }], []), (n) => run("](", n)],
  ["the file pattern of a search", (t) => globMatcher("*a*a*a*a*a*a*b")(t), (n) => run("a", n)],
  ["the file pattern of a search, with folders", (t) => globMatcher("**a**a**a**a**a**b")(t), (n) => run("a/", n)],
  ["Markdown: a heading with a gap", renderMarkdown, gap("#")],
  ["Markdown: a list with a gap", renderMarkdown, gap("-")],
  ["Markdown: open links", renderMarkdown, (n) => run("[a](", n)],
  // An address is read for 2,000 characters at most (`TARGET` in markdown.ts), so this one is in step but not cheap.
  ["Markdown: open addresses", renderMarkdown, (n) => run("![a](/", n), 100_000],
  ["Markdown: open signs", renderMarkdown, (n) => run("**a _b ", n)],
  ["pasted Markdown: empty lines", looksLikeMarkdown, (n) => run("\n", n)],
  ["pasted Markdown: bars", looksLikeMarkdown, (n) => run("|", n)],
  ["pasted Markdown: a heading with a gap", markdownToHtml, gap("#")],
  ["pasted Markdown: a table line", (t) => markdownToHtml(`|a|b|\n${t}`), (n) => `${run("-", n)}x`],
  ["HTML: open tags", sanitizeHtml, (n) => run("<a ", n)],
  ["HTML: one long name", sanitizeHtml, (n) => `<${run("a", n)}`],
  ["HTML: open style blocks", sanitizeHtml, (n) => run("<style", n)],
  ["a page's heading: never closed", firstHeading, (n) => run("<h1>", n)],
  ["a page's heading: open tags", firstHeading, (n) => run("<h1 ", n)],
  ["a page's name: open tags", (t) => headingOf({ id: "p", html: t }), (n) => run("<", n)],
  ["a page as a Word file: open tags", (t) => noteToDocx({ title: "Note", tabs: [{ title: "Tab", pages: [t] }] }), (n) => run("<a ", n)],
  ["a page as a Word file: quotes", (t) => noteToDocx({ title: "Note", tabs: [{ title: "Tab", pages: [t] }] }), (n) => `<a ${run('"', n)}`],
  ["a page as a Word file: ends without a start", (t) => noteToDocx({ title: "Note", tabs: [{ title: "Tab", pages: [t] }] }), (n) => "<b>".repeat(2000) + run("</i>", n), 4_000_000],
  ["a prompt: blocks that never end", cleanPrompt, (n) => run("<command-args>", n)],
  ["a prompt: commands that never end", cleanPrompt, (n) => run("<command-name>", n)],
  ["a page's pictures: open names", (t) => rewriteScreenshots({ content: t, kind: "dev" }, [], () => ""), (n) => run("![a", n)],
  ["a page's pictures: open addresses", (t) => rewriteScreenshots({ content: t, kind: "dev" }, [], () => ""), (n) => run("![a](b", n)],
  ["a page's uploads", (t) => mapUploads(t, () => ""), (n) => run("![a", n)],
  ["a text for the search", (t) => plain(t, 80_000), (n) => run("<!--a", n)],
  // `words` reads six times its limit at most, so each of these is read whole.
  ["a body for the search: quotes", (t) => words(t, 80_000), (n) => run("> ", n)],
  ["a body for the search: a line of dashes and a letter", (t) => words(t, 80_000), (n) => `${run("-", n)}a`],
  ["a body for the search: bars", (t) => words(t, 80_000), (n) => run("|", n)],
  ["a body for the search: open links", (t) => words(t, 80_000), (n) => run("[a](", n), 100_000],
  ["a body for the search: open signs", (t) => words(t, 80_000), (n) => run("**a _b ", n)],
  ["a body for the search: empty lines", (t) => words(t, 80_000), (n) => run("\n ", n)],
  ["a folder's name", inferBenchFromApp, (n) => `${run("/", n)} `],
  ["the address a request names as its origin", (t) => csrfOk(new Headers({ origin: t }), ["https://a.example"]), (n) => `${run("/", n)}x`],
];

/** Processor time in milliseconds, the least of up to three runs: the first one also pays for compiling. */
function cost(read: () => unknown): number {
  let least = Infinity;
  for (let i = 0; i < 3 && least > 20 && (i === 0 || least < 1000); i++) {
    const from = process.cpuUsage();
    read();
    const used = process.cpuUsage(from);
    least = Math.min(least, (used.user + used.system) / 1000);
  }
  return least;
}

for (const [what, read, text, most = 400_000] of COSTLY) {
  test(`long text: ${what}`, () => {
    // The short text comes first: a pattern that is out of step fails there in seconds, and not after hours.
    const short = text(40_000);
    const few = cost(() => read(short));
    assert.ok(few < 250, `40 KB took ${few.toFixed(0)} ms`);
    const long = text(most);
    const many = cost(() => read(long));
    assert.ok(many < 1000, `${most / 1000} KB took ${many.toFixed(0)} ms`);
  });
}

/*
  The same is found as before. Each line holds the pattern that was replaced and the pieces it looks for; thousands of
  short texts are made of them and read both ways.
*/
const TOKEN = "Abc_def-Ghi_jkl0";
/** The file pattern as it was read until #card1565. */
const asRegExp = (glob: string): RegExp => new RegExp(`^${glob.replace(/\*\*\/?|[\s\S]/g, (p) =>
  p.startsWith("**") ? ".*" : p === "*" ? "[^/]*" : p === "?" ? "[^/]" : p.replace(/[.+^${}()|[\]\\]/g, "\\$&"))}$`, "i");
type Same = [what: string, now: (text: string) => unknown, before: (text: string) => unknown, pieces: string[]];
const SAME: Same[] = [
  ["a signed token", looksSecret, (t) => /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/.test(t),
    ["eyJ", TOKEN, ".", ".eyJ", "-", " ", "x", `eyJ${TOKEN}.`, `.${TOKEN}`, `eyJ${TOKEN}.eyJ${TOKEN}`]],
  ["an address with a password", looksSecret, (t) => /[a-z][a-z0-9+.-]*:\/\/[^\s:/@]{1,64}:[^\s:/@]{8,}@[A-Za-z0-9.-]+/.test(t),
    ["a", "https", "://", "1", "A", "://user", ":longpassword", "@host.example", "://user:longpassword", " ", "/", "@", ":"]],
  ["tags", (t) => stripTags(t), (t) => t.replace(/<[^>]+>/g, " "), ["<", ">", "<b>", "</b>", "a", "<>", " "]],
  ["blocks with their content", (t) => replaceElements(t, /<(script|style)/gi, () => ""), (t) => t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ""),
    ["<script", "<STYLE>", "</script>", "</Style>", "<", "</scr", "ipt>", "x", ">"]],
  ["what stands in a block", (t) => [...elements(t, /<(a|b)>/g)].map((e) => e.inner), (t) => [...t.matchAll(/<(a|b)>([\s\S]*?)<\/\1>/g)].map((m) => m[2]),
    ["<a>", "</a>", "<b>", "</b>", "x", "<", "\n"]],
  ["slashes at the end", withoutEndSlashes, (t) => t.replace(/[/\\]+$/, ""), ["/", "\\", "a", " ", "\n"]],
  ...["*.md", "**/*.py", "a/**", "**a*b", "*a?b*", "a/*b", "**/a/**/b", "A.*", "?", "(a|b)+"].map((glob): Same =>
    [`files that fit ${glob}`, globMatcher(glob), (t) => asRegExp(glob).test(t), ["a", "b", "/", ".md", ".py", "A", ".", "(a|b)+", "x"]]),
];

for (const [what, now, before, pieces] of SAME) {
  test(`the same is found: ${what}`, () => {
    let seed = 1;
    const next = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
    const answers = new Set<string>();
    for (let i = 0; i < 4000; i++) {
      const text = Array.from({ length: 1 + next(6) }, () => pieces[next(pieces.length)]).join("");
      const answer = JSON.stringify(now(text));
      assert.equal(answer, JSON.stringify(before(text)), JSON.stringify(text));
      answers.add(answer);
    }
    assert.ok(answers.size > 1, "the texts reach more than one answer");
  });
}
