/**
 * `skills.manifest.json` and its reader (`lib/skillsManifest.mjs`): which skill folders the package
 * owns, which ones setup installs as skills of their own, and that the package ships what it reads.
 *
 * >>> WHY each rule is broken once: the manifest's values become paths that are copied from,
 * written to and (by the sync) deleted. A rule nobody has seen fail is a rule nobody has checked.
 * Fixtures are written here, at test time, into temp folders; nothing under the real package or
 * the real `~/.claude` is changed.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { installBundledSkills } from "../lib/install.mjs";
import { Fail } from "../lib/log.mjs";
import {
  AUTHORED_MARK, familyOf, isAuthoredInMirrored, isOwnedDir, isTransferred, loadManifest, MANIFEST_FILE,
  manifestProblems, skillFolders, topLevelEntries, topLevelNames, transferTaken, validateManifest,
} from "../lib/skillsManifest.mjs";
import { DEFAULT_OWNED_FAMILIES, loadRegistry, MIRRORED_FAMILIES } from "../lib/stacksRegistry.mjs";
import { cleanup, PACKAGE_ROOT, sandbox, tempDir, writeTree } from "./helpers/fixtures.mjs";

after(cleanup);

const REAL = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, MANIFEST_FILE), "utf8"));
const clone = (v) => JSON.parse(JSON.stringify(v));

/** A manifest that passes every rule, small enough to read in one look. */
const good = () => ({
  version: 1,
  ownedFamilies: [
    { id: "design", dir: "design", router: "references/design-skills.md", source: "vendor", by: "scripts/vendor-design-skills.mjs" },
    { id: "stacks", dir: "stacks", router: "references/stack-skills.md", source: "repo", title: "Stack guides" },
  ],
  authoredInMirrored: [{ family: "programming", name: "house-style" }],
  transferred: [{ name: "nextjs", from: "programming", to: "stacks", on: "2026-12-16", why: "Written here now." }],
  installTopLevel: [{ family: "design", name: "brand" }, { family: "stacks", name: "go" }],
  installOnRequest: ["stacks"],
});
/** A package root holding `manifest` and `files`. */
function root(manifest, files = {}) {
  const dir = tempDir("phd-manifest-");
  writeTree(dir, { [MANIFEST_FILE]: typeof manifest === "string" ? manifest : JSON.stringify(manifest), ...files });
  return dir;
}

// ---------------------------------------------------------------- the real manifest

test("the real manifest validates and agrees with the folders", () => {
  assert.deepEqual(validateManifest(REAL), { ok: true, errors: [] });
  const m = loadManifest(PACKAGE_ROOT);
  assert.deepEqual(manifestProblems(PACKAGE_ROOT, m), []);
  assert.equal(loadManifest(PACKAGE_ROOT), m, "read once per root");
  assert.ok(Object.isFrozen(m) && Object.isFrozen(m.ownedFamilies) && Object.isFrozen(m.ownedFamilies[0]) && Object.isFrozen(m.installTopLevel));
  assert.throws(() => { m.ownedFamilies.push({}); }, TypeError);
});

test("the real manifest owns every family the stack table sends a skill to", () => {
  const m = loadManifest(PACKAGE_ROOT);
  const ownedIds = m.ownedFamilies.map((f) => f.id);
  // the registry's own fallback list (used when a root has no manifest) must name the same families
  assert.deepEqual([...ownedIds].sort(), [...DEFAULT_OWNED_FAMILIES].sort());
  const families = new Set(Object.values(loadRegistry().skills).map((s) => s.family));
  for (const fam of families) assert.ok(fam === "builtin" || MIRRORED_FAMILIES.includes(fam) || ownedIds.includes(fam), `family ${fam} is neither mirrored nor owned`);
  // every skill a transfer names is one the stack table places in the family it moves to
  for (const t of m.transferred) assert.equal(loadRegistry().skills[t.name]?.family, t.to, `${t.name} → ${t.to}`);
});

test("the real manifest installs exactly the design skills that exist, and the old constant's order", () => {
  const m = loadManifest(PACKAGE_ROOT);
  assert.deepEqual(topLevelNames(m, ["design"]), ["ui-ux-pro-max", "design-system", "ui-styling", "design", "brand", "banner-design", "slides"]);
  assert.deepEqual(topLevelNames(m), topLevelNames(m, ["design"]), "nothing outside design is installed top-level yet");
  assert.deepEqual(skillFolders(PACKAGE_ROOT, "design").filter((s) => s.skillMd).map((s) => s.name), [...topLevelNames(m, ["design"])].sort());
  assert.deepEqual(m.installOnRequest, ["stacks", "frappe"]);
});

