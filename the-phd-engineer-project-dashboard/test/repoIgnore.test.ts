import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

/*
  The repository's root .gitignore, held to what it is for.

  >>> WHY: `skills/` at the repository root is the owner's own folder of skills, kept there for
  reference and never to be pushed (the owner, 20 Dec 2026: "DO NOT PUSH"; this repository is
  public). The app itself has folders named `skills/` too (src/lib/skills, src/app/skills, …) and
  the agent bundles its skills under the-phd-engineer/. One missing slash in the rule — `skills/`
  instead of `/skills/` — would silently stop git from seeing the app's own code. Both halves are
  checked here.
  >>> `check-ignore --no-index` asks the rules alone, so the answer does not depend on what is on
  this disk. Skipped where there is no git or no work tree (a downloaded zip).
*/

const REPO = path.resolve(import.meta.dirname, "..", "..");
const git = (...args: string[]) => spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" });
const inGit = git("rev-parse", "--is-inside-work-tree").stdout.trim() === "true";
const ignored = (p: string) => git("check-ignore", "-q", "--no-index", "--", p).status === 0;

test("the owner's skills/ at the root is ignored, and nothing under it is tracked", { skip: !inGit && "not a git work tree" }, () => {
  for (const p of ["skills/design/SKILL.md", "skills/utho-sovereign-cloud-devops/references/a.md", "skills/x/__pycache__/a.pyc", ".DS_Store", "skills/.DS_Store"]) {
    assert.ok(ignored(p), `${p} must be ignored`);
  }
  assert.equal(git("ls-files", "--", "skills").stdout, "", "no file under the root skills/ is in git");
});

test("the app's own skills code and the agent's bundled skills are NOT ignored", { skip: !inGit && "not a git work tree" }, () => {
  for (const p of [
    "the-phd-engineer-project-dashboard/src/lib/skills/service.ts",
    "the-phd-engineer-project-dashboard/src/app/skills/page.tsx",
    "the-phd-engineer-project-dashboard/src/app/api/skills/sync/route.ts",
    "the-phd-engineer-project-dashboard/src/components/skills/AddSkill.tsx",
    "the-phd-engineer/devops/utho-sovereign-cloud-devops/SKILL.md",
    "the-phd-engineer/design/ui-ux-pro-max/SKILL.md",
    "the-phd-engineer/skills.manifest.json",
  ]) {
    assert.ok(!ignored(p), `${p} must stay visible to git`);
  }
  assert.equal(git("ls-files", "-ci", "--exclude-standard").stdout, "", "no tracked file matches an ignore rule");
});
