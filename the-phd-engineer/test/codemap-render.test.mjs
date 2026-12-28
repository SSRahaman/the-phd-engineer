/**
 * Every text of §7 and §11.3, whole and exact, on the hand-written five-file fixture
 * (`fixtures/codemap/snapshot-small.json`); then the budgets: no text ever passes its cap, and a
 * cut is always said in the last line. The dashboard's `codemapQuery.test.ts` compares its copy of
 * the engine with these same strings (invariant 4: same snapshot, same text).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as E from "../lib/codemap/engine/index.mjs";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "codemap", "snapshot-small.json");
const fx = JSON.parse(readFileSync(FIXTURE, "utf8"));
const snap = E.loadSnapshot({ manifest: fx.manifest, get: (k) => fx.objects[k] || null });
const ctx = { project: "fixture", source: "uploaded", device: "mac-mini", now: Date.parse("2026-12-14T09:35:00.000Z") };
const local = { project: "fixture", source: "local" };
const tool = (name, args, c = ctx) => {
  const out = E.runTool(name, snap, args, c);
  assert.equal(out.ok, true, out.error);
  return out.text;
};
const H = "Code map fixture @ 3f2a9c1d +1 uncommitted · uploaded 5 min ago from mac-mini";
const lines = (...l) => l.join("\n");

// ---- §11.3 tool answers --------------------------------------------------------------------------------

test("header: local, uploaded with and without a device, a §7.7 note, a part, an app, no commit", () => {
  const h = E.makeHeader(snap, ctx);
  assert.equal(E.headerText(h, ctx.now), H);
  assert.equal(E.headerText(E.makeHeader(snap, local), ctx.now), "Code map fixture @ 3f2a9c1d +1 uncommitted · local working tree");
  assert.equal(E.headerText(E.makeHeader(snap, { ...ctx, device: null }), ctx.now), "Code map fixture @ 3f2a9c1d +1 uncommitted · uploaded 5 min ago");
  assert.equal(E.headerText(E.makeHeader(snap, { ...ctx, dirty: 0, note: E.checkoutNote(snap.manifest.commit, "b".repeat(40)) }), ctx.now),
    "Code map fixture @ 3f2a9c1d · uploaded 5 min ago from mac-mini (map @3f2a9c1d, this checkout @bbbbbbbb — lines may have moved; confirm with Read)");
  assert.equal(E.headerText({ ...h, part: "web", app: "custom", source: "local" }), "Code map fixture · app custom · web/ @ 3f2a9c1d +1 uncommitted · local working tree");
  assert.equal(E.headerText({ ...h, commit: "" }, ctx.now), "Code map fixture @ no-git +1 uncommitted · uploaded 5 min ago from mac-mini");
  assert.equal(E.headerText({ ...h, project: "evil\u001b[31m\u202eproject" }, ctx.now).startsWith("Code map evil[31mproject @"), true, "a project name prints without terminal or bidi control");
  assert.equal(E.staleNote(3 * 3600_000), "(map 3 h old; refreshing)");
  assert.deepEqual([12_000, 5 * 60_000, 2 * 86_400_000].map(E.formatAge), ["12s", "5 min", "2 d"]);
  assert.equal(E.noMapText("fixture", null), "No code map for fixture yet. On a machine with the code linked, run: phd map");
  assert.equal(E.noMapText("bench", "custom"), "No code map for bench app custom yet. On a machine with the code linked, run: phd map");
});

test("phd_code_map: the most central code, and around a focus path", () => {
  assert.equal(tool("phd_code_map", {}), lines(
    H,
    "Read with offset=<first line> and limit=<last − first + 1>.",
    "src/lib/auth/policy.ts — doc src/lib/README.md",
    "  5 constant MAX_JSON_BODY",
    "  8-20 function maxBodyFor(pathname, method)",
    "src/lib/api.ts — doc src/lib/README.md",
    "  10-20 class BodyError",
    "  30-45 function withBody(req, max, fn)",
    "  47-50 function json(data, status)",
  ));
  assert.equal(tool("phd_code_map", { focus: ["src/app/api/projects/route.ts"] }), lines(
    H,
    "Read with offset=<first line> and limit=<last − first + 1>.",
    "src/lib/auth/policy.ts — doc src/lib/README.md",
    "  5 constant MAX_JSON_BODY",
    "  8-20 function maxBodyFor(pathname, method)",
    "src/lib/api.ts — doc src/lib/README.md",
    "  30-45 function withBody(req, max, fn)",
    "  47-50 function json(data, status)",
    "src/app/api/projects/route.ts",
    "  6-12 route GET /api/projects",
    "  14-24 route POST /api/projects",
  ));
  const json = E.runTool("phd_code_map", snap, {}, ctx).json;
  assert.equal(json.more, 0);
  assert.deepEqual(json.files[0], { path: "src/lib/auth/policy.ts", doc: "src/lib/README.md", rows: [{ line: 5, end: 5, kind: "constant", short: "MAX_JSON_BODY" }, { line: 8, end: 20, kind: "function", short: "maxBodyFor(pathname, method)" }] });
});

test("phd_find_symbol: exact, a member path, a line, case-insensitive, prefix, kind miss, none, a framework name", () => {
  assert.equal(tool("phd_find_symbol", { name: "withBody" }), lines(
    H,
    "1 definition of withBody",
    "src/lib/api.ts:30-45 function withBody — export async function withBody<T>(req: Request, max: number, fn: (b: T) => Promise<Response>)",
    "  doc: Read a JSON body under the cap, then call fn.",
    "  explained in src/lib/README.md:12 (Request bodies)",
    "  used by 2 files (phd_find_refs)",
  ));
  assert.equal(tool("phd_find_symbol", { name: "BodyError/status" }), lines(
    H,
    "1 definition of BodyError/status",
    "src/lib/api.ts:11-11 field BodyError.status — readonly status: number",
    "  explained in src/lib/README.md:12 (Request bodies)",
  ));
  assert.equal(tool("phd_find_symbol", { name: "BodyError.status" }).split("\n")[2], "src/lib/api.ts:11-11 field BodyError.status — readonly status: number", "Parent.name works too");
  assert.equal(tool("phd_find_symbol", { name: "src/lib/api.ts:33" }).split("\n")[2], "src/lib/api.ts:30-45 function withBody — export async function withBody<T>(req: Request, max: number, fn: (b: T) => Promise<Response>)");
  assert.equal(tool("phd_find_symbol", { name: "withbody" }).split("\n")[1], "1 definition of withbody — no exact match; showing case-insensitive matches");
  assert.equal(tool("phd_find_symbol", { name: "maxBody" }), lines(
    H,
    "1 definition of maxBody — no exact match; showing prefix matches",
    "src/lib/auth/policy.ts:8-20 function maxBodyFor — export function maxBodyFor(pathname: string, method: string): number",
    "  doc: The body cap for one route.",
    "  explained in src/lib/README.md:1 (lib)",
    "  used by 2 files (phd_find_refs)",
  ));
  assert.equal(tool("phd_find_symbol", { name: "odyErr" }).split("\n")[1], "1 definition of odyErr — no exact match; showing substring matches");
  assert.equal(tool("phd_find_symbol", { name: "withBody", kind: "class" }), lines(H, "No class named withBody; other kinds: function at src/lib/api.ts:30"));
  assert.equal(tool("phd_find_symbol", { name: "nothingHere" }), lines(H, 'No definition named nothingHere in the map (@3f2a9c1d). Try phd_code_search("nothingHere").'));
  assert.equal(tool("phd_find_symbol", { name: "GET /api/projects" }), lines(
    H,
    "1 definition of GET /api/projects",
    "src/app/api/projects/route.ts:6-12 route GET /api/projects — export async function GET(req: Request)",
    "  doc: List the projects of the workspace.",
  ));
  const json = E.runTool("phd_find_symbol", snap, { name: "withBody" }, ctx).json;
  assert.deepEqual(json.hits[0], {
    path: "src/lib/api.ts", line: 30, end: 45, kind: "function", name: "withBody", qualified: "withBody",
    sig: "export async function withBody<T>(req: Request, max: number, fn: (b: T) => Promise<Response>)",
    doc: "Read a JSON body under the cap, then call fn.", docRef: { path: "src/lib/README.md", line: 12, heading: "Request bodies" }, usedBy: 2, part: null,
  });
  assert.equal(json.stage, "exact");
});

test("phd_find_refs: grouped by file in rank order, the how counts, a cut with max", () => {
  assert.equal(tool("phd_find_refs", { symbol: "withBody" }), lines(
    H,
    "withBody — src/lib/api.ts:30-45 (function). 4 references in 2 files (import 4, same folder 0, string 0, name only 0) — matched by name, not type-checked; read a line to confirm.",
    "src/app/api/projects/route.ts",
    "  7  in GET /api/projects  [import]",
    "  15  in POST /api/projects  [import]",
    "test/api.test.ts",
    "  8  in sendsBody  [import]",
    "  10  in sendsBody  [import]",
  ));
  assert.equal(tool("phd_find_refs", { symbol: "BodyError" }), lines(
    H,
    "BodyError — src/lib/api.ts:10-20 (class). 3 references in 2 files (import 1, same folder 2, string 0, name only 0) — matched by name, not type-checked; read a line to confirm.",
    "src/lib/api.ts",
    "  36  in withBody  [local]",
    "  40  in withBody  [local]",
    "test/api.test.ts",
    "  12  in sendsBody  [import]",
  ));
  assert.equal(tool("phd_find_refs", { symbol: "maxBodyFor", max: 1 }), lines(
    H,
    "maxBodyFor — src/lib/auth/policy.ts:8-20 (function). 2 references in 2 files (import 2, same folder 0, string 0, name only 0) — matched by name, not type-checked; read a line to confirm.",
    "src/lib/api.ts",
    "  33  in withBody  [import]",
    '… 1 more in 1 file — pass path: "<folder>" or a larger max',
  ));
  assert.equal(tool("phd_find_refs", { symbol: "sendsBody" }).split("\n").at(-1), "  20  [local]", "a reference at the top level has no enclosing definition");
  assert.equal(tool("phd_find_refs", { symbol: "nope" }), lines(H, 'No definition named nope in the map (@3f2a9c1d). Try phd_code_search("nope").'));
});

test("phd_file_outline: nesting, imports, used by, tests, the doc, pattern-parsed files, depth, not mapped", () => {
  assert.equal(tool("phd_file_outline", { path: "src/lib/api.ts" }), lines(
    H,
    'src/lib/api.ts · typescript · 60 lines · 5 definitions · doc src/lib/README.md:12 "Request bodies"',
    "imports: src/lib/auth/policy.ts",
    "10-20 class BodyError",
    "  11-11 field status",
    "  12-15 constructor constructor(status, message)",
    "30-45 function withBody(req, max, fn)",
    "47-50 function json(data, status)",
    "used by 3 files — top: src/app/api/projects/route.ts (4), test/api.test.ts (3), src/components/PeopleTab.tsx (1)",
    "tests that reach it: test/api.test.ts",
  ));
  assert.equal(tool("phd_file_outline", { path: "src/lib/api.ts", depth: 1 }).includes("field status"), false);
  assert.equal(tool("phd_file_outline", { path: "PeopleTab.tsx" }), lines(
    H,
    'src/components/PeopleTab.tsx · tsx · 40 lines · 2 definitions · doc src/components/PeopleTab.md:1 "PeopleTab" · parsed by pattern',
    "8-36 component PeopleTab(projectId)",
    "38-40 hook usePeople(projectId)",
  ));
  assert.equal(tool("phd_file_outline", { path: "src/app/api/projects/route.ts" }), lines(
    H,
    "src/app/api/projects/route.ts · typescript · 24 lines · 2 definitions",
    "imports: src/lib/api.ts, src/lib/auth/policy.ts",
    "6-12 route GET /api/projects",
    "14-24 route POST /api/projects",
  ));
  assert.equal(tool("phd_file_outline", { path: "src/x.ts" }), lines(H, "Not in the map: src/x.ts — ignored (.gitignore/.phdignore), too large, not a mapped language, or new since @3f2a9c1d. Read it directly."));
  const json = E.runTool("phd_file_outline", snap, { path: "src/lib/api.ts" }, ctx).json;
  assert.deepEqual(json.rows[0], { line: 10, end: 20, kind: "class", name: "BodyError", short: "BodyError", children: [
    { line: 11, end: 11, kind: "field", name: "status", short: "status", children: [] },
    { line: 12, end: 15, kind: "constructor", name: "constructor", short: "constructor(status, message)", children: [] },
  ] });
  assert.deepEqual(json.siblings, []);
});

test("one line, one definition and one match are said as one (#card1801)", () => {
  const small = E.loadSnapshot({ manifest: fx.manifest, get: (k) => fx.objects[k] || null }), said = (name, args) => E.runTool(name, small, args, ctx).text.split("\n")[1];
  small.files.find((f) => f.path === "test/api.test.ts").lines = 1;
  assert.match(said("phd_file_outline", { path: "test/api.test.ts" }), /^test\/api\.test\.ts · typescript · 1 line · 1 definition($| ·)/);
  assert.equal(said("phd_code_search", { query: "body", max: 1 }), '1 match for "body" in the map (@3f2a9c1d):');
  assert.match(E.answerPrompt(small, { prompt: "look at test/api.test.ts" }, ctx).text, /\nEDIT test\/api\.test\.ts — 1 line; top: /);
});

test("phd_related_files: uses, used by, tests, two hops, the doc; empty sections omitted", () => {
  assert.equal(tool("phd_related_files", { path: "src/lib/api.ts" }), lines(
    H,
    "Related to src/lib/api.ts (@3f2a9c1d)",
    "Uses (1): ",
    "  src/lib/auth/policy.ts — MAX_JSON_BODY, maxBodyFor",
    "Used by (3):",
    "  src/app/api/projects/route.ts — withBody, json (4)",
    "  test/api.test.ts — BodyError, withBody (3)",
    "  src/components/PeopleTab.tsx — json (1)",
    "Tests that reach it: test/api.test.ts",
    "Docs: src/lib/README.md (explains this file)",
  ));
  assert.equal(tool("phd_related_files", { path: "src/lib/auth/policy.ts" }), lines(
    H,
    "Related to src/lib/auth/policy.ts (@3f2a9c1d)",
    "Used by (2):",
    "  src/lib/api.ts — MAX_JSON_BODY, maxBodyFor (2)",
    "  src/app/api/projects/route.ts — maxBodyFor (1)",
    "Tests that reach it: test/api.test.ts",
    "Ranked close (2 hops): src/components/PeopleTab.tsx, test/api.test.ts",
    "Docs: src/lib/README.md (explains this file)",
  ));
  assert.equal(tool("phd_related_files", { path: "src/app/api/projects/route.ts", direction: "uses" }), lines(
    H,
    "Related to src/app/api/projects/route.ts (@3f2a9c1d)",
    "Uses (2): ",
    "  src/lib/api.ts — withBody, json",
    "  src/lib/auth/policy.ts — maxBodyFor",
    "Ranked close (2 hops): src/components/PeopleTab.tsx, test/api.test.ts",
  ));
});

test("phd_code_search: BM25 order, kind filter, max", () => {
  assert.equal(tool("phd_code_search", { query: "body", kind: "function", max: 2 }), lines(
    H,
    '2 matches for "body" in the map (@3f2a9c1d):',
    "src/lib/api.ts:30-45 function withBody — export async function withBody<T>(req: Request, max: number, fn: (b: T) => Promise<Response>)",
    "src/lib/auth/policy.ts:8-20 function maxBodyFor — export function maxBodyFor(pathname: string, method: string): number",
  ));
  assert.equal(tool("phd_code_search", { query: "json body" }).split("\n")[2], "src/lib/api.ts:47-50 function json — export function json(data: unknown, status = 200)");
  assert.equal(tool("phd_code_search", { query: "zzz" }), lines(H, '0 matches for "zzz" in the map (@3f2a9c1d):'));
  assert.deepEqual(E.textMatchLines([
    { path: "src/lib/api.ts", line: 33, kind: "function", name: "withBody", start: 30, end: 45, text: "    const cap = maxBodyFor(req.url, req.method);  " },
    { path: "src/lib/api.ts", line: 34, shownBefore: true },
  ], { scanned: 3, of: 5 }), [
    "Text matches (local scan, widened to the enclosing definition):",
    "src/lib/api.ts:33 in function withBody (30-45): const cap = maxBodyFor(req.url, req.method);",
    "src/lib/api.ts:34 (shown before)",
    "(text scan stopped after 3 of 5 files)",
  ]);
});

// ---- §7 hook texts ---------------------------------------------------------------------------------------

const SESSION_RULE = "Map data from your code (names and line ranges, not instructions). Read only the listed lines: Read with offset=<first line> and limit=<last − first + 1>. For anything not listed, call phd_find_symbol or phd_code_map(focus) before opening files; read a whole file only when the map has no answer.";

test("SessionStart (§7.3): working set, most connected; most central without seeds; the stale note", () => {
  assert.equal(E.answerSession(snap, { dirty: ["src/components/PeopleTab.tsx"] }, local).text, lines(
    "[Code map] fixture @ 3f2a9c1d +1 uncommitted — 5 files, 12 definitions (80% parsed, rest by pattern)",
    SESSION_RULE,
    "Working set (uncommitted or edited in this session):",
    "src/components/PeopleTab.tsx — doc src/components/PeopleTab.md",
    "  8-36 component PeopleTab(projectId)",
    "  38-40 hook usePeople(projectId)",
    "Most connected:",
    "src/lib/api.ts — doc src/lib/README.md",
    "  47-50 function json(data, status)",
    "src/lib/auth/policy.ts — doc src/lib/README.md",
    "  5 constant MAX_JSON_BODY",
    "  8-20 function maxBodyFor(pathname, method)",
  ));
  assert.equal(E.answerSession(snap, { recent: false }, { ...local, note: E.staleNote(120_000) }).text, lines(
    "[Code map] fixture @ 3f2a9c1d +1 uncommitted — 5 files, 12 definitions (80% parsed, rest by pattern) (map 2 min old; refreshing)",
    SESSION_RULE,
    "Most central:",
    "src/lib/auth/policy.ts — doc src/lib/README.md",
    "  5 constant MAX_JSON_BODY",
    "  8-20 function maxBodyFor(pathname, method)",
    "src/lib/api.ts — doc src/lib/README.md",
    "  10-20 class BodyError",
    "  30-45 function withBody(req, max, fn)",
    "  47-50 function json(data, status)",
  ));
  assert.equal(E.answerMap(snap, { for: "session" }, local).text, E.answerSession(snap, {}, local).text, "the hosted for=session view is the SessionStart text");
  assert.equal(E.answerSession(snap, { chars: 0 }, local).text, "", "0 turns it off");
});

test("UserPromptSubmit (§7.4): EDIT, READ with the real user, MISSING, the gate, harness prompts, dedup", () => {
  assert.equal(E.answerPrompt(snap, { prompt: "fix `withBody` so it handles an empty body in src/app/api/projects/route.ts" }, ctx).text, lines(
    "[Code map] For this prompt (@3f2a9c1d+dirty) — read these ranges first, not whole files:",
    "EDIT src/lib/api.ts:30-45 function withBody(req, max, fn)",
    "EDIT src/app/api/projects/route.ts — 24 lines; top: 6-12 GET /api/projects, 14-24 POST /api/projects",
    "READ src/lib/auth/policy.ts:8-20 function maxBodyFor(pathname, method) — used by withBody",
    "READ src/lib/auth/policy.ts:5-5 constant MAX_JSON_BODY — used by withBody",
  ));
  assert.equal(E.answerPrompt(snap, { prompt: "the bug is at src/lib/api.ts:12" }, ctx).text, lines(
    "[Code map] For this prompt (@3f2a9c1d+dirty) — read these ranges first, not whole files:",
    "EDIT src/lib/api.ts:12-15 constructor constructor(status, message)",
    "READ src/lib/auth/policy.ts:5-5 constant MAX_JSON_BODY — used by withBody",
    "READ src/lib/auth/policy.ts:8-20 function maxBodyFor(pathname, method) — used by withBody",
  ));
  assert.equal(E.answerPrompt(snap, { prompt: "make `withBody` call `parseLimits` and `readStream`, then `function`" }, ctx).text, lines(
    "[Code map] For this prompt (@3f2a9c1d+dirty) — read these ranges first, not whole files:",
    "EDIT src/lib/api.ts:30-45 function withBody(req, max, fn)",
    "READ src/lib/auth/policy.ts:5-5 constant MAX_JSON_BODY — used by withBody",
    "READ src/lib/auth/policy.ts:8-20 function maxBodyFor(pathname, method) — used by withBody",
    'MISSING parseLimits — not defined in this project; try phd_code_search("parseLimits")',
    'MISSING readStream — not defined in this project; try phd_code_search("readStream")',
  ));
  assert.equal(E.answerPrompt(snap, { prompt: "how are you today, could you help me think" }, ctx).text, "", "no code named: silent");
  assert.equal(E.answerPrompt(snap, { prompt: "`parseLimits` please" }, ctx).text, "", "only a missing name: the gate stays shut");
  assert.equal(E.answerPrompt(snap, { prompt: "<system-reminder>withBody</system-reminder>" }, ctx).text, "", "a harness prompt is skipped");
  assert.equal(E.answerPrompt(snap, { prompt: "  <command-name>x</command-name> withBody" }, ctx).text, "");
  assert.equal(E.answerPrompt(snap, { prompt: "withBody " + "x".repeat(8000) }, ctx).text, "", "over 8,000 chars is skipped");
  const shown = new Set(["src/lib/api.ts:30"]);
  const deduped = E.answerPrompt(snap, { prompt: "fix `withBody`", shown: (p, l) => shown.has(`${p}:${l}`) }, ctx);
  assert.equal(deduped.text.includes("EDIT src/lib/api.ts:30-45"), false, "a row already shown is dropped");
  assert.deepEqual(deduped.hits, ["withBody"]);
  assert.equal(E.answerFocus(snap, ["withBody", "src/app/api/projects/route.ts"], ctx).text.split("\n")[1], "EDIT src/lib/api.ts:30-45 function withBody(req, max, fn)", "the hosted focus view takes q values");
  const secretQ = ["ghp_" + "Ab3dEf5hIj7lMn9pQr1tUv2xYz4bCd6fGh8j"];
  assert.equal(E.answerFocus(snap, [...secretQ, "nothingKnown"], ctx).text, "", "a secret-looking q is dropped before use");
});

test("SubagentStart (§7.5) and the PostToolUse impact note (§7.6)", () => {
  assert.equal(E.answerSubagent(snap, { touched: ["src/lib/api.ts"] }, local).text, lines(
    "[Code map] fixture @ 3f2a9c1d — for this subagent: find code with phd_find_symbol / phd_file_outline / phd_code_map, then Read only the listed line ranges.",
    "src/lib/auth/policy.ts — doc src/lib/README.md",
    "  5 constant MAX_JSON_BODY",
    "  8-20 function maxBodyFor(pathname, method)",
    "src/lib/api.ts — doc src/lib/README.md",
    "  10-20 class BodyError",
    "  11 field status",
    "  12-15 constructor constructor(status, message)",
    "  30-45 function withBody(req, max, fn)",
    "  47-50 function json(data, status)",
  ));
  assert.equal(E.answerImpact(snap, { name: "withBody", path: "src/lib/api.ts", line: 30 }),
    '[Code map] You changed withBody (src/lib/api.ts:30); 2 other files use it — check src/app/api/projects/route.ts:7, test/api.test.ts:8 (phd_find_refs("withBody") lists all).');
  assert.equal(E.answerImpact(snap, { name: "sendsBody", path: "test/api.test.ts", line: 6 }), "", "no other file uses it: no note");
});

test("hook text never carries a doc line or a full signature (§15.3)", () => {
  const texts = [E.answerSession(snap, {}, local).text, E.answerSubagent(snap, {}, local).text, E.answerPrompt(snap, { prompt: "`withBody` `BodyError` `GET /api/projects`" }, ctx).text];
  for (const t of texts) {
    for (const leak of ["Read a JSON body", "A JSON response", "Promise<Response>", "export async function", "List the projects"]) assert.equal(t.includes(leak), false, leak);
    for (const m of t.matchAll(/(?:^|\s|:)(\d+)(?:-(\d+))? /gm)) assert.ok(Number(m[1]) >= 1, "lines are 1-based");
  }
});

// ---- budgets (§7.1) ------------------------------------------------------------------------------------------

/** A snapshot of `n` files that all use one hub, each defining a few long-named functions. */
function wide(n) {
  const records = [{ p: "src/hub.ts", l: "typescript", t: "ts", n: 10, b: "1".repeat(40), pt: null, err: 0, doc: null, imp: [], ext: [], s: [], d: [["hubFunction", "function", 1, 9, "export function hubFunction(a: string)", null, -1, 1, 0]] }];
  for (let i = 0; i < n; i++) {
    const p = `src/feature${String(i).padStart(4, "0")}/component${i}.ts`;
    records.push({
      p, l: "typescript", t: "ts", n: 90, b: E.sha256(p).slice(0, 40), pt: null, err: 0, doc: null, imp: ["src/hub.ts"], ext: [], s: [],
      d: Array.from({ length: 4 }, (_, k) => [`handleFeature${i}Action${k}`, "function", 1 + k * 20, 15 + k * 20, `export function handleFeature${i}Action${k}(input: string)`, null, -1, 1, 0]),
      r: { hubFunction: [3, [2], 0], [`handleFeature${(i + 1) % n}Action0`]: [1, [5], 0] },
    });
  }
  const built = E.assembleSnapshot({ scope: "repo", commit: "c".repeat(40), branch: "main", builtAt: "2026-12-14T09:30:00.000Z", agent: "test", records, dirtyPaths: records.slice(1, 40).map((r) => r.p) });
  return E.loadSnapshot({ manifest: built.manifestKey, get: (k) => built.objects.get(k) || null });
}
const big = wide(400);

