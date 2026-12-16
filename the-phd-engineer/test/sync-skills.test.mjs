/**
 * `scripts/sync-skills.mjs`: what it may replace, and what it must never touch.
 *
 * The sync copies skill families from `~/.claude/skills` into the package, and it runs unattended
 * (postinstall, `phd setup --refresh-families`). It used to delete a family's folder and copy it
 * again. The package now also holds skills written in this repository, which exist nowhere else,
 * so each test here is one way a run could have destroyed or overwritten one.
 *
 * >>> RULE: every run is a COPY of the script in a temp package with a made-up home folder
 * (test/helpers/syncPkg.mjs). The real package and the real `~/.claude/skills` are never touched.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { MIRRORED_FAMILIES } from "../lib/stacksRegistry.mjs";
import { cleanup, PACKAGE_ROOT, tempDir, writeTree } from "./helpers/fixtures.mjs";
import { fixtureManifest, inChild, recordOf, runSync, skillMd, snapshot, syncPackage } from "./helpers/syncPkg.mjs";

after(cleanup);

/** A made-up `~/.claude/skills`. */
const source = (files) => writeTree(tempDir("phd-skills-"), files);
const read = (...parts) => readFileSync(path.join(...parts), "utf8");
const recorded = (pkg, fam) => JSON.parse(read(pkg, fam, ".mirrored.json")).names;
/** What a run may never change: everything but the script's own copy. */
const state = (pkg) => Object.fromEntries(Object.entries(snapshot(pkg)).filter(([k]) => !k.startsWith("lib/") && !k.startsWith("scripts/")));

const OWNED = {
  "stacks/go/SKILL.md": skillMd("go"),
  "stacks/go/.authored": "",
  "stacks/go/references/errors.md": "# Errors\n\nErrors are values, and every one is handled where it is returned.\n",
  "stacks/registry.json": "{}",
  "frappe/frappe-framework/SKILL.md": skillMd("frappe-framework"),
  "frappe/frappe-framework/.authored": "",
  "design/brand/SKILL.md": skillMd("brand"),
  "design/VENDORED.json": "{}",
};

// ---------------------------------------------------------------- an ordinary run

