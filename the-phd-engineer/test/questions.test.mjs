/** Ctrl+C and Ctrl+D at every question of `phd`: one short sentence, the exit code of Ctrl+C, and nothing changed (#card1675). */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { saveConfig } from "../lib/config.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, talkToCli, writeTree } from "./helpers/fixtures.mjs";

const fakes = [];
after(async () => { await Promise.all(fakes.map((f) => f.close())); cleanup(); });
async function computer() {
  const fake = await startFakeDashboard({ projects: [{ id: "p_site", ref: "proj1", name: "Website", framework: "nextjs", repoUrl: null }] });
  fakes.push(fake);
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN });
  return { fake, box, env: box.env, at: (...rel) => path.join(box.root, ...rel) };
}
const KEYS = { "Ctrl+C": "\x03", "Ctrl+D": null };

test("each question ends with one sentence, and nothing was sent or written", async () => {
  const { fake, env, at } = await computer(), out = sandbox().env;
  const lone = makeRepo(at("lone"), env), app = (name, org) => git(makeRepo(at("bench/apps", name), env, { [`${name}/hooks.py`]: "", [`${name}/__init__.py`]: "" }), env, "remote", "add", "origin", `https://github.com/${org}/${name}.git`);
  makeRepo(at("Shop/backend"), env, { "package.json": "{}" });
  const named = makeRepo(at("named"), env, { ".phd.json": JSON.stringify({ project: "p_site", url: "https://phd.example.com" }) });
  writeTree(at("bench"), { "Procfile": "web: bench serve\n", "sites/apps.txt": "frappe\n", "sites/common_site_config.json": "{}" });
  app("frappe", "frappe"); app("sales_app", "demo-work"); app("hr_tools", "demo-work");
  // Git knows no name for commits here, so `phd git account` asks for one
  const nameless = Object.fromEntries(Object.entries({ ...env, GIT_CONFIG_GLOBAL: at("empty"), GIT_CONFIG_NOSYSTEM: "1" }).filter(([k]) => !/^GIT_(AUTHOR|COMMITTER)_/.test(k)));
  writeFileSync(at("empty"), "");
  for (const [args, cwd, before, question, as = env] of [
    [["login"], lone, [], /Dashboard URL: $/, out],
    [["login"], named, [], /type another dashboard URL: $/, out],
    [["link"], lone, [], /Number, #ref, or n: $/],
    [["link"], lone, ["n"], /Name \[lone\]: $/],
    [["link", "--all"], at("Shop"), [], /number to change one: $/],
    [["link", "--all"], at("Shop"), ["1"], /Type it here: $/],
    [["link", "--all"], at("bench"), ["y"], /Return to leave it open: $/],
    [["git", "account", "demo-work"], lone, [], /Name: $/, nameless],
  ]) for (const [key, answer] of Object.entries(KEYS)) {
    const r = await talkToCli(args, { env: as, cwd, answers: [...before, answer] }), what = `${key} at phd ${args.join(" ")}, ${question}`;
    assert.match(r.stdout, question, what);
    assert.deepEqual([r.code, r.stderr, r.unasked], [130, "\n  ○ Nothing was changed.\n\n", 0], what);
  }
  assert.deepEqual(fake.requests.filter((q) => q.method !== "GET" && !/resolve$|devices/.test(q.path)).map((q) => q.path), []);
  for (const dir of [lone, at("Shop"), at("Shop/backend"), at("bench")]) assert.ok(!existsSync(path.join(dir, ".phd.json")), dir);
  assert.equal(git(lone, env, "config", "--local", "--get-regexp", "^(core|user)").includes("user."), false);
});

test("the questions of phd unlink end in the same way, and every folder is still linked", async () => {
  const { fake, env, at } = await computer();
  for (const name of ["backend", "website"]) makeRepo(at("Shop", name), env, { "package.json": "{}" });
  assert.equal((await runCli(["link", "--all", "--yes"], { env, cwd: at("Shop") })).code, 0);
  assert.equal((await runCli(["unlink", "backend", "--yes", "--here"], { env, cwd: at("Shop") })).code, 0);
  fake.requests.length = 0;
  for (const [args, before, question] of [
    [["unlink"], [], /A number, several such as 2 3, or all: $/],
    [["unlink"], ["2"], /A number, or Return to change nothing: $/],
    [["unlink"], ["2", "1"], /Go on\? y for yes, n for no: $/],
    [["link", "--all"], [], /A number, or Return to change nothing: $/],      // a folder that was taken out can be linked again
  ]) for (const [key, answer] of Object.entries(KEYS)) {
    const r = await talkToCli(args, { env, cwd: at("Shop"), answers: [...before, answer] }), what = `${key} at phd ${args.join(" ")}, ${question}`;
    assert.match(r.stdout, question, what);
    assert.deepEqual([r.code, r.stderr, r.unasked], [130, "\n  ○ Nothing was changed.\n\n", 0], what);
  }
  assert.deepEqual([fake.requests.filter((q) => q.method !== "GET").length, fake.bin.length], [0, 0]);
  assert.ok(existsSync(at("Shop/website/.phd.json")) && existsSync(at("Shop/.phd.json")));
});

test("at the question of phd skills sync the skills before it are done, and the sentence names the one that is not", async () => {
  const { fake, box, env } = await computer(), skill = (name) => `---\nname: ${name}\ndescription: Notes from the field.\n---\n# Notes\n`;
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceName: "desk" }, env);
  for (const name of ["first-notes", "field-notes"]) { fake.arrive(name, { seq: 1, label: "v1", files: { "SKILL.md": skill(name) } }); fake.publish(name); }
  const folder = path.join(box.claudeDir, "skills", "field-notes");
  await talkToCli(["skills", "sync", "field-notes"], { env, cwd: box.root });
  for (const answer of Object.values(KEYS)) {
    writeTree(folder, { "SKILL.md": `${skill("field-notes")}more\n`, "private.txt": "mine" });
    const r = await talkToCli(["skills", "sync", "first-notes", "field-notes"], { env, cwd: box.root, answers: [answer] });
    assert.match(r.stdout, /first-notes[\s\S]*private\.txt[\s\S]*Send it too\? \[y\/N\] $/);
    assert.deepEqual([r.code, r.stderr], [130, "\n  ○ field-notes was not changed.\n\n"]);
    assert.ok(existsSync(path.join(box.claudeDir, "skills", "first-notes", "SKILL.md")));
  }
  assert.equal(fake.calls("/api/skills/uploads", "POST").length, 0);
});

test("there is one place that asks, so that a new question ends in the same way", () => {
  const lib = fileURLToPath(new URL("../lib/", import.meta.url));
  assert.deepEqual(readdirSync(lib, { recursive: true }).filter((f) => f.endsWith(".mjs") && /readline/.test(readFileSync(path.join(lib, f), "utf8"))), [path.join("commands", "context.mjs")]);
});
