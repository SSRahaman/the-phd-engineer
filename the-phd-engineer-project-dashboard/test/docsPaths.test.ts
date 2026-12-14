import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BLOCK_BEGIN, BLOCK_BEGIN_RE, BLOCK_END, CLAUDE_PATH_MESSAGE, DOC_ERROR_STATUS, DOC_ERROR_TEXT, DocError,
  GENERATED_SKILL_PATH, LIMITS, MARKERS, RESERVED_SKILL_NAMES, SKILL_FILE_EXTENSIONS, SKILL_NAME_RE,
  claudeFileMaxBytes, defaultDocsPolicy, docError, hasClaudeSegment, holdsProtected, isGenerated,
  isManagedClaudePath, isPolicyGlob, isProtected, managedBlockRe, pathKeyOf, scopeOf,
  type DocErrorCode, type ScopeList,
} from "../src/lib/docs/contract";
import { ancestorsOf, checkDocPath, cleanDocPath, isWithin, parentOf } from "../src/lib/docs/paths";
import { MAX_JSON_BODY, MAX_UPLOAD_BODY } from "../src/lib/auth/policy";

/*
  The docs CONTRACT (src/lib/docs/contract.ts) and the path rules (paths.ts), run against the shared
  vectors in test/fixtures/. Pure: no store, no network.

  >>> WHY the vectors live in JSON and not in this file: the agent (the-phd-engineer/lib/claudePaths.mjs)
  keeps its own copy of the .claude shape rules and runs the SAME file, so the two sides cannot drift
  without one of the two test suites going red.
*/

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

interface PathVector {
  rule: string;
  in: unknown;
  ok: boolean;
  folder?: boolean;
  read?: boolean;
  scopes?: ScopeList;
  note?: string;
  path?: string;
  pathKey?: string;
  code?: string;
  scope?: string | null;
  managed?: boolean;
  generated?: boolean;
  protected?: boolean;
}
interface PathFixture { scopes: ScopeList; sameKey: [string, string][]; differentKey: [string, string][]; vectors: PathVector[] }

const P = fixture("docs-paths.json") as PathFixture;
const label = (v: PathVector) => `[${v.rule}] ${JSON.stringify(v.in)}${v.folder ? " (folder)" : ""}${v.read ? " (read)" : ""}${v.note ? ` — ${v.note}` : ""}`;

// ───────────────────────────────────────────────────────────── the path vectors

test("docs-paths.json: at least 60 vectors, covering every rule of SPEC 2.3 plus NFC and the Turkish I", () => {
  assert.ok(P.vectors.length >= 60, `only ${P.vectors.length} vectors`);
  for (const rule of ["1", "2", "3", "4", "5", "6", "7", "nfc", "turkish", "order"]) {
    assert.ok(P.vectors.some((v) => v.rule === rule), `no vector for rule ${rule}`);
  }
  for (const code of ["bad_path", "reserved", "claude_path"]) {
    assert.ok(P.vectors.some((v) => v.code === code), `no vector refused with ${code}`);
  }
  for (const v of P.vectors) {
    if (v.ok) assert.ok(typeof v.path === "string" && typeof v.pathKey === "string", `ok vector needs path + pathKey: ${label(v)}`);
    else assert.ok(["bad_path", "reserved", "claude_path"].includes(v.code ?? ""), `refused vector needs a path code: ${label(v)}`);
  }
});

test("every path vector gives the stated result", () => {
  for (const v of P.vectors) {
    const scopes = v.scopes ?? P.scopes;
    const r = checkDocPath(v.in, { folder: v.folder, scopes: v.read ? undefined : scopes });
    if (v.ok) {
      assert.ok(r.ok, `expected ok, got ${r.ok ? "" : `${r.code}: ${r.message}`} for ${label(v)}`);
      assert.equal(r.path, v.path, label(v));
      assert.equal(r.pathKey, v.pathKey, label(v));
      assert.deepEqual(r.segments, v.path!.split("/"), label(v));
    } else {
      assert.ok(!r.ok, `expected ${v.code}, got ok for ${label(v)}`);
      assert.equal(r.code, v.code, `${label(v)} — ${r.message}`);
      assert.ok(r.message.length > 10, `a refusal says why: ${label(v)}`);
    }
  }
});

