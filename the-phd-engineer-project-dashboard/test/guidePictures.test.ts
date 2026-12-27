/** Every section of the Guide and every user page shows its screens, and `npm run pictures` can take each of them again (#card1607, #card1608). */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { GUIDE, guideMarkdown } from "../src/lib/guide";

const DASHBOARD = path.resolve(import.meta.dirname, ".."), PICTURES = path.join(DASHBOARD, "src/components/guide/pictures");
const PAGES = path.resolve(DASHBOARD, "../phd documentation/user documentation"), SCREENS = path.join(PAGES, "screen shots");
const SHOTS = path.join(DASHBOARD, "scripts/guide-pictures/shots");
const files = (dir: string, end: string) => readdirSync(dir).filter((n) => n.endsWith(end)).sort();
/** The text without its examples: a page explains how a picture is written, and that is no picture. */
const shown = (text: string) => text.replace(/^```[^]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
const page = (name: string, file: string) => ({ name, text: shown(readFileSync(file, "utf8")) });
const sections = GUIDE.map((s) => ({ name: s.id, text: shown(s.body) })), pages = files(PAGES, ".md").map((name) => page(name, path.join(PAGES, name)));
// GUIDE.md is a user page too. It lies at the top of the repository and names the same pictures from there.
const top = page("GUIDE.md", path.resolve(DASHBOARD, "../GUIDE.md"));
pages.push({ ...top, text: top.text.replaceAll("](phd%20documentation/user%20documentation/", "](") });

/** Sections and pages that are still to get their pictures. The list only gets shorter: one that has a picture has to leave it. */
const WITHOUT = new Set([
  // the board
  "words", "board",
  // Claude's rules, conversations and skills
  "sop", "sessions", "skills", "tools", "07-sessions.md",
  // files and documents
  "files", "sharing", "search", "data",
  // code and services
  "code", "services",
]);

/** Pictures made by hand before the command was there. It cannot take them again, so each one is replaced. This list only gets shorter too. */
const BY_HAND = new Set([
  // the board
  "new-project.png", "built-on.png", "unsaved-card.png", "board.png", "review.png", "drop-tile.png", "drop-note.png", "drop-resource.png", "guide.png",
  // Claude's rules, conversations and skills
  "skill-folder.png", "skill-saved.png", "bulk-skills.png", "bulk-mobile.png", "sop.png", "prompt-skills.png", "draft-ready.png", "frappe-apps.png", "languages.png", "git-report.png",
  // files and documents
  "memory.png", "docs-folders.png", "markdown-reader.png", "share-access.png", "docs-sync.png", "upload-question.png", "drive.png", "files.png", "retention.png", "backup.png", "mac-setup-backup.png", "guest-docs.png",
  // code and services
  "github-project.png", "github-accounts.png", "github-expiry.png", "github-renew.png", "github-token.png", "connected-projects.png",
]);

const inGuide = sections.flatMap((s) => [...s.text.matchAll(/!\[([^\]]*)\]\(\/guide\/([^)]*)\.webp\)/g)].map(([, words, name]) => ({ at: s.name, words, name })));
const inPages = pages.flatMap((p) => [...p.text.matchAll(/!\[([^\]]*)\]\(screen%20shots\/([^)]*)\)/g)].map(([, words, file]) => ({ at: p.name, words, file: decodeURIComponent(file) })));
const taken = (await Promise.all(files(SHOTS, ".mjs").map(async (n) => (await import(path.join(SHOTS, n))).default as { shots: { name: string }[] }))).flatMap((g) => g.shots.map((s) => s.name));

test("every section of the Guide and every user page shows a picture", () => {
  const having = new Set([...inGuide, ...inPages].map((p) => p.at)), all = [...sections, ...pages].map((p) => p.name);
  assert.deepEqual(all.filter((at) => !having.has(at) && !WITHOUT.has(at)), [], "no picture");
  assert.deepEqual([...WITHOUT].filter((at) => having.has(at) || !all.includes(at)), [], "has one now, so it leaves the list");
});

test("each picture of the Guide is there in both looks, and none is left over", () => {
  const named = [...new Set(inGuide.map((p) => p.name))].sort();
  assert.deepEqual(files(PICTURES, ".webp"), named.flatMap((n) => [`${n}.dark.webp`, `${n}.webp`]).sort());
  const index = readFileSync(path.join(PICTURES, "index.ts"), "utf8");
  for (const n of named) assert.ok(index.includes(`"/guide/${n}.webp"`), `${n} is not in index.ts: run npm run pictures`);
});

test("each picture of the user pages is there, and none is left over", () => {
  assert.deepEqual([...new Set(inPages.map((p) => p.file))].filter((f) => !existsSync(path.join(SCREENS, f))), [], "missing");
  const all = pages.map((p) => p.text).join("\n");
  assert.deepEqual(readdirSync(SCREENS).filter((f) => !f.startsWith(".") && !all.includes(encodeURIComponent(f))), [], "no page shows it");
});

test("the command can take each picture again, and takes none that nobody sees", () => {
  const byHand = [...new Set(inPages.map((p) => p.file))].filter((f) => !f.endsWith(".webp"));
  assert.deepEqual(byHand.filter((f) => !BY_HAND.has(f)), [], "describe it in scripts/guide-pictures/shots, and name the .webp");
  assert.deepEqual([...BY_HAND].filter((f) => !byHand.includes(f)), [], "replaced, so it leaves the list");
  assert.equal(new Set(taken).size, taken.length, "two pictures have one name");
  const wanted = new Set([...inGuide.map((p) => p.name), ...inPages.filter((p) => p.file.endsWith(".webp")).map((p) => p.file.slice(0, -5))]);
  assert.deepEqual([...wanted].filter((n) => !taken.includes(n)), [], "not described in scripts/guide-pictures/shots");
  assert.deepEqual(taken.filter((n) => !wanted.has(n)), [], "described there, and named by no text");
});

test("the words of a picture say what is to be seen, and it stands outside a list", () => {
  for (const p of [...inGuide, ...inPages]) assert.ok(p.words.split(" ").length >= 4, `${p.at}: "${p.words}"`);
  for (const { name, text } of [...sections, ...pages]) for (const line of text.split("\n")) assert.ok(!line.includes("![") || line.startsWith("!["), `${name}: ${line.slice(0, 80)}`);
});

test("a picture is small enough for a slow line, and Claude's text has none", () => {
  for (const f of files(PICTURES, ".webp")) assert.ok(statSync(path.join(PICTURES, f)).size < 160_000, `${f} has more than 160 KB: cut out a smaller part`);
  assert.doesNotMatch(guideMarkdown(), /\]\(\/guide\//);
});
