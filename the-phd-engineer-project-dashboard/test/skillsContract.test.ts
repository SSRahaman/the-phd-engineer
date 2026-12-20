import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  EMPTY_SHA256, MANIFEST_SCHEMA, MB, RESERVED_SKILL_NAMES, SEQ_MAX, SKILL_ERROR_STATUS, SKILL_ERROR_TEXT,
  SKILL_FLAGS, SKILL_LIMITS, SKILL_MARKER_FILE, SKILL_NAME_RE, SkillError, UPLOAD_ID_RE,
  canonicalManifest, checkManifestFiles, checkSkillName, checkSkillPath, cleanTags, compareCodePoints,
  diffFiles, hasLoadCommand, ingestSkip, isSha256, isScriptPath, isTextPath, liteSkips, parseManifest,
  partsOf, publishesAtOnce, standardChecks, seqId, skillBlobKey, skillError, skillManifestKey, skillPathKey,
  skillStagingKey, skillStagingListKey, skillStagingPrefix, versionLabel, wrapperFolder,
  type SkillErrorCode, type SkillFile, type SkillFlag,
} from "../src/lib/skills/contract";
import {
  LIMITS as DOC_LIMITS, RESERVED_SKILL_NAMES as DOC_RESERVED, SKILL_NAME_RE as DOC_SKILL_NAME_RE,
} from "../src/lib/docs/contract";
import { MAX_JSON_BODY, MAX_UPLOAD_BODY } from "../src/lib/auth/policy";
import { checkSkillMd } from "../src/lib/skills/content";

/*
  The skills-library CONTRACT (src/lib/skills/contract.ts), run against the shared vectors in
  test/fixtures/skill-contract.json. Pure: no store, no network.

  >>> WHY the vectors live in JSON and not in this file: the agent (the-phd-engineer/lib/skillPaths.mjs)
  keeps its own copy of the name, path, ingest and manifest rules and runs the SAME file, so the two
  sides cannot drift without one of the two test suites going red. A device that computed another
  digest for the same folder would upload a "new version" on every push.
*/

interface Fixture {
  names: { in: unknown; ok: boolean; code?: string; note?: string }[];
  paths: { in: unknown; ok: boolean; path?: string; pathKey?: string; note?: string }[];
  ingest: { in: string; skip: string | null }[];
  wrapper: { paths: string[]; folder: string; note?: string }[];
  kinds: { path: string; text: boolean; script: boolean }[];
  order: string[][];
  manifests: { name: string; files: SkillFile[]; canonical: string; digest: string }[];
  manifestErrors: { note: string; files: unknown; code: string }[];
  loadCommand: { md: string; runs: boolean; note?: string }[];
  skillMd: { name: string; md: string; fill?: [string, number]; reasons: string[]; agentDefers?: boolean; note?: string }[];
  labels: { raw: unknown; seq: number; label: string }[];
  keys: {
    blob: { sha256: string; key: string }[];
    manifest: { digest: string; key: string }[];
    staging: { uploadId: string; sha256: string; part?: number; key: string }[];
    badUploadIds: string[];
    seq: { seq: number; id: string }[];
    badSeq: number[];
  };
}

const F = JSON.parse(readFileSync(new URL("./fixtures/skill-contract.json", import.meta.url), "utf8")) as Fixture;
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const A = "a".repeat(64);
const B = "b".repeat(64);
const md = (size = 10): SkillFile => ({ path: "SKILL.md", size, sha256: A });

// ───────────────────────────────────────────────────────────── the frozen numbers

test("limits: the numbers other files depend on have not moved", () => {
  // >>> WHY pin them: the deploy script, the body guard and the agent each repeat some of these.
  assert.equal(SKILL_LIMITS.fileBytes, 512_000_000);
  assert.equal(SKILL_LIMITS.defaultSkillMb, 2_000);
  assert.equal(SKILL_LIMITS.defaultQuotaMb, 20_480);
  assert.equal(SKILL_LIMITS.filesPerSkill, 5_000);
  assert.equal(SKILL_LIMITS.partBytes, 8_000_000);
  assert.equal(SKILL_LIMITS.directBytes, 8_000_000);
  assert.equal(SKILL_LIMITS.versionsKept, 50);
  assert.equal(MANIFEST_SCHEMA, "phd-skill-manifest/1");
  assert.equal(SKILL_MARKER_FILE, ".phd-skill.json");
  assert.equal(SEQ_MAX, 999_999);
});