test("a run copies each family into its own folder, records what it copied, writes the routers, and leaves owned folders byte-identical", () => {
  const pkg = syncPackage(OWNED);
  const src = source({
    "alpha-devops/SKILL.md": skillMd("alpha-devops"),
    "alpha-devops/references/one.md": "# One\n\nA reference file that is copied as it is, every byte of it.\n",
    "typescript/SKILL.md": skillMd("typescript"),
    "postgresql/SKILL.md": skillMd("postgresql"),
    "unrelated-skill/SKILL.md": skillMd("unrelated-skill"),
  });
  const before = snapshot(pkg), originals = snapshot(src);
  const r = runSync(pkg, ["--source", src]);
  assert.equal(r.status, 0, r.err);
  const now = snapshot(pkg);
  for (const k of Object.keys(before)) assert.equal(now[k], before[k], `changed: ${k}`);
  assert.equal(read(pkg, "devops", "alpha-devops", "references", "one.md"), read(src, "alpha-devops", "references", "one.md"));
  assert.deepEqual([recorded(pkg, "devops"), recorded(pkg, "programming"), recorded(pkg, "databases")], [["alpha-devops"], ["typescript"], ["postgresql"]]);
  assert.ok(!existsSync(path.join(pkg, "devops", "unrelated-skill")) && !existsSync(path.join(pkg, "programming", "unrelated-skill")), "a skill no family claims is not copied");
  const router = read(pkg, "references", "devops-skills.md");
  assert.match(router, /^# DevOps & cloud expertise/);
  assert.match(router, /1 skills ship inside this package/);
  assert.match(router, /#### `alpha-devops`\n\nDoes alpha-devops things\./);
  assert.match(router, / {2}- `devops\/alpha-devops\/references\/one\.md` — \*\*One\*\*: A reference file that is copied/);
  assert.match(router, /from `~\/\.claude\/skills`\. Re-run it/);
  assert.ok(existsSync(path.join(pkg, "references", "programming-skills.md")) && existsSync(path.join(pkg, "references", "database-skills.md")));
  assert.deepEqual(snapshot(src), originals, "the originals are only read");
  assert.match(r.out, /3 skills bundled in total/);
});

test("with no --source, the skills folder is the one under HOME, and a machine without one changes nothing (exit 1)", () => {
  const pkg = syncPackage(OWNED);
  const home = tempDir("phd-home-");
  const before = state(pkg);
  const none = runSync(pkg, [], { home });
  assert.equal(none.status, 1);
  assert.match(none.err, /no skills folder at .*\.claude[/\\]skills/);
  assert.ok(none.err.includes(home), "it looked under the made-up home, not the real one");
  assert.deepEqual(state(pkg), before);

  writeTree(path.join(home, ".claude", "skills"), { "alpha-devops/SKILL.md": skillMd("alpha-devops") });
  const r = runSync(pkg, [], { home });
  assert.equal(r.status, 0, r.err);
  assert.ok(existsSync(path.join(pkg, "devops", "alpha-devops", "SKILL.md")));
});

// ---------------------------------------------------------------- what it removes

test("it removes only what its own record names; a folder nobody recorded is left alone and reported; an authored one is kept", () => {
  const pkg = syncPackage({
    ...OWNED,
    "devops/.mirrored.json": recordOf("old-devops", "alpha-devops", "mine-devops"),
    "devops/old-devops/SKILL.md": skillMd("old-devops"),
    "devops/alpha-devops/SKILL.md": skillMd("alpha-devops", "The old copy."),
    "devops/alpha-devops/stale.md": "A file the original no longer has.",
    "devops/stray-devops/SKILL.md": skillMd("stray-devops"),
    "devops/mine-devops/SKILL.md": skillMd("mine-devops", "Written here."),
    "devops/mine-devops/.authored": "",
    "devops/notes.txt": "a loose file",
  });
  const src = source({ "alpha-devops/SKILL.md": skillMd("alpha-devops", "The new copy.") });
  const r = runSync(pkg, ["--source", src]);
  assert.equal(r.status, 0, r.err);
  assert.ok(!existsSync(path.join(pkg, "devops", "old-devops")), "recorded and no longer installed: removed");
  assert.match(r.out, /devops: removed \(no longer in .*\): devops\/old-devops/);
  assert.match(read(pkg, "devops", "alpha-devops", "SKILL.md"), /The new copy\./);
  assert.ok(!existsSync(path.join(pkg, "devops", "alpha-devops", "stale.md")), "a re-copied skill is replaced whole");
  assert.match(read(pkg, "devops", "stray-devops", "SKILL.md"), /stray-devops/, "never recorded: not the sync's to delete");
  assert.match(r.err, /devops: left alone \(not written by the sync, and no \.authored file\): devops\/stray-devops\./);
  assert.match(read(pkg, "devops", "mine-devops", "SKILL.md"), /Written here\./, "authored: kept even though the record names it");
  assert.match(r.out, /devops: kept \(authored\): devops\/mine-devops/);
  assert.equal(read(pkg, "devops", "notes.txt"), "a loose file");
  assert.deepEqual(recorded(pkg, "devops"), ["alpha-devops"], "the record names what the sync wrote and is still here, never an authored folder");
  const router = read(pkg, "references", "devops-skills.md");
  assert.match(router, /3 skills ship inside this package/);
  for (const n of ["alpha-devops", "mine-devops", "stray-devops"]) assert.ok(router.includes(`#### \`${n}\``), `the router lists ${n}, which is in the package`);
  assert.ok(!router.includes("old-devops"));
});

test("with no record, only the folders about to be copied again are removed", () => {
  const pkg = syncPackage({
    "devops/old-devops/SKILL.md": skillMd("old-devops"),
    "devops/alpha-devops/SKILL.md": skillMd("alpha-devops", "The old copy."),
    "devops/alpha-devops/stale.md": "A file the original no longer has.",
  });
  const r = runSync(pkg, ["--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops", "The new copy.") })]);
  assert.equal(r.status, 0, r.err);
  assert.ok(!existsSync(path.join(pkg, "devops", "alpha-devops", "stale.md")), "the copied folder is replaced whole, record or not");
  assert.ok(existsSync(path.join(pkg, "devops", "old-devops", "SKILL.md")), "nothing says the sync wrote it");
  assert.match(r.err, /left alone .*devops\/old-devops/);
  assert.match(read(pkg, "devops", "alpha-devops", "SKILL.md"), /The new copy\./);
  assert.deepEqual(recorded(pkg, "devops"), ["alpha-devops"]);
});

