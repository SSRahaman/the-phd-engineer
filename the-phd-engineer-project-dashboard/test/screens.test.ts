import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  scripts/screens.mjs photographs the pages of a running dashboard with a browser the machine
  already has. What it decides without a browser is tested here: which address it may go to, what
  a picture is called, and what the options mean. The photographing itself needs a real browser
  and a running app, so it is run by hand (README, "Looking at the screens").
*/
const { DEFAULT_PAGES, SIZES, findBrowser, isLocal, parseArgs, slugOf } = await import("../scripts/screens.mjs");

test("only this machine's own address is photographed: a deployed dashboard is refused", () => {
  for (const ok of ["http://127.0.0.1:4319", "http://localhost:3000", "http://127.0.0.1"]) assert.equal(isLocal(ok), true, ok);
  for (const no of ["https://127.0.0.1:4319", "http://example.com", "http://127.0.0.1.example.com", "http://192.168.1.4:4319", "http://[::1]:4319", "file:///etc/passwd", "not a url", ""]) {
    assert.equal(isLocal(no), false, no);
  }
  assert.throws(() => parseArgs(["--url", "https://dashboard.example.com"]), /must be this machine's own address/);
});

test("a picture's name is safe on any disk and tells the page: no slash, no query mark, never empty", () => {
  assert.equal(slugOf("/"), "home");
  assert.equal(slugOf("/skills"), "skills");
  assert.equal(slugOf("/projects/Ab_12?tab=board&sub=x"), "projects-ab-12-tab-board-sub-x");
  assert.equal(slugOf("/../../etc/passwd"), "etc-passwd");
  assert.match(slugOf(`/${"a".repeat(300)}`), /^a{80}$/);
});

test("the options: defaults are the navigation's pages at desktop and phone in both themes; a wrong value says what is taken", () => {
  const d = parseArgs([]);
  assert.deepEqual(d.pages, DEFAULT_PAGES);
  assert.deepEqual(d.sizes, ["desktop", "phone"]);
  assert.deepEqual(d.themes, ["light", "dark"]);
  assert.equal(d.strict, false);
  const o = parseArgs(["--url", "http://127.0.0.1:4388/", "--pages", "/skills, /projects/x?tab=board", "--sizes", "tablet", "--themes", "dark", "--click", "text=Add card", "--strict"]);
  assert.equal(o.url, "http://127.0.0.1:4388");
  assert.deepEqual(o.pages, ["/skills", "/projects/x?tab=board"]);
  assert.deepEqual(o.sizes, ["tablet"]);
  assert.deepEqual(o.click, ["text=Add card"]);
  assert.equal(o.strict, true);
  assert.throws(() => parseArgs(["--sizes", "watch"]), /--sizes takes phone, tablet, tablet-wide, desktop, large, not watch/);
  assert.throws(() => parseArgs(["--themes", "sepia"]), /--themes takes light, dark/);
  assert.throws(() => parseArgs(["--pages", "skills"]), /a page starts with "\/"/);
  assert.throws(() => parseArgs(["--out"]), /--out needs a value/);
  assert.throws(() => parseArgs(["--frobnicate"]), /unknown option/);
});

test("the sizes are the five docs/ui-spec.md §4b names", () => {
  assert.deepEqual(Object.entries(SIZES).map(([k, v]) => `${k} ${v.width}x${v.height}`),
    ["phone 390x844", "tablet 820x1180", "tablet-wide 1180x820", "desktop 1440x900", "large 2168x1150"]);
});

test("the browser: PHD_BROWSER names one outright (and a wrong path is not silently replaced); otherwise the first on the PATH", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-screens-test-"));
  try {
    const fake = path.join(dir, "chromium");
    writeFileSync(fake, "");
    assert.equal(findBrowser({ PHD_BROWSER: fake }), fake);
    assert.equal(findBrowser({ PHD_BROWSER: path.join(dir, "missing") }), null, "a named browser that is not there is an error, not a fallback");
    // No named browser: one of the well-known applications if this machine has it, else the PATH.
    const found = findBrowser({ PATH: dir });
    assert.ok(found === fake || (found !== null && found.startsWith("/Applications/")), String(found));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
