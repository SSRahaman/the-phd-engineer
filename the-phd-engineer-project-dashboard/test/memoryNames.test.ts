import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/*
  What the server keeps in memory hangs off `globalThis.__phd…`, because the proxy and the routes can be compiled apart from each
  other in one process.

  >>> WHY one file for each name: TypeScript says nothing when two files give one name two types. `__phdClaimed` was a yes in
  auth/users.ts and a list in claude/sync.ts. Whoever came second broke: questions lost their conversation, and nobody saw why (#card2000).
*/

const src = path.resolve(import.meta.dirname, "../src");

test("each name on globalThis belongs to one file", () => {
  const where = new Map<string, Set<string>>();
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    for (const [name] of readFileSync(path.join(src, file), "utf8").matchAll(/\b__phd\w+/g)) where.set(name, (where.get(name) ?? new Set()).add(file));
  }
  assert.ok(where.size > 15, `the names were not found (${where.size})`);
  assert.deepEqual([...where].filter(([, files]) => files.size > 1).map(([name, files]) => `${name}: ${[...files].join(" and ")}`), []);
});
