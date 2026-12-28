import {
  hasLoadCommand, isScriptPath, isTextPath, skillPathKey, SKILL_LIMITS, KB,
  type SkillFile, type SkillFlag,
} from "./contract";
import { cut } from "../search/text";

/**
 * What a SKILL.md says, and what a person should look at before a version is published.
 *
 * >>> WHY the server reads SKILL.md at all: its front matter is what Claude sees of a skill before
 * loading it (`name`, `description`), and it can also change what Claude is ALLOWED to do
 * (`allowed-tools`, `hooks`, a command that runs on load). The library must know both: the first
 * to list the skill, the second to stop it being published without a person looking.
 *
 * >>> RESTRICTION: no `node:` import — pure text in, plain data out, so it is easy to test and the
 * browser can show the same reasons before anything is uploaded.
 */

export interface FrontMatter {
  /** Every top-level key. A value this reader does not interpret is kept as `{ raw }`. */
  fields: Record<string, unknown>;
  /** The markdown after the closing `---`. */
  body: string;
}

const lf = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

function scalar(raw: string, where: string): { value: string } | { error: string } {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(v)) return { error: `${where}: a double-quoted value must close on the same line` };
    try { return { value: String(JSON.parse(v)) }; } catch { return { error: `${where}: an escape in this double-quoted value is not supported` }; }
  }
  if (v.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(v)) return { error: `${where}: a single-quoted value must close on the same line` };
    return { value: v.slice(1, -1).replace(/''/g, "'") };
  }
  const hash = v.search(/\s#/);
  return { value: hash < 0 ? v : v.slice(0, hash).trimEnd() };
}

function blockValue(lines: string[], style: string, chomp: string): string {
  let trailing = 0;
  while (trailing < lines.length && lines[lines.length - 1 - trailing] === "") trailing++;
  const content = lines.slice(0, lines.length - trailing);
  if (!content.length) return "";
  let text = "";
  if (style === "|") text = content.join("\n");
  else {
    for (let i = 0; i < content.length; i++) {
      const line = content[i];
      if (i === 0) { text = line; continue; }
      if (line === "") text += "\n";
      else text += (content[i - 1] === "" ? "" : " ") + line;
    }
  }
  if (chomp === "-") return text;
  if (chomp === "+") return text + "\n".repeat(trailing + 1);
  return text + "\n";
}

/**
 * `key: value`. >>> WHY `(?! )`: the gap is taken whole. Without it a line that does not match is read again for every
 * space of the gap (#card1565).
 */
const KEY_LINE = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ ]+(?! )(.*))?$/;

/**
 * The front matter of a SKILL.md — the same small reader the agent has (lib/skillFormat.mjs):
 * plain, quoted and block scalars, and one nested level.
 *
 * >>> RULE: a top-level `key: value` line this reader cannot read is an ERROR, never a guess — a
 * description that is silently cut short is what Claude would be shown.
 * >>> The one deliberate difference from the agent's reader: a key whose nested lines are deeper
 * than one level (`hooks:` is) is kept as `{ raw }` instead of refused. The library only needs to
 * know that such a key is PRESENT (it raises a review flag); it never interprets its content.
 */