test("every .claude flag in the vectors matches scopeOf / isManagedClaudePath / isGenerated / isProtected", () => {
  let checked = 0;
  for (const v of P.vectors) {
    if (!v.ok || !("managed" in v)) continue;
    const scopes = v.scopes ?? P.scopes;
    const path = v.path!;
    const kind = v.folder ? "folder" : "file";
    assert.equal(scopeOf(path, scopes), v.scope, `scopeOf ${label(v)}`);
    assert.equal(isManagedClaudePath(path, scopes, kind), v.managed, `isManagedClaudePath ${label(v)}`);
    assert.equal(isGenerated(path, scopes), v.generated, `isGenerated ${label(v)}`);
    assert.equal(isProtected(path, scopes), v.protected, `isProtected ${label(v)}`);
    checked++;
  }
  assert.ok(checked >= 20, `only ${checked} vectors carry flags`);
});

test("cleanDocPath throws DocError(400, code) with the same message checkDocPath gives", () => {
  for (const v of P.vectors.filter((x) => !x.ok)) {
    const scopes = v.read ? undefined : v.scopes ?? P.scopes;
    const r = checkDocPath(v.in, { folder: v.folder, scopes });
    assert.throws(() => cleanDocPath(v.in, { folder: v.folder, scopes }), (e: unknown) => {
      assert.ok(e instanceof DocError, label(v));
      assert.equal(e.status, 400);
      assert.equal(e.code, v.code);
      assert.equal(e.message, r.ok ? "" : r.message);
      assert.deepEqual(e.body(), { error: e.message, code: v.code });
      return true;
    });
  }
  assert.deepEqual(cleanDocPath("docs/A.md"), { path: "docs/A.md", pathKey: "docs/a.md", segments: ["docs", "A.md"] });
});

test("case collisions: names that differ only by case (or by NFC form) share one key; others do not", () => {
  for (const [a, b] of P.sameKey) assert.equal(cleanDocPath(a).pathKey, cleanDocPath(b).pathKey, `${a} vs ${b}`);
  for (const [a, b] of P.differentKey) assert.notEqual(cleanDocPath(a).pathKey, cleanDocPath(b).pathKey, `${a} vs ${b}`);
  assert.equal(pathKeyOf("Docs/\u0130.md"), "docs/i\u0307.md", "never locale-aware: no Turkish lower-casing rules");
});

test("claude_path messages: the spec's exact words for a bad shape; the folder named when it is not a scope", () => {
  const shape = checkDocPath(".claude/settings.json", { scopes: P.scopes });
  assert.ok(!shape.ok);
  assert.equal(shape.message, CLAUDE_PATH_MESSAGE);
  const notScope = checkDocPath("frontend/src/.claude/CLAUDE.md", { scopes: P.scopes });
  assert.ok(!notScope.ok && notScope.code === "claude_path");
  assert.match(notScope.message, /"frontend\/src\/" is not the project root or a confirmed sub-project/);
  assert.ok(notScope.message.endsWith(CLAUDE_PATH_MESSAGE));
});

test("a refusal for a control or invisible character never echoes the name back", () => {
  for (const bad of ["docs/a\u0000.md", "docs/\u202egnp.md", "docs/a\u2028b.md", "docs/a\udb40\udc41.md"]) {
    const r = checkDocPath(bad);
    assert.ok(!r.ok);
    assert.ok(!r.message.includes("gnp") && !r.message.includes("a\u2028b") && !/[\u0000\u202e\u2028]/.test(r.message), r.message);
  }
});

test("a huge input is refused before any work on it", () => {
  const r = checkDocPath("a/".repeat(200_000) + "x.md");
  assert.ok(!r.ok && r.code === "bad_path");
});

