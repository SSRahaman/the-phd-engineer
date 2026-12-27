import { test } from "node:test";
import assert from "node:assert/strict";
import {
  abbreviationItems, boardItems, cardItems, cheatsheetItems, deviceItems, docItems, fileItems, fitBodies,
  memoryItems, noteItems, projectItems, roadmapItems, sessionItems, skillItems, sopItems, BODY_MAX,
} from "../src/lib/search/sources";
import { answer, readParams, LIMIT_DEFAULT, LIMIT_MAX, REACH_MAX, type SearchParams } from "../src/lib/search/answer";
import { KIND_LABEL, prepare, SEARCH_KINDS, type SearchItem, type SearchKind } from "../src/lib/search/rank";
import { words } from "../src/lib/search/words";
import type { Board, BoardColumn, Card, MemoryEntry, Note, Project } from "../src/lib/store/types";

/*
  Stored things → search items → an answer. All pure: no store, no clock.
  What these hold: text enters only as plain text, an address is built from ids and never from
  content, a thing that cannot be opened is not listed, and a bad parameter is refused by name
  without being quoted back.
*/

const T = "2026-12-01T10:00:00.000Z";
const project = (over: Partial<Project> = {}): Project => ({
  id: "p1", ref: "proj7", name: "Shop", slug: "shop", rootPath: null, description: "The web shop", repoUrl: null,
  forgeCredentialId: null, githubUrl: null, gitlabUrl: null, homepage: null, setupGuide: null, aiPhilosophy: null,
  uiPhilosophy: null, brandColor: null, framework: "next", frappeApp: null, benchPath: null, groupId: null, groupRole: null,
  groupAppRef: null, palette: [], logoAssetId: null, sizeBytes: null, fileCount: null, indexedAt: null, techStack: [],
  dirTree: null, features: [], libraries: [], docs: { files: [], undocumentedDirs: [] }, depGraph: null, createdAt: T, updatedAt: T,
  ...over,
} as Project);
const board = (id: string, projectId: string | null): Board => ({ id, projectId, title: `Board ${id}`, createdAt: T, updatedAt: T });
const column = (id: string, boardId: string, title = "Doing"): BoardColumn => ({ id, boardId, title, position: 0, color: null, kind: null });
const card = (id: string, columnId: string, over: Partial<Card> = {}): Card => ({
  id, ref: "task34", columnId, appRef: null, title: "Deploy checklist", body: "Run the smoke test before the deploy.", tags: ["ops"],
  priority: null, kind: "task", position: 0, createdAt: T, updatedAt: T, ...over,
});
const note = (over: Partial<Note> = {}): Note => ({
  id: "n1", projectId: "p1", appRef: null, title: "Release notes", content: "Plain words", format: "md", doc: null, header: null,
  footer: null, pageNumbers: false, tags: [], pinned: false, createdAt: T, updatedAt: T, ...over,
});
const memory = (id: string, content: string, deletedAt: string | null = null): MemoryEntry =>
  ({ id, projectId: "p1", content, author: "you", appRef: null, createdAt: T, deletedAt });

const everyItem = (): SearchItem[] => [
  ...projectItems([project()]),
  ...boardItems([board("b1", "p1")]),
  ...cardItems([card("c1", "col1")], [column("col1", "b1")], [board("b1", "p1")]),
  ...noteItems([note()]),
  ...docItems([{ id: "d1", projectId: "p1", kind: "dev", appRef: null, title: "Setup", content: "How to set up", updatedAt: T }]),
  ...memoryItems([memory("m1", "We deploy on Fridays")]),
  ...roadmapItems([{ id: "r1", projectId: "p1", title: "Payments", detail: "Card payments", status: "planned", appRef: null, position: 0, createdAt: T }]),
  ...sopItems([{ id: "s1", projectId: "p1", position: 0, text: "Run the tests", dirRef: null, skillRef: null, appRef: null, createdAt: T }]),
  ...cheatsheetItems([{ id: "ch1", projectId: "p1", library: "zod", content: "z.object", version: "4", updatedAt: T }]),
  ...abbreviationItems([{ id: "a1", key: "lgtm", value: "looks good to me", createdAt: T }]),
  ...fileItems([{ id: "f1", parentId: null, kind: "file", name: "plan.pdf", objectKey: "k", contentType: "application/pdf", size: 3, color: null, addedBy: "you", createdAt: T, updatedAt: T }]),
  ...sessionItems([{ id: "sess-1", projectId: "p1", title: "fix the login bug", cwd: "/work/shop", gitBranch: "main", deviceName: "laptop", lastActivityAt: T }], new Map()),
  ...deviceItems([{ id: "dev-1", name: "laptop", hostname: "host.local", platform: "darwin", lastSeenAt: T }]),
  ...skillItems([{ name: "code-review", title: "Code review", description: "Use when reviewing a change.", tags: ["review"], updatedAt: T }]),
];

