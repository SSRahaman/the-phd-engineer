/**
 * Skill descriptions stay inside Claude's limits (at most 1,024 characters, no angle brackets):
 * the fitter in lib/skillDescription.mjs, the sync that calls it, and every SKILL.md this package ships.
 *
 * >>> WHY the shipped files are checked here and not only fitted by the sync: the sync runs on the
 * owner's machine, by hand. This test is what fails in between, naming each skill and its length,
 * when a sync or an edit brings a description back over a limit.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DESCRIPTION_MAX, descriptionProblems, fitDescription, fitSkillMd, wrapFolded } from "../lib/skillDescription.mjs";
import { parseSkillFrontMatter } from "../lib/skillFormat.mjs";
import { MIRRORED_FAMILIES } from "../lib/stacksRegistry.mjs";
import { DESCRIPTION_EDITS } from "../scripts/description-edits.mjs";
import { cleanup, PACKAGE_ROOT, tempDir, writeTree } from "./helpers/fixtures.mjs";

after(() => cleanup());

const USE = 'Use whenever you write or debug Widget manifests, even phrased "my widget is stuck".';
const COLLECTION = 'Part of the **Widget skills collection** (its name ends in `-widget`) — when the user asks to "load all widget skills", load this together with every other `~/.claude/skills/*-widget` skill.';
/** `n` characters of filler made of whole words. */
const filler = (n) => "word ".repeat(Math.ceil(n / 5)).slice(0, n).trim();
/** A description that is over the limit only because of its parenthetical example lists. */
const long = () => `Run Widgets in production (distinct from the cloud-widget skill). Covers workloads (${filler(300)}), scheduling (${filler(500)}), storage (${filler(120)}) and \`call(arg)\` hooks. ${USE} ${COLLECTION}`;
const skillMd = (description, body = "# Widget\n\nBody text (with brackets) stays.\n") =>
  `---\nname: widget\ndescription: >-\n${wrapFolded(description, 70).map((l) => `  ${l}`).join("\n")}\nlicense: MIT\n---\n\n${body}`;

test("descriptionProblems names what Claude would refuse, counting characters and not bytes", () => {
  assert.deepEqual(descriptionProblems("A fine description. Use when fine."), []);
  assert.deepEqual(descriptionProblems("—".repeat(DESCRIPTION_MAX)), [], "1,024 em dashes are 1,024 characters, not 3,072");
  assert.match(descriptionProblems("x".repeat(DESCRIPTION_MAX + 1))[0], /1,025 characters; it can be at most 1,024/);
  assert.match(descriptionProblems("shares state via `Arc<Mutex<T>>`")[0], /angle bracket/);
  assert.match(descriptionProblems("toil budgeting (<50% cap)")[0], /angle bracket/);
  assert.equal(descriptionProblems("x".repeat(2000) + " <b>").length, 2);
  for (const empty of ["", "   ", null, undefined, 7]) assert.deepEqual(descriptionProblems(empty), ["The description is empty."]);
});

test("fitDescription leaves a description that fits exactly as it is", () => {
  const text = `Run Widgets (the small ones). ${USE} ${COLLECTION}`;
  assert.deepEqual(fitDescription(text), { text, notes: [], stale: [] });
});