test("a record that cannot be trusted is no record, and a name in it never reaches outside the family's folder", () => {
  for (const bad of ["{ not json", JSON.stringify({ version: 2, names: ["old-devops"] }), JSON.stringify({ version: 1, names: "old-devops" }), JSON.stringify(["old-devops"])]) {
    const pkg = syncPackage({ "devops/.mirrored.json": bad, "devops/old-devops/SKILL.md": skillMd("old-devops") });
    const r = runSync(pkg, ["--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") })]);
    assert.equal(r.status, 0, r.err);
    assert.ok(existsSync(path.join(pkg, "devops", "old-devops", "SKILL.md")), `removed on the word of: ${bad}`);
  }
  const pkg = syncPackage({
    "devops/.mirrored.json": recordOf("../stacks", "..", "old-devops", "Old_Devops", 7, "old-devops/../../frappe"),
    "devops/old-devops/SKILL.md": skillMd("old-devops"),
    "devops/Old_Devops/SKILL.md": skillMd("x"),
    ...OWNED,
  });
  const r = runSync(pkg, ["--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") })]);
  assert.equal(r.status, 0, r.err);
  assert.ok(!existsSync(path.join(pkg, "devops", "old-devops")));
  assert.ok(existsSync(path.join(pkg, "devops", "Old_Devops", "SKILL.md")), "a recorded name that is not a skill name is ignored");
  assert.deepEqual(recorded(pkg, "devops"), ["alpha-devops"], "and it is not carried into the next record");
  for (const k of Object.keys(OWNED)) assert.equal(read(pkg, k), OWNED[k], k);

  const asFolder = syncPackage({ "devops/.mirrored.json/x": "a folder of that name", "devops/old-devops/SKILL.md": skillMd("old-devops") });
  assert.equal(runSync(asFolder, ["--source", source({ "postgresql/SKILL.md": skillMd("postgresql") })]).status, 0);
  assert.ok(existsSync(path.join(asFolder, "devops", "old-devops", "SKILL.md")));
});

test("a recorded child that is a link is unlinked, never followed", () => {
  const pkg = syncPackage({ "devops/.mirrored.json": recordOf("linked-devops"), "elsewhere/precious.md": "keep me" });
  symlinkSync(path.join(pkg, "elsewhere"), path.join(pkg, "devops", "linked-devops"));
  const r = runSync(pkg, ["--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") })]);
  assert.equal(r.status, 0, r.err);
  assert.ok(!existsSync(path.join(pkg, "devops", "linked-devops")));
  assert.equal(read(pkg, "elsewhere", "precious.md"), "keep me");
});

test("a family this machine does not have is left exactly as it is, recorded folders included", () => {
  const pkg = syncPackage({ "databases/.mirrored.json": recordOf("postgresql"), "databases/postgresql/SKILL.md": skillMd("postgresql"), "references/database-skills.md": "# the router as shipped\n" });
  const before = state(pkg);
  const r = runSync(pkg, ["--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") })]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.err, /no databases skills to copy from .* leaving the existing bundle alone/);
  const now = state(pkg);
  for (const k of Object.keys(before)) assert.equal(now[k], before[k], k);
});

// ---------------------------------------------------------------- what stops a run

const refused = (pkg, args, pattern) => {
  const before = state(pkg);
  const r = runSync(pkg, args);
  assert.equal(r.status, 2, `exit ${r.status}\n${r.out}\n${r.err}`);
  assert.match(r.err, pattern);
  assert.match(r.err, /Nothing was changed\./);
  assert.deepEqual(state(pkg), before, "a refused run changes nothing");
  return r;
};

test("an installed skill named like an authored one stops the whole run before anything is changed", () => {
  const pkg = syncPackage({
    ...OWNED,
    "devops/.mirrored.json": recordOf("old-devops"),
    "devops/old-devops/SKILL.md": skillMd("old-devops"),
    "devops/mine-devops/SKILL.md": skillMd("mine-devops", "Written here."),
    "devops/mine-devops/.authored": "",
  });
  const src = source({ "mine-devops/SKILL.md": skillMd("mine-devops", "Someone else's."), "alpha-devops/SKILL.md": skillMd("alpha-devops"), "typescript/SKILL.md": skillMd("typescript") });
  const r = refused(pkg, ["--source", src], /name collision: mine-devops is authored in this package \(devops\/mine-devops\) and also installed in .*\. Rename one\./);
  assert.ok(!r.out.includes("bundled"), "no family was synced, not even the ones without a collision");
});