test("limits: a one-request zip and a text request fit the request limits the proxy enforces", () => {
  assert.equal(SKILL_LIMITS.zipBytes, MAX_UPLOAD_BODY, "zipBytes must equal MAX_UPLOAD_BODY");
  assert.equal(SKILL_LIMITS.textRequestBytes, MAX_JSON_BODY, "textRequestBytes must equal MAX_JSON_BODY");
  // a part travels as a raw upload body
  assert.ok(SKILL_LIMITS.partBytes <= MAX_UPLOAD_BODY);
  // the largest file must fit the 9,999 parts a staging key can name
  assert.ok(partsOf(SKILL_LIMITS.fileBytes) <= 9_999);
});

test("limits: SKILL.md and description bounds equal the docs contract's (one meaning of 'a valid skill')", () => {
  assert.equal(SKILL_LIMITS.skillMdBytes, DOC_LIMITS.skillMdBytes);
  assert.equal(SKILL_LIMITS.descriptionChars, DOC_LIMITS.skillDescriptionChars);
  assert.equal(SKILL_LIMITS.pathChars, DOC_LIMITS.pathChars);
  assert.equal(SKILL_LIMITS.pathSegments, DOC_LIMITS.pathSegments);
  assert.equal(SKILL_LIMITS.segmentChars, DOC_LIMITS.segmentChars);
});

test("EMPTY_SHA256 is the SHA-256 of no bytes", () => {
  assert.equal(EMPTY_SHA256, sha256(""));
});

// ───────────────────────────────────────────────────────────── errors

test("errors: every code has a 4xx status and a plain message", () => {
  const codes = Object.keys(SKILL_ERROR_STATUS) as SkillErrorCode[];
  assert.ok(codes.length >= 19);
  for (const code of codes) {
    const status = SKILL_ERROR_STATUS[code];
    assert.ok(status >= 400 && status < 500, `${code} → ${status}`);
    assert.ok(SKILL_ERROR_TEXT[code].length > 10, `${code} has no text`);
  }
});

test("errors: SkillError carries status, code and extra; body() is the wire shape", () => {
  const e = skillError("incomplete", undefined, { missing: [{ sha256: A, size: 3 }] });
  assert.ok(e instanceof SkillError && e instanceof Error);
  assert.equal(e.status, 409);
  assert.deepEqual(e.body(), { missing: [{ sha256: A, size: 3 }], error: SKILL_ERROR_TEXT.incomplete, code: "incomplete" });
  // extra can never overwrite error or code
  const forged = new SkillError(400, "bad_path", "real", { path: "x" } as never);
  assert.equal(forged.body().error, "real");
});

// ───────────────────────────────────────────────────────────── names

test("names: the same expression and reserved list as the docs contract", () => {
  assert.equal(SKILL_NAME_RE.source, DOC_SKILL_NAME_RE.source);
  assert.equal(SKILL_NAME_RE.flags, DOC_SKILL_NAME_RE.flags);
  assert.deepEqual([...RESERVED_SKILL_NAMES], [...DOC_RESERVED]);
});

test("names: every vector", () => {
  assert.ok(F.names.length >= 20);
  for (const v of F.names) {
    const r = checkSkillName(v.in);
    const label = `${JSON.stringify(v.in)}${v.note ? ` — ${v.note}` : ""}`;
    assert.equal(r.ok, v.ok, label);
    if (r.ok) assert.equal(r.name, v.in, label);
    else assert.equal(r.code, v.code, label);
  }
});

// ───────────────────────────────────────────────────────────── paths

