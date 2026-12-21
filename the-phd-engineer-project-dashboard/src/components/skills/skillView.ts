import { humanBytes, plural } from "@/lib/fmt";
import { renderMarkdown } from "@/lib/markdown";
import { SKILL_FLAGS, standardChecks, type SkillCheck, type SkillFlag, type SkillSummary, type SkillVersionView } from "@/lib/skills/contract";

/*
  What the Skills screens SAY about a skill: its badges, its line of facts, and the sentence shown
  after a button is pressed. Plain TypeScript (no React), so the wording is unit-tested
  (test/skillsView.test.ts) and the list and the detail page cannot describe one state two ways.

  >>> RULE: a badge names a state a person can act on, most urgent first. "Needs review" (something
  in the waiting version must be looked at) outranks "Update waiting" (one click publishes it).
*/

export type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";
export interface SkillBadge { tone: Tone; text: string }

/** Does a waiting version need a person to LOOK before it can be published with the others? */
export const needsReview = (flags: readonly SkillFlag[]): boolean => flags.some((f) => SKILL_FLAGS[f].blocks);

export function skillBadges(s: SkillSummary): SkillBadge[] {
  const out: SkillBadge[] = [];
  if (s.pending) {
    if (needsReview(s.pending.flags)) out.push({ tone: "danger", text: "Needs review" });
    else out.push({ tone: "warn", text: s.published ? "Update waiting" : "Waiting to be published" });
  } else if (!s.published) out.push({ tone: "neutral", text: "Not published" });
  if (s.autoInstall) out.push({ tone: "accent", text: "Auto-sync" });
  if (s.devices.behind > 0) out.push({ tone: "warn", text: `${plural(s.devices.behind, "device")} behind` });
  return out;
}

/** The muted line under a skill's title: version, size, where it is installed. */
export function skillFacts(s: SkillSummary): string[] {
  const facts = [s.published ? s.published.label : "no published version", plural(s.files, "file"), humanBytes(s.bytes)];
  if (s.devices.installed > 0) facts.push(`on ${plural(s.devices.installed, "device")}`);
  return facts;
}

/** "12 skills · 340 MB of 5.0 GB" */
export function libraryMeta(totals: { skills: number; bytes: number }, quotaBytes: number): string {
  return `${plural(totals.skills, "skill")} · ${humanBytes(totals.bytes)}${quotaBytes > 0 ? ` of ${humanBytes(quotaBytes)}` : ""}`;
}

const names = (list: readonly { name: string }[], max = 3): string => {
  const shown = list.slice(0, max).map((x) => x.name).join(", ");
  return list.length > max ? `${shown} and ${list.length - max} more` : shown;
};

/** What "Update all" did — the sentence the toast shows. */
export function publishAllMessage(r: { published: readonly { name: string }[]; needsReview: readonly { name: string }[] }): { text: string; type: "success" | "info" } {
  const held = r.needsReview.length ? ` ${plural(r.needsReview.length, "skill")} still ${r.needsReview.length === 1 ? "needs" : "need"} a look first: ${names(r.needsReview)}.` : "";
  if (!r.published.length) return { text: r.needsReview.length ? `Nothing was published.${held}` : "Nothing was waiting.", type: "info" };
  return { text: `Updated ${names(r.published)}. Claude and devices with auto-sync enabled get ${r.published.length === 1 ? "it" : "them"} from now on.${held}`, type: "success" };
}

/**
 * What adding or changing a skill did — the sentence the toast shows.
 * `owner`: is the person who sent it the owner? A member's version is a request the OWNER decides,
 * so "waits for you to publish it" would be false for them.
 */