test("an installed skill named like one in an owned family stops the run, marker or not", () => {
  const pkg = syncPackage({ ...OWNED, "stacks/react/notes.md": "half written, no marker yet" });
  refused(pkg, ["--source", source({ "react/SKILL.md": skillMd("react") })], /name collision: react is authored in this package \(stacks\/react\)/);
});

test("a skill the manifest lists as authored in a mirrored family is protected even without its marker file", () => {
  const manifest = fixtureManifest();
  manifest.authoredInMirrored.push({ family: "databases", name: "postgresql" });
  const files = { "databases/.mirrored.json": recordOf("postgresql"), "databases/postgresql/SKILL.md": skillMd("postgresql", "Written here.") };
  refused(syncPackage(files, { manifest }), ["--source", source({ "postgresql/SKILL.md": skillMd("postgresql") })], /name collision: postgresql is authored in this package \(databases\/postgresql\)/);
  // listed, and its folder not written yet: a mirror must not be the one to fill the name
  refused(syncPackage({}, { manifest }), ["--source", source({ "postgresql/SKILL.md": skillMd("postgresql"), "mongodb/SKILL.md": skillMd("mongodb") })], /name collision: postgresql is authored in this package \(databases\/postgresql\)/);

  const pkg = syncPackage(files, { manifest });
  const r = runSync(pkg, ["--source", source({ "mongodb/SKILL.md": skillMd("mongodb") })]);
  assert.equal(r.status, 0, r.err);
  assert.match(read(pkg, "databases", "postgresql", "SKILL.md"), /Written here\./, "recorded, not installed, and still kept");
  assert.match(r.out, /databases: kept \(authored\): databases\/postgresql/);
  assert.deepEqual(recorded(pkg, "databases"), ["mongodb"]);
});

test("a family folder that is a link or a file stops the run; nothing is written through it", () => {
  const linked = syncPackage({ "elsewhere/precious.md": "keep me" });
  symlinkSync(path.join(linked, "elsewhere"), path.join(linked, "devops"));
  refused(linked, ["--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") })], /devops is a link, not a folder/);
  assert.deepEqual(Object.keys(snapshot(path.join(linked, "elsewhere"))), ["precious.md"]);

  refused(syncPackage({ programming: "a file" }), ["--source", source({ "typescript/SKILL.md": skillMd("typescript") })], /programming is a file, not a folder/);
});

test("a package tree with no manifest, or one that does not validate, is refused before anything is read or removed", () => {
  const files = { "devops/.mirrored.json": recordOf("old-devops"), "devops/old-devops/SKILL.md": skillMd("old-devops") };
  const src = source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") });
  refused(syncPackage(files, { manifest: null }), ["--source", src], /No skills manifest at /);
  const bad = fixtureManifest();
  bad.ownedFamilies[1].dir = "../stacks";
  refused(syncPackage(files, { manifest: bad }), ["--source", src], /does not validate[\s\S]*dir must be one folder name/);
});

test("an argument the script does not know stops it: a mistyped flag never falls through to a real run", () => {
  const files = { "devops/.mirrored.json": recordOf("old-devops"), "devops/old-devops/SKILL.md": skillMd("old-devops") };
  const src = source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") });
  refused(syncPackage(files), ["--source", src, "--from-packge"], /unknown argument "--from-packge"/);
  refused(syncPackage(files), ["--source", src, "devops"], /unknown argument "devops"/);
  refused(syncPackage(files), ["--source", src, "--family"], /--family needs a value/);
  refused(syncPackage(files), ["--source", src, "--family", "--from-package"], /--family needs a value/);
  refused(syncPackage(files), ["--source"], /--source needs a value/);
  refused(syncPackage(files), ["--source", src, "--family", "frappe"], /no mirrored family is called "frappe" \(there are: devops, programming, databases\)/);
  refused(syncPackage(files), ["--source", src, "--family", "stacks"], /no mirrored family is called "stacks"/);
  const help = runSync(syncPackage(files), ["--help", "--source", src]);
  assert.equal(help.status, 0);
  assert.match(help.out, /Usage: node scripts\/sync-skills\.mjs/);
  assert.ok(existsSync(path.join(syncPackage(files), "devops", "old-devops")));
});

// ---------------------------------------------------------------- transferred names and the package's own copies

