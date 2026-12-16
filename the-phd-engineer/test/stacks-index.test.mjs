/**
 * Stack detection wired into the rest of the agent: the index walk collects the manifests and
 * marker files (`lib/index/walk.mjs`), and `phd link --create` asks the registry what a project is
 * built on (`detectFramework` in `lib/project.mjs`).
 *
 * The limits are tested by building a tree that crosses each one: more manifests than the walk
 * keeps, a manifest deeper than it looks, a folder it ignores, a rule that throws.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildProjectIndex } from "../lib/index/build.mjs";
import { IGNORE, MANIFEST_DEPTH, MAX_STACK_MANIFESTS, walkProject } from "../lib/index/walk.mjs";
import { detectFramework } from "../lib/project.mjs";
import * as stacks from "../lib/stacks.mjs";
import { LEGACY_IDS, loadRegistry } from "../lib/stacksRegistry.mjs";
import { cleanup, PACKAGE_ROOT } from "./helpers/fixtures.mjs";
import { cargo, composer, pkg, pubspec, pyproject, requirements, tree, TREES } from "./helpers/stackTrees.mjs";

after(cleanup);

const walk = (files, opts) => walkProject(tree(files), opts);
const registryRule = () => stacks.manifestWanted();

/* ---------- the walk ---------- */

test("the walk hands on manifests and marker files, the shallowest first, and never one from an ignored folder", async () => {
  const files = {
    "package.json": pkg({ next: "16.5.1" }), "next.config.ts": "export default {};\n", "README.md": "# x\n", "src/index.ts": "export {};\n",
    "api/requirements.txt": requirements("django==5.2"), "api/requirements-dev.txt": requirements("pytest==8.0"), "api/manage.py": "",
    "ios/App.xcodeproj/project.pbxproj": "// !$*UTF8*$!\n",
    "gradle/libs.versions.toml": "[versions]\nagp = \"8.7.0\"\n",
    "node_modules/left-pad/package.json": pkg(), "Pods/Lib/Package.swift": "", "obj/project.csproj": "<Project />\n", ".dart_tool/pubspec.yaml": pubspec(),
    "vendor/x/composer.json": composer(),
    "tools/package.json/readme.txt": "a folder that happens to be named like a manifest\n",
  };
  const r = await walk(files, { wantManifest: registryRule() });
  assert.deepEqual([...r.manifests].sort(), [
    "api/manage.py", "api/requirements-dev.txt", "api/requirements.txt", "gradle/libs.versions.toml",
    "ios/App.xcodeproj", "next.config.ts", "package.json",
  ]);
  assert.deepEqual(r.manifests.slice(0, 2).sort(), ["next.config.ts", "package.json"], "the project folder's own come first");
  assert.deepEqual(r.cargoManifests, [], "no Cargo.toml: the Cargo list is its own");

  // with no rule handed in: every file a manifest reader exists for, and no marker
  const plain = await walk(files);
  assert.deepEqual([...plain.manifests].sort(), ["api/requirements-dev.txt", "api/requirements.txt", "gradle/libs.versions.toml", "package.json"]);
  // anything that is not a function is treated the same way
  for (const bad of [null, "package.json", 42, {}]) assert.deepEqual((await walk(files, { wantManifest: bad })).manifests.length, 4);

  // a folder the caller asked to skip is not looked into
  const skipped = await walk(files, { wantManifest: registryRule(), skipDirs: ["api"] });
  assert.ok(!skipped.manifests.some((m) => m.startsWith("api/")));
});

test("the walk looks for manifests no deeper than MANIFEST_DEPTH folders", async () => {
  assert.equal(MANIFEST_DEPTH, 4);
  const r = await walk({
    "a/b/c/d/package.json": pkg(),           // 4 folders down: kept
    "a/b/c/d/e/package.json": pkg(),         // 5: not looked at
    "a/b/c/d/e/App.xcodeproj/project.pbxproj": "",
    "a/b/c/d/Deep.xcodeproj/project.pbxproj": "",
  }, { wantManifest: registryRule() });
  assert.deepEqual([...r.manifests].sort(), ["a/b/c/d/Deep.xcodeproj", "a/b/c/d/package.json"]);
});