test("scopes may be plain paths, {key, path} or Part objects; read-only parts and the root are handled", () => {
  assert.equal(isManagedClaudePath("frontend/.claude/CLAUDE.md", ["frontend"]), true);
  assert.equal(isManagedClaudePath("frontend/.claude/CLAUDE.md", ["frontend/"]), true, "a trailing / on a scope is ignored");
  assert.equal(isManagedClaudePath("frontend/.claude/CLAUDE.md", [{ path: "frontend", readOnly: false }]), true);
  assert.equal(isManagedClaudePath("frontend/.claude/CLAUDE.md", [{ path: "frontend", readOnly: true }]), false);
  assert.equal(isManagedClaudePath(".claude/CLAUDE.md", []), true, "the root needs no listing");
  assert.equal(isManagedClaudePath(".claude/CLAUDE.md", [""]), true, "listing the root is harmless");
  assert.equal(scopeOf(".claude/CLAUDE.md", []), "", "the root scope is the empty string — test with !== null");
  assert.equal(scopeOf("docs/a.md", []), null);
  assert.equal(scopeOf("Frontend/.CLAUDE/x", [{ path: "frontend" }]), "frontend", "reported as the scope list spells it");
});

test("holdsProtected: a folder that holds a scope's .claude cannot be moved or deleted as a whole", () => {
  const scopes = P.scopes;
  for (const p of ["", "frontend", "apps", "apps/web", "apps/web/packages", ".claude", ".claude/skills", "backend/.claude/memory"]) {
    assert.equal(holdsProtected(p, scopes), true, p || "(root)");
  }
  for (const p of ["docs", "frontend/src", ".claude/skills/review", ".claude/memory/2026-12-14-x.md", "apps/frappe", "_conflicts"]) {
    assert.equal(holdsProtected(p, scopes), false, p);
  }
});

test("the generated skill path, reserved names and skill rules agree with each other", () => {
  const scopes: ScopeList = [];
  assert.ok(checkDocPath(GENERATED_SKILL_PATH, { scopes }).ok);
  assert.equal(isManagedClaudePath(GENERATED_SKILL_PATH, scopes), true);
  assert.equal(isGenerated(GENERATED_SKILL_PATH, scopes), true);
  assert.equal(isProtected(GENERATED_SKILL_PATH, scopes), true);
  assert.equal(scopeOf(GENERATED_SKILL_PATH, scopes), "");
  assert.deepEqual([...RESERVED_SKILL_NAMES], ["the-phd-engineer", "the-phd-engineer-cloud"]);
  for (const name of RESERVED_SKILL_NAMES) assert.match(name, SKILL_NAME_RE, "a reserved name is otherwise a valid name");
  assert.ok(GENERATED_SKILL_PATH.split("/").includes(RESERVED_SKILL_NAMES[1]));
  assert.equal(SKILL_NAME_RE.flags, "", "no g flag: test() keeps no state");
  assert.ok(SKILL_FILE_EXTENSIONS.includes("md") && !SKILL_FILE_EXTENSIONS.includes("png"));
  assert.equal(claudeFileMaxBytes(".claude/skills/x/SKILL.md"), LIMITS.skillMdBytes);
  assert.equal(claudeFileMaxBytes(".claude/skills/x/skill.md"), LIMITS.skillMdBytes, "any case");
  assert.equal(claudeFileMaxBytes(".claude/CLAUDE.md"), LIMITS.claudeFileBytes);
  assert.equal(claudeFileMaxBytes(".claude/skills/x/references/SKILL.md.bak"), LIMITS.claudeFileBytes);
});

test("hasClaudeSegment and the small path helpers", () => {
  assert.equal(hasClaudeSegment("frontend/.Claude/CLAUDE.md"), true);
  assert.equal(hasClaudeSegment("docs/.claude-notes.md"), false);
  assert.equal(parentOf("a/b/c.md"), "a/b");
  assert.equal(parentOf("c.md"), "");
  assert.deepEqual(ancestorsOf("a/b/c.md"), ["a", "a/b"]);
  assert.deepEqual(ancestorsOf("c.md"), []);
  assert.equal(isWithin("Docs/Dev/a.md", "docs/dev"), true);
  assert.equal(isWithin("docs/dev", "docs/dev"), true);
  assert.equal(isWithin("docs/developer/a.md", "docs/dev"), false, "a prefix of a NAME is not a folder");
  assert.equal(isWithin("anything", ""), true);
});