test("paths: every vector", () => {
  assert.ok(F.paths.length >= 55, `only ${F.paths.length} vectors`);
  for (const v of F.paths) {
    const r = checkSkillPath(v.in);
    const label = `${JSON.stringify(v.in)}${v.note ? ` — ${v.note}` : ""}`;
    assert.equal(r.ok, v.ok, label);
    if (r.ok) {
      assert.equal(r.path, v.path, label);
      assert.equal(r.pathKey, v.pathKey, label);
      assert.deepEqual(r.segments, r.path.split("/"), label);
    } else {
      assert.equal(r.code, "bad_path", label);
      assert.ok(r.message.length > 10, label);
    }
  }
});

test("paths: a refusal never echoes a control or invisible character", () => {
  for (const v of F.paths) {
    const r = checkSkillPath(v.in);
    if (r.ok) continue;
    assert.ok(!/[\u0000-\u001f\u007f​-‏‪-‮﻿]/.test(r.message), JSON.stringify(v.in));
  }
});

test("paths: the length bounds are exact", () => {
  const seg120 = "s".repeat(120);
  assert.equal(checkSkillPath(`${seg120}.md`.slice(0, 120)).ok, true);
  assert.equal(checkSkillPath("s".repeat(121)).ok, false);
  // 512 characters in 5 segments: 4 × (101 + "/") + 104
  const p512 = `${"a".repeat(101)}/${"b".repeat(101)}/${"c".repeat(101)}/${"d".repeat(101)}/${"e".repeat(104)}`;
  assert.equal(p512.length, 512);
  assert.equal(checkSkillPath(p512).ok, true);
  assert.equal(checkSkillPath(p512 + "f").ok, false);
  // a megabyte of junk is refused before it is normalised
  assert.equal(checkSkillPath("x".repeat(1_000_000)).ok, false);
});

test("paths: the key folds case without a locale (the Turkish dotless i stays itself)", () => {
  assert.equal(skillPathKey("DOCS/Guide.MD"), "docs/guide.md");
  assert.equal(skillPathKey("I"), "i");
  assert.notEqual(skillPathKey("ı"), "i");
});

test("ingest: every vector; a kept path is one checkSkillPath accepts and a skipped one it refuses", () => {
  for (const v of F.ingest) {
    assert.equal(ingestSkip(v.in), v.skip, v.in);
    assert.equal(checkSkillPath(v.in).ok, v.skip === null, `checkSkillPath disagrees on ${v.in}`);
  }
});

test("wrapper: every vector", () => {
  for (const v of F.wrapper) {
    assert.equal(wrapperFolder(v.paths), v.folder, `${JSON.stringify(v.paths)}${v.note ? ` — ${v.note}` : ""}`);
  }
});

test("kinds: text and script are decided by name alone", () => {
  for (const v of F.kinds) {
    assert.equal(isTextPath(v.path), v.text, `isTextPath ${v.path}`);
    assert.equal(isScriptPath(v.path), v.script, `isScriptPath ${v.path}`);
  }
  // every script is also text: the review screen can always show it
  for (const v of F.kinds) if (v.script) assert.ok(v.text, v.path);
});

// ───────────────────────────────────────────────────────────── order, manifests, digests

test("order: code point order, not UTF-16 order", () => {
  for (const list of F.order) {
    const shuffled = [...list].reverse();
    assert.deepEqual(shuffled.sort(compareCodePoints), list);
  }
  // the case that differs: an emoji is two UTF-16 units starting 0xD83D, which is below 0xFF5E
  const pair = F.order[1];
  assert.deepEqual([...pair].sort(), [...pair].reverse(), "the fixture must hold a pair the built-in sort gets wrong");
  assert.equal(compareCodePoints("a", "a"), 0);
  assert.equal(compareCodePoints("a", "ab"), -1);
  assert.equal(compareCodePoints("ab", "a"), 1);
  assert.equal(compareCodePoints("", ""), 0);
});

test("manifests: canonical bytes and digest for every vector, whatever order the files come in", () => {
  assert.ok(F.manifests.length >= 2);
  for (const m of F.manifests) {
    const checked = checkManifestFiles(m.files);
    assert.ok(checked.ok, `${m.name}: ${checked.ok ? "" : checked.message}`);
    const canonical = canonicalManifest(m.name, checked.files);
    assert.equal(canonical, m.canonical, m.name);
    assert.equal(sha256(Buffer.from(canonical, "utf8")), m.digest, m.name);
    assert.equal(canonicalManifest(m.name, [...m.files].reverse()), m.canonical, `${m.name} reversed`);
    // and it reads back
    const back = parseManifest(canonical);
    assert.equal(back.name, m.name);
    assert.deepEqual(back.files, checked.files);
    assert.equal(checked.bytes, m.files.reduce((n, f) => n + f.size, 0));
  }
});

