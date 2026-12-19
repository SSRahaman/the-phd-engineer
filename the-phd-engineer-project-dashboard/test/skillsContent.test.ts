import { test } from "node:test";
import assert from "node:assert/strict";
import { missingLinks, checkSkillMd, indexPath, lacksIndex, looksSecret, parseFrontMatter, versionFlags } from "../src/lib/skills/content";
import { EMPTY_SHA256, SKILL_LIMITS } from "../src/lib/skills/contract";

const enc = (s: string) => new TextEncoder().encode(s);
const md = (front: string, body = "# Demo skill\n\nText.\n") => enc(`---\n${front}\n---\n${body}`);
const reasons = (name: string, bytes: Uint8Array): string[] => {
  const r = checkSkillMd(name, bytes);
  assert.equal(r.ok, false, "expected a refusal");
  return r.ok ? [] : r.reasons;
};

test("front matter: plain, quoted, block and one nested level; an unreadable line is an error", () => {
  const fm = parseFrontMatter([
    "---", "name: demo", 'description: "Does X: and Y"', "license: 'It''s MIT'   ", "note: plain # a comment",
    "long: >-", "  folded", "  text", "", "  second", "lines: |", "  a", "  b", "metadata:", "  version: 1.2.0", "  author: someone",
    "allowed-tools:", "  - Read", "  - Bash(git:*)", "wrapped: first", "  second", "empty:", "---", "# Body", "",
  ].join("\n"));
  assert.ok(!("error" in fm));
  assert.deepEqual(fm.fields, {
    name: "demo", description: "Does X: and Y", license: "It's MIT", note: "plain", long: "folded text\nsecond", lines: "a\nb\n",
    metadata: { version: "1.2.0", author: "someone" }, "allowed-tools": ["Read", "Bash(git:*)"], wrapped: "first second", empty: "",
  });
  assert.equal(fm.body, "# Body\n");
  for (const [bad, why] of [
    ["name: demo\n", /must start with a `---`/],
    ["---\nname: demo\n", /no closing `---`/],
    ["---\nname demo\n---\n", /expected `key: value`/],
    ["---\nname: a\nname: b\n---\n", /appears twice/],
    ["---\n\tname: a\n---\n", /tabs are not allowed/],
    ['---\nname: "open\n---\n', /must close on the same line/],
    ["---\nname: |2\n  x\n---\n", /block indicator/],
  ] as const) {
    const r = parseFrontMatter(bad);
    assert.ok("error" in r && why.test(r.error), `${JSON.stringify(bad)} → ${"error" in r ? r.error : "parsed"}`);
  }
});

test("front matter: a key nested deeper than one level is kept raw, not refused and not guessed at", () => {
  const fm = parseFrontMatter("---\nname: demo\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ./check.sh\n---\n");
  assert.ok(!("error" in fm));
  assert.equal(fm.fields.name, "demo");
  assert.equal(typeof (fm.fields.hooks as { raw: string }).raw, "string");
  assert.ok(Object.hasOwn(fm.fields, "hooks"));
});

test("checkSkillMd: accepts a good file and reads its title, description, version and CRLF line ends", () => {
  const ok = checkSkillMd("demo", md("name: demo\ndescription: Use when testing.\nmetadata:\n  version: 2.1.0"));
  assert.deepEqual(ok, { ok: true, title: "Demo skill", description: "Use when testing.", version: "2.1.0", flags: [] });
  const crlf = checkSkillMd("demo", enc("\uFEFF---\r\nname: demo\r\ndescription: With a BOM and CRLF.\r\nversion: 3\r\n---\r\nNo heading here.\r\n"));
  assert.deepEqual(crlf, { ok: true, title: "demo", description: "With a BOM and CRLF.", version: "3", flags: [] });
});

