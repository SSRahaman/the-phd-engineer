import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTree, diffCount, DIFF_CELLS_MAX, firstFile, gutter, isHiddenChar, joinText, lineDiff, openAtStart, OPEN_AT_START_MAX,
  readsAsText, revealHidden, splitLines, textHref, treeKey, treeRows, type DiffLine, type TreeNode,
} from "../src/components/skills/fileView";
import { SKILL_LIMITS, type SkillTextRead } from "../src/lib/skills/contract";

/*
  The file browser's decisions: how a version's files become a tree, where the arrow keys go, and
  what "changed" means line by line. A reviewer publishes a skill on the strength of this view, so
  a change that is not shown is the failure these tests are for.
*/

const f = (path: string, size = 10) => ({ path, size });
const names = (n: TreeNode): string[] => n.children.map((c) => (c.dir ? `${c.name}/` : c.name));
const paths = (rows: readonly { path: string }[]): string[] => rows.map((r) => r.path);
const none = new Set<string>();

test("the tree puts folders first, then files by name, with SKILL.md on top", () => {
  const root = buildTree([f("zeta.md"), f("SKILL.md"), f("scripts/run.py"), f("alpha.md"), f("assets/logo.png")]);
  assert.deepEqual(names(root), ["assets/", "scripts/", "SKILL.md", "alpha.md", "zeta.md"]);
});

test("names sort the way a person counts: v2 before v10, capitals beside small letters", () => {
  const root = buildTree([f("v10.md"), f("v2.md"), f("Beta.md"), f("alpha.md")]);
  assert.deepEqual(names(root), ["alpha.md", "Beta.md", "v2.md", "v10.md"]);
});

test("SKILL.md leads only at the top, not inside a folder", () => {
  const root = buildTree([f("docs/SKILL.md"), f("docs/a.md"), f("docs/b.md")]);
  assert.deepEqual(names(root.children[0]), ["a.md", "b.md", "SKILL.md"]);
});

test("a folder says how much it holds, all levels down", () => {
  const root = buildTree([f("a/one.md", 100), f("a/b/two.md", 20), f("a/b/three.md", 3), f("top.md", 1)]);
  const a = root.children[0];
  assert.deepEqual([a.size, a.files], [123, 3]);
  assert.deepEqual([root.size, root.files], [124, 4]);
});

test("folders that hold only the next folder share one row", () => {
  const root = buildTree([f("references/api/v2/errors.md"), f("references/api/v2/auth.md"), f("SKILL.md")]);
  const chain = root.children[0];
  assert.equal(chain.name, "references/api/v2");
  assert.equal(chain.path, "references/api/v2");
  assert.deepEqual(names(chain), ["auth.md", "errors.md"]);
  // A folder with a file beside its one folder keeps its own row.
  const kept = buildTree([f("a/b/x.md"), f("a/readme.md")]);
  assert.equal(kept.children[0].name, "a");
  // A folder holding one FILE is not joined with it.
  assert.deepEqual(names(buildTree([f("only/file.md")])), ["only/"]);
});

test("a file and a folder of one name stay two rows", () => {
  const root = buildTree([f("notes"), f("notes/a.md")]);
  assert.deepEqual(root.children.map((c) => [c.path, c.dir]), [["notes", true], ["notes", false]]);
  assert.equal(root.files, 2);
});

test("a path listed twice is one row, and empty parts of a path are ignored", () => {
  const root = buildTree([f("a/x.md", 5), f("a/x.md", 5), f("a//y.md", 1), f("", 9), f("/", 9)]);
  assert.deepEqual(names(root.children[0]), ["x.md", "y.md"]);
  assert.equal(root.files, 2);
});