test("the package ships every file its code reads at run time", () => {
  const pkg = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
  const covered = (rel) => pkg.files.some((f) => (f.endsWith("/") ? rel.startsWith(f) : rel === f));
  const m = loadManifest(PACKAGE_ROOT);
  const needed = [
    MANIFEST_FILE, "stacks/registry.json", "SKILL.md", "bin/cli.mjs", "lib/skillsManifest.mjs", "lib/stacksRegistry.mjs",
    "hooks/hooks.json", "mcp/server.mjs", "scripts/sync-skills.mjs",
    ...m.ownedFamilies.flatMap((f) => [`${f.dir}/x/SKILL.md`, f.router, ...(f.by ? [f.by] : [])]),
    ...MIRRORED_FAMILIES.map((f) => `${f}/x/SKILL.md`),
  ];
  for (const rel of needed) assert.ok(covered(rel), `package.json "files" does not ship ${rel}`);
  // and the ones that are plain files exist, so the list above cannot quietly name nothing
  for (const rel of [MANIFEST_FILE, "stacks/registry.json", "SKILL.md", "bin/cli.mjs", "scripts/sync-skills.mjs"]) assert.ok(existsSync(path.join(PACKAGE_ROOT, rel)), rel);
  assert.ok(!covered("test/skills-manifest.test.mjs") && !covered("node_modules/x"), "tests and node_modules are not shipped");
});

// ---------------------------------------------------------------- every rule, broken once