export function commitMessage(r: { skill: { name: string }; version: { label: string }; published: boolean; unchanged: boolean; flags: readonly SkillFlag[] }, owner = true): { text: string; type: "success" | "info" } {
  if (r.unchanged) return { text: `${r.skill.name} already holds exactly these files. Nothing changed.`, type: "info" };
  if (r.published) return { text: `${r.skill.name} ${r.version.label} is published.`, type: "success" };
  const why = r.flags.filter((f) => SKILL_FLAGS[f].blocks).map((f) => SKILL_FLAGS[f].label.toLowerCase());
  if (!owner) return { text: `${r.skill.name} ${r.version.label} is sent as an update request. Nothing uses it until the owner publishes it.`, type: "info" };
  return { text: `${r.skill.name} ${r.version.label} is saved and waits for you to publish it${why.length ? ` (${why.join(", ")})` : ""}.`, type: "info" };
}

/* ── an update request, as the list, the page and the banner say it ── */

/**
 * Who sent a version: "Ravi", "Claude (ci key)" — the key or device Claude sent it with — or just
 * "Claude" on a dashboard with no sign-in, where there is no key and the name on record is the
 * local owner's "you" (`localPrincipal`). "Claude (you)" would say two people at once.
 */
export function requestSender(p: { by: string; from?: "you" | "ai" }): string {
  if (p.from !== "ai") return p.by;
  return p.by && p.by !== "you" ? `Claude (${p.by})` : "Claude";
}

/**
 * How a waiting version stands against the standard checks, in a few words and one tone.
 * Red when a finding keeps it out of one-click publishing (the row then offers no Publish button,
 * and the page marks which line it is); amber when there is only something to read.
 */
export function checksSummary(checks: readonly SkillCheck[]): SkillBadge {
  const look = checks.filter((c) => !c.ok);
  if (look.length === 0) return { tone: "ok", text: "Passed every check" };
  return { tone: look.some((c) => c.blocks) ? "danger" : "warn", text: `${plural(look.length, "thing")} to look at` };
}

/** The checks of a waiting version as the LIST knows it (the row carries the flags and the note). */
export function requestChecks(s: Pick<SkillSummary, "pending" | "published">): SkillCheck[] {
  return s.pending ? standardChecks({ flags: s.pending.flags, note: s.pending.note }, !s.published) : [];
}

const STATE: Record<SkillVersionView["state"], SkillBadge> = {
  published: { tone: "ok", text: "Published" },
  pending: { tone: "warn", text: "Waiting" },
  superseded: { tone: "neutral", text: "Earlier" },
  rejected: { tone: "neutral", text: "Rejected" },
};
export const versionBadge = (v: Pick<SkillVersionView, "state">): SkillBadge => STATE[v.state];

/** "2 added, 1 changed" — or "no file changed". */
export function changesText(c: { added: number; changed: number; removed: number }): string {
  const parts = [c.added && `${c.added} added`, c.changed && `${c.changed} changed`, c.removed && `${c.removed} removed`].filter(Boolean);
  return parts.length ? parts.join(", ") : "no file changed";
}

/**
 * A SKILL.md as the detail page shows it: the body, rendered — without the front matter (the page
 * shows the name and description itself) and WITHOUT images.
 *
 * >>> WHY no images: this is also how a version that nobody has approved yet is read. An image is
 * a request from the reviewer's browser to whatever address the file names — the file could count
 * who opened it, or reach a host only the reviewer can reach. The alt text is shown instead.
 * >>> RESTRICTION: `renderMarkdown` escapes all HTML in the source, so an `<img` in its OUTPUT can
 * only come from the markdown image rule. That is what makes this replace complete; if the
 * renderer ever lets raw HTML through, this function must change with it.
 */
export function skillMdHtml(md: string): string {
  const body = md.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "");
  return renderMarkdown(body).replace(/<img\b[^>]*>/gi, (tag) => {
    const alt = /\balt="([^"]*)"/i.exec(tag)?.[1] ?? "";
    return `<span class="muted">[image${alt ? `: ${alt}` : ""}]</span>`;
  });
}

/** `references/api/errors.md` → a link to that one file of one version. */
export function fileHref(name: string, path: string, seq: number): string {
  return `/api/skills/${encodeURIComponent(name)}/file?path=${encodeURIComponent(path)}&seq=${seq}`;
}
