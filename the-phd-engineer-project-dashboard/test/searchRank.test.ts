import { test } from "node:test";
import assert from "node:assert/strict";
import { fold, foldWithMap, plain, cut, unstorable, parseQuery, isWordUnit, QUERY_MAX, TOKENS_MAX, TOKEN_MAX } from "@/lib/search/text";
import { prepare, rank, score, matchClass, isSearchKind, SEARCH_KINDS, WEIGHT, type SearchItem, type SearchKind } from "@/lib/search/rank";
import { snippet, highlight, mergeRanges, SNIPPET_MAX, type Excerpt } from "@/lib/search/snippet";

/*
  The pure half of the workspace search (docs/designs/search.md): folding, plain text, the query,
  the score, the order, the excerpt. Nothing here touches a store.

  Characters that cannot be seen are built from their numbers, never typed: a test file with an
  invisible character in it cannot be reviewed.
*/
const ch = (...codes: number[]) => String.fromCodePoint(...codes);
const ACUTE = ch(0x301);          // a combining accent
const RLO = ch(0x202e);           // right-to-left override
const LRI = ch(0x2066);           // left-to-right isolate
const NUL = ch(0);
const LINE_SEP = ch(0x2028);
const EMOJI = ch(0x1f600);        // one character, two UTF-16 units
const FINAL_SIGMA = ch(0x3c2), SIGMA = ch(0x3c3), CAP_SIGMA = ch(0x3a3);

let n = 0;
function item(over: Partial<SearchItem> & { title: string }): SearchItem {
  n++;
  return { kind: "note", id: `i${n}`, ref: null, body: "", projectId: null, url: `/x/${n}`, updatedAt: "2026-01-01T00:00:00.000Z", ...over };
}
const q = (s: string) => { const r = parseQuery(s); assert.ok(r, `query "${s}" should parse`); return r; };
const order = (items: SearchItem[], query: string) => rank(items.map(prepare), q(query)).map((r) => r.item.title);

/** A small deterministic generator, so a failing case can be run again. */
function rng(seed: number) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }

// ── folding ─────────────────────────────────────────────────────────────────────────────────────

test("fold: case and accents go, both ways", () => {
  assert.equal(fold("Café"), "cafe");
  assert.equal(fold("ÉCOLE"), "ecole");
  assert.equal(fold("e" + ACUTE + "cole"), "ecole", "a combining accent typed as its own character");
  assert.equal(fold("İstanbul"), "istanbul", "a capital dotted I lower-cases to i plus a combining dot");
  assert.equal(fold("ﬁle"), "file", "a ligature is its letters");
  assert.equal(fold("ＡＢＣ１"), "abc1", "full-width forms are the plain ones");
  assert.equal(fold("Deploy-CHECKLIST_v2"), "deploy-checklist_v2", "punctuation is kept: tokens are split later");
});

test("fold: both Greek sigmas are one letter, wherever they stand", () => {
  const word = "ΟΔΟ" + CAP_SIGMA;
  assert.equal(fold(word), fold("οδο" + FINAL_SIGMA));
  assert.equal(fold(word), fold("οδο" + SIGMA));
  assert.equal(fold(word + " " + word), fold(word) + " " + fold(word));
});

test("fold: a string folds to the folds of its pieces (what makes a highlight land right)", () => {
  const pool = ["a", "Z", " ", "é", "İ", "ﬁ", "ß", CAP_SIGMA, FINAL_SIGMA, ACUTE, EMOJI, "日", "-", "1", "Ñ", "Ǆ"];
  const next = rng(20261216);
  for (let round = 0; round < 300; round++) {
    let s = "";
    for (let i = 0, len = 1 + Math.floor(next() * 24); i < len; i++) s += pool[Math.floor(next() * pool.length)];
    const cutAt = Math.floor(next() * (s.length + 1));
    // Cut only between characters, never inside a surrogate pair.
    const at = cutAt > 0 && cutAt < s.length && s.charCodeAt(cutAt) >= 0xdc00 && s.charCodeAt(cutAt) <= 0xdfff ? cutAt - 1 : cutAt;
    assert.equal(fold(s), fold(s.slice(0, at)) + fold(s.slice(at)), JSON.stringify(s));
    const map = foldWithMap(s);
    assert.equal(map.folded, fold(s), "the mapped fold is the same fold");
    assert.equal(map.start.length, map.folded.length);
    assert.equal(map.end.length, map.folded.length);
    for (let k = 0; k < map.folded.length; k++) {
      assert.ok(map.start[k] >= 0 && map.end[k] <= s.length && map.end[k] > map.start[k]);
      if (k) assert.ok(map.start[k] >= map.start[k - 1], "positions never go backwards");
    }
  }
});

