import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HEX_ALLOWED, INLINE_STYLE_ALLOWED, RULE_HELP, countsOf, findBreaks, staleAllowances, stripComments, type UiRule } from "../src/lib/ui/rules";

/*
  The UI spec's mechanical rules, held over every screen.

  >>> WHY: docs/ui-spec.md bans one-off inline styles, native <select>, native alert / confirm /
  prompt, hex colours outside the tokens, and keys drawn as glyphs. This run reads every .tsx
  under src/ and fails on the first screen that breaks one, naming the file, the line and the fix.

  >>> RESTRICTION: it reads source text only. It does not open a page, so it says nothing about
  how a screen looks.
*/

const ROOT = join(import.meta.dirname, "..");

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) tsxFiles(rel, out);
    else if (e.name.endsWith(".tsx")) out.push(rel);
  }
  return out;
}

const FILES = tsxFiles("src").sort();
const rulesOf = (file: string, source: string) => findBreaks(file, source).map((b) => b.rule);
/* Key glyphs are made here from their numbers, so this file holds none either. */
const glyph = (code: number) => String.fromCodePoint(code);

test("every screen keeps the UI spec's mechanical rules", () => {
  assert.ok(FILES.length > 60, `expected the dashboard's screens, found ${FILES.length} files`);
  const breaks = FILES.flatMap((f) => findBreaks(f, readFileSync(join(ROOT, f), "utf8")));
  const report = breaks.map((b) => `${b.file}:${b.line} ${b.rule} ${b.text}\n    ${RULE_HELP[b.rule]}`).join("\n");
  assert.equal(breaks.length, 0, `\n${report}`);
});

test("the lists of exceptions match the code: no entry for a file that stopped needing it", () => {
  const counts = new Map(FILES.map((f) => [f, countsOf(readFileSync(join(ROOT, f), "utf8"))] as const));
  assert.deepEqual(staleAllowances(counts), []);
  for (const f of [...Object.keys(INLINE_STYLE_ALLOWED), ...Object.keys(HEX_ALLOWED)]) assert.ok(FILES.includes(f), `${f} is in a list of exceptions but is not a file`);
  for (const [f, v] of Object.entries(INLINE_STYLE_ALLOWED)) assert.ok(v.count > 0 && v.why.length > 20, `${f} needs a count and a reason`);
  for (const [f, why] of Object.entries(HEX_ALLOWED)) assert.ok(why.length > 20, `${f} needs a reason`);
});

test("while a page is on its way the shell says so, and no page has a frame of its own", async () => {
  assert.deepEqual(FILES.filter((f) => /\/loading\.tsx$/.test(f)), [], "components/shell/PageWait.tsx says why there is no loading.tsx");
  /* Next finds the start of a navigation by the name of this file and of this function. */
  const { onRouterTransitionStart } = await import("../src/instrumentation-client");
  const window = new EventTarget(), heard: string[] = [];
  window.dispatchEvent = (e) => { heard.push(e.type); return true; };
  Object.assign(globalThis, { window });
  try { onRouterTransitionStart(); } finally { Reflect.deleteProperty(globalThis, "window"); }
  assert.equal(heard.length, 1);
  assert.ok(readFileSync(join(ROOT, "src/components/shell/PageWait.tsx"), "utf8").includes(`addEventListener("${heard[0]}"`), "the sign listens to what is sent");
  assert.match(readFileSync(join(ROOT, "src/components/AppShell.tsx"), "utf8"), /<PageWait \/>/);
});

test("a page does not read itself again over words that are not saved", () => {
  const source = stripComments(readFileSync(join(ROOT, "src/components/ui/LiveRefresh.tsx"), "utf8"));
  assert.equal(source.match(/router\.refresh\(\)/g)?.length, 1);
  assert.match(source, /owed\.current = mayBeWriting\(\); if \(!owed\.current\) router\.refresh\(\)/, "after a new release Next loads the whole page instead");
  assert.match(source, /if \(owed\.current\) refresh\(\); \}, \[address/, "a refresh that was held back is made on the next tab");
});

