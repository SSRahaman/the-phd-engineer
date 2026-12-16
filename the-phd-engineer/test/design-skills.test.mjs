/** The bundled design skills: the vendoring script's filter, and `phd setup` installing them without overwriting the user's own. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installBundledSkills } from "../lib/install.mjs";
import { loadManifest, topLevelNames } from "../lib/skillsManifest.mjs";
import { SKILLS, vendor } from "../scripts/vendor-design-skills.mjs";
import { cleanup, PACKAGE_ROOT, runCli, sandbox, tempDir } from "./helpers/fixtures.mjs";

after(() => cleanup());

const put = (file, text = "x\n") => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };

/** A fake upstream checkout with the things the filter must drop. */
function fakeUpstream() {
  const root = tempDir("uupm-");
  for (const n of SKILLS) put(path.join(root, ".claude", "skills", n, "SKILL.md"), `---\nname: ${n}\n---\n`);
  const main = path.join(root, ".claude", "skills", "ui-ux-pro-max");
  put(path.join(main, "data", "styles.csv"), "a,b\n");
  put(path.join(main, "scripts", "search.py"), "print('ok')\n");
  put(path.join(main, "scripts", "tests", "test_core.py"), "assert False\n");
  put(path.join(main, "scripts", ".coverage"), "junk");
  put(path.join(main, ".env"), "SOME_KEY=not-a-real-value\n");
  put(path.join(main, "tool.exe"), "MZ");
  put(path.join(root, "outside.md"), "outside the checkout's skill\n");
  symlinkSync(path.join(root, "outside.md"), path.join(main, "linked.md"));
  put(path.join(root, "LICENSE"), "MIT License\n");
  put(path.join(root, "skill.json"), JSON.stringify({ version: "9.9.9" }));
  put(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  put(path.join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`);
  return root;
}

/** The design skills setup installs as skills of their own: the manifest's list (lib/skillsManifest.mjs). */
const BUNDLED_SKILLS = topLevelNames(loadManifest(PACKAGE_ROOT), ["design"]);

test("SKILLS in the vendoring script and the manifest's design entries name the same seven skills", () => {
  assert.equal(BUNDLED_SKILLS.length, 7);
  assert.deepEqual([...SKILLS].sort(), [...BUNDLED_SKILLS].sort());
});

test("vendoring copies what a skill needs and leaves out tests, coverage, .env, binaries and links", () => {
  const up = fakeUpstream();
  const dest = tempDir("design-");
  put(path.join(dest, "VENDORED.md"), "kept\n");
  put(path.join(dest, "ui-ux-pro-max", "stale.md"), "from an older copy\n");
  const m = vendor(up, { dest, now: new Date("2026-12-14T00:00:00Z") });

  const main = path.join(dest, "ui-ux-pro-max");
  assert.ok(existsSync(path.join(main, "SKILL.md")));
  assert.ok(existsSync(path.join(main, "data", "styles.csv")));
  assert.ok(existsSync(path.join(main, "scripts", "search.py")));
  for (const gone of ["scripts/tests", "scripts/.coverage", ".env", "tool.exe", "linked.md", "stale.md"]) {
    assert.equal(existsSync(path.join(main, gone)), false, `${gone} must not be in the copy`);
  }
  assert.equal(readFileSync(path.join(dest, "VENDORED.md"), "utf8"), "kept\n", "files outside the seven skill folders survive");
  assert.equal(readFileSync(path.join(dest, "LICENSE.ui-ux-pro-max"), "utf8"), "MIT License\n");

  const json = JSON.parse(readFileSync(path.join(dest, "VENDORED.json"), "utf8"));
  assert.equal(json.commit, "a".repeat(40));
  assert.equal(json.version, "9.9.9");
  assert.equal(json.vendoredAt, "2026-12-14");
  assert.equal(json.files, m.files);
  assert.ok(json.sha256["ui-ux-pro-max/SKILL.md"]);
  assert.ok(json.skipped.some((s) => s.startsWith("ui-ux-pro-max/linked.md")));
});

test("vendoring refuses a folder that is not an upstream checkout", () => {
  assert.throws(() => vendor(tempDir("empty-"), { dest: tempDir("design-") }), /not an ui-ux-pro-max-skill checkout/);
});

test("setup installs each design skill once, refreshes its own copies, and never overwrites the user's", () => {
  const box = sandbox();
  const pkg = tempDir("pkg-");
  for (const n of BUNDLED_SKILLS) put(path.join(pkg, "design", n, "SKILL.md"), `---\nname: ${n}\n---\nv1\n`);
  const skills = path.join(box.claudeDir, "skills");

  // the user already has their own ui-ux-pro-max, and a link named brand
  put(path.join(skills, "ui-ux-pro-max", "SKILL.md"), "mine\n");
  const elsewhere = tempDir("elsewhere-");
  put(path.join(elsewhere, "SKILL.md"), "linked\n");
  symlinkSync(elsewhere, path.join(skills, "brand"));

  const first = Object.fromEntries(installBundledSkills(box.env, { root: pkg }).map((r) => [r.name, r.action]));
  assert.equal(first["ui-ux-pro-max"], "kept-yours");
  assert.equal(first.brand, "kept-yours");
  assert.equal(first.slides, "installed");
  assert.equal(readFileSync(path.join(skills, "ui-ux-pro-max", "SKILL.md"), "utf8"), "mine\n");
  assert.equal(readFileSync(path.join(elsewhere, "SKILL.md"), "utf8"), "linked\n");
  assert.ok(existsSync(path.join(skills, "slides", ".phd-bundled")));

  // our copy is refreshed whole: a file that is gone from the package goes from the copy too
  put(path.join(skills, "slides", "old.md"), "removed upstream\n");
  put(path.join(pkg, "design", "slides", "SKILL.md"), "---\nname: slides\n---\nv2\n");
  const second = Object.fromEntries(installBundledSkills(box.env, { root: pkg }).map((r) => [r.name, r.action]));
  assert.equal(second.slides, "refreshed");
  assert.match(readFileSync(path.join(skills, "slides", "SKILL.md"), "utf8"), /v2/);
  assert.equal(existsSync(path.join(skills, "slides", "old.md")), false);

  // deleting the marker hands the folder to the user
  rmSync(path.join(skills, "slides", ".phd-bundled"));
  const third = Object.fromEntries(installBundledSkills(box.env, { root: pkg }).map((r) => [r.name, r.action]));
  assert.equal(third.slides, "kept-yours");
});

test("phd setup --no-mcp installs the design skills from this package, and --no-design skips them", async () => {
  const box = sandbox();
  let r = await runCli(["setup", "--no-mcp", "--no-design"], { env: box.env, cwd: box.root });
  assert.equal(existsSync(path.join(box.claudeDir, "skills", "ui-ux-pro-max")), false, r.stdout + r.stderr);
  r = await runCli(["setup", "--no-mcp"], { env: box.env, cwd: box.root });
  assert.match(r.stdout, /design skills: /);
  assert.ok(existsSync(path.join(box.claudeDir, "skills", "ui-ux-pro-max", "SKILL.md")));
  assert.ok(existsSync(path.join(box.claudeDir, "skills", "ui-ux-pro-max", "scripts", "search.py")));
});
