/**
 * What a session starts with while the dashboard does not answer: the project's copy on this computer, in short.
 *
 * >>> RULE: the age comes first, and what cannot be known is said. Claude acts on this text: without it a card that
 * a person closed yesterday is open, and "I moved the card" is said about a dashboard that never heard of it (#card1410).
 */
import { cachedAt, cachedContext } from "./documentation.mjs";
import { ago } from "./log.mjs";

/** One plain line of a text a person or a tool wrote in the dashboard, where some fields hold HTML. */
const line = (s, max) => {
  const t = String(s ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const section = (title, list, max, show) => (list?.length ? `\n## ${title}\n${list.slice(0, max).map((x) => `- ${show(x)}`).join("\n")}${list.length > max ? `\n- … ${list.length - max} more` : ""}` : null);

/**
 * @param {string | null} app   on a bench: the app the session is in, whose own memory comes first
 * @returns {{ text: string, line: string } | null}   for Claude and for the person; null when there is no copy here
 */
export function offlineBrief({ cfg, projectId, root, env, app }) {
  const saved = cachedContext(cfg, projectId, root, env);
  if (saved?.project?.id !== projectId) return null;
  const at = cachedAt(cfg, projectId, root, env), from = ago(at);
  const cards = saved.openWork ?? [], memory = [...(saved.apps?.find((a) => a.name === app)?.memory ?? []), ...(saved.memory ?? [])];
  const text = [
    `The dashboard did not answer. This is the copy on this computer, from ${from} (${at}). Cards, notes and feedback may have changed since.`,
    "Call phd_briefing once before you start: the dashboard may only have been asleep. If you do not have that tool, this session began without a connection. Ask the person to type /mcp and reconnect phd when they are online again. While the dashboard does not answer, nothing is recorded there. Do not say that a card was moved or something was logged before a phd tool confirms it, and record what you did when the tools answer again.",
    `\n# ${line(saved.project.name, 120)} (#${saved.project.ref})\nThe project's rules are in .phd/SOP.md. They hold now too. The whole copy: phd context show`,
    section("What the person wrote on cards", saved.humanFeedback, 5, (f) => `on "${line(f.cardTitle, 60)}": ${line(f.note, 300)}`),
    section("Open cards", cards, 12, (c) => `#${c.ref} [${c.kind ?? "card"}${c.priority ? `, ${c.priority}` : ""}] (${line(c.lane, 40)}) ${line(c.title, 100)}`),
    section("Memory (what earlier sessions recorded)", memory, 8, (m) => line(m.content, 240)),
    section("Last entries in the log", saved.recentLog, 5, (l) => `${String(l.createdAt ?? "").slice(0, 10)} ${line(l.action, 160)}`),
  ].filter(Boolean).join("\n");
  return { text, line: `PhD Engineer: the dashboard did not answer. Claude starts with the copy on this computer, from ${from}.` };
}
