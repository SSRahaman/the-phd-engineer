import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RECENT_MAX, PAGES_WHILE_TYPING, announce, buildRows, gapNote, groupsOf, hasWords, hitRows, isAppPath, isMacPlatform, isMoveKey, isOpenShortcut,
  listKey, move, opensNow, pageRows, pushRecent, readAnswer, readRecents, recentRows, segments, shortcutLabel, type PaletteHit, type PaletteRow, type Recent,
} from "../src/components/shell/paletteModel";

/*
  The command palette's decisions, without a browser.

  >>> WHY this file carries so much: nobody can look at the palette on this machine. Which row is
  first, where the arrow keys go, which key opens it, what may be a link and how a match is
  marked are all decided in paletteModel.ts, and each decision is held here.
*/

const NAV = [
  { href: "/", label: "Home" }, { href: "/projects", label: "Projects" }, { href: "/boards", label: "Boards" },
  { href: "/sessions", label: "Sessions" }, { href: "/devices", label: "Devices" }, { href: "/skills", label: "Skills" },
  { href: "/settings", label: "Settings" }, { href: "/bin", label: "Bin" },
];
const hit = (over: Partial<PaletteHit>): PaletteHit => ({
  kind: "card", id: "c1", ref: "task1", title: { text: "Deploy checklist", ranges: [[0, 6]] }, snippet: { text: "before the deploy", ranges: [[11, 17]] },
  projectName: "Shop", url: "/boards/b1?card=c1", ...over,
});
const row = (over: Partial<PaletteRow>): PaletteRow => ({ key: "card:c1", group: "Cards", href: "/boards/b1?card=c1", title: { text: "Deploy checklist", ranges: [] }, snippet: null, detail: "#task1 · Shop", kind: "card", ...over });

test("a link is a path inside this app and nothing else", () => {
  for (const ok of ["/", "/boards/b1?card=c9", "/projects/p1?tab=knowledge&sub=notes", "/skills/my-skill"]) assert.equal(isAppPath(ok), true, ok);
  const bs = String.fromCodePoint(92), nl = String.fromCodePoint(10), nul = String.fromCodePoint(0);
  const bad: unknown[] = [
    "", "boards/b1", "//evil.example/x", `/${bs}evil.example`, `/a${bs}b`, "https://evil.example/", "javascript:alert(1)", " /boards",
    `/boards${nl}x`, `/a${nul}`, "/".padEnd(601, "a"), null, undefined, 7, {}, ["/x"],
  ];
  for (const b of bad) assert.equal(isAppPath(b), false, JSON.stringify(b));
});

test("nothing typed: what was opened lately, then every page, in the menu's own order", () => {
  const recents: Recent[] = [{ href: "/boards/b1?card=c1", label: "Deploy checklist", detail: "#task1 · Shop", kind: "card" }, { href: "/skills", label: "Skills", detail: "", kind: "page" }];
  for (const q of ["", "   ", "!!"]) {
    const rows = buildRows({ query: q, hits: [hit({})], nav: NAV, recents });
    assert.deepEqual(rows.map((r) => r.group), ["Recent", "Recent", ...NAV.map(() => "Go to")], q);
    assert.deepEqual(rows.slice(2).map((r) => r.href), NAV.map((n) => n.href));
    // a hit left over from an earlier query is not shown under an empty box
    assert.ok(!rows.some((r) => r.group === "Cards"));
  }
  assert.equal(recentRows(recents)[0].detail, "Card · #task1 · Shop");
  assert.equal(recentRows(recents)[1].detail, "");
  assert.equal(hasWords("#"), false);
  assert.equal(hasWords("é"), true);
  assert.equal(hasWords("7"), true);
});

test("typed: pages whose name starts with it come first, at most three, then the hits", () => {
  const rows = buildRows({ query: "s", hits: [hit({})], nav: NAV, recents: [{ href: "/bin", label: "Bin", detail: "", kind: "page" }] });
  // starts-with (Sessions, Skills, Settings) before contains (Projects, Boards, Devices), cut at three
  assert.deepEqual(rows.filter((r) => r.group === "Go to").map((r) => r.title.text), ["Sessions", "Skills", "Settings"]);
  assert.equal(rows.filter((r) => r.group === "Go to").length, PAGES_WHILE_TYPING);
  assert.equal(rows.at(-1)!.group, "Cards");
  assert.ok(!rows.some((r) => r.group === "Recent"), "the recent list is for an empty box");
  assert.deepEqual(pageRows(NAV, "BOARD").map((r) => r.href), ["/boards"]);
  assert.deepEqual(pageRows(NAV, "oj").map((r) => r.href), ["/projects"]);
  assert.deepEqual(pageRows(NAV, "zzz"), []);
  // a page with a link that is not a path of this app is never offered
  assert.deepEqual(pageRows([{ href: "https://evil.example", label: "Sessions" }, ...NAV], "sess").map((r) => r.href), ["/sessions"]);
});

