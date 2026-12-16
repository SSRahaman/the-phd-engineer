/**
 * The text Claude reads about stacks says only what the package does.
 *
 * >>> WHY this file exists: SKILL.md, references/stacks.md and stacks/README.md are instructions.
 * Claude follows them word for word, so a command they name that does not exist, a link to a file
 * that is not there, or a heading the real command never prints sends Claude (or a person) down a
 * dead end. The design for stack skills names commands that are not built yet; this file is what
 * stops one of them from being written into the instructions before it exists.
 * >>> RULE: these tests read the files as shipped and the command's own source. They run no
 * command and write nothing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadManifest, skillFolders } from "../lib/skillsManifest.mjs";
import { PACKAGE_ROOT } from "./helpers/fixtures.mjs";

const read = (...rel) => readFileSync(path.join(PACKAGE_ROOT, ...rel), "utf8");
/** The instruction files that speak about stacks. */
const DOCS = ["SKILL.md", "references/stacks.md", "references/stack-skill-template.md", "stacks/README.md"];
const COMMAND = read("lib", "commands", "skills.mjs");

/** Every sub-command `phd skills <x>` answers: the `case "x":` labels of its dispatcher. */
function subcommands() {
  const start = COMMAND.indexOf("export async function skills(");
  assert.ok(start > 0, "the dispatcher of phd skills is where this test expects it");
  return new Set([...COMMAND.slice(start).matchAll(/case "([a-z-]+)":/g)].map((m) => m[1]));
}

test("the instructions name no `phd skills` command that does not exist", () => {
  const real = subcommands();
  assert.ok(real.has("which") && real.has("list"), "the dispatcher was read");
  for (const file of DOCS) {
    for (const m of read(file).matchAll(/phd skills ([a-z][a-z-]*)/g)) {
      assert.ok(real.has(m[1]), `${file} tells the reader to run \`phd skills ${m[1]}\`, which this package does not have`);
    }
  }
});

test("references/stacks.md explains every heading `phd skills which` prints", () => {
  const guide = read("references", "stacks.md");
  const start = COMMAND.indexOf("async function which(");
  const end = COMMAND.indexOf("\nexport async function skills(", start);
  assert.ok(start > 0 && end > start, "the which command is where this test expects it");
  const body = COMMAND.slice(start, end);
  const headings = ["Read before writing code here", "No guide file yet", "No guide of its own", "Caution"];
  for (const h of headings) {
    assert.ok(body.includes(h), `phd skills which still prints "${h}" (if it was renamed, rename it in references/stacks.md too)`);
    assert.ok(guide.includes(`**${h}**`), `references/stacks.md has a row for "${h}"`);
  }
});

test("every reference file SKILL.md links to is there, or is a router whose family has no skill yet", () => {
  const skill = read("SKILL.md");
  const manifest = loadManifest(PACKAGE_ROOT);
  // a router that is generated only once its family has a skill: missing is right while the family is empty
  const pending = new Map(manifest.ownedFamilies.filter((f) => f.source === "repo").map((f) => [f.router, f]));
  const links = new Set([...skill.matchAll(/\]\((references\/[A-Za-z0-9._-]+\.md)\)/g)].map((m) => m[1]));
  assert.ok(links.has("references/stacks.md"), "SKILL.md links the page on staying current");
  for (const link of links) {
    if (existsSync(path.join(PACKAGE_ROOT, link))) continue;
    const fam = pending.get(link);
    assert.ok(fam, `SKILL.md links ${link}, which does not exist`);
    assert.deepEqual(skillFolders(PACKAGE_ROOT, fam.dir), [], `${link} is missing although ${fam.dir}/ has skills: run node scripts/sync-skills.mjs --from-package`);
  }
});

test("the two stack references are listed under Reference files, and each other's links resolve", () => {
  const skill = read("SKILL.md");
  const listed = skill.slice(skill.indexOf("# Reference files"));
  for (const f of ["references/stacks.md", "references/stack-skill-template.md"]) {
    assert.ok(existsSync(path.join(PACKAGE_ROOT, f)), `${f} exists`);
    assert.ok(listed.includes(`**\`${f}\`**`), `${f} is listed under "# Reference files" in SKILL.md`);
  }
  const manifest = loadManifest(PACKAGE_ROOT);
  const generated = new Set(manifest.ownedFamilies.map((f) => path.basename(f.router)));
  for (const f of ["stacks.md", "stack-skill-template.md"]) {
    for (const m of read("references", f).matchAll(/\]\(([A-Za-z0-9._-]+\.md)\)/g)) {
      assert.ok(existsSync(path.join(PACKAGE_ROOT, "references", m[1])) || generated.has(m[1]), `references/${f} links ${m[1]}, which does not exist`);
    }
  }
});

test("the instructions never tell anyone to put a key in the chat, and send model ids to /claude-api", () => {
  for (const file of ["SKILL.md", "references/stacks.md"]) {
    const text = read(file);
    assert.ok(text.includes("/claude-api"), `${file} routes model ids to the built-in /claude-api skill`);
    assert.match(text, /never in the\s+chat/, `${file} keeps keys out of the chat`);
  }
});

test("every test file has a row in test/README.md", () => {
  // >>> WHY: the index is how a person finds which file proves what. Two files had gone unlisted
  // before this check existed.
  const index = read("test", "README.md");
  for (const f of readdirSync(path.join(PACKAGE_ROOT, "test")).filter((n) => n.endsWith(".test.mjs"))) {
    assert.ok(index.includes(`| \`${f}\` |`), `test/README.md has no row for ${f}`);
  }
});

test("a family written in this package that has a skill is reachable: its router exists and SKILL.md links it", () => {
  // >>> WHY: a skill nobody can find is not installed in any useful sense. The router is generated,
  // but the row that points at it in SKILL.md is written by hand, once, when the family gets its
  // first skill. This is the test that fails if that row is forgotten or later removed.
  const skill = read("SKILL.md");
  const manifest = loadManifest(PACKAGE_ROOT);
  let withSkills = 0;
  for (const fam of manifest.ownedFamilies.filter((f) => f.source === "repo")) {
    const written = skillFolders(PACKAGE_ROOT, fam.dir).filter((s) => s.skillMd);
    if (!written.length) continue;
    withSkills++;
    assert.ok(existsSync(path.join(PACKAGE_ROOT, fam.router)), `${fam.dir}/ has ${written.length} skill(s) but ${fam.router} is missing: run node scripts/sync-skills.mjs --from-package`);
    assert.ok(skill.includes(`](${fam.router})`), `${fam.dir}/ has skills, so SKILL.md must link ${fam.router} in its router table`);
    const router = read(...fam.router.split("/"));
    for (const s of written) assert.ok(router.includes(`\`${fam.dir}/${s.name}/references/`), `${fam.router} lists the topic files of ${fam.dir}/${s.name}`);
  }
  assert.ok(withSkills >= 1, "at least one family written here has a skill (stacks/tailwindcss)");
});