test("a transferred name is mirrored until its replacement is written, then skipped and its old copy removed", () => {
  const src = () => source({ "nextjs/SKILL.md": skillMd("nextjs", "The installed copy."), "typescript/SKILL.md": skillMd("typescript") });

  const notYet = syncPackage({ ...OWNED, "programming/.mirrored.json": recordOf("nextjs"), "programming/nextjs/SKILL.md": skillMd("nextjs", "An older copy.") });
  let r = runSync(notYet, ["--source", src()]);
  assert.equal(r.status, 0, r.err);
  assert.match(read(notYet, "programming", "nextjs", "SKILL.md"), /The installed copy\./, "no replacement yet: the mirror stays fresh");
  assert.deepEqual(recorded(notYet, "programming"), ["nextjs", "typescript"]);

  const written = { ...OWNED, "stacks/nextjs/SKILL.md": skillMd("nextjs", "Written here."), "stacks/nextjs/.authored": "" };
  const taken = syncPackage({ ...written, "programming/.mirrored.json": recordOf("nextjs"), "programming/nextjs/SKILL.md": skillMd("nextjs", "An older copy.") });
  r = runSync(taken, ["--source", src()]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /programming: skipped \(transferred to stacks\/\): nextjs/);
  assert.match(r.out, /programming: removed \(transferred, its replacement is written\): programming\/nextjs/);
  assert.ok(!existsSync(path.join(taken, "programming", "nextjs")));
  assert.match(read(taken, "stacks", "nextjs", "SKILL.md"), /Written here\./);
  assert.deepEqual(recorded(taken, "programming"), ["typescript"]);
  assert.ok(!read(taken, "references", "programming-skills.md").includes("#### `nextjs`"));

  // the same, on a machine that has none of the family: the taken-over copy still goes
  const noFamily = syncPackage({ ...written, "programming/.mirrored.json": recordOf("nextjs", "react"), "programming/nextjs/SKILL.md": skillMd("nextjs"), "programming/react/SKILL.md": skillMd("react") });
  r = runSync(noFamily, ["--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") })]);
  assert.equal(r.status, 0, r.err);
  assert.ok(!existsSync(path.join(noFamily, "programming", "nextjs")) && existsSync(path.join(noFamily, "programming", "react", "SKILL.md")), "only the taken-over copy is removed");

  // an old copy nobody recorded is not the sync's to delete, transferred or not
  const unrecorded = syncPackage({ ...written, "programming/nextjs/SKILL.md": skillMd("nextjs", "Unrecorded.") });
  r = runSync(unrecorded, ["--source", src()]);
  assert.equal(r.status, 0, r.err);
  assert.match(read(unrecorded, "programming", "nextjs", "SKILL.md"), /Unrecorded\./);
  assert.match(r.err, /left alone .*programming\/nextjs/);
});

test("a transfer names one family: the same name installed for another family is not skipped by it", () => {
  const manifest = fixtureManifest();
  manifest.transferred = [{ name: "postgresql", from: "programming", to: "stacks", on: "2026-12-16", why: "A made-up transfer out of another family." }];
  const pkg = syncPackage({ "stacks/postgresql/SKILL.md": skillMd("postgresql"), "stacks/postgresql/.authored": "" }, { manifest });
  // databases would mirror postgresql; stacks/postgresql is authored; the transfer is from programming, so this is a collision
  const before = state(pkg);
  const r = runSync(pkg, ["--source", source({ "postgresql/SKILL.md": skillMd("postgresql") })]);
  assert.equal(r.status, 2);
  assert.match(r.err, /name collision: postgresql is authored in this package \(stacks\/postgresql\)/);
  assert.deepEqual(state(pkg), before);
});