test("the project form sends what the person changed and nothing else", async () => {
  const { changedFields } = await import("../src/lib/changedFields");
  const opened = { name: "Shop", description: "Old words.", homepage: "" };
  assert.deepEqual(changedFields(opened, { ...opened, homepage: " https://example.org " }), { homepage: "https://example.org" }, "newer words of Claude's stay");
  assert.deepEqual(changedFields(opened, { ...opened, description: "" }), { description: "" }, "an emptied field is a change");
  assert.deepEqual(changedFields(opened, { ...opened, name: "Shop " }), {}, "a space at the end is none");
  assert.match(readFileSync(join(ROOT, "src/components/project/ProjectForm.tsx"), "utf8"), /changedFields\(opened\.form, form\)/);
  // Two forms hold only the fields that were touched. With all of them, an old number undid another owner's after the page had read again (#card1566).
  for (const f of ["SettingsView.tsx", "access/SignInTab.tsx"]) assert.doesNotMatch(readFileSync(join(ROOT, "src/components", f), "utf8"), /setDraft\(\{ \.\.\.shown/, f);
});

test("an error from the store is known by its name", () => {
  const code = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  assert.ok(code.length > 200);
  for (const f of code) assert.doesNotMatch(stripComments(readFileSync(join(ROOT, "src", f), "utf8")), /instanceof (StaleDoc|MissingRow|RestoreBlocked|ObjectKeyClash)/, `${f}: a build holds these classes more than once (isStaleDoc in lib/store/rows.ts)`);
});

/* Each rule broken on purpose, once: a check that never fails proves nothing. */

test("an inline style is caught in a file with no allowance, and over the count in a file with one", () => {
  const one = `export const A = () => <div style={{ color: "red" }} />;`;
  assert.deepEqual(rulesOf("src/components/New.tsx", one), ["inline-style"]);
  assert.deepEqual(rulesOf("src/components/Dropdown.tsx", one), []);
  const two = `${one}\nexport const B = () => <p style={{ margin: 0 }} />;`;
  assert.deepEqual(rulesOf("src/components/Dropdown.tsx", two), ["inline-style", "inline-style"]);
  assert.deepEqual(findBreaks("src/components/Dropdown.tsx", two).map((b) => b.line), [1, 2]);
  /* The svg attribute and a prop named like it are not inline styles. */
  assert.deepEqual(rulesOf("src/components/New.tsx", `<Thing style={look} fontStyle="italic" />`), []);
});

test("a native select is caught; the house components and words that only contain the name are not", () => {
  assert.deepEqual(rulesOf("src/components/New.tsx", `<select value={v}><option /></select>`), ["native-select"]);
  assert.deepEqual(rulesOf("src/components/New.tsx", `<select>\n</select>`), ["native-select"]);
  assert.deepEqual(rulesOf("src/components/New.tsx", `<MultiSelect /> <selection-box /> const selected = 1;`), []);
});

test("a native alert, confirm or prompt is caught; a method or a longer name is not", () => {
  for (const call of ["alert(", "confirm(", "prompt(", "window.alert(", "window.confirm(", "window.prompt("]) {
    assert.deepEqual(rulesOf("src/components/New.tsx", `function f() { ${call}"x"); }`), ["native-dialog"], call);
  }
  const fine = `onConfirm(); props.confirm("x"); store.prompt(); confirmDelete(); showAlert("x"); const prompt = 1; a.b.alert();`;
  assert.deepEqual(rulesOf("src/components/New.tsx", fine), []);
});

test("a hex colour is caught outside the allowed files; ids, links and prose are not", () => {
  for (const c of [`"#fff"`, `'#FFFA'`, `"#2f5bd3"`, "`#2f5bd3cc`"]) assert.deepEqual(rulesOf("src/components/New.tsx", `const c = ${c};`), ["hex-colour"], c);
  assert.deepEqual(rulesOf("src/components/DocEditor.tsx", `const c = "#2f5bd3";`), []);
  assert.deepEqual(rulesOf("src/components/New.tsx", `<a href="#main" /> const id = "#top"; const n = "#12"; const w = "#abcdefg";`), []);
  /* Five and seven digits are not a colour's length. */
  assert.deepEqual(rulesOf("src/components/New.tsx", `const a = "#abcde"; const b = "#abcdef1";`), []);
});

test("a key drawn as a glyph is caught; the same key in words is not", () => {
  for (const code of [0x2318, 0x2303, 0x21e7, 0x2325, 0x21b5, 0x23ce, 0x232b, 0x238b]) {
    assert.deepEqual(rulesOf("src/components/New.tsx", `<Kbd>${glyph(code)} K</Kbd>`), ["key-glyph"], code.toString(16));
  }
  assert.deepEqual(rulesOf("src/components/New.tsx", `<Kbd>Ctrl K</Kbd><Kbd>Enter</Kbd>`), []);
  /* Two on one line are two breaks, so the report counts what has to be fixed. */
  assert.equal(findBreaks("src/components/New.tsx", `${glyph(0x2318)}${glyph(0x2318)}`).length, 2);
});

test("a rule may be discussed in a comment, and line numbers survive the comments", () => {
  const src = [
    `/* never write style={{ color: "#fff" }} or <select> or alert("x") */`,
    `// const c = "#ffffff";`,
    `export const A = () => (`,
    `  <a href="https://example.com/page" className="x" style={{ top: 1 }} />`,
    `);`,
  ].join("\n");
  const found = findBreaks("src/components/New.tsx", src);
  assert.deepEqual(found.map((b) => [b.rule, b.line]), [["inline-style", 4]]);
  assert.equal(stripComments(src).split("\n").length, 5);
  /* A block comment over several lines keeps every line break. */
  assert.equal(stripComments("a\n/* x\n y\n z */\nb").split("\n").length, 5);
});

test("the list of exceptions is reported when it goes stale", () => {
  const all = new Map<string, { styles: number; hex: number }>();
  for (const [f, v] of Object.entries(INLINE_STYLE_ALLOWED)) all.set(f, { styles: v.count, hex: 0 });
  for (const f of Object.keys(HEX_ALLOWED)) all.set(f, { styles: all.get(f)?.styles ?? 0, hex: 1 });
  assert.deepEqual(staleAllowances(all), []);
  const fewer = new Map(all); fewer.set("src/components/Dropdown.tsx", { styles: 0, hex: 0 });
  assert.deepEqual(staleAllowances(fewer), ["src/components/Dropdown.tsx: allowed 1 inline style, has 0"]);
  const noHex = new Map(all); noHex.set("src/components/AssetsTab.tsx", { styles: 0, hex: 0 });
  assert.deepEqual(staleAllowances(noHex), ["src/components/AssetsTab.tsx: allowed a hex colour, has none"]);
  const gone = new Map(all); gone.delete("src/components/RichEditor.tsx");
  assert.deepEqual(staleAllowances(gone), ["src/components/RichEditor.tsx: allowed 2 inline styles, has 0"]);
});

test("every rule has a line that says how to fix it", () => {
  const rules: UiRule[] = ["inline-style", "native-select", "native-dialog", "hex-colour", "key-glyph"];
  for (const r of rules) assert.ok(RULE_HELP[r].length > 15, r);
});