test("manifests: the digest changes when a byte of any file, a path or the name changes", () => {
  const base = [md(), { path: "a.md", size: 1, sha256: B }];
  const d = (name: string, files: SkillFile[]) => sha256(canonicalManifest(name, files));
  const d0 = d("x", base);
  assert.notEqual(d0, d("y", base));
  assert.notEqual(d0, d("x", [md(), { path: "a.md", size: 1, sha256: A }]));
  assert.notEqual(d0, d("x", [md(), { path: "b.md", size: 1, sha256: B }]));
  assert.notEqual(d0, d("x", [md(11), { path: "a.md", size: 1, sha256: B }]));
});

test("manifests: a path cannot break out of the canonical JSON", () => {
  // a quote is the one JSON-significant character a path may hold... and it may not (FORBIDDEN);
  // a backslash is refused too. So the only escaping JSON.stringify ever does is for nothing at all.
  assert.equal(checkSkillPath('a".md').ok, false);
  assert.equal(checkSkillPath("a\\.md").ok, false);
  const c = canonicalManifest("x", [md(), { path: "it's fine.md", size: 1, sha256: B }]);
  assert.equal(JSON.parse(c).files[1].path, "it's fine.md");
});

test("manifests: every error vector", () => {
  assert.ok(F.manifestErrors.length >= 15);
  const fill = (v: unknown): unknown => JSON.parse(JSON.stringify(v).replaceAll("<EMPTY>", EMPTY_SHA256));
  for (const v of F.manifestErrors) {
    const r = checkManifestFiles(fill(v.files));
    assert.equal(r.ok, false, v.note);
    if (!r.ok) assert.equal(r.code, v.code, v.note);
  }
});

test("manifests: the file count and the per-version limit", () => {
  const many: SkillFile[] = [md()];
  for (let i = 0; i < SKILL_LIMITS.filesPerSkill - 1; i++) many.push({ path: `f/${i}.md`, size: 1, sha256: B });
  assert.equal(checkManifestFiles(many).ok, true, "exactly the limit is fine");
  const over = checkManifestFiles([...many, { path: "one-more.md", size: 1, sha256: B }]);
  assert.ok(!over.ok && over.code === "too_many");
  // the limit in force is the caller's (config), not the default
  const small = checkManifestFiles([md(10), { path: "a.bin", size: 5 * MB, sha256: B }], 5 * MB);
  assert.ok(!small.ok && small.code === "too_large");
  assert.equal(checkManifestFiles([md(10), { path: "a.bin", size: 5 * MB - 10, sha256: B }], 5 * MB).ok, true);
});

test("manifests: parseManifest refuses anything that is not the stored shape", () => {
  for (const bad of ["", "nope", "null", "[]", '{"schema":"other/1","name":"x","files":[]}',
    `{"schema":"${MANIFEST_SCHEMA}","name":"x","files":[{"path":"a","size":"1","sha256":"${A}"}]}`,
    `{"schema":"${MANIFEST_SCHEMA}","name":"x","files":[{"path":"a","size":1,"sha256":"zz"}]}`]) {
    assert.throws(() => parseManifest(bad), SkillError, bad);
  }
});

test("diffFiles: added, changed and removed, each sorted", () => {
  const from = [md(), { path: "b.md", size: 1, sha256: A }, { path: "gone.md", size: 1, sha256: A }, { path: "also-gone.md", size: 1, sha256: A }];
  const to = [md(), { path: "b.md", size: 2, sha256: B }, { path: "z-new.md", size: 1, sha256: A }, { path: "a-new.md", size: 1, sha256: A }];
  assert.deepEqual(diffFiles(from, to), { added: ["a-new.md", "z-new.md"], changed: ["b.md"], removed: ["also-gone.md", "gone.md"] });
  assert.deepEqual(diffFiles([], to).added.length, 4);
  assert.deepEqual(diffFiles(to, to), { added: [], changed: [], removed: [] });
});