test("foldWithMap: a match inside a ligature covers the whole character; an accent is covered with its letter", () => {
  const lig = foldWithMap("a ﬁle");
  const at = lig.folded.indexOf("il");
  assert.deepEqual([lig.start[at], lig.end[at + 1]], [2, 4], "\"il\" starts inside the ligature and ends on the l");
  const acc = foldWithMap("cafe" + ACUTE + " bar");
  const e = acc.folded.indexOf("cafe");
  assert.deepEqual([acc.start[e], acc.end[e + 3]], [0, 5], "the e ends after its accent");
  assert.equal(acc.folded, "cafe bar");
  // A letter outside the basic plane is two units long; its end is after both.
  const bold = foldWithMap(ch(0x1d400) + "b");
  assert.deepEqual([bold.folded, bold.start, bold.end], ["ab", [0, 2], [2, 3]]);
});

test("isWordUnit: letters and digits in any script; not punctuation, not past the ends", () => {
  const s = "a1 é-日" + EMOJI;
  assert.deepEqual([...s].length, 7);
  assert.deepEqual([0, 1, 2, 3, 4, 5, -1, 99].map((i) => isWordUnit(s, i)), [true, true, false, true, false, true, false, false]);
});

// ── plain text ──────────────────────────────────────────────────────────────────────────────────

test("plain: tags go, words on both sides of a block end stay apart, text that only looks like a tag stays", () => {
  assert.equal(plain("<p>First</p><p>Second <b>bold</b></p>"), "First Second bold");
  assert.equal(plain("a<br>b<br/>c"), "a b c");
  assert.equal(plain("<!-- hidden -->shown"), "shown");
  assert.equal(plain("if a < b and c > d then"), "if a < b and c > d then", "Markdown that compares is not a tag");
  assert.equal(plain("x <3 y"), "x <3 y");
});

test("plain: entities are decoded once, after the tags, and the result is text", () => {
  assert.equal(plain("Tom &amp; Jerry &lt;3"), "Tom & Jerry <3");
  assert.equal(plain("&amp;lt;b&amp;gt;"), "&lt;b&gt;", "decoded once, not twice");
  assert.equal(plain("&lt;script&gt;alert(1)&lt;/script&gt;"), "<script>alert(1)</script>", "it is text now; nobody parses it again");
  assert.equal(plain("&#65;&#x42;&#0;&#xD800;&#9999999;"), "AB", "a number that is no character becomes a space");
  assert.equal(plain("a&nbsp;&nbsp;b"), "a b");
});

test("plain: no control character and no direction override gets out; white space is one space", () => {
  const dirty = `safe${RLO}gpj.exe${LRI} line${LINE_SEP}two${NUL}\tend\r\n  x`;
  const out = plain(dirty);
  assert.equal(out, "safe gpj.exe line two end x");
  for (const c of out) {
    const code = c.codePointAt(0)!;
    assert.ok(code >= 0x20 && !(code >= 0x7f && code <= 0x9f), `control ${code.toString(16)}`);
    assert.ok(!(code >= 0x202a && code <= 0x202e) && !(code >= 0x2066 && code <= 0x2069) && code !== 0x2028 && code !== 0x2029 && code !== 0xfeff);
  }
  assert.equal(plain(String.fromCodePoint(0x26, 0x23, 0x78, 0x32, 0x30, 0x32, 0x45, 0x3b) + "x"), "x", "an override written as an entity is removed too");
});

test("unstorable: half an emoji and a zero byte are found in a JSON text, a whole emoji is none, and SQLite keeps all of them", () => {
  const half = JSON.stringify({ a: "half \ud83d" }), low = JSON.stringify(["\udc00 low"]), zero = JSON.stringify("zero \u0000"), python = '{"a":"\\uD83D\\uDE42 \\u00e9"}';
  const typed = JSON.stringify({ a: "the letters \\ud83d and \\u0000, typed", [EMOJI]: EMOJI }), split = '"\\ud83d\\\\\\ude00"';   // a backslash between two halves
  for (const [text, firestore, postgres] of [[half, "half an emoji", "half an emoji"], [low, "half an emoji", "half an emoji"], [split, "half an emoji", "half an emoji"], [zero, null, "a zero byte"], [python, null, null], [typed, null, null]] as const) {
    JSON.parse(text);
    assert.deepEqual(["firestore", "postgres", "sqlite", "memory"].map((backend) => unstorable(text, backend)), [firestore, postgres, null, null], text);
  }
  const long = JSON.stringify({ content: `${"word ".repeat(200_000)}${EMOJI}\\` }), t0 = Date.now();
  assert.equal(unstorable(long, "firestore"), null);
  assert.ok(Date.now() - t0 < 50, "a megabyte without such an escape is only looked through once");
});

