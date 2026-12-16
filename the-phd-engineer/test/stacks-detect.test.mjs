/**
 * Which stack is a project built on (`lib/stacks.mjs`), against trees built in a temp dir.
 *
 * Every precedence example the design pins (stacks.md §3.2), the rules that keep the answer quiet
 * (`requires`, `ownsDirs`), the cautions, and the limits: nothing outside the project is read, no
 * link is followed out, nothing over 512 KB is opened, and no name from the project reaches the
 * output with a control character in it.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { IGNORE } from "../lib/index/walk.mjs";
import { detectStacks, frameworkOf, MANIFEST_DEPTH, MAX_STACK_MANIFESTS, SCAN_DEPTH, skillPaths } from "../lib/stacks.mjs";
import { loadRegistry } from "../lib/stacksRegistry.mjs";
import { cleanup, makeRepo, PACKAGE_ROOT, sandbox, tempDir, writeTree } from "./helpers/fixtures.mjs";
import { cargo, gradle, pkg, pubspec, requirements, tree, TREES } from "./helpers/stackTrees.mjs";

after(cleanup);

const ids = (r) => r.stacks.map((s) => s.id);
const stack = (r, id) => r.stacks.find((s) => s.id === id);
const detect = (files, opts) => detectStacks(tree(files), opts);

/* ---------- the design's precedence examples ---------- */

test("Laravel with a package.json is Laravel; Django with a package.json is Django", async () => {
  const laravel = await detect(TREES.laravelWithNode);
  assert.equal(laravel.framework, "laravel");
  assert.equal(ids(laravel)[0], "laravel", "the framework is reported first");
  assert.ok(laravel.skills.indexOf("php-laravel") === 0);
  assert.deepEqual(stack(laravel, "laravel").evidence, ["artisan", "composer.json: laravel/framework 12.0"]);

  const django = await detect(TREES.djangoWithNode);
  assert.equal(django.framework, "django");
  assert.ok(ids(django).includes("postgres"), "a database client in requirements.txt adds its row");
  assert.ok(django.skills.includes("postgresql"));
  /* requirements/base.txt speaks for the folder ABOVE requirements/ */
  const split = await detect({ "requirements/base.txt": requirements("Django==5.2.1"), "README.md": "# fixture\n" });
  assert.deepEqual([split.framework, stack(split, "django").where], ["django", ["."]]);
});

test("Next.js with Tailwind is Next.js, and Tailwind adds its skills", async () => {
  const r = await detect(TREES.nextTailwind);
  assert.equal(r.framework, "nextjs");
  assert.equal(frameworkOf(r), "nextjs");
  for (const s of ["nextjs", "react", "typescript", "ui-ux-pro-max", "tailwindcss", "css"]) assert.ok(r.skills.includes(s), s);
  assert.equal(new Set(r.skills).size, r.skills.length, "no skill is listed twice");
  assert.deepEqual(r.tech.slice(0, 2).map((t) => t.name), ["Next.js", "React"]);
  assert.deepEqual(r.deps.get("npm:next"), { version: "16.5.2", source: "package.json", dev: false });
  assert.equal(r.deps.get("npm:tailwindcss").dev, true);
  assert.deepEqual(r.unsupported, []);
});

test("Electron with React is Electron; Expo is React Native; Python beside Next.js is Next.js", async () => {
  assert.equal((await detect(TREES.electronReact)).framework, "electron");
  assert.equal((await detect(TREES.expo)).framework, "react-native");
  const both = await detect(TREES.pythonAndNext);
  assert.equal(both.framework, "nextjs");
  assert.ok(ids(both).includes("python") && both.skills.includes("python"), "the lower-ranked stack is still reported");
});

test("a Tauri app is React at the root, with Rust added from src-tauri", async () => {
  const r = await detect(TREES.tauri);
  assert.equal(r.framework, "react");
  assert.deepEqual(stack(r, "rust").where, ["src-tauri"]);
  assert.deepEqual(stack(r, "tauri").where, [".", "src-tauri"]);
  assert.ok(r.skills.indexOf("react") < r.skills.indexOf("rust"), "the root's skills come before a sub-folder's");
  assert.ok(r.deps.has("cargo:tauri"));
});

