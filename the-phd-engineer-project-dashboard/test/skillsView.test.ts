import assert from "node:assert/strict";
import { test } from "node:test";
import { changesText, checksSummary, commitMessage, fileHref, libraryMeta, needsReview, publishAllMessage, requestChecks, requestSender, skillBadges, skillFacts, skillMdHtml, versionBadge } from "../src/components/skills/skillView";
import type { SkillSummary } from "../src/lib/skills/contract";

/*
  What the Skills screens SAY. The wording is the product here: "Update waiting" against "Needs
  review" decides whether a person clicks one button or stops to read.
*/

const ref = { seq: 1, digest: "d".repeat(64), label: "v1", at: "2026-01-01T00:00:00.000Z", by: "Ada" };
const skill = (over: Partial<SkillSummary> = {}): SkillSummary => ({
  name: "pdf-forms", title: "PDF forms", description: "Fill PDF forms.", tags: [], published: ref, pending: null,
  files: 3, bytes: 2048, versions: 1, autoInstall: false, devices: { installed: 0, behind: 0 },
  createdAt: ref.at, updatedAt: ref.at, updatedBy: "Ada", ...over,
});

test("badges: a published skill with nothing waiting says nothing", () => {
  assert.deepEqual(skillBadges(skill()), []);
});

test("badges: a waiting version that is safe to publish reads as one click away", () => {
  assert.deepEqual(skillBadges(skill({ pending: { ...ref, seq: 2, label: "v2", flags: ["scripts"] } })), [{ tone: "warn", text: "Update waiting" }]);
  // never published: there is nothing to "update" yet
  assert.deepEqual(skillBadges(skill({ published: null, pending: { ...ref, flags: [] } })), [{ tone: "warn", text: "Waiting to be published" }]);
});

test("badges: a waiting version with a blocking flag reads as needing a look, in the danger tone", () => {
  for (const flag of ["tools", "hooks", "commands", "secret"] as const) {
    assert.equal(needsReview([flag]), true, flag);
    assert.deepEqual(skillBadges(skill({ pending: { ...ref, seq: 2, label: "v2", flags: [flag] } }))[0], { tone: "danger", text: "Needs review" });
  }
  assert.equal(needsReview(["scripts"]), false, "scripts are shown, they do not block");
  assert.equal(needsReview([]), false);
});

test("badges: on every device, devices behind, and nothing published", () => {
  assert.deepEqual(skillBadges(skill({ autoInstall: true, devices: { installed: 3, behind: 2 } })), [
    { tone: "accent", text: "Auto-sync" }, { tone: "warn", text: "2 devices behind" },
  ]);
  assert.deepEqual(skillBadges(skill({ devices: { installed: 1, behind: 1 } })), [{ tone: "warn", text: "1 device behind" }]);
  assert.deepEqual(skillBadges(skill({ published: null })), [{ tone: "neutral", text: "Not published" }]);
});

test("facts and totals read as plain counts", () => {
  assert.deepEqual(skillFacts(skill()), ["v1", "3 files", "2.0 KB"]);
  assert.deepEqual(skillFacts(skill({ published: null, files: 1, devices: { installed: 2, behind: 0 } })), ["no published version", "1 file", "2.0 KB", "on 2 devices"]);
  assert.equal(libraryMeta({ skills: 1, bytes: 1024 }, 0), "1 skill · 1.0 KB");
  assert.match(libraryMeta({ skills: 12, bytes: 1024 }, 5 * 1024 ** 3), /^12 skills · 1\.0 KB of 5\.0 GB$/);
});

test("Update all: the sentence names what was published AND what was held back", () => {
  assert.deepEqual(publishAllMessage({ published: [], needsReview: [] }), { text: "Nothing was waiting.", type: "info" });
  const one = publishAllMessage({ published: [{ name: "a" }], needsReview: [] });
  assert.equal(one.type, "success");
  assert.equal(one.text, "Updated a. Claude and devices with auto-sync enabled get it from now on.");
  const many = publishAllMessage({ published: [{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }, { name: "e" }], needsReview: [{ name: "x" }] });
  assert.equal(many.text, "Updated a, b, c and 2 more. Claude and devices with auto-sync enabled get them from now on. 1 skill still needs a look first: x.");
  const held = publishAllMessage({ published: [], needsReview: [{ name: "x" }, { name: "y" }] });
  assert.deepEqual(held, { text: "Nothing was published. 2 skills still need a look first: x, y.", type: "info" });
});

test("adding a skill: published, waiting with the reason, or unchanged", () => {
  const base = { skill: { name: "demo" }, version: { label: "v2" }, published: true, unchanged: false, flags: [] as const };
  assert.deepEqual(commitMessage(base), { text: "demo v2 is published.", type: "success" });
  assert.deepEqual(commitMessage({ ...base, unchanged: true }), { text: "demo already holds exactly these files. Nothing changed.", type: "info" });
  assert.equal(commitMessage({ ...base, published: false }).text, "demo v2 is saved and waits for you to publish it.");
  assert.equal(commitMessage({ ...base, published: false, flags: ["hooks", "scripts"] }).text, "demo v2 is saved and waits for you to publish it (defines hooks).");
});

