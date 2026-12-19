import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPick, findTrigger, matchSkills, pickerKey, pickerStatus, toPickerSkills, PICKER_ROWS, type PickerSkill } from "../src/components/skills/skillPicker";
import { skillRefsIn } from "../src/lib/skills/refs";

/*
  The `//` skill picker in the prompt editor, without a browser: when it opens, what it finds,
  what each key does, what it inserts, what a screen reader hears.
*/

const at = (text: string) => findTrigger(text, text.length);

test("trigger: // at the start of a word opens it, with what follows as the query", () => {
  assert.deepEqual(at("//"), { from: 0, query: "", inCode: false });
  assert.deepEqual(at("Use //next"), { from: 4, query: "next", inCode: false });
  assert.deepEqual(at("line one\n//re"), { from: 9, query: "re", inCode: false });
  assert.deepEqual(at("(see\t//a-b"), { from: 5, query: "a-b", inCode: false });
  assert.deepEqual(at("(//a"), { from: 1, query: "a", inCode: false }, "after an opening bracket");
  // The caret, not the end of the text, decides.
  assert.deepEqual(findTrigger("x //ab and more", 6), { from: 2, query: "ab", inCode: false });
});

test("trigger: not inside a word, an address, a fenced code block, or after a space in the query", () => {
  for (const text of ["https://", "see https://exa", "a//b", "///", "x // comment", "/", "", "// "]) assert.equal(at(text), null, JSON.stringify(text));
  assert.equal(at("```js\nconst a = 1;\n//"), null, "a comment in a fenced block");
  assert.equal(at("~~~\n//x"), null);
  assert.deepEqual(at("```js\nx\n```\n//x"), { from: 12, query: "x", inCode: false }, "after the block closes it works again");
  assert.equal(at(`//${"a".repeat(65)}`), null, "longer than any skill name");
  assert.equal(findTrigger("//x", 99), null, "a caret past the end is no caret");
});

test("trigger: inside inline code the reference goes in without its own backticks", () => {
  assert.deepEqual(at("Run `//ne"), { from: 5, query: "ne", inCode: true });
  assert.deepEqual(at("Run `a` then //ne"), { from: 13, query: "ne", inCode: false });
  assert.deepEqual(at("`a`\nRun `//ne"), { from: 9, query: "ne", inCode: true }, "counted on the caret's line only");
});

const SKILLS: PickerSkill[] = [
  { name: "react", title: "React", description: "Components and hooks; used by Next.js too." },
  { name: "nextjs", title: "Next.js", description: "The App Router, data fetching, deployment." },
  { name: "next-auth", title: "Auth.js", description: "Sign-in for Next.js." },
  { name: "gcp-run", title: "Cloud Run", description: "Deploy containers. Café notes." },
];

test("matching: name start, then name inside, then title, then description; ties by name; nothing typed lists all by name", () => {
  assert.deepEqual(matchSkills(SKILLS, "").shown.map((s) => s.name), ["gcp-run", "next-auth", "nextjs", "react"]);
  assert.deepEqual(matchSkills(SKILLS, "next").shown.map((s) => s.name), ["next-auth", "nextjs", "react"], "react only by its description");
  assert.deepEqual(matchSkills(SKILLS, "auth").shown.map((s) => s.name), ["next-auth"]);
  assert.deepEqual(matchSkills(SKILLS, "js").shown.map((s) => s.name), ["nextjs", "next-auth", "react"], "a name holding it, then a title, then a description");
  assert.deepEqual(matchSkills(SKILLS, "deploy").shown.map((s) => s.name), ["gcp-run", "nextjs"], "two descriptions: by name");
  assert.deepEqual(matchSkills(SKILLS, "CAFE").shown.map((s) => s.name), ["gcp-run"], "case and accents do not matter");
  assert.deepEqual(matchSkills(SKILLS, "zzz"), { shown: [], total: 0 });
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `s${String(i).padStart(2, "0")}`, title: "", description: "" }));
  const found = matchSkills(many, "s");
  assert.equal(found.shown.length, PICKER_ROWS);
  assert.equal(found.total, 30);
});

