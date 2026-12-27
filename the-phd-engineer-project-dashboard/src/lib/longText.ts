/*
  Reading a long text in time with its length (#card1565).

  >>> WHY: a pattern that does not find its end tries again from the next letter, and reads the same rest once more.
  The work then grows with the square of the text: one line of 40 KB took more than two seconds, and the server answers
  nobody meanwhile.
  >>> RULE: before a pattern reads a person's or a file's text, ask what it does when its end is missing.
  `test/longText.test.ts` holds the time of each of them.
*/

/** The text with each tag replaced. Behind the last ">" no tag can end, so that part is not searched. */
export function stripTags(html: string, by = " "): string {
  const end = html.lastIndexOf(">") + 1;
  return html.slice(0, end).replace(/<[^>]+>/g, by) + html.slice(end);
}

/** A folder without the slashes at its end. The look behind makes a run of slashes one try, not one for each slash. */
export const withoutEndSlashes = (path: string): string => path.replace(/(?<![/\\])[/\\]+$/, "");

/** One `<name …>…</name>` of a text. `inner` is what stands behind the part that `open` took. */
export interface TextElement { from: number; to: number; inner: string }

/**
 * The elements a text holds, from left to right and never one inside another. `open` finds a start, is global and has
 * the name in group 1. The answer is the one of `<(name)[\s\S]*?<\/\1>`: a start without its end is no element. The rest
 * of the text is searched only once for an end that is not there.
 */
export function* elements(text: string, open: RegExp): Generator<TextElement> {
  const start = new RegExp(open), endless = new Set<string>();
  for (let m = start.exec(text); m; m = start.exec(text)) {
    const name = m[1].toLowerCase();
    if (endless.has(name)) continue;
    const close = new RegExp(`</${name}>`, start.flags);
    close.lastIndex = start.lastIndex;
    const end = close.exec(text);
    if (!end) { endless.add(name); continue; }
    yield { from: m.index, to: close.lastIndex, inner: text.slice(start.lastIndex, end.index) };
    start.lastIndex = close.lastIndex;
  }
}

/** The text with each of those elements replaced. */
export function replaceElements(text: string, open: RegExp, by: (e: TextElement) => string): string {
  let out = "", at = 0;
  for (const e of elements(text, open)) { out += text.slice(at, e.from) + by(e); at = e.to; }
  return out + text.slice(at);
}
