import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load, told } from "./screen";

/* A longer text that is pasted or typed: a field says what it did not take, and an editor takes every picture of it (#card1796, #card1801). */
const { watchLimits } = await load({ watchLimits: "@/components/ui/fieldLimits" }) as unknown as { watchLimits(): () => void };

test("a field with a limit says when the end of a pasted text is missing", () => {
  let paste: (e: object) => void = () => assert.fail("nobody listens");
  Object.assign(document, { addEventListener: (name: string, fn: typeof paste) => { if (name === "paste") paste = fn; } });
  const end = watchLimits();
  const says = (text: string, field: object, more: object = {}) => { told.length = 0; paste({ target: field, clipboardData: { getData: () => text }, ...more }); return told[0]; };
  const field = { value: "", maxLength: 120, selectionStart: 0, selectionEnd: 0 };
  assert.equal(says("x".repeat(155), field), "What you pasted is too long for this field, which takes 120 characters. The last 35 are not in it.");
  assert.equal(says("x".repeat(4001), { ...field, maxLength: 4000 }), "What you pasted is too long for this field, which takes 4,000 characters. The last one is not in it.");
  assert.equal(says("x".repeat(120), field), undefined);
  assert.equal(says(`${"x".repeat(120)}\r\n`, field), undefined, "the end of the line is no letter");
  const full = { ...field, value: "y".repeat(110), selectionStart: 110, selectionEnd: 110 };
  assert.match(says("x".repeat(20), full), /The last 10 are not in it/, "with what stands there already");
  assert.equal(says("x".repeat(20), { ...full, selectionStart: 100 }), undefined, "and without what it takes the place of");
  for (const [what, other] of [["no limit", { ...field, maxLength: -1 }], ["no field", {}], ["only to read", { ...field, readOnly: true }]] as const) assert.equal(says("x".repeat(500), other), undefined, what);
  assert.equal(says("x".repeat(500), field, { defaultPrevented: true }), undefined, "the field did something else with it");
  end();
  assert.match(readFileSync(new URL("../src/components/AppShell.tsx", import.meta.url), "utf8"), /useEffect\(watchLimits, \[\]\);/);
});

test("a field that is full says it once, until there is room again", () => {
  let type: (e: object) => void = () => assert.fail("nobody listens");
  Object.assign(document, { addEventListener: (name: string, fn: typeof type) => { if (name === "beforeinput") type = fn; } });
  const end = watchLimits(), field = { value: "x".repeat(299), maxLength: 300, selectionStart: 299, selectionEnd: 299 };
  const says = (inputType = "insertText", on: object = field) => { told.length = 0; type({ target: on, inputType }); return told[0]; };
  assert.equal(says(), undefined, "the last letter fits");
  Object.assign(field, { value: "x".repeat(300), selectionStart: 300, selectionEnd: 300 });
  assert.equal(says("deleteContentBackward"), undefined);
  assert.equal(says(), "This field is full. It takes 300 characters.");
  assert.equal(says(), undefined, "one message, not one for each key");
  field.selectionStart = 290;
  assert.equal(says(), undefined, "it takes the place of what is selected");
  field.selectionStart = 300;
  assert.equal(says("insertLineBreak"), undefined, "Enter in a field of one line sends the form, and puts nothing in");
  assert.match(says(), /full/, "and full again");
  assert.match(says("insertLineBreak", { ...field, type: "textarea" }), /full/, "in a long text it is one character more");
  assert.equal(says("insertFromPaste", { ...field }), undefined, "a pasted text has its own message");
  assert.equal(says("insertText", { ...field, maxLength: -1 }), undefined, "no limit");
  end();
});

test("an editor takes every picture that is pasted, and says when one arrived too late", () => {
  for (const f of ["DocEditor", "RichEditor", "MarkdownEditor"]) {
    const code = readFileSync(new URL(`../src/components/${f}.tsx`, import.meta.url), "utf8");
    assert.match(code, /The upload finished after you left this page\. Insert the image again\./, f);
    assert.doesNotMatch(code, /files \?\? \[\]\)\[0\]/, `${f}: the first one only`);
  }
});

test("a new password is not cut in the field: the server says that it is too long", () => {
  for (const f of ["access/PasswordTab", "auth/JoinForm", "auth/SetupForm"]) assert.doesNotMatch(readFileSync(new URL(`../src/components/${f}.tsx`, import.meta.url), "utf8"), /autoComplete="new-password" maxLength/, f);
});
