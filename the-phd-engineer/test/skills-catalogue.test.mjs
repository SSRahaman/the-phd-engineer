/**
 * The authored skill catalogue: every skill folder that EXISTS under `stacks/` and `frappe/` with an
 * `.authored` marker follows the skill format (design §6.1, §6.3, §3.3, §3.7, T2), and the format
 * readers in lib/skillFormat.mjs read what they must and refuse what they must not.
 *
 * >>> WHY "every folder that exists", not "all 31": the skills are written one folder at a time by
 * separate groups, each of which runs this file until it is green. The check that every registry
 * skill has a folder (and every folder a registry entry) belongs to test/stacks-integration.test.mjs,
 * which runs once the writing is done. Every folder that exists is checked, `.authored` or not
 * (design §8.1): a folder without the marker FAILS. Skipping it would leave a whole skill unchecked
 * (no credential scan, no model-id scan, no name rules) because a writer forgot one empty file.
 * >>> WHY the checker is exercised on fixtures too: on a tree with no skills yet, the real-folder
 * tests check nothing; the fixture tests prove each rule fires before a writer depends on it.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hasInvisible, isIsoDate, legacyDate, parseSkillFrontMatter, readVersionsFile, todayAnywhere, VERSION_ECOSYSTEMS } from "../lib/skillFormat.mjs";
import { BUILTIN_SKILL_NAMES, loadRegistry, MIRRORED_FAMILIES } from "../lib/stacksRegistry.mjs";
import { cleanup, PACKAGE_ROOT, tempDir, writeTree } from "./helpers/fixtures.mjs";

after(() => cleanup());

// ---------------------------------------------------------------- the rules

const AUTHORED_FAMILIES = ["stacks", "frappe"];
const MAX_SKILL_MD = 32 * 1024;
const MAX_REFERENCE = 56 * 1024;      // one MCP call returns it whole under the 60,000-character cap
const MAX_FOLDER = 400 * 1024;
const DESCRIPTION = { min: 200, max: 1024 };
/** Review windows of design §6.4: 30 days for the security- and release-heavy ones, 90 for HTML and CSS, 45 for the rest. */
const REVIEW_DAYS = { nextjs: 30, "llm-api-integration": 30, html: 90, css: 90 };
const DEFAULT_REVIEW_DAYS = 45;
/** Design §6.3: the skills that carry the precedence line for visual design. */
const UI_SKILLS = new Set(["html", "css", "tailwindcss", "javascript", "vue-nuxt", "angular", "svelte-sveltekit", "react-native-expo",
  "flutter-dart", "swift-ios", "kotlin-android", "electron", "frappe-ui-frontend"]);
/** Claude Code's built-in skill names (one list, in lib/stacksRegistry.mjs). An owned skill must not shadow one. */
const BUILTINS = new Set(BUILTIN_SKILL_NAMES);
/** Names the mirrored families claimed by whitelist on 2026-12-14 (scripts/sync-skills.mjs `FAMILIES`); `mirroredWhitelist` adds what the script lists today. */
const MIRROR_WHITELIST = ["typescript", "nodejs", "nodejs-expert", "react", "nextjs", "ai-model-gateway", "mariadb-best-practices", "postgresql", "mongodb", "supabase", "chromadb"];
/** A character a reader cannot see in a skill file: format (zero-width, bidirectional override, BOM), private use, line/paragraph separators, and controls other than tab, LF and CR. */
const HIDDEN_CHAR = /[\p{Cf}\p{Co}\p{Zl}\p{Zp}]|[^\P{Cc}\t\n\r]/u;
/** Shapes of real credentials (T2). A skill uses obvious placeholders instead. */
const CREDENTIALS = [
  ["an AWS access key id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{22,}/],
  ["an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["a private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}/],
  ["a Google OAuth client secret", /\bGOCSPX-[A-Za-z0-9_-]{20,}/],
  ["a Google OAuth access token", /\bya29\.[0-9A-Za-z_-]{20,}/],
  ["a Stripe live key", /\b[rs]k_live_[0-9A-Za-z]{20,}/],
  ["an OpenAI API key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,}/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["a PhD Engineer token", /\bphd_(?:dev_|at_|rt_)?(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{20,}/],
];
/**
 * The fill-in marks of references/stack-skill-template.md.
 * >>> WHY these two characters: no programming language uses them, so a guide never needs one for
 * an example (the usual double braces are real Vue, Django, Go and Angular syntax, and a rule
 * against those would refuse honest code). One left in a skill is always an unfilled blank.
 */
const PLACEHOLDER = /[\u00AB\u00BB]/;
/** Model identifiers (design §6.4 #31; the house rule extends it to every authored file): model choice is routed to /claude-api. */
const MODEL_IDS = [/claude-(?:opus|sonnet|haiku|instant)-[0-9]/i, /\bclaude-[0-9]/i];

/** Names moved from a mirrored family into an owned one (skills.manifest.json `transferred`; the fallback is for a fixture root with no manifest). */
function transferredNames(root) {
  try {
    const m = JSON.parse(readFileSync(path.join(root, "skills.manifest.json"), "utf8"));
    if (Array.isArray(m.transferred)) return new Set(m.transferred.map((t) => t?.name).filter(Boolean));
  } catch { /* no manifest yet */ }
  return new Set(["nextjs"]);
}

/**
 * Every name a mirrored family claims by whitelist (design §6.1: an owned name must not be one).
 * Reads the `new Set([...])` lists inside `FAMILIES` in scripts/sync-skills.mjs, so a name added
 * there is refused here too; the 2026-12-14 list stays as the floor if the script changes shape.
 */
function mirroredWhitelist(root) {
  const names = new Set(MIRROR_WHITELIST);
  try {
    const src = readFileSync(path.join(root, "scripts", "sync-skills.mjs"), "utf8");
    const start = src.indexOf("const FAMILIES");
    const end = start < 0 ? -1 : src.indexOf("\n];", start);
    const block = start < 0 ? "" : src.slice(start, end < 0 ? undefined : end);
    for (const m of block.matchAll(/new Set\(\[([^\]]*)\]\)/g)) for (const q of m[1].matchAll(/"([a-z0-9-]+)"/g)) names.add(q[1]);
  } catch { /* no sync script in a fixture root */ }
  return names;
}

const lf = (s) => s.replace(/\r\n?/g, "\n");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every skill folder under `root`'s owned families. All are checked; `unmarked` names the ones with no `.authored` (they fail). */
function authoredFolders(root) {
  const checked = [], unmarked = [];
  for (const family of AUTHORED_FAMILIES) {
    const base = path.join(root, family);
    if (!existsSync(base)) continue;
    for (const e of readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isSymbolicLink()) { checked.push({ family, name: e.name }); continue; }   // checkSkill reports it
      if (!e.isDirectory()) continue;                                               // registry.json, README.md
      checked.push({ family, name: e.name });
      if (!existsSync(path.join(base, e.name, ".authored"))) unmarked.push({ family, name: e.name });
    }
  }
  return { checked, unmarked };
}

