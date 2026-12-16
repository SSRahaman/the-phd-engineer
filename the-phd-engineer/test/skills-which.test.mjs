/**
 * `phd skills which`: the stack a folder is built on, and the guides to read before writing in it.
 *
 * It is the one skills command that needs no dashboard, so every run here is in a sandbox that
 * was never signed in. It prints strings a cloned repository chose (a folder name, a dependency,
 * a version), so the tests that matter most are the ones where those strings are hostile.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { printable, terminalJson } from "../lib/log.mjs";
import { loadRegistry } from "../lib/stacksRegistry.mjs";
import { cleanup, makeRepo, PACKAGE_ROOT, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { pkg, tree, TREES } from "./helpers/stackTrees.mjs";

after(cleanup);

const REG = loadRegistry();
const which = (cwd, env, ...flags) => runCli(["skills", "which", ...flags], { cwd, env });
const json = async (cwd, env) => { const r = await which(cwd, env, "--json"); assert.equal(r.code, 0, r.stderr); return JSON.parse(r.stdout); };
/** Is this skill's guide a file in the package today? The answer changes as guides are written. */
const written = (name) => { const f = REG.skills[name].family; return f !== "builtin" && existsSync(path.join(PACKAGE_ROOT, f, name, "SKILL.md")); };

// characters a hostile repository would use, built here so this file holds none of them
/** An emoji made of two joined by U+200D: `printable()` keeps the joiner, so this must survive. */
const CODER = String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb);
const ESC = String.fromCodePoint(27), RLO = String.fromCodePoint(0x202e), ZWSP = String.fromCodePoint(0x200b), TAG_A = String.fromCodePoint(0xe0041);

test("a Next.js project: the stack, the guides with their full paths, and the ones not written yet", async () => {
  const box = sandbox();
  const root = tree(TREES.nextTailwind);
  const r = await which(root, box.env);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, "", "no dashboard, no sign-in, nothing to complain about");
  assert.ok(r.stdout.includes(`\n  ${root}\n`));
  assert.match(r.stdout, /\n  Built on:  Next\.js \(nextjs\)\n/);
  assert.match(r.stdout, /\n  Detected:  Next\.js \(next\.config\.ts\) · /);
  assert.match(r.stdout, / · Tailwind CSS \(package\.json: tailwindcss /);

  const row = REG.stacks.find((x) => x.id === "nextjs");
  const ready = row.skills.filter(written), missing = row.skills.filter((n) => !written(n) && REG.skills[n].family !== "builtin");
  assert.ok(ready.includes("react"), "the fixture relies on a guide that is in the package");
  for (const name of ready.filter((n) => REG.skills[n].family !== "design")) {
    const file = path.join(PACKAGE_ROOT, REG.skills[name].family, name, "SKILL.md");
    assert.match(r.stdout, new RegExp(`\\n    ${name} +${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n`), `${name}: its full local path`);
  }
  if (missing.length) {
    const line = r.stdout.split("\n").find((l, i, all) => all[i - 1]?.includes("No guide file yet")) ?? "";
    for (const name of missing) assert.ok(line.split(", ").map((x) => x.trim()).includes(name), `${name} is named as not written, never given a path that is not there`);
  }
  assert.doesNotMatch(r.stdout, /Caution:/, "the fixture declares a version above every floor");
});

test("--json: one object a program can read, with every path it names really there", async () => {
  const box = sandbox();
  const root = tree(TREES.nextTailwind);
  const j = await json(root, box.env);
  assert.deepEqual(Object.keys(j), ["root", "framework", "stacks", "skills", "unsupported", "cautions", "skillFolder", "scanned"]);
  assert.equal(j.root, root);
  assert.equal(j.framework, "nextjs");
  assert.equal(j.skillFolder, PACKAGE_ROOT, "no installed copy in this home: the package's own folders");
  assert.ok(j.stacks.some((s) => s.id === "nextjs" && s.where.includes(".") && s.evidence.includes("next.config.ts")));
  assert.ok(j.stacks.some((s) => s.id === "tailwind"));
  assert.ok(j.skills.length >= 3);
  for (const g of j.skills) {
    assert.deepEqual(Object.keys(g), ["name", "family", "builtin", "path"]);
    assert.equal(g.family, REG.skills[g.name].family);
    if (g.path !== null) { assert.ok(path.isAbsolute(g.path) && existsSync(g.path), g.path); assert.ok(g.path.endsWith(path.join(g.name, "SKILL.md"))); }
    else assert.ok(g.builtin || !written(g.name), `${g.name}: no path only when there is no file`);
  }
  assert.ok(j.scanned.read >= 1);
});