test("changes mark files and every folder above them; removed files are shown too", () => {
  const root = buildTree(
    [f("SKILL.md"), f("scripts/run.py"), f("scripts/new.py"), f("docs/guide.md")],
    { added: ["scripts/new.py"], changed: ["SKILL.md"], removed: ["scripts/old.py", "gone/deep/file.md"] },
  );
  const rows = treeRows(root, new Set(["scripts", "gone/deep"]));
  const of = (p: string, dir = false) => rows.find((r) => r.path === p && r.dir === dir);
  assert.equal(of("SKILL.md")?.change, "changed");
  assert.equal(of("scripts/new.py")?.change, "added");
  assert.equal(of("scripts/run.py")?.change, null);
  assert.equal(of("scripts/old.py")?.change, "removed");
  assert.equal(of("gone/deep/file.md")?.change, "removed");
  assert.equal(of("scripts", true)?.change, "changed");
  assert.equal(of("gone/deep", true)?.change, "changed");
  assert.equal(of("docs", true)?.change, null);
  // A removed file is not IN this version: it adds nothing to the counts.
  assert.equal(of("scripts", true)?.files, 2);
  assert.equal(of("gone/deep", true)?.files, 0);
  assert.equal(root.files, 4);
});

test("a file still in this version is never shown as removed", () => {
  const root = buildTree([f("a.md")], { added: [], changed: [], removed: ["a.md"] });
  assert.deepEqual(root.children.map((c) => c.change), [null]);
  assert.equal(root.children.length, 1);
});

test("only the top level shows until a folder is opened", () => {
  const root = buildTree([f("SKILL.md"), f("a/x.md"), f("a/b/y.md"), f("a/b/z.md")]);
  assert.deepEqual(paths(treeRows(root, none)), ["a", "SKILL.md"]);
  const one = treeRows(root, new Set(["a"]));
  assert.deepEqual(one.map((r) => [r.path, r.depth, r.open]), [["a", 0, true], ["a/b", 1, false], ["a/x.md", 1, false], ["SKILL.md", 0, false]]);
  assert.deepEqual(paths(treeRows(root, new Set(["a", "a/b"]))), ["a", "a/b", "a/b/y.md", "a/b/z.md", "a/x.md", "SKILL.md"]);
  // An open folder inside a closed one stays out of sight.
  assert.deepEqual(paths(treeRows(root, new Set(["a/b"]))), ["a", "SKILL.md"]);
});

test("the page opens on the way to every change, and on nothing else", () => {
  const root = buildTree(
    [f("SKILL.md"), f("scripts/a/run.py"), f("scripts/a/keep.py"), f("docs/guide.md"), f("docs/more/x.md"), f("docs/more/y.md")],
    { added: [], changed: ["scripts/a/run.py"], removed: [] },
  );
  assert.deepEqual([...openAtStart(root)], ["scripts/a"]);
  assert.deepEqual([...openAtStart(buildTree([f("a/b.md"), f("a/c.md")]))], []);
});

test("a huge change does not open the whole tree", () => {
  const files = Array.from({ length: 200 }, (_, i) => f(`d${i}/a.md`));
  const root = buildTree(files, { added: files.map((x) => x.path), changed: [], removed: [] });
  assert.equal(openAtStart(root).size, OPEN_AT_START_MAX);
});

