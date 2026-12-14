/**
 * The skill file formats, read without a YAML library: the front matter of a `SKILL.md`, the dated
 * `references/versions.md` that every authored stack skill carries (design §3.3), and the
 * `Last refreshed:` / `Last verified:` line that mirrored skills use instead.
 *
 * Pure and dependency-free: text in, plain objects out. No file system, no network. Used by the
 * catalogue test, `lib/stacksRegistry.mjs`, `lib/skillsCheck.mjs` (re-exported there) and the
 * dashboard's generator.
 *
 * >>> RULE: anything these readers do not understand is an ERROR, never a guess. A skill file is
 * read by tools that decide whether Claude may trust it ("is this skill current?"); a reader that
 * quietly skipped a line it did not follow would report a skill as fresh when its date never parsed.
 * >>> WHY no YAML library: the package has zero npm dependencies (it is installed with
 * `npm install -g ./the-phd-engineer` on machines with no registry access), and the formats are
 * small on purpose. If a skill needs more than these readers accept, change the skill, not the reader.
 */

/** Ecosystems a `versions.md` `packages:` key may name (`<ecosystem>:<name>`). */
export const VERSION_ECOSYSTEMS = Object.freeze(["npm", "pypi", "crates", "go", "maven", "gmaven", "pub", "nuget", "packagist", "rubygems"]);

/** `YYYY-MM-DD` that is a real calendar date. */
export function isIsoDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * The latest calendar date anywhere on Earth right now (UTC+14), as `YYYY-MM-DD`.
 * >>> WHY not the local date: a skill written in Auckland on the morning of the 15th is checked by
 * CI in California on the 14th. "Not in the future" must mean "not a date that has not begun yet
 * anywhere", or a correct file fails depending on where the test runs.
 */
export function todayAnywhere(now = new Date()) {
  return new Date(now.getTime() + 14 * 3600 * 1000).toISOString().slice(0, 10);
}

const lf = (text) => String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

/** The `---` block at the very top. → `{ lines, start, body, bodyLine }` (1-based line numbers) or `{ error }`. */
function frontBlock(text) {
  const all = lf(text).split("\n");
  if (all[0]?.trimEnd() !== "---") return { error: "line 1: the file must start with a `---` front matter line" };
  const end = all.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (end < 0) return { error: "the front matter has no closing `---` line" };
  return { lines: all.slice(1, end), start: 2, body: all.slice(end + 1).join("\n"), bodyLine: end + 2 };
}

/** A one-line scalar: plain (a ` #` starts a comment, as in YAML), 'single' or "double" quoted. */
function scalar(raw, where) {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(v)) return { error: `${where}: a double-quoted value must close on the same line` };
    try { return { value: JSON.parse(v) }; } catch { return { error: `${where}: an escape in this double-quoted value is not supported` }; }
  }
  if (v.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(v)) return { error: `${where}: a single-quoted value must close on the same line` };
    return { value: v.slice(1, -1).replace(/''/g, "'") };
  }
  // >>> WHY search, not `replace(/\s+#.*$/)`: that pattern backtracks quadratically on a long run of
  // spaces with no `#` after it (40,000 spaces took a second; a 512 KB line would hang the reader).
  const hash = v.search(/\s#/);
  return { value: hash < 0 ? v : v.slice(0, hash).trimEnd() };
}

/** Lines of a `>` / `|` block (indent already removed) → the value YAML would give. */
function blockValue(lines, style, chomp) {
  let trailing = 0;
  while (trailing < lines.length && lines[lines.length - 1 - trailing] === "") trailing++;
  const content = lines.slice(0, lines.length - trailing);
  let text;
  if (style === "|") text = content.join("\n");
  else {
    text = "";
    for (let i = 0; i < content.length; i++) {
      const line = content[i];
      if (i === 0) { text = line; continue; }
      if (line === "") text += "\n";
      else text += (content[i - 1] === "" ? "" : " ") + line;
    }
  }
  if (!content.length) return "";
  if (chomp === "-") return text;
  if (chomp === "+") return text + "\n".repeat(trailing + 1);
  return text + "\n";
}