test("the line below a result has the words of the page, not the signs of its Markdown", () => {
  const md = ["# Opening hours", "", "| Day | Time |", "|:---|---|", "| Monday | 9 to 17 \\| 18 |", "", "- [ ] **Ask** the *shop*", "+ done with `phd link`", "1. first", "",
    "> quoted", "", "```bash", "npm test", "```", "", "---", "[Our page](https://example.com/a) and [the next one](02-board.md#top), ![a plan](/api/uploads/a.png \"big\")"].join("\n");
  assert.equal(noteItems([note({ content: md, tags: [] })])[0].body,
    "Opening hours Day Time Monday 9 to 17 | 18 Ask the shop done with phd link 1. first quoted npm test Our page (https://example.com/a) and the next one, a plan");
  const same = "2 * 3 * 4, snake_case, src/*.ts, `src/**/*.ts`, #card12, a < b and c > d, x | y, Tom &amp; Jerry\n\n5* hotel";
  assert.equal(words(same), "2 * 3 * 4, snake_case, src/*.ts, src/**/*.ts, #card12, a < b and c > d, x | y, Tom & Jerry 5* hotel");
  assert.equal(words("Run `git clone <url>`, it is an `Array<string>` &amp; more"), "Run git clone <url>, it is an Array<string> & more", "a word in angle brackets is a word (#card1660)");
  assert.equal(words("<p>**kept** and # kept</p>"), "**kept** and # kept", "HTML has no such signs");
  // A step or a memory has no title of its own; a card has one, and the board shows it as typed.
  assert.deepEqual([sopItems([{ id: "s", projectId: "p1", position: 0, text: "**Run** `npm test`", dirRef: null, skillRef: null, appRef: null, createdAt: T }])].flat().map((i) => [i.title, i.body]), [["Run npm test", ""]]);
  assert.equal(memoryItems([memory("m", "**Friday.** We deploy.\n\n- *not* today")])[0].body, "Friday. We deploy. not today");
  assert.equal(cardItems([card("c", "col1", { title: "Use `phd link` **once**" })], [column("col1", "b1")], [board("b1", "p1")])[0].title, "Use `phd link` **once**");
  assert.equal(cardItems([card("c", "col1", { title: "The `<select>` shows &amp; in <b>" })], [column("col1", "b1")], [board("b1", "p1")])[0].title, "The `<select>` shows &amp; in <b>", "a title is as it was typed");
});

test("a body is read further when its signs fill the first part", () => {
  const wide = `| a |${" ".repeat(9000)}|\n|---|\n| the last cell |`;
  assert.equal(words(wide, 4000), "a the last cell");
  assert.equal(words("**word** ".repeat(3000), 4000).length, 4000);
  assert.equal(words("x".repeat(30_000), 100).length, 100);
  for (const v of [null, undefined, 7, ""]) assert.equal(words(v), "");
});