test("hits are grouped by kind, the groups in the order of their best hit, the server's order kept inside", () => {
  const hits = [
    hit({ kind: "note", id: "n1", ref: null, title: { text: "Deploy notes", ranges: [] }, url: "/projects/p1?tab=knowledge&sub=notes" }),
    hit({ id: "c1" }),
    hit({ kind: "note", id: "n2", ref: null, title: { text: "Old deploy notes", ranges: [] }, url: "/projects/p1?tab=knowledge&sub=notes" }),
    hit({ id: "c2", ref: "task2", projectName: null }),
    hit({ kind: "skill", id: "deploy", ref: null, projectName: null, url: "/skills/deploy" }),
  ];
  const rows = hitRows(hits);
  assert.deepEqual(rows.map((r) => r.key), ["note:n1", "note:n2", "card:c1", "card:c2", "skill:deploy"]);
  assert.deepEqual(groupsOf(rows), [{ group: "Notes", from: 0, to: 2 }, { group: "Cards", from: 2, to: 4 }, { group: "Skills", from: 4, to: 5 }]);
  assert.equal(rows[0].detail, "Shop");
  assert.equal(rows[2].detail, "#task1 · Shop");
  assert.equal(rows[3].detail, "#task2");
  assert.equal(rows[4].detail, "");
  // the first row on screen is the server's best hit
  assert.equal(rows[0].key, `${hits[0].kind}:${hits[0].id}`);
});

test("a hit that is not what the route sends is dropped, not drawn", () => {
  const rows = hitRows([
    hit({ id: "ok" }),
    hit({ id: "x1", kind: "password" }),
    hit({ id: "x2", url: "https://evil.example/" }),
    hit({ id: "x3", url: "//evil.example/" }),
    hit({ id: "ok" }),                                     // the same thing twice: one row, one DOM id
    { ...hit({}), id: 7 as unknown as string },
  ]);
  assert.deepEqual(rows.map((r) => r.key), ["card:ok"]);
});

test("the arrow keys walk the rows as drawn; up and down wrap, the page keys and Home/End stop at the ends", () => {
  assert.equal(move(-1, 5, "ArrowDown"), 0);
  assert.equal(move(-1, 5, "ArrowUp"), 4);
  assert.equal(move(4, 5, "ArrowDown"), 0);
  assert.equal(move(0, 5, "ArrowUp"), 4);
  assert.equal(move(2, 5, "ArrowDown"), 3);
  assert.equal(move(2, 5, "ArrowUp"), 1);
  assert.equal(move(3, 5, "Home"), 0);
  assert.equal(move(1, 5, "End"), 4);
  assert.equal(move(0, 30, "PageDown"), 8);
  assert.equal(move(25, 30, "PageDown"), 29);
  assert.equal(move(29, 30, "PageUp"), 21);
  assert.equal(move(3, 30, "PageUp"), 0);
  assert.equal(move(-1, 30, "PageUp"), 22);
  // a selection left over from a longer list is treated as none
  assert.equal(move(9, 3, "ArrowDown"), 0);
  for (const k of ["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"] as const) assert.equal(move(0, 0, k), -1, k);
  assert.equal(isMoveKey("ArrowDown"), true);
  assert.equal(isMoveKey("ArrowLeft"), false);
  assert.equal(isMoveKey("Enter"), false);
});

test("the opening key is Cmd K on a Mac and Ctrl K elsewhere, exactly one of the two", () => {
  const key = (over: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }>) => ({ key: "k", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });
  assert.equal(isOpenShortcut(key({ ctrlKey: true }), false), true);
  assert.equal(isOpenShortcut(key({ ctrlKey: true, key: "K" }), false), true);
  assert.equal(isOpenShortcut(key({ metaKey: true }), true), true);
  // Ctrl K on a Mac deletes to the end of the line in a text field: it must stay the field's
  assert.equal(isOpenShortcut(key({ ctrlKey: true }), true), false);
  assert.equal(isOpenShortcut(key({ metaKey: true }), false), false);
  assert.equal(isOpenShortcut(key({ ctrlKey: true, metaKey: true }), false), false);
  assert.equal(isOpenShortcut(key({ ctrlKey: true, metaKey: true }), true), false);
  assert.equal(isOpenShortcut(key({ ctrlKey: true, shiftKey: true }), false), false);
  assert.equal(isOpenShortcut(key({ ctrlKey: true, altKey: true }), false), false);
  assert.equal(isOpenShortcut(key({}), false), false);
  assert.equal(isOpenShortcut(key({ ctrlKey: true, key: "j" }), false), false);
  assert.equal(shortcutLabel(true), "Cmd K");
  assert.equal(shortcutLabel(false), "Ctrl K");
});