const BROKEN = [
  ["not an object", () => [], "must be a JSON object"],
  ["null", () => null, "must be a JSON object"],
  ["unknown key", (m) => { m.extra = 1; }, "unknown key \"extra\""],
  ["version 2", (m) => { m.version = 2; }, "version: must be 1"],
  ["version as text", (m) => { m.version = "1"; }, "version: must be 1"],
  ["no ownedFamilies", (m) => { delete m.ownedFamilies; }, "ownedFamilies: must be a list"],
  ["ownedFamilies empty", (m) => { m.ownedFamilies = []; }, "ownedFamilies: names no family"],
  ["too many families", (m) => { m.ownedFamilies = Array.from({ length: 21 }, (_, i) => ({ id: `fam${i}`, dir: `fam${i}`, router: `references/fam${i}.md`, source: "repo" })); }, "has 21 entries"],
  ["family not an object", (m) => { m.ownedFamilies[1] = "stacks"; }, "ownedFamilies[1]: must be an object"],
  ["family unknown key", (m) => { m.ownedFamilies[1].path = "x"; }, "unknown key \"path\""],
  ["id with a slash", (m) => { m.ownedFamilies[1].id = "a/b"; }, "id must be"],
  ["id uppercase", (m) => { m.ownedFamilies[1].id = "Stacks"; }, "id must be"],
  ["id builtin", (m) => { m.ownedFamilies[1].id = "builtin"; }, "never an owned family"],
  ["id is a mirrored family", (m) => { m.ownedFamilies[1].id = "devops"; }, "never an owned family"],
  ["id twice", (m) => { m.ownedFamilies[1].id = "design"; }, "listed twice"],
  ["dir climbs out", (m) => { m.ownedFamilies[1].dir = "../stacks"; }, "dir must be one folder name"],
  ["dir nested", (m) => { m.ownedFamilies[1].dir = "a/b"; }, "dir must be one folder name"],
  ["dir absolute", (m) => { m.ownedFamilies[1].dir = "/etc"; }, "dir must be one folder name"],
  ["dir is the code", (m) => { m.ownedFamilies[1].dir = "lib"; }, "folder of the package itself"],
  ["dir is scripts", (m) => { m.ownedFamilies[1].dir = "scripts"; }, "folder of the package itself"],
  ["dir is node_modules", (m) => { m.ownedFamilies[1].dir = "node_modules"; }, "dir must be one folder name"],
  ["dir is a mirrored family's", (m) => { m.ownedFamilies[1].dir = "programming"; }, "or a mirrored family"],
  ["dir twice", (m) => { m.ownedFamilies[1].dir = "design"; }, "dir \"design\" is used twice"],
  ["router outside references", (m) => { m.ownedFamilies[1].router = "lib/x.md"; }, "router must be references/<name>.md"],
  ["router climbs out", (m) => { m.ownedFamilies[1].router = "references/../SKILL.md"; }, "router must be references/<name>.md"],
  ["router not markdown", (m) => { m.ownedFamilies[1].router = "references/x.mjs"; }, "router must be references/<name>.md"],
  ["router twice", (m) => { m.ownedFamilies[1].router = "references/design-skills.md"; }, "is used twice"],
  ["source unknown", (m) => { m.ownedFamilies[1].source = "mirror"; }, "source must be one of vendor, repo"],
  ["vendor without by", (m) => { delete m.ownedFamilies[0].by; }, "by must be scripts/<name>.mjs"],
  ["by outside scripts", (m) => { m.ownedFamilies[0].by = "bin/cli.mjs"; }, "by must be scripts/<name>.mjs"],
  ["by climbs out", (m) => { m.ownedFamilies[0].by = "scripts/../x.mjs"; }, "by must be scripts/<name>.mjs"],
  ["repo with by", (m) => { m.ownedFamilies[1].by = "scripts/x.mjs"; }, "by is only for a vendored family"],
  ["title with a line break", (m) => { m.ownedFamilies[1].title = "a\nb"; }, "title must be one line"],
  ["title with a hidden character", (m) => { m.ownedFamilies[1].title = `a${String.fromCodePoint(0x202e)}b`; }, "title must be one line"],
  ["title too long", (m) => { m.ownedFamilies[1].title = "x".repeat(121); }, "title must be one line"],
  ["title empty", (m) => { m.ownedFamilies[1].title = "  "; }, "title must be one line"],
  ["installTopLevel not a list", (m) => { m.installTopLevel = {}; }, "installTopLevel: must be a list"],
  ["installTopLevel too long", (m) => { m.installTopLevel = Array.from({ length: 101 }, (_, i) => ({ family: "stacks", name: `s${i}` })); }, "has 101 entries"],
  ["installTopLevel entry not an object", (m) => { m.installTopLevel[0] = "brand"; }, "installTopLevel[0]: must be an object"],
  ["installTopLevel unknown key", (m) => { m.installTopLevel[0].dir = "x"; }, "unknown key \"dir\""],
  ["installTopLevel name climbs out", (m) => { m.installTopLevel[0].name = "../brand"; }, "name must be"],
  ["installTopLevel name is a dot", (m) => { m.installTopLevel[0].name = ".."; }, "name must be"],
  ["installTopLevel family not owned", (m) => { m.installTopLevel[0].family = "programming"; }, "family must be an owned family"],
  ["installTopLevel family is a prototype key", (m) => { m.installTopLevel[0].family = "constructor"; }, "family must be an owned family"],
  ["installTopLevel name twice", (m) => { m.installTopLevel[1].name = "brand"; }, "\"brand\" is listed twice"],
  ["authoredInMirrored in an owned family", (m) => { m.authoredInMirrored[0].family = "stacks"; }, "family must be a mirrored family"],
  ["authoredInMirrored name", (m) => { m.authoredInMirrored[0].name = "A"; }, "name must be"],
  ["authoredInMirrored twice", (m) => { m.authoredInMirrored.push(clone(m.authoredInMirrored[0])); }, "programming/house-style is listed twice"],
  ["transferred not an object", (m) => { m.transferred[0] = "nextjs"; }, "transferred[0]: must be an object"],
  ["transferred unknown key", (m) => { m.transferred[0].by = "me"; }, "unknown key \"by\""],
  ["transferred name", (m) => { m.transferred[0].name = "next/js"; }, "name must be"],
  ["transferred from an owned family", (m) => { m.transferred[0].from = "design"; }, "from must be a mirrored family"],
  ["transferred to a mirrored family", (m) => { m.transferred[0].to = "databases"; }, "to must be an owned family"],
  ["transferred date", (m) => { m.transferred[0].on = "16/12/2026"; }, "on must be a date"],
  ["transferred impossible date", (m) => { m.transferred[0].on = "2026-02-30"; }, "on must be a date"],
  ["transferred without a reason", (m) => { delete m.transferred[0].why; }, "why must be one line"],
  ["transferred reason too long", (m) => { m.transferred[0].why = "x".repeat(301); }, "why must be one line"],
  ["transferred twice", (m) => { m.transferred.push(clone(m.transferred[0])); }, "\"nextjs\" is listed twice"],
  ["transferred and authored in place", (m) => { m.authoredInMirrored.push({ family: "programming", name: "nextjs" }); }, "cannot be both"],
  ["installOnRequest not owned", (m) => { m.installOnRequest = ["devops"]; }, "installOnRequest[0]: must be an owned family"],
  ["installOnRequest not text", (m) => { m.installOnRequest = [7]; }, "installOnRequest[0]: must be an owned family"],
  ["installOnRequest twice", (m) => { m.installOnRequest = ["stacks", "stacks"]; }, "\"stacks\" is listed twice"],
];