test("plain: bounded, never half a character, and anything that is not a string is empty", () => {
  assert.equal(plain("x".repeat(10_000)).length, 4000);
  assert.equal(plain("abcdef", 3), "abc");
  assert.equal(plain("ab" + EMOJI + "cd", 3), "ab", "the cut does not leave half an emoji");
  assert.equal(cut("ab" + EMOJI, 4), "ab" + EMOJI);
  for (const v of [null, undefined, 7, {}, [], ""]) assert.equal(plain(v), "");
  const huge = "<p>" + "word ".repeat(200_000) + "</p>";
  const t0 = Date.now();
  assert.equal(plain(huge).length <= 4000, true);
  assert.ok(Date.now() - t0 < 500, "a megabyte of content is not read to the end");
  assert.equal(plain("<i></i>".repeat(5000) + "tail"), "", "what lies past six times the limit is not read at all");
});

// ── the query ───────────────────────────────────────────────────────────────────────────────────

test("parseQuery: words, folded, each once; nothing to look for is null", () => {
  assert.deepEqual(q("  Deploy   CHECKLIST deploy "), { phrase: "deploy checklist", tokens: ["deploy", "checklist"], ref: null });
  assert.deepEqual(q("café_au-lait v0.2").tokens, ["cafe", "au", "lait", "v0", "2"]);
  for (const bad of ["", "   ", "#", "?!...", "--", null, undefined, 5, {}, ["a"]]) assert.equal(parseQuery(bad), null, JSON.stringify(bad));
});

test("parseQuery: bounded whatever is pasted", () => {
  const many = q(Array.from({ length: 40 }, (_, i) => `w${i}`).join(" "));
  assert.equal(many.tokens.length, TOKENS_MAX);
  assert.equal(q("x".repeat(500)).tokens[0].length, TOKEN_MAX);
  const long = q("a ".repeat(QUERY_MAX) + "needle");
  assert.ok(!long.tokens.includes("needle"), "nothing past QUERY_MAX characters is read");
});

test("parseQuery: a ref is recognised with or without the #, in any case, and only alone", () => {
  assert.equal(q("#task34").ref, "task34");
  assert.equal(q("TASK34").ref, "task34");
  assert.equal(q(" #Proj7 ").ref, "proj7");
  assert.equal(q("#bug1").ref, "bug1");
  for (const not of ["task 34", "#task34 urgent", "34", "#t1", "task", "#task34x"]) assert.equal(q(not).ref, null, not);
});

// ── the score ───────────────────────────────────────────────────────────────────────────────────

test("matchClass: whole word, start of a word, inside a word, not there", () => {
  assert.equal(matchClass("the card moved", "card"), 3);
  assert.equal(matchClass("cardboard", "card"), 2);
  assert.equal(matchClass("discard", "card"), 1);
  assert.equal(matchClass("discard the card", "card"), 3, "a later, better occurrence is found");
  assert.equal(matchClass("nothing", "card"), 0);
  assert.equal(matchClass("re-card", "card"), 3, "a hyphen is a word boundary");
});

test("rank: whole word, then start of a word, then inside a word", () => {
  const items = [item({ title: "Discard pile" }), item({ title: "Cardboard box" }), item({ title: "Card" })];
  assert.deepEqual(order(items, "card"), ["Card", "Cardboard box", "Discard pile"]);
  // The same with nothing else to tell them apart: no title starts with the word, and the
  // alphabet would put them the other way round.
  const plainOnes = [item({ title: "A discard" }), item({ title: "Mid cardboard" }), item({ title: "Zed card" })];
  assert.deepEqual(order(plainOnes, "card"), ["Zed card", "Mid cardboard", "A discard"]);
});