test("what was opened is remembered: newest first, once per link, at most six", () => {
  let list: Recent[] = [];
  list = pushRecent(list, row({}));
  list = pushRecent(list, row({ key: "page:/skills", group: "Go to", href: "/skills", title: { text: "Skills", ranges: [] }, detail: "", kind: "page" }));
  assert.deepEqual(list.map((r) => r.href), ["/skills", "/boards/b1?card=c1"]);
  assert.deepEqual(list[1], { href: "/boards/b1?card=c1", label: "Deploy checklist", detail: "#task1 · Shop", kind: "card" });
  // opened again: it moves to the front, it is not listed twice
  list = pushRecent(list, row({}));
  assert.deepEqual(list.map((r) => r.href), ["/boards/b1?card=c1", "/skills"]);
  for (let i = 0; i < 10; i++) list = pushRecent(list, row({ key: `card:x${i}`, href: `/boards/b1?card=x${i}` }));
  assert.equal(list.length, RECENT_MAX);
  assert.equal(list[0].href, "/boards/b1?card=x9");
  // a row opened FROM the recent list keeps its own words (its detail there already names its kind)
  const again = pushRecent(list, recentRows(list)[2]);
  assert.deepEqual(again[0], list[2]);
  assert.equal(again.length, RECENT_MAX);
  // nothing that is not a path of this app, and nothing without a name, is remembered
  assert.deepEqual(pushRecent([], row({ href: "https://evil.example/" })), []);
  assert.deepEqual(pushRecent([], row({ title: { text: "   ", ranges: [] } })), []);
  assert.equal(pushRecent([], row({ title: { text: "t".repeat(500), ranges: [] } }))[0].label.length, 140);
});

test("the recent list read back from storage keeps only what the palette itself could have written", () => {
  const good: Recent = { href: "/boards/b1?card=c1", label: "Deploy checklist", detail: "#task1 · Shop", kind: "card" };
  assert.deepEqual(readRecents(JSON.stringify([good])), [good]);
  for (const raw of [null, undefined, "", "not json", "{}", "7", JSON.stringify({ 0: good }), "x".repeat(20_001)]) assert.deepEqual(readRecents(raw), [], String(raw).slice(0, 20));
  const mixed = [
    good,
    { ...good },                                              // the same link again
    { ...good, href: "https://evil.example/" },
    { ...good, href: "//evil.example/" },
    { ...good, href: "javascript:alert(1)" },
    { ...good, href: "/ok2", label: "" },
    { ...good, href: "/ok3", label: "t".repeat(141) },
    { ...good, href: "/ok4", detail: 5 },
    { ...good, href: "/ok5", kind: "password" },
    { ...good, href: "/ok6", kind: "page", detail: "" },
    { ...good, href: "/ok7", detail: "d".repeat(81) },
    null, 7, "x", [good],
  ];
  assert.deepEqual(readRecents(JSON.stringify(mixed)).map((r) => r.href), ["/boards/b1?card=c1", "/ok6"]);
  // a stored value far larger than six rows could ever be is not ours: it is not even parsed
  assert.deepEqual(readRecents(JSON.stringify([good]) + " ".repeat(20_000)), []);
  const many = Array.from({ length: 30 }, (_, i) => ({ ...good, href: `/n${i}` }));
  assert.equal(readRecents(JSON.stringify(many)).length, RECENT_MAX);
});