test("the copy phd setup installed is the one that is read, when there is one", async () => {
  const box = sandbox();
  const installed = path.join(box.claudeDir, "skills", "the-phd-engineer");
  writeTree(installed, { "SKILL.md": "---\nname: the-phd-engineer\ndescription: x\n---\n", "programming/react/SKILL.md": "---\nname: react\ndescription: x\n---\n" });
  const j = await json(tree(TREES.nextTailwind), box.env);
  assert.equal(j.skillFolder, installed);
  assert.equal(j.skills.find((g) => g.name === "react").path, path.join(installed, "programming", "react", "SKILL.md"));
  assert.equal(j.skills.find((g) => g.name === "typescript").path, null, "not in the installed copy: not offered from somewhere Claude Code does not read");

  // a folder with that name and no SKILL.md is not an installed copy
  const other = sandbox();
  mkdirSync(path.join(other.claudeDir, "skills", "the-phd-engineer"), { recursive: true });
  assert.equal((await json(tree(TREES.nextTailwind), other.env)).skillFolder, PACKAGE_ROOT);
});

test("a skill built into Claude Code is named as built in, and never given a path", async () => {
  const box = sandbox();
  const root = tree({ "package.json": pkg({ "@anthropic-ai/sdk": "^0.70.0" }) });
  const j = await json(root, box.env);
  assert.deepEqual(j.skills.find((g) => g.name === "claude-api"), { name: "claude-api", family: "builtin", builtin: true, path: null });
  const r = await which(root, box.env);
  assert.match(r.stdout, /\n    claude-api +built into Claude Code: \/claude-api\n/);
  const notWritten = r.stdout.split("\n").find((l, i, all) => all[i - 1]?.includes("No guide file yet")) ?? "";
  assert.ok(!notWritten.split(", ").map((x) => x.trim()).includes("claude-api"), "built in is not the same as not written");
});

test("a stack with no guide of its own is listed with the nearest guides", async () => {
  const box = sandbox();
  const root = tree(TREES.astro);
  const astro = REG.stacks.find((x) => x.id === "astro");
  assert.deepEqual(astro.skills, [], "the fixture relies on Astro having no skill of its own");
  const r = await which(root, box.env);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(`\n  No guide of its own:\n    Astro  nearest: ${astro.nearest.join(", ")}\n`));
  assert.deepEqual((await json(root, box.env)).unsupported, [{ id: "astro", label: "Astro", nearest: [...astro.nearest] }]);
});

test("a version below a floor in the stack table raises its caution", async () => {
  const box = sandbox();
  const floor = REG.stacks.find((x) => x.id === "nextjs").floors.find((f) => Number.isInteger(f.major));
  const root = tree({ "next.config.ts": "export default {};\n", "package.json": pkg({ next: `${floor.major}.0.0`, react: "^19.2.0" }) });
  const r = await which(root, box.env);
  assert.equal(r.code, 0, "a caution is advice, not a failure");
  assert.ok(r.stdout.includes(`\n  Caution: Next.js ${floor.major}.0.0 is declared in package.json. That is older than ${floor.min}.`));
  const j = await json(root, box.env);
  assert.equal(j.cautions.length >= 1, true);
});

