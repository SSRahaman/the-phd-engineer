import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  `<ref>` in Markdown is a word, not a tag (#card1660).

  >>> WHY: Claude writes cards and rules in Markdown. The cleaner for HTML read them as well, before they were stored:
  "run `git clone <url>`" was kept as "run `git clone `", and from `<style>` to `</style>` whole steps of a card were gone
  for good. A rule of the SOP lost the same words on its way to Claude and into `.phd/SOP.md`.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-angle-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-angle-brackets";
delete process.env.PHD_AUTH;
delete process.env.PHD_MODE;
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_PUBLIC_URL;

const { cardText } = await import("../src/lib/sanitize");
const { editorHtml, renderRich } = await import("../src/lib/markdown");
const { getStore, resetStores } = await import("../src/lib/store");
const { agentBriefing, sopHashOf } = await import("../src/lib/agentBriefing");
const { standingRules } = await import("../src/lib/standingRules");
const { buildBriefing } = await import("../src/lib/briefing");
const cards = await import("../src/app/api/cards/route");
const card = await import("../src/app/api/cards/[id]/route");
const feedback = await import("../src/app/api/cards/[id]/feedback/route");
const connections = await import("../src/app/api/projects/[id]/connections/route");
const template = await import("../src/app/api/projects/[id]/template/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const TEXTS = [
  "Clone it with `git clone <url>` and run `phd link --project <ref>`.",
  "`load<T>(id: string): Promise<Array<T>>` returns a `Map<string, number>`.",
  "See <https://example.com/a>.",
  "In `head` a `<style>` tag is missing.\n\n1. Add it\n2. Close it with `</style>`\n3. Look at the page",
  "| Address | Answer |\n|---|---|\n| `/orders/<id>` | one<br>order |",
  "a < b and c > d",
];
const project = async (name: string) => (await getStore()).createProject({ name, slug: name.toLowerCase().replace(/ /g, "-") });
const send = (method: string, body: unknown) => new Request("http://localhost/api", { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });

test("Markdown is stored as it was typed, and HTML is cleaned as before", () => {
  for (const text of TEXTS) assert.equal(cardText(text), text);
  assert.equal(cardText('<p onclick="bad()">Run <code>&lt;ref&gt;</code><script>bad()</script></p>'), "<p>Run <code>&lt;ref&gt;</code></p>");
  assert.equal(cardText("a".repeat(50_000)).length, 50_000, "whole: the route refuses what is too long (tooLong.test.ts)");
});

test("a body that is no text is not stored: a list in its place kept the whole board from opening", async () => {
  const store = await getStore();
  const p = await project("Harbour list");
  const [board] = await store.listBoards(p.id), [lane] = await store.listColumns(board.id);
  for (const body of [["one", "two"], { one: 1 }, 7, true]) {
    const made = await (await cards.POST(send("POST", { columnId: lane.id, title: "Orders", body }))).json();
    assert.ok(!made.body, JSON.stringify(made.body));
    assert.ok(!(await (await card.PATCH(send("PATCH", { body }), at(made.id))).json()).body, JSON.stringify(body));
    assert.equal((await feedback.POST(send("POST", { note: body }), at(made.id))).status, 400, JSON.stringify(body));
  }
});

test("no text brings a program into the page or the editor, wherever it stands", () => {
  for (const bad of ["<script>bad()</script>", '<img src=x onerror="bad()">', '<svg onload="bad()">', '<a href="javascript:bad()">x</a>', '<iframe src="https://example.com"></iframe>', "<style>*{display:none}</style>"]) {
    for (const text of [bad, `Words first ${bad}`, `\`code\` ${bad}`, `- ${bad}`, `| a |\n|---|\n| ${bad} |`, `<p>${bad}</p>`, `<p>x</p>\n\n${bad}`]) {
      for (const html of [renderRich(cardText(text)), editorHtml(cardText(text))])
        assert.doesNotMatch(html, /<(?:script|svg|iframe|style)|<[^>]+\son\w+=|<a [^>]*javascript:/i, text);
    }
  }
});

test("a card and a note on it keep their words through the routes, and the prompt has them", async () => {
  const store = await getStore();
  const p = await project("Harbour shop");
  const [board] = await store.listBoards(p.id), [lane] = await store.listColumns(board.id);
  for (const body of TEXTS) {
    const made = await (await cards.POST(send("POST", { columnId: lane.id, title: "Orders", body }))).json();
    assert.equal(made.body, body);
    assert.equal((await (await card.PATCH(send("PATCH", { body: `${body} More.` }), at(made.id))).json()).body, `${body} More.`);
    assert.equal((await feedback.POST(send("POST", { note: body }), at(made.id))).status, 201);
    assert.ok((await store.listCardMoves(made.id)).some((m) => m.note === body), body);
    const { prompt } = await (await template.GET(new Request(`http://localhost/api?item=%23${made.ref}`, { headers: { "sec-fetch-site": "same-origin" } }), at(p.id))).json();
    assert.ok(prompt.includes(`${body} More.`.replace(/\s+/g, " ")), prompt);
  }
});

test("a rule reaches Claude and the file of the rules whole, and only such a project writes its file again", async () => {
  const store = await getStore();
  const rule = "Name the branch `fix/<card>-<word>` and never write `Array<string>` by hand.";
  const p = await project("Harbour office");
  await store.addSopStep({ projectId: p.id, text: rule });
  await store.addMemory({ projectId: p.id, content: "The key is `orders/<id>/lines`.", author: "ai" });
  const brief = (await agentBriefing(p.id))!;
  for (const text of [brief.text, brief.sopMarkdown, brief.digest, (await buildBriefing(p.id))!.markdown]) assert.ok(text.includes(rule), text);
  assert.ok(brief.text.includes("orders/<id>/lines"));
  // A computer writes `.phd/SOP.md` again when the number changes. `standingRules.test.ts` holds the number of a rule without a tag.
  const before = createHash("sha256").update([p.name, p.ref, ...standingRules(p)].join("\u0001")).update(`${rule}\u0000\u0000\u0001`).digest("hex").slice(0, 16);
  assert.notEqual(sopHashOf([{ text: rule, dirRef: null, skillRef: null }], p), before);
});

test("Claude reads what a person saved in the editor as the page shows it: `<url>`, not `&lt;url&gt;`", async () => {
  const store = await getStore();
  const p = await project("Harbour editor"), other = await project("Harbour till");
  await store.updateProject(p.id, { framework: "frappe" });
  const saved = "<p>Run <code>git clone &lt;url&gt;</code> &amp; wait.</p><p>In HTML it is <code>&amp;lt;</code>.</p>", read = /Run git clone <url> & wait\. In HTML it is &lt; ?\./;
  const [board] = await store.listBoards(p.id), [lane] = await store.listColumns(board.id);
  const made = await (await cards.POST(send("POST", { columnId: lane.id, title: "Orders", body: saved }))).json();
  await feedback.POST(send("POST", { note: saved }), at(made.id));
  await store.addSopStep({ projectId: p.id, text: saved });
  await store.addSopStep({ projectId: p.id, text: "<br><strong>Look</strong> at the page." });
  await connections.POST(send("POST", { app: "shop", connectedId: other.id, note: saved }), at(p.id));
  const { prompt } = await (await template.GET(new Request(`http://localhost/api?item=%23${made.ref}`, { headers: { "sec-fetch-site": "same-origin" } }), at(p.id))).json();
  const brief = (await agentBriefing(p.id))!, context = (await buildBriefing(p.id, "shop"))!.markdown;
  for (const text of [prompt, brief.text, brief.sopMarkdown, brief.digest, context, /shares: .*/.exec(context)![0]]) assert.match(text.replace(/\s+/g, " "), read);
  assert.match(brief.text, /\n2\. Look at the page\./, "a tag at the start of a rule is one too");
});

test("phd tells HTML from Markdown by the same sign, for the copy it keeps on a computer", () => {
  const sign = (file: string) => /^const HTML_START = (.+);$/m.exec(readFileSync(new URL(file, import.meta.url), "utf8"))?.[1];
  assert.ok(sign("../src/lib/sanitize.ts"));
  assert.equal(sign("../../the-phd-engineer/lib/offlineBrief.mjs"), sign("../src/lib/sanitize.ts"));
});

test("what two projects share keeps its words", async () => {
  const a = await project("Harbour bench"), b = await project("Harbour backend");
  await (await getStore()).updateProject(a.id, { framework: "frappe" });
  const made = await (await connections.POST(send("POST", { app: "shop", connectedId: b.id, note: "GET /orders/<id>" }), at(a.id))).json();
  assert.equal(made.note, "GET /orders/<id>");
  assert.ok((await buildBriefing(a.id, "shop"))!.markdown.includes("shares: GET /orders/<id>"));
});
