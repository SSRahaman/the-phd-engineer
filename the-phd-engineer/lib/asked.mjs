/**
 * What a person asked, out of a prompt as Claude Code hands it over.
 *
 * >>> WHY (#card1799): the dashboard logs the first 2,000 characters of a question. What was only pasted often stands in front of
 * the question and took that room: a long error, or the project's whole prompt, which holds the request in its middle. The log
 * then showed everything but what the person asked.
 *
 * >>> RULE: the dashboard has the same rule (`src/lib/asked.ts`), for an older `phd` and for the title of a conversation. Change
 * both. Its test (test/asked.test.ts) runs both on the same prompts.
 */

/** Claude Code puts a pasted text between two lines of its own. The first of them can also name a file. */
const PASTE_MARK = /^<(\/?)pasted_content id="([^"\n]*)"(?: path="[^"\n]*")?>(?:\n|$)/gm;
/** The first line of a project's whole prompt, also behind a command (`/name # …`), and the line of its part 2 (the second form is from before 0.3.9). */
const WHOLE_PROMPT = /^(\/[\w:.-]+[ \t]+)?# .*standing prompt[ \t]*$/im;
const PART_2 = /^_____\n## 2(?:\. Request| — Requirements \/ Query \/ Fix)[ \t]*\n/m;
const LEFT_EMPTY = /^_\((?:describe the request, or paste a card|nothing specified yet)\)_$/;
/** For the log, in place of words: a whole prompt was sent, and nobody had written a request in it. */
export const NOTHING_ASKED = "(the whole prompt of the project, with nothing under 2. Request)";

/** The prompt in its parts: `{ text, pasted }`. A mark without its partner is a word like any other. */
function partsOf(prompt) {
  const marks = [...prompt.matchAll(PASTE_MARK)].map((m) => ({ id: m[2], ends: !!m[1], from: m.index, to: m.index + m[0].length }));
  const lastEnd = new Map(marks.filter((m) => m.ends).map((m) => [m.id, m.from]));
  const parts = [];
  let at = 0, open = null;
  for (const mark of marks) {
    if (!open && !mark.ends && lastEnd.get(mark.id) > mark.from) {
      parts.push({ text: prompt.slice(at, mark.from), pasted: false });
      open = mark;
    } else if (open && mark.ends && mark.id === open.id) {
      parts.push({ text: prompt.slice(open.to, mark.from), pasted: true });
      [at, open] = [mark.to, null];
    }
  }
  return [...parts, { text: prompt.slice(at), pasted: false }];
}

/** Of a part that holds a project's whole prompt: the words in front of it and the request in it. null for any other part. */
function requestIn(text) {
  const first = WHOLE_PROMPT.exec(text), head = first && PART_2.exec(text);
  if (!head || head.index < first.index) return null;
  const rest = `\n${text.slice(head.index + head[0].length)}`;      // so that the border counts when nothing is left between the two
  // A dashboard before 0.3.9 left a border in the request as it was: the one in front of part 3 is the end, if part 3 still has its heading.
  const end = [rest.indexOf("\n_____\n## 3 "), rest.indexOf("\n_____\n")].find((i) => i >= 0) ?? rest.length;
  const request = rest.slice(0, end).trim();
  return { before: text.slice(0, first.index + (first[1]?.length ?? 0)).trim(), request: LEFT_EMPTY.test(request) ? "" : request };
}

/**
 * The words of a prompt that show what was asked, for a place that holds `room` characters. "" when a whole prompt was sent without
 * a request. The result can be longer than `room`: the caller shortens it, and what comes first is what the person wrote themselves.
 */
export function askedIn(prompt, room) {
  // A text that was copied on Windows has two signs at each end of a line.
  const parts = partsOf(prompt.replaceAll("\r\n", "\n")).map((part) => {
    const found = requestIn(part.text);
    if (!found) return part;
    const words = [found.before, found.request].filter(Boolean).join("\n\n");
    // Without the two lines around it nobody can tell where the whole prompt ends. Words of the person may follow it: it stays as it is.
    if (!found.request && !part.pasted) return part;
    return { text: words && `${words}\n`, pasted: false };
  });
  const all = parts.map((p) => p.text).join("");
  if (!all.trim()) return WHOLE_PROMPT.test(prompt) ? "" : all;      // the empty lines around a paste are no words
  if (all.trim().length <= room) return all;
  const [own, pasted] = [false, true].map((which) => parts.filter((p) => p.pasted === which).map((p) => p.text).join("").trim());
  return own && pasted ? `${own}\n\n${pasted}` : all;
}
