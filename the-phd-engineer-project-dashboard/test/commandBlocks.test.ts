import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { GUIDE } from "../src/lib/guide";

/*
  A command in the documentation works as it stands when somebody copies it into a Terminal.

  >>> WHY: the Mac's own shell (zsh) knows no remark in a line that is typed or pasted. The words behind `#` went to the command, and an
  apostrophe among them left Terminal waiting for the end of a text. The first command of the agent's README did both (#card2009). And
  `<your project>` is no gap to fill in for a shell: it reads a file of that name.
  >>> RULE: what a command does stands in the text above it, or beside it in a table. What a person fills in is written in capitals:
  YOUR-PROJECT. Steps of which one must not run after another has failed are joined with `&&`.
  deploy/macmini/README.md has a stricter rule in test/macmini.test.ts, because its commands run as root.
*/

const REPO = path.resolve(import.meta.dirname, "..", "..");
const git = (...args: string[]) => spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" }).stdout;
const inGit = git("rev-parse", "--is-inside-work-tree").trim() === "true";
/** Skills are read by Claude, which runs a command as a script. Designs say what was thought, and nobody follows them step by step. */
const NOT_FOR_A_PERSON = /^the-phd-engineer\/(SKILL\.md$|references\/|(devops|programming|databases|design|frappe|stacks)\/[^/]+\/)|\/docs\/designs\//;
/** Google's Cloud Shell writes the chosen project in the place of this one. */
const FILLED_IN_BY_GOOGLE = /<walkthrough-project-id\/>/g;

test("each command block in the documentation can be pasted into a Terminal", { skip: !inGit && "not a git work tree" }, () => {
  const files = git("ls-files", "-z", "--", "*.md").split("\0").filter((f) => f && !NOT_FOR_A_PERSON.test(f));
  assert.ok(files.includes("readme.md") && files.includes("the-phd-engineer/README.md") && files.some((f) => f.startsWith("phd documentation/user documentation/")), "the pages are found");
  const texts = [...files.map((f) => [f, readFileSync(path.join(REPO, f), "utf8"), "sh|bash|shell|zsh"]), ...GUIDE.map((s) => [`Guide, ${s.title}`, s.body, "|sh|bash"])];
  let blocks = 0;
  for (const [name, text, languages] of texts) {
    for (const [, , block] of text.matchAll(new RegExp(`^( *)\`\`\`(?:${languages})\\n([^]*?)^\\1\`\`\`$`, "gm"))) {
      const at = `${name}:\n${block}`, script = block.replace(FILLED_IN_BY_GOOGLE, "YOUR-PROJECT");
      blocks++;
      assert.doesNotMatch(script, /(^|\s)#(\s|$)/m, `a remark in ${at}`);
      assert.doesNotMatch(script, /(?<!<)<[a-z][^>\n]*>/i, `a gap that is not written in capitals in ${at}`);
      assert.doesNotMatch(script, /\[--/, `an option in brackets, which zsh takes for a pattern, in ${at}`);
      // gcloud reads `*` as a date as soon as the first object has one, and ends with "Unknown string format: *". So it failed only for whom it was written.
      assert.doesNotMatch(script, /--filter=\S*_time:\*/, `a filter that asks whether there is a time, which gcloud cannot do, in ${at}`);
      assert.equal(spawnSync("/bin/bash", ["-n"], { input: script }).status, 0, `no valid command in ${at}`);
    }
  }
  assert.ok(blocks > 150, `${blocks} blocks`);
});
