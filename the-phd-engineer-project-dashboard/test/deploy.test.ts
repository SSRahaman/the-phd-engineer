import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The deployment: what Firestore must be told, what the deploy script sets, and the self-check
  the script ends on.

  >>> WHY: none of this is exercised by using the app locally. An index declared in the code but
  missing from the file the script reads, or an environment variable the script sets under a
  name the app does not read, is found on a live deployment — by a slow page or a sign-in link
  that points nowhere. These fail in `npm test` instead.
*/

const root = path.resolve(import.meta.dirname, "..");
const dir = mkdtempSync(path.join(tmpdir(), "phd-deploy-"));
const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const gcsEmulated = Boolean(process.env.STORAGE_EMULATOR_HOST);
const BUCKET = `phd-deploy-${Date.now().toString(36)}`;

if (emulated) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `dep${Date.now().toString(36)}`;
  delete process.env.PHD_FIRESTORE_DATABASE;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
if (gcsEmulated) {
  process.env.PHD_OBJECTS_BACKEND = "gcs";
  process.env.PHD_GCS_BUCKET = BUCKET;
  process.env.PHD_GCP_PROJECT = "demo-phd";
} else {
  process.env.PHD_OBJECTS_BACKEND = "fs";
  delete process.env.PHD_GCS_BUCKET;
}
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-deploy";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
delete process.env.PHD_CRON_SECRET;

const { firestoreIndexes, describeIndex } = await import("../src/lib/store/firestore/indexes");
const { TTL_COLLECTIONS, FLAT_COLLECTIONS, SETTINGS } = await import("../src/lib/store/collections");
const { BUCKET_LAYOUT } = await import("../src/lib/store/bucketLayout");
const { getDocStore, resetStores } = await import("../src/lib/store");
const { cloudStatus, signingCheck } = await import("../src/lib/cloudStatus");
const { POST: cronSetup } = await import("../src/app/api/cron/setup/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

test("deploy/firestore.indexes.json is exactly what the code declares", () => {
  const file = JSON.parse(readFileSync(path.join(root, "deploy/firestore.indexes.json"), "utf8"));
  assert.deepEqual(file, JSON.parse(JSON.stringify(firestoreIndexes("phd"))), "run `npm run indexes` and commit the result");
});

test("every expiring collection has a TTL policy, on the collection the adapter really writes to", () => {
  const { indexes, fieldOverrides } = firestoreIndexes("phd");
  const ttl = fieldOverrides.filter((o) => o.ttl);
  assert.deepEqual(ttl.map((o) => o.collectionGroup).sort(), TTL_COLLECTIONS.map((c) => `phd_x_${c}`).sort());
  assert.ok(ttl.every((o) => o.fieldPath === "expireAt"));
  for (const c of TTL_COLLECTIONS) assert.ok((FLAT_COLLECTIONS as readonly string[]).includes(c), `${c} is not a known collection`);
  // A composite index needs at least two fields and ends on the sorted one.
  for (const i of indexes) {
    assert.ok(i.fields.length >= 2, describeIndex(i));
    assert.equal(new Set(i.fields.map((f) => f.fieldPath)).size, i.fields.length, describeIndex(i));
  }
  assert.equal(new Set(indexes.map(describeIndex)).size, indexes.length, "the same index is declared twice");
  // Another prefix moves every app collection and leaves the shared sub-collection names alone.
  const other = firestoreIndexes("team2");
  assert.ok(other.indexes.every((i) => i.collectionGroup.startsWith("team2_")));
  assert.deepEqual(other.fieldOverrides.filter((o) => !o.ttl).map((o) => o.collectionGroup), ["blobs", "rows"]);
});

test("the bucket layout names each folder once, as a folder", () => {
  const prefixes = BUCKET_LAYOUT.map((f) => f.prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
  for (const p of prefixes) assert.match(p, /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)*\/$/, p);
  assert.ok(prefixes.includes("rich/") && prefixes.includes("claude/sessions/"));
});

test("the deploy script parses, and only sets settings the app reads", () => {
  const script = path.join(root, "deploy/deploy.sh");
  execFileSync("bash", ["-n", script]);
  assert.ok(statSync(script).mode & 0o100, "deploy/deploy.sh must be executable");
  const text = readFileSync(script, "utf8");
  const settings = text.slice(text.indexOf("service_settings() {"), text.indexOf("release() {"));
  const names = [...new Set([...settings.matchAll(/\b((?:PHD|GOOGLE_OAUTH|GITHUB_OAUTH)_[A-Z_]+)=/g)].map((m) => m[1]))];
  assert.ok(names.length >= 8, `found only ${names.join(", ")}`);
  const sources: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.tsx?$/.test(f.name)) sources.push(readFileSync(p, "utf8")); } };
  walk(path.join(root, "src/lib")); walk(path.join(root, "src/app/api"));
  const all = sources.join("\n");
  for (const n of names) assert.ok(all.includes(n), `the deploy script sets ${n}, which nothing in the app reads`);
  // The container must listen where Cloud Run sends traffic, and run the traced server.
  const docker = readFileSync(path.join(root, "Dockerfile"), "utf8");
  assert.match(docker, /PORT=8080/);
  // the body guard is loaded before the server, so request bodies are counted from the first byte
  assert.match(docker, /CMD \["node", "--require", "\.\/server\/bodyGuard\.cjs", "server\.js"\]/);
  assert.match(docker, /COPY --from=build [^\n]*\/app\/server \.\/server/, "the guard file must be in the image");
  assert.match(text, /--port 8080/);
  assert.match(readFileSync(path.join(root, "next.config.ts"), "utf8"), /output: "standalone"/);
  assert.match(readFileSync(path.join(root, "next.config.ts"), "utf8"), /preloadEntriesOnStart: false/, "a server starts because someone is waiting, so it must not load every page first");
});