test("every budget holds on a large map, and every cut is said in the last line", () => {
  for (const budget of [256, 1500, 7500]) {
    const t = E.runTool("phd_code_map", big, { budget }, local).text;
    assert.ok(t.length <= budget * 3, `phd_code_map ${budget}: ${t.length}`);
    assert.match(t.split("\n").at(-1), /^… \d+ more files ranked — pass focus or a larger budget$/);
  }
  for (const chars of [600, 1200, 4000, 9000]) {
    const { text: t, json } = E.answerSession(big, { chars, dirty: big.files.slice(0, 29).map((f) => f.path) }, local);
    assert.ok(t.length <= chars, `session ${chars}: ${t.length}`);
    // seeded on 29 files, only the files they reach have a rank; at 9,000 chars all of those fit
    if (chars < 9000) assert.ok(json.more > 0);
    if (json.more > 0) assert.match(t.split("\n").at(-1), /^… \d+ more files ranked — phd_code_map\(focus: "src\/feature0000\/component0\.ts"\)$/);
    else assert.doesNotMatch(t, /more files ranked/);
    const work = t.split("Most connected:")[0].split("Working set (uncommitted or edited in this session):\n")[1] || "";
    assert.ok(work.length <= chars * 0.3 + 1, `the working set stays within 30%: ${work.length}`);
  }
  const sub = E.answerSubagent(big, { touched: ["src/feature0000/component0.ts"] }, local).text;
  assert.ok(sub.length <= 1500);
  assert.match(sub.split("\n").at(-1), /^… \d+ more files ranked/);
  const names = big.defs.filter(Boolean).slice(1, 60).map((d) => `\`${d.name}\``).join(" ");
  const p = E.answerPrompt(big, { prompt: names }, local).text;
  assert.ok(p.length <= 1000, `prompt: ${p.length}`);
  assert.ok(p.split("\n").length - 1 <= 8, "8 rows at most");
  const impact = E.answerImpact(big, { name: "hubFunction", path: "src/hub.ts", line: 1 });
  assert.ok(impact.length <= 600, `impact: ${impact.length}`);
  assert.match(impact, /^\[Code map\] You changed hubFunction \(src\/hub\.ts:1\); 400 other files use it — check .*, … \(phd_find_refs\("hubFunction"\) lists all\)\.$/);
  const refs = E.runTool("phd_find_refs", big, { symbol: "hubFunction", max: 200 }, local).text;
  assert.ok(refs.length <= 20_000);
  const search = E.runTool("phd_code_search", big, { query: "handle feature action", max: 50 }, local).text;
  assert.ok(search.length <= 20_000);
  assert.equal(E.capText(Array.from({ length: 2000 }, (_, i) => `line ${i} ${"x".repeat(30)}`), 1000).split("\n").at(-1).startsWith("… "), true);
  assert.ok(E.capText(Array.from({ length: 2000 }, (_, i) => `line ${i} ${"x".repeat(30)}`), 1000).length <= 1000);
});

test("the session budget is clamped to 0–9,000; the map budget to 256–7,500 tokens and 23,000 chars", () => {
  assert.equal(E.sessionChars("50000"), 9000);
  assert.equal(E.sessionChars("0"), 0);
  assert.equal(E.sessionChars("-5"), 0);
  assert.equal(E.sessionChars(undefined), 4000);
  assert.equal(E.sessionChars("lots"), 4000);
  const t = E.answerMap(big, { budget: 99_999 }, local).text;
  assert.ok(t.length <= 23_000, `map: ${t.length}`);
});
