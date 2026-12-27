import { test } from "node:test";
import assert from "node:assert/strict";
import { handOver } from "../src/components/ui/useEarlyWords";

/*
  Words typed before the page's script runs (#card1613). React notes what a field holds when it takes it over, by a setter of
  its own on that field, and tells the form of a change only when the field holds something else than it noted. The stand-in
  below does the same. The whole way, with a real browser and a script that comes late, was tried by hand before the release.
*/
class Field {
  held: string; defaultValue: string; heard: string[] = [];
  constructor(written: string, typed: string) { this.defaultValue = written; this.held = typed; }
  get value() { return this.held; }
  set value(words: string) { this.held = words; }
  dispatchEvent: (event: Event) => boolean = () => true;
}
function taken(written: string, typed: string): Field {
  const field = new Field(written, typed);
  let noted = field.value;
  Object.defineProperty(field, "value", { configurable: true, get: () => field.held, set: (words: string) => { noted = words; field.held = words; } });
  field.dispatchEvent = (event) => { if (event.type === "input" && event.bubbles && field.held !== noted) { noted = field.held; field.heard.push(field.held); } return true; };
  return field;
}
const after = (field: Field) => { handOver(field as unknown as HTMLInputElement); return field; };

test("the form hears what was typed before its script, once, and the field keeps it", () => {
  const field = after(taken("", "owner@example.com"));
  assert.deepEqual(field.heard, ["owner@example.com"]);
  assert.equal(field.value, "owner@example.com");
});

test("a field that nobody touched is left alone", () => {
  assert.deepEqual(after(taken("", "")).heard, []);
  assert.deepEqual(after(taken("BCDF-GHJK", "BCDF-GHJK")).heard, [], "a code that came with the address");
});