test("the first file shown is SKILL.md when it changed or nothing did, else what was touched", () => {
  const changed = buildTree([f("SKILL.md"), f("logo.png"), f("notes.md")], { added: ["logo.png"], changed: ["notes.md"], removed: [] });
  assert.equal(firstFile(treeRows(changed, none)), "notes.md");
  assert.equal(firstFile(treeRows(buildTree([f("a.md"), f("SKILL.md")]), none)), "SKILL.md");
  assert.equal(firstFile(treeRows(buildTree([f("docs/a.md")]), none)), null);
  // A changed picture cannot be read here, so it is not what the page opens on.
  const pic = buildTree([f("SKILL.md"), f("logo.png")], { added: ["logo.png"], changed: [], removed: [] });
  assert.equal(firstFile(treeRows(pic, none)), "SKILL.md");
  // SKILL.md is what Claude reads first: when it changed, it is shown before any other change.
  // (A changed file in an open folder sorts ABOVE it, and is still not the one opened.)
  const both = buildTree([f("SKILL.md"), f("docs/a.md")], { added: ["docs/a.md"], changed: ["SKILL.md"], removed: [] });
  assert.deepEqual(paths(treeRows(both, openAtStart(both))), ["docs", "docs/a.md", "SKILL.md"]);
  assert.equal(firstFile(treeRows(both, openAtStart(both))), "SKILL.md");
  // A file that only went away comes after one that was added or changed, wherever it sorts.
  const gone = buildTree([f("SKILL.md"), f("z.md")], { added: ["z.md"], changed: [], removed: ["a.md"] });
  assert.deepEqual(paths(treeRows(gone, none)), ["SKILL.md", "a.md", "z.md"]);
  assert.equal(firstFile(treeRows(gone, none)), "z.md");
  // …and is opened first only when it is the one thing that changed.
  const only = buildTree([f("SKILL.md")], { added: [], changed: [], removed: ["old.md"] });
  assert.equal(firstFile(treeRows(only, none)), "old.md");
  // A file inside a closed folder is not in view, so it is not the one opened.
  const deep = buildTree([f("SKILL.md"), f("docs/a.md")], { added: ["docs/a.md"], changed: [], removed: [] });
  assert.equal(firstFile(treeRows(deep, none)), "SKILL.md");
  assert.equal(firstFile(treeRows(deep, openAtStart(deep))), "docs/a.md");
});

test("arrow keys move through the tree the standard way", () => {
  const root = buildTree([f("SKILL.md"), f("a/x.md"), f("a/b/y.md"), f("a/b/z.md")]);
  const rows = treeRows(root, new Set(["a"]));   // a(open) · a/b(closed) · a/x.md · SKILL.md
  assert.deepEqual(treeKey(rows, 0, "ArrowDown"), { focus: 1 });
  assert.deepEqual(treeKey(rows, 3, "ArrowDown"), {});
  assert.deepEqual(treeKey(rows, 1, "ArrowUp"), { focus: 0 });
  assert.deepEqual(treeKey(rows, 0, "ArrowUp"), {});
  assert.deepEqual(treeKey(rows, 2, "Home"), { focus: 0 });
  assert.deepEqual(treeKey(rows, 0, "End"), { focus: 3 });
  // Right: opens a closed folder, steps into an open one, does nothing on a file.
  assert.deepEqual(treeKey(rows, 1, "ArrowRight"), { toggle: "a/b" });
  assert.deepEqual(treeKey(rows, 0, "ArrowRight"), { focus: 1 });
  assert.deepEqual(treeKey(rows, 2, "ArrowRight"), {});
  // Left: closes an open folder, else goes to the folder the row sits in.
  assert.deepEqual(treeKey(rows, 0, "ArrowLeft"), { toggle: "a" });
  assert.deepEqual(treeKey(rows, 1, "ArrowLeft"), { focus: 0 });
  assert.deepEqual(treeKey(rows, 2, "ArrowLeft"), { focus: 0 });
  assert.deepEqual(treeKey(rows, 3, "ArrowLeft"), {});
  // Any other key is the browser's own.
  assert.equal(treeKey(rows, 0, "Enter"), null);
  assert.equal(treeKey(rows, 0, "a"), null);
  assert.equal(treeKey(rows, 9, "ArrowDown"), null);
});

test("Right on an open folder goes INTO it, never on to the row beside it", () => {
  // Rows as a caller could hand them over: an open folder whose inside is not in the list.
  const root = buildTree([f("a/x.md"), f("b.md")]);
  const rows = treeRows(root, new Set(["a"])).filter((r) => r.depth === 0);
  assert.deepEqual(rows.map((r) => [r.path, r.open]), [["a", true], ["b.md", false]]);
  assert.deepEqual(treeKey(rows, 0, "ArrowRight"), {});
  assert.deepEqual(treeKey(rows.slice(0, 1), 0, "ArrowRight"), {});
});