test("versions: state and what changed", () => {
  assert.deepEqual(versionBadge({ state: "published" }), { tone: "ok", text: "Published" });
  assert.deepEqual(versionBadge({ state: "pending" }), { tone: "warn", text: "Waiting" });
  assert.equal(versionBadge({ state: "rejected" }).text, "Rejected");
  assert.equal(versionBadge({ state: "superseded" }).text, "Earlier");
  assert.equal(changesText({ added: 2, changed: 1, removed: 0 }), "2 added, 1 changed");
  assert.equal(changesText({ added: 0, changed: 0, removed: 0 }), "no file changed");
});

test("SKILL.md is shown without its front matter", () => {
  const html = skillMdHtml("---\nname: demo\ndescription: Does a thing.\n---\n\n# Demo\n\nBody text.\n");
  assert.match(html, /Demo/);
  assert.match(html, /Body text\./);
  assert.doesNotMatch(html, /description: Does/);
  // no front matter: the whole text is the body
  assert.match(skillMdHtml("# Only a body\n"), /Only a body/);
  // a rule line further down is NOT front matter
  assert.match(skillMdHtml("# T\n\n---\n\nafter the rule\n"), /after the rule/);
});

test("SKILL.md never makes the reader's browser fetch anything", () => {
  const html = skillMdHtml("# T\n\n![a diagram](https://tracker.example/pixel.png?who=reviewer)\n\n![](/local.png)\n\n<img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n");
  assert.doesNotMatch(html, /<img/i, "no image element is left");
  assert.doesNotMatch(html, /tracker\.example/, "and the address is gone with it");
  assert.match(html, /\[image: a diagram\]/);
  assert.match(html, /\[image\]/);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /&lt;script&gt;/, "raw HTML in a SKILL.md is shown as text");
});

test("a file link names the file and the version, safely encoded", () => {
  assert.equal(fileHref("demo", "references/a b&c.md", 3), "/api/skills/demo/file?path=references%2Fa%20b%26c.md&seq=3");
});

/* An update request, as the list, the page and the banner say it (20 Dec 2026). */

test("a member is told their upload is a request the OWNER decides, never 'waits for you to publish it'", () => {
  const r = { skill: { name: "deploy" }, version: { label: "v2" }, published: false, unchanged: false, flags: [] as const };
  assert.equal(commitMessage(r, false).text, "deploy v2 is sent as an update request. Nothing uses it until the owner publishes it.");
  assert.match(commitMessage(r, true).text, /waits for you to publish it/);
  assert.match(commitMessage(r).text, /waits for you to publish it/, "the owner's wording is the default");
  // Published and unchanged read the same for everyone.
  assert.equal(commitMessage({ ...r, published: true }, false).text, "deploy v2 is published.");
});

test("who sent a request: a person by name, Claude with the key it used", () => {
  assert.equal(requestSender({ by: "Ravi", from: "you" }), "Ravi");
  assert.equal(requestSender({ by: "ci key", from: "ai" }), "Claude (ci key)");
  assert.equal(requestSender({ by: "you", from: "ai" }), "Claude", "no sign-in: there is no key, and 'Claude (you)' would name two senders");
  assert.equal(requestSender({ by: "Asha" }), "Asha", "a row written before requests carried `from` names the person");
});

test("the verdict on a request: passed, things to look at, or something that keeps it out of 'Update all'", () => {
  const pending = (flags: SkillSummary["pending"] extends infer P ? P extends { flags: infer F } ? F : never : never, note = "what changed") =>
    skill({ pending: { ...ref, seq: 2, label: "v2", flags, note, from: "ai", changes: { added: 1, changed: 0, removed: 0 } } });
  assert.deepEqual(checksSummary(requestChecks(pending([]))), { tone: "ok", text: "Passed every check" });
  assert.deepEqual(checksSummary(requestChecks(pending(["scripts"]))), { tone: "warn", text: "1 thing to look at" });
  assert.deepEqual(checksSummary(requestChecks(pending(["links"], ""))), { tone: "warn", text: "2 things to look at" });
  assert.deepEqual(checksSummary(requestChecks(pending(["tools", "secret", "scripts"]))), { tone: "danger", text: "3 things to look at" });
  // Nothing waiting: nothing to say. A new skill has no change to describe, so a missing note is fine.
  assert.deepEqual(requestChecks(skill()), []);
  assert.deepEqual(checksSummary(requestChecks(skill({ published: null, pending: { ...ref, flags: [], note: "" } }))), { tone: "ok", text: "Passed every check" });
});