test("a monorepo with nothing at the root is 'other', and both sub-projects are found", async () => {
  const r = await detect(TREES.monorepo);
  assert.equal(r.framework, "other");
  assert.deepEqual(stack(r, "nextjs").where, ["frontend"]);
  assert.deepEqual(stack(r, "django").where, ["backend"]);
  assert.ok(r.skills.includes("nextjs") && r.skills.includes("django"));
});

test("the root is reported before a sub-folder, and only a framework row can be 'Built on'", async () => {
  const r = await detect({
    "package.json": pkg({ next: "16.5.2", react: "19.2.0" }), "tsconfig.json": "{}\n",
    "api/artisan": "#!/usr/bin/env php\n", "zzz/package.json": pkg({ next: "14.0.0" }),
  });
  assert.deepEqual(ids(r), ["nextjs", "react", "nodejs", "typescript", "laravel"], "Laravel is the registry's second row, but it is in a sub-folder");
  assert.deepEqual(stack(r, "nextjs").where, [".", "zzz"]);
  assert.equal(r.deps.get("npm:next").source, "package.json", "the project folder's own manifest says which version the project is on");
  assert.equal(r.cautions.length, 1, "the old copy in zzz/ still gets its caution");
  assert.match(r.cautions[0], /declared in zzz\/package\.json/);

  const tsOnly = await detect({ "tsconfig.json": "{}\n" });
  assert.deepEqual([tsOnly.framework, ids(tsOnly)], ["other", ["typescript"]], "TypeScript is a stack, never a framework");
});

/* ---------- requires, ownsDirs, markers ---------- */

test("Flutter needs the flutter SDK dependency: a pure Dart package is not Flutter", async () => {
  const r = await detect(TREES.pureDart);
  assert.deepEqual(ids(r), []);
  assert.equal(r.framework, "other");
  assert.equal(r.scanned.read, 1, "pubspec.yaml was read; it just does not name flutter");
});

test("a Flutter app keeps its platform folders: no C++, no Kotlin, no Swift, no plain web", async () => {
  const r = await detect(TREES.flutter);
  assert.deepEqual(ids(r), ["flutter"]);
  assert.deepEqual(r.skills, ["flutter-dart", "ui-ux-pro-max"]);
  assert.ok(stack(r, "flutter").evidence.some((e) => e.startsWith("android/ is this Flutter app's own")), "what was set aside is still shown as evidence");
  assert.ok(r.deps.has("gradlePlugin:com.android.application"), "the platform folder's own dependencies are still listed");

  /* the same platform folders WITHOUT Flutter are projects of their own */
  const { "pubspec.yaml": _gone, ...rest } = TREES.flutter;
  const bare = await detect(rest);
  for (const id of ["kotlin", "cpp", "swift", "vanilla"]) assert.ok(ids(bare).includes(id), `${id} without Flutter`);
});

test("a bare React Native app with ios/App.xcodeproj is React Native, not Swift or Kotlin", async () => {
  const r = await detect(TREES.bareReactNative);
  assert.equal(r.framework, "react-native");
  assert.ok(!ids(r).includes("swift") && !ids(r).includes("kotlin") && !ids(r).includes("java"));
  assert.ok(!r.skills.includes("swift-ios") && !r.skills.includes("kotlin-android"));
});

test("AndroidManifest.xml four folders down, with no host framework, is Kotlin / Android", async () => {
  const r = await detect(TREES.androidOnly);
  assert.equal(r.framework, "kotlin");
  assert.deepEqual(stack(r, "kotlin").where, ["."]);
  assert.deepEqual(stack(r, "kotlin").evidence, ["android/app/src/main/AndroidManifest.xml"]);
  /* one folder deeper than the row allows is not a marker */
  const deeper = await detect({ "a/b/c/d/e/AndroidManifest.xml": "<manifest/>\n" });
  assert.deepEqual(ids(deeper), []);
  /* how deep is the ROW's own number (`filesDepth`), not a constant in the code */
  const shallow = structuredClone(loadRegistry());
  shallow.stacks.find((row) => row.id === "kotlin").detect.filesDepth = 1;
  assert.deepEqual(ids(await detectStacks(tree(TREES.androidOnly), { registry: shallow, manifests: Object.keys(TREES.androidOnly) })), []);
  assert.deepEqual(ids(await detectStacks(tree(TREES.androidOnly), { manifests: Object.keys(TREES.androidOnly) })), ["kotlin"], "the same list with the real row");
  assert.deepEqual(ids(await detectStacks(tree({ "app/AndroidManifest.xml": "<manifest/>\n" }), { registry: shallow })), ["kotlin"]);
});

