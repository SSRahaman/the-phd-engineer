/**
 * Privacy and security of what the builder stores (§15; the §15.6 checklist for CM2's part):
 * planted canaries — a function body, a long string, a `.env` value, a constant's value, a CSS
 * value, credential shapes, an absolute temp path, the content behind a link out of the repository
 * — appear in no object of the built snapshot. A `.phdignore`d folder, a git-ignored file, a link,
 * a FIFO, never-read secret files and files with hostile names are absent. A file over the size cap
 * is listed by path only. The store is 0700 and its files 0600.
 * (Uploads, the fake dashboard and `--doc-lines off` are CM3's; they reuse these objects.)
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanup, makeRepo, sandbox, tempDir } from "./helpers/fixtures.mjs";
import { refresh } from "../lib/codemap/build.mjs";
import { openStore } from "../lib/codemap/store.mjs";

after(cleanup);

// credential-shaped test values are assembled from pieces so no scanner mistakes this file for a leak
const TOKEN = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const AWS = "AK" + "IA" + "ABCDEFGHIJKLMNOP";

test("no canary reaches any stored object; ignored, linked, special and never-read files are absent", async () => {
  const box = sandbox();
  const root = path.join(box.root, "repo");
  const outside = tempDir("phd-cm-outside-");
  writeFileSync(path.join(outside, "secret.ts"), "export function LINKTARGETCANARY() {}\n");
  makeRepo(root, box.env, {
    ".gitignore": "ignored.ts\n",
    ".phdignore": "private/\n",
    "src/api.ts": [
      `/** Calls the service with ${TOKEN} as its key. */`,
      "export function fetchThing(url = \"https://BODYURLCANARY.example/x\") {",
      "  const local = \"BODYSTRINGCANARY\";",
      "  return local + BODYIDENTCANARY;",
      "}",
      "export const LONG_SETTING = \"LONGSTRINGCANARY_abcdefghijklmnopqrstuvwxyz\";",
      "export const PORT = 4242 + CONSTVALUECANARY;",
      `export function ${AWS}() {}`,
      "export class Client {",
      `  private apiKey = "sk-ant-${"x".repeat(30)}";`,
      "  @Retry(\"DECORATORCANARY\") send() {}",
      "}",
      `import data from "${outside}/abs.json";`,
      "import up from \"../../home/someone/RELATIVECANARY\";",
      "",
    ].join("\n"),
    "src/style.css": ".btn { color: CSSVALUECANARY; }\n:root { --brand: CSSVARCANARY; }\n",
    "src/settings.py": "def configure(token=\"PYDEFAULTCANARY\"): return \"PYBODYCANARY\"\n",
    "src/secrets.py": "def rotate():\n    pass\n",
    ".env": "API_KEY=ENVVALUECANARY\n",
    ".env.local": "OTHER=ENVLOCALCANARY\n",
    "config/secrets.json": "{\"k\": \"SECRETSJSONCANARY\"}\n",
    "deploy/id_rsa": "IDRSACANARY\n",
    "credentials.prod.json": "{\"k\": \"CREDCANARY\"}\n",
    "private/hidden.ts": "export function PHDIGNORECANARY() {}\n",
  });
  writeFileSync(path.join(root, "ignored.ts"), "export function GITIGNORECANARY() {}\n");
  symlinkSync(path.join(outside, "secret.ts"), path.join(root, "src", "link.ts"));
  execFileSync("mkfifo", [path.join(root, "src", "pipe.ts")]);
  for (const name of ["evil\u202ename.ts", "zero\u200bwidth.ts", "new\nline.ts"]) writeFileSync(path.join(root, "src", name), "export function HOSTILENAMECANARY() {}\n");
  writeFileSync(path.join(root, "src", "huge.ts"), `export function HUGECANARY() {}\n${"// filler\n".repeat(160_000)}`);

  const storeDir = path.join(tempDir("phd-cm-priv-store-"), "s");
  const store = openStore({ root, dir: storeDir });
  const r = await refresh({ scope: "repo", root }, { store });
  assert.equal(r.status, "built", r.error);

  const objects = readdirSync(store.objDir).map((n) => readFileSync(path.join(store.objDir, n), "utf8")).join("\n");
  const records = readdirSync(store.recordsDir).map((n) => readFileSync(path.join(store.recordsDir, n), "utf8")).join("\n");
  for (const canary of ["BODYSTRINGCANARY", "BODYURLCANARY", "BODYIDENTCANARY", "LONGSTRINGCANARY", "CONSTVALUECANARY", "CSSVALUECANARY", "CSSVARCANARY", "PYDEFAULTCANARY", "PYBODYCANARY", "DECORATORCANARY", "RELATIVECANARY", TOKEN, AWS, "sk-ant-", outside, root, box.root]) {
    assert.ok(!objects.includes(canary), `no object holds ${canary.slice(0, 40)}`);
  }
  for (const canary of ["ENVVALUECANARY", "ENVLOCALCANARY", "SECRETSJSONCANARY", "IDRSACANARY", "CREDCANARY", "PHDIGNORECANARY", "GITIGNORECANARY", "LINKTARGETCANARY", "HOSTILENAMECANARY", "HUGECANARY", TOKEN, AWS]) {
    assert.ok(!objects.includes(canary) && !records.includes(canary), `neither objects nor records hold ${canary.slice(0, 40)}`);
  }
  const files = new Set(Object.keys(store.readState().files));
  assert.ok(files.has("src/api.ts") && files.has("src/secrets.py") && files.has("src/settings.py"), "secrets.py is code and is read");
  for (const p of [".env", ".env.local", "config/secrets.json", "deploy/id_rsa", "credentials.prod.json", "private/hidden.ts", "ignored.ts", "src/link.ts", "src/pipe.ts"]) assert.equal(files.has(p), false, `${p} is not mapped`);
  assert.ok(![...files].some((p) => /[\u202e\u200b\n]/.test(p)), "hostile file names are dropped");
  // the oversized file is listed by path only
  const huge = store.readAllRecords().get("src/huge.ts").rec;
  assert.deepEqual([huge.d, huge.n], [[], 0]);
  // what was kept is still useful
  const api = store.readAllRecords().get("src/api.ts").rec;
  const sig = (n) => api.d.find((d) => d[0] === n)?.[4];
  assert.equal(sig("fetchThing"), "export function fetchThing(url = \"…\")");
  assert.equal(sig("LONG_SETTING"), "export const LONG_SETTING");
  assert.equal(sig("apiKey"), "private apiKey");
  assert.match(api.d.find((d) => d[0] === "fetchThing")[5], /^Calls the service with … as its key\.$/);
  assert.equal(api.d.some((d) => d[0] === AWS), false, "a token-shaped name is no name");
  assert.deepEqual(api.ext, [], "no absolute or relative specifier in ext");
});

test("the store is private: its folder 0700 and its files 0600", async () => {
  const root = tempDir("phd-cm-perm-");
  writeFileSync(path.join(root, "a.ts"), "export function a() {}\n");
  const store = openStore({ root, dir: path.join(tempDir("phd-cm-perm-store-"), "s") });
  await refresh({ scope: "repo", root }, { store });
  const mode = (p) => statSync(p).mode & 0o777;
  for (const d of [store.dir, store.recordsDir, store.objDir, store.overlayDir]) assert.equal(mode(d), 0o700, d);
  for (const d of [store.recordsDir, store.objDir]) for (const n of readdirSync(d)) assert.equal(mode(path.join(d, n)), 0o600, n);
  assert.equal(mode(store.stateFile), 0o600);
});

test("a store's overlay counts only under its own path's name, so one file cannot speak for another", () => {
  const store = openStore({ root: "/x", dir: path.join(tempDir("phd-cm-ov-"), "s") }).ensure();
  store.writeOverlay("a.ts", { rec: { p: "a.ts" }, b: "1" });
  writeFileSync(path.join(store.overlayDir, `${"0".repeat(64)}.json`), JSON.stringify({ rec: { p: "b.ts" }, b: "2" }));
  assert.deepEqual(store.listOverlays().map((o) => o.rec.p), ["a.ts"]);
});
