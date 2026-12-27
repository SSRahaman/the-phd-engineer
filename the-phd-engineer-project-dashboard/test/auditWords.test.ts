/** Access → Audit says in words what happened (#card1665). An event without words was shown as its code, `guest.grant`. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const src = path.resolve(import.meta.dirname, "../src");
const read = (at: string) => readFileSync(path.join(src, at), "utf8");
const events = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f))
  .flatMap((f) => [...read(f).matchAll(/\b(?:audit|say)\(([^,)]*)/g)].flatMap((m) => [...m[1].matchAll(/"([a-z_]+\.[a-z_]+)"/g)].map((x) => x[1])));

test("every event of the security log has words", () => {
  const words = [...read("components/access/AuditTab.tsx").matchAll(/^ {2}"([a-z_.]+)": "[A-Z][^"]+",$/gm)].map((m) => m[1]);
  assert.ok(events.length > 40 && events.includes("backup.download") && events.includes("device.deny"), `the events are found: ${events.length}`);
  assert.deepEqual([...new Set(events)].filter((e) => !words.includes(e)), []);
  assert.deepEqual(words.filter((w) => !events.includes(w)), [], "no words for an event that no longer exists");
});