test("an .xcodeproj FOLDER is a marker, and so is a marker with a folder in it (bin/rails)", async () => {
  assert.equal((await detect(TREES.xcode)).framework, "swift");
  const rails = await detect({ "bin/rails": "#!/usr/bin/env ruby\n", "Gemfile": `source "https://rubygems.org"\ngem "rails", "~> 8.1"\n` });
  assert.equal(rails.framework, "rails");
  assert.deepEqual(stack(rails, "rails").evidence, ["bin/rails", "Gemfile: rails 8.1"]);
});

test("every row that names a marker file is detected from that file alone", async () => {
  const reg = loadRegistry();
  let checked = 0;
  for (const row of reg.stacks) {
    if (row.detect.files.length === 0 || row.detect.requires) continue;
    for (const marker of row.detect.files) {
      const rel = marker.replace("*.", "Fixture.");
      const r = await detect(rel.endsWith(".xcodeproj") || rel.endsWith(".xcworkspace") ? { [`${rel}/`]: "" } : { [rel]: "" });
      assert.ok(ids(r).includes(row.id), `${row.id} from ${marker}`);
      checked++;
    }
  }
  assert.ok(checked >= 50, `${checked} markers checked`);
});

test("a stack with no skill yet is reported with the nearest skills, not silently dropped", async () => {
  const r = await detect(TREES.astro);
  assert.equal(r.framework, "astro");
  assert.deepEqual(r.unsupported, [{ id: "astro", label: "Astro", nearest: ["html", "css", "javascript", "typescript", "ui-ux-pro-max"] }]);
  assert.ok(!r.skills.includes("html"), "a nearest skill is offered, not applied");
});

test("a Gradle plugin named through the version catalog is resolved", async () => {
  const r = await detect({
    "settings.gradle.kts": `rootProject.name = "fixture"\n`,
    "gradle/libs.versions.toml": `[versions]\nagp = "8.13.0"\n\n[plugins]\nandroid-application = { id = "com.android.application", version.ref = "agp" }\n`,
    "app/build.gradle.kts": "plugins {\n    alias(libs.plugins.android.application)\n}\n",
  });
  assert.deepEqual(stack(r, "kotlin").where, ["app"]);
  assert.deepEqual(stack(r, "kotlin").evidence, ["app/build.gradle.kts: com.android.application 8.13.0"]);
});

test("a new registry row is detected with no code change", async () => {
  const reg = structuredClone(loadRegistry());
  reg.stacks.push({
    id: "bun", label: "Bun", group: "Other", framework: true, rank: 99, tags: [], tech: { name: "Bun", kind: "tool", url: "https://bun.example" },
    detect: { files: ["bunfig.toml"], filesDepth: 0, deps: { npm: ["bun-types"] }, requires: null, special: null },
    aliases: [], skills: ["nodejs"], nearest: [], skillsIf: [], sop: [], floors: [], ownsDirs: [],
  });
  const root = tree({ "bunfig.toml": "", "package.json": pkg({ next: "16.5.2" }) });
  const withRow = await detectStacks(root, { registry: reg });
  assert.equal(withRow.framework, "bun");
  assert.equal(ids(withRow)[0], "bun", "the framework is first even when its row is the registry's last");
  assert.equal((await detectStacks(root)).framework, "nextjs");
  assert.equal((await detectStacks(tree({ "package.json": pkg({}, { "bun-types": "1.3.0" }) }), { registry: reg })).framework, "bun");
});

/* ---------- Frappe (injected, so project.mjs can pass its own check) ---------- */

test("the Frappe check is injected; an app list adds the ERPNext skill; a failing check is not Frappe", async () => {
  const root = tree({ "Procfile": "web: bench serve\n", "sites/apps.txt": "frappe\n" });
  const seen = [];
  const bench = await detectStacks(root, { special: { frappe: async (dir) => { seen.push(dir); return true; } } });
  assert.equal(bench.framework, "frappe");
  assert.deepEqual(seen, [root]);
  assert.ok(bench.skills.includes("frappe-framework") && !bench.skills.includes("erpnext-customisation"));
  const erp = await detectStacks(root, { special: { frappe: async () => true }, apps: ["frappe", "erpnext"] });
  assert.ok(erp.skills.includes("erpnext-customisation"));
  assert.equal((await detectStacks(root, { special: { frappe: async () => { throw new Error("no bench"); } } })).framework, "other");
  assert.equal((await detectStacks(root, { special: { frappe: async () => "yes" } })).framework, "other", "only `true` counts");
  assert.equal((await detectStacks(root)).framework, "other");
});