test("keys: Up and Down move and wrap; Enter and Tab insert; Esc closes; anything else is the field's", () => {
  assert.deepEqual(pickerKey("ArrowDown", 0, 3), { type: "move", index: 1 });
  assert.deepEqual(pickerKey("ArrowDown", 2, 3), { type: "move", index: 0 });
  assert.deepEqual(pickerKey("ArrowUp", 0, 3), { type: "move", index: 2 });
  assert.deepEqual(pickerKey("Enter", 1, 3), { type: "pick", index: 1 });
  assert.deepEqual(pickerKey("Tab", 7, 3), { type: "pick", index: 2 }, "a stale index is kept in range");
  assert.deepEqual(pickerKey("Escape", 0, 0), { type: "close" });
  for (const k of ["a", "Home", "End", "ArrowLeft", "Backspace"]) assert.equal(pickerKey(k, 0, 3), null, k);
  assert.equal(pickerKey("Enter", 0, 0), null, "no rows: Enter is a new line");
  assert.equal(pickerKey("ArrowDown", 0, 0), null);
});

test("insert: //query becomes `skill:<name>` and a space, the caret after it; inside code, bare", () => {
  const text = "Use //nex for the pages.";
  const t = findTrigger(text, 9)!;
  assert.deepEqual(applyPick(text, 9, t, "nextjs"), { text: "Use `skill:nextjs` for the pages.", caret: 18 });
  const end = "Use //nex";
  assert.deepEqual(applyPick(end, end.length, at(end)!, "nextjs"), { text: "Use `skill:nextjs` ", caret: 19 });
  const code = "Run `//ne`";
  assert.deepEqual(applyPick(code, 9, findTrigger(code, 9)!, "nextjs"), { text: "Run `skill:nextjs`", caret: 17 });
  // What is inserted is what the work prompt finds and tells Claude to load.
  assert.deepEqual(skillRefsIn(applyPick(text, 9, t, "nextjs").text), ["nextjs"]);
});

test("status: what a screen reader hears, in words, for every state", () => {
  const found = matchSkills(SKILLS, "next");
  assert.equal(pickerStatus("loading", "", found, 0), "Loading skills");
  assert.match(pickerStatus("failed", "", found, 0), /could not be loaded/);
  assert.match(pickerStatus("ready", "", { shown: [], total: 0 }, 0), /No skill is published yet/);
  assert.equal(pickerStatus("ready", "zzz", { shown: [], total: 0 }, 4), 'No skill matches "zzz". Esc closes.');
  assert.equal(pickerStatus("ready", "next", found, 4), "3 skills match. Up and Down choose, Enter inserts, Esc closes.");
  assert.equal(pickerStatus("ready", "auth", matchSkills(SKILLS, "auth"), 4), "1 skill matches. Up and Down choose, Enter inserts, Esc closes.");
  assert.match(pickerStatus("ready", "s", { shown: [1, 2], total: 9 }, 9), /^9 skills match, 2 shown; type more of the name\./);
});

test("the list: published skills only, valid names only, text cut short, by name", () => {
  const got = toPickerSkills({
    skills: [
      { name: "zeta", title: "Z", description: "  many\n  spaces  ", published: { seq: 1 } },
      { name: "draft", title: "D", description: "", published: null },
      { name: "Bad Name", title: "B", description: "", published: { seq: 1 } },
      { name: "alpha", title: "", description: "x".repeat(500), published: { seq: 2 } },
      null,
    ],
  });
  assert.deepEqual(got.map((s) => s.name), ["alpha", "zeta"]);
  assert.equal(got[0].title, "alpha", "no title: the name");
  assert.equal(got[0].description.length, 160);
  assert.equal(got[1].description, "many spaces");
  assert.deepEqual(toPickerSkills(null), []);
  assert.deepEqual(toPickerSkills({ skills: "no" }), []);
});
