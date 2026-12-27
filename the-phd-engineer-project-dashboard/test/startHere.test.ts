import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { startHere } from "../src/components/ui/startHere";

/*
  A form that opens inside a page, below a list. On a product with six services "Connect a project" opened its form two
  windows further down on a phone, and nothing on the screen changed (#card1611).
*/
test("the keyboard goes on in the first field, and what has no field is left alone", () => {
  const asked: string[] = [], focused: string[] = [];
  const form = { querySelector: (what: string) => { asked.push(what); return { focus: () => { focused.push(what); } }; } } as unknown as HTMLElement;
  assert.equal(startHere(form), undefined, "React takes an answer for the way to clean up");
  assert.equal(asked.length, 1);
  assert.deepEqual(focused, asked);
  for (const nothing of [null, { querySelector: () => null } as unknown as HTMLElement]) assert.equal(startHere(nothing), undefined);
});

test("each form that connects a project starts there", () => {
  const dir = path.resolve(import.meta.dirname, "../src/components");
  const forms = readdirSync(dir).filter((f) => /Connections?Panel\.tsx$/.test(f)).map((f) => readFileSync(path.join(dir, f), "utf8"));
  assert.equal(forms.length, 2);
  for (const text of forms) assert.match(text, /<form ref=\{startHere\}/);
});