/**
 * The front matter of a `SKILL.md`.
 *
 * Reads top-level `key: value` pairs whose value is a one-line scalar (plain, quoted), a folded or
 * literal block (`>`, `>-`, `|`, `|-`, `>+`, `|+`), a plain value continued on indented lines, or
 * one level of `key:` followed by indented `sub: value` lines (a map) or `- item` lines (a list).
 *
 * @returns {{ name: string|null, description: string|null, fields: Record<string, any>, body: string, bodyLine: number } | { error: string }}
 */
export function parseSkillFrontMatter(text) {
  const fb = frontBlock(text);
  if (fb.error) return { error: fb.error };
  const { lines, start } = fb;
  const fields = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const where = `line ${start + i}`;
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    if (/^[ ]*\t/.test(line)) return { error: `${where}: tabs are not allowed in front matter indentation` };
    const m = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ ]+(.*))?$/.exec(line);
    if (!m) return { error: `${where}: expected \`key: value\`, found ${JSON.stringify(line.slice(0, 60))}` };
    const [, key, rawValue = ""] = m;
    if (Object.hasOwn(fields, key)) return { error: `${where}: \`${key}\` appears twice` };

    // the indented lines that belong to this key
    const sub = [];
    while (i + 1 < lines.length && (lines[i + 1].trim() === "" || /^[ ]+\S/.test(lines[i + 1]))) sub.push(lines[++i]);
    if (sub.some((l) => /^[ ]*\t/.test(l))) return { error: `${where}: tabs are not allowed in front matter indentation` };
    const content = sub.filter((l) => l.trim());
    // >>> WHY a loop, not Math.min(...list): spreading 120,000+ lines into one call throws RangeError; a huge file must give an answer, not a crash
    let indent = content.length ? Infinity : 0;
    for (const l of content) indent = Math.min(indent, l.length - l.trimStart().length);
    const inner = sub.map((l) => (l.trim() ? l.slice(indent) : ""));       // trailing blank lines kept: a `|+` / `>+` block keeps them

    const block = /^([>|])([+-]?)\s*$/.exec(rawValue.trim());
    if (block) { fields[key] = blockValue(inner, block[1], block[2]); continue; }
    if (/^[>|]/.test(rawValue.trim())) return { error: `${where}: block indicator ${JSON.stringify(rawValue.trim())} is not supported (use >- or |)` };

    if (rawValue.trim() === "") {
      if (!content.length) { fields[key] = ""; continue; }
      if (inner.every((l) => l === "" || l.startsWith("- "))) {
        const items = [];
        for (const l of inner.filter(Boolean)) {
          const s = scalar(l.slice(2), where);
          if (s.error) return { error: s.error };
          items.push(s.value);
        }
        fields[key] = items;
        continue;
      }
      const map = {};
      for (const l of inner.filter(Boolean)) {
        const mm = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ ]+(.*))?$/.exec(l);
        if (!mm) return { error: `${where}: \`${key}\` holds something other than one level of \`sub: value\` lines or \`- item\` lines` };
        const s = scalar(mm[2] ?? "", where);
        if (s.error) return { error: s.error };
        map[mm[1]] = s.value;
      }
      fields[key] = map;
      continue;
    }

    const first = scalar(rawValue, where);
    if (first.error) return { error: first.error };
    if (content.length) {
      if (/^["']/.test(rawValue.trim())) return { error: `${where}: a quoted value must close on the same line` };
      fields[key] = [first.value, ...inner.filter(Boolean).map((l) => l.trim())].join(" ");   // a plain scalar continued on indented lines
    } else fields[key] = first.value;
  }
  const str = (v) => (typeof v === "string" ? v : null);
  return { name: str(fields.name), description: str(fields.description), fields, body: fb.body, bodyLine: fb.bodyLine };
}