/* ---------- cautions ---------- */

test("an advisory floor: old majors and unpatched minors get a caution, patched lines do not", async () => {
  const nextAt = async (range) => (await detect({ "package.json": pkg({ next: range, react: "19.2.0" }) })).cautions;
  const [v14] = await nextAt("^14.2.0");
  assert.match(v14, /^Next\.js 14\.2\.0 is declared in package\.json\. That is older than 15\.5\.31\./);
  const [v16] = await nextAt("^16.2.0");
  assert.match(v16, /^Next\.js 16\.2\.0 is declared in package\.json\. That is older than 16\.5\.2\./);
  assert.match(v16, /Move to 16\.5\.2 or later\. \(Checked \d{4}-\d{2}-\d{2}\.\)$/);
  assert.equal((await nextAt("15.4.0")).length, 1);
  assert.equal((await nextAt("16.5.1")).length, 1, "one patch below the floor");
  assert.equal((await nextAt("15.5.29")).length, 1, "the release before the patched 15.x one");
  for (const fine of ["^16.5.2", "16.5.2", "15.5.31", "^17.0.0"]) assert.deepEqual(await nextAt(fine), [], fine);
  /* a location is not a version: nothing to compare, so nothing is claimed */
  for (const kind of ["workspace:*", "github:vercel/next.js", "file:../next", "latest"]) assert.deepEqual(await nextAt(kind), [], kind);
});

test("an Anthropic SDK in a client app gets the key caution; beside a server framework it does not", async () => {
  const expo = await detect({ ...TREES.expo, "package.json": pkg({ expo: "~54.0.0", react: "19.1.0", "react-native": "0.81.4", "@anthropic-ai/sdk": "^0.70.0" }) });
  assert.equal(expo.cautions.length, 1);
  assert.match(expo.cautions[0], /^An Anthropic SDK is a dependency of a client app \(React Native\)\. Its API key must never ship/);
  assert.ok(expo.skills.includes("llm-api-integration") && expo.skills.includes("claude-api"));

  /* Next.js depends on react too, and the React row is tagged client-app — but the app is built on Next.js */
  const next = await detect({ "package.json": pkg({ next: "16.5.2", react: "19.2.0", "@anthropic-ai/sdk": "^0.70.0" }) });
  assert.deepEqual(next.cautions, []);

  /* the SDK in a server folder and a client app in another folder are two different programs */
  const apart = await detect({ "server/package.json": pkg({ express: "^5.1.0", "@anthropic-ai/sdk": "^0.70.0" }), "mobile/package.json": pkg({ expo: "~54.0.0", "react-native": "0.81.4" }), "mobile/app.json": "{}\n" });
  assert.deepEqual(apart.cautions, []);
  const together = await detect({ "mobile/package.json": pkg({ expo: "~54.0.0", "react-native": "0.81.4", "@anthropic-ai/sdk": "^0.70.0" }), "mobile/app.json": "{}\n" });
  assert.equal(together.cautions.length, 1);
});

/* ---------- limits: what is never read, never followed, never printed ---------- */

test("ignored folders are not walked, by the scan or from a handed-in list", async () => {
  for (const name of ["node_modules", "Pods", ".dart_tool", "DerivedData", ".build", "obj", "cmake-build-debug"]) assert.ok(IGNORE.has(name), name);
  const files = {
    "node_modules/next/package.json": pkg({ next: "16.5.2" }), "Pods/Alamofire/Package.swift": "// swift-tools-version:6.0\n",
    ".dart_tool/flutter_build/pubspec.yaml": pubspec({ flutter: true }), "target/debug/Cargo.toml": cargo({ tauri: "2" }), "obj/project.csproj": "<Project/>\n",
  };
  const scanned = await detect(files);
  assert.deepEqual([ids(scanned), scanned.framework, scanned.scanned.files], [[], "other", 0]);
  const handed = await detectStacks(tree(files), { manifests: Object.keys(files) });
  assert.deepEqual([ids(handed), handed.scanned.files], [[], 0]);
});