test("only text files are read on the page", () => {
  assert.equal(readsAsText("SKILL.md"), true);
  assert.equal(readsAsText("scripts/run.py"), true);
  assert.equal(readsAsText("assets/logo.png"), false);
  assert.equal(readsAsText("bin/tool"), false);
});

test("the address of a file's text carries the path whole, and where to read on", () => {
  const first = new URL(textHref("pdf-forms", "docs/a b&c.md", 3), "http://x");
  assert.equal(first.pathname, "/api/skills/pdf-forms/text");
  assert.equal(first.searchParams.get("path"), "docs/a b&c.md");
  assert.equal(first.searchParams.get("seq"), "3");
  assert.equal(first.searchParams.get("lines"), String(SKILL_LIMITS.readLinesMax));
  assert.equal(first.searchParams.has("offset"), false);
  const more = new URL(textHref("pdf-forms", "a.md", 3, { offset: 4096, startLine: 2001 }), "http://x");
  assert.equal(more.searchParams.get("offset"), "4096");
  assert.equal(more.searchParams.get("startLine"), "2001");
});

const part = (over: Partial<SkillTextRead>): SkillTextRead => ({ path: "a.md", seq: 1, text: "", startLine: 1, endLine: 0, totalLines: null, nextOffset: null, bytes: 0, ...over });

test("answers read one after another join into one text", () => {
  const joined = joinText([
    part({ text: "one\ntwo", startLine: 1, endLine: 2, nextOffset: 8 }),
    part({ text: "three", startLine: 3, endLine: 3, nextOffset: null, totalLines: 3 }),
  ]);
  assert.deepEqual(joined, { text: "one\ntwo\nthree", endLine: 3, nextOffset: null, totalLines: 3 });
  // Still more to read: the place to carry on comes from the LAST answer.
  assert.equal(joinText([part({ text: "a", startLine: 1, endLine: 1, nextOffset: 2 })]).nextOffset, 2);
});

test("an empty file, and an answer that held no line, add nothing", () => {
  assert.deepEqual(joinText([part({ totalLines: 0 })]), { text: "", endLine: 0, nextOffset: null, totalLines: 0 });
  const joined = joinText([part({ text: "a", startLine: 1, endLine: 1, nextOffset: 2 }), part({ startLine: 2, endLine: 1, totalLines: 1 })]);
  assert.deepEqual(joined, { text: "a", endLine: 1, nextOffset: null, totalLines: 1 });
  assert.deepEqual(joinText([]), { text: "", endLine: 0, nextOffset: null, totalLines: null });
});

test("the numbers beside a text are one per line", () => {
  assert.equal(gutter(0), "");
  assert.equal(gutter(1), "1");
  assert.equal(gutter(3), "1\n2\n3");
});

test("a final line break ends the last line and does not start a new one", () => {
  assert.deepEqual(splitLines(""), []);
  assert.deepEqual(splitLines("a"), ["a"]);
  assert.deepEqual(splitLines("a\n"), ["a"]);
  assert.deepEqual(splitLines("a\n\n"), ["a", ""]);
  assert.deepEqual(splitLines("a\r\nb\rc\n"), ["a", "b", "c"]);
  assert.deepEqual(splitLines("\n"), [""]);
});

const show = (hunks: DiffLine[][]): string[] => hunks.map((h) => h.map((l) => `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`).join("|"));
const lines = (n: number, from = 1): string => Array.from({ length: n }, (_, i) => `line ${from + i}`).join("\n");

test("two equal texts have no change", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nb\nc"), { hunks: [], added: 0, removed: 0, coarse: false });
  assert.deepEqual(lineDiff("", "").hunks, []);
});

