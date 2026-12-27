import { test } from "node:test";
import assert from "node:assert/strict";
import { failure, type Reply } from "../src/components/board/api";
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