test("the fixture manifest validates before anything is broken", () => {
  assert.deepEqual(validateManifest(good()), { ok: true, errors: [] });
  const bare = { version: 1, ownedFamilies: [good().ownedFamilies[1]] };
  assert.deepEqual(validateManifest(bare), { ok: true, errors: [] }, "the four optional lists may be left out");
});

for (const [label, breakIt, expected] of BROKEN) {
  test(`validate: ${label} is refused`, () => {
    const m = good();
    const replaced = breakIt(m);
    const { ok, errors } = validateManifest(replaced === undefined ? m : replaced);
    assert.equal(ok, false, `accepted: ${label}`);
    assert.ok(errors.some((e) => e.includes(expected)), `wanted "${expected}" in:\n  ${errors.join("\n  ")}`);
  });
}

test("validate: a flood of problems is cut at 100 and never throws", () => {
  const m = good();
  m.installTopLevel = Array.from({ length: 100 }, () => ({ family: "nope", name: "UPPER" }));
  m.transferred = Array.from({ length: 100 }, () => 7);
  const { ok, errors } = validateManifest(m);
  assert.equal(ok, false);
  assert.equal(errors.length, 100);
  for (const hostile of [undefined, 0, "x", [], { version: 1, ownedFamilies: [null, 3, [], { id: {} }] }, { version: 1, ownedFamilies: "design" }]) {
    assert.equal(validateManifest(hostile).ok, false);
  }
});

// ---------------------------------------------------------------- reading the file

const failure = (fn) => { try { fn(); } catch (e) { return e; } return null; };

test("loadManifest: fills in the optional lists, freezes, and reads once per root", () => {
  const dir = root({ version: 1, ownedFamilies: [good().ownedFamilies[1]] });
  const m = loadManifest(dir);
  assert.deepEqual([m.authoredInMirrored, m.transferred, m.installTopLevel, m.installOnRequest], [[], [], [], []]);
  assert.ok(Object.isFrozen(m.installTopLevel));
  writeFileSync(path.join(dir, MANIFEST_FILE), "{ broken");
  assert.equal(loadManifest(dir), m, "a root already read is not read again");
  assert.equal(loadManifest(`${dir}${path.sep}.`), m, "the same folder written another way is the same root");
});

test("loadManifest: a missing, linked, oversized, unparsable or invalid file throws a Fail that says what to do", () => {
  const none = failure(() => loadManifest(tempDir("phd-manifest-none-")));
  assert.ok(none instanceof Fail && /No skills manifest/.test(none.message) && none.fix, "missing");

  const folder = tempDir("phd-manifest-dir-");
  mkdirSync(path.join(folder, MANIFEST_FILE));
  const asDir = failure(() => loadManifest(folder));
  assert.ok(asDir instanceof Fail && /not a regular file/.test(asDir.message), "a folder of that name");

  const linked = tempDir("phd-manifest-link-");
  const elsewhere = root(good());
  symlinkSync(path.join(elsewhere, MANIFEST_FILE), path.join(linked, MANIFEST_FILE));
  const asLink = failure(() => loadManifest(linked));
  assert.ok(asLink instanceof Fail && /not a regular file/.test(asLink.message), "a link is not followed, even to a valid manifest");

  const big = failure(() => loadManifest(root(JSON.stringify({ ...good(), $comment: "x".repeat(256 * 1024) }))));
  assert.ok(big instanceof Fail && /larger than 256 KB/.test(big.message), "oversized");

  const bad = failure(() => loadManifest(root("{ not json")));
  assert.ok(bad instanceof Fail && /not valid JSON/.test(bad.message), "unparsable");

  const m = good();
  m.ownedFamilies[1].dir = "../../outside";
  m.version = 9;
  const invalid = failure(() => loadManifest(root(m)));
  assert.ok(invalid instanceof Fail, "invalid");
  assert.match(invalid.message, /does not validate \(2 problems\)/);
  assert.match(invalid.message, /dir must be one folder name/);
  assert.match(invalid.message, /version: must be 1/);
});

// ---------------------------------------------------------------- the questions other files ask