test("a folder with nothing recognisable says so and exits 0", async () => {
  const box = sandbox();
  const root = tree({ "notes.txt": "nothing to detect\n" });
  const r = await which(root, box.env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /No stack recognised here \(\d+ files? read\)\. Nothing was sent anywhere\./);
  assert.doesNotMatch(r.stdout, /Built on:|Read before/);
  const j = await json(root, box.env);
  assert.deepEqual([j.stacks, j.skills, j.unsupported, j.cautions], [[], [], [], []]);
});

test("from a sub-folder of a repository it reads the whole repository", async () => {
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "shop"), box.env, { ...TREES.nextTailwind, "src/app/page.tsx": "export default function Page() { return null; }\n" });
  const j = await json(path.join(repo, "src", "app"), box.env);
  assert.equal(j.root, repo);
  assert.equal(j.framework, "nextjs");
});

test("what the project chose is never printed raw: a folder name with control and bidi characters", async () => {
  const box = sandbox();
  const root = path.join(tree({}), `shop${RLO}${ZWSP}evil`);
  writeTree(root, { ...TREES.nextTailwind, "package.json": pkg({ next: "^16.5.1", [`left-pad${ZWSP}`]: `1.0.0${ESC}[2J` }) });

  const r = await which(root, box.env);
  assert.equal(r.code, 0, r.stderr);
  for (const [name, ch] of [["ESC", ESC], ["a bidi override", RLO], ["a zero-width space", ZWSP]]) assert.ok(!r.stdout.includes(ch), `${name} reached the terminal`);
  assert.ok(r.stdout.includes(printable(root)), "the path is still shown, without the hidden characters");

  const raw = (await which(root, box.env, "--json")).stdout;
  for (const [name, ch] of [["ESC", ESC], ["a bidi override", RLO], ["a zero-width space", ZWSP]]) assert.ok(!raw.includes(ch), `${name} is raw in the JSON text`);
  assert.equal(JSON.parse(raw).root, root, "and a program that parses it gets the real path back, character for character");
});

test("terminalJson: the same value as JSON.stringify, with nothing a terminal would act on or hide", () => {
  const value = {
    plain: `Next.js 16, über, 日本語 and ${CODER} stay as they are`,
    hostile: `a${ESC}[2Jb${RLO}c${ZWSP}d${TAG_A}e${String.fromCodePoint(0x9b)}f${String.fromCodePoint(0x2028)}g`,
    lines: "one\ntwo\ttab",
    [`key${RLO}`]: [1, null, true],
  };
  const text = terminalJson(value);
  assert.deepEqual(JSON.parse(text), value, "escaping changes how it is written, never what it says");
  for (const ch of [ESC, RLO, ZWSP, TAG_A, String.fromCodePoint(0x9b), String.fromCodePoint(0x2028)]) assert.ok(!text.includes(ch));
  assert.ok(text.includes(`über, 日本語 and ${CODER} stay`), "ordinary text in any script, and an emoji built with a joiner, are left readable");
  assert.ok(text.startsWith("{\n  \"plain\": "), "still pretty-printed, one key a line");
  const BS = String.fromCharCode(92);
  assert.ok(text.includes(`${BS}u202e`) && text.includes(`${BS}u200b`) && text.includes(`${BS}udb40${BS}udc41`), "each hidden character is written as its JSON escape, an astral one as its two halves");
});

test("usage: it takes no name and no unknown flag, and says how to call it", async () => {
  const box = sandbox();
  const root = tree(TREES.nextTailwind);
  const named = await which(root, box.env, "nextjs");
  assert.notEqual(named.code, 0);
  assert.match(named.stderr, /phd skills which reads the folder you are in; it takes no name\./);
  assert.match(named.stderr, /phd skills which \[--json\]/);
  const flag = await which(root, box.env, "--jsno");
  assert.notEqual(flag.code, 0);
  assert.match(flag.stderr, /unknown option --jsno/);
  assert.equal(named.stdout + flag.stdout, "", "a refused call prints no half answer");
  const help = await runCli(["help"], { cwd: root, env: box.env });
  assert.match(help.stdout, /phd skills which \[--json\]/);
});