test("an excerpt is cut into marked and plain pieces that always join back to the text", () => {
  const join = (e: { text: string; ranges: readonly (readonly [number, number])[] }) => segments(e).map((s) => s.text).join("");
  assert.deepEqual(segments({ text: "Deploy checklist", ranges: [[0, 6], [7, 16]] }), [{ text: "Deploy", mark: true }, { text: " ", mark: false }, { text: "checklist", mark: true }]);
  assert.deepEqual(segments({ text: "plain", ranges: [] }), [{ text: "plain", mark: false }]);
  assert.deepEqual(segments({ text: "", ranges: [[0, 3]] }), []);
  // ranges out of order are drawn in order
  assert.deepEqual(segments({ text: "abcdef", ranges: [[4, 6], [0, 2]] }).map((s) => [s.text, s.mark]), [["ab", true], ["cd", false], ["ef", true]]);
  // a bad range is ignored: out of bounds, empty, reversed, overlapping, not whole numbers, not a pair
  const odd = { text: "abcdef", ranges: [[0, 2], [1, 4], [5, 99], [3, 3], [4, 2], [-1, 2], [1.5, 3]] as unknown as [number, number][] };
  assert.deepEqual(segments(odd).map((s) => [s.text, s.mark]), [["ab", true], ["cdef", false]]);
  assert.equal(join(odd), "abcdef");
  assert.equal(join({ text: "abcdef", ranges: "nope" as unknown as [number, number][] }), "abcdef");
  assert.equal(join({ text: "abcdef", ranges: [null, [2], "x"] as unknown as [number, number][] }), "abcdef");
  // markup in the text stays text: a piece is a string, and the screen draws strings
  const tag = String.fromCodePoint(60) + "img src=x onerror=alert(1)" + String.fromCodePoint(62);
  assert.deepEqual(segments({ text: `a ${tag} b`, ranges: [[2, 2 + tag.length]] })[1], { text: tag, mark: true });
});

test("what a screen reader is told: the count, that more exist, that something may be missing, and nothing while typing", () => {
  const base = { query: "deploy", loading: false, failed: "", total: 3, shown: 3, partial: false };
  assert.equal(announce(base), "3 results.");
  assert.equal(announce({ ...base, total: 1, shown: 1 }), "1 result.");
  assert.equal(announce({ ...base, total: 57, shown: 20 }), "57 results, the best 20 shown.");
  assert.equal(announce({ ...base, partial: true }), "3 results. Some results may be missing.");
  assert.equal(announce({ ...base, total: 0, shown: 0 }), "No results.");
  const gone = { ...base, failed: "The results could not be loaded. Your sign-in has ended. Sign in again.", total: 0, shown: 0 };
  assert.equal(announce(gone), gone.failed, "\"No results\" would be wrong. The message comes on the page together with its region, and that is often not read out");
  assert.equal(announce({ ...gone, loading: true }), "", "silent while it is asked again, so that a second failure is heard too");
  // a count read out on every keystroke would talk over the person typing
  assert.equal(announce({ ...base, loading: true }), "");
  assert.equal(announce({ ...base, query: "  " }), "");
});

test("Enter does not open a hit that belongs to the previous words", () => {
  const hitRow = row({});
  const page = pageRows(NAV, "ski")[0];
  assert.equal(opensNow(hitRow, false), true);
  assert.equal(opensNow(hitRow, true), false, "the hits on screen are for what was typed before");
  assert.equal(opensNow(page, true), true, "a page row is matched from the words as they are now");
  assert.equal(opensNow(page, false), true);
});

test("an incomplete answer says what is missing, in the words on the group headings", () => {
  assert.equal(gapNote({ partial: false, missing: [], capped: [] }), "");
  assert.equal(gapNote({ partial: false }), "");
  assert.equal(gapNote({ partial: true, missing: ["card", "session"], capped: [] }), "Not searched just now: Cards, Sessions.");
  assert.equal(gapNote({ partial: true, missing: [], capped: ["note"] }), "Only the newest part was searched: Notes.");
  assert.equal(gapNote({ partial: true, missing: ["file"], capped: ["doc", "doc"] }), "Not searched just now: Files. Only the newest part was searched: Docs.");
  // a long list is cut, and says that it was
  assert.equal(gapNote({ partial: true, missing: ["card", "note", "doc", "file", "skill", "session"] }), "Not searched just now: Cards, Notes, Docs, Files and 2 more.");
  // the server said "partial" and nothing else, or sent kinds this screen does not know: still not silent
  assert.equal(gapNote({ partial: true }), "Some results may be missing.");
  assert.equal(gapNote({ partial: true, missing: ["nope", 7, null], capped: "cards" }), "Some results may be missing.");
});

test("which keyboard: an Apple machine says Cmd, everything else says Ctrl", () => {
  for (const mac of ["MacIntel", "macOS", "iPhone", "iPad", " MacPPC "]) assert.equal(isMacPlatform(mac), true, mac);
  for (const other of ["Win32", "Linux x86_64", "Android", "", "Xmac", undefined, null, 7]) assert.equal(isMacPlatform(other), false, String(other));
});

