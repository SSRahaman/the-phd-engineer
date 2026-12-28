/**
 * Stack detection wired into the rest of the agent: the index walk collects the manifests and
 * marker files (`lib/index/walk.mjs`), and `phd link --create` asks the registry what a project is
 * built on (`detectFramework` in `lib/project.mjs`).
 *
 * The limits are tested by building a tree that crosses each one: more manifests than the walk
 * keeps, a manifest deeper than it looks, a folder it ignores, a rule that throws.
 *
 * The last part is the index's tech and library lists (`lib/index/tech.mjs`), which are made from
 * the same reading: one project with a manifest of every ecosystem, then names and versions a
 * reader should never let through, handed in directly to see what the lists do with them.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildProjectIndex } from "../lib/index/build.mjs";
import { cleanUrl, CRATE_TECH, detectLibraries, detectTech, libraryUrl, MAX_LIBRARIES, MAX_TECH } from "../lib/index/tech.mjs";
import { IGNORE, MANIFEST_DEPTH, MAX_STACK_MANIFESTS, walkProject } from "../lib/index/walk.mjs";
import { detectFramework } from "../lib/project.mjs";
import * as stacks from "../lib/stacks.mjs";
import { LEGACY_IDS, loadRegistry, TECH_KINDS } from "../lib/stacksRegistry.mjs";
import { cleanup, PACKAGE_ROOT } from "./helpers/fixtures.mjs";
import { cargo, cmake, composer, gradle, pkg, pubspec, pyproject, requirements, tree, TREES } from "./helpers/stackTrees.mjs";

after(cleanup);

const walk = (files, opts) => walkProject(tree(files), opts);
const registryRule = () => stacks.manifestWanted();

/* ---------- the walk ---------- */

