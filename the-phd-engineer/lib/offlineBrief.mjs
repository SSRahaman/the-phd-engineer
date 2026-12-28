/**
 * What a session starts with while the dashboard does not answer: the project's copy on this computer, in short.
 *
 * >>> RULE: the age comes first, and what cannot be known is said. Claude acts on this text: without it a card that
 * a person closed yesterday is open, and "I moved the card" is said about a dashboard that never heard of it (#card1410).
 */
import path from "node:path";
import { cachedAt, cachedContext } from "./documentation.mjs";
import { ago, printable } from "./log.mjs";
import { SOP_REL } from "./sop.mjs";

/**
 * How a text begins that is HTML, as the dashboard's editor saves it. The same sign as `isHtml` in its sanitize.ts.
 * >>> WHY: every other text is Markdown or plain, where `<ref>` is a word. Without it "clone <url>" said "clone" (#card1660).
 */
const HTML_START = /^\s*<(?:p|div|ul|ol|li|h[1-6]|blockquote|pre|table|hr|strong|em|code|a|br|img|span)[\s>/]/i;
/** The words of HTML as the page shows them. `&amp;` is read last: `&amp;lt;` is the text `&lt;`. */
const shown = (html) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** One line of a text a person or a tool wrote in the dashboard. */
const line = (s, max) => {
  const text = String(s ?? ""), t = (HTML_START.test(text) ? shown(text) : text).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
/** A comment, as the brief of the dashboard has it: who wrote it stands first. This copy is the same for everybody, so the person of this computer has a name in it too. */
const comment = (most) => (f) => `${f.person ? `${line(f.person, 24)} ` : ""}on "${line(f.cardTitle, 60)}": ${line(f.note, most)}`;
/** What is being worked on comes before the backlog, as in the brief of the dashboard (`agentBriefing.ts` there). */
const rank = (lane) => (/work|progress|doing/i.test(lane) ? 0 : /test|review|uat/i.test(lane) ? 1 : 2);
/** Room for an app's own rules together. All of them are named, each cut to its share: a missing one reads as "no such rule". */
const RULES_ROOM = 2400;
/** `last`: a line of its own at the end, also when the list is empty. */
const section = (title, list, max, show, last = null) => (list?.length || last
  ? [`\n## ${title}`, ...(list ?? []).slice(0, max).map((x) => `- ${show(x)}`), ...(list?.length > max ? [`- … ${list.length - max} more`] : []), ...(last ? [`- ${last}`] : [])].join("\n")
  : null);
/** For a session in an app: the open cards that name none. The words of `noAppLine` in the dashboard's boardWork.ts, without its tools (#card1658). */
function noAppLine(cards) {
  if (!cards.length) return null;
  const [be, whose] = cards.length === 1 ? ["card is", "its"] : ["cards are", "their"], more = cards.length - 8;
  return `${cards.length} open ${be} about the bench itself, or nobody chose ${whose} app yet: ${cards.slice(0, 8).map((c) => `#${c.ref}`).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

const card = (c) => `#${c.ref} [${c.kind ?? "card"}${c.priority ? `, ${c.priority}` : ""}] (${line(c.lane, 40)}) ${line(c.title, 100)}`;
const logged = (l) => `${String(l.createdAt ?? "").slice(0, 10)} ${line(l.action, 160)}`;
const byLane = (cards) => [...(cards ?? [])].sort((a, b) => rank(a.lane) - rank(b.lane));

/** The copy as a text, for a person who runs `phd context show` in a terminal. Nothing is left out without a word. */
export function readableCopy(saved) {
  const every = Infinity, cards = byLane(saved.openWork), apps = (saved.apps ?? []).filter((a) => a.sop?.length || a.memory?.length);
  return [
    `# ${line(saved.project.name, 120)} (#${saved.project.ref})`,
    section("Rules", saved.sop, every, (s) => line(s.text, 1000)),
    section("What a person wrote on cards", saved.humanFeedback, every, comment(600)),
    section(`Open cards: ${cards.length}`, cards, every, (c) => `${card(c)}${c.appRef ? ` · ${line(c.appRef, 60)}` : ""}`),
    section("Memory", saved.memory, every, (m) => line(m.content, 1000)),
    ...apps.flatMap((a) => [
      section(`Rules of ${line(a.name, 60)}`, (a.sop ?? []).filter((s) => !saved.sop?.some((x) => x.id === s.id)), every, (s) => line(s.text, 1000)),
      section(`Memory of ${line(a.name, 60)}`, a.memory, every, (m) => line(m.content, 1000)),
    ]),
    section("Last entries in the log", saved.recentLog, every, logged),
    "\nMore is in the copy, such as the prompt, the notes and the pages. All of it, as data: phd context show --json",
  ].filter(Boolean).join("\n");
}

/**
 * @param {string} here         the folder of the session. In a second working copy the rules are those of `root`, the repository's own folder
 * @param {string | null} app   on a bench: the app the session is in. Its rules are not in `.phd/SOP.md`, which every app shares
 * @returns {{ text: string, line: string } | null}   for Claude and for the person; null when there is no copy here
 */
export function offlineBrief({ cfg, projectId, root, here = root, env, app }) {
  const saved = cachedContext(cfg, projectId, root, env);
  if (saved?.project?.id !== projectId) return null;
  const at = cachedAt(cfg, projectId, root, env), from = ago(at);
  const open = byLane(saved.openWork);
  const cards = open.filter((c) => !app || c.appRef === app), noApp = app ? open.filter((c) => !c.appRef) : [];
  const inApp = saved.apps?.find((a) => a.name === app), own = inApp?.memory ?? [], bench = saved.memory ?? [];
  const rules = (inApp?.sop ?? []).filter((s) => !saved.sop?.some((x) => x.id === s.id));
  const memory = [...own.slice(0, 1), ...bench.slice(0, 4), ...own.slice(1), ...bench.slice(4)];      // `notesInOrder` in the dashboard's projectMemory.ts
  const text = [
    `The dashboard did not answer. This is the copy on this computer, from ${from} (${at}). Cards, notes and feedback may have changed since.`,
    "Call phd_briefing once before you start: the dashboard may only have been asleep. If you do not have that tool, this session began without a connection. Ask the person to type /mcp and reconnect phd when they are online again. While the dashboard does not answer, nothing is recorded there. Do not say that a card was moved or something was logged before a phd tool confirms it, and record what you did when the tools answer again.",
    `\n# ${line(saved.project.name, 120)} (#${saved.project.ref})\nThe project's rules are in ${here === root ? SOP_REL : printable(path.join(root, SOP_REL))}. They hold now too. The whole copy: phd context show`,
    section(`Rules of ${app} only, beside those in .phd/SOP.md`, rules, rules.length, (s) => line(s.text, Math.max(60, Math.floor(RULES_ROOM / rules.length)))),
    section("What the person wrote on cards", saved.humanFeedback, 5, comment(300)),
    section("Open cards", cards, 12, card, noAppLine(noApp)),
    section("Memory (what earlier sessions recorded)", memory, 8, (m) => line(m.content, 240)),
    section("Last entries in the log", saved.recentLog, 5, logged),
  ].filter(Boolean).join("\n");
  return { text, line: `PhD Engineer: the dashboard did not answer. Claude starts with the copy on this computer, from ${from}.` };
}
