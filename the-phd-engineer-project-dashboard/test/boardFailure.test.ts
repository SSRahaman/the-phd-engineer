import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { failure, refusal, type Reply } from "../src/components/board/api";
import { PROJECT_GONE } from "../src/lib/projectGone";

const says = (status: number) => failure("The title was not saved.", { ok: false, status, data: null, error: "card not found" } satisfies Reply);

test("something that is gone is not called a save to try again (#card1567)", () => {
  assert.equal(says(404), "The title was not saved. This was deleted meanwhile. Copy any text you need, then load the page again.");
  // Every other failure can pass, so there trying again is the thing to do.
  assert.match(says(500), /Try again\.$/);
  assert.match(says(0), /try again\.$/);
  assert.equal(failure("The note was not saved.", { ok: false, status: 404, data: null, error: PROJECT_GONE }), PROJECT_GONE, "the whole project is gone: loading the page again does not help (#card1576)");
  for (const status of [0, 401, 404, 409, 413, 500]) assert.doesNotMatch(says(status), /card not found/, "the server's own words are not for a person");
});

test("a refused text is told with the server's reason and its numbers, and nothing is said twice (#card1796)", () => {
  const reply = (status: number, error: string | null): Reply => ({ ok: false, status, data: null, error });
  const why = (status: number, error: string | null) => failure("The title was not saved.", reply(status, error));
  const long = "The title is too long: 412 characters, and 300 is the most. Nothing was saved.";
  assert.equal(why(413, long), "The title was not saved. The title is too long: 412 characters, and 300 is the most.");
  assert.equal(why(413, `${long} Split it into shorter pages.`), "The title was not saved. The title is too long: 412 characters, and 300 is the most. Split it into shorter pages.", "what helps stays");
  assert.equal(why(400, "The brand colour must be a hex value such as #2f5bd3. Nothing was saved."), "The title was not saved. The brand colour must be a hex value such as #2f5bd3.");
  // Words for programs, and a page of the host in front of the dashboard, which has no reason at all.
  assert.equal(why(400, "title is required"), "The title was not saved. Try again.");
  assert.equal(why(400, "tags must be a list of texts. Nothing was saved."), "The title was not saved. Try again.");
  assert.equal(why(413, null), "The title was not saved. It is too large to save. Shorten it or remove an image.");
  // The other one gives the server's words alone.
  assert.equal(refusal("The title was not saved.", reply(413, long)), long);
});

test("what a card says about one of its fields is a sentence: the name of the field is singular (#card1797)", () => {
  const drawer = readFileSync(new URL("../src/components/board/CardDrawer.tsx", import.meta.url), "utf8");
  const names = [...drawer.matchAll(/patch\(.*, "(The [^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(names.length >= 5, "each one is followed by \"was not saved.\"");
  assert.deepEqual(names.filter((n) => /^The \w+s\b/.test(n)), []);
});