test("every kind becomes an item, and every address is a path into this app", () => {
  const items = everyItem();
  assert.deepEqual([...new Set(items.map((i) => i.kind))].sort(), [...SEARCH_KINDS].sort());
  for (const it of items) {
    assert.match(it.url, /^\/(?!\/)/, `${it.kind}: a path, not an address on another site`);
    assert.ok(it.title.length > 0, `${it.kind}: a title`);
    assert.ok(Object.hasOwn(KIND_LABEL, it.kind));
  }
  const url = (kind: SearchKind) => items.find((i) => i.kind === kind)!.url;
  assert.equal(url("project"), "/projects/p1");
  assert.equal(url("board"), "/boards/b1");
  assert.equal(url("card"), "/boards/b1?card=c1");
  assert.equal(url("note"), "/projects/p1?tab=knowledge&sub=notes");
  assert.equal(url("doc"), "/projects/p1?tab=knowledge&sub=docs&page=d1", "the page itself, not the list it is in");
  assert.equal(url("memory"), "/projects/p1?tab=knowledge&sub=memory");
  assert.equal(url("roadmap"), "/projects/p1?tab=knowledge&sub=roadmap");
  assert.equal(url("sop"), "/projects/p1?tab=sop");
  assert.equal(url("cheatsheet"), "/projects/p1?tab=code&sub=stack");
  assert.equal(url("abbreviation"), "/abbreviations");
  assert.equal(url("file"), "/drive");
  assert.equal(url("session"), "/sessions/sess-1");
  assert.equal(url("device"), "/devices");
  assert.equal(url("skill"), "/skills/code-review");
});

test("an address is built from ids, encoded; nothing a row contains can steer it", () => {
  const hostile = "x/../../login?next=//evil.example#frag";
  const p = projectItems([project({ id: hostile, repoUrl: "javascript:alert(1)", githubUrl: "//evil.example/a" })])[0];
  assert.equal(p.url, `/projects/${encodeURIComponent(hostile)}`);
  assert.ok(!p.url.includes("//") && !p.url.includes("?") && !p.url.includes("#"));
  assert.match(p.body, /javascript:alert\(1\)/, "the stored address is searchable text, never a link");
  const c = cardItems([card(hostile, "col1")], [column("col1", hostile)], [board(hostile, null)])[0];
  assert.equal(c.url, `/boards/${encodeURIComponent(hostile)}?card=${encodeURIComponent(hostile)}`);
  const s = skillItems([{ name: "a b/c", title: "", description: "", tags: [], updatedAt: T }])[0];
  assert.equal(s.url, "/skills/a%20b%2Fc");
});

test("a project: its ref without the #, its words in the body", () => {
  const p = projectItems([project({ ref: "#proj7", githubUrl: "https://github.com/acme/shop" })])[0];
  assert.equal(p.ref, "proj7");
  assert.equal(p.title, "Shop");
  assert.equal(p.projectId, null);
  for (const word of ["The web shop", "shop", "next", "github.com/acme/shop"]) assert.ok(p.body.includes(word), word);
  // Saved before the routes cleaned an address: everybody who can search would read the key.
  const old = projectItems([project({ repoUrl: "https://someone:ghp_OLD_TYPED@github.com/acme/shop", githubUrl: "https://ghp_OLD_ALONE@github.com/acme/shop", gitlabUrl: "https://gitlab.com/acme/shop?private_token=glpat-OLD" })])[0];
  assert.ok(old.body.includes("https://github.com/acme/shop"));
  assert.doesNotMatch(old.body, /ghp_|glpat|someone/);
  assert.equal(projectItems([project({ name: "", ref: "" })])[0].title, "Untitled project");
  assert.equal(projectItems([project({ ref: "" })])[0].ref, null);
});

