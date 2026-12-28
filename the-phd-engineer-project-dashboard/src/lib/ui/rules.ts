/*
  The UI spec's mechanical rules, as a check a test can run.

  >>> WHY this exists: docs/ui-spec.md says "never a one-off inline style", "never a native
  <select>", "never a native alert, confirm or prompt", "colour only from tokens", "keys in words",
  "a form with a password says method post", "its button waits for the page's script", "a screen
  asks the server through the house helpers" and "a list follows the mouse only when it moves". Rules
  kept only in a document drift: one hurried
  screen adds a hex colour and nobody notices. This file turns those nine rules into a function,
  and test/uiRules.test.ts runs it over every screen.

  >>> RULE: the lists below are the whole set of exceptions. Each entry says why it is allowed.
  To add one, the reason has to be of the same kind: a value that is only known while the page
  runs (a menu's position, a dragged card's offset, a size passed in by the caller), or a colour
  that is the user's own content, not the app's chrome.

  >>> RESTRICTION: this checks source text. It cannot see a page. It holds the rules a search can
  hold and nothing more; the look of a screen still needs a person and a browser.
*/

export type RuleBreak = { file: string; line: number; rule: UiRule; text: string };
export type UiRule = "inline-style" | "native-select" | "native-dialog" | "hex-colour" | "key-glyph" | "form-in-address" | "early-words" | "own-fetch" | "resting-mouse" | "more-rows";

/* How many inline styles a file may hold, and why each is one. */
export const INLINE_STYLE_ALLOWED: Readonly<Record<string, { count: number; why: string }>> = {
  "src/components/AppContextMenu.tsx": { count: 1, why: "the menu opens at the pointer; x and y are known only at the click" },
  "src/components/MarkdownEditor.tsx": { count: 1, why: "the slash menu sits at the caret; its top and left are measured" },
  "src/components/RichEditor.tsx": { count: 2, why: "the slash menu and the icon picker sit at the caret; both are measured" },
  "src/components/DocEditor.tsx": { count: 2, why: "a colour chip shows the colour it applies, and the table menu opens at the pointer" },
  "src/components/Dropdown.tsx": { count: 1, why: "the caller passes the width" },
  "src/components/MultiSelect.tsx": { count: 1, why: "the caller passes the width" },
  "src/components/board/CardTile.tsx": { count: 1, why: "the drag library moves the card with a transform it computes each frame" },
  "src/components/skills/FileBrowser.tsx": { count: 1, why: "the row's depth in the tree, handed to the stylesheet as a custom property" },
  "src/lib/icons/GcpGlyph.tsx": { count: 1, why: "the caller passes the size of an uploaded icon" },
};

/* Files that may spell a colour as a hex value, and why. */
export const HEX_ALLOWED: Readonly<Record<string, string>> = {
  "src/components/DocEditor.tsx": "the colours a writer can give text in a document; they are the document's content and are saved with it",
  "src/components/project/ProjectForm.tsx": "the starting value of the browser's colour well, and the example in an error message",
  "src/components/AssetsTab.tsx": "the starting value of the browser's colour well for a project's palette",
};

/* Forms with a password, an address or a code that are never on the screen before the page's script runs, and why. */
export const NEVER_EARLY: Readonly<Record<string, string>> = {
  "src/components/auth/JoinForm.tsx": "the script reads the invitation first, and only then the form is there",
  "src/components/auth/ResetForm.tsx": "a click opens it",
};

/* Files that ask the server with a fetch of their own, and why the helpers do not do for them. */
export const OWN_FETCH: Readonly<Record<string, string>> = {
  "src/components/SharedReader.tsx": "a guest has a sign-in of their own, and the line about an ended one is not on that page",
  "src/components/host/MachineView.tsx": "asks again every few seconds, stops with the page and shows a refusal in its own place",
  "src/components/shell/UserMenu.tsx": "signs out: that nobody is signed in is the answer it wants",
  "src/components/files/FilesList.tsx": "the search for where a file is used takes longer than getJson waits",
  "src/components/project/SopTab.tsx": "reads a text and no JSON",
  "src/lib/icons/GcpGlyph.tsx": "an icon whose replacement cannot be read is drawn as it came, and that needs no word",
  "src/components/project/ProjectForm.tsx": "the code in the answer tells two kinds of 409 apart",
};

