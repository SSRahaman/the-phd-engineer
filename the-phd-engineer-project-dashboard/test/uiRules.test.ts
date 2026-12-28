import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HEX_ALLOWED, INLINE_STYLE_ALLOWED, NEVER_EARLY, OWN_FETCH, RULE_HELP, countsOf, findBreaks, staleAllowances, stripComments, type UiRule } from "../src/lib/ui/rules";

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
  const window = Object.assign(new EventTarget(), { history: {} }), heard: string[] = [];
  window.dispatchEvent = (e) => { heard.push(e.type); return true; };
  Object.assign(globalThis, { window });
  try { (await import("../src/instrumentation-client")).onRouterTransitionStart("/projects", "push"); } finally { Reflect.deleteProperty(globalThis, "window"); }
  assert.equal(heard.length, 1);
  assert.ok(readFileSync(join(ROOT, "src/components/shell/PageWait.tsx"), "utf8").includes(`addEventListener("${heard[0]}"`), "the sign listens to what is sent");
  assert.match(readFileSync(join(ROOT, "src/components/AppShell.tsx"), "utf8"), /<PageWait \/>/);
});

test("the project form sends what the person changed and nothing else", async () => {
  const { changedFields } = await import("../src/lib/changedFields");
  const opened = { name: "Shop", description: "Old words.", homepage: "" };
  assert.deepEqual(changedFields(opened, { ...opened, homepage: " https://example.org " }), { homepage: "https://example.org" }, "newer words of Claude's stay");
  assert.deepEqual(changedFields(opened, { ...opened, description: "" }), { description: "" }, "an emptied field is a change");
  assert.deepEqual(changedFields(opened, { ...opened, name: "Shop " }), {}, "a space at the end is none");
  const form = readFileSync(join(ROOT, "src/components/project/ProjectForm.tsx"), "utf8");
  assert.match(form, /changedFields\(sent\.was as Form, sent\.value as Form\)/, "compared with what each field was when the person began with it");
  assert.match(form, /area\("description", 3/, "a field of one line made one of the lines that Claude wrote (#card1796)");
  for (const f of ["project/OverviewTab.tsx", "SharedReader.tsx"]) assert.match(readFileSync(join(ROOT, "src/components", f), "utf8"), /<MarkdownViewer value=\{(p|item)\.description\} rich/, `${f}: its lines are shown as lines`);
  assert.match(form, /\{ \.\.\.body, was: sent!\.was \}/, "and the server is told, so that it can refuse");
  assert.match(form, /status === 401 \|\| status === 404 \? plain/, "the answers to a sign-in that ended and to a deleted project are written for programs");
  assert.match(form, /: answer\?\.error \|\| plain\)/, "why only an admin may change this is said in the server's words");
  // Two forms hold only the fields that were touched. With all of them, an old number undid another owner's after the page had read again (#card1566).
  for (const f of ["SettingsView.tsx", "access/SignInTab.tsx"]) assert.doesNotMatch(readFileSync(join(ROOT, "src/components", f), "utf8"), /setDraft\(\{ \.\.\.shown/, f);
});

test("an error from the store is known by its name", () => {
  const code = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  assert.ok(code.length > 200);
  for (const f of code) assert.doesNotMatch(stripComments(readFileSync(join(ROOT, "src", f), "utf8")), /instanceof (StaleDoc|MissingRow|RestoreBlocked|ObjectKeyClash)/, `${f}: a build holds these classes more than once (isStaleDoc in lib/store/rows.ts)`);
});

test("what a script or a computer signs in with has one name for a person: token, as the tab in Access says", () => {
  // The window on Devices and phd logout called it an access key, and phd login an API key.
  const under = (dir: string, ending: string) => readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(ending)).map((f) => join(ROOT, dir, f));
  const read = [...under("src", ".tsx"), join(ROOT, "src/lib/guide.ts"), ...under("../phd documentation/user documentation", ".md"), ...under("../the-phd-engineer/lib/commands", ".mjs"), join(ROOT, "../the-phd-engineer/lib/config.mjs")];
  assert.ok(read.length > 150);
  assert.deepEqual(read.filter((f) => /\b(access|API) keys?\b/i.test(f.endsWith(".md") ? readFileSync(f, "utf8") : stripComments(readFileSync(f, "utf8")))), []);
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

test("a form that would put a password, an address or a code into the web address is caught (#card1604)", () => {
  const form = (more: string, field: string) => rulesOf("src/components/New.tsx", `<div>\n<form className="stack"${more} onSubmit={(e) => { e.preventDefault(); void save(); }}>\n<Field label="It"><input className="input" ${field} onChange={(e) => set(e.target.value)} /></Field><button type="submit" className="btn" disabled={busy || !ready}>Go</button></form></div>`);
  for (const field of [`type="password" name="password"`, `name="email" type="email"`, `name="code" autoComplete="one-time-code"`]) {
    assert.deepEqual(form("", field), ["form-in-address"], field);
    assert.deepEqual(form(` method="post"`, field), [], field);
  }
  assert.deepEqual(form("", `type="password"`), [], "a field without a name is not sent");
  assert.deepEqual(form("", `name="title"`), []);
});

test("a form whose button does not wait for the page's script is caught (#card1613)", () => {
  const form = (button: string, file = "src/components/New.tsx") => rulesOf(file, `<form ref={form} method="post" onSubmit={submit}><input type="password" name="password" value={password} /><button type="submit" className="btn btn-primary"${button}>Go</button></form>`);
  assert.deepEqual(form(""), ["early-words"]);
  assert.deepEqual(form(` disabled={busy}`), ["early-words"]);
  assert.deepEqual(form(` disabled={busy || !ready}`), []);
  for (const file of Object.keys(NEVER_EARLY)) {
    assert.deepEqual(form("", file), []);
    assert.match(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), /name="[^"]+"/, `${file}: has no field any more, so its line in NEVER_EARLY can go`);
  }
});

test("a list that opens below a mouse at rest and loses its current choice is caught (#card1661)", () => {
  assert.deepEqual(rulesOf("src/components/New.tsx", `<li role="option" onMouseEnter={() => setActive(i)} />`), ["resting-mouse"]);
  assert.deepEqual(rulesOf("src/components/New.tsx", `<li role="option" onMouseMove={() => { if (i !== active) setActive(i); }} />`), []);
  assert.deepEqual(rulesOf("src/components/Tooltip.tsx", `<span onMouseEnter={show} />`), []);
});

test("a button that draws more rows and leaves the keyboard behind is caught (#card1670)", () => {
  assert.deepEqual(rulesOf("src/components/New.tsx", `<button type="button" className="btn" onClick={() => setN(n + 40)}>Show {Math.min(40, all - n)} more</button>`), ["more-rows"]);
  assert.deepEqual(rulesOf("src/components/New.tsx", `<button type="button" className="btn" onClick={(e) => more(e.currentTarget)}>Show {Math.min(40, all - n)} more</button>`), []);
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
  const all = new Map<string, { styles: number; hex: number; fetches: number }>();
  for (const [f, v] of Object.entries(INLINE_STYLE_ALLOWED)) all.set(f, { styles: v.count, hex: 0, fetches: 0 });
  for (const f of Object.keys(HEX_ALLOWED)) all.set(f, { styles: all.get(f)?.styles ?? 0, hex: 1, fetches: 0 });
  for (const f of Object.keys(OWN_FETCH)) all.set(f, { styles: all.get(f)?.styles ?? 0, hex: all.get(f)?.hex ?? 0, fetches: 1 });
  assert.deepEqual(staleAllowances(all), []);
  const fewer = new Map(all); fewer.set("src/components/Dropdown.tsx", { styles: 0, hex: 0, fetches: 0 });
  assert.deepEqual(staleAllowances(fewer), ["src/components/Dropdown.tsx: allowed 1 inline style, has 0"]);
  const noHex = new Map(all); noHex.set("src/components/AssetsTab.tsx", { styles: 0, hex: 0, fetches: 0 });
  assert.deepEqual(staleAllowances(noHex), ["src/components/AssetsTab.tsx: allowed a hex colour, has none"]);
  const gone = new Map(all); gone.delete("src/components/RichEditor.tsx");
  assert.deepEqual(staleAllowances(gone), ["src/components/RichEditor.tsx: allowed 2 inline styles, has 0"]);
});

test("every rule has a line that says how to fix it", () => {
  const rules: UiRule[] = ["inline-style", "native-select", "native-dialog", "hex-colour", "key-glyph", "form-in-address", "early-words", "own-fetch", "resting-mouse", "more-rows"];
  for (const r of rules) assert.ok(RULE_HELP[r].length > 15, r);
});

test("what somebody else took away first is no failure in a list of Access: its row goes (#card1797)", () => {
  const read = (f: string) => readFileSync(join(ROOT, "src/components/access", f), "utf8");
  for (const f of ["TokensTab.tsx", "DevicesTab.tsx", "PersonSignIns.tsx", "PeopleTab.tsx", "AppsTab.tsx"]) assert.match(read(f), /if \(!r\.ok && r\.status !== 404\)/, f);
  assert.equal(read("PeopleTab.tsx").match(/was not changed\.`\)\); if \(r\.status === 404\) people\.reload\(\); return;/g)?.length, 2, "a role, and turning off or on");
});

test("a screen asks the server through the helpers, which notice that the sign-in has ended (#card1655)", async () => {
  assert.deepEqual(rulesOf("src/components/New.tsx", 'const res = await fetch("/api/x", { method: "DELETE" });'), ["own-fetch"]);
  assert.deepEqual(rulesOf("src/components/New.tsx", "notes.refetch(); store.fetch(1);\n// fetch(url)"), []);
  assert.deepEqual(rulesOf("src/components/shell/UserMenu.tsx", 'fetch("/api/auth/logout")'), [], "an exception with a reason");
  for (const [f, why] of Object.entries(OWN_FETCH)) assert.ok(FILES.includes(f) && why.length > 20, `${f} needs to exist, and a reason`);

  const { failure, refusal } = await import("../src/components/board/api");
  const said = (status: number, error: string | null = null) => refusal("The project was not deleted.", { ok: false, status, data: null, error });
  assert.equal(said(409, "Another project has that name."), "Another project has that name.", "the server knows why");
  assert.equal(said(401, "unauthorized"), "The project was not deleted. Your sign-in has ended. Sign in again.", "not a word for programs, and not \"try again\"");
  assert.match(said(404, "not found"), /This was deleted meanwhile/);
  assert.equal(said(404, "This folder was deleted meanwhile. Choose another folder."), "This folder was deleted meanwhile. Choose another folder.", "the server knows what is gone and what helps");
  assert.equal(said(403, 'forbidden — this needs the "admin" permission'), "The project was not deleted. You do not have permission for this.", "a word for programs");
  assert.match(said(0), /The server could not be reached/);
  assert.equal(said(500), failure("The project was not deleted.", { ok: false, status: 500, data: null, error: null }));
});

test("what goes away as it is pressed hands the keyboard on: a form in the page, the choice between two texts (#card1677)", () => {
  const read = (f: string) => readFileSync(join(ROOT, f), "utf8"), forms = FILES.filter((f) => read(f).includes("ref={startHere}"));
  assert.ok(forms.length >= 2, "the forms that connect a project");
  for (const f of forms) assert.match(read(f), /= useFocusBack\(\);/, `${f}: its button has the focus again when the form closes`);
  assert.equal(read("src/components/Unsaved.tsx").match(/onClick=\{goes\(on(Keep|Use)\)\}/g)?.length, 2);
});

test("a button that is gone after it was pressed leaves the keyboard on something (#card1721)", () => {
  const read = (f: string) => readFileSync(join(ROOT, "src/components", f), "utf8");
  // Nothing takes their place: the button beside them has it.
  for (const [f, name] of [["access/SignInTab.tsx", "Cancel"], ["skills/SkillSelection.tsx", "Clear"]]) assert.match(read(f), new RegExp(`onClick=\\{\\(e\\) => \\{ keepFocus\\(e\\.currentTarget\\); [^\\n]*>${name}</button>`), `${f}: ${name}`);
  // The question or the field that stood in its place: the button is there again, and has it.
  for (const f of ["ConfirmButton.tsx", "PromptButton.tsx"]) assert.match(read(f), /<button ref=\{button\} type="button" className=\{className\}/, f);
  // The editor of a row, on every way out of it. Also when the row goes a moment later.
  assert.match(read("ui/useFocusBack.ts"), /el\.focus\(\);\n\s+keepFocus\(el\);/);
  const editors = ["project/SopTab.tsx", "project/Connect.tsx", "PromptTab.tsx", "StackTab.tsx", "DriveManager.tsx", "board/AddCard.tsx"];
  for (const f of editors) assert.equal(read(f).match(/closing\(\);/g)?.length, 2, `${f}: after a save, and in close(). AddCard: Cancel, and Escape`);
  // Every other editor in a page too. The list of notes gives it to the row or the button by itself, and the form of a project is a drawer (useModal.ts).
  for (const f of FILES.filter((x) => /waiting \? "Discard" : "Cancel"/.test(readFileSync(join(ROOT, x), "utf8"))))
    if (!/(NotesTab|ProjectForm)\.tsx$/.test(f)) assert.match(readFileSync(join(ROOT, f), "utf8"), /ref=\{(editButton|openButton|writeButton)\}/, f);
  for (const kind of ["doc", "md"]) assert.match(read("NotesTab.tsx"), new RegExp(`autoFocus=\\{left === "${kind}" && !new(Doc|Md)\\}`), kind);
  // A form of its own at the top: from **Add account** or from **Update access** in a row.
  assert.match(read("ForgeVault.tsx"), /if \(form\?\.current && updating\.current\) keepFocus\(updating\.current\); else closing\(\);/);
  assert.equal(read("GitTab.tsx").match(/keepFocus\(e\.(currentTarget|target as HTMLElement)\); setPin\(null\)/g)?.length, 3, "Use it, Cancel and Escape");
  assert.equal(read("auth/GithubPopup.tsx").match(/ref=\{startButton\}/g)?.length, 2);
  // A product stands in place of the list, and the list in place of the product.
  assert.match(read("ResourcesTab.tsx"), /ref=\{it\.code === last \? tile : undefined\}[^\n]*keepFocus\(e\.currentTarget\); setOpen\(it\);/);
  assert.match(read("ResourcesTab.tsx"), /<button ref=\{takeFocus\}[^\n]*> All products<\/button>/);
});

test("the button that sends a form is switched off while the server is asked, so nothing is sent twice (#card1720)", () => {
  const waits = FILES.flatMap((f) => (readFileSync(join(ROOT, f), "utf8").match(/<button type="submit"[^\n]*/g) ?? []).filter((b) => !/\sdisabled=\{[^}]*\bbusy\b/.test(b)).map(() => f));
  assert.deepEqual(waits, []);
});

test("a button with nothing left to save is dimmed and not switched off, so it keeps the keyboard (#card1721)", () => {
  const read = (f: string) => readFileSync(join(ROOT, f), "utf8"), help = "use aria-disabled, and let the save itself do nothing then";
  for (const f of FILES) assert.doesNotMatch(read(f), /\sdisabled=\{[^}]*(draft === null|!edit\.now|!key\.trim|!passphrase|!email\.trim|!newPr)/, `${f}: ${help}`);
  // Only here: a window that closes, or keeps what is left ticked, may switch its button off while nothing is ticked.
  assert.doesNotMatch(read("src/components/skills/SkillSelection.tsx"), /\sdisabled=\{[^}]*!chosen/, help);
});

test("what Claude writes to a project comes into the open list by itself (#card1675)", () => {
  const code = (tab: string) => readFileSync(new URL(`../src/components/project/${tab}.tsx`, import.meta.url), "utf8");
  for (const [tab, area] of [["ActivityTab", "log"], ["MemoryTab", "memory"], ["RoadmapTab", "roadmap"]]) assert.ok(code(tab).includes(`useLive({ areas: ["${area}"], projectId }, reload)`), tab);
  // A step can be edited in the list itself. It stays as it is until its editor closes, also when Claude has deleted it (#card1721).
  assert.ok(code("SopTab").includes('useLive({ areas: ["sop"], projectId }, () => setOwed(true))'));
  assert.match(code("SopTab"), /onceFree\(\(\) => \{ setOwed\(false\); reload\(\); reloadShared\(\); \}, \(\) => !!list\.current\?\.querySelector\("\[data-editing\]"\)\)/);
  assert.match(code("SopTab"), /open \|\| edit\.now \? \( .*\n\s+<div className="row-main" data-editing>/);
});

test("a conversation without a project and one whose project is in the Bin are called the same, wherever they are listed (#card1720)", () => {
  const read = (f: string) => readFileSync(join(ROOT, "src", f), "utf8");
  for (const f of ["app/page.tsx", "components/sessions/SessionList.tsx", "components/sessions/SessionView.tsx"]) {
    assert.match(read(f), /\bNO_PROJECT\}/, f);
    assert.doesNotMatch(read(f), /"Project"|No project\b/, f);
  }
  // Nothing is said before the names are here, and they are read again for a project that is not among them: it can be new.
  assert.match(read("components/sessions/SessionList.tsx"), /\(projects \|\| !s\.projectId\) && <span>/);
  assert.match(read("components/sessions/SessionList.tsx"), /\}, \[projectId, unknown\]\);/);
  // Once for the same project: one that is still not there is kept with no name, and a list that knows them all asks for nothing.
  assert.match(read("components/sessions/SessionList.tsx"), /if \(projectId \|\| unknown === ""\) return;/);
  assert.match(read("components/sessions/SessionList.tsx"), /setProjects\(\(had\) => new Map\(\[\.\.\.\(had \?\? \[\]\), \.\.\.\(unknown\?\.split\(" "\) \?\? \[\]\)\.map\(\(id\) => \[id, ""\] as const\)/);
});