export function parseFrontMatter(input: string): FrontMatter | { error: string } {
  const all = lf(input).split("\n");
  if (all[0]?.trimEnd() !== "---") return { error: "line 1: SKILL.md must start with a `---` front matter line" };
  const end = all.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (end < 0) return { error: "the front matter has no closing `---` line" };
  const lines = all.slice(1, end);
  const fields: Record<string, unknown> = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const where = `line ${i + 2}`;
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    if (/^[ ]*\t/.test(line)) return { error: `${where}: tabs are not allowed in front matter indentation` };
    const m = KEY_LINE.exec(line);
    if (!m) return { error: `${where}: expected \`key: value\`, found ${JSON.stringify(line.slice(0, 60))}` };
    const key = m[1];
    const rawValue = (m[2] ?? "").trim();
    if (Object.hasOwn(fields, key)) return { error: `${where}: \`${key}\` appears twice` };
    const sub: string[] = [];
    while (i + 1 < lines.length && (lines[i + 1].trim() === "" || /^[ ]+\S/.test(lines[i + 1]))) sub.push(lines[++i]);
    if (sub.some((l) => /^[ ]*\t/.test(l))) return { error: `${where}: tabs are not allowed in front matter indentation` };
    const content = sub.filter((l) => l.trim());
    let indent = content.length ? Infinity : 0;
    for (const l of content) indent = Math.min(indent, l.length - l.trimStart().length);
    const inner = sub.map((l) => (l.trim() ? l.slice(indent) : ""));
    const block = /^([>|])([+-]?)$/.exec(rawValue);
    if (block) { fields[key] = blockValue(inner, block[1], block[2]); continue; }
    if (/^[>|]/.test(rawValue)) return { error: `${where}: block indicator ${JSON.stringify(rawValue)} is not supported (use >- or |)` };
    if (rawValue === "") {
      if (!content.length) { fields[key] = ""; continue; }
      const filled = inner.filter(Boolean);
      if (filled.every((l) => l.startsWith("- "))) {
        const items: string[] = [];
        let plain = true;
        for (const l of filled) {
          const s = scalar(l.slice(2), where);
          if ("error" in s) { plain = false; break; }
          items.push(s.value);
        }
        fields[key] = plain ? items : { raw: filled.join("\n") };
        continue;
      }
      const map: Record<string, string> = {};
      let flat = true;
      for (const l of filled) {
        const mm = KEY_LINE.exec(l);
        const s = mm ? scalar(mm[2] ?? "", where) : null;
        if (!mm || !s || "error" in s) { flat = false; break; }
        map[mm[1]] = s.value;
      }
      fields[key] = flat ? map : { raw: filled.join("\n") };
      continue;
    }
    const first = scalar(rawValue, where);
    if ("error" in first) return { error: first.error };
    if (content.length) {
      if (/^["']/.test(rawValue)) return { error: `${where}: a quoted value must close on the same line` };
      fields[key] = [first.value, ...inner.filter(Boolean).map((l) => l.trim())].join(" ");
    } else fields[key] = first.value;
  }
  return { fields, body: all.slice(end + 1).join("\n") };
}

export type SkillMdCheck =
  | {
      ok: true;
      /** The first `# heading` of the body, or the skill's name. */
      title: string;
      description: string;
      /** The raw `version` (or `metadata.version`) the author wrote, if any — `versionLabel` cleans it. */
      version: string | null;
      /** Flags that come from SKILL.md alone. */
      flags: SkillFlag[];
    }
  | { ok: false; reasons: string[] };

/** The words of the first `# heading`, without the signs that may close it (`# Title ##`). Null without a heading. */
function firstTitle(body: string): string | null {
  const line = /^#(?:[ \t]+(?![ \t])(.+)|[ \t]{2,})$/m.exec(body);
  if (!line) return null;
  const without = (text: string, signs: string): string => {
    let end = text.length;
    while (end > 0 && signs.includes(text[end - 1])) end--;
    return text.slice(0, end);
  };
  return without(without(without(line[1] ?? "", " \t"), "#"), " \t") || (line[1] ? "#" : "");
}

/** Is there anything that looks like an XML or HTML tag? Claude's skill loader refuses a description with one. */
const HAS_TAG = /<\/?[A-Za-z][^<>]*>/;

/**
 * Check a SKILL.md against the rules in docs/designs/skills-library.md §4.2 and read what the
 * library shows of it. Every reason found is returned, not only the first — a person fixing a
 * skill should not have to upload it once per mistake.
 */
export function checkSkillMd(name: string, bytes: Uint8Array): SkillMdCheck {
  const reasons: string[] = [];
  if (bytes.length > SKILL_LIMITS.skillMdBytes) {
    return { ok: false, reasons: [`SKILL.md is ${Math.ceil(bytes.length / KB)} KB; it can be at most ${SKILL_LIMITS.skillMdBytes / KB} KB. Move detail into other files of the skill.`] };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reasons: ["SKILL.md is not valid UTF-8 text. Save it as UTF-8."] };
  }
  const fm = parseFrontMatter(text);
  if ("error" in fm) return { ok: false, reasons: [`The front matter could not be read — ${fm.error}.`] };
  const f = fm.fields;

  if (typeof f.name !== "string" || f.name === "") reasons.push("The front matter needs a `name:`.");
  else if (f.name !== name) reasons.push(`The front matter says \`name: ${f.name.slice(0, 80)}\`, but this skill is "${name}". They must be the same.`);

  const description = typeof f.description === "string" ? f.description.trim() : "";
  if (typeof f.description !== "string" || description === "") reasons.push("The front matter needs a `description:` that says what the skill does and when to use it.");
  else {
    if ([...description].length > SKILL_LIMITS.descriptionChars) {
      reasons.push(`The description is ${[...description].length.toLocaleString("en-US")} characters; it can be at most ${SKILL_LIMITS.descriptionChars.toLocaleString("en-US")}.`);
    }
    if (HAS_TAG.test(description)) reasons.push("The description cannot contain XML or HTML tags (anything like <this>).");
  }
  if (reasons.length) return { ok: false, reasons };

  const title = cut((firstTitle(fm.body) ?? name).replace(/[\u0000-\u001f\u007f]/g, " ").trim(), 120) || name;
  const meta = f.metadata;
  const rawVersion = typeof f.version === "string" ? f.version
    : meta && typeof meta === "object" && typeof (meta as Record<string, unknown>).version === "string" ? String((meta as Record<string, unknown>).version)
    : null;

  const flags: SkillFlag[] = [];
  if (Object.hasOwn(f, "allowed-tools")) flags.push("tools");
  if (Object.hasOwn(f, "hooks")) flags.push("hooks");
  if (hasLoadCommand(fm.body)) flags.push("commands");
  return { ok: true, title, description, version: rawVersion, flags };
}