/*
  The key glyphs the spec bans (keys are written in words: "Ctrl K", "Enter"). Built from code
  points so this file holds none of them itself.
*/
const KEY_GLYPHS = [0x2318, 0x2303, 0x21e7, 0x2325, 0x21b5, 0x23ce, 0x232b, 0x238b].map((c) => String.fromCodePoint(c));

const INLINE_STYLE = /\bstyle=\{\{/g;
const NATIVE_SELECT = /<select[\s>]/g;
/* A bare call or one through `window.`; `onConfirm(`, `store.confirm(` and `confirmDelete(` are not it. */
const NATIVE_DIALOG = /(?<![\w.$])(?:window\.)?(?:alert|confirm|prompt)\(/g;
/* A quoted hex colour of 3, 4, 6 or 8 digits. An id such as "#main" or a link "#L12" is not one. */
const HEX_COLOUR = /["'`]#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})["'`]/g;

/* A form to its end, and a field in it that the browser would send: it has a name, and holds a password, an address or a code. */
const FORM = /<form\b[\s\S]*?<\/form>/g;
const PRIVATE_FIELD = /<input\b(?=[^<]*\bname=)(?=[^<]*(?:type="(?:password|email)"|one-time-code))/;

/* A button that is off until the script runs: `useEarlyWords` in src/components/ui. */
const WAITS = /<button\b[^>]*type="submit"[^>]*disabled=\{[^}]*!ready/;

/* A request made by hand. `refetch(` and `store.fetch(` are not it. */
const FETCH = /(?<![\w.$])fetch\(/g;

/* A row that takes the highlight as soon as it is below the mouse. The tooltip only shows words, and nothing is chosen by it. */
const MOUSE_ENTER = /\bonMouseEnter=/g;
/* "Show 40 more", without the button that was pressed: then nothing hands the focus on. */
const MORE_ROWS = /<button\b[^<]*\bonClick=\{\(\) => [^<]*>Show \{[^<]*\} more</g;
const TOOLTIP = "src/components/Tooltip.tsx";

/*
  Comments are skipped so a rule can be discussed next to the code it governs.
  >>> RESTRICTION: this removes block comments and whole-line `//` comments only, and keeps every
  line break so line numbers stay true. A `//` at the end of a code line is left in; a URL holds
  the same two characters, and cutting there would hide the rest of the line from the check.
*/
export function stripComments(source: string): string {
  const blanked = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return blanked.split("\n").map((l) => (/^\s*\/\//.test(l) ? "" : l)).join("\n");
}

function each(re: RegExp, code: string, hit: (index: number, text: string) => void): void {
  re.lastIndex = 0;
  for (let m = re.exec(code); m; m = re.exec(code)) hit(m.index, m[0]);
}

/* Every break of the ten rules in one file. `file` is the path from the dashboard's root, with forward slashes. */
export function findBreaks(file: string, source: string): RuleBreak[] {
  const code = stripComments(source);
  const lineOf = (index: number) => code.slice(0, index).split("\n").length;
  const out: RuleBreak[] = [];
  const add = (rule: UiRule) => (index: number, text: string) => out.push({ file, line: lineOf(index), rule, text });

  const styles: { index: number; text: string }[] = [];
  each(INLINE_STYLE, code, (index, text) => styles.push({ index, text }));
  const allowed = INLINE_STYLE_ALLOWED[file]?.count ?? 0;
  /* Over the count, every one is reported: the check cannot know which of them is the new one. */
  if (styles.length > allowed) for (const s of styles) add("inline-style")(s.index, s.text);

  each(NATIVE_SELECT, code, add("native-select"));
  each(NATIVE_DIALOG, code, add("native-dialog"));
  if (!(file in HEX_ALLOWED)) each(HEX_COLOUR, code, add("hex-colour"));
  each(FORM, code, (index, text) => { if (PRIVATE_FIELD.test(text) && !text.includes('method="post"')) add("form-in-address")(index, "<form"); });
  if (!(file in NEVER_EARLY)) each(FORM, code, (index, text) => { if (PRIVATE_FIELD.test(text) && !WAITS.test(text)) add("early-words")(index, "<form"); });
  if (!(file in OWN_FETCH)) each(FETCH, code, add("own-fetch"));
  if (file !== TOOLTIP) each(MOUSE_ENTER, code, add("resting-mouse"));
  each(MORE_ROWS, code, add("more-rows"));
  for (const g of KEY_GLYPHS) {
    let at = code.indexOf(g);
    while (at !== -1) { add("key-glyph")(at, g); at = code.indexOf(g, at + 1); }
  }
  return out.sort((a, b) => a.line - b.line);
}

/* An allow-list entry for a file that no longer needs it is itself a fault: the list must not rot. */
export function staleAllowances(counts: ReadonlyMap<string, { styles: number; hex: number; fetches: number }>): string[] {
  const out: string[] = [];
  for (const [file, { count }] of Object.entries(INLINE_STYLE_ALLOWED)) {
    const have = counts.get(file)?.styles ?? 0;
    if (have !== count) out.push(`${file}: allowed ${count} inline style${count === 1 ? "" : "s"}, has ${have}`);
  }
  for (const file of Object.keys(HEX_ALLOWED)) {
    if ((counts.get(file)?.hex ?? 0) === 0) out.push(`${file}: allowed a hex colour, has none`);
  }
  for (const file of Object.keys(OWN_FETCH)) {
    if ((counts.get(file)?.fetches ?? 0) === 0) out.push(`${file}: allowed a fetch of its own, has none`);
  }
  return out;
}

/* The counts `staleAllowances` needs, for one file. */
export function countsOf(source: string): { styles: number; hex: number; fetches: number } {
  const code = stripComments(source);
  let styles = 0;
  let hex = 0;
  let fetches = 0;
  each(INLINE_STYLE, code, () => { styles += 1; });
  each(HEX_COLOUR, code, () => { hex += 1; });
  each(FETCH, code, () => { fetches += 1; });
  return { styles, hex, fetches };
}

export const RULE_HELP: Readonly<Record<UiRule, string>> = {
  "inline-style": "Use a class from globals.css. If the value is only known while the page runs, add the file to INLINE_STYLE_ALLOWED in src/lib/ui/rules.ts with the reason.",
  "native-select": "Use Dropdown or MultiSelect.",
  "native-dialog": "Use ConfirmButton, PromptButton or the Toaster.",
  "hex-colour": "Use a token from globals.css (var(--...)).",
  "key-glyph": "Write the key in words inside <Kbd>: Ctrl K, Enter, Esc.",
  "form-in-address": 'Add method="post". Sent before the page\'s script runs, the browser puts what was typed into the web address, and that is kept in the history and in the server\'s log.',
  "own-fetch": "Use send or sendFile (src/components/board/api.ts) or getJson (src/components/ui/useFetched.ts); on a page about access, request (src/components/auth/api.ts). They notice that the sign-in has ended, and `failure` and `refusal` say why something did not work. A file that needs its own goes into OWN_FETCH in src/lib/ui/rules.ts with the reason.",
  "resting-mouse": "Use onMouseMove, and only when the row is not the current one. A list that opens below a mouse at rest takes the highlight from the current choice, and Enter picks the wrong row.",
  "more-rows": "Give the first new row the focus, as board/Lane.tsx does. The button goes away with the last rows, and the keyboard would start again at the top of the page.",
  "early-words": "Use useEarlyWords (src/components/ui/useEarlyWords.ts): ref={form} on the form and disabled={busy || !ready} on its button. On a slow line the words are typed before the page's script runs, and would be lost. A form that only a click or an answer brings goes into NEVER_EARLY in src/lib/ui/rules.ts with the reason.",
};