test("checkSkillMd: every reason at once, in words a person can act on", () => {
  assert.match(reasons("demo", enc("# no front matter"))[0], /must start with a `---`/);
  assert.deepEqual(reasons("demo", md("title: x")).length, 2, "name and description both missing → two reasons");
  assert.match(reasons("demo", md("name: other\ndescription: ok"))[0], /says `name: other`, but this skill is "demo"/);
  assert.match(reasons("demo", md(`name: demo\ndescription: ${"d".repeat(1025)}`))[0], /1,025 characters; it can be at most 1,024/);
  assert.equal(checkSkillMd("demo", md(`name: demo\ndescription: ${"d".repeat(1024)}`)).ok, true, "exactly 1,024 is allowed");
  assert.match(reasons("demo", md("name: demo\ndescription: Use <b>this</b> skill"))[0], /cannot contain XML or HTML tags/);
  assert.equal(checkSkillMd("demo", md("name: demo\ndescription: when a < b and c > d")).ok, true, "a bare < or > is not a tag");
  assert.match(reasons("demo", md("name: demo\ndescription: \"\""))[0], /needs a `description:`/);
  assert.match(reasons("demo", new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe]))[0], /not valid UTF-8/);
  assert.match(reasons("demo", md("name: demo\ndescription: ok", "x".repeat(SKILL_LIMITS.skillMdBytes)))[0], /at most 128 KB/);
});

test("checkSkillMd: flags what changes what Claude may do — allowed-tools, hooks, a command that runs on load", () => {
  const flags = (front: string, body?: string) => { const r = checkSkillMd("demo", md(`name: demo\ndescription: ok\n${front}`, body)); assert.ok(r.ok); return r.flags; };
  assert.deepEqual(flags("allowed-tools: Read, Grep"), ["tools"]);
  assert.deepEqual(flags("hooks:\n  PreToolUse:\n    - matcher: Bash"), ["hooks"]);
  assert.deepEqual(flags("license: MIT", "# T\n\nBranch: !`git branch --show-current`\n"), ["commands"]);
  assert.deepEqual(flags("license: MIT", "# T\n\n```!\nrm -rf build\n```\n"), ["commands"]);
  assert.deepEqual(flags("license: MIT", "# T\n\nRun `npm test` and note the `!` character.\n```bash\necho hi\n```\n"), [], "ordinary code is not a load command");
  assert.deepEqual(flags("allowed-tools: Bash\nhooks:\n  Stop: x", "!`date`\n"), ["tools", "hooks", "commands"]);
});

test("looksSecret: credential shapes are caught; placeholders and ordinary text are not", () => {
  // >>> Every fake value is built from pieces, so no scanner (and no reader) mistakes this file for a leak.
  const fakes = [
    "-----BEGIN " + "RSA PRIVATE KEY-----",
    "-----BEGIN " + "PRIVATE KEY-----",
    "AK" + "IA" + "ABCDEFGHIJKLMNOP",
    "gh" + "p_" + "a".repeat(36),
    "github" + "_pat_" + "b".repeat(50),
    "sk-" + "ant-" + "api03-" + "c".repeat(30),
    "AI" + "za" + "d".repeat(35),
    "xox" + "b-" + "1234567890-abcdefghijklmn",
    "sk" + "_live_" + "e".repeat(24),
    "np" + "m_" + "f".repeat(36),
    "postgres://admin:" + "s3cretPassw0rd" + "@db.internal.example/app",
    "api_key = \"" + "Zq8w".repeat(6) + "\"",
    "client_secret: '" + "9fJk2mNp".repeat(3) + "'",
  ];
  for (const fake of fakes) assert.equal(looksSecret(`some text\nvalue ${fake} more\n`), true, fake.slice(0, 12));
  const fine = [
    "Set api_key = \"YOUR_API_KEY_GOES_HERE\" in the config.",
    "password: \"<your-password-here>\"",
    "secret = \"${SECRET_FROM_ENVIRONMENT}\"",
    "token: 'xxxxxxxxxxxxxxxxxxxxxxxx'",
    "Use an AWS access key id (it starts with AKIA) from the console.",
    "The sha256 is " + EMPTY_SHA256 + " for an empty file.",
    "See https://user@example.com/path and https://example.com:8443/x",
    "sk-short and ghp_short are not keys.",
  ];
  for (const text of fine) assert.equal(looksSecret(text), false, text.slice(0, 30));
});

test("versionFlags: adds secret and scripts, in a fixed order", () => {
  const f = (path: string) => ({ path, size: 1, sha256: "a".repeat(64) });
  assert.deepEqual(versionFlags([], [f("SKILL.md"), f("ref/a.md")], []), []);
  assert.deepEqual(versionFlags([], [f("SKILL.md"), f("scripts/run.sh")], []), ["scripts"]);
  assert.deepEqual(versionFlags(["commands", "tools"], [f("SKILL.md"), f("x.py")], ["ref/keys.md"]), ["tools", "commands", "secret", "scripts"]);
});