test("450 package.json files cannot starve the Rust scan, or a manifest in the folder next to them", async () => {
  assert.equal(MAX_STACK_MANIFESTS, 400);
  const files = { "zzz/pyproject.toml": pyproject("django>=5.2"), "a/b/c/d/e/f/Cargo.toml": cargo({ serde: "1.0" }), "a/b/c/d/e/f/src/lib.rs": "pub fn f() {}\n" };
  for (let i = 0; i < 450; i++) files[`packages/p${String(i).padStart(3, "0")}/package.json`] = pkg({ react: "19.2.0" });
  const root = tree(files);

  const r = await walkProject(root, { wantManifest: registryRule() });
  assert.equal(r.manifests.length, MAX_STACK_MANIFESTS);
  assert.equal(r.manifests[0], "zzz/pyproject.toml", "one folder down is kept before two folders down, whichever the walk read first");
  assert.equal(r.manifests.filter((m) => m.startsWith("packages/")).length, MAX_STACK_MANIFESTS - 1);
  assert.deepEqual(r.cargoManifests, ["a/b/c/d/e/f/Cargo.toml"], "Cargo.toml has its own counter and its own depth");

  // the room is bounded while the walk runs, not only at the end: once a depth holds 400 the rule is not asked again
  let asked = 0;
  const all = await walkProject(root, { wantManifest: () => { asked++; return true; } });
  assert.equal(all.manifests.length, MAX_STACK_MANIFESTS);
  assert.equal(asked, 3 + 400 + 400 + 1 + 1, "3 top folders, 400 of the 452 entries one folder down, 400 of the 451 two down, then a/b/c/d and a/b/c/d/e");

  // and the other way round: 450 crates that each also have a package.json fill BOTH lists to their own 400
  const both = {};
  for (let i = 0; i < 450; i++) {
    both[`crates/c${i}/Cargo.toml`] = `[package]\nname = "c${i}"\nversion = "0.1.0"\n`;
    both[`crates/c${i}/package.json`] = pkg();
  }
  const mixed = await walk(both, { wantManifest: registryRule() });
  assert.deepEqual([mixed.cargoManifests.length, mixed.manifests.length], [400, 400]);

  const { index, rust, stats } = await buildProjectIndex(root);
  assert.equal(stats.crates, 1);
  assert.deepEqual(rust.crates.map((c) => c.name), ["fixture"], "the crate six folders down is still found");
  assert.ok(index.libraries.some((l) => l.name === "serde" && l.source === "Cargo.toml"));
});

test("a rule that throws, or answers anything but true, keeps nothing", async () => {
  const files = { "package.json": pkg(), "api/requirements.txt": requirements("flask==3.1") };
  assert.deepEqual((await walk(files, { wantManifest: () => { throw new Error("boom"); } })).manifests, []);
  for (const answer of [1, "yes", {}, null, undefined, false]) assert.deepEqual((await walk(files, { wantManifest: () => answer })).manifests, []);
  // the registry's rule itself: hostile arguments are a plain "no"
  const rule = registryRule();
  for (const args of [[null, null, false], [42, "package.json", false], ["package.json", 42, false], ["package.json", "x".repeat(401) + "/package.json", false], [{}, {}, {}]]) {
    assert.equal(rule(...args), false);
  }
  assert.equal(rule("package.json", "package.json", false), true);
  assert.equal(rule("package.json", "package.json", true), false, "a FOLDER named like a manifest is not one");
  assert.equal(rule("App.xcodeproj", "ios/App.xcodeproj", true), true, "an Xcode project is a folder");
  assert.equal(rule("notes.txt", "notes.txt", false), false);
});

test("the walk and stack detection's own scan keep the same names", async () => {
  // every marker of every row, at the project folder and one folder down
  const reg = loadRegistry();
  const files = {};
  for (const row of reg.stacks) for (const f of row.detect.files) {
    const name = f.replace("*", "App");
    files[f.startsWith("*.x") ? `${name}/contents` : name] = "";
    files[f.startsWith("*.x") ? `sub/${name}/contents` : `sub/${name}`] = "";
  }
  const root = tree(files);
  const handed = (await walkProject(root, { wantManifest: registryRule() })).manifests;
  const own = await stacks.detectStacks(root);
  const viaWalk = await stacks.detectStacks(root, { manifests: handed });
  assert.deepEqual(viaWalk.stacks, own.stacks);
  assert.equal(viaWalk.framework, own.framework);
  assert.ok(own.stacks.length >= 20, `${own.stacks.length} stacks matched`);
});