test("rank: a title outranks a body, for any number of words", () => {
  for (let words = 1; words <= TOKENS_MAX; words++) {
    const query = Array.from({ length: words }, (_, i) => `w${i}x`).join(" ");
    const weakestTitle = item({ title: Array.from({ length: words }, (_, i) => `zzw${i}xzz`).reverse().join(" ") });
    const strongestBody = item({ title: "Other", body: query });
    assert.deepEqual(order([strongestBody, weakestTitle], query), [weakestTitle.title, "Other"], `${words} words`);
  }
});

test("rank: every word must be found — in the title, the ref or the body", () => {
  const both = item({ title: "Deploy checklist" });
  const split = item({ title: "Deploy", body: "the checklist is below" });
  const one = item({ title: "Deploy notes" });
  assert.deepEqual(order([one, split, both], "deploy checklist"), ["Deploy checklist", "Deploy"]);
  assert.equal(score(prepare(one), q("deploy checklist")), 0);
  assert.deepEqual(order([one, split, both], "deploy checklist missing"), []);
});

test("rank: the exact ref comes first, even against a title that says the same", () => {
  const card = item({ kind: "card", title: "Fix login", ref: "task34" });
  const mention = item({ title: "task34", body: "see #task34" });
  const near = item({ kind: "card", title: "Other card", ref: "task345" });
  assert.deepEqual(order([mention, near, card], "#task34"), ["Fix login", "task34", "Other card"]);
  assert.deepEqual(order([mention, near, card], "TASK34")[0], "Fix login", "without the #, in capitals");
  assert.ok(score(prepare(card), q("#task34")) >= WEIGHT.exactRef);
  assert.ok(score(prepare(near), q("#task34")) < WEIGHT.exactRef, "a longer ref is not the exact one");
  assert.deepEqual(order([card], "#task3"), ["Fix login"], "a ref being typed already finds its card");
  assert.equal(prepare(item({ title: "t", ref: "#Proj7" })).refF, "proj7", "a ref stored with its # is the same ref");
});

test("rank: the whole phrase in a title beats the same words apart", () => {
  // Dated so that the tie-break alone would give the opposite order.
  const apart = item({ title: "Checklist for the next deploy", updatedAt: "2026-04-01T00:00:00.000Z" });
  const phrase = item({ title: "Our deploy checklist", updatedAt: "2026-03-01T00:00:00.000Z" });
  const starts = item({ title: "Deploy checklist for Friday", updatedAt: "2026-02-01T00:00:00.000Z" });
  const exact = item({ title: "Deploy Checklist", updatedAt: "2026-01-01T00:00:00.000Z" });
  assert.deepEqual(order([apart, phrase, starts, exact], "deploy checklist"), ["Deploy Checklist", "Deploy checklist for Friday", "Our deploy checklist", "Checklist for the next deploy"]);
});

test("rank: accents and case never matter, in the query or in the text", () => {
  const items = [item({ title: "Café menu" }), item({ title: "CAFE hours" }), item({ title: "Tea" })];
  assert.equal(order(items, "cafe").length, 2);
  assert.equal(order(items, "CAFÉ").length, 2);
  assert.equal(order([item({ title: "İstanbul office" })], "istanbul").length, 1);
});

test("rank: ties go to the newest, then the title, then the id — the same list every time", () => {
  const old = item({ title: "Plan", updatedAt: "2026-01-01T00:00:00.000Z" });
  const fresh = item({ title: "Plan", updatedAt: "2026-06-01T00:00:00.000Z" });
  const undated = item({ title: "Plan", updatedAt: null });
  const ranked = rank([old, undated, fresh].map(prepare), q("plan")).map((r) => r.item.id);
  assert.deepEqual(ranked, [fresh.id, old.id, undated.id], "newest first; no date last");

  const many = Array.from({ length: 40 }, (_, i) => item({ title: i % 2 ? "Plan B" : "Plan A", updatedAt: `2026-01-0${1 + (i % 3)}T00:00:00.000Z`, kind: SEARCH_KINDS[i % 2] }));
  const want = rank(many.map(prepare), q("plan")).map((r) => r.item.id);
  const next = rng(7);
  for (let round = 0; round < 20; round++) {
    const shuffled = [...many].sort(() => next() - 0.5);
    assert.deepEqual(rank(shuffled.map(prepare), q("plan")).map((r) => r.item.id), want, "the order does not depend on the order read");
  }
});