test("noindex: a large skill without a top-level index.md is noted; a small one, or one with an index, is not", () => {
  const f = (path: string, size = 1) => ({ path, size, sha256: "a".repeat(64) });
  const topics = (n: number, size = 1) => Array.from({ length: n }, (_, i) => f(`topics/t${i}.md`, size));
  const limit = SKILL_LIMITS.indexAboveFiles;
  // Up to the limit SKILL.md can name every file itself.
  assert.equal(lacksIndex([f("SKILL.md"), ...topics(limit)]), false);
  assert.equal(lacksIndex([f("SKILL.md"), ...topics(limit + 1)]), true, "one file past the limit");
  // A few files holding a lot of text are just as hard to find one's way in.
  assert.equal(lacksIndex([f("SKILL.md"), f("reference.md", SKILL_LIMITS.indexAboveBytes + 1)]), true);
  // Only text counts: data and pictures are never read whole, and SKILL.md is the entry point itself.
  assert.equal(lacksIndex([f("SKILL.md", 10 * SKILL_LIMITS.indexAboveBytes), ...Array.from({ length: 40 }, (_, i) => f(`img/${i}.png`, 10 ** 6))]), false);
  // An index at the top level, in any letter case, answers it; one in a folder does not.
  assert.equal(lacksIndex([f("SKILL.md"), f("index.md"), ...topics(limit + 5)]), false);
  assert.equal(lacksIndex([f("SKILL.md"), f("Index.md"), ...topics(limit + 5)]), false, "the owner's own spelling");
  assert.equal(lacksIndex([f("SKILL.md"), f("topics/index.md"), ...topics(limit + 5)]), true);
  assert.equal(indexPath([f("SKILL.md"), f("INDEX.md")]), "INDEX.md");
  assert.equal(indexPath([f("SKILL.md"), f("learn/index.md")]), null);
  // The flag comes last in the fixed order and never alone decides anything (it does not block).
  assert.deepEqual(versionFlags([], [f("SKILL.md"), f("run.sh"), ...topics(limit + 1)], []), ["scripts", "noindex"]);
});

test("missingLinks: only what is unambiguous is read, so a skill about code is not accused at every file name", () => {
  const files = [{ path: "SKILL.md" }, { path: "index.md" }, { path: "topics/routing.md" }, { path: "learn/01-start.md" }, { path: "reference/API.md" }, { path: "assets/logo.png" }];
  const find = (text: string, path = "SKILL.md") => missingLinks([{ path, text }], files);

  // Found: a markdown link, and a path into the layout's own folders written any way.
  assert.deepEqual(find("See [caching](topics/caching.md)."), ["topics/caching.md"]);
  assert.deepEqual(find("| Caching | `topics/caching.md` | when |\n| Start | learn/02-next.md | then |"), ["topics/caching.md", "learn/02-next.md"]);
  assert.deepEqual(find("[a](topics/a.md) and again [a](topics/a.md#part)"), ["topics/a.md"], "each missing file once");

  // Not missing: it is there (letter case as the library compares it), a folder of the skill, an anchor, another site.
  assert.deepEqual(find("[r](topics/routing.md) [api](reference/api.md) [dir](topics/) [top](#rules) [n](https://nextjs.org/docs) [m](mailto:a@example.com) [abs](/docs/x.md)"), []);
  assert.deepEqual(find("[logo](assets/logo.png \"the logo\") [r](<topics/routing.md>)"), []);

  // Never read: the reader's own files named in prose or code, a placeholder, anything inside a fenced block.
  assert.deepEqual(find("Edit `next.config.js` and `app/page.tsx`. One file per topic: `topics/<topic>.md`."), []);
  assert.deepEqual(find("```md\n[x](topics/not-real.md)\ntopics/also-not.md\n```\nDone."), []);

  // A link is resolved from the file it is written in; one that climbs out of the skill is reported as written.
  assert.deepEqual(find("[up](../index.md) [sib](routing.md) [gone](other.md)", "topics/caching.md"), ["topics/other.md"]);
  assert.deepEqual(find("[out](../../etc/passwd)"), ["../../etc/passwd"]);
  assert.deepEqual(find("[sp](topics/my%20file.md)"), ["topics/my file.md"]);

  // Bounded: at most 20 are named.
  assert.equal(find(Array.from({ length: 40 }, (_, i) => `[x](topics/m${i}.md)`).join(" ")).length, 20);
});