test("a handed-in path that climbs out, is absolute or is too deep is dropped before anything is read", async () => {
  const outside = tempDir("phd-outside-");
  writeTree(outside, { "package.json": pkg({ next: "14.0.0" }) });
  const root = tree({ "README.md": "# fixture\n", "a/b/c/d/package.json": pkg({ vue: "^3.5.0" }), "a/b/c/d/e/package.json": pkg({ next: "16.5.2" }) });
  const reads = [];
  const read = (abs) => { reads.push(abs); return readFileSync(abs, "utf8"); };
  const r = await detectStacks(root, {
    read,
    manifests: [`../${path.basename(outside)}/package.json`, path.join(outside, "package.json"), "a/../../x/package.json", "./package.json", "a//package.json", "", 7, null,
      "a/b/c/d/package.json", "a/b/c/d/e/package.json", "x".repeat(500) + "/package.json"],
  });
  assert.deepEqual(reads, [path.join(root, "a", "b", "c", "d", "package.json")]);
  assert.equal(MANIFEST_DEPTH, 4);
  assert.deepEqual(stack(r, "vue").where, ["a/b/c/d"]);
  assert.ok(!ids(r).includes("nextjs"));
});

test("the scan this module does for itself stops two folders down", async () => {
  assert.equal(SCAN_DEPTH, 2);
  const r = await detect({ "a/b/package.json": pkg({ vue: "^3.5.0" }), "a/b/c/package.json": pkg({ next: "16.5.2" }) });
  assert.deepEqual(ids(r).filter((id) => id === "vue" || id === "nextjs"), ["vue"]);
});

test("a manifest over 512 KB and a folder with a manifest's name are skipped without being opened", async () => {
  const root = tree({ "pom.xml": "<project>" + " ".repeat(600 * 1024) + "</project>", "package.json/": "", "requirements.txt": requirements("django==5.2") });
  const reads = [];
  const r = await detectStacks(root, { read: (abs) => { reads.push(path.basename(abs)); return readFileSync(abs, "utf8"); } });
  assert.deepEqual(reads, ["requirements.txt"]);
  assert.equal(r.scanned.skipped, 1, "pom.xml");
  assert.equal(r.framework, "django");
  assert.ok(ids(r).includes("java"), "its NAME is still a marker; only its text is not read");
  /* the same when the index walk hands the paths in: the folder is not opened as a file */
  reads.length = 0;
  const handed = await detectStacks(root, { manifests: ["package.json", "pom.xml", "requirements.txt"], read: (abs) => { reads.push(path.basename(abs)); return readFileSync(abs, "utf8"); } });
  assert.deepEqual(reads, ["requirements.txt"]);
  assert.equal(handed.scanned.skipped, 2, "pom.xml and the folder");
});

test("a manifest that is a link is read only when it points at a file the repository tracks", async () => {
  const outside = tempDir("phd-outside-");
  writeTree(outside, { "package.json": pkg({ next: "14.0.0" }) });
  /* a link out of the project */
  const out = tree({ "README.md": "# fixture\n" });
  symlinkSync(path.join(outside, "package.json"), path.join(out, "package.json"));
  const a = await detectStacks(out);
  assert.equal(a.deps.size, 0);
  assert.deepEqual([a.framework, a.cautions, a.scanned.read], ["nodejs", [], 0], "the name is a marker; the text behind the link was not read");
  /* a link to a file inside the project that git does not track */
  const untracked = tree({ "private/real.json": pkg({ next: "14.0.0" }) });
  symlinkSync(path.join(untracked, "private", "real.json"), path.join(untracked, "package.json"));
  assert.equal((await detectStacks(untracked)).deps.size, 0);
  /* a link to a tracked file is the project's own text */
  const box = sandbox();
  const repo = makeRepo(path.join(box.root, "repo"), box.env, { "config/real.json": pkg({ next: "16.5.2" }) });
  symlinkSync(path.join("config", "real.json"), path.join(repo, "package.json"));
  const c = await detectStacks(repo);
  assert.equal(c.framework, "nextjs");
  /* a linked FOLDER is never entered */
  const linked = tree({ "README.md": "# fixture\n" });
  symlinkSync(outside, path.join(linked, "web"));
  assert.deepEqual(ids(await detectStacks(linked)), []);
});

