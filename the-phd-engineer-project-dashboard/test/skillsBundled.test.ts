import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSkillMd, parseFrontMatter } from "../src/lib/skills/content";
import { checkSkillName, RESERVED_SKILL_NAMES } from "../src/lib/skills/contract";

/*
  Every skill this repository ships can be stored in the Skills library this repository ships.

  >>> WHY this test exists: on 2026-12-15, 59 of the 69 bundled skills were refused by the library's
  own check: 59 descriptions ran past Claude's 1,024 characters and 9 held tag-like text such as
  `Arc<Mutex<T>>`. They were written for one machine, where Claude Code is forgiving, and nothing ran
  the two halves of this repository against each other. The agent package now fits its descriptions
  when it mirrors them (the-phd-engineer/lib/skillDescription.mjs) and tests them itself; this is the
  same promise seen from the library's side, with the library's own reader and rules.
*/

const AGENT = fileURLToPath(new URL("../../the-phd-engineer/", import.meta.url));
const FAMILIES = ["databases", "devops", "programming", "design", "stacks", "frappe"];

/** Every SKILL.md the agent package ships, with the folder it sits in. */
function shipped(): Array<{ label: string; file: string; folder: string }> {
  const out = [{ label: "SKILL.md", file: path.join(AGENT, "SKILL.md"), folder: "the-phd-engineer" }];
  for (const fam of FAMILIES) {
    const base = path.join(AGENT, fam);
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base).sort()) {
      const file = path.join(base, d, "SKILL.md");
      if (existsSync(file)) out.push({ label: `${fam}/${d}`, file, folder: d });
    }
  }
  return out;
}

test("the library accepts the name and SKILL.md of every skill the agent package ships", (t) => {
  // >>> WHY a skip and not a failure: the dashboard is also deployed alone, without the agent folder beside it.
  if (!existsSync(path.join(AGENT, "SKILL.md"))) return t.skip("the agent package is not next to the dashboard");
  const skills = shipped();
  assert.ok(skills.length >= 60, `found ${skills.length} skills`);
  const refused: string[] = [];
  for (const s of skills) {
    const bytes = readFileSync(s.file);
    const fm = parseFrontMatter(bytes.toString("utf8"));
    if ("error" in fm) { refused.push(`${s.label}: ${fm.error}`); continue; }
    const name = String(fm.fields.name ?? "");
    if (name !== s.folder) refused.push(`${s.label}: its name is ${JSON.stringify(name)}, its folder is ${s.folder}`);
    const n = checkSkillName(name);
    // The agent's own skill is installed with the agent, so the library keeps its name for itself:
    // that one refusal is the design, and everything else about its SKILL.md must still pass.
    if (!n.ok && !(n.code === "reserved" && RESERVED_SKILL_NAMES.includes(name))) refused.push(`${s.label}: ${n.message}`);
    const md = checkSkillMd(name, bytes);
    if (!md.ok) for (const reason of md.reasons) refused.push(`${s.label}: ${reason}`);
  }
  assert.deepEqual(refused, [], "shorten the original and run `npm run sync-skills` in the-phd-engineer, or add a hand edit to its scripts/description-edits.mjs");
});

test("the check would have caught what it guards against", () => {
  const long = `---\nname: demo\ndescription: >-\n  ${"word ".repeat(260)}\n---\n# Demo\n`;
  const tagged = "---\nname: demo\ndescription: Shares state via `Arc<Mutex<T>>`. Use when sharing.\n---\n# Demo\n";
  const a = checkSkillMd("demo", Buffer.from(long));
  const b = checkSkillMd("demo", Buffer.from(tagged));
  assert.ok(!a.ok && a.reasons.some((r) => /at most 1,024/.test(r)), JSON.stringify(a));
  assert.ok(!b.ok && b.reasons.some((r) => /tags/i.test(r)), JSON.stringify(b));
});
