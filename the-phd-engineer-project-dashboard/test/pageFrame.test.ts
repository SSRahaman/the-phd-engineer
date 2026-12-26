import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/*
  The frame around every page says who is signed in. A page built in advance says "nobody, and no sign-in here"
  to everyone, and the browser believes it on every page opened afterwards (#card1555).
*/
const app = path.resolve(import.meta.dirname, "../src/app");
const files = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((f) => /(^|\/)(layout|template|page|not-found|error|global-error|loading|default)\.tsx$/.test(f));
const source = (f: string) => readFileSync(path.join(app, f), "utf8");

test("the page frame is rendered for the person who asks", () => {
  assert.match(source("layout.tsx"), /^export const dynamic = "force-dynamic";$/m);
});

test("no page asks to be built in advance after all", () => {
  assert.ok(files.length > 20, `found only ${files.length} pages`);
  const early = files.filter((f) => /force-static|generateStaticParams|export const revalidate|export const dynamic = (?!"force-dynamic")/.test(source(f)));
  assert.deepEqual(early, []);
});