// ───────────────────────────────────────────────────────────── keys and ids

test("keys: blobs, manifests, staging and sequence ids", () => {
  for (const v of F.keys.blob) assert.equal(skillBlobKey(v.sha256), v.key);
  for (const v of F.keys.manifest) assert.equal(skillManifestKey(v.digest), v.key);
  for (const v of F.keys.staging) {
    assert.equal(skillStagingKey(v.uploadId, v.sha256, v.part), v.key);
    assert.ok(v.key.startsWith(skillStagingPrefix(v.uploadId)));
    assert.equal(skillStagingListKey(v.uploadId), `skills/staging/${v.uploadId}/files.json`);
  }
  for (const v of F.keys.seq) assert.equal(seqId(v.seq), v.id);
  for (const bad of F.keys.badSeq) assert.throws(() => seqId(bad), SkillError, String(bad));
});

test("keys: nothing but a real SHA-256 or upload id ever becomes part of a bucket key", () => {
  // >>> WHY: these strings come from a request. `../` in one would name another object.
  for (const bad of ["", "abc", "A".repeat(64), "../" + "a".repeat(61), "a".repeat(63) + "/", "a".repeat(65)]) {
    assert.equal(isSha256(bad), false, bad);
    assert.throws(() => skillBlobKey(bad), SkillError, bad);
    assert.throws(() => skillManifestKey(bad), SkillError, bad);
    assert.throws(() => skillStagingKey("V1StGXR8_Z5jdHi6B-myT", bad), SkillError, bad);
  }
  for (const bad of F.keys.badUploadIds) {
    assert.equal(UPLOAD_ID_RE.test(bad), false, bad);
    assert.throws(() => skillStagingPrefix(bad), SkillError, bad);
    assert.throws(() => skillStagingKey(bad, A), SkillError, bad);
  }
  for (const part of [0, -1, 1.5, 10_000]) {
    assert.throws(() => skillStagingKey("V1StGXR8_Z5jdHi6B-myT", A, part), SkillError, String(part));
  }
});

test("partsOf: how a file is split", () => {
  assert.equal(partsOf(0), 0);
  assert.equal(partsOf(1), 1);
  assert.equal(partsOf(8 * MB), 1);
  assert.equal(partsOf(8 * MB + 1), 2);
  assert.equal(partsOf(512 * MB), 64);
  assert.equal(partsOf(10, 3), 4);
});

test("labels: every vector", () => {
  for (const v of F.labels) assert.equal(versionLabel(v.raw, v.seq), v.label, JSON.stringify(v.raw));
});

// ───────────────────────────────────────────────────────────── review and publish

test("hasLoadCommand: every vector", () => {
  assert.ok(F.loadCommand.length >= 10);
  for (const v of F.loadCommand) {
    assert.equal(hasLoadCommand(v.md), v.runs, `${JSON.stringify(v.md)}${v.note ? ` — ${v.note}` : ""}`);
  }
});

test("checkSkillMd: every vector, every reason in order and in its words (the agent checks the same before a push sends anything)", () => {
  assert.ok(F.skillMd.length >= 10);
  for (const v of F.skillMd) {
    const md = v.fill ? v.md.replace("<FILL>", v.fill[0].repeat(v.fill[1])) : v.md;
    const r = checkSkillMd(v.name, Buffer.from(md, "utf8"));
    assert.deepEqual(r.ok ? [] : r.reasons, v.reasons, `${JSON.stringify(v.md.slice(0, 80))}${v.note ? ` — ${v.note}` : ""}`);
  }
});