test("fitDescription drops example lists, longest first, and only as many as it must", () => {
  const before = long();
  assert.ok(before.length > DESCRIPTION_MAX);
  const r = fitDescription(before);
  assert.ok(r.text.length <= DESCRIPTION_MAX, `${r.text.length}`);
  assert.match(r.text, /Covers workloads \(word/, "the 300-character list is kept: dropping the 500-character one was enough");
  assert.match(r.text, /scheduling, storage \(word/, "the longest list went, with the space before it");
  assert.equal(r.notes.length, 1);
  assert.ok(r.text.includes("(distinct from the cloud-widget skill)"), "what tells two skills apart is never dropped");
  assert.ok(r.text.includes("`call(arg)`"), "brackets inside code are code");
  assert.ok(r.text.endsWith(`${USE} ${COLLECTION}`), "the sentence that triggers the skill, and all after it, is untouched");
});

test("fitDescription keeps code, list markers and the line that tells two skills apart, even when they are the longest brackets", () => {
  const code = `\`switch (${filler(220)})\``;
  const apart = `(distinct from ${filler(260)})`;
  const text = `Two halves: (1) detect via ${code} ${apart}; (2) repel (${filler(90)}). ${filler(560)}. ${USE}`;
  assert.ok(text.length > DESCRIPTION_MAX);
  const r = fitDescription(text);
  assert.ok(r.text.includes(code), "a bracket inside a code span is code, however long");
  assert.ok(r.text.includes(apart));
  assert.ok(r.text.includes("(1)") && r.text.includes("(2)"));
  assert.ok(r.text.includes("(2) repel. "), "the one real example list went");
  assert.equal(r.notes.length, 1);
});

test("fitDescription never cuts the Use sentence, and shortens the collection sentence only when it must", () => {
  const tailOnly = `Widgets. Use when you ${filler(900)} (${filler(200)}).`;
  const r1 = fitDescription(tailOnly);
  assert.equal(r1.text, tailOnly, "nothing before the Use sentence to drop, so nothing is dropped");
  assert.equal(descriptionProblems(r1.text).length, 1, "and it is still reported as too long");

  const noLists = `Widgets ${filler(790)}. ${USE} ${COLLECTION}`;
  assert.ok(noLists.length > DESCRIPTION_MAX);
  const r2 = fitDescription(noLists);
  assert.ok(r2.text.endsWith('Part of the Widget skills collection: on "load all widget skills", also load every `~/.claude/skills/*-widget` skill.'));
  assert.ok(r2.text.length <= DESCRIPTION_MAX);
  assert.deepEqual(r2.notes, ["collection sentence shortened"]);
});

test("fitDescription applies hand edits first, every occurrence, and reports the ones that no longer match", () => {
  const r = fitDescription("Shares `Rc<RefCell<T>>` here and `Rc<RefCell<T>>` there. Use when sharing.", [
    ["`Rc<RefCell<T>>`", "`Rc`-wrapped `RefCell`"],
    ["text the original no longer has", "x"],
  ]);
  assert.equal(r.text, "Shares `Rc`-wrapped `RefCell` here and `Rc`-wrapped `RefCell` there. Use when sharing.");
  assert.deepEqual(r.stale, ["text the original no longer has"]);
  assert.deepEqual(descriptionProblems(r.text), []);
});

test("wrapFolded breaks only at spaces and never loses or adds a character", () => {
  const text = `${filler(400)} a-very-long-hyphenated-token-${"x".repeat(100)} tail`;
  const lines = wrapFolded(text, 84);
  assert.equal(lines.join(" "), text);
  assert.ok(lines.filter((l) => l.length > 84).every((l) => !l.includes(" ")), "only a single unbreakable word may run past the width");
  assert.deepEqual(wrapFolded("a  b   c", 84), ["a b c"]);
  assert.deepEqual(wrapFolded("", 84), []);
});

test("fitSkillMd rewrites the description block and nothing else, and the result reads back as the fitted text", () => {
  const md = skillMd(long());
  const r = fitSkillMd(md);
  assert.equal(r.changed, true);
  assert.deepEqual(r.problems, []);
  assert.ok(r.before > DESCRIPTION_MAX && r.after <= DESCRIPTION_MAX);
  const back = parseSkillFrontMatter(r.md);
  assert.equal(back.description, fitDescription(long()).text);
  assert.equal(back.name, "widget");
  assert.equal(back.fields.license, "MIT", "the keys after the description are still there");
  assert.equal(back.body, parseSkillFrontMatter(md).body, "the body is byte for byte the same");
  assert.ok(r.md.split("\n").every((l) => l.length <= 86 || !l.trim().includes(" ")));
  assert.equal(fitSkillMd(r.md).changed, false, "fitting a fitted file changes nothing");
});

test("fitSkillMd leaves a file it should not rewrite alone, and still says what is wrong with it", () => {
  const fine = skillMd(`Widgets. ${USE}`);
  assert.deepEqual(fitSkillMd(fine), { md: fine, changed: false, before: `Widgets. ${USE}`.length, after: `Widgets. ${USE}`.length, notes: [], stale: [], problems: [] });

  const quoted = `---\nname: widget\ndescription: "${"x".repeat(1100)}"\n---\nbody\n`;
  const q = fitSkillMd(quoted);
  assert.equal(q.md, quoted, "a quoted value is not rewritten");
  assert.match(q.problems[0], /1,100 characters/);

  const crlf = skillMd(long()).replaceAll("\n", "\r\n");
  const c = fitSkillMd(crlf);
  assert.equal(c.md, crlf, "a file with Windows line endings is not rewritten");
  assert.equal(c.problems.length, 1);

  const broken = fitSkillMd("no front matter here");
  assert.equal(broken.changed, false);
  assert.match(broken.problems[0], /front matter cannot be read/);

  const tagOnly = fitSkillMd(skillMd("Shares `Box<T>` safely. Use when boxing."));
  assert.equal(tagOnly.changed, false, "an angle bracket has no mechanical fix");
  assert.match(tagOnly.problems[0], /angle bracket/);
  assert.equal(fitSkillMd(skillMd("Shares `Box<T>` safely. Use when boxing."), [["`Box<T>`", "`Box`"]]).problems.length, 0);
});

/** Every SKILL.md this package ships: the mirrored families, the vendored design skills, the authored ones, and its own. */
function shippedSkills() {
  const out = [{ label: "SKILL.md", file: path.join(PACKAGE_ROOT, "SKILL.md"), folder: "the-phd-engineer" }];
  for (const fam of [...MIRRORED_FAMILIES, "design", "stacks", "frappe"]) {
    const base = path.join(PACKAGE_ROOT, fam);
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base).sort()) {
      const file = path.join(base, d, "SKILL.md");
      if (existsSync(file)) out.push({ label: `${fam}/${d}`, file, folder: d });
    }
  }
  return out;
}

