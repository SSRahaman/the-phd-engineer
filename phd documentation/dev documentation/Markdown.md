# Markdown

`renderMarkdown` turns Markdown into safe HTML for pages, cards, memory, log entries, prompts and the Guide. `markdownToHtml` turns text pasted into a document note into HTML for the editor. They share one reader for bold, italics, code and links.

| File | What it does |
| --- | --- |
| `src/lib/mdInline.ts` | One run of text: code, links, pictures, bold and italics |
| `src/lib/markdown.ts` | Blocks: headings, lists, quotes, code, tables. It sanitises the result |
| `src/lib/mdToHtml.ts` | Blocks for the document editor’s paste handler |
| `src/lib/sanitize.ts` | The safety boundary. Everything `markdown.ts` returns passes through it |

## Rules that are easy to break

- **Code and links are set aside before `*` and `_` are read.** `a*b` and a web address can hold those characters, and nothing inside them is formatting.
- **Bold can hold italics, and the other way round.** `mdInline.ts` reads each `*` and `_` once and pairs it with the nearest earlier one. A pattern for each mark cannot do that: the sentence “ONE card in *Working on it* at a time” in bold lost its formatting on every project’s Prompt tab.
- **`_` counts only at the edge of a word**, and only alone. `snake_case` and `__init__` are names.
- **A list item is read as lines, not as one sentence.** It can hold a quote, a second paragraph, a command or another list. The lines must be indented. Text at the left edge ends the list.
- **Lists and quotes nest eight levels.** Deeper lines are shown as text, so a page cannot exhaust the browser.
- **In the middle of a paragraph a number starts a list only when it is 1 or the next step of the list before.** A wrapped sentence can continue with “365. It also…”, and step 2 can follow a picture. A list keeps the number it starts with. Text pasted into a document note follows the same rule.
- **A mark next to a space is not formatting.** The editor’s buttons put `**` around the words and leave the spaces outside (`wrapSelection` in `mdInline.ts`).
- **A pattern takes a gap whole, and does not look for an end that is not there.** `# ` with a long gap behind it was read again for every space of the gap, and one line of 40 KB stopped the server for two seconds. `test/longText.test.ts` holds the time of each reader.
- **A backslash before a sign shows the sign:** `\*`. Inside a table, `\|` is a bar in the cell.

- **A relative link such as `../returns/refund.md` is a link only where a screen passes `links`.** Docs and the Guest Portal do. Everywhere else it stays as typed, because there is no page to open. See [Documentation navigation](Documentation%20navigation.md).

## Pictures open large

`withLarge` in `src/components/MarkdownViewer.tsx` puts each picture of a text into a button, and a click opens it in a window over the page (#card1663). On a phone a screen of the user pages is 280 pixels wide, and its words could not be read.

- It comes after `sanitizeHtml` and after the filter for shared pages, so a text cannot write such a button itself.
- Icons in a line of words stay as they are. They are known by their address, like in `globals.css`. `test/largePicture.test.ts` holds the two lists together.
- A picture inside a link stays as it is, because its click belongs to the link.

## A command stays readable

`withOptions` in the same file puts each option of a command in a sentence, such as `--project`, into a `span` that does not break (#card1665). A browser ends a line after a hyphen, and a person who types a command for the first time then puts a space there. A block of code has lines of its own and stays as it is.

## Keep it safe

Anyone who can write a card, or share a page, writes Markdown. `mdInline.ts` escapes the text first and builds tags only from its own list. In `markdown.ts` the rules accept `http`, `https` and addresses that start with `/`, and `sanitizeHtml` checks the result again. Shared pages have a stricter filter in `MarkdownViewer.tsx`. Change the order of these steps only with a test for each kind of address.

**`<ref>` in Markdown is a word.** Cards, notes on cards, rules and notes on connections arrive as HTML, from the editor, or as Markdown, from Claude. `isHtml` in `sanitize.ts` tells them apart, for everybody who stores, shows, searches or hands on such a text.

- **Stored:** `cleanText` cleans HTML and keeps Markdown as it was typed. Until #card1660 both were cleaned: “run `git clone <url>`” lost its address, and a card with `<style>` and `</style>` lost every step between them. What is no text is stored as no text: a list sent as `body` would keep its whole board from opening.
- **Handed to Claude:** `textWords` gives the words of HTML as the page shows them, and leaves Markdown whole. When a person saves Claude’s card in the editor, `<url>` becomes `&lt;url&gt;`, and `textWords` reads it back. A rule such as “name the branch `fix/<card>`” reached Claude and `.phd/SOP.md` without its last word. `sopHashOf` gives the file of such a project a new number, so its computers write it again. All other files stay as they are.
- **In the copy on a computer,** for a start without the dashboard: `the-phd-engineer/lib/offlineBrief.mjs` follows the same rule. It has its own copy of the sign `HTML_START`, and a test compares the two.
- **Found:** the search keeps `<url>` as a word, in a title and in Markdown (`search/sources.ts`, `search/words.ts`).
- **Shown:** only through `renderRich` or `editorHtml`, because stored Markdown can hold any tag. `test/angleBrackets.test.ts` tries the dangerous ones.

`mdToHtml.ts` accepts any address and does not sanitise. Its output goes only into the document editor, which refuses unsafe addresses, and the server sanitises the note when it is saved. Never render it anywhere else.

## Verify changes

Run `node --disable-warning=ExperimentalWarning --import ./test/resolve-ts.mjs --test test/pure.test.ts test/guide.test.ts test/standingRules.test.ts test/longText.test.ts test/angleBrackets.test.ts` in the dashboard. The tests cover formatting, nesting, unsafe addresses, and pages of 100,000 characters made of unfinished marks. Then look at **Prompt**, a page in **Knowledge → Docs** and the full-screen reader.