test("publish: only the OWNER's own upload with nothing to review is published at once", () => {
  const flags = Object.keys(SKILL_FLAGS) as SkillFlag[];
  assert.deepEqual(flags.sort(), ["commands", "hooks", "links", "noindex", "scripts", "secret", "tools"]);
  const OWNER = true, MEMBER = false;
  assert.equal(publishesAtOnce("you", [], OWNER), true);
  for (const soft of ["scripts", "noindex", "links"] as SkillFlag[]) {
    assert.equal(SKILL_FLAGS[soft].blocks, false);
    assert.equal(publishesAtOnce("you", [soft], OWNER), true, `${soft} is noted, never held back`);
  }
  for (const f of ["tools", "hooks", "commands", "secret"] as SkillFlag[]) {
    assert.equal(publishesAtOnce("you", [f], OWNER), false, f);
    assert.equal(publishesAtOnce("you", ["scripts", f], OWNER), false, f);
  }
  // >>> RULE (the owner, 19 Dec 2026): a team member's upload is a request. It waits for the owner
  // even when nothing in it needs a look — "admin will approve the skill update request".
  assert.equal(publishesAtOnce("you", [], MEMBER), false);
  for (const f of flags) assert.equal(publishesAtOnce("you", [f], MEMBER), false, f);
  // >>> RULE (the security core): nothing a token sends is ever published by arriving — not even
  // a token the owner made (`whoFor` never calls a token the owner; this is the second lock).
  for (const owner of [OWNER, MEMBER]) {
    assert.equal(publishesAtOnce("ai", [], owner), false);
    for (const f of flags) assert.equal(publishesAtOnce("ai", [f], owner), false, f);
  }
});

test("the standard checks: every rule is listed, passed or 'look at this', in one order and one wording", () => {
  const clean = standardChecks({ flags: [], note: "Added the caching topic, from the Next.js docs" }, false);
  assert.deepEqual(clean.map((c) => c.id), ["skill-md", "tools", "hooks", "commands", "secret", "scripts", "noindex", "links", "note"]);
  assert.ok(clean.every((c) => c.ok && !c.blocks), "a clean version passes every line");
  assert.ok(clean.every((c) => c.label && c.text.endsWith(".")), "each line is a sentence a reviewer can read");

  const risky = standardChecks({ flags: ["tools", "secret", "scripts", "links"], note: "  ", missingLinks: ["topics/a.md", "topics/b.md", "c.md", "d.md", "e.md", "f.md", "g.md"] }, false);
  const by = Object.fromEntries(risky.map((c) => [c.id, c]));
  assert.deepEqual(risky.filter((c) => !c.ok).map((c) => c.id), ["tools", "secret", "scripts", "links", "note"]);
  assert.deepEqual(risky.filter((c) => c.blocks).map((c) => c.id), ["tools", "secret"], "only these keep it out of 'Update all'");
  assert.equal(by.tools.text, SKILL_FLAGS.tools.text);
  assert.match(by.links.text, /Not found: topics\/a\.md, topics\/b\.md, c\.md, d\.md, e\.md and 2 more\.$/);
  assert.match(by.note.text, /^Nothing says what changed/);
  assert.equal(by.hooks.ok, true);

  // A new skill has nothing to compare with: a missing note is not a thing to look at.
  const first = standardChecks({ flags: [], note: "" }, true);
  assert.equal(first.find((c) => c.id === "note")!.ok, true);
  assert.match(first.find((c) => c.id === "note")!.text, /^A new skill/);
});

test("liteSkips: SKILL.md always comes down; other files only up to the lite bound", () => {
  assert.equal(liteSkips({ path: "SKILL.md", size: 100_000, sha256: A }), false);
  assert.equal(liteSkips({ path: "a.md", size: SKILL_LIMITS.liteFileBytes, sha256: A }), false);
  assert.equal(liteSkips({ path: "a.md", size: SKILL_LIMITS.liteFileBytes + 1, sha256: A }), true);
});

test("cleanTags: lower-case, unique, bounded; anything else is refused whole", () => {
  assert.deepEqual(cleanTags(["GCP", " devops ", "gcp"]), ["gcp", "devops"]);
  assert.deepEqual(cleanTags([]), []);
  assert.equal(cleanTags("gcp"), null);
  assert.equal(cleanTags(["has space"]), null);
  assert.equal(cleanTags(["<b>"]), null);
  assert.equal(cleanTags([7]), null);
  assert.equal(cleanTags(["x".repeat(33)]), null);
  assert.equal(cleanTags(Array.from({ length: 13 }, (_, i) => `t${i}`)), null);
});