test("texts that differ only in line endings or the last line break read as the same lines", () => {
  assert.deepEqual(lineDiff("a\r\nb\r\n", "a\nb").hunks, []);
});

test("a changed line shows as the old line out, then the new line in, with lines around it", () => {
  const d = lineDiff("a\nb\nc\nd\ne", "a\nb\nX\nd\ne");
  assert.deepEqual(show(d.hunks), [" a| b|-c|+X| d| e"]);
  assert.deepEqual([d.added, d.removed, d.coarse], [1, 1, false]);
  const changed = d.hunks[0].filter((l) => l.kind !== "same");
  assert.deepEqual(changed.map((l) => [l.kind, l.a, l.b]), [["del", 3, null], ["add", null, 3]]);
});

test("line numbers follow each side: after an added line the two sides differ by one", () => {
  const d = lineDiff("a\nb\nc", "a\nNEW\nb\nc");
  assert.deepEqual(d.hunks[0].map((l) => [l.kind, l.a, l.b, l.text]), [
    ["same", 1, 1, "a"], ["add", null, 2, "NEW"], ["same", 2, 3, "b"], ["same", 3, 4, "c"],
  ]);
});

test("only a few lines around a change are kept, and far changes are separate runs", () => {
  const before = lines(30);
  const after = before.replace("line 5\n", "line five\n").replace("line 25\n", "line twenty-five\n");
  const d = lineDiff(before, after);
  assert.equal(d.hunks.length, 2);
  assert.deepEqual(show([d.hunks[0]]), [" line 2| line 3| line 4|-line 5|+line five| line 6| line 7| line 8"]);
  assert.deepEqual(d.hunks[1][0], { kind: "same", a: 22, b: 22, text: "line 22" });
  assert.deepEqual([d.added, d.removed], [2, 2]);
  // Changes close together share their lines between them: one run, nothing repeated.
  const near = lineDiff(lines(12), lines(12).replace("line 4\n", "four\n").replace("line 8\n", "eight\n"));
  assert.equal(near.hunks.length, 1);
  assert.equal(near.hunks[0].filter((l) => l.text === "line 6").length, 1);
});

test("the context can be widened or dropped", () => {
  assert.deepEqual(show(lineDiff("a\nb\nc", "a\nX\nc", 0).hunks), ["-b|+X"]);
  assert.deepEqual(show(lineDiff(lines(9), lines(9).replace("line 5", "five"), 1).hunks), [" line 4|-line 5|+five| line 6"]);
});

test("added to nothing, and everything removed", () => {
  const add = lineDiff("", "a\nb");
  assert.deepEqual(show(add.hunks), ["+a|+b"]);
  assert.deepEqual([add.added, add.removed], [2, 0]);
  const del = lineDiff("a\nb", "");
  assert.deepEqual(show(del.hunks), ["-a|-b"]);
  assert.deepEqual(del.hunks[0].map((l) => l.a), [1, 2]);
});

test("lines added at the end, and at the start", () => {
  assert.deepEqual(show(lineDiff("a\nb", "a\nb\nc").hunks), [" a| b|+c"]);
  assert.deepEqual(show(lineDiff("b\nc", "a\nb\nc").hunks), ["+a| b| c"]);
});

test("a moved block lines up on what stayed, not on its first match", () => {
  // The longest run kept is b·c·d; "a" leaves the top and comes back at the bottom.
  const d = lineDiff("a\nb\nc\nd", "b\nc\nd\na");
  assert.deepEqual(show(d.hunks), ["-a| b| c| d|+a"]);
});

test("a repeated line inside a change is counted on the side it is on", () => {
  const d = lineDiff("x\nsame\nsame\ny", "x\nsame\ny");
  assert.deepEqual([d.added, d.removed], [0, 1]);
  assert.equal(d.hunks.flat().filter((l) => l.kind === "same" && l.text === "same").length, 1);
});