test("the walk hands on manifests and marker files, the shallowest first, and never one from an ignored folder", async () => {
  const files = {
    "package.json": pkg({ next: "16.5.2" }), "next.config.ts": "export default {};\n", "README.md": "# x\n", "src/index.ts": "export {};\n",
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
    ["nextjs", { "package.json": pkg({ next: "16.5.2", react: "19.2.0" }) }],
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
  assert.equal(await detectFramework(tree({ "shop_api/hooks.py": 'app_name = "shop_api"\n', "pyproject.toml": pyproject() })), "frappe", "a clone of an app in a folder with another name");
  assert.equal(await detectFramework(tree({ "tool/hooks.py": "def before(): pass\n", "pyproject.toml": pyproject() })), "python", "hooks of something else");
  assert.equal(await detectFramework(tree({ "pyproject.toml": pyproject() })), "python");
  // a bench is Frappe whatever else lies in it
  const bench = { "Procfile": "web: bench serve\n", "sites/apps.txt": "shop\n", "apps/shop/shop/hooks.py": "", "package.json": pkg({ next: "16.5.2" }) };
  assert.equal(await detectFramework(tree(bench)), "frappe");
});

test("project.mjs keeps no list of its own: detectFramework is one call into lib/stacks.mjs", () => {
  const source = readFileSync(path.join(PACKAGE_ROOT, "lib", "project.mjs"), "utf8");
  const fn = /export async function detectFramework[\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
  assert.match(fn, /return frameworkOf\(await detectProjectStacks\(root\)\);/);
  // ... and the one call both `phd link --create` and `phd skills which` go through
  const all = /export async function detectProjectStacks[\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
  assert.match(all, /return detectStacks\(root, \{ special: \{ frappe: isBenchOrApp \} \}\);/);
  assert.deepEqual([...(fn + all).matchAll(/return "([a-z-]+)"/g)], [], "no framework id is spelled in project.mjs");
});

/* ---------- the index's tech and library lists ---------- */

/** One project with a manifest of every ecosystem the readers know, each one folder down. */
const MIXED = {
  "package.json": pkg({ express: "^5.1.0", react: "19.2.0", "@scope/pkg": "3.1.0", "private-lib": "git+https://git.example/acme/private-lib.git#v1" }, { typescript: "5.9.2", vitest: "3.2.4" }),
  "Dockerfile": "FROM node:22\n",
  "api/requirements.txt": requirements("django==5.2", "requests", "Flask>=3.0"),
  "web/package.json": pkg({ next: "16.5.2", hono: "4.9.0", "solid-js": "1.9.9" }, { tailwindcss: "4.1.0" }), "web/next.config.ts": "export default {};\n",
  "mobile/pubspec.yaml": pubspec({ flutter: true, deps: { http: "^1.2.0" } }),
  "svc/go.mod": "module example.test/svc\n\ngo 1.25\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.1\n\tgolang.org/x/sync v0.16.0 // indirect\n)\n",
  "php/composer.json": composer({ "laravel/framework": "^12.0", php: "^8.3" }),
  "android/build.gradle.kts": `${gradle("com.android.application")}dependencies {\n    implementation("com.squareup.okhttp3:okhttp:5.1.0")\n}\n`,
  "native/CMakeLists.txt": cmake("fmt"),
  "rs/Cargo.toml": cargo({ serde: "1.0.219" }),
  "ruby/Gemfile": "source 'https://rubygems.org'\ngem 'rails', '~> 8.0'\n",
  "net/App.csproj": "<Project Sdk=\"Microsoft.NET.Sdk\"><ItemGroup><PackageReference Include=\"Newtonsoft.Json\" Version=\"13.0.3\" /></ItemGroup></Project>\n",
};

test("the index lists the libraries of every manifest the walk found: name, version, kind, link and where it is declared", async () => {
  const { index } = await buildProjectIndex(tree(MIXED));
  const want = [
    // the project folder's own manifests come first: what ships, then what is only for development
    ["@scope/pkg", "3.1.0", "library", "https://www.npmjs.com/package/@scope/pkg", "package.json", false],
    ["express", "5.1.0", "framework", "https://www.npmjs.com/package/express", "package.json", false],
    ["private-lib", "git", "library", null, "package.json", false],            // fetched from git: no link to a public page of that name
    ["react", "19.2.0", "framework", "https://www.npmjs.com/package/react", "package.json", false],
    ["serde", "1.0.219", "library", "https://crates.io/crates/serde", "Cargo.toml", false],   // the Cargo scan's own entry, and the only one
    ["typescript", "5.9.2", "tool", "https://www.npmjs.com/package/typescript", "package.json", true],
    ["vitest", "3.2.4", "tool", "https://www.npmjs.com/package/vitest", "package.json", true],
    // one folder down
    ["Flask", "3.0", "framework", "https://pypi.org/project/Flask/", "api/requirements.txt", false],
    ["Newtonsoft.Json", "13.0.3", "library", "https://www.nuget.org/packages/Newtonsoft.Json", "net/App.csproj", false],
    ["com.android.application", "", "plugin", null, "android/build.gradle.kts", false],
    ["com.squareup.okhttp3:okhttp", "5.1.0", "library", "https://central.sonatype.com/artifact/com.squareup.okhttp3/okhttp", "android/build.gradle.kts", false],
    ["django", "5.2", "framework", "https://pypi.org/project/django/", "api/requirements.txt", false],
    ["flutter", "sdk", "framework", null, "mobile/pubspec.yaml", false],          // part of the SDK, not a package on pub.dev
    ["fmt", "", "library", null, "native/CMakeLists.txt", false],                // CMake has no package site
    ["github.com/gin-gonic/gin", "1.10.1", "library", "https://pkg.go.dev/github.com/gin-gonic/gin", "svc/go.mod", false],
    ["golang.org/x/sync", "0.16.0", "library", "https://pkg.go.dev/golang.org/x/sync", "svc/go.mod", false],
    ["hono", "4.9.0", "framework", "https://www.npmjs.com/package/hono", "web/package.json", false],
    ["http", "1.2.0", "library", "https://pub.dev/packages/http", "mobile/pubspec.yaml", false],
    ["laravel/framework", "12.0", "framework", "https://packagist.org/packages/laravel/framework", "php/composer.json", false],
    ["next", "16.5.2", "framework", "https://www.npmjs.com/package/next", "web/package.json", false],
    ["rails", "8.0", "framework", "https://rubygems.org/gems/rails", "ruby/Gemfile", false],
    ["requests", "", "library", "https://pypi.org/project/requests/", "api/requirements.txt", false],
    ["solid-js", "1.9.9", "framework", "https://www.npmjs.com/package/solid-js", "web/package.json", false],
    ["tailwindcss", "4.1.0", "framework", "https://www.npmjs.com/package/tailwindcss", "web/package.json", true],
  ].map(([name, version, kind, url, source, dev]) => ({ name, version, kind, url, source, dev }));
  assert.deepEqual(index.libraries, want);
  assert.doesNotMatch(JSON.stringify(index), /git\.example|acme/, "where a private package is fetched from is never sent");
});

test("the index's tech list is the stacks found, then tech that is not a stack, each once", async () => {
  const { index } = await buildProjectIndex(tree(MIXED));
  const names = index.techStack.map((t) => t.name);
  assert.equal(names[0], "React", "what the project folder itself is built on comes first");
  for (const n of ["Node.js", "TypeScript", "Express", "Docker", "Next.js", "Tailwind CSS", "Django", "Laravel", "Ruby on Rails", "Flutter", "Go", "Rust", "Kotlin", ".NET"]) assert.ok(names.includes(n), n);
  assert.equal(new Set(names).size, names.length, "no tech twice (Rust is named by the stack table and by the Cargo scan)");
  for (const t of index.techStack) {
    assert.deepEqual(Object.keys(t), ["name", "url", "kind"]);
    assert.ok(TECH_KINDS.includes(t.kind), `${t.name}: ${t.kind}`);
    assert.ok(t.url === null || cleanUrl(t.url) === t.url, `${t.name}: ${t.url}`);
  }
  const reg = loadRegistry();
  const next = reg.stacks.find((r) => r.id === "nextjs").tech;
  assert.deepEqual(index.techStack.find((t) => t.name === "Next.js"), { name: next.name, url: next.url, kind: next.kind }, "taken from the registry row, not typed again");
});

test("without the walk's list only the project folder's own manifests are read", async () => {
  const root = tree(MIXED);
  const sources = async (...args) => [...new Set((await detectLibraries(root, ...args)).map((l) => l.source))];
  assert.deepEqual(await sources(), ["package.json"]);
  assert.deepEqual(await sources([], "api/requirements.txt"), ["package.json"], "a list that is not a list is no list");
  assert.deepEqual(await sources([], ["api/requirements.txt"]), ["package.json", "api/requirements.txt"]);
  assert.deepEqual((await detectTech(root)).map((t) => t.name), ["React", "Node.js", "TypeScript", "Express", "Docker"]);
  assert.ok((await detectTech(root, [], ["web/package.json", "web/next.config.ts"])).some((t) => t.name === "Next.js"));
  // Cargo dependencies come from the Cargo scan alone, so a second reading never doubles them
  const rust = tree({ "Cargo.toml": cargo({ serde: "1.0.219" }) });
  assert.deepEqual(await detectLibraries(rust), []);
  assert.deepEqual(await detectLibraries(rust, [{ name: "serde", version: "1.0.219", kind: "library", url: "https://crates.io/crates/serde", dev: false }]),
    [{ name: "serde", version: "1.0.219", kind: "library", url: "https://crates.io/crates/serde", source: "Cargo.toml", dev: false }]);
  for (const notAList of ["serde", null, 7, {}]) assert.deepEqual(await detectLibraries(rust, notAList), [], "a Cargo list that is not a list adds nothing");
  // a Frappe app is told by its folders, not by a manifest: the lists ask the same question `phd link` does
  const app = tree({ "hooks.py": "app_name = 'shop'\n", "pyproject.toml": pyproject() });
  assert.deepEqual((await detectTech(app)).map((t) => t.name), ["Frappe", "Python"]);
});

test("tech named by another scanner is looked up by name, and a name nobody knows is dropped", async () => {
  const root = tree({ "README.md": "# x\n" });
  const names = async (extra) => (await detectTech(root, extra)).map((t) => t.name);
  assert.deepEqual(await names(["Rust", "Tokio", "SQLite", "PostgreSQL", "Nonsense", 42, null, "Tokio", "constructor", "__proto__", "toString"]), ["Rust", "Tokio", "SQLite", "PostgreSQL"]);
  for (const notAList of ["Rust", undefined, null, 7, {}]) assert.deepEqual(await names(notAList), [], `a list that is not a list: ${String(notAList)}`);
  for (const name of new Set(Object.values(CRATE_TECH))) assert.deepEqual(await names([name]), [name], `${name} has an entry`);
  // a name the registry has is taken from the registry
  const tauri = loadRegistry().stacks.find((r) => r.id === "tauri").tech;
  assert.deepEqual(await detectTech(root, ["Tauri"]), [{ name: "Tauri", url: tauri.url ?? null, kind: tauri.kind }]);
  // Docker is a file in the project folder, and only a file
  assert.deepEqual((await detectTech(tree({ "Dockerfile/readme.txt": "a folder\n" }))).map((t) => t.name), []);
  assert.deepEqual((await detectTech(tree({ "Dockerfile": "FROM scratch\n" }))).map((t) => t.name), ["Docker"]);
  assert.deepEqual((await detectTech(tree({ "deploy/Dockerfile": "FROM scratch\n" }))).map((t) => t.name), []);
});

test("both lists stop at what the server keeps, and the project folder's libraries are kept first", async () => {
  const many = (prefix, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}-${String(i).padStart(3, "0")}`, "1.0.0"]));
  const root = tree({ "a/package.json": pkg(many("sub", 380)), "package.json": pkg(many("root", 300), many("dev", 80)) });
  const { index } = await buildProjectIndex(root);
  assert.equal(index.libraries.length, MAX_LIBRARIES);
  assert.equal(MAX_LIBRARIES, 600);
  assert.ok(index.libraries.slice(0, 380).every((l) => l.source === "package.json"));
  assert.ok(index.libraries.slice(0, 300).every((l) => !l.dev) && index.libraries.slice(300, 380).every((l) => l.dev), "what ships before what is only for development");
  assert.deepEqual(index.libraries.slice(380).map((l) => l.source), Array(220).fill("a/package.json"));
  assert.equal(index.libraries[380].name, "sub-000");
  // more tech than any real project has: a reading handed in directly
  const reading = { tech: Array.from({ length: 200 }, (_, i) => ({ name: `T${i}`, url: null, kind: "tool" })), deps: new Map([["npm:express", {}]]), declared: [] };
  const tech = await detectTech(tree({ "Dockerfile": "FROM scratch\n" }), ["Rust"], [], reading);
  assert.equal(tech.length, MAX_TECH);
  assert.equal(MAX_TECH, 80);
  assert.equal(tech[79].name, "T79");
});

test("a name or version no reader should let through is still cleaned, and gets no link", async () => {
  const bidi = String.fromCodePoint(0x202e), esc = String.fromCodePoint(0x1b), nul = String.fromCodePoint(0);
  const d = (ecosystem, name, version = "1.0.0", source = "package.json", dev = false) => ({ ecosystem, name, version, dev, source });
  const long = `${"d".repeat(40)}/${"e".repeat(40)}/package.json`;
  const reading = { tech: [], deps: new Map(), declared: [
    d("npm", `evil${bidi}name`), d("npm", `a${esc}[31mred`), d("npm", `nul${nul}`), d("npm", "x".repeat(180)), d("npm", ""), d("npm", "   "), d("npm", bidi),
    d("npm", "../../etc"), d("npm", "ok?q=1"), d("npm", "a#b"), d("npm", "user@host/x"), d("npm", "a b"), d("npm", "%2e%2e"),
    d("cargo", "serde"),
    d("npm", "left-pad", "git"), d("npm", "lodash", "workspace"), d("npm", "tar", "url"), d("npm", "local", "path"), d("pub", "flutter", "sdk", "pubspec.yaml"), d("nuget", "Some.Lib", "property", "App.csproj"),
    d("spm", "swift-nio", "2.0.0", "Package.swift"), d("vcpkg", "fmt", "", "vcpkg.json"), d("conan", "zlib", "", "conanfile.txt"), d("cmake", "Qt6", "", "CMakeLists.txt"), d("gradlePlugin", "org.springframework.boot", "3.5.0", "build.gradle"),
    d("npm", "react", "19.2.0", long), d("npm", "react", "19.2.0", `other/${long}`),
    d("npm", "react"), d("npm", "react", "18.0.0"), d("npm", "zod", "4.0.0", "package.json", true),
    d("npm", "in-odd-folder", "1.0.0", `a${esc}[2J${bidi}/package.json`),
    d("npm", "deep-a", "1.0.0", `aa/bb/${"f".repeat(70)}/package.json`), d("npm", "mid-b", "1.0.0", "m/n/package.json"),
  ] };
  const libs = await detectLibraries(tree({}), [], [], reading);
  const text = JSON.stringify(libs);
  for (const ch of [bidi, esc, nul]) assert.ok(!text.includes(ch) && !text.includes(JSON.stringify(ch).slice(1, -1)), "no control or direction character is sent");
  const row = (name, source = "package.json") => libs.find((l) => l.name === name && l.source === source);
  // cleaned names are listed, and none of them has a link: the link is for the name that is shown
  for (const name of ["evilname", "a[31mred", "nul", "x".repeat(160), "../../etc", "ok?q=1", "a#b", "user@host/x", "a b", "%2e%2e"]) assert.equal(row(name)?.url, null, name);
  assert.ok(libs.every((l) => l.name.trim() !== "" && l.name.length <= 160), "an empty name is not a library");
  assert.equal(row("serde"), undefined, "Cargo is the Cargo scan's to report");
  // fetched from somewhere other than the registry: no link
  for (const name of ["left-pad", "lodash", "tar", "local"]) assert.equal(row(name).url, null, name);
  assert.equal(row("flutter", "pubspec.yaml").url, null);
  assert.equal(row("Some.Lib", "App.csproj").url, "https://www.nuget.org/packages/Some.Lib", "a build variable for a version is still a registry package");
  // ecosystems with no package site
  for (const [name, source] of [["swift-nio", "Package.swift"], ["fmt", "vcpkg.json"], ["zlib", "conanfile.txt"], ["Qt6", "CMakeLists.txt"], ["org.springframework.boot", "build.gradle"]]) assert.equal(row(name, source).url, null, name);
  assert.equal(row("org.springframework.boot", "build.gradle").kind, "plugin");
  // one entry per name and manifest; the first mention is kept
  const reacts = libs.filter((l) => l.name === "react");
  const shownLong = `.../${"e".repeat(40)}/package.json`;
  // a path too long to show keeps its end; two manifests that are shown alike are still two
  assert.deepEqual(reacts.map((l) => [l.version, l.source]), [["1.0.0", "package.json"], ["19.2.0", shownLong], ["19.2.0", shownLong]]);
  assert.ok(libs.every((l) => l.source.length <= 80));
  assert.equal(row("in-odd-folder", "a[2J/package.json")?.version, "1.0.0", "a folder name is cleaned like any other text the project wrote");
  // ...and it still sorts by how deep it really is, not by how it is shown
  assert.ok(libs.findIndex((l) => l.name === "zod") < libs.findIndex((l) => l.source.startsWith(".../")), "the project folder's development-only entry comes before a deeper manifest's");
  assert.deepEqual(libs.slice(-4).map((l) => [l.name, l.source]), [["mid-b", "m/n/package.json"], ["react", shownLong], ["deep-a", ".../package.json"], ["react", shownLong]],
    "sorted by how deep a manifest really is, not by how its path is shown");
});

test("libraryUrl: one fixed address per ecosystem, and only for a name shaped like a package name", () => {
  const ok = [
    ["npm", "react", "https://www.npmjs.com/package/react"], ["npm", "@types/node", "https://www.npmjs.com/package/@types/node"],
    ["pypi", "Django", "https://pypi.org/project/Django/"], ["go", "github.com/gin-gonic/gin", "https://pkg.go.dev/github.com/gin-gonic/gin"],
    ["maven", "org.slf4j:slf4j-api", "https://central.sonatype.com/artifact/org.slf4j/slf4j-api"], ["nuget", "Serilog", "https://www.nuget.org/packages/Serilog"],
    ["composer", "laravel/framework", "https://packagist.org/packages/laravel/framework"], ["gem", "rails", "https://rubygems.org/gems/rails"],
    ["pub", "http", "https://pub.dev/packages/http"],
  ];
  for (const [eco, name, url] of ok) assert.equal(libraryUrl(eco, name), url, `${eco} ${name}`);
  for (const eco of ["spm", "vcpkg", "conan", "cmake", "gradlePlugin", "cargo", "nope", "constructor", "__proto__", "toString", "", null, undefined, 7, {}]) assert.equal(libraryUrl(eco, "react"), null, String(eco));
  const bad = [
    ["npm", ""], ["npm", "x".repeat(201)], ["npm", "a!b"], ["npm", "@scope/pkg/extra"], ["npm", "a/b"], ["npm", "../x"], ["npm", ".."], ["npm", "a?b=1"], ["npm", "a#b"], ["npm", "a b"],
    ["npm", "%2e%2e"], ["npm", "user@host"], ["npm", "@/x"], ["npm", "a\\b"], ["npm", 7], ["npm", null], ["npm", ["react"]],
    ["pypi", "a/b"], ["pypi", "-x"], ["go", "github.com/../x"], ["go", "a/./b"], ["go", "/abs"], ["go", "a//b"], ["go", "a/b/"], ["go", "host:8080/x"],
    ["maven", "group"], ["maven", "g:a:1.0"], ["maven", "g/x:a"], ["nuget", "a/b"], ["composer", "vendor"], ["composer", "v/n/x"], ["gem", "a/b"], ["pub", "my-pkg"], ["pub", "a.b"],
  ];
  for (const [eco, name] of bad) assert.equal(libraryUrl(eco, name), null, `${eco} ${JSON.stringify(name)}`);
});

test("cleanUrl: https only, no user part, nothing after the path, and not longer than the server keeps", () => {
  assert.equal(cleanUrl("https://example.test/a/b"), "https://example.test/a/b");
  assert.equal(cleanUrl("https://example.test"), "https://example.test/");
  assert.equal(cleanUrl("https://example.test/a?token=1#frag"), "https://example.test/a", "a query can carry a token");
  for (const v of ["http://example.test/a", "javascript:alert(1)", "data:text/html,x", "file:///etc/hosts", "ftp://example.test/x", "//example.test/x", "example.test/x", "",
    "https://user@example.test/a", "https://user:pw@example.test/a", "https://:pw@example.test/a", `https://example.test/${"a".repeat(300)}`, null, undefined, 7, {}, ["https://example.test/"]]) {
    assert.equal(cleanUrl(v), null, String(v).slice(0, 40));
  }
  assert.equal(cleanUrl(`https://example.test/${"a".repeat(276)}`)?.length, 297);
  assert.equal(cleanUrl(`https://example.test/${"a".repeat(279)}`)?.length, 300);
  assert.equal(cleanUrl(`https://example.test/${"a".repeat(280)}`), null);
  assert.equal(cleanUrl(`https://example.test/a?${"q".repeat(300)}`), null, "too long as it was given");
  assert.equal(cleanUrl(`https://example.test/${"é".repeat(100)}`), null, "too long once the parser has written it out");
});

test("detectStacks hands on every declared dependency once per manifest, the project folder's first, and stops at its cap", async () => {
  const many = (prefix, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}-${String(i).padStart(3, "0")}`, "1.0.0"]));
  const files = { "package.json": pkg({ "root-only": "^2.1.0" }, { "dev-only": "~3.0.0" }) };
  const subs = Array.from({ length: 16 }, (_, i) => `p${String(i).padStart(2, "0")}/package.json`);
  for (const rel of subs) files[rel] = pkg(many(rel.slice(0, 3), 400));
  const r = await stacks.detectStacks(tree(files), { manifests: [...subs, "package.json"] });     // the project folder's manifest handed in last
  assert.deepEqual(r.declared.slice(0, 2), [
    { ecosystem: "npm", name: "root-only", version: "2.1.0", dev: false, source: "package.json" },
    { ecosystem: "npm", name: "dev-only", version: "3.0.0", dev: true, source: "package.json" },
  ]);
  assert.equal(r.declared.length, 6000, "16 manifests of 400 are 6,400: the list stops at 6,000");
  assert.equal(r.declared[2].source, "p00/package.json");
  assert.ok(r.declared.every((d) => typeof d.version === "string" && typeof d.dev === "boolean"));
  // the same package in two manifests is two entries, each with its own version
  const two = await stacks.detectStacks(tree({ "package.json": pkg({ react: "19.2.0" }), "old/package.json": pkg({ react: "17.0.2" }) }), { manifests: ["old/package.json"] });
  assert.deepEqual(two.declared.map((d) => [d.name, d.version, d.source]), [["react", "19.2.0", "package.json"], ["react", "17.0.2", "old/package.json"]]);
});

test("build.mjs reads the manifests once and hands the reading to both lists", () => {
  const source = readFileSync(path.join(PACKAGE_ROOT, "lib", "index", "build.mjs"), "utf8");
  assert.equal(source.match(/readStacks\(/g)?.length, 1);
  assert.match(source, /walkProject\(rootAbs, \{ skipDirs, from, isApart, wantManifest: manifestWanted\(\), maxFiles, maxParseFiles \}\)/);
  assert.match(source, /detectTech\(rootAbs, rust\?\.tech \?\? \[\], manifests, stacks\)/);
  assert.match(source, /detectLibraries\(rootAbs, rust\?\.libraries \?\? \[\], manifests, stacks\)/);
  const tech = readFileSync(path.join(PACKAGE_ROOT, "lib", "index", "tech.mjs"), "utf8");
  assert.doesNotMatch(tech, /readFile|readOwnFile|package\.json/, "tech.mjs reads no manifest itself");
});
