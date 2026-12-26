import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { COLLECTION_PLAN, FOLDER_PLAN, TABLE_PLAN, WITHHELD, settingLeftOut } from "../src/lib/backup/plan";
import { ENVIRONMENT } from "../src/lib/backup/environment";
import { BUCKET_LAYOUT } from "../src/lib/store/bucketLayout";
import * as registry from "../src/lib/store/collections";
import { TABLES } from "../src/lib/store/rows";

/*
  Everything the dashboard stores is in the backup, or is left out with a reason (#card1351).

  >>> WHY a test: a table, a collection or a folder that nobody thought of makes a backup that looks
  whole. It is found missing after the restore, when the old dashboard is gone. The folder of pictures
  in documentation pages had been missing from BUCKET_LAYOUT itself for two weeks.
*/

/** Every collection of the registry by its name, and whether it is split into partitions. */
const collections = new Map(Object.values(registry).flatMap((v): [string, boolean][] =>
  typeof v === "string" ? [[v, false]] : typeof v === "function" ? [[(v as (key: string) => string)("x").split("/")[0], true]] : []));

const same = (planned: Iterable<string>, stored: Iterable<string>, what: string) =>
  assert.deepEqual([...planned].sort(), [...stored].sort(), `${what}: give a new one its line in src/lib/backup/plan.ts, with its reason, and remove the line of one that is gone`);

test("every table, collection and folder is in the backup or left out, with a reason", () => {
  same(Object.keys(TABLE_PLAN), TABLES, "tables");
  same(Object.keys(COLLECTION_PLAN), collections.keys(), "collections");
  same(Object.keys(FOLDER_PLAN), BUCKET_LAYOUT.map((f) => f.prefix), "folders of the file store");
  for (const [name, choice] of [TABLE_PLAN, COLLECTION_PLAN, FOLDER_PLAN].flatMap((p) => Object.entries(p))) {
    assert.ok("in" in choice ? choice.in.trim() : choice.out.trim().length > 15, `${name}: say in words what it holds, or why it is left out`);
  }
});

test("a collection that is split says whose ids name its parts, or the walk could not find them", () => {
  for (const [name, choice] of Object.entries(COLLECTION_PLAN)) {
    assert.equal("in" in choice && choice.per !== undefined, "in" in choice && collections.get(name) === true, name);
  }
});

test("what can expire or lets someone in stays out", () => {
  const out = (name: string) => "out" in COLLECTION_PLAN[name];
  // The audit log expires too, after 180 days. It is the record of who did what, so it is in.
  for (const name of registry.TTL_COLLECTIONS) assert.equal(out(name), name !== registry.AUDIT, name);
  assert.ok(out(registry.OAUTH_CLIENTS) && out(registry.CLAUDE_CLAIMS));
  assert.ok("out" in TABLE_PLAN.api_keys && "out" in FOLDER_PLAN["skills/staging/"]);
  assert.ok(settingLeftOut("selfcheck") && settingLeftOut("github-status-c1"));
  assert.equal(settingLeftOut("files"), null);
});

test("each withheld field belongs to something that is in the backup", () => {
  for (const { table, collection, fields } of WITHHELD) {
    assert.ok("in" in (table ? TABLE_PLAN[table] : COLLECTION_PLAN[collection!]) && fields.length > 0);
  }
});

/** Every environment variable the server's code reads, by the ways it reads them. */
function variablesRead(): Set<string> {
  const found = new Set<string>();
  const src = path.join(import.meta.dirname, "../src");
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const m of readFileSync(path.join(src, file), "utf8").matchAll(/process\.env\.([A-Z][A-Z0-9_]+)|\b(?:env|pick|megabytes)\("([A-Z][A-Z0-9_]+)"|_ENV = "([A-Z][A-Z0-9_]+)"/g)) found.add(m[1] ?? m[2] ?? m[3]);
  }
  return found;
}

test("every environment variable the app reads is in the credentials file or left out, with a reason", () => {
  same(Object.keys(ENVIRONMENT), variablesRead(), "environment (src/lib/backup/environment.ts)");
  for (const [name, choice] of Object.entries(ENVIRONMENT)) assert.ok(("in" in choice ? choice.in : choice.out).length > 15, name);
  // >>> RULE: this dashboard's own secret never leaves it. The new dashboard has one of its own.
  for (const name of ["PHD_SECRET", "PHD_CRON_SECRET", "PHD_SETUP_CODE"]) assert.ok("out" in ENVIRONMENT[name], name);
  for (const name of ["GOOGLE_OAUTH_CLIENT_SECRET", "GITHUB_OAUTH_CLIENT_SECRET", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "PHD_DATABASE_URL"]) assert.ok("in" in ENVIRONMENT[name], name);
});