test("the self-check does each thing for real, creates the bucket's folders, and reports no secret", async () => {
  if (gcsEmulated) {
    const made = await fetch(`${process.env.STORAGE_EMULATOR_HOST}/storage/v1/b?project=demo-phd`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: BUCKET }) });
    assert.ok(made.ok, `could not create the test bucket: ${made.status}`);
  }
  const before = await cloudStatus();
  assert.equal(before.ok, true, JSON.stringify(before.checks.filter((c) => c.state === "fail")));
  const byId = Object.fromEntries(before.checks.map((c) => [c.id, c]));
  assert.equal(byId.bucket.state, "ok", byId.bucket.detail);
  // `npm run test:sqlite` and `test:postgres` run this file on SQL, which declares no composite index.
  const sql = before.database.backend === "sqlite" || before.database.backend === "postgres";
  assert.equal(before.indexes.declared.length, sql ? 0 : firestoreIndexes().indexes.length, "the self-check lists every declared index");
  if (emulated) {
    assert.equal(byId.db.state, "ok", byId.db.detail);
    assert.equal(byId["db-write"].state, "ok", byId["db-write"].detail);
    assert.equal(byId.indexes.state, "ok", byId.indexes.detail);
  } else {
    // A PostgreSQL server keeps what it is given; the in-memory stand-ins (memory, an in-memory SQLite file) do not.
    assert.equal(byId.db.state, before.database.backend === "postgres" ? "ok" : "warn", "the in-memory database is a warning locally");
  }
  if (gcsEmulated) {
    assert.equal(byId.folders.state, "ok", "a folder that nobody used yet is no warning (cloudFolders.test.ts)");
    assert.ok(before.bucket.folders.every((f) => !f.present));
    const repaired = await cloudStatus({ repair: true });
    assert.ok(repaired.bucket.folders.every((f) => f.present || f.emptied));
    const again = await cloudStatus();
    assert.equal(again.checks.find((c) => c.id === "folders")!.state, "ok");
    assert.equal(again.bucket.folders.length, BUCKET_LAYOUT.length);
  } else {
    assert.ok(before.bucket.folders.every((f) => f.present), "a local folder needs no markers");
  }
  assert.doesNotMatch(JSON.stringify(before), /test-secret-for-deploy/);

  // Hosted without its settings is a failure the operator is told how to fix.
  process.env.PHD_MODE = "hosted";
  const saved = process.env.PHD_SECRET; delete process.env.PHD_SECRET;
  try {
    const hosted = await cloudStatus();
    const secret = hosted.checks.find((c) => c.id === "secret")!;
    assert.equal(secret.state, "fail");
    assert.ok(secret.fix);
    assert.equal(hosted.ok, false);
  } finally { process.env.PHD_MODE = "local"; process.env.PHD_SECRET = saved; }
});

test("the deploy's last call is closed without the scheduler secret, and answers with the check when given it", async () => {
  const call = (auth?: string) => cronSetup(new Request("http://127.0.0.1/api/cron/setup", { method: "POST", headers: auth ? { authorization: auth } : {} }));
  assert.equal((await call("Bearer anything")).status, 401, "no secret configured means closed, not open");
  process.env.PHD_CRON_SECRET = "cron-secret-for-test";
  try {
    assert.equal((await call()).status, 401);
    assert.equal((await call("Bearer wrong")).status, 401);
    const ok = await call("Bearer cron-secret-for-test");
    assert.equal(ok.status, 200);
    const body = await ok.json() as { ok: boolean; checks: unknown[] };
    assert.equal(body.ok, true);
    assert.ok(body.checks.length >= 2);
    assert.doesNotMatch(JSON.stringify(body), /cron-secret-for-test/);
  } finally { delete process.env.PHD_CRON_SECRET; }
});