test("a copy that phd setup itself installed into the skills folder is never mirrored back", () => {
  const manifest = fixtureManifest();
  manifest.installTopLevel.push({ family: "stacks", name: "typescript" });
  const pkg = syncPackage({ "stacks/typescript/SKILL.md": skillMd("typescript", "Ours."), "stacks/typescript/.authored": "" }, { manifest });
  const src = source({
    "typescript/SKILL.md": skillMd("typescript", "Installed by setup, no marker left."),
    "react/SKILL.md": skillMd("react", "Carries the marker."),
    "react/.phd-bundled": "Installed by phd setup.",
    "nodejs/SKILL.md": skillMd("nodejs"),
  });
  const r = runSync(pkg, ["--source", src]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /programming: skipped \(this package's own copy, installed by phd setup\): react/);
  assert.match(r.out, /programming: skipped \(this package's own copy, installed by phd setup\): typescript/);
  assert.ok(!existsSync(path.join(pkg, "programming", "react")) && !existsSync(path.join(pkg, "programming", "typescript")));
  assert.deepEqual(recorded(pkg, "programming"), ["nodejs"]);
  assert.match(read(pkg, "stacks", "typescript", "SKILL.md"), /Ours\./);
});

test("a copy never brings in a file that says whose a folder is, and a folder that is not a skill name is skipped", () => {
  const pkg = syncPackage();
  const src = source({
    "alpha-devops/SKILL.md": skillMd("alpha-devops"),
    "alpha-devops/.authored": "",
    "alpha-devops/.mirrored.json": recordOf("x"),
    "alpha-devops/references/.authored/x.md": "a folder of that name",
    "alpha-devops/references/.phd-bundled": "",
    "alpha-devops/references/real.md": "# Real\n\nA real reference file with enough words to be a summary line.\n",
    "Bad_Name-devops/SKILL.md": skillMd("bad"),
  });
  let r = runSync(pkg, ["--source", src]);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(Object.keys(snapshot(path.join(pkg, "devops"))), [".mirrored.json", "alpha-devops/", "alpha-devops/SKILL.md", "alpha-devops/references/", "alpha-devops/references/real.md"]);
  assert.match(r.out, /devops: skipped \(not a skill name\): Bad_Name-devops/);
  r = runSync(pkg, ["--source", src]);
  assert.equal(r.status, 0, `a second run must not take its own copy for an authored skill\n${r.err}`);
});

// ---------------------------------------------------------------- flags

test("--family limits a run to one family", () => {
  const pkg = syncPackage({ "programming/.mirrored.json": recordOf("old"), "programming/old/SKILL.md": skillMd("old"), "references/programming-skills.md": "# as shipped\n" });
  const r = runSync(pkg, ["--family", "devops", "--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops"), "typescript/SKILL.md": skillMd("typescript") })]);
  assert.equal(r.status, 0, r.err);
  assert.ok(existsSync(path.join(pkg, "devops", "alpha-devops", "SKILL.md")));
  assert.deepEqual(Object.keys(snapshot(path.join(pkg, "programming"))), [".mirrored.json", "old/", "old/SKILL.md"]);
  assert.equal(read(pkg, "references", "programming-skills.md"), "# as shipped\n");
  assert.ok(!existsSync(path.join(pkg, "databases")));
});

test("--from-package copies nothing, needs no skills folder, and regenerates the routers from what is bundled", () => {
  const pkg = syncPackage({
    ...OWNED,
    "stacks/nextjs/SKILL.md": skillMd("nextjs", "Written here."),
    "stacks/nextjs/.authored": "",
    "programming/.mirrored.json": recordOf("nextjs", "typescript", "gone-from-this-machine"),
    "programming/nextjs/SKILL.md": skillMd("nextjs"),
    "programming/typescript/SKILL.md": skillMd("typescript"),
    "programming/typescript/references/types.md": "# Types\n\nNarrow a value before you use it, and let the compiler prove the rest.\n",
    "programming/gone-from-this-machine/SKILL.md": skillMd("gone-from-this-machine"),
    "programming/unrecorded/SKILL.md": skillMd("unrecorded"),
    "programming/notes-only/readme.md": "A folder with no SKILL.md is not a skill, and is not a row.",
    "devops/alpha-devops/SKILL.md": skillMd("alpha-devops"),
  });
  const home = tempDir("phd-home-");
  writeTree(path.join(home, ".claude", "skills"), { "typescript/SKILL.md": skillMd("typescript", "A NEWER COPY that must not be read."), "beta-devops/SKILL.md": skillMd("beta-devops") });
  const r = runSync(pkg, ["--from-package"], { home });
  assert.equal(r.status, 0, r.err);
  assert.ok(!read(pkg, "programming", "typescript", "SKILL.md").includes("NEWER COPY") && !existsSync(path.join(pkg, "devops", "beta-devops")), "nothing is copied in");
  assert.ok(existsSync(path.join(pkg, "programming", "gone-from-this-machine", "SKILL.md")), "nothing is removed for not being installed");
  assert.ok(!existsSync(path.join(pkg, "programming", "nextjs")), "the one removal: a transferred copy whose replacement is written");
  assert.deepEqual(recorded(pkg, "programming"), ["gone-from-this-machine", "typescript"]);
  assert.ok(!existsSync(path.join(pkg, "devops", ".mirrored.json")), "no record is invented for a folder that had none");
  const router = read(pkg, "references", "programming-skills.md");
  assert.match(router, /3 skills ship inside this package/);
  assert.ok(!router.includes("#### `nextjs`") && router.includes("#### `unrecorded`") && router.includes("`programming/typescript/references/types.md` — **Types**"));
  assert.ok(!router.includes("notes-only") && existsSync(path.join(pkg, "programming", "notes-only", "readme.md")));
  assert.match(router, /from the folders bundled in this package \(`--from-package`\)/);
  assert.match(read(pkg, "references", "devops-skills.md"), /#### `alpha-devops`/);
  assert.match(r.out, /databases: nothing bundled, skipped/);
  assert.ok(!existsSync(path.join(pkg, "databases")) && !existsSync(path.join(pkg, "references", "database-skills.md")));
  for (const k of Object.keys(OWNED)) assert.equal(read(pkg, k), OWNED[k], k);
});

test("--root and --source point a run at another tree; the script's own package is not written to", () => {
  const own = syncPackage({ "devops/.mirrored.json": recordOf("old-devops"), "devops/old-devops/SKILL.md": skillMd("old-devops") });
  const other = tempDir("phd-other-");
  writeTree(other, { "skills.manifest.json": JSON.stringify(fixtureManifest()), "devops/.mirrored.json": recordOf("old-devops"), "devops/old-devops/SKILL.md": skillMd("old-devops") });
  const before = state(own);
  const r = runSync(own, ["--root", other, "--source", source({ "alpha-devops/SKILL.md": skillMd("alpha-devops") })]);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(state(own), before);
  assert.deepEqual(Object.keys(snapshot(path.join(other, "devops"))), [".mirrored.json", "alpha-devops/", "alpha-devops/SKILL.md"]);
  assert.ok(existsSync(path.join(other, "references", "devops-skills.md")));
});

// ---------------------------------------------------------------- the families themselves

test("loading the script does nothing, and its families are exactly the mirrored ones", () => {
  const pkg = syncPackage({ "devops/.mirrored.json": recordOf("old-devops"), "devops/old-devops/SKILL.md": skillMd("old-devops") });
  const home = tempDir("phd-home-");
  writeTree(path.join(home, ".claude", "skills"), { "alpha-devops/SKILL.md": skillMd("alpha-devops") });
  const before = state(pkg);
  const r = inChild(pkg, "console.log(JSON.stringify(sync.FAMILIES.map((f) => ({ id: f.id, dir: f.dir, enabled: f.enabled }))));", { home });
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(state(pkg), before, "an import ran a sync");
  const families = JSON.parse(r.out);
  assert.deepEqual(families.map((f) => f.id), [...MIRRORED_FAMILIES]);
  for (const f of families) {
    assert.equal(f.dir, f.id);
    assert.equal(f.enabled, undefined, "no family is parked as disabled: a switch away from replacing a folder");
  }
  const owned = JSON.parse(read(PACKAGE_ROOT, "skills.manifest.json")).ownedFamilies.map((f) => f.dir);
  for (const f of families) assert.ok(!owned.includes(f.dir), `${f.dir} is an owned folder`);
  assert.ok(!families.some((f) => f.id === "frappe"), "the old mirrored frappe entry is gone");
});

test("a family that is not a mirrored family's own folder is refused, whatever FAMILIES says", () => {
  const pkg = syncPackage({ ...OWNED });
  const src = source({ "frappe-framework/SKILL.md": skillMd("frappe-framework") });
  const r = inChild(pkg, `
    const manifest = manifestLib.loadManifest(${JSON.stringify(pkg)});
    const fake = [{ id: "frappe", dir: "frappe", match: () => true }, { id: "devops", dir: "stacks", match: () => true }, { id: "devops", dir: "lib", match: () => true }, { id: "extra", dir: "extra", match: () => true }];
    const plan = sync.planSync({ root: ${JSON.stringify(pkg)}, source: ${JSON.stringify(src)}, manifest, families: fake });
    // a manifest that could never be loaded from disk: it owns a mirrored family's folder
    const owning = { ...manifest, ownedFamilies: [...manifest.ownedFamilies, { id: "mine", dir: "devops", router: "references/mine.md", source: "repo" }] };
    const real = sync.planSync({ root: ${JSON.stringify(pkg)}, source: ${JSON.stringify(src)}, manifest: owning });
    console.log(JSON.stringify({ stop: plan.stop, plans: plan.plans.length, owned: real.stop, ownedPlans: real.plans.map((p) => p.fam.id) }));`);
  assert.equal(r.status, 0, r.err);
  const { stop, plans, owned, ownedPlans } = JSON.parse(r.out);
  assert.equal(plans, 0);
  assert.equal(stop.length, 4);
  assert.match(stop[0], /frappe\/ is not a mirrored family's folder/);
  assert.match(stop[1], /stacks\/ is not a mirrored family's folder/);
  assert.match(stop[2], /lib\/ is not a mirrored family's folder/);
  assert.match(stop[3], /extra\/ is not a mirrored family's folder/);
  assert.equal(owned.length, 1);
  assert.match(owned[0], /devops\/ is not a mirrored family's folder/);
  assert.deepEqual(ownedPlans, ["programming", "databases"]);
});

// ---------------------------------------------------------------- the install that runs it unattended

/** A COPY of `bin/postinstall.mjs` beside a copy of the sync, run with a made-up home. */
function postinstall(files, skills) {
  const pkg = syncPackage(files);
  mkdirSync(path.join(pkg, "bin"), { recursive: true });
  cpSync(path.join(PACKAGE_ROOT, "bin", "postinstall.mjs"), path.join(pkg, "bin", "postinstall.mjs"));
  const home = tempDir("phd-home-");
  if (skills) writeTree(path.join(home, ".claude", "skills"), skills);
  const r = spawnSync(process.execPath, [path.join(pkg, "bin", "postinstall.mjs")], { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home }, cwd: pkg, encoding: "utf8", timeout: 60_000 });
  return { pkg, status: r.status, out: r.stdout, err: r.stderr };
}

test("an install refreshes the families, says in one line when the sync refused, and never fails for it", () => {
  const fresh = postinstall({}, { "alpha-devops/SKILL.md": skillMd("alpha-devops") });
  assert.equal(fresh.status, 0, fresh.err);
  assert.ok(existsSync(path.join(fresh.pkg, "devops", "alpha-devops", "SKILL.md")));
  assert.match(fresh.out, / {2}1 skills bundled in total\./);

  const files = { "devops/mine-devops/SKILL.md": skillMd("mine-devops", "Written here."), "devops/mine-devops/.authored": "" };
  const clash = postinstall(files, { "mine-devops/SKILL.md": skillMd("mine-devops", "Someone else's.") });
  assert.equal(clash.status, 0, "a refused sync must not fail an install");
  assert.match(clash.out, / {2}skill families not refreshed, the shipped copies stay: name collision: mine-devops is authored in this package/);
  assert.match(read(clash.pkg, "devops", "mine-devops", "SKILL.md"), /Written here\./);

  const none = postinstall(files, null);
  assert.equal(none.status, 0);
  assert.ok(!/skill families|bundled in total/.test(none.out), "no skills folder: the sync is not even started");
  assert.match(none.out, /the-phd-engineer installed/);
});

// ---------------------------------------------------------------- the package as committed

test("the committed routers and records are what the sync writes from the bundled folders", () => {
  const pkg = syncPackage({}, { manifest: JSON.parse(read(PACKAGE_ROOT, "skills.manifest.json")) });
  for (const fam of MIRRORED_FAMILIES) cpSync(path.join(PACKAGE_ROOT, fam), path.join(pkg, fam), { recursive: true });
  mkdirSync(path.join(pkg, "stacks"), { recursive: true });
  const r = runSync(pkg, ["--from-package"]);
  assert.equal(r.status, 0, r.err);
  // the footer's two lines hold the day and where the copy came from; everything above them must match
  const body = (text) => text.split("\n").slice(0, -3).join("\n");
  for (const router of ["devops-skills.md", "programming-skills.md", "database-skills.md"]) {
    assert.equal(body(read(PACKAGE_ROOT, "references", router)), body(read(pkg, "references", router)), `references/${router} was edited by hand or is out of date: run \`node scripts/sync-skills.mjs --from-package\``);
  }
  for (const fam of MIRRORED_FAMILIES) {
    assert.equal(read(PACKAGE_ROOT, fam, ".mirrored.json"), read(pkg, fam, ".mirrored.json"), `${fam}/.mirrored.json`);
    const names = recorded(PACKAGE_ROOT, fam);
    const folders = Object.keys(snapshot(path.join(PACKAGE_ROOT, fam))).filter((k) => /^[^/]+\/$/.test(k)).map((k) => k.slice(0, -1));
    assert.deepEqual(names, folders, `${fam}: every bundled folder is recorded as the sync's (or carries .authored and is listed in the manifest)`);
  }
});