test("a card is traced to its board; one that cannot be traced is not listed", () => {
  const boards = [board("b1", "p1"), board("b2", null)];
  const columns = [column("col1", "b1", "In review"), column("col2", "b2"), column("col3", "gone")];
  const items = cardItems([card("c1", "col1"), card("c2", "col2"), card("c3", "col3"), card("c4", "nowhere")], columns, boards);
  assert.deepEqual(items.map((i) => i.id), ["c1", "c2"], "no column, or no board: no address, so no result");
  assert.equal(items[0].projectId, "p1");
  assert.equal(items[1].projectId, null, "a board of the workspace belongs to no project");
  assert.equal(items[0].ref, "task34");
  assert.match(items[0].body, /^Run the smoke test before the deploy\. · #ops · In review$/);
});

test("stored text enters as plain text: no tags, no control or direction characters", () => {
  const bidi = String.fromCodePoint(0x202e), bell = String.fromCodePoint(7), sep = String.fromCodePoint(0x2028);
  const n = noteItems([note({ title: `Plan${bidi}${bell} B`, content: `<h1>Title</h1><p>Body &amp; <b>bold</b></p><script>alert(1)</script>${sep}end`, tags: ["q4", "ops"] })])[0];
  assert.ok(!/[<>]/.test(n.body), "no markup");
  assert.match(n.body, /Title Body & bold/);
  assert.match(n.body, /#q4 #ops$/);
  for (const ch of [bidi, bell, sep]) assert.ok(!n.title.includes(ch) && !n.body.includes(ch));
  const long = noteItems([note({ content: "word ".repeat(5000), tags: ["findme"] })])[0];
  assert.ok(long.body.length <= BODY_MAX + 310, "a body is bounded");
  assert.match(long.body, /#findme$/, "tags stay searchable under a full body");
});

test("memory: a deleted entry is never listed; the first line is the title", () => {
  const items = memoryItems([memory("m1", "We deploy on Fridays"), memory("m2", "secret plan", T), memory("m3", "\n\n## Heading\nMore words here")]);
  assert.deepEqual(items.map((i) => i.id), ["m1", "m3"]);
  assert.equal(items[0].title, "We deploy on Fridays");
  assert.equal(items[0].body, "", "one line: nothing to add under the title");
  assert.equal(items[1].title, "Heading");
  assert.match(items[1].body, /More words here/);
  assert.equal(memoryItems([memory("m4", "   ")])[0].title, "Memory entry");
});

test("a session: the name a person gave it wins; without one, the first thing asked", () => {
  const row = { id: "s1", projectId: null, title: "fix the login bug\nsecond line", cwd: "/work/shop", gitBranch: "feat/x", deviceName: "laptop", lastActivityAt: T };
  const unnamed = sessionItems([row], new Map())[0];
  assert.equal(unnamed.title, "fix the login bug");
  assert.equal(unnamed.body, "/work/shop · feat/x · laptop");
  const named = sessionItems([row], new Map([["s1", "Login fix"]]))[0];
  assert.equal(named.title, "Login fix");
  assert.match(named.body, /^fix the login bug · /, "what was asked is still searchable");
  assert.equal(sessionItems([{ ...row, title: null }], new Map())[0].title, "Claude session");
});

test("the small kinds: where each one's words go", () => {
  const r = roadmapItems([{ id: "r1", projectId: "p1", title: "Payments", detail: "Card payments", status: "planned", appRef: null, position: 0, createdAt: T }])[0];
  assert.equal(r.body, "Card payments · planned");
  const s = sopItems([{ id: "s1", projectId: "p1", position: 0, text: "Run the tests", dirRef: null, skillRef: null, appRef: null, createdAt: T }])[0];
  assert.deepEqual([s.title, s.body], ["Run the tests", ""]);
  const ch = cheatsheetItems([{ id: "c", projectId: "p1", library: "zod", content: "z.object()", version: "4", updatedAt: T }])[0];
  assert.deepEqual([ch.title, ch.body], ["zod", "z.object() · 4"]);
  const a = abbreviationItems([{ id: "a", key: "lgtm", value: "looks good", createdAt: T }])[0];
  assert.deepEqual([a.title, a.body, a.projectId], ["lgtm", "looks good", null]);
  const folder = fileItems([{ id: "f", parentId: null, kind: "folder", name: "Contracts", objectKey: null, contentType: null, size: 0, color: null, addedBy: "you", createdAt: T, updatedAt: T }])[0];
  assert.deepEqual([folder.title, folder.body], ["Contracts", "Folder"]);
  const d = deviceItems([{ id: "d", name: "mini", hostname: "mini.local", platform: "darwin", lastSeenAt: T }])[0];
  assert.deepEqual([d.title, d.body], ["mini", "mini.local · darwin"]);
  const sk = skillItems([{ name: "code-review", title: "Code review", description: "Use when reviewing.", tags: ["review"], updatedAt: T }])[0];
  assert.deepEqual([sk.title, sk.id, sk.body], ["code-review", "code-review", "Use when reviewing. · Code review · #review"]);
  assert.equal(skillItems([{ name: "x", title: "x", description: "d", tags: [], updatedAt: T }])[0].body, "d", "a title that only repeats the name adds nothing");
});

test("fitBodies: under the budget nothing changes; over it every body is cut alike and none is emptied", () => {
  const items = Array.from({ length: 10 }, (_, i): SearchItem => ({ kind: "note", id: `n${i}`, ref: null, title: "t", body: "x".repeat(i === 0 ? 50 : 1000), projectId: null, url: "/", updatedAt: null }));
  const under = fitBodies(items, 10_000);
  assert.equal(under.shortened, false);
  assert.equal(under.items, items, "the same list, untouched");
  const over = fitBodies(items, 5000);
  assert.equal(over.shortened, true);
  assert.deepEqual(over.items.map((i) => i.body.length), [50, ...Array(9).fill(500)]);
  assert.equal(items[1].body.length, 1000, "the input is not changed");
  const floor = fitBodies(items, 10);
  assert.ok(floor.items.every((i) => i.body.length >= Math.min(50, 200) && i.body.length <= 200), "never under the floor: an item keeps some text");
});

/* ── the parameters ── */

const params = (q: Record<string, string>) => readParams((name) => q[name] ?? null);

test("parameters: the defaults, and what is accepted", () => {
  const d = params({ q: "deploy" });
  assert.ok(d.ok);
  assert.deepEqual([d.params.q, d.params.kinds.size, d.params.projectId, d.params.limit, d.params.offset], ["deploy", 0, null, LIMIT_DEFAULT, 0]);
  const full = params({ q: "x", kinds: " card, note ,,card", project: "abc_DEF-123", limit: String(LIMIT_MAX), cursor: String(REACH_MAX - 1) });
  assert.ok(full.ok);
  assert.deepEqual([...full.params.kinds], ["card", "note"]);
  assert.deepEqual([full.params.projectId, full.params.limit, full.params.offset], ["abc_DEF-123", LIMIT_MAX, REACH_MAX - 1]);
  assert.ok(params({}).ok, "no q at all is not an error");
  assert.equal((params({ q: "x", limit: "1" }) as { ok: true; params: SearchParams }).params.limit, 1);
});

test("parameters: a bad one is refused by name and never quoted back", () => {
  const marker = "zzqqxx";
  const cases: Array<[Record<string, string>, RegExp]> = [
    [{ kinds: `card,${marker}` }, /^kinds:/],
    [{ kinds: `${marker}`.repeat(100) }, /^kinds:/],
    [{ limit: "0" }, /^limit:/], [{ limit: String(LIMIT_MAX + 1) }, /^limit:/], [{ limit: "1e1" }, /^limit:/],
    [{ limit: "-1" }, /^limit:/], [{ limit: " 5" }, /^limit:/], [{ limit: `5${marker}` }, /^limit:/], [{ limit: "5.0" }, /^limit:/],
    [{ cursor: String(REACH_MAX) }, /^cursor:/], [{ cursor: "-1" }, /^cursor:/], [{ cursor: marker }, /^cursor:/], [{ cursor: "1 " }, /^cursor:/],
    [{ project: `../${marker}` }, /^project:/], [{ project: "a".repeat(65) }, /^project:/], [{ project: `a b${marker}` }, /^project:/],
    [{ q: marker.repeat(400) }, /^q:/],
  ];
  for (const [input, named] of cases) {
    const r = params({ q: "x", ...input });
    assert.equal(r.ok, false, JSON.stringify(input).slice(0, 60));
    if (!r.ok) {
      assert.match(r.message, named);
      assert.ok(!r.message.includes(marker), "what was sent is not in the message");
    }
  }
});

/* ── the answer ── */

const P = (over: Partial<SearchParams> = {}): SearchParams => ({ q: "deploy", kinds: new Set(), projectId: null, limit: LIMIT_DEFAULT, offset: 0, ...over });
const input = (items: SearchItem[], over: Partial<{ missing: SearchKind[]; capped: SearchKind[]; names: Map<string, string> }> = {}) =>
  ({ items: items.map(prepare), missing: over.missing ?? [], capped: over.capped ?? [], projectNames: over.names ?? new Map<string, string>() });
const many = (n: number, kind: SearchKind = "note"): SearchItem[] =>
  Array.from({ length: n }, (_, i) => ({ kind, id: `${kind}${String(i).padStart(4, "0")}`, ref: null, title: `Deploy ${i}`, body: "", projectId: i % 2 ? "p1" : "p2", url: "/", updatedAt: null }));

test("an empty or wordless query is an answer with no hits, not an error", () => {
  for (const q of ["", "   ", "?!.,", "<>"]) {
    const a = answer(input(everyItem()), P({ q }));
    assert.deepEqual([a.query, a.hits.length, a.total, a.nextCursor], ["", 0, 0, null]);
    assert.deepEqual(a.counts, {});
  }
});

test("an answer: hits with marked excerpts, counts for the whole list, the project's name", () => {
  const a = answer(input(everyItem(), { names: new Map([["p1", "Shop"]]) }), P({ q: "Déploy CHECKLIST" }));
  assert.equal(a.query, "deploy checklist");
  assert.equal(a.hits[0].kind, "card");
  assert.deepEqual(a.hits[0].title, { text: "Deploy checklist", ranges: [[0, 6], [7, 16]] });
  assert.equal(a.hits[0].snippet?.text.includes("deploy"), true);
  assert.equal(a.hits[0].projectName, "Shop");
  assert.equal(a.hits[0].url, "/boards/b1?card=c1");
  assert.deepEqual(a.counts, { card: 1 });
  assert.deepEqual([a.total, a.nextCursor, a.partial], [1, null, false]);
  const unknown = answer(input(everyItem()), P({ q: "checklist" }));
  assert.equal(unknown.hits[0].projectName, null, "a project that was not read has no name to show, and that is not an error");
  const byRef = answer(input(everyItem()), P({ q: "#task34" }));
  assert.equal(byRef.hits[0].id, "c1");
});

test("pages follow one ranked list, never repeat, and stop at the reach limit", () => {
  const data = input(many(REACH_MAX + 50));
  const seen: string[] = [];
  let cursor: string | null = "0", pages = 0;
  while (cursor !== null) {
    const r = readParams((n) => ({ q: "deploy", limit: String(LIMIT_MAX), cursor: cursor! } as Record<string, string>)[n] ?? null);
    assert.ok(r.ok);
    const a = answer(data, r.params);
    assert.equal(a.total, REACH_MAX + 50, "the total is the true count, beyond what can be paged to");
    assert.equal(a.counts.note, REACH_MAX + 50);
    seen.push(...a.hits.map((h) => h.id));
    cursor = a.nextCursor;
    assert.ok(++pages < 20);
  }
  assert.equal(seen.length, REACH_MAX);
  assert.equal(new Set(seen).size, REACH_MAX, "no hit twice");
  const small = answer(input(many(5)), P({ limit: 2, offset: 4 }));
  assert.deepEqual([small.hits.length, small.nextCursor], [1, null]);
  const mid = answer(input(many(5)), P({ limit: 2, offset: 2 }));
  assert.deepEqual([mid.hits.length, mid.nextCursor], [2, "4"]);
  assert.deepEqual(answer(input(many(5)), P({ limit: 2, offset: 150 })).hits, [], "past the end: an empty page");
});

test("narrowing: by kind, and by project (the project itself included)", () => {
  const items = [...many(4, "note"), ...many(3, "card"), { kind: "project" as const, id: "p1", ref: "proj1", title: "Deploy tools", body: "", projectId: null, url: "/projects/p1", updatedAt: null }];
  const kinds = answer(input(items), P({ kinds: new Set<SearchKind>(["card"]) }));
  assert.deepEqual(kinds.counts, { card: 3 });
  const proj = answer(input(items), P({ projectId: "p1" }));
  assert.deepEqual(proj.counts, { note: 2, card: 1, project: 1 });
  assert.ok(proj.hits.every((h) => h.projectId === "p1" || (h.kind === "project" && h.id === "p1")));
});

test("partial: says which kinds were not read or not whole, and only for what was asked", () => {
  const data = input(many(2), { missing: ["card", "skill"], capped: ["note"] });
  const all = answer(data, P());
  assert.deepEqual([all.partial, all.missing, all.capped], [true, ["card", "skill"], ["note"]]);
  const onlyBoards = answer(data, P({ kinds: new Set<SearchKind>(["board"]) }));
  assert.deepEqual([onlyBoards.partial, onlyBoards.missing, onlyBoards.capped], [false, [], []], "a kind that was not asked for cannot make the answer partial");
  const wordless = answer(data, P({ q: "" }));
  assert.equal(wordless.partial, true, "true even with nothing typed: the palette can say so before the first word");
});