/** Every file under `dir` (relative paths), without following links; links are reported. */
function walk(dir, rel = "", out = { files: [], links: [], bytes: 0 }) {
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    const st = lstatSync(path.join(dir, r));
    if (st.isSymbolicLink()) out.links.push(r);
    else if (st.isDirectory()) walk(dir, r, out);
    else if (st.isFile()) { out.files.push(r); out.bytes += st.size; }
    else out.links.push(r);                                                         // a FIFO or device: refused like a link
  }
  return out;
}

/** A reference file's body: `# Title`, a blurb of 25+ characters, and a closing `## Sources…` section of https links. */
function referenceProblems(body, where) {
  const problems = [];
  const lines = lf(body).split("\n");
  const h1 = lines.findIndex((l) => l.trim() !== "");
  if (h1 < 0 || !/^# \S/.test(lines[h1])) problems.push(`${where}: must start with a \`# \` title`);
  else {
    const next = lines.slice(h1 + 1).find((l) => l.trim() !== "") ?? "";
    const blurb = next.replace(/^\s*>\s?/, "").replace(/[*_`]/g, "").trim();
    if (/^(?:#|\||```|[-*+]\s|\d+\.\s)/.test(next.trim()) || blurb.length < 25) problems.push(`${where}: the line after the title must be a one-line blurb of at least 25 characters (the router quotes it)`);
  }
  const h2 = lines.map((l, i) => [l, i]).filter(([l]) => /^## /.test(l));
  const last = h2.at(-1);
  if (!last || !/^##\s+Sources\b/i.test(last[0])) problems.push(`${where}: must end with a \`## Sources\` section listing the official URLs it relied on`);
  else {
    const section = lines.slice(last[1] + 1).join("\n");
    if (!/https:\/\/\S+/.test(section)) problems.push(`${where}: the Sources section lists no https:// URL`);
    if (/http:\/\//.test(section)) problems.push(`${where}: the Sources section has an http:// link; use https://`);
  }
  return problems;
}

/**
 * Every problem with one authored skill folder. `[]` means it follows the format.
 * @param {{ root: string, family: string, name: string, registry: any, today?: string }} o
 */
function checkSkill({ root, family, name, registry, today = todayAnywhere() }) {
  const problems = [];
  const p = (m) => problems.push(m);
  const dir = path.join(root, family, name);
  if (lstatSync(dir).isSymbolicLink()) return [`${family}/${name} is a symbolic link; a skill folder must be a real folder`];
  if (!existsSync(path.join(dir, ".authored"))) p("has no .authored marker");

  // ---- the name (design §6.1) and the registry
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(name)) p("the name must be lowercase letters, digits and hyphens, 2–64 characters, starting with a letter");
  if (/-(?:devops|rust-lang|zig-lang)$/.test(name)) p("the name must not end in -devops, -rust-lang or -zig-lang (mirrored families own those suffixes)");
  if (/claude|anthropic/.test(name)) p("the name must not contain the reserved word \"claude\" or \"anthropic\"");
  if (BUILTINS.has(name)) p(`the name shadows Claude Code's built-in skill /${name}`);
  const transferred = transferredNames(root);
  if (mirroredWhitelist(root).has(name) && !transferred.has(name)) p(`the name is whitelisted for a mirrored family in scripts/sync-skills.mjs; a sync would claim it`);
  for (const fam of MIRRORED_FAMILIES) if (existsSync(path.join(root, fam, name)) && !transferred.has(name)) p(`a mirrored skill of the same name exists in ${fam}/${name}`);
  for (const fam of AUTHORED_FAMILIES) if (fam !== family && existsSync(path.join(root, fam, name))) p(`a skill of the same name exists in ${fam}/${name}`);
  if (existsSync(path.join(root, "design", name))) p(`a design skill of the same name exists in design/${name}`);
  const entry = registry.skills[name];
  if (!entry) p("is not in the skills map of stacks/registry.json");
  else if (entry.family !== family) p(`the registry says family "${entry.family}", but the folder is in ${family}/`);

  // ---- the folder: no links, size cap
  const tree = walk(dir);
  for (const l of tree.links) p(`${l} is a symbolic link or special file; a skill holds regular files only`);
  if (tree.bytes > MAX_FOLDER) p(`the folder holds ${tree.bytes} bytes (at most ${MAX_FOLDER})`);
  for (const f of tree.files) {
    const text = readFileSync(path.join(dir, f), "utf8");
    for (const [label, re] of CREDENTIALS) if (re.test(text)) p(`${f}: contains what looks like ${label}; use an obvious placeholder`);
    const hidden = HIDDEN_CHAR.exec(text);
    if (hidden) p(`${f}: contains an invisible or direction-changing character (U+${hidden[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}); skill text must read the same to people and to Claude`);
    for (const re of MODEL_IDS) if (re.test(text)) { p(`${f}: contains a model identifier; route model choice to /claude-api and the live docs`); break; }
    if (PLACEHOLDER.test(text)) p(`${f}: still holds a fill-in mark from the template; write the real text in its place`);
  }

  // ---- SKILL.md
  const skillFile = path.join(dir, "SKILL.md");
  if (!existsSync(skillFile)) { p("has no SKILL.md"); return problems; }
  const skill = readFileSync(skillFile, "utf8");
  if (Buffer.byteLength(skill) > MAX_SKILL_MD) p(`SKILL.md is ${Buffer.byteLength(skill)} bytes (at most ${MAX_SKILL_MD})`);
  const fm = parseSkillFrontMatter(skill);
  if (fm.error) { p(`SKILL.md front matter: ${fm.error}`); return problems; }
  const extra = Object.keys(fm.fields).filter((k) => k !== "name" && k !== "description");
  if (extra.length) p(`SKILL.md front matter has ${extra.join(", ")}; the template has only name and description`);
  if (fm.name !== name) p(`SKILL.md name ${JSON.stringify(fm.name)} does not match the folder "${name}"`);
  const desc = fm.description ?? "";
  if (desc.length < DESCRIPTION.min || desc.length > DESCRIPTION.max) p(`the description is ${desc.length} characters (${DESCRIPTION.min}–${DESCRIPTION.max})`);
  if (/[<>]/.test(desc)) p("the description contains an angle bracket (< or >); Agent Skills descriptions carry no XML tags");
  if (hasInvisible(desc.replace(/\n/g, ""))) p("the description contains a control or invisible character");
  if (entry) {
    const words = [entry.label, ...registry.stacks.filter((r) => [...r.skills, ...r.nearest, ...r.skillsIf.flatMap((c) => c.skills)].includes(name)).flatMap((r) => r.aliases)];
    const head = desc.slice(0, 250).toLowerCase();
    if (!words.some((w) => new RegExp(`(?:^|[^a-z0-9])${esc(w.toLowerCase())}(?![a-z0-9])`).test(head))) {
      p(`the first 250 characters of the description name neither the registry label "${entry.label}" nor an alias of its stack (${[...new Set(words.slice(1))].join(", ") || "none"})`);
    }
  }

  const body = lf(fm.body).split("\n");
  const h1 = body.findIndex((l) => l.trim() !== "");
  if (h1 < 0 || !/^# \S/.test(body[h1])) p("SKILL.md: the first line after the front matter must be the `# Title`");
  const firstH2 = body.findIndex((l, i) => i > h1 && /^## /.test(l));
  const intro = body.slice(h1 + 1, firstH2 < 0 ? undefined : firstH2);
  const quote = intro.filter((l) => /^\s*>/.test(l)).join(" ");
  let freshnessDate = null;
  if (!/references\/versions\.md/.test(quote)) p("SKILL.md: the freshness block (a `>` quote between the title and the first `## ` heading) must link references/versions.md");
  else {
    freshnessDate = /\b(\d{4}-\d{2}-\d{2})\b/.exec(quote)?.[1] ?? null;
    if (!freshnessDate) p("SKILL.md: the freshness block must say the date the versions were checked (YYYY-MM-DD)");
  }
  const headings = body.filter((l) => /^## /.test(l));
  if (!headings.some((h) => /^##\s+Reference files\s*$/.test(h))) p("SKILL.md has no `## Reference files` section");
  if (!headings.some((h) => /\brules?\b/i.test(h))) p("SKILL.md has no rules section (a `## ` heading with the word \"rules\", as in the template)");
  const flat = skill.replace(/^\s*>\s?/gm, "").replace(/[`*_]/g, "").replace(/\s+/g, " ").toLowerCase();
  if (UI_SKILLS.has(name) && !(flat.includes("visual design decisions: consult ui-ux-pro-max") && flat.includes("win over both"))) {
    p("SKILL.md lacks the precedence line: \"Visual design decisions: consult `ui-ux-pro-max`. The project's own design system, house components and tokens win over both.\"");
  }
  if (name === "llm-api-integration" && !skill.includes("/claude-api")) p("SKILL.md must send model ids, parameters and SDK signatures to the built-in /claude-api skill");

  // ---- references
  const refDir = path.join(dir, "references");
  const refs = existsSync(refDir) ? readdirSync(refDir, { withFileTypes: true }) : [];
  for (const e of refs) if (!(e.isFile() && e.name.endsWith(".md"))) p(`references/${e.name} is not a .md file (only references/*.md are served)`);
  const files = refs.filter((e) => e.isFile() && e.name.endsWith(".md")).map((e) => e.name);
  // this skill's own `references/x.md` (or `./references/x.md`); `programming/react/references/x.md` is another skill's file
  const linked = new Set([...skill.matchAll(/(?<![\w./-])(?:\.\/)?references\/([A-Za-z0-9._-]+\.md)/g)].map((m) => m[1]));
  for (const l of linked) if (!files.includes(l)) p(`SKILL.md links references/${l}, which does not exist`);
  for (const f of files) if (!linked.has(f)) p(`references/${f} is not linked from SKILL.md`);
  if (!files.includes("versions.md")) p("has no references/versions.md");
  for (const f of files) {
    const text = readFileSync(path.join(refDir, f), "utf8");
    if (Buffer.byteLength(text) > MAX_REFERENCE) p(`references/${f} is ${Buffer.byteLength(text)} bytes (at most ${MAX_REFERENCE})`);
    let refBody = text;
    if (f === "versions.md") {
      const v = readVersionsFile(text, { today });
      if (v.error) { p(`references/versions.md: ${v.error}`); continue; }
      refBody = v.body;
      const want = REVIEW_DAYS[name] ?? DEFAULT_REVIEW_DAYS;
      if (v.reviewDays !== want) p(`references/versions.md: review-days is ${v.reviewDays}; the catalogue sets ${want} for ${name}`);
      if (freshnessDate && freshnessDate !== v.checked) p(`the freshness block says ${freshnessDate} but references/versions.md says checked: ${v.checked}`);
    }
    problems.push(...referenceProblems(refBody, `references/${f}`));
  }
  return problems;
}

// ---------------------------------------------------------------- the real catalogue

const REGISTRY = loadRegistry(PACKAGE_ROOT);
const REAL = authoredFolders(PACKAGE_ROOT);

test("catalogue: the skill folders this run checks", (t) => {
  const planned = Object.entries(REGISTRY.skills).filter(([, s]) => AUTHORED_FAMILIES.includes(s.family)).map(([n, s]) => `${s.family}/${n}`);
  const present = new Set(REAL.checked.map((s) => `${s.family}/${s.name}`));
  t.diagnostic(`checked (${REAL.checked.length}): ${REAL.checked.map((s) => `${s.family}/${s.name}`).join(", ") || "none yet"}`);
  if (REAL.unmarked.length) t.diagnostic(`no .authored marker, so failing (${REAL.unmarked.length}): ${REAL.unmarked.map((s) => `${s.family}/${s.name}`).join(", ")}`);
  const missing = planned.filter((s) => !present.has(s));
  t.diagnostic(`not written yet (${missing.length} of ${planned.length}; test/stacks-integration.test.mjs requires all): ${missing.join(", ") || "none"}`);
  assert.equal(planned.length, 31);
  // the planned names already obey the rules a folder would be held to (design §6.1), before anyone writes one
  const whitelist = mirroredWhitelist(PACKAGE_ROOT), transferred = transferredNames(PACKAGE_ROOT);
  for (const id of planned) {
    const name = id.split("/")[1];
    assert.ok(!(whitelist.has(name) && !transferred.has(name)), `${id} is claimed by a mirrored family's whitelist`);
    assert.ok(!BUILTINS.has(name), `${id} shadows a Claude Code built-in`);
    for (const fam of MIRRORED_FAMILIES) assert.ok(transferred.has(name) || !existsSync(path.join(PACKAGE_ROOT, fam, name)), `${id} collides with ${fam}/${name}`);
  }
});

for (const s of REAL.checked) {
  test(`${s.family}/${s.name} follows the skill format`, () => {
    const problems = checkSkill({ root: PACKAGE_ROOT, family: s.family, name: s.name, registry: REGISTRY });
    assert.deepEqual(problems, [], `${s.family}/${s.name}:\n  - ${problems.join("\n  - ")}`);
  });
}

// ---------------------------------------------------------------- the checker, on fixtures

const TODAY = "2026-12-14";
/** A skill folder that passes every rule. `o.title` must name the registry label or a stack alias. */
function goodSkill(name, { title = "Go", reviewDays = DEFAULT_REVIEW_DAYS, checked = "2026-12-01", extraSkill = "" } = {}) {
  return {
    ".authored": "",
    "SKILL.md": `---
name: ${name}
description: >-
  Write idiomatic ${title} for this test fixture: modules, errors as values, context, goroutines
  and the race detector, net/http, testing and fuzzing. Use whenever the project has the stack's
  manifest or the user mentions ${title}. This text only exercises the catalogue checker.
---

# ${title} — a fixture skill

> **Versions checked ${checked}.** Before you rely on a version, a default or an API shape, open
> [\`references/versions.md\`](references/versions.md). When this skill and the live docs disagree,
> the live docs win.
${extraSkill}
## The rules that matter most

1. Wrap errors with context. Why: the caller needs to know what failed.

## Reference files

- [\`references/versions.md\`](references/versions.md) — current versions and what changed.
- [\`references/idioms.md\`](references/idioms.md) — the idioms that prevent the common bugs.

## Scope note

Fixture only.
`,
    "references/versions.md": `---
checked: ${checked}
review-days: ${reviewDays}
packages:
  go:golang.org/x/vuln: v1.11.0
runtimes:
  go: verify
docs:
  - https://go.dev/doc/devel/release
---
# ${title} — current versions and what changed

> **Checked ${checked}.** Check the live registry and the changelog before you rely on a version.

## Sources of truth

- https://go.dev/doc/devel/release
`,
    "references/idioms.md": `# ${title} idioms

Errors are values: wrap them with context and test them with errors.Is.

## Errors

Return early.

## Sources

- https://go.dev/blog/go1.13-errors
`,
  };
}
/** Write a fixture package root holding `family/name` (plus `more` files, relative to the root). */
function fixture(name, files, { family = "stacks", more = {} } = {}) {
  const root = tempDir("catalogue-");
  writeTree(root, Object.fromEntries(Object.entries(files).filter(([, v]) => v !== null).map(([k, v]) => [`${family}/${name}/${k}`, v])));
  writeTree(root, more);
  return root;
}
const problemsOf = (root, name, family = "stacks") => checkSkill({ root, family, name, registry: REGISTRY, today: TODAY });
const edit = (files, file, from, to) => ({ ...files, [file]: files[file].replace(from, to) });

test("checker: a well-formed skill has no problems, and the listing finds it", () => {
  const root = fixture("go", goodSkill("go"));
  assert.deepEqual(problemsOf(root, "go"), []);
  mkdirSync(path.join(root, "stacks", "rust"));                                     // a folder with no marker: listed and checked
  writeFileSync(path.join(root, "stacks", "registry.json"), "{}");
  assert.deepEqual(authoredFolders(root), { checked: [{ family: "stacks", name: "go" }, { family: "stacks", name: "rust" }], unmarked: [{ family: "stacks", name: "rust" }] });
  assert.ok(problemsOf(root, "rust").some((x) => /has no \.authored marker/.test(x)), "an unmarked folder fails; it is never skipped");
});

test("checker: each format rule fires", () => {
  const g = goodSkill("go");
  const cases = [
    ["short description", edit(g, "SKILL.md", /description: >-[\s\S]*?\n---/, "description: Write idiomatic Go.\n---"), /the description is 19 characters/],
    ["angle bracket in description", edit(g, "SKILL.md", "for this test fixture", "for <this> test fixture"), /angle bracket/],
    ["description without the label or an alias", edit(g, "SKILL.md", /\bGo\b/g, "code"), /name neither the registry label "Go"/],
    ["name differs from the folder", edit(g, "SKILL.md", "name: go", "name: golang"), /name "golang" does not match the folder "go"/],
    ["extra front matter key", edit(g, "SKILL.md", "name: go\n", "name: go\nlicense: MIT\n"), /front matter has license/],
    ["broken front matter", edit(g, "SKILL.md", "name: go\n", "name go\n"), /SKILL.md front matter: line 2/],
    ["no freshness link", edit(g, "SKILL.md", "> [`references/versions.md`](references/versions.md). When", "> the versions file. When"), /freshness block .* must link references\/versions\.md/],
    ["freshness without a date", edit(g, "SKILL.md", "Versions checked 2026-12-01.", "Versions checked recently."), /must say the date/],
    ["freshness date differs from versions.md", edit(g, "references/versions.md", "checked: 2026-12-01", "checked: 2026-12-02"), /freshness block says 2026-12-01 but references\/versions\.md says checked: 2026-12-02/],
    ["no Reference files section", edit(g, "SKILL.md", "## Reference files", "## Files"), /no `## Reference files` section/],
    ["no rules section", edit(g, "SKILL.md", "## The rules that matter most", "## Advice"), /no rules section/],
    ["a reference that is not linked", { ...g, "references/extra.md": g["references/idioms.md"] }, /references\/extra\.md is not linked from SKILL\.md/],
    ["a link to a missing reference", edit(g, "SKILL.md", "## Scope note", "See references/missing.md.\n\n## Scope note"), /links references\/missing\.md, which does not exist/],
    ["a ./ link to a missing reference", edit(g, "SKILL.md", "## Scope note", "See [this](./references/gone.md).\n\n## Scope note"), /links references\/gone\.md, which does not exist/],
    ["no versions.md", { ...g, "references/versions.md": null }, /has no references\/versions\.md/],
    ["a non-markdown reference", { ...g, "references/data.json": "{}" }, /references\/data\.json is not a \.md file/],
    ["reference without a title", edit(g, "references/idioms.md", "# Go idioms\n", ""), /references\/idioms\.md: must start with a `# ` title/],
    ["reference with a short blurb", edit(g, "references/idioms.md", "Errors are values: wrap them with context and test them with errors.Is.", "Short."), /one-line blurb of at least 25/],
    ["reference whose blurb is a list", edit(g, "references/idioms.md", "Errors are values: wrap them", "- Errors are values: wrap them"), /one-line blurb/],
    ["reference without Sources", edit(g, "references/idioms.md", "## Sources", "## Links"), /references\/idioms\.md: must end with a `## Sources` section/],
    ["Sources not last", edit(g, "references/idioms.md", "## Errors\n\nReturn early.\n\n## Sources\n\n- https://go.dev/blog/go1.13-errors\n", "## Sources\n\n- https://go.dev/blog/go1.13-errors\n\n## Errors\n\nReturn early.\n"), /must end with a `## Sources` section/],
    ["Sources with no https URL", edit(g, "references/idioms.md", "- https://go.dev/blog/go1.13-errors", "- the Go blog"), /lists no https:\/\/ URL/],
    ["Sources with an http link", edit(g, "references/idioms.md", "- https://go.dev/blog/go1.13-errors", "- https://go.dev/blog/go1.13-errors\n- http://example.com/x"), /http:\/\/ link/],
    ["versions.md: unknown ecosystem", edit(g, "references/versions.md", "go:golang.org", "golang:golang.org"), /references\/versions\.md: line 5: unknown ecosystem "golang"/],
    ["versions.md: future date", edit(edit(g, "references/versions.md", "checked: 2026-12-01", "checked: 2027-01-01"), "SKILL.md", "Versions checked 2026-12-01", "Versions checked 2027-01-01"), /checked 2027-01-01 is in the future/],
    ["versions.md: review window", edit(g, "references/versions.md", "review-days: 45", "review-days: 30"), /review-days is 30; the catalogue sets 45 for go/],
    ["versions.md: versions body without Sources", edit(g, "references/versions.md", "## Sources of truth", "## Links"), /references\/versions\.md: must end with a `## Sources` section/],
    ["a credential shape", edit(g, "references/idioms.md", "Return early.", `Return early. key=${"AKIA"}${"Q".repeat(16)}`), /references\/idioms\.md: contains what looks like an AWS access key id/],
    ["a private key header", edit(g, "references/idioms.md", "Return early.", `-----BEGIN ${"RSA PRIVATE"} KEY-----`), /looks like a private key/],
    ["an Anthropic key shape", edit(g, "references/idioms.md", "Return early.", `${"sk-"}ant-${"x".repeat(30)}`), /looks like an Anthropic API key/],
    ["a model identifier", edit(g, "references/idioms.md", "Return early.", `Use ${["claude", "9", "example"].join("-")}.`), /contains a model identifier/],
    ["a bidirectional override in a reference", edit(g, "references/idioms.md", "Return early.", "Return \u202Eylrae."), /references\/idioms\.md: contains an invisible or direction-changing character \(U\+202E\)/],
    ["a zero-width space in SKILL.md", edit(g, "SKILL.md", "Fixture only.", "Fixture\u200B only."), /SKILL\.md: contains an invisible .* \(U\+200B\)/],
    ["a control character in the description", edit(g, "SKILL.md", "for this test fixture", "for this \u0007test fixture"), /description contains a control or invisible character/],
    ["SKILL.md over 32 KB", edit(g, "SKILL.md", "Fixture only.", "x".repeat(33 * 1024)), /SKILL\.md is \d+ bytes \(at most 32768\)/],
    ["a reference over 56 KB", edit(g, "references/idioms.md", "Return early.", "y".repeat(57 * 1024)), /references\/idioms\.md is \d+ bytes \(at most 57344\)/],
    ["the folder over 400 KB", Object.assign({ ...g }, ...Array.from({ length: 9 }, (_, i) => ({ [`references/big-${i}.md`]: `# Big ${i}\n\nA large reference file used only to fill the folder.\n\n${"z".repeat(50 * 1024)}\n\n## Sources\n\n- https://go.dev\n` }))), /the folder holds \d+ bytes \(at most 409600\)/],
    ["a fill-in mark left from the template", edit(g, "references/idioms.md", "Return early.", `Return ${String.fromCodePoint(0xab)}when${String.fromCodePoint(0xbb)}.`), /references\/idioms\.md: still holds a fill-in mark from the template/],
    ["no .authored", { ...g, ".authored": null }, /has no \.authored marker/],
    ["no SKILL.md", { ...g, "SKILL.md": null }, /has no SKILL\.md/],
  ];
  for (const [label, files, want] of cases) {
    const got = problemsOf(fixture("go", files), "go");
    assert.ok(got.some((x) => want.test(x)), `${label}: expected ${want}, got:\n  - ${got.join("\n  - ") || "(no problems)"}`);
  }
});

// ---------------------------------------------------------------- the template a new skill starts from

/** The three ````markdown blocks of references/stack-skill-template.md, in order: SKILL.md, versions.md, any other reference. */
function templateBlocks() {
  const text = lf(readFileSync(path.join(PACKAGE_ROOT, "references", "stack-skill-template.md"), "utf8"));
  return [...text.matchAll(/^````markdown\n([\s\S]*?)\n````$/gm)].map((m) => `${m[1]}\n`);
}
const OPEN = String.fromCodePoint(0xab), CLOSE = String.fromCodePoint(0xbb);
/** Fill every blank: the ones in `values` with their value, every other one with its own words (the marks removed). */
function fillTemplate(block, values) {
  return block.replace(new RegExp(`${OPEN}([^${CLOSE}]*)${CLOSE}`, "g"), (_, inner) => (Object.hasOwn(values, inner) ? values[inner] : inner.replace(/\s+/g, " ")));
}

test("template: filled in, it is a skill the checker accepts; left unfilled, every file is refused", () => {
  const blocks = templateBlocks();
  assert.equal(blocks.length, 3, "the template holds three ````markdown blocks: SKILL.md, references/versions.md, another reference");
  const values = {
    name: "go", Label: "Go", date: "2026-12-01", "review-days": String(DEFAULT_REVIEW_DAYS), topic: "idioms",
    ecosystem: "go", package: "golang.org/x/vuln", version: "v1.11.0", runtime: "go", "version, or verify": "verify",
    "https link to the official release notes": "https://go.dev/doc/devel/release", "https link to the official page": "https://go.dev/blog/go1.13-errors",
  };
  const files = (fill) => ({ ".authored": "", "SKILL.md": fill(blocks[0]), "references/versions.md": fill(blocks[1]), "references/idioms.md": fill(blocks[2]) });

  assert.deepEqual(problemsOf(fixture("go", files((b) => fillTemplate(b, values))), "go"), [], "a writer who fills every blank starts from a skill that passes");

  // >>> WHY the half-filled case: the mechanical blanks (name, date) are the ones a writer fills first;
  // the prose blanks are the ones that get forgotten. Each file must still be named.
  const half = problemsOf(fixture("go", files((b) => b.replace(new RegExp(`${OPEN}(name|Label|date|review-days|topic|ecosystem|package|version|runtime)${CLOSE}`, "g"), (_, k) => values[k]))), "go");
  for (const f of ["SKILL.md", "references/versions.md", "references/idioms.md"]) {
    assert.ok(half.some((x) => x.startsWith(`${f}: still holds a fill-in mark`)), `${f} with prose blanks left must be refused, got:\n  - ${half.join("\n  - ")}`);
  }
});

test("template: its own page names every blank that repeats, and says what the checker enforces", () => {
  const text = readFileSync(path.join(PACKAGE_ROOT, "references", "stack-skill-template.md"), "utf8");
  for (const k of ["name", "Label", "date", "review-days"]) assert.ok(text.includes(`| \`${OPEN}${k}${CLOSE}\` |`), `the table of repeating blanks lists ${k}`);
  assert.match(text, new RegExp(`${DESCRIPTION.min}\\D+1,024 characters`), "the description limits in the template are the checker's");
  assert.ok(text.includes(String(DEFAULT_REVIEW_DAYS)), "the default review window in the template is the checker's");
  assert.ok(VERSION_ECOSYSTEMS.every((e) => text.includes(`\`${e}\``)), "the template lists every ecosystem the versions reader accepts");
});

test("checker: another skill's reference file named in SKILL.md is not this skill's link", () => {
  const files = edit(goodSkill("go"), "SKILL.md", "## Scope note", "Ownership: `programming/ownership-borrowing-rust-lang/references/lifetimes.md` and ../python/references/typing.md.\n\n## Scope note");
  assert.deepEqual(problemsOf(fixture("go", files), "go"), []);
});

test("checker: links inside a skill folder, and a linked skill folder, are refused", () => {
  const root = fixture("go", goodSkill("go"));
  symlinkSync(path.join(root, "stacks", "go", "references", "idioms.md"), path.join(root, "stacks", "go", "references", "alias.md"));
  assert.ok(problemsOf(root, "go").some((x) => /references\/alias\.md is a symbolic link/.test(x)));

  const other = fixture("go", goodSkill("go"));
  const target = path.join(other, "stacks", "go");
  const root2 = tempDir("catalogue-");
  mkdirSync(path.join(root2, "stacks"));
  symlinkSync(target, path.join(root2, "stacks", "go"));
  assert.deepEqual(authoredFolders(root2).checked, [{ family: "stacks", name: "go" }]);
  assert.match(problemsOf(root2, "go")[0], /is a symbolic link/);
});

test("checker: names — reserved words, built-ins, mirrored collisions, other families and the registry", () => {
  const claudeNamed = problemsOf(fixture("claude-helper", goodSkill("claude-helper")), "claude-helper");
  assert.ok(claudeNamed.some((x) => /reserved word/.test(x)));
  assert.ok(claudeNamed.some((x) => /is not in the skills map/.test(x)));
  assert.ok(problemsOf(fixture("simplify", goodSkill("simplify")), "simplify").some((x) => /shadows Claude Code's built-in skill \/simplify/.test(x)));
  assert.ok(problemsOf(fixture("tools-devops", goodSkill("tools-devops")), "tools-devops").some((x) => /must not end in -devops/.test(x)));
  for (const n of ["tools-rust-lang", "build-zig-lang"]) assert.ok(problemsOf(fixture(n, goodSkill(n)), n).some((x) => /must not end in -devops, -rust-lang or -zig-lang/.test(x)), n);
  assert.ok(problemsOf(fixture("anthropic-sdk", goodSkill("anthropic-sdk")), "anthropic-sdk").some((x) => /reserved word/.test(x)));
  assert.ok(problemsOf(fixture("verify", goodSkill("verify")), "verify").some((x) => /shadows Claude Code's built-in skill \/verify/.test(x)));
  // a name a mirrored family claims by whitelist, even when the mirror is not on disk (the real sync script's list)
  const wl = fixture("nodejs-expert", goodSkill("nodejs-expert"), { more: { "scripts/sync-skills.mjs": readFileSync(path.join(PACKAGE_ROOT, "scripts", "sync-skills.mjs"), "utf8") } });
  assert.ok(problemsOf(wl, "nodejs-expert").some((x) => /whitelisted for a mirrored family/.test(x)));
  assert.ok(mirroredWhitelist(PACKAGE_ROOT).has("chromadb") && !mirroredWhitelist(PACKAGE_ROOT).has("build"), "only the FAMILIES lists are read");

  const mirrored = fixture("go", goodSkill("go"), { more: { "programming/go/SKILL.md": "---\nname: go\n---\n" } });
  assert.ok(problemsOf(mirrored, "go").some((x) => /a mirrored skill of the same name exists in programming\/go/.test(x)));
  const twice = fixture("go", goodSkill("go"), { more: { "frappe/go/.authored": "" } });
  assert.ok(problemsOf(twice, "go").some((x) => /a skill of the same name exists in frappe\/go/.test(x)));
  const wrongFamily = fixture("go", goodSkill("go"), { family: "frappe" });
  assert.ok(problemsOf(wrongFamily, "go", "frappe").some((x) => /the registry says family "stacks", but the folder is in frappe\//.test(x)));

  // a transferred name (nextjs: programming → stacks) may still sit in programming/ until the sync prunes it
  const nx = fixture("nextjs", goodSkill("nextjs", { title: "Next.js", reviewDays: 30 }), { more: { "programming/nextjs/SKILL.md": "---\nname: nextjs\n---\n" } });
  assert.deepEqual(problemsOf(nx, "nextjs"), []);
});

test("checker: the UI precedence line, and the Claude API skill's routing to /claude-api", () => {
  const line = "\nVisual design decisions: consult `ui-ux-pro-max`. The project's own design system, house\ncomponents and tokens win over both.\n";
  const without = problemsOf(fixture("css", goodSkill("css", { title: "CSS", reviewDays: 90 })), "css");
  assert.ok(without.some((x) => /lacks the precedence line/.test(x)));
  assert.deepEqual(problemsOf(fixture("css", goodSkill("css", { title: "CSS", reviewDays: 90, extraSkill: line })), "css"), []);

  const api = (extra) => problemsOf(fixture("llm-api-integration", goodSkill("llm-api-integration", { title: "Claude API", reviewDays: 30, extraSkill: extra })), "llm-api-integration");
  assert.ok(api("").some((x) => /\/claude-api/.test(x)));
  assert.deepEqual(api("\n**Routing rule:** for model ids and SDK signatures, invoke Claude Code's built-in `/claude-api` skill.\n"), []);
});

// ---------------------------------------------------------------- the format readers

test("parseSkillFrontMatter reads folded, literal, plain, quoted and one-level values, and refuses what it cannot read", () => {
  const folded = parseSkillFrontMatter("---\nname: x-y\ndescription: >-\n  First line\n  second line.\n\n  New paragraph.\n---\n\n# T\n");
  assert.equal(folded.name, "x-y");
  assert.equal(folded.description, "First line second line.\nNew paragraph.");
  assert.equal(folded.body, "\n# T\n");
  assert.equal(parseSkillFrontMatter("---\ndescription: >\n  a\n  b\n---\n").description, "a b\n", "clip keeps one newline");
  assert.equal(parseSkillFrontMatter("---\ndescription: |-\n  a\n  b\n---\n").description, "a\nb");
  assert.equal(parseSkillFrontMatter("---\ndescription: |\n  a\n\n\n---\n").description, "a\n");
  assert.equal(parseSkillFrontMatter("---\ndescription: |+\n  a\n\n---\n").description, "a\n\n");
  assert.equal(parseSkillFrontMatter("---\ndescription: A plain value\n  continued here.\n---\n").description, "A plain value continued here.");
  assert.equal(parseSkillFrontMatter("---\ndescription: Fix issue #12 fast\n---\n").description, "Fix issue", "a ` #` starts a comment, as in YAML");
  assert.equal(parseSkillFrontMatter("---\ndescription: C# and .NET\n---\n").description, "C# and .NET");
  assert.equal(parseSkillFrontMatter('---\ndescription: "Say \\"hi\\": now"\n---\n').description, 'Say "hi": now');
  assert.equal(parseSkillFrontMatter("---\ndescription: 'It''s here'\n---\n").description, "It's here");
  const nested = parseSkillFrontMatter('---\nname: n\nmetadata:\n  author: someone\n  version: "1.0.0"\ntags:\n  - a\n  - "b"\n---\n');
  assert.deepEqual(nested.fields.metadata, { author: "someone", version: "1.0.0" });
  assert.deepEqual(nested.fields.tags, ["a", "b"]);
  assert.equal(parseSkillFrontMatter("---\r\nname: crlf\r\n---\r\nbody").name, "crlf");
  assert.equal(parseSkillFrontMatter("\uFEFF---\nname: bom\n---\n").name, "bom");
  assert.equal(parseSkillFrontMatter("---\nname: only\n---\n").description, null);

  for (const [bad, want] of [
    ["no front matter\n", /must start with a `---`/],
    ["---\nname: x\n", /no closing `---`/],
    ["---\nname: a\nname: b\n---\n", /`name` appears twice/],
    ["---\nname x\n---\n", /line 2: expected `key: value`/],
    ['---\ndescription: "open\n  more"\n---\n', /must close on the same line/],
    ["---\ndescription: >2\n  x\n---\n", /not supported/],
    ["---\nmeta:\n  a:\n    b: c\n---\n", /one level/],
    ["---\n\tname: x\n---\n", /tabs/],
  ]) assert.match(parseSkillFrontMatter(bad).error ?? "", want, JSON.stringify(bad));
});

test("parseSkillFrontMatter reads every bundled SKILL.md (mirrored, vendored and the PhD Engineer's own)", () => {
  let n = 0;
  for (const fam of [...MIRRORED_FAMILIES, "design"]) {
    const base = path.join(PACKAGE_ROOT, fam);
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base)) {
      const f = path.join(base, d, "SKILL.md");
      if (!existsSync(f)) continue;
      const r = parseSkillFrontMatter(readFileSync(f, "utf8"));
      assert.equal(r.error, undefined, `${fam}/${d}: ${r.error}`);
      assert.equal(r.name, d, `${fam}/${d}`);
      assert.ok(r.description && r.description.length > 50, `${fam}/${d} has a description`);
      n++;
    }
  }
  assert.ok(n >= 60, `read ${n} bundled skills`);
  assert.equal(parseSkillFrontMatter(readFileSync(path.join(PACKAGE_ROOT, "SKILL.md"), "utf8")).name, "the-phd-engineer");
});

test("readVersionsFile reads the §3.3 block, splitting keys at the first \": \"", () => {
  const text = `---
checked: 2026-12-14
review-days: 30
# a comment line
packages:
  npm:next: 16.5.1
  npm:@next/codemod: 16.5.1
  maven:org.springframework.boot:spring-boot: 4.2.0
  go:github.com/anthropics/anthropic-sdk-go: v1.84.0
  gmaven:com.android.tools.build:gradle: verify
runtimes:
  node: verify
  python: 3.x, see the release notes
docs:
  - https://nextjs.org/blog
  - https://github.com/vercel/next.js/security/advisories
---
# Next.js — current versions and what changed
`;
  const v = readVersionsFile(text, { today: TODAY });
  assert.equal(v.error, undefined, v.error);
  assert.equal(v.checked, "2026-12-14");
  assert.equal(v.reviewDays, 30);
  assert.deepEqual(v.packages, [
    { ecosystem: "npm", name: "next", version: "16.5.1" },
    { ecosystem: "npm", name: "@next/codemod", version: "16.5.1" },
    { ecosystem: "maven", name: "org.springframework.boot:spring-boot", version: "4.2.0" },
    { ecosystem: "go", name: "github.com/anthropics/anthropic-sdk-go", version: "v1.84.0" },
    { ecosystem: "gmaven", name: "com.android.tools.build:gradle", version: "verify" },
  ]);
  assert.deepEqual(v.runtimes, { node: "verify", python: "3.x, see the release notes" });
  assert.deepEqual(v.docs, ["https://nextjs.org/blog", "https://github.com/vercel/next.js/security/advisories"]);
  assert.match(v.body, /^# Next\.js/);
  assert.deepEqual(VERSION_ECOSYSTEMS, ["npm", "pypi", "crates", "go", "maven", "gmaven", "pub", "nuget", "packagist", "rubygems"]);

  const empty = readVersionsFile("---\nchecked: 2026-12-01\nreview-days: 90\npackages: {}\nruntimes: {}\ndocs: []\n---\n# T\n", { today: TODAY });
  assert.deepEqual([empty.packages, empty.runtimes, empty.docs], [[], {}, []]);
});

test("readVersionsFile refuses anything it does not understand", () => {
  const base = (lines) => `---\n${lines}\n---\n# T\n`;
  const ok = "checked: 2026-12-01\nreview-days: 45";
  for (const [lines, want] of [
    ["review-days: 45", /no `checked:` date/],
    ["checked: 2026-12-01", /no `review-days:`/],
    ["checked: 2026-13-01\nreview-days: 45", /YYYY-MM-DD/],
    ["checked: 14 Dec 2026\nreview-days: 45", /YYYY-MM-DD/],
    ["checked: 2026-12-15\nreview-days: 45", /2026-12-15 is in the future/],
    ["checked: 2026-12-01\nreview-days: 6", /7 to 365/],
    ["checked: 2026-12-01\nreview-days: 366", /7 to 365/],
    [`${ok}\nreviewed-by: someone`, /unknown key `reviewed-by`/],
    [`${ok}\nchecked: 2026-12-02`, /`checked` appears twice/],
    [`${ok}\npackages:\n  npmx:next: 1.0.0`, /unknown ecosystem "npmx"/],
    [`${ok}\npackages:\n  next: 1.0.0`, /unknown ecosystem ""/],
    [`${ok}\npackages:\n  npm:next: latest`, /"latest" is not a version/],
    [`${ok}\npackages:\n  npm:next: "16.5.1"`, /is not a version/],
    [`${ok}\npackages:\n  npm:next: ^16.0.0`, /is not a version/],
    [`${ok}\npackages:\n  npm:next: 1.0.0\n  npm:next: 1.0.1`, /appears twice/],
    [`${ok}\npackages:\n  maven:spring-boot: 4.2.0`, /group:artifact/],
    [`${ok}\npackages:\n    npm:next: 1.0.0`, /exactly two spaces/],
    [`${ok}\n  npm:next: 1.0.0`, /outside packages, runtimes or docs/],
    [`${ok}\npackages: npm:next`, /takes its entries on the indented lines/],
    [`${ok}\ndocs:\n  - http://example.com`, /https:\/\/ only/],
    [`${ok}\ndocs:\n  - https://user:pass@example.com/x`, /no user name or password/],
    [`${ok}\ndocs:\n  https://example.com`, /a docs entry is/],
    [`${ok}\nruntimes:\n  Node: 22`, /runtime name/],
    [`${ok}\npackages:\n\tnpm:next: 1.0.0`, /tabs/],
  ]) assert.match(readVersionsFile(base(lines), { today: TODAY }).error ?? "(no error)", want, lines);
  assert.match(readVersionsFile("# no front matter\n").error, /must start with a `---`/);
});

test("legacyDate reads the mirrored skills' date line in each of its forms", () => {
  assert.equal(legacyDate("intro\nLast verified: 2026-07-19\n"), "2026-07-19");
  assert.equal(legacyDate("**Last verified: 2026-07-18**\n"), "2026-07-18");
  assert.equal(legacyDate("**Last verified: 2026-07-17.**\n"), "2026-07-17");
  assert.equal(legacyDate("> **Last refreshed: 2026-07-14.** If today is more than ~5 weeks past"), "2026-07-14");
  assert.equal(legacyDate("**Last verified:** 2026-07-16\n"), "2026-07-16");
  assert.equal(legacyDate("and set **Last verified** here to the run date."), null);
  assert.equal(legacyDate("Last verified: 2026-13-40\n"), null);
  assert.equal(legacyDate("no date here"), null);
  const ts = path.join(PACKAGE_ROOT, "programming", "typescript", "references", "versions-and-updates.md");
  if (existsSync(ts)) assert.ok(isIsoDate(legacyDate(readFileSync(ts, "utf8"))), "the bundled typescript skill's date line reads");
});

test("the readers survive hostile input: odd types, CRLF and BOM, huge files, quadratic traps and path tricks", () => {
  // odd types and missing front matter: an error or null, never a throw
  for (const v of [null, undefined, 42, {}, [], Buffer.from("x")]) {
    assert.match(parseSkillFrontMatter(v).error ?? "", /must start with a `---`|no closing/);
    assert.match(readVersionsFile(v).error ?? "", /must start with a `---`|no closing/);
    assert.equal(legacyDate(v), null);
  }
  assert.equal(readVersionsFile("---\nchecked: 2026-12-01\nreview-days: 45\n---\n", null).checked, "2026-12-01", "null options mean the defaults");
  // CRLF, a lone CR and a byte-order mark read like LF
  const crlf = readVersionsFile("\uFEFF---\r\nchecked: 2026-12-01\r\nreview-days: 45\r\npackages:\r\n  npm:next: 16.5.1\r\n---\r\n# T\r\n", { today: TODAY });
  assert.deepEqual([crlf.checked, crlf.packages], ["2026-12-01", [{ ecosystem: "npm", name: "next", version: "16.5.1" }]]);
  assert.equal(readVersionsFile("---\rchecked: 2026-12-01\rreview-days: 45\r---\r", { today: TODAY }).reviewDays, 45);
  assert.equal(legacyDate("\uFEFFintro\r\n**Last verified: 2026-07-19**\r\n"), "2026-07-19");
  // huge input: an answer, not a RangeError, and linear time
  let t = Date.now();
  assert.deepEqual(parseSkillFrontMatter(`---\nk:\n${"  - a\n".repeat(300_000)}---\n`).fields.k.length, 300_000);
  assert.equal(parseSkillFrontMatter(`---\nk: >-\n${"  a\n".repeat(300_000)}---\n`).fields.k.length, 599_999);
  assert.match(parseSkillFrontMatter(`---\n${"x: y\n".repeat(1_000_000)}`).error, /no closing/);
  assert.equal(parseSkillFrontMatter(`---\ndescription: a${" ".repeat(200_000)}b\n---\n`).description.length, 200_002);
  assert.equal(parseSkillFrontMatter(`---\ndescription: a${" ".repeat(200_000)}#b c\n---\n`).description, "a");
  assert.equal(legacyDate(`> ${" ".repeat(500_000)}x\n`.repeat(4)), null);
  assert.ok(Date.now() - t < 5000, `the readers took ${Date.now() - t} ms on multi-megabyte input`);
  // package names cannot climb out of a registry URL path; docs and runtimes hold no invisible characters
  const ok = "---\nchecked: 2026-12-01\nreview-days: 45\n";
  for (const [lines, want] of [
    ["packages:\n  go:github.com/x/../../y: v1.0.0", /not a registry name/],
    ["packages:\n  npm:a//b: 1.0.0", /not a registry name/],
    ["packages:\n  npm:a/./b: 1.0.0", /not a registry name/],
    ["packages:\n  npm:a/: 1.0.0", /not a registry name/],
    ["packages:\n  maven:org.example:..: 1.0.0", /not a registry name/],
    ["packages:\n  maven:org..example:lib: 1.0.0", /not a registry name/],
    ["packages:\n  gmaven:com.android.:gradle: 1.0.0", /not a registry name/],
    ["docs:\n  - https://example.com/a\u202Eb", /printable ASCII/],
    ["runtimes:\n  node: 22\u200B", /no control or invisible/],
    ["runtimes:\n  node: 22\u2066x", /no control or invisible/],
  ]) assert.match(readVersionsFile(`${ok}${lines}\n---\n`, { today: TODAY }).error ?? "(no error)", want, lines);
  assert.deepEqual(readVersionsFile(`${ok}packages:\n  maven:com.anthropic:anthropic-java: 3.22.0\n  npm:@anthropic-ai/sdk: 1.21.0\n---\n`, { today: TODAY }).packages.map((x) => x.name), ["com.anthropic:anthropic-java", "@anthropic-ai/sdk"]);
});

test("todayAnywhere is the latest calendar date on Earth (UTC+14)", () => {
  assert.equal(todayAnywhere(new Date("2026-12-14T09:59:59Z")), "2026-12-14");
  assert.equal(todayAnywhere(new Date("2026-12-14T10:00:00Z")), "2026-12-15");
  assert.ok(isIsoDate("2024-02-29") && !isIsoDate("2026-02-29") && !isIsoDate("2026-1-01"));
});