test("only the script's own call notes that the daily clean-up was set up, and a note that cannot be written spoils nothing (#card1921)", async (t) => {
  process.env.PHD_CRON_SECRET = "cron-secret-for-test";
  t.after(() => { delete process.env.PHD_CRON_SECRET; });
  const docs = await getDocStore(), noted = () => docs.get<{ at: string }>(SETTINGS, "housekeeping-scheduled");
  const call = async (query: string, auth = "Bearer cron-secret-for-test") => (await cronSetup(new Request(`http://127.0.0.1/api/cron/setup${query}`, { method: "POST", headers: { authorization: auth } }))).status;
  await docs.delete(SETTINGS, "housekeeping-scheduled");
  assert.equal(await call(""), 200);
  assert.equal(await call("?scheduled=0"), 200);
  assert.equal(await call("?scheduled=1", "Bearer wrong"), 401);
  assert.equal(await noted(), null);
  const set = docs.set.bind(docs);
  docs.set = (async (coll: string, id: string, data: Record<string, unknown>) => { if (id === "housekeeping-scheduled") throw new Error("the database did not answer"); return set(coll, id, data); }) as typeof docs.set;
  assert.equal(await call("?scheduled=1"), 200, "the check says what is wrong with the database, not this");
  assert.equal(await noted(), null);
  docs.set = set as typeof docs.set;
  const before = new Date().toISOString();
  assert.equal(await call("?scheduled=1"), 200);
  assert.ok((await noted())!.at >= before);
});

// ── big skill files: can the app sign an upload address? ────────────────────────────────────
// >>> WHY: when the app cannot sign, nothing fails — uploads quietly take the slow way through the
// app. This line in Settings → Cloud is the only place an owner learns it.
test("the status says whether big files can go straight to the bucket, and never hands out the signed address", async (t) => {
  process.env.K_SERVICE = "phd-engineer";
  t.after(() => { delete process.env.K_SERVICE; });
  type Asked = { key: string; size: number; contentType: string; expiresSec: number };
  const asked: Asked[] = [];
  const SECRET_PART = ["X-Goog-", "Signature=", "0123abcd"].join("");
  const store = (backend: string, answer: () => Promise<{ url: string; headers: Record<string, string> } | null>) => ({
    backend,
    signedPutUrl: async (key: string, o: { size: number; contentType: string; expiresSec: number }) => { asked.push({ key, ...o }); return answer(); },
  });
  const signs = store("gcs", async () => ({ url: `https://storage.googleapis.com/b/skills/staging/selfcheck/probe?${SECRET_PART}`, headers: { "content-type": "application/octet-stream" } }));

  const ok = await signingCheck(signs, false);
  assert.equal(ok?.id, "signing");
  assert.equal(ok?.state, "ok");
  assert.match(ok!.detail, /goes straight to the bucket/);
  assert.equal(ok!.fix, undefined);
  assert.ok(!JSON.stringify(ok).includes("Signature") && !JSON.stringify(ok).includes("storage.googleapis.com"), "the signed address is in the answer");
  // What was signed: one byte, for a minute, in the folder uploads are staged in — and nothing was written.
  assert.deepEqual(asked, [{ key: "skills/staging/selfcheck/probe", size: 1, contentType: "application/octet-stream", expiresSec: 60 }]);

  // Cannot sign: a warning with the way to fix it, never a failure (the app works without it). One fault at Google looks the same for
  // ten minutes, and the deploy mends nothing then (#card1918).
  const cannot = await signingCheck(store("gcs", async () => null), false);
  assert.equal(cannot?.state, "warn");
  assert.match(cannot!.detail, /cannot sign an upload address, so big skill files pass through the app in parts\. Everything works/);
  assert.match(cannot!.fix ?? "", /^A short fault at Google looks the same, so open this page again in ten minutes first\. If this line is still here: Run .*deploy\.sh again .* IAM Credentials API .* sign as itself\.$/);
  const threw = await signingCheck(store("gcs", async () => { throw new Error("signBlob denied\nsecond line"); }), false);
  assert.equal(threw?.state, "warn");
  assert.match(threw!.detail, /cannot sign an upload address \(signBlob denied\), so/);

  // The same bucket from a Mac or a rented server. No script made its CORS rule, so the direct way is not promised. And when
  // the credentials cannot sign, the slow way is the normal one: no warning, and never the script for Cloud Run (#card1918).
  delete process.env.K_SERVICE;
  assert.match((await signingCheck(signs, false))!.detail, /^The app can sign an upload address\. A big skill file goes straight to the bucket when .* \(its CORS rule\), and through the app in parts when it does not\.$/);
  for (const cannotThere of [async () => null, async () => { throw new Error("Cannot sign data without `client_email`."); }]) {
    const slow = await signingCheck(store("gcs", cannotThere), false);
    assert.deepEqual([slow?.state, slow?.fix], ["ok", undefined]);
    assert.match(slow!.detail, /cannot sign an upload address.*pass through the app in parts\. Everything works/);
  }

  // Where the question does not arise, there is no line at all: files on disk, and an emulator.
  asked.length = 0;
  assert.equal(await signingCheck(store("fs", async () => null), false), null);
  assert.equal(await signingCheck(signs, true), null);
  assert.deepEqual(asked, [], "nothing is signed where there is nothing to sign with");
  const local = await cloudStatus();
  assert.equal(local.checks.find((c) => c.id === "signing"), undefined);
  assert.equal(local.ok, true);
});