test("rank: the kinds filter and the project filter", () => {
  const p = item({ kind: "project", id: "p1", title: "Alpha plan", projectId: null });
  const inP = item({ kind: "card", title: "Alpha plan card", projectId: "p1" });
  const other = item({ kind: "card", title: "Alpha plan elsewhere", projectId: "p2" });
  const loose = item({ kind: "abbreviation", title: "Alpha plan abbr", projectId: null });
  const all = [p, inP, other, loose].map(prepare);
  const ids = (f: Parameters<typeof rank>[2]) => rank(all, q("alpha plan"), f).map((r) => r.item.id).sort();
  assert.deepEqual(ids({}), [p.id, inP.id, other.id, loose.id].sort());
  assert.deepEqual(ids({ kinds: new Set<SearchKind>(["card"]) }), [inP.id, other.id].sort());
  assert.deepEqual(ids({ kinds: new Set<SearchKind>() }), [p.id, inP.id, other.id, loose.id].sort(), "an empty set is no filter");
  assert.deepEqual(ids({ projectId: "p1" }), [p.id, inP.id].sort(), "the project itself and what belongs to it; nothing without a project");
  assert.deepEqual(ids({ projectId: "p1", kinds: new Set<SearchKind>(["project"]) }), [p.id]);
  assert.deepEqual(ids({ projectId: "nope" }), []);
});

test("isSearchKind: only the listed kinds", () => {
  for (const k of SEARCH_KINDS) assert.ok(isSearchKind(k));
  for (const k of ["", "cards", "Card", "user", "token", "trash", null, 3, {}]) assert.ok(!isSearchKind(k));
  assert.equal(new Set(SEARCH_KINDS).size, SEARCH_KINDS.length);
});

// ── excerpts ────────────────────────────────────────────────────────────────────────────────────

/** Every excerpt, whatever made it: ranges sorted, apart, inside the text, and no unsafe character. */
function sound(e: Excerpt, words: string[]): void {
  let last = -1;
  for (const [a, b] of e.ranges) {
    assert.ok(a > last && b > a && b <= e.text.length, `range ${a}-${b} in ${e.text.length}`);
    last = b;
    const marked = fold(e.text.slice(a, b));
    assert.ok(words.some((w) => marked.includes(w) || w.includes(marked)), `"${e.text.slice(a, b)}" is not one of ${words}`);
  }
  for (let i = 0; i < e.text.length; i++) {
    const c = e.text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) { const d = e.text.charCodeAt(i + 1); assert.ok(d >= 0xdc00 && d <= 0xdfff, "half a character at " + i); i++; }
    else assert.ok(!(c >= 0xdc00 && c <= 0xdfff), "half a character at " + i);
  }
}

test("snippet: the text around the first match, the match marked, bounded, cut on spaces", () => {
  const body = "Start of the note. " + "filler ".repeat(40) + "Then the deploy checklist appears here. " + "more ".repeat(60);
  const e = snippet(body, ["deploy", "checklist"])!;
  sound(e, ["deploy", "checklist"]);
  assert.ok(e.text.startsWith("…") && e.text.endsWith("…"));
  assert.ok(e.text.length <= SNIPPET_MAX + 2);
  assert.deepEqual(e.ranges.map(([a, b]) => e.text.slice(a, b)), ["deploy", "checklist"]);
  assert.match(e.text, /^…filler /);
  assert.match(e.text, / more…$/);
});

test("snippet: a match at the start has no leading ellipsis; a short body is whole", () => {
  assert.deepEqual(snippet("Deploy on Friday", ["deploy"]), { text: "Deploy on Friday", ranges: [[0, 6]] });
  const e = snippet("deploy " + "x ".repeat(200), ["deploy"])!;
  assert.ok(!e.text.startsWith("…") && e.text.endsWith("…"));
  assert.deepEqual(e.ranges, [[0, 6]]);
});

test("snippet: a whole word is preferred to an earlier match inside a word", () => {
  const body = "We discard things. " + "pad ".repeat(60) + "The card is here.";
  const e = snippet(body, ["card"])!;
  assert.ok(e.text.includes("The card is here"));
  sound(e, ["card"]);
});

test("snippet: when only the title matched, the start of the body, unmarked; no body, no excerpt", () => {
  assert.deepEqual(snippet("Nothing about it here.", ["zebra"]), { text: "Nothing about it here.", ranges: [] });
  const long = snippet("word ".repeat(100), ["zebra"])!;
  assert.ok(long.text.endsWith("…") && long.text.length <= SNIPPET_MAX + 1 && long.ranges.length === 0);
  assert.equal(snippet("", ["a"]), null);
});