/*
  ── the `secret` flag ──
  >>> WHY: a skill is copied to every device that installs it, and may be shared further. A key
  pasted into a reference file would travel with it. This does not REFUSE the version (a
  placeholder can look like a key) — it stops the automatic publish so a person looks first.

  >>> RESTRICTION: only the PATH of a matching file is ever returned or stored. The matched text
  never leaves this function — not into a row, a log line or an error.

  >>> RULE: a pattern whose beginning can be of any length starts at the sign behind it (the dot of a token, the "://"
  of an address) and looks back from there. From the other side every letter of a long line is a beginning, and the
  check of one file stopped the server for seconds (#card1565, `test/longText.test.ts`).
*/
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,          // a PEM or PGP private key
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,                                   // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,                                  // GitHub token
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,                                // GitHub fine-grained token
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,                                     // Anthropic API key
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}/,                               // OpenAI-style API key
  /\bAIza[0-9A-Za-z_-]{35}\b/,                                       // Google API key
  /\bya29\.[0-9A-Za-z_-]{30,}/,                                      // Google OAuth access token
  /\bxox[abprs]-[0-9A-Za-z-]{20,}/,                                  // Slack token
  /\b[rs]k_live_[0-9A-Za-z]{20,}\b/,                                 // Stripe live key
  /\bnpm_[A-Za-z0-9]{36}\b/,                                         // npm token
  /\bglpat-[A-Za-z0-9_-]{20,}/,                                      // GitLab token
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/,                    // SendGrid key
  /\.eyJ(?<=\beyJ[A-Za-z0-9_-]{15,}\.eyJ)[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/,   // a signed JWT
  /:\/\/(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s:/@]{1,64}:[^\s:/@]{8,}@[A-Za-z0-9.-]+/,     // a URL with a password in it
];
/** `password = "…"` and the like, with a value that is not an obvious placeholder. */
const ASSIGNMENT = /\b(?:password|passwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']([^"'\s]{16,})["']/gi;
const PLACEHOLDER = /^(?:x+|\*+|\.+|<.*>|\$\{.*\}|\{\{.*\}\}|%.*%)$|your|example|change[-_ ]?me|placeholder|redacted|dummy|sample|insert|replace|todo|xxxx|\*\*\*\*|1234567/i;

/** Does this text look like it holds a credential? Only the answer leaves — never the match. */
export function looksSecret(text: string): boolean {
  if (SECRET_PATTERNS.some((re) => re.test(text))) return true;
  ASSIGNMENT.lastIndex = 0;
  for (let m = ASSIGNMENT.exec(text); m; m = ASSIGNMENT.exec(text)) {
    if (!PLACEHOLDER.test(m[1])) { ASSIGNMENT.lastIndex = 0; return true; }
  }
  return false;
}

/** The path of the skill's top-level index (`index.md`, any letter case), or null. */
export function indexPath(files: readonly Pick<SkillFile, "path">[]): string | null {
  return files.find((f) => f.path.toLowerCase() === "index.md")?.path ?? null;
}

/**
 * Is this a LARGE skill with no top-level `index.md`? (the `noindex` flag)
 *
 * >>> WHY a flag and never a refusal: an index is how a large skill stays cheap — Claude reads
 * one table and then only the topic it needs (docs/designs/skills-library.md §12). A skill without
 * one still works, only less well, and many good skills are small enough to need none. So the
 * reviewer is told, and nothing is held back.
 * >>> RULE: only TEXT files other than SKILL.md count (a dataset or an image is never read whole
 * by Claude, so it does not make a skill hard to find one's way in). Limits: `SKILL_LIMITS.indexAbove*`.
 */
export function lacksIndex(files: readonly Pick<SkillFile, "path" | "size">[]): boolean {
  if (indexPath(files)) return false;
  let count = 0;
  let bytes = 0;
  for (const f of files) {
    if (f.path === "SKILL.md" || !isTextPath(f.path)) continue;
    count++;
    bytes += f.size;
  }
  return count > SKILL_LIMITS.indexAboveFiles || bytes > SKILL_LIMITS.indexAboveBytes;
}

/**
 * The files SKILL.md and index.md send Claude to that are NOT in the skill (the `links` flag).
 * `guides` are those two files' texts; the answer is at most 20 paths, each once.
 *
 * Only what is unambiguous is read:
 *   - a markdown link with a relative target: `[routing](topics/routing.md)`;
 *   - a path into the recommended layout's own folders, however it is written (a table cell, a
 *     code span): `topics/….md`, `learn/….md`.
 * >>> WHY so narrow: a skill about Next.js names `next.config.js` and `app/page.tsx` on every
 * page, and those are the reader's files, not the skill's. A check that cried wolf at each of
 * them would teach the owner to stop reading the checks. A fenced code block is not read at all,
 * and a placeholder (`topics/<topic>.md`) is not a path.
 * >>> Compared as the library compares paths (`skillPathKey`): a link that differs only in letter
 * case still finds its file, so it is not reported. A link to a folder of the skill is fine.
 */
export function missingLinks(guides: readonly { path: string; text: string }[], files: readonly Pick<SkillFile, "path">[]): string[] {
  const keys = new Set(files.map((f) => skillPathKey(f.path)));
  const isFolder = (key: string): boolean => { for (const k of keys) if (k.startsWith(`${key}/`)) return true; return false; };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const g of guides) {
    const dir = g.path.includes("/") ? g.path.slice(0, g.path.lastIndexOf("/")).split("/") : [];
    const prose = g.text.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[^\n]*$/gm, "");
    const targets: { raw: string; from: string[] }[] = [];
    for (const raw of linkTargets(prose)) targets.push({ raw, from: dir });
    for (const m of prose.matchAll(/(?<![\w./<-])((?:topics|learn)\/[A-Za-z0-9._\/-]+\.md)(?![\w/-])/g)) targets.push({ raw: m[1], from: [] });
    for (const t of targets) {
      let rel = t.raw.split("#")[0].split("?")[0];
      // An anchor in the same file, another site, or an address from the site's root: not a file of this skill to look for.
      if (!rel || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rel) || rel.startsWith("/")) continue;
      try { rel = decodeURIComponent(rel); } catch { /* read it as written */ }
      const parts = [...t.from];
      let outside = false;
      for (const seg of rel.split("/")) {
        if (seg === "" || seg === ".") continue;
        if (seg === "..") { if (parts.length) parts.pop(); else outside = true; continue; }
        parts.push(seg);
      }
      const resolved = outside ? rel : parts.join("/");
      const key = skillPathKey(resolved);
      if (!resolved || (!outside && (keys.has(key) || isFolder(key))) || seen.has(key)) continue;
      seen.add(key);
      out.push(resolved.slice(0, 200));
      if (out.length >= 20) return out;
    }
  }
  return out;
}