test("the ignored folders: the old set, and the build output of the registry's stacks", () => {
  assert.deepEqual([...IGNORE].sort(), [
    ".angular", ".build", ".cache", ".cxx", ".dart_tool", ".expo", ".git", ".gradle", ".idea", ".kotlin", ".mypy_cache", ".next", ".nuxt",
    ".output", ".parcel-cache", ".pytest_cache", ".svelte-kit", ".svn", ".turbo", ".venv", ".vscode", "DerivedData", "Pods", "__pycache__",
    "bower_components", "build", "cmake-build-debug", "cmake-build-release", "coverage", "dist", "node_modules", "obj", "out", "target", "vendor", "venv",
  ].sort());
});

/* ---------- phd link --create: what is this project built on ---------- */

test("detectFramework answers from the registry: every value it gave before, on the same evidence", async () => {
  const cases = [
    ["rust", { "Cargo.toml": cargo({ serde: "1.0" }) }],
    ["nextjs", { "package.json": pkg({ next: "16.5.1", react: "19.2.0" }) }],
    ["react-native", { "package.json": pkg({ "react-native": "0.82.0", react: "19.2.0" }) }],
    ["react-native", { "package.json": pkg({ expo: "54.0.0", react: "19.2.0" }) }],
    ["react", { "package.json": pkg({ react: "19.2.0" }) }],
    ["nodejs", { "package.json": pkg({ express: "5.1.0" }) }],
    ["nodejs", { "package.json": pkg() }],
    ["django", { "manage.py": "" }],
    ["django", { "requirements.txt": requirements("Django==5.2.1") }],
    ["django", { "pyproject.toml": pyproject("django>=5.2") }],
    ["python", { "pyproject.toml": pyproject("requests>=2.32") }],
    ["python", { "requirements.txt": requirements("requests==2.32.3") }],
    ["python", { "setup.py": "from setuptools import setup\n" }],
    ["go", { "go.mod": "module example.test/app\n\ngo 1.25\n" }],
    ["zig", { "build.zig": "" }],
    ["vanilla", { "index.html": "<!doctype html>\n" }],
    ["other", { "README.md": "# nothing to go on\n" }],
    ["other", {}],
  ];
  for (const [want, files] of cases) assert.equal(await detectFramework(tree(files)), want, JSON.stringify(Object.keys(files)));
  for (const [want] of cases) assert.ok(want === "other" || LEGACY_IDS.includes(want), `${want} is a value projects already store`);
  assert.equal(await detectFramework(path.join(tree({}), "missing")), "other", "a folder that is not there");
});

test("detectFramework: the most specific stack wins, and a stack new to the registry is named", async () => {
  // these two changed on purpose: a package.json next to a server framework used to win
  assert.equal(await detectFramework(tree(TREES.djangoWithNode)), "django");
  assert.equal(await detectFramework(tree(TREES.laravelWithNode)), "laravel");
  assert.equal(await detectFramework(tree(TREES.flutter)), "flutter");
  assert.equal(await detectFramework(tree(TREES.electronReact)), "electron");
  // a sub-folder never decides what the project itself is built on
  assert.equal(await detectFramework(tree(TREES.monorepo)), "other");
  // a Frappe app folder is Frappe, though its pyproject.toml alone would say Python
  assert.equal(await detectFramework(tree({ "hooks.py": "app_name = 'shop'\n", "pyproject.toml": pyproject() })), "frappe");
  assert.equal(await detectFramework(tree({ "pyproject.toml": pyproject() })), "python");
  // a bench is Frappe whatever else lies in it
  const bench = { "Procfile": "web: bench serve\n", "sites/apps.txt": "shop\n", "apps/shop/shop/hooks.py": "", "package.json": pkg({ next: "16.5.1" }) };
  assert.equal(await detectFramework(tree(bench)), "frappe");
});

test("project.mjs keeps no list of its own: detectFramework is one call into lib/stacks.mjs", () => {
  const source = readFileSync(path.join(PACKAGE_ROOT, "lib", "project.mjs"), "utf8");
  const fn = /export async function detectFramework[\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
  assert.match(fn, /frameworkOf\(await detectStacks\(root, \{ special: \{ frappe: isBenchOrApp \} \}\)\)/);
  assert.deepEqual([...fn.matchAll(/return "([a-z-]+)"/g)], [], "no framework id is spelled in project.mjs");
});