test("snippet: marks land on the original characters — accents, ligatures, emoji next to the cut", () => {
  const e1 = snippet("Le Café est ouvert", ["cafe"])!;
  assert.deepEqual(e1.ranges.map(([a, b]) => e1.text.slice(a, b)), ["Café"]);
  const e2 = snippet("open the ﬁle now", ["il"])!;
  assert.deepEqual(e2.ranges.map(([a, b]) => e2.text.slice(a, b)), ["ﬁl"], "half a ligature is never marked");
  const e3 = snippet("cafe" + ACUTE + " bar", ["cafe"])!;
  assert.equal(e3.text.slice(e3.ranges[0][0], e3.ranges[0][1]), "cafe" + ACUTE, "the accent is marked with its letter");
  for (let pad = 40; pad < 60; pad++) for (const max of [159, 160, 161, 162]) {
    const body = EMOJI.repeat(pad) + " needle " + EMOJI.repeat(120);
    const e = snippet(body, ["needle"], max)!;
    sound(e, ["needle"]);
    assert.deepEqual(e.ranges.map(([a, b]) => e.text.slice(a, b)), ["needle"]);
  }
});

test("snippet: the match is always inside the excerpt, however short the excerpt and however long the word", () => {
  const unbroken = snippet("x".repeat(100) + "needle and a tail of words that goes on", ["needle"])!;
  assert.deepEqual(unbroken.ranges.map(([a, b]) => unbroken.text.slice(a, b)), ["needle"], "no space to start on before the match");
  const short = snippet("one two three four five six seven needle eight nine ten eleven twelve", ["needle"], 20)!;
  assert.deepEqual(short.ranges.map(([a, b]) => short.text.slice(a, b)), ["needle"]);
  assert.ok(short.text.length <= 22);
  const runOn = snippet("aa bb needle" + "x".repeat(50), ["needle"], 20)!;
  assert.deepEqual(runOn.ranges.map(([a, b]) => runOn.text.slice(a, b)), ["needle"], "the only space near the end is before the match");
});

test("snippet: any text and any words give a sound excerpt", () => {
  const pool = ["alpha", "Béta", "gamma", "ﬁle", EMOJI, "日本", " ", " ", "-", ".", "Card", "discard", "İ"];
  const next = rng(99);
  for (let round = 0; round < 400; round++) {
    let body = "";
    for (let i = 0, len = Math.floor(next() * 120); i < len; i++) body += pool[Math.floor(next() * pool.length)] + (next() < 0.5 ? " " : "");
    body = plain(body);
    const words = ["alpha", "card", "fi", "beta", "zz"].filter(() => next() < 0.5);
    const max = 20 + Math.floor(next() * 200);
    const e = snippet(body, words, max);
    if (!body) { assert.equal(e, null); continue; }
    sound(e!, words.length ? words : ["-"]);
    assert.ok(e!.text.length <= max + 2, `${e!.text.length} > ${max}`);
    if (words.some((w) => fold(body).includes(w))) assert.ok(e!.ranges.length > 0, `a word is in the text but nothing is marked: ${JSON.stringify([body, words, max])}`);
    const t = highlight(body, words, max);
    sound(t, words.length ? words : ["-"]);
    assert.ok(t.text.length <= max);
  }
});

test("highlight: a title whole with every match marked; a long one cut with an ellipsis", () => {
  assert.deepEqual(highlight("Deploy checklist for deploys", ["deploy"]), { text: "Deploy checklist for deploys", ranges: [[0, 6], [21, 27]] });
  assert.deepEqual(highlight("Nothing", ["zebra"]), { text: "Nothing", ranges: [] });
  const long = highlight("word ".repeat(60) + "needle", ["word", "needle"], 30);
  assert.equal(long.text.length, 30);
  assert.ok(long.text.endsWith("…"));
  assert.ok(long.ranges.every(([, b]) => b <= 29), "nothing is marked past the cut");
  sound(long, ["word", "needle"]);
});

test("mergeRanges: sorted, joined where they touch or overlap, empty ones dropped, at most sixteen", () => {
  assert.deepEqual(mergeRanges([[5, 8], [0, 2], [2, 4], [7, 10], [3, 3]]), [[0, 4], [5, 10]]);
  assert.equal(mergeRanges(Array.from({ length: 50 }, (_, i): [number, number] => [i * 3, i * 3 + 1])).length, 16);
});