test("which skills are installed top-level, and whose a folder or a name is", () => {
  const m = loadManifest(root(good()));
  assert.deepEqual(topLevelEntries(m), [{ family: "design", dir: "design", name: "brand" }, { family: "stacks", dir: "stacks", name: "go" }]);
  assert.deepEqual(topLevelNames(m, ["stacks"]), ["go"]);
  assert.deepEqual(topLevelNames(m, ["design"]), ["brand"]);
  assert.deepEqual(topLevelNames(m, []), [], "no family asked for → nothing, not everything");
  assert.deepEqual(topLevelNames(m, ["programming", "nope"]), []);
  assert.equal(familyOf(m, "stacks").router, "references/stack-skills.md");
  assert.equal(familyOf(m, "programming"), null);
  assert.deepEqual([isOwnedDir(m, "stacks"), isOwnedDir(m, "design"), isOwnedDir(m, "programming"), isOwnedDir(m, "lib")], [true, true, false, false]);
  assert.deepEqual([isTransferred(m, "programming", "nextjs"), isTransferred(m, "databases", "nextjs"), isTransferred(m, "programming", "react")], [true, false, false]);
  assert.deepEqual([isAuthoredInMirrored(m, "programming", "house-style"), isAuthoredInMirrored(m, "devops", "house-style")], [true, false]);
});

test("a transferred name is taken over only once its replacement is written", () => {
  const dir = root(good(), { "programming/nextjs/SKILL.md": "mirrored" });
  const m = loadManifest(dir);
  assert.equal(transferTaken(dir, m, "programming", "nextjs"), false, "listed, but stacks/nextjs is not written: keep mirroring");
  mkdirSync(path.join(dir, "stacks", "nextjs"), { recursive: true });
  assert.equal(transferTaken(dir, m, "programming", "nextjs"), false, "an empty folder is not a guide");
  writeFileSync(path.join(dir, "stacks", "nextjs", "SKILL.md"), "ours");
  assert.equal(transferTaken(dir, m, "programming", "nextjs"), true);
  assert.equal(transferTaken(dir, m, "databases", "nextjs"), false, "only from the family the transfer names");
  assert.equal(transferTaken(dir, m, "programming", "react"), false);
});

// ---------------------------------------------------------------- the manifest against the folders

/** Folders that agree with `good()`. */
const TREE = {
  "design/brand/SKILL.md": "x",
  "scripts/vendor-design-skills.mjs": "//",
  "references/design-skills.md": "#",
  "references/stack-skills.md": "#",
  "stacks/go/SKILL.md": "x",
  [`stacks/go/${AUTHORED_MARK}`]: "",
  "stacks/registry.json": "{}",
  "stacks/.hidden/SKILL.md": "x",
  "programming/house-style/SKILL.md": "x",
  [`programming/house-style/${AUTHORED_MARK}`]: "",
  "programming/react/SKILL.md": "mirrored",
  "programming/nextjs/SKILL.md": "mirrored",
};
const without = (...keys) => Object.fromEntries(Object.entries(TREE).filter(([k]) => !keys.includes(k)));

test("folders: a tree that agrees has no problem; a file or a dot-folder in a family is not a skill", () => {
  const dir = root(good(), TREE);
  assert.deepEqual(manifestProblems(dir), []);
  assert.deepEqual(skillFolders(dir, "stacks"), [{ name: "go", authored: true, skillMd: true }]);
  assert.deepEqual(skillFolders(dir, "nowhere"), []);
  assert.deepEqual(skillFolders(dir, "programming").map((s) => `${s.name}:${s.authored}`), ["house-style:true", "nextjs:false", "react:false"]);
});

test("folders: a repo family with no skill yet needs no folder and no router", () => {
  const m = good();
  m.installTopLevel.pop();
  assert.deepEqual(manifestProblems(root(m, without("stacks/go/SKILL.md", `stacks/go/${AUTHORED_MARK}`, "stacks/registry.json", "stacks/.hidden/SKILL.md", "references/stack-skills.md"))), []);
});