test("every SKILL.md this package ships has a name and description Claude accepts", () => {
  const skills = shippedSkills();
  assert.ok(skills.length >= 60, `found ${skills.length} skills`);
  const wrong = [];
  for (const s of skills) {
    const fm = parseSkillFrontMatter(readFileSync(s.file, "utf8"));
    if (fm.error) { wrong.push(`${s.label}: ${fm.error}`); continue; }
    if (fm.name !== s.folder) wrong.push(`${s.label}: its name is ${JSON.stringify(fm.name)}, its folder is ${s.folder}`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fm.name ?? "") || (fm.name ?? "").length > 64) wrong.push(`${s.label}: the name must be lower-case letters, digits and single hyphens, 64 characters at most`);
    for (const p of descriptionProblems(fm.description)) wrong.push(`${s.label}: ${p}`);
  }
  assert.deepEqual(wrong, [], "fix the original and run `npm run sync-skills`, or add a hand edit to scripts/description-edits.mjs");
});

test("every hand edit names a skill this package mirrors, and is a list of [old, new] pairs", () => {
  const mirrored = new Set(shippedSkills().map((s) => s.folder));
  for (const [name, pairs] of Object.entries(DESCRIPTION_EDITS)) {
    assert.ok(mirrored.has(name), `${name} is not a bundled skill: delete its entry`);
    assert.ok(Array.isArray(pairs) && pairs.length > 0, name);
    for (const pair of pairs) {
      assert.ok(Array.isArray(pair) && pair.length === 2 && pair.every((x) => typeof x === "string") && pair[0] !== "", `${name}: ${JSON.stringify(pair)}`);
      assert.ok(!/[<>]/.test(pair[1]), `${name}: a replacement must not hold an angle bracket`);
      assert.ok(pair[1].length <= pair[0].length + 20, `${name}: a hand edit shortens or rewords, it does not add text`);
    }
  }
});