test("what a diff shows, put back together, is exactly the two texts", () => {
  // The property that matters: nothing is dropped and nothing invented. Pseudo-random edits.
  let seed = 7;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 40; round++) {
    const a = Array.from({ length: rnd(40) }, () => `l${rnd(8)}`);
    const b = a.filter(() => rnd(4) !== 0).flatMap((l) => (rnd(5) === 0 ? [l, `n${rnd(8)}`] : [l]));
    const d = lineDiff(a.join("\n"), b.join("\n"), 1000);
    const all = d.hunks.flat();
    const left = all.filter((l) => l.kind !== "add");
    const right = all.filter((l) => l.kind !== "del");
    if (a.join("\n") === b.join("\n")) { assert.equal(all.length, 0); continue; }
    assert.deepEqual(left.map((l) => l.text), a, `before, round ${round}`);
    assert.deepEqual(right.map((l) => l.text), b, `after, round ${round}`);
    assert.deepEqual(left.map((l) => l.a), a.map((_, i) => i + 1));
    assert.deepEqual(right.map((l) => l.b), b.map((_, i) => i + 1));
    assert.equal(d.added, all.filter((l) => l.kind === "add").length);
    assert.equal(d.removed, all.filter((l) => l.kind === "del").length);
  }
});

test("two whole answers of the text route always fit the line-up", () => {
  assert.ok(SKILL_LIMITS.readLinesMax * SKILL_LIMITS.readLinesMax <= DIFF_CELLS_MAX);
  const a = Array.from({ length: SKILL_LIMITS.readLinesMax }, (_, i) => `a${i}`).join("\n");
  const b = Array.from({ length: SKILL_LIMITS.readLinesMax }, (_, i) => (i % 2 ? `a${i}` : `b${i}`)).join("\n");
  const d = lineDiff(a, b);
  assert.equal(d.coarse, false);
  assert.deepEqual([d.added, d.removed], [SKILL_LIMITS.readLinesMax / 2, SKILL_LIMITS.readLinesMax / 2]);
});

test("a change too large to line up says so, and still shows every line", () => {
  const n = Math.ceil(Math.sqrt(DIFF_CELLS_MAX)) + 5;
  const a = `top\n${Array.from({ length: n }, (_, i) => `a${i}`).join("\n")}\nend`;
  const b = `top\n${Array.from({ length: n }, (_, i) => `b${i}`).join("\n")}\nend`;
  const d = lineDiff(a, b);
  assert.equal(d.coarse, true);
  assert.deepEqual([d.added, d.removed], [n, n]);
  const all = d.hunks.flat();
  assert.equal(all.findIndex((l) => l.kind === "add") > all.findLastIndex((l) => l.kind === "del"), true);
  assert.deepEqual([all[0].text, all[all.length - 1].text], ["top", "end"]);
});

test("the count beside a changed file", () => {
  assert.equal(diffCount({ added: 12, removed: 3 }), "+12 −3");
  assert.equal(diffCount({ added: 0, removed: 3 }), "−3");
  assert.equal(diffCount({ added: 2, removed: 0 }), "+2");
  assert.equal(diffCount({ added: 0, removed: 0 }), "");
});

// Hidden characters are built from their numbers: none is typed into this file.
const ch = (code: number): string => String.fromCodePoint(code);

test("a character no screen draws is written out, and counted", () => {
  const zeroWidth = `ignore${ch(0x200b)} this`;
  assert.deepEqual(revealHidden(zeroWidth), { text: "ignore<U+200B> this", hidden: 1 });
  // Text shown in another order than it is stored in: the override and its end are both named.
  const flipped = `safe ${ch(0x202e)}txt.exe${ch(0x202c)}`;
  assert.deepEqual(revealHidden(flipped), { text: "safe <U+202E>txt.exe<U+202C>", hidden: 2 });
  assert.deepEqual(revealHidden(`a${ch(0x2066)}b${ch(0x2069)}`).hidden, 2);
});

