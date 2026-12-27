/** The Guide names only things that exist: sections, pages, `phd` commands and Claude's tools. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_STORAGE_BACKEND = "memory";
const { GUIDE, guideMarkdown } = await import("../src/lib/guide");
const { renderMarkdown } = await import("../src/lib/markdown");
const { buildTools } = await import("../src/app/api/mcp/tools");

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const all = guideMarkdown();

test("every section has its own address and belongs to one unbroken group", () => {
  assert.equal(new Set(GUIDE.map((s) => s.id)).size, GUIDE.length);
  const groups = GUIDE.map((s) => s.group).filter((g, i, list) => g !== list[i - 1]);
  assert.equal(new Set(groups).size, groups.length, "a group that appears twice splits the list on the left");
  // addresses used in the user guide and in links people have saved
  for (const id of ["overview", "connect", "sync", "sop", "board", "tools"]) assert.ok(GUIDE.some((s) => s.id === id), id);
});

test("every link in the Guide leads to a section or a page of the app", () => {
  const links = [...all.matchAll(/\]\((\/[^)]*)\)/g)].map((m) => new URL(m[1], "http://dashboard"));
  assert.ok(links.length > 20);
  for (const url of links) {
    assert.ok(existsSync(new URL(`../src/app${url.pathname}/page.tsx`, import.meta.url)), url.pathname);
    const section = url.searchParams.get("section");
    if (section) assert.ok(GUIDE.some((s) => s.id === section), section);
  }
});

test("every phd command in the Guide is one the agent has", () => {
  const cli = read("../../the-phd-engineer/bin/cli.mjs");
  const known = new Set([...cli.matchAll(/case "([a-z]+)"/g)].map((m) => m[1]));
  const code = [...all.matchAll(/`(phd (?!documentation)[^`]+)`/g)].map((m) => m[1]).concat([...all.matchAll(/^ *(phd .+)$/gm)].map((m) => m[1]));
  assert.ok(code.length > 30);
  for (const command of code) assert.ok(known.has(command.split(" ")[1]), command);
  for (const flag of ["--update", "--remove", "--fetch", "--delete"]) assert.ok(cli.includes(flag), flag);
});

test("the last section lists exactly the tools Claude has", () => {
  const listed = new Set([...GUIDE.find((s) => s.id === "tools")!.body.matchAll(/`(phd_[a-z_]+)`/g)].map((m) => m[1]));
  for (const local of ["phd_index_project", "phd_git_sync", "phd_sync_session", "phd_save_skill"]) assert.ok(listed.delete(local), local);
  assert.deepEqual([...listed].sort(), buildTools({ origin: "http://dashboard", headers: {} }).map((t) => t.name).sort());
});

test("no Markdown is left over as text on the page", () => {
  for (const s of GUIDE) {
    const text = renderMarkdown(s.body).replace(/<pre>[\s\S]*?<\/pre>|<code>.*?<\/code>/g, "").replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(text, /\*\*|`|\]\(|^\s*#/m, s.id);
    // the renderer numbers each list from 1. A command inside a step stands three spaces in; at the edge it breaks the list, and the numbers are wrong
    const shown = [...renderMarkdown(s.body).matchAll(/<ol>[^]*?<\/ol>/g)].flatMap((list) => [...list[0].matchAll(/<li>/g)].map((_, i) => i + 1));
    assert.deepEqual([...s.body.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1])), shown, s.id);
  }
});

test("background sync is described in the same words in the app, GUIDE.md and the user guide", () => {
  // each names a page in its own way: a link inside the app, a full address, or only the name
  const plain = (text: string) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replaceAll("**", "");
  const lines = plain(GUIDE.find((s) => s.id === "sync")!.body.split("\n### ")[0]).split("\n").filter(Boolean);
  for (const command of ["status", "context start", "context stop", "context sync"]) assert.ok(lines.some((l) => l.startsWith("| ") && l.includes(`\`phd ${command}\``)), command);
  for (const file of ["../../GUIDE.md", "../../phd documentation/user documentation/05-connect-mac.md"]) {
    const there = new Set(plain(read(file)).split("\n"));
    for (const line of lines) assert.ok(there.has(line), `${file}: ${line}`);
  }
});

test("the lines that give a service its own repository keep its passwords out of Git", () => {
  // The list of the master folder may say `backend/.env`. Inside `backend` that means nothing, so the lines have to name `.env` themselves (#card1607).
  const texts = [GUIDE.find((s) => s.id === "services")!.body, read("../../phd documentation/user documentation/13-several-services.md")];
  const [lines, there] = texts.map((text) => text.match(/^ {3}git init -b main\n[^]*?(?=^ {3}```)/m)![0].replace(/^ {3}/gm, ""));
  assert.equal(there, lines, "the Guide and the user page give the same lines");

  const master = mkdtempSync(path.join(tmpdir(), "phd-services-")), service = path.join(master, "my backend");
  try {
    for (const file of [".env", ".env.local", "node_modules/a/index.js", "src/index.js", "secrets.txt"]) {
      mkdirSync(path.dirname(path.join(service, file)), { recursive: true });
      writeFileSync(path.join(service, file), "made up");
    }
    writeFileSync(path.join(service, ".gitignore"), "dist"); // no line end, as many editors leave it
    writeFileSync(path.join(master, ".gitignore"), "my backend/.env\n/website/\nsecrets.txt\n");
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const listed = execFileSync("bash", ["-c", lines], { cwd: service, encoding: "utf8", env }).split("\n").filter((l) => l.startsWith("add "));
    assert.deepEqual(listed, ["add '.gitignore'", "add 'src/index.js'"]);
    assert.deepEqual(readFileSync(path.join(service, ".gitignore"), "utf8").split("\n").slice(0, 2), ["dist", ".env*"], "the list that was there stays whole");
  } finally {
    rmSync(master, { recursive: true, force: true });
  }
});

test("the update command is never named without saying that phd is updated first", () => {
  // The owner ran `phd setup --update` with a phd that was older than the option (#card1300).
  const guide = GUIDE.find((s) => s.id === "commands")!.body.split("\n").find((l) => l.includes("phd setup --update"))!;
  assert.match(guide, /Connect.*does both/);
  assert.match(GUIDE.find((s) => s.id === "help")!.body, /unknown option.*\/connect/);
  for (const file of ["GUIDE.md", "phd documentation/user documentation/05-connect-mac.md", "phd documentation/user documentation/11-help.md"])
    assert.match(read(`../../${file}`), /unknown option/, file);
});