/**
 * What the links of a text lead to: `[words](target)`, `[words](<target> "title")`.
 *
 * >>> WHY the end is optional in the pattern: a link without one is passed over as a whole. Read again from each "]("
 * inside it, a line of them costs the square of its length (#card1565). A start at the very end of it still counts.
 */
function linkTargets(prose: string): string[] {
  const link = /\]\(\s*<?([^)\s<>]+)(>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\))?/g;
  const out: string[] = [];
  for (let m = link.exec(prose); m; m = link.exec(prose)) {
    if (m[2]) out.push(m[1]);
    else if (m[1].endsWith("](")) link.lastIndex -= 2;
  }
  return out;
}

/** The review flags of a version: what SKILL.md raised, plus `secret`, `scripts`, `noindex` and `links` from its files. */
export function versionFlags(mdFlags: readonly SkillFlag[], files: readonly SkillFile[], secretPaths: readonly string[], missing: readonly string[] = []): SkillFlag[] {
  const set = new Set<SkillFlag>(mdFlags);
  if (secretPaths.length) set.add("secret");
  if (files.some((f) => isScriptPath(f.path))) set.add("scripts");
  if (lacksIndex(files)) set.add("noindex");
  if (missing.length) set.add("links");
  return (["tools", "hooks", "commands", "secret", "scripts", "noindex", "links"] as const).filter((f) => set.has(f));
}