test("at most MAX_STACK_MANIFESTS files are looked at, the project folder's own first", async () => {
  assert.equal(MAX_STACK_MANIFESTS, 400);
  const files = { "package.json": pkg({ next: "16.5.2" }) };
  for (let i = 0; i < 450; i++) files[`p${String(i).padStart(3, "0")}/package.json`] = pkg({ vue: "3.5.0" });
  const root = tree(files);
  const scanned = await detectStacks(root);
  assert.equal(scanned.scanned.files, 400);
  assert.equal(scanned.framework, "nextjs");
  const handed = await detectStacks(root, { manifests: Object.keys(files).reverse() });
  assert.equal(handed.scanned.files, 400);
  assert.equal(handed.framework, "nextjs", "the root manifest is kept whatever order the list came in");
  assert.ok(stack(handed, "vue").where.length <= 12);
});

test("a hostile file name reaches the output without its control characters", async () => {
  const esc = String.fromCodePoint(27), bell = String.fromCodePoint(7);
  const root = tree({ "README.md": "# fixture\n" });
  mkdirSync(path.join(root, `App${esc}[31m${bell}.xcodeproj`));
  mkdirSync(path.join(root, `sub${esc}[2J`));
  writeFileSync(path.join(root, `sub${esc}[2J`, "package.json"), pkg({ vue: "3.5.0", [`evil${esc}[31m`]: "1.0.0" }));
  const r = await detectStacks(root);
  assert.equal(r.framework, "swift");
  const text = JSON.stringify([r.stacks, r.cautions, [...r.deps.keys()]]);
  assert.ok(!text.includes("\\u001b") && !text.includes("\\u0007"), text);
  assert.deepEqual(stack(r, "swift").evidence, ["App[31m.xcodeproj"]);
  assert.deepEqual(stack(r, "vue").where, ["sub[2J"]);
  assert.ok(![...r.deps.keys()].some((k) => k.includes("evil")), "a package name with a control character is dropped by the reader");
});

test("nothing there, a file instead of a folder, an unreadable root: an empty answer, never a throw", async () => {
  const empty = await detect({});
  assert.deepEqual([empty.framework, empty.stacks, empty.skills, empty.cautions, empty.deps.size], ["other", [], [], [], 0]);
  const file = path.join(tree({ "x.txt": "" }), "x.txt");
  assert.equal((await detectStacks(file)).framework, "other");
  assert.equal((await detectStacks(path.join(tempDir(), "missing"))).framework, "other");
  assert.equal((await detectStacks(tree({ "index.html": "<!doctype html>\n" }))).framework, "vanilla");
  assert.equal(frameworkOf(null), "other");
  assert.equal(frameworkOf({ framework: "" }), "other");
});

/* ---------- where a skill's file is ---------- */

test("skillPaths: the package's own files, a design skill where setup installs it, null for the rest", () => {
  const box = sandbox();
  const here = skillPaths(["react", "ui-ux-pro-max", "claude-api", "nextjs-not-a-skill", "__proto__", "constructor", 7], PACKAGE_ROOT, { env: box.env });
  assert.equal(here.get("react"), path.join(PACKAGE_ROOT, "programming", "react", "SKILL.md"));
  assert.equal(here.get("ui-ux-pro-max"), path.join(PACKAGE_ROOT, "design", "ui-ux-pro-max", "SKILL.md"), "not installed yet: the bundled copy");
  assert.equal(here.get("claude-api"), null, "built into Claude Code: no file");
  assert.equal(here.get("nextjs-not-a-skill"), null);
  assert.equal(here.get("__proto__"), null);
  assert.equal(here.get("constructor"), null, "a name every object inherits is not a skill");
  assert.equal(here.size, 6);

  writeTree(box.claudeDir, { "skills/ui-ux-pro-max/SKILL.md": "---\nname: ui-ux-pro-max\n---\n" });
  assert.equal(skillPaths(["ui-ux-pro-max"], PACKAGE_ROOT, { env: box.env }).get("ui-ux-pro-max"), path.join(box.claudeDir, "skills", "ui-ux-pro-max", "SKILL.md"));

  /* a stack guide that is not written yet has no path; once its folder exists it does */
  const pkgRoot = tree({ "stacks/go/SKILL.md": "---\nname: go\n---\n", "stacks/rust/": "" });
  const later = skillPaths(["go", "rust"], pkgRoot, { env: box.env });
  assert.equal(later.get("go"), path.join(pkgRoot, "stacks", "go", "SKILL.md"));
  assert.equal(later.get("rust"), null);
});