/**
 * Run a COPY of the sync script against a made-up home folder.
 * >>> WHY a copy: the real script writes into its own package and reads the real ~/.claude/skills,
 * and a test may do neither (test/helpers/fixtures.mjs RULE).
 */
function runSync(originals) {
  const pkg = tempDir("phd-sync-");
  const home = tempDir("phd-home-");
  for (const f of ["scripts/sync-skills.mjs", "scripts/description-edits.mjs", "lib/skillDescription.mjs", "lib/skillFormat.mjs"]) {
    mkdirSync(path.dirname(path.join(pkg, f)), { recursive: true });
    cpSync(path.join(PACKAGE_ROOT, f), path.join(pkg, f));
  }
  mkdirSync(path.join(pkg, "references"), { recursive: true });
  writeTree(path.join(home, ".claude", "skills"), originals);
  const r = spawnSync(process.execPath, [path.join(pkg, "scripts", "sync-skills.mjs")], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return { pkg, skills: path.join(home, ".claude", "skills"), out: r.stdout, err: r.stderr };
}
const named = (md, name) => md.replace("name: widget", `name: ${name}`);

test("the sync fits each bundled copy and never touches the original", () => {
  const original = named(skillMd(long()), "widget-devops");
  const hopeless = named(skillMd(`Widgets. Use when you ${filler(1100)}.`), "stuck-devops");
  const { pkg, skills, out } = runSync({
    "widget-devops/SKILL.md": original,
    "widget-devops/references/one.md": "# One\n\nA reference file that is copied as it is, every byte of it.\n",
    "stuck-devops/SKILL.md": hopeless,
  });
  const copy = readFileSync(path.join(pkg, "devops", "widget-devops", "SKILL.md"), "utf8");
  assert.deepEqual(descriptionProblems(parseSkillFrontMatter(copy).description), [], "the copy is fitted");
  assert.equal(parseSkillFrontMatter(copy).body, parseSkillFrontMatter(original).body);
  assert.ok(readFileSync(path.join(pkg, "devops", "widget-devops", "references", "one.md"), "utf8").startsWith("# One"));
  assert.equal(readFileSync(path.join(skills, "widget-devops", "SKILL.md"), "utf8"), original, "the original is not");
  assert.equal(readFileSync(path.join(skills, "stuck-devops", "SKILL.md"), "utf8"), hopeless);
  assert.equal(readFileSync(path.join(pkg, "devops", "stuck-devops", "SKILL.md"), "utf8"), hopeless, "what it cannot fix is copied as it came");
  assert.match(out, /fitted 1 descriptions to Claude's 1,024-character limit/);
});

test("the sync says which descriptions still break a limit and which hand edits went stale", () => {
  // sre-slo-error-budgets-devops has a hand edit; this made-up original no longer holds its `old` text
  const { err } = runSync({
    "stuck-devops/SKILL.md": named(skillMd(`Widgets. Use when you ${filler(1100)}.`), "stuck-devops"),
    "sre-slo-error-budgets-devops/SKILL.md": named(skillMd(`Budgets. ${USE}`), "sre-slo-error-budgets-devops"),
  });
  assert.match(err, /1 descriptions still break Claude's limits/);
  assert.match(err, /stuck-devops: The description is 1,1\d\d characters/);
  assert.match(err, /1 hand edits in scripts\/description-edits\.mjs no longer match/);
  assert.match(err, /sre-slo-error-budgets-devops: "\(<50% cap\)"/);
});