// ───────────────────────────────────────────────────────────── markers

test("the managed block: begin line, end line, and a fresh regex that removes every block", () => {
  assert.match(BLOCK_BEGIN, BLOCK_BEGIN_RE);
  assert.equal(BLOCK_BEGIN_RE.flags, "", "no g flag: test() keeps no state");
  assert.ok(BLOCK_BEGIN.includes(MARKERS.cloudBegin) && BLOCK_END.includes(MARKERS.cloudEnd));
  const block = `${BLOCK_BEGIN}\n# Acme (#proj1) — rules from The PhD Engineer\n\n@../.phd/SOP.md\n${BLOCK_END}\n`;
  const older = "<!-- phd:cloud:begin — older wording -->\nstale\n<!-- phd:cloud:end -->\n";
  const user = "\n## Notes for Claude in this scope\n\nKeep  two spaces and a trailing space \n";
  const text = block + user + older + "tail without a newline";
  const re = managedBlockRe();
  assert.equal(re.flags, "g");
  assert.equal(text.replace(re, ""), user + "tail without a newline", "text outside the blocks is kept byte for byte");
  assert.notEqual(managedBlockRe(), re, "a fresh regex each call (a shared g regex carries lastIndex)");
  const crlf = block.replace(/\n/g, "\r\n") + "mine\r\n";
  assert.equal(crlf.replace(managedBlockRe(), ""), "mine\r\n", "a CRLF checkout's block is found too");
  const lookalike = "<!-- phd:cloud:beginning -->\nx\n<!-- phd:cloud:end -->\n";
  assert.equal(lookalike.replace(managedBlockRe(), ""), lookalike, "a longer word is not the marker");
  assert.deepEqual(Object.keys(MARKERS).sort(), ["agentBegin", "agentEnd", "cloudBegin", "cloudEnd", "managedFlag", "partBegin", "partEnd", "settingsHook"]);
  assert.equal(MARKERS.managedFlag, "--phd-managed");
  assert.equal(MARKERS.settingsHook, "# phd-cloud");
});

// ───────────────────────────────────────────────────────────── limits, errors, policy

test("LIMITS are the numbers of SPEC 2.2, in the same decimal unit as the body limits", () => {
  assert.equal(LIMITS.textBytes, 2_000_000);
  assert.equal(LIMITS.uploadBytes, MAX_UPLOAD_BODY, "the raw upload cap is the proxy's upload body cap");
  assert.ok(LIMITS.textBytes * 2 < MAX_JSON_BODY, "a 2 MB text still fits a JSON body after escaping");
  assert.equal(LIMITS.claudeFileBytes, 256_000);
  assert.equal(LIMITS.skillMdBytes, 128_000);
  assert.equal(LIMITS.claudeScopeBytes, 2_000_000);
  assert.equal(LIMITS.filesPerProject, 10_000);
  assert.equal(LIMITS.defaultQuotaMb, 2048);
  assert.equal(LIMITS.versionsKept, 20);
  assert.equal(LIMITS.folderOpNodes, 2_000);
  assert.deepEqual([LIMITS.pathChars, LIMITS.pathSegments, LIMITS.segmentChars], [512, 16, 120]);
  assert.deepEqual([LIMITS.editsMin, LIMITS.editsMax, LIMITS.oldTextMin, LIMITS.oldTextMax], [1, 50, 1, 100_000]);
  assert.deepEqual([LIMITS.searchQueryMin, LIMITS.searchQueryMax, LIMITS.searchHits, LIMITS.searchFiles, LIMITS.searchBytes, LIMITS.searchPerMinute], [2, 200, 100, 2_000, 50_000_000, 30]);
  assert.equal(LIMITS.treeNodes, 5_000);
  assert.deepEqual([LIMITS.keepInRepoMax, LIMITS.policyGlobChars, LIMITS.movedMax], [50, 200, 2_000]);
});