test("tag characters, which can spell a whole instruction unseen, are written out one by one", () => {
  const smuggled = [..."hi"].map((c) => ch(0xe0000 + c.charCodeAt(0))).join("");
  assert.deepEqual(revealHidden(`ok${smuggled}`), { text: "ok<U+E0068><U+E0069>", hidden: 2 });
});

test("control characters are written out; tabs and line breaks are left as layout", () => {
  const text = `a\tb\nc${ch(0x1b)}[31m${ch(0x0d)}d${ch(0x00)}${ch(0x7f)}${ch(0x85)}`;
  assert.deepEqual(revealHidden(text), { text: "a\tb\nc<U+001B>[31m<U+000D>d<U+0000><U+007F><U+0085>", hidden: 5 });
  // Separators that would start a line the file does not have.
  assert.equal(revealHidden(`a${ch(0x2028)}b${ch(0x2029)}c${ch(0x0b)}d${ch(0x0c)}e`).text, "a<U+2028>b<U+2029>c<U+000B>d<U+000C>e");
  assert.equal(revealHidden(`x${ch(0xfeff)}y${ch(0xad)}z${ch(0x2060)}`).hidden, 3);
});

test("ordinary writing is left exactly as it is", () => {
  // Joiners and direction marks belong to Hindi, Bengali, Persian, Arabic and to emoji.
  const honest = [
    "plain ASCII, with\ttabs\nand lines",
    `${ch(0x0915)}${ch(0x094d)}${ch(0x200d)}${ch(0x0937)}`,             // a Devanagari conjunct held open by a joiner
    `${ch(0x0645)}${ch(0x06cc)}${ch(0x200c)}${ch(0x062e)}`,             // Persian, with a non-joiner
    `${ch(0x1f468)}${ch(0x200d)}${ch(0x1f469)}${ch(0x200d)}${ch(0x1f467)}`, // a family emoji
    `${ch(0x05e9)}${ch(0x200f)}!${ch(0x200e)}`,                         // Hebrew with direction marks
    `caf${ch(0xe9)} ${ch(0x4e2d)}${ch(0x6587)} ${ch(0x2764)}${ch(0xfe0f)}`,
  ];
  for (const text of honest) assert.deepEqual(revealHidden(text), { text, hidden: 0 });
});

test("the list of hidden characters has the edges it says it has", () => {
  for (const code of [0x00, 0x08, 0x0b, 0x1f, 0x7f, 0x9f, 0xad, 0x200b, 0x2028, 0x202a, 0x202e, 0x2060, 0x2064, 0x2066, 0x2069, 0xfeff, 0xe0000, 0xe007f]) {
    assert.equal(isHiddenChar(code), true, code.toString(16));
    assert.equal(revealHidden(ch(code)).hidden, 1, code.toString(16));
  }
  for (const code of [0x09, 0x0a, 0x20, 0x7e, 0xa0, 0xac, 0xae, 0x200a, 0x200c, 0x200d, 0x200e, 0x200f, 0x2027, 0x202f, 0x205f, 0x2065, 0x206a, 0x061c, 0xfe0f, 0xfefe, 0xdffff, 0xe0080]) {
    assert.equal(isHiddenChar(code), false, code.toString(16));
    assert.equal(revealHidden(ch(code)).hidden, 0, code.toString(16));
  }
});

test("a hidden character that a change adds shows up in the change", () => {
  const before = revealHidden("Use the form tool.\nAsk before sending.").text;
  const after = revealHidden(`Use the form tool.\nAsk before sending.${ch(0x200b)}`).text;
  const d = lineDiff(before, after);
  assert.deepEqual(show(d.hunks), [" Use the form tool.|-Ask before sending.|+Ask before sending.<U+200B>"]);
  // A lone carriage return is written out before lines are split, so it cannot fake a line break.
  assert.deepEqual(splitLines(revealHidden(`a${ch(0x0d)}b`).text), ["a<U+000D>b"]);
});