const VERSION_SHAPE = /^v?\d{1,6}(?:\.\d{1,9}){0,3}(?:[-+][0-9A-Za-z.+-]{1,40})?$/;
const PACKAGE_NAME = /^[A-Za-z0-9@_][A-Za-z0-9@._/:+-]{0,213}$/;
const RUNTIME_NAME = /^[a-z][a-z0-9.+-]{0,30}$/;
/** Control, format (zero-width, bidirectional overrides, BOM), line/paragraph separator and private-use characters: none may reach a terminal or a brief. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}]/u;
/** True when `text` holds a character a reader cannot see (control, zero-width, bidirectional override, private use). Tabs and newlines count. */
export const hasInvisible = (text) => INVISIBLE.test(String(text ?? ""));

/**
 * A registry name that cannot climb out of its URL path: no empty, `.` or `..` segment between
 * `/`, and for Maven a `group:artifact` whose parts are plain (the group's dots become folders).
 * >>> WHY: `phd skills check --online` builds registry URLs from these names (Go and Maven keep the
 * `/` raw), so `go:github.com/x/../../y` would ask the registry for a different path.
 */
function plainPackageName(ecosystem, name) {
  if (!PACKAGE_NAME.test(name)) return false;
  if (name.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return false;
  if (ecosystem === "maven" || ecosystem === "gmaven") {
    const parts = name.split(":");
    return parts.length === 2 && parts.every((x) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(x) && !x.includes("..") && !x.endsWith("."));
  }
  return true;
}

/**
 * The front matter of a `references/versions.md` (design §3.3).
 *
 * ```
 * ---
 * checked: 2026-12-14            (required; a real date, not in the future)
 * review-days: 45                (required; 7–365)
 * packages:                      (optional; `<ecosystem>:<name>: <version | verify>`, two-space indent)
 *   npm:@next/codemod: 16.5.1    (the key is split at the FIRST ": ", so scoped and Maven names parse)
 *   maven:org.springframework.boot:spring-boot: 4.2.0
 * runtimes:                      (optional; free text, never checked online)
 *   node: verify
 * docs:                          (optional; https:// URLs only, never fetched by the checker)
 *   - https://nextjs.org/blog
 * ---
 * ```
 * An empty section may be written `packages: {}` / `docs: []`. Full-line `#` comments are allowed.
 *
 * @param {string} text the whole file
 * @param {{ today?: string }} [opts] `YYYY-MM-DD`; defaults to `todayAnywhere()`
 * @returns {{ checked: string, reviewDays: number, packages: {ecosystem: string, name: string, version: string}[],
 *             runtimes: Record<string, string>, docs: string[], body: string } | { error: string }}
 */
export function readVersionsFile(text, opts = {}) {
  const today = opts?.today ?? todayAnywhere();
  const fb = frontBlock(text);
  if (fb.error) return { error: fb.error };
  const out = { checked: null, reviewDays: null, packages: [], runtimes: {}, docs: [], body: fb.body };
  const seenKeys = new Set();
  const seenPackages = new Set();
  let section = null;
  for (let i = 0; i < fb.lines.length; i++) {
    const line = fb.lines[i].trimEnd();
    const where = `line ${fb.start + i}`;
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    if (/\t/.test(line)) return { error: `${where}: tabs are not allowed` };

    if (!/^\s/.test(line)) {                                         // a top-level key
      const m = /^([a-z][a-z-]*):(?:[ ]+(.*))?$/.exec(line);
      if (!m) return { error: `${where}: expected \`key: value\`, found ${JSON.stringify(line.slice(0, 60))}` };
      const [, key, value = ""] = m;
      if (seenKeys.has(key)) return { error: `${where}: \`${key}\` appears twice` };
      seenKeys.add(key);
      section = null;
      if (key === "checked") {
        if (!isIsoDate(value)) return { error: `${where}: checked must be a date written YYYY-MM-DD` };
        if (value > today) return { error: `${where}: checked ${value} is in the future` };
        out.checked = value;
      } else if (key === "review-days") {
        if (!/^\d{1,3}$/.test(value) || +value < 7 || +value > 365) return { error: `${where}: review-days must be a whole number from 7 to 365` };
        out.reviewDays = +value;
      } else if (key === "packages" || key === "runtimes" || key === "docs") {
        const empty = key === "docs" ? "[]" : "{}";
        if (value === empty) continue;
        if (value !== "") return { error: `${where}: \`${key}:\` takes its entries on the indented lines below it (or \`${key}: ${empty}\` when empty)` };
        section = key;
      } else return { error: `${where}: unknown key \`${key}\` (allowed: checked, review-days, packages, runtimes, docs)` };
      continue;
    }

    if (!/^ {2}\S/.test(line)) return { error: `${where}: entries are indented by exactly two spaces` };
    const entry = line.slice(2);
    if (!section) return { error: `${where}: an indented line outside packages, runtimes or docs` };
    if (section === "docs") {
      const m = /^- (\S+)$/.exec(entry);
      if (!m) return { error: `${where}: a docs entry is \`- https://…\`` };
      let url;
      try { url = new URL(m[1]); } catch { return { error: `${where}: not a URL: ${JSON.stringify(m[1].slice(0, 80))}` }; }
      if (url.protocol !== "https:" || url.username || url.password || m[1].length > 300 || !/^[\x21-\x7e]+$/.test(m[1])) return { error: `${where}: docs URLs are https:// only, printable ASCII, with no user name or password, at most 300 characters` };
      out.docs.push(m[1]);
      continue;
    }
    const cut = entry.indexOf(": ");
    if (cut < 0) return { error: `${where}: expected \`name: value\`` };
    const key = entry.slice(0, cut);
    const value = entry.slice(cut + 2).trim();
    if (section === "runtimes") {
      if (!RUNTIME_NAME.test(key)) return { error: `${where}: runtime name ${JSON.stringify(key)} is not lowercase letters, digits, ".", "+" or "-"` };
      if (!value || value.length > 80 || INVISIBLE.test(value)) return { error: `${where}: a runtime value is 1–80 printable characters (no control or invisible characters)` };
      if (Object.hasOwn(out.runtimes, key)) return { error: `${where}: runtime \`${key}\` appears twice` };
      out.runtimes[key] = value;
      continue;
    }
    // packages
    const colon = key.indexOf(":");
    const ecosystem = colon < 0 ? "" : key.slice(0, colon);
    const name = colon < 0 ? "" : key.slice(colon + 1);
    if (!VERSION_ECOSYSTEMS.includes(ecosystem)) return { error: `${where}: unknown ecosystem ${JSON.stringify(ecosystem)} (allowed: ${VERSION_ECOSYSTEMS.join(", ")})` };
    if ((ecosystem === "maven" || ecosystem === "gmaven") && !/^[^:]+:[^:]+$/.test(name)) return { error: `${where}: a Maven package is written group:artifact` };
    if (!plainPackageName(ecosystem, name)) return { error: `${where}: package name ${JSON.stringify(name.slice(0, 80))} is not a registry name (no empty, "." or ".." path segment)` };
    if (value !== "verify" && !VERSION_SHAPE.test(value)) return { error: `${where}: ${JSON.stringify(value.slice(0, 40))} is not a version (write the version as the registry shows it, or \`verify\`)` };
    if (seenPackages.has(key)) return { error: `${where}: package \`${key}\` appears twice` };
    seenPackages.add(key);
    out.packages.push({ ecosystem, name, version: value });
  }
  if (out.checked === null) return { error: "the front matter has no `checked:` date" };
  if (out.reviewDays === null) return { error: "the front matter has no `review-days:`" };
  return out;
}

/**
 * The date of a mirrored skill, from its `Last refreshed: YYYY-MM-DD` or `Last verified: YYYY-MM-DD`
 * line (bold, italic or quoted forms included). → `YYYY-MM-DD` or null.
 */
export function legacyDate(text) {
  for (const line of lf(text).split("\n")) {
    const m = /^\s*(?:>\s*)?[*_]{0,2}Last (?:refreshed|verified)[*_]{0,2}:[*_]{0,2}\s*[*_]{0,2}(\d{4}-\d{2}-\d{2})\b/i.exec(line);
    if (m && isIsoDate(m[1])) return m[1];
  }
  return null;
}