test("every error code has a status and a plain message; DocError carries both to the wire", () => {
  const spec: DocErrorCode[] = [
    "bad_path", "reserved", "claude_path", "bad_edit", "sha_mismatch", "bad_policy", "bad_part",
    "not_found", "moved", "no_version", "exists", "parent_is_file", "version_conflict", "generated", "protected",
    "gone", "too_large", "quota", "claude_quota", "too_many", "not_text", "claude_content", "edit_no_match",
    "edit_ambiguous", "partial",
  ];
  for (const code of spec) assert.ok(code in DOC_ERROR_STATUS, `missing ${code}`);
  assert.deepEqual(Object.keys(DOC_ERROR_TEXT).sort(), Object.keys(DOC_ERROR_STATUS).sort());
  for (const [code, text] of Object.entries(DOC_ERROR_TEXT)) {
    assert.ok(text.length > 10, code);
    assert.doesNotMatch(text, /[\u{1F300}-\u{1FAFF}]/u, `no emoji in ${code}`);
  }
  const expect: Partial<Record<DocErrorCode, number>> = {
    bad_path: 400, not_found: 404, moved: 404, exists: 409, version_conflict: 409, gone: 410,
    too_large: 413, claude_quota: 413, not_text: 415, claude_content: 422, edit_ambiguous: 422, partial: 500,
  };
  for (const [code, status] of Object.entries(expect)) assert.equal(DOC_ERROR_STATUS[code as DocErrorCode], status, code);
  const e = docError("version_conflict", undefined, { current: null, code_hint: "pass baseVersion" });
  assert.equal(e.status, 409);
  assert.deepEqual(e.body(), { current: null, code_hint: "pass baseVersion", error: DOC_ERROR_TEXT.version_conflict, code: "version_conflict" });
  const forged = docError("claude_content", "Not saved.", { reasons: ["name reserved"], code: "exists" } as never);
  assert.equal(forged.body().code, "claude_content", "extra fields can never overwrite the code");
  assert.equal(DOC_ERROR_TEXT.generated, "This file is generated by the dashboard");
});

test("the default policy is fresh each time; policy globs follow SPEC 9.6", () => {
  const a = defaultDocsPolicy();
  a.keepInRepo.push("x");
  assert.deepEqual(defaultDocsPolicy(), { mode: "cloud", keepInRepo: [], claudeInGit: true, moved: [] });
  for (const g of ["docs/**", "*.pdf", "README.md", "design-docs/a b.md", "@scope/pkg/*.md", "v1+v2/?.md"]) assert.equal(isPolicyGlob(g), true, g);
  for (const g of ["", "/docs/**", "../x", "docs/../x", "a..b", "docs\\x", "x;rm", "a".repeat(201), 5, null]) assert.equal(isPolicyGlob(g), false, String(g));
  assert.equal(isPolicyGlob("a".repeat(200)), true);
});