test("Home and End move the selection only when there is no text for the caret to move through", () => {
  for (const key of ["ArrowDown", "ArrowUp", "PageDown", "PageUp"]) {
    assert.equal(listKey(key, true), key);
    assert.equal(listKey(key, false), key);
  }
  assert.equal(listKey("Home", false), "Home");
  assert.equal(listKey("End", false), "End");
  assert.equal(listKey("Home", true), null, "with words typed, Home is the caret's");
  assert.equal(listKey("End", true), null);
  for (const key of ["Enter", "a", "Tab", "Escape", "ArrowLeft"]) assert.equal(listKey(key, false), null, key);
});

test("the answer from the server is read field by field, and a hit that is not a hit is dropped", () => {
  const good = { kind: "card", id: "c1", ref: "task1", title: { text: "Deploy checklist", ranges: [[0, 6]] }, snippet: { text: "before the deploy", ranges: [] }, projectId: "p1", projectName: "Shop", url: "/boards/b1?card=c1", updatedAt: "2026-01-01T00:00:00.000Z" };
  const a = readAnswer({ query: "deploy", hits: [good], counts: { card: 1 }, total: 1, nextCursor: null, partial: false, missing: [], capped: [] });
  assert.deepEqual(a, { hits: [{ kind: "card", id: "c1", url: "/boards/b1?card=c1", title: good.title, snippet: good.snippet, ref: "task1", projectName: "Shop" }], total: 1, partial: false, note: "" });
  // what the palette does not use is not carried along
  assert.deepEqual(Object.keys(a.hits[0]).sort(), ["id", "kind", "projectName", "ref", "snippet", "title", "url"]);

  // not an answer at all
  for (const junk of [null, undefined, "x", 7, [], { hits: "no" }, { hits: null }]) assert.deepEqual(readAnswer(junk), { hits: [], total: 0, partial: false, note: "" });

  // one bad field drops that hit and keeps its neighbours
  const bad: unknown[] = [
    null, "hit", 7, { ...good, id: 7 }, { ...good, kind: null }, { ...good, url: undefined }, { ...good, title: "Deploy" }, { ...good, title: { text: 7 } },
    { ...good, title: { text: "   ", ranges: [] } }, { ...good, title: null }, { ...good, url: "/" + "a".repeat(700) }, { ...good, title: { text: "t".repeat(401), ranges: [] } },
  ];
  const mixed = readAnswer({ hits: [...bad, { ...good, id: "c2" }], total: 99 });
  assert.deepEqual(mixed.hits.map((h) => h.id), ["c2"]);
  assert.equal(mixed.total, 99);

  // optional parts fall back instead of failing the row
  const bare = readAnswer({ hits: [{ ...good, ref: "", projectName: 7, snippet: "text", title: { text: "Deploy", ranges: "x" } }] }).hits[0];
  assert.deepEqual(bare, { kind: "card", id: "c1", url: "/boards/b1?card=c1", title: { text: "Deploy", ranges: [] }, snippet: null, ref: null, projectName: null });

  // the total is never less than what is shown, and never a fraction or a non-number
  assert.equal(readAnswer({ hits: [good, { ...good, id: "c2" }], total: 1 }).total, 2);
  assert.equal(readAnswer({ hits: [good], total: 7.9 }).total, 7);
  for (const t of [Number.NaN, Number.POSITIVE_INFINITY, "12", null]) assert.equal(readAnswer({ hits: [good], total: t }).total, 1, String(t));
  // no more rows than one screen of the palette, whatever arrives
  assert.equal(readAnswer({ hits: Array.from({ length: 80 }, (_, i) => ({ ...good, id: `c${i}` })) }).hits.length, 50);

  // "partial" is only ever the literal true, and it always leaves a note
  assert.equal(readAnswer({ hits: [], partial: "yes" }).partial, false);
  assert.deepEqual(readAnswer({ hits: [], partial: true, missing: ["session"], capped: ["card"] }), { hits: [], total: 0, partial: true, note: "Not searched just now: Sessions. Only the newest part was searched: Cards." });
  assert.equal(readAnswer({ hits: [], partial: true }).note, "Some results may be missing.");
  // a hit read here still has to pass the link rule before it becomes a row
  assert.deepEqual(hitRows(readAnswer({ hits: [{ ...good, url: "//elsewhere.example/x" }, { ...good, id: "c3", kind: "nope" }] }).hits), []);
});
