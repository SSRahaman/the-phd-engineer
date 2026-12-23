import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/*
  The table of screens in src/app/README.md, held to the folder it describes.

  >>> WHY this test exists: the table had drifted three ways at once. It listed two screens that
  were removed long ago, lacked seven that exist, and named one that was never built. Nothing
  fails when a README is wrong, so the wrong table is what the next reader (a person, or Claude
  reading the project) plans from. Now a screen cannot be added, renamed or removed without the
  table changing in the same commit.
*/

const APP = path.join("src", "app");

/** Every folder under src/app that holds a page.tsx, as the address it serves. The API is not a screen. */
function screens(): string[] {
  const found: string[] = [];
  const walk = (dir: string, route: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (dir === APP && name === "api") continue;
        walk(full, /^\(.+\)$/.test(name) ? route : `${route}/${name}`); // Next leaves a folder in brackets out of the address
      } else if (name === "page.tsx") found.push(route || "/");
    }
  };
  walk(APP, "");
  return found.sort();
}

/** The addresses named in the first cell of each table row, between backticks. */
function documented(): string[] {
  const rows = readFileSync(path.join(APP, "README.md"), "utf8").split("\n").filter((l) => l.startsWith("| `/"));
  const routes: string[] = [];
  for (const row of rows) {
    const first = row.split("|")[1];
    for (const m of first.matchAll(/`([^`]+)`/g)) routes.push(m[1]);
  }
  return routes;
}

test("every screen has a row in src/app/README.md, and every row is a screen that exists", () => {
  const real = screens();
  const rows = documented();
  assert.ok(real.length >= 15, "the walk found the app's screens");
  assert.ok(rows.includes("/api/*"), "the API has its one row, pointing at its own README");
  const named = rows.filter((r) => r !== "/api/*").sort();
  assert.deepEqual(named.filter((r) => !real.includes(r)), [], "rows that name no page");
  assert.deepEqual(real.filter((r) => !named.includes(r)), [], "pages with no row");
  assert.equal(new Set(named).size, named.length, "no address is described twice");
});

test("the walk reads addresses the way Next serves them", () => {
  const real = screens();
  for (const known of ["/", "/projects/[id]", "/skills/[name]", "/oauth/authorize", "/connect"]) {
    assert.ok(real.includes(known), `${known} is a screen`);
  }
  assert.ok(!real.some((r) => r.startsWith("/api")), "an API route is not a screen");
});