test("purity: contract.ts imports nothing; paths.ts imports only the contract", () => {
  const read = (f: string) => readFileSync(new URL(`../src/lib/docs/${f}`, import.meta.url), "utf8");
  // statements only: the comments are allowed to SAY "server-only"
  const importStatement = /^\s*import\b|^\s*export\b[^;\n]*\bfrom\s*["']|\brequire\(|\bimport\(/m;
  assert.doesNotMatch(read("contract.ts"), importStatement);
  const imports = read("paths.ts").match(/\bfrom\s+"([^"]+)"/g) ?? [];
  assert.deepEqual(imports, ['from "./contract"']);
  assert.doesNotMatch(read("paths.ts"), /^\s*import\s*["']|\brequire\(|\bimport\(/m);
});

// ───────────────────────────────────────────────────────────── the content vectors (run by docsContent.test.ts)

interface ContentVector {
  rule: string;
  name: string;
  path: string;
  scopes?: ScopeList;
  content?: string | string[];
  contentBase64?: string;
  fill?: { prefix: string; repeat: string; suffix: string };
  bytes?: number;
  ok: boolean;
  code?: string;
  reasons?: string[];
  warnings?: string[];
}
const C = fixture("claude-content.json") as { scopes: ScopeList; vectors: ContentVector[] };

/** The bytes a content vector stands for (the same recipe docsContent.test.ts uses). */
function bytesOf(v: ContentVector): Buffer {
  if (v.contentBase64 !== undefined) return Buffer.from(v.contentBase64, "base64");
  if (v.fill) {
    const head = Buffer.byteLength(v.fill.prefix) + Buffer.byteLength(v.fill.suffix);
    return Buffer.from(v.fill.prefix + v.fill.repeat.repeat(v.bytes! - head) + v.fill.suffix);
  }
  return Buffer.from(Array.isArray(v.content) ? v.content.join("") : v.content!);
}

/** SPEC 4.4 rule 6, plus this dashboard's own token shape (`phd_` + 48 hex, see lib/auth/tokens.ts). */
const CREDENTIALS: [string, RegExp][] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["aws", /AKIA[0-9A-Z]{16}/],
  ["github", /gh[pousr]_[A-Za-z0-9]{36,}/],
  ["github pat", /github_pat_[A-Za-z0-9_]{50,}/],
  ["slack", /xox[abprs]-[A-Za-z0-9-]{10,}/],
  ["anthropic", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["sk", /sk-[A-Za-z0-9]{32,}/],
  ["google", /AIza[0-9A-Za-z_-]{35}/],
  ["phd token", /\bphd_(?:dev_|at_|rt_)?[0-9a-f]{48}\b/],
];

test("claude-content.json is well formed and covers every rule of SPEC 4.4", () => {
  assert.ok(C.vectors.length >= 50, `only ${C.vectors.length} vectors`);
  for (const rule of ["4.4.1", "4.4.2", "4.4.3", "4.4.4", "4.4.5", "4.4.6"]) {
    assert.ok(C.vectors.some((v) => v.rule === rule && v.ok), `no passing vector for ${rule}`);
    assert.ok(C.vectors.some((v) => v.rule === rule && !v.ok), `no refused vector for ${rule}`);
  }
  for (const v of C.vectors) {
    const sources = [v.content !== undefined, v.contentBase64 !== undefined, v.fill !== undefined].filter(Boolean).length;
    assert.equal(sources, 1, `exactly one content source: ${v.name}`);
    assert.ok(checkDocPath(v.path, { scopes: v.scopes ?? C.scopes }).ok, `the path itself is valid (this file tests CONTENT): ${v.name}`);
    if (v.ok) assert.ok(v.code === undefined && v.reasons === undefined, v.name);
    else if (v.code === "claude_content") assert.ok(Array.isArray(v.reasons) && v.reasons.length > 0, v.name);
    else assert.equal(v.code, "too_large", v.name);
  }
});

test("claude-content.json size vectors sit exactly at, or one byte over, claudeFileMaxBytes", () => {
  const sized = C.vectors.filter((v) => v.rule === "4.4.2");
  assert.ok(sized.length >= 4);
  for (const v of sized) {
    const n = bytesOf(v).length;
    assert.equal(n, v.bytes, `fill builds exactly ${v.bytes} bytes: ${v.name}`);
    assert.equal(n <= claudeFileMaxBytes(v.path), v.ok, v.name);
  }
});

test("claude-content.json: every credential shape is refused inside .claude and warned outside; all values are fake", () => {
  const raw = readFileSync(new URL("./fixtures/claude-content.json", import.meta.url), "utf8");
  for (const [what, re] of CREDENTIALS) {
    assert.doesNotMatch(raw, re, `no whole ${what} literal sits in the fixture file (it is split into pieces)`);
    const hits = C.vectors.filter((v) => v.rule === "4.4.6" && re.test(bytesOf(v).toString("utf8")));
    assert.ok(hits.some((v) => !v.ok), `a refused vector for ${what}`);
    for (const v of hits) {
      const text = bytesOf(v).toString("utf8");
      assert.ok(/FAKE|0123456789abcdef/.test(text), `obviously fake: ${v.name}`);
    }
  }
  assert.ok(C.vectors.some((v) => v.rule === "4.4.6" && v.ok && (v.warnings ?? []).length > 0), "a warning-only vector outside .claude");
  for (const v of C.vectors.filter((x) => x.rule === "4.4.6" && x.ok && !x.warnings)) {
    const text = bytesOf(v).toString("utf8");
    for (const [what, re] of CREDENTIALS) assert.doesNotMatch(text, re, `${v.name} must not look like a ${what}`);
  }
});