const FOLDER_CASES = [
  ["the vendored family's folder is gone", without("design/brand/SKILL.md"), /design\/ is missing/],
  ["the vendoring script is gone", without("scripts/vendor-design-skills.mjs"), /scripts\/vendor-design-skills\.mjs is missing/],
  ["a vendored family with skills and no router", without("references/design-skills.md"), /references\/design-skills\.md is missing/],
  ["a repo family with skills and no router", without("references/stack-skills.md"), /references\/stack-skills\.md is missing/],
  ["a repo skill without its marker", without(`stacks/go/${AUTHORED_MARK}`), /stacks\/go: no \.authored file/],
  ["a repo skill folder without SKILL.md", { ...TREE, "stacks/rust/notes.md": "x", [`stacks/rust/${AUTHORED_MARK}`]: "" }, /stacks\/rust: no SKILL\.md/],
  ["a repo skill folder with a name that is not a skill name", { ...TREE, "stacks/Go_Lang/SKILL.md": "x", [`stacks/Go_Lang/${AUTHORED_MARK}`]: "" }, /stacks\/Go_Lang: not a skill name/],
  ["an installed skill that is not there", without("stacks/go/SKILL.md"), /installTopLevel: stacks\/go\/SKILL\.md is missing/],
  ["a marker in a mirrored family the manifest does not list", { ...TREE, [`programming/react/${AUTHORED_MARK}`]: "" }, /programming\/react carries \.authored and is not in authoredInMirrored/],
  ["a listed authored skill that lost its marker", without(`programming/house-style/${AUTHORED_MARK}`), /authoredInMirrored: programming\/house-style is missing, or has no \.authored file/],
  ["a listed authored skill that is gone", without(`programming/house-style/${AUTHORED_MARK}`, "programming/house-style/SKILL.md"), /authoredInMirrored: programming\/house-style is missing/],
  ["a transferred skill in both places", { ...TREE, "stacks/nextjs/SKILL.md": "x", [`stacks/nextjs/${AUTHORED_MARK}`]: "" }, /nextjs was transferred to stacks and is still in programming\/ as well/],
];
for (const [label, files, expected] of FOLDER_CASES) {
  test(`folders: ${label} is reported`, () => {
    const problems = manifestProblems(root(good(), files));
    assert.ok(problems.some((p) => expected.test(p)), `wanted ${expected} in:\n  ${problems.join("\n  ") || "(no problem reported)"}`);
  });
}

test("folders: a marker that is a link, or a SKILL.md that is a folder, does not count", () => {
  const dir = root(good(), without(`stacks/go/${AUTHORED_MARK}`, "stacks/go/SKILL.md"));
  mkdirSync(path.join(dir, "stacks", "go", "SKILL.md"), { recursive: true });
  symlinkSync(path.join(dir, "stacks", "registry.json"), path.join(dir, "stacks", "go", AUTHORED_MARK));
  assert.deepEqual(skillFolders(dir, "stacks"), [{ name: "go", authored: false, skillMd: false }]);
  const problems = manifestProblems(dir);
  assert.ok(problems.some((p) => /stacks\/go: no SKILL\.md/.test(p)) && problems.some((p) => /stacks\/go: no \.authored file/.test(p)), problems.join("\n"));
});

// ---------------------------------------------------------------- setup reads its list from the manifest

test("setup installs the manifest's skills for the families asked for, from each family's own folder", () => {
  const pkg = root(good(), { "design/brand/SKILL.md": "brand", "stacks/go/SKILL.md": "go", "stacks/go/reference/a.md": "a", "stacks/rust/SKILL.md": "not listed" });
  const manifest = loadManifest(pkg);
  const skills = (box) => path.join(box.claudeDir, "skills");

  const a = sandbox();
  assert.deepEqual(installBundledSkills(a.env, { root: pkg, manifest }), [{ name: "brand", action: "installed" }], "design only, unless told otherwise");
  assert.equal(readFileSync(path.join(skills(a), "brand", "SKILL.md"), "utf8"), "brand");
  assert.ok(!existsSync(path.join(skills(a), "go")) && !existsSync(path.join(skills(a), "rust")));

  const b = sandbox();
  assert.deepEqual(installBundledSkills(b.env, { root: pkg, manifest, families: ["stacks"] }), [{ name: "go", action: "installed" }]);
  assert.equal(readFileSync(path.join(skills(b), "go", "reference", "a.md"), "utf8"), "a");
  assert.match(readFileSync(path.join(skills(b), "go", ".phd-bundled"), "utf8"), /the-phd-engineer\/stacks\//);
  assert.ok(!existsSync(path.join(skills(b), "brand")) && !existsSync(path.join(skills(b), "rust")), "a folder the manifest does not list is never installed");

  const c = sandbox();
  assert.deepEqual(installBundledSkills(c.env, { root: pkg, manifest, families: [] }), []);
  assert.deepEqual(installBundledSkills(c.env, { root: pkg, manifest, families: ["design", "stacks"] }).map((r) => r.name), ["brand", "go"]);
});
