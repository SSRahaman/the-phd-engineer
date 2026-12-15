import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The skills library end to end, through the real route handlers with signed callers.

  The story these tests tell, in order:
    a person imports a .zip                 → published at once
    a token pushes a new version in parts   → it waits; readers and their downloads are unchanged
    the token tries to publish it           → 403
    a person presses "update all"           → everyone gets it
    a person goes back to the old version, deletes the skill, restores it

  >>> WHY at the route level too: the service tests prove the rules; these prove that no route
  forgot to apply them — the permission each address asks for, and that stored bytes are never
  served as something a browser would run.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-routes-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skill-routes";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { resetStores } = await import("../src/lib/store");
const { SKILL_LIMITS, APP_SKILL_NAMES, checkSkillName } = await import("../src/lib/skills/contract");
const { maxBodyFor, MAX_UPLOAD_BODY, MAX_JSON_BODY } = await import("../src/lib/auth/policy");
const { writeZip, listZip } = await import("../src/lib/skills/zip");
const { deflateRaw } = await import("../src/lib/skills/zipNode");
const R = {
  list: await import("../src/app/api/skills/route"),
  one: await import("../src/app/api/skills/[name]/route"),
  manifest: await import("../src/app/api/skills/[name]/manifest/route"),
  file: await import("../src/app/api/skills/[name]/file/route"),
  text: await import("../src/app/api/skills/[name]/text/route"),
  search: await import("../src/app/api/skills/[name]/search/route"),
  diff: await import("../src/app/api/skills/[name]/diff/route"),
  pkg: await import("../src/app/api/skills/[name]/package.zip/route"),
  publish: await import("../src/app/api/skills/[name]/publish/route"),
  reject: await import("../src/app/api/skills/[name]/reject/route"),
  restore: await import("../src/app/api/skills/[name]/restore/route"),
  publishAll: await import("../src/app/api/skills/publish-all/route"),
  imp: await import("../src/app/api/skills/import/route"),
  uploads: await import("../src/app/api/skills/uploads/route"),
  upload: await import("../src/app/api/skills/uploads/[id]/route"),
  blob: await import("../src/app/api/skills/uploads/[id]/blobs/[sha256]/route"),
  commit: await import("../src/app/api/skills/uploads/[id]/commit/route"),
};

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const ORIGIN = "https://phd.example.com";
type Who = "owner" | "token" | "other" | "reader" | "none";
/** Signed fresh for each request: a principal header lives a minute. */
const principal = (who: Who): string | null => {
  if (who === "none") return null;
  if (who === "owner") return signPrincipal({ kind: "user", userId: "u_owner", name: "Asha", email: null, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
  if (who === "reader") return signPrincipal({ kind: "token", userId: "u_member", name: "a laptop", email: null, role: "member", scopes: ["read"], tokenId: "tok_device", deviceId: "dev_1" });
  return signPrincipal({ kind: "token", userId: "u_member", name: who === "token" ? "ci key" : "another key", email: null, role: "member", scopes: ["read", "write"], tokenId: who === "token" ? "tok_ci" : "tok_other", deviceId: null });
};
function req(who: Who, method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Request {
  const h: Record<string, string> = { ...headers };
  const signed = principal(who);
  if (signed) h[PRINCIPAL_HEADER] = signed;
  let payload: BodyInit | undefined;
  if (Buffer.isBuffer(body)) payload = new Uint8Array(body);
  else if (body !== undefined) { payload = JSON.stringify(body); h["content-type"] = "application/json"; }
  return new Request(ORIGIN + url, { method, headers: h, body: payload });
}
const named = (name: string) => ({ params: Promise.resolve({ name }) });
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const md = (name: string, body = "Follow the steps.") => `---\nname: ${name}\ndescription: Use when testing the ${name} skill.\n---\n# ${name}\n\n${body}\n`;
const zipOf = (files: Record<string, string | Buffer>) =>
  Buffer.from(writeZip(Object.entries(files).map(([name, c]) => ({ name, data: Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8") })), deflateRaw));
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test bodies are read loosely
const body = async (res: Response): Promise<any> => res.json();

const PAGE = `<!doctype html><script>fetch('/api/access/tokens',{method:'POST'})</script>`;
const BIG = Buffer.alloc(SKILL_LIMITS.partBytes + 5000, 3);

test("a person imports a .zip: published at once, and everyone can read it", async () => {
  const zip = zipOf({ "demo/SKILL.md": md("demo"), "demo/reference/guide.md": "# Guide\nfind the needle here\n", "demo/assets/page.html": PAGE, "demo/assets/pic.svg": "<svg onload='alert(1)'/>" });
  const res = await R.imp.POST(req("owner", "POST", "/api/skills/import?note=first", zip));
  assert.equal(res.status, 200);
  const r = await body(res);
  assert.equal(r.published, true);
  assert.equal(r.skill.name, "demo");

  const list = await body(await R.list.GET(req("reader", "GET", "/api/skills")));
  assert.deepEqual(list.skills.map((s: { name: string }) => s.name), ["demo"]);
  assert.equal(list.canPublish, false);
  assert.equal((await body(await R.list.GET(req("owner", "GET", "/api/skills")))).canPublish, true);
  assert.equal((await body(await R.list.GET(req("token", "GET", "/api/skills")))).canPublish, false, "a token never publishes, whatever its permissions");

  const d = await body(await R.one.GET(req("reader", "GET", "/api/skills/demo"), named("demo")));
  assert.equal(d.files.length, 4);
  assert.match(d.skillMd, /Follow the steps\./);
});

test("nobody without a sign-in or token gets anything; a read-only caller cannot write", async () => {
  for (const [what, res] of [
    ["list", await R.list.GET(req("none", "GET", "/api/skills"))],
    ["detail", await R.one.GET(req("none", "GET", "/api/skills/demo"), named("demo"))],
    ["file", await R.file.GET(req("none", "GET", "/api/skills/demo/file?path=SKILL.md"), named("demo"))],
    ["text", await R.text.GET(req("none", "GET", "/api/skills/demo/text?path=SKILL.md"), named("demo"))],
    ["search", await R.search.GET(req("none", "GET", "/api/skills/demo/search?q=needle"), named("demo"))],
    ["package", await R.pkg.GET(req("none", "GET", "/api/skills/demo/package.zip"), named("demo"))],
    ["manifest", await R.manifest.GET(req("none", "GET", "/api/skills/demo/manifest"), named("demo"))],
    ["diff", await R.diff.GET(req("none", "GET", "/api/skills/demo/diff"), named("demo"))],
    ["import", await R.imp.POST(req("none", "POST", "/api/skills/import", zipOf({ "SKILL.md": md("x") })))],
  ] as const) assert.equal(res.status, 401, what);

  for (const [what, res] of [
    ["import", await R.imp.POST(req("reader", "POST", "/api/skills/import", zipOf({ "SKILL.md": md("x") })))],
    ["start upload", await R.uploads.POST(req("reader", "POST", "/api/skills/uploads", { name: "x", files: [] }))],
    ["text", await R.text.PUT(req("reader", "PUT", "/api/skills/demo/text", { files: [{ path: "a.md", content: "x" }] }), named("demo"))],
    ["publish", await R.publish.POST(req("reader", "POST", "/api/skills/demo/publish", { seq: 1 }), named("demo"))],
    ["delete", await R.one.DELETE(req("reader", "DELETE", "/api/skills/demo"), named("demo"))],
  ] as const) assert.equal(res.status, 403, what);
});

test("stored bytes are never served as a page: an .html or .svg in a skill is a download of plain bytes", async () => {
  for (const p of ["assets/page.html", "assets/pic.svg", "SKILL.md"]) {
    const res = await R.file.GET(req("reader", "GET", `/api/skills/demo/file?path=${encodeURIComponent(p)}`), named("demo"));
    assert.equal(res.status, 200, p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'.*sandbox/, p);
    assert.match(res.headers.get("content-disposition") ?? "", /^attachment/, p);
    const type = (res.headers.get("content-type") ?? "").split(";")[0];
    assert.ok(type === "application/octet-stream" || type === "text/plain", `${p} → ${type}`);
  }
  const html = await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=assets/page.html"), named("demo"));
  // .html is a text file to this library, so it is served as plain text: shown as source, never run.
  assert.equal(html.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await html.text(), PAGE);

  // Range, ETag and the refusals.
  const etag = html.headers.get("etag")!;
  assert.equal(etag, `"${sha(PAGE)}"`);
  const part = await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=assets/page.html", undefined, { range: "bytes=2-8" }), named("demo"));
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 2-8/${PAGE.length}`);
  assert.equal(await part.text(), PAGE.slice(2, 9));
  assert.equal((await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=assets/page.html", undefined, { range: "bytes=99999-" }), named("demo"))).status, 416);
  assert.equal((await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=assets/page.html", undefined, { "if-none-match": etag }), named("demo"))).status, 304);
  assert.equal((await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=nope.md"), named("demo"))).status, 404);
  assert.equal((await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=../../etc/passwd"), named("demo"))).status, 400);
  assert.equal((await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=SKILL.md&seq=abc"), named("demo"))).status, 400);
  assert.equal((await R.file.GET(req("reader", "GET", "/api/skills/no-such-skill/file?path=SKILL.md"), named("no-such-skill"))).status, 404);
});

let uploadId = "";
const v2 = { md: Buffer.from(md("demo", "Version two, from a token.")), big: BIG, guide: Buffer.from("# Guide\nfind the needle here\n") };

test("a token pushes a new version through an upload session, a large file in two parts — and it waits", async () => {
  const files = [
    { path: "SKILL.md", size: v2.md.length, sha256: sha(v2.md) },
    { path: "reference/guide.md", size: v2.guide.length, sha256: sha(v2.guide) },
    { path: "data/model.bin", size: v2.big.length, sha256: sha(v2.big) },
  ];
  const start = await R.uploads.POST(req("token", "POST", "/api/skills/uploads", { name: "demo", note: "v2", files }));
  assert.equal(start.status, 201);
  const s = await body(start);
  uploadId = s.uploadId;
  assert.deepEqual(s.missing.map((m: { sha256: string }) => m.sha256).sort(), [files[0].sha256, files[2].sha256].sort(), "the unchanged guide is not asked for");
  const at = (sha256: string) => ({ params: Promise.resolve({ id: uploadId, sha256 }) });
  const session = { params: Promise.resolve({ id: uploadId }) };

  // Another token cannot add to, commit or cancel this session.
  assert.equal((await R.blob.PUT(req("other", "PUT", `/api/skills/uploads/${uploadId}/blobs/${files[0].sha256}`, v2.md), at(files[0].sha256))).status, 404);
  assert.equal((await R.commit.POST(req("other", "POST", `/api/skills/uploads/${uploadId}/commit`), session)).status, 404);
  assert.equal((await R.upload.DELETE(req("other", "DELETE", `/api/skills/uploads/${uploadId}`), session)).status, 404);

  assert.equal((await R.blob.PUT(req("token", "PUT", `/api/skills/uploads/${uploadId}/blobs/${files[0].sha256}`, v2.md), at(files[0].sha256))).status, 200);
  const early = await R.commit.POST(req("token", "POST", `/api/skills/uploads/${uploadId}/commit`), session);
  assert.equal(early.status, 409);
  assert.equal((await body(early)).code, "incomplete");

  const P = SKILL_LIMITS.partBytes;
  assert.equal((await R.blob.PUT(req("token", "PUT", `/api/skills/uploads/${uploadId}/blobs/${files[2].sha256}?part=1`, v2.big.subarray(0, P)), at(files[2].sha256))).status, 200);
  assert.equal((await R.blob.PUT(req("token", "PUT", `/api/skills/uploads/${uploadId}/blobs/${files[2].sha256}?part=2`, v2.big.subarray(P)), at(files[2].sha256))).status, 200);
  // More than one part in a request is refused before it is stored.
  assert.equal((await R.blob.PUT(req("token", "PUT", `/api/skills/uploads/${uploadId}/blobs/${files[2].sha256}?part=1`, Buffer.alloc(P + 1)), at(files[2].sha256))).status, 413);

  const done = await R.commit.POST(req("token", "POST", `/api/skills/uploads/${uploadId}/commit`), session);
  assert.equal(done.status, 200);
  const r = await body(done);
  assert.equal(r.published, false);
  assert.equal(r.version.seq, 2);
  assert.equal(r.version.bytes, v2.md.length + v2.guide.length + v2.big.length);
});

test("until a person publishes it, readers and their downloads still get version 1 — by every address", async () => {
  const d = await body(await R.one.GET(req("reader", "GET", "/api/skills/demo"), named("demo")));
  assert.equal(d.shown.seq, 1);
  assert.equal(d.skill.pending, null);
  assert.equal(d.versions.length, 1);
  for (const [what, res] of [
    ["detail", await R.one.GET(req("reader", "GET", "/api/skills/demo?seq=2"), named("demo"))],
    ["manifest", await R.manifest.GET(req("reader", "GET", "/api/skills/demo/manifest?seq=2"), named("demo"))],
    ["file", await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=data/model.bin&seq=2"), named("demo"))],
    ["file (no seq)", await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=data/model.bin"), named("demo"))],
    ["text", await R.text.GET(req("reader", "GET", "/api/skills/demo/text?path=SKILL.md&seq=2"), named("demo"))],
    ["search", await R.search.GET(req("reader", "GET", "/api/skills/demo/search?q=needle&seq=2"), named("demo"))],
    ["diff", await R.diff.GET(req("reader", "GET", "/api/skills/demo/diff?from=1&to=2"), named("demo"))],
    ["package", await R.pkg.GET(req("reader", "GET", "/api/skills/demo/package.zip?seq=2"), named("demo"))],
  ] as const) assert.equal(res.status, 404, what);
  const text = await body(await R.text.GET(req("reader", "GET", "/api/skills/demo/text?path=SKILL.md"), named("demo")));
  assert.match(text.text, /Follow the steps\./);

  // The token that proposed it can check what it proposed, and see what would change.
  assert.match((await body(await R.text.GET(req("token", "GET", "/api/skills/demo/text?path=SKILL.md&seq=2"), named("demo")))).text, /Version two/);
  const diff = await body(await R.diff.GET(req("token", "GET", "/api/skills/demo/diff"), named("demo")));
  assert.deepEqual([diff.from, diff.to, diff.added, diff.changed.length, diff.removed.length], [1, 2, ["data/model.bin"], 1, 2]);
  assert.equal((await body(await R.list.GET(req("token", "GET", "/api/skills?state=pending")))).skills.length, 1);
});

test("a token cannot publish, reject, delete, restore or change settings — only a person can", async () => {
  for (const [what, res] of [
    ["publish", await R.publish.POST(req("token", "POST", "/api/skills/demo/publish", { seq: 2 }), named("demo"))],
    ["publish-all", await R.publishAll.POST(req("token", "POST", "/api/skills/publish-all"))],
    ["reject", await R.reject.POST(req("token", "POST", "/api/skills/demo/reject", { seq: 2 }), named("demo"))],
    ["patch", await R.one.PATCH(req("token", "PATCH", "/api/skills/demo", { autoInstall: true }), named("demo"))],
    ["delete", await R.one.DELETE(req("token", "DELETE", "/api/skills/demo"), named("demo"))],
    ["restore", await R.restore.POST(req("token", "POST", "/api/skills/demo/restore"), named("demo"))],
  ] as const) {
    assert.equal(res.status, 403, what);
    assert.equal((await body(res)).code, "person_required", what);
  }
  assert.equal((await body(await R.one.GET(req("reader", "GET", "/api/skills/demo"), named("demo")))).shown.seq, 1);
});

test("one click: a person presses 'update all' and every reader gets the new version", async () => {
  const res = await R.publishAll.POST(req("owner", "POST", "/api/skills/publish-all"));
  assert.equal(res.status, 200);
  assert.deepEqual(await body(res), { published: [{ name: "demo", seq: 2, label: "v2" }], needsReview: [] });

  const m = await R.manifest.GET(req("reader", "GET", "/api/skills/demo/manifest"), named("demo"));
  const manifest = await body(m);
  assert.equal(manifest.seq, 2);
  assert.equal(m.headers.get("etag"), `"${manifest.digest}"`);
  // A device that already holds this version asks again and is told: nothing to do.
  assert.equal((await R.manifest.GET(req("reader", "GET", "/api/skills/demo/manifest", undefined, { "if-none-match": `"${manifest.digest}"` }), named("demo"))).status, 304);

  // The large file comes back whole, and in a slice across the part boundary.
  const whole = await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=data/model.bin"), named("demo"));
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("content-length"), String(BIG.length));
  assert.equal(sha(Buffer.from(await whole.arrayBuffer())), sha(BIG));
  const P = SKILL_LIMITS.partBytes;
  const slice = await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=data/model.bin", undefined, { range: `bytes=${P - 2}-${P + 1}` }), named("demo"));
  assert.equal(slice.status, 206);
  assert.deepEqual(Buffer.from(await slice.arrayBuffer()), BIG.subarray(P - 2, P + 2));

  const hits = await body(await R.search.GET(req("reader", "GET", "/api/skills/demo/search?q=NEEDLE"), named("demo")));
  assert.deepEqual(hits.hits.map((h: { path: string; line: number }) => [h.path, h.line]), [["reference/guide.md", 2]]);
  assert.equal((await R.search.GET(req("reader", "GET", "/api/skills/demo/search?q=x"), named("demo"))).status, 400);

  const pkg = await R.pkg.GET(req("reader", "GET", "/api/skills/demo/package.zip"), named("demo"));
  assert.equal(pkg.status, 200);
  assert.match(pkg.headers.get("content-disposition") ?? "", /^attachment; filename="demo\.zip"/);
  assert.deepEqual(listZip(Buffer.from(await pkg.arrayBuffer()), { maxEntries: 50 }).map((e) => e.name).sort(), ["demo/SKILL.md", "demo/data/model.bin", "demo/reference/guide.md"]);
});

test("Claude changes one file as text; a person goes back a version, sets tags, deletes and restores", async () => {
  const t = await R.text.PUT(req("token", "PUT", "/api/skills/demo/text", { files: [{ path: "reference/guide.md", content: "# Guide\nrewritten\n" }], note: "clearer" }), named("demo"));
  assert.equal(t.status, 200);
  const tr = await body(t);
  assert.equal(tr.published, false);
  assert.equal(tr.version.seq, 3);
  assert.equal(tr.version.files, 3, "merged into the newest version: the other files are kept");
  assert.equal((await R.text.PUT(req("token", "PUT", "/api/skills/demo/text", { files: [{ path: "data/x.bin", content: "x" }] }), named("demo"))).status, 415);

  assert.equal((await R.reject.POST(req("owner", "POST", "/api/skills/demo/reject", { seq: 3 }), named("demo"))).status, 200);
  assert.equal((await R.reject.POST(req("owner", "POST", "/api/skills/demo/reject", {}), named("demo"))).status, 400);

  // Back to version 1.
  const back = await R.publish.POST(req("owner", "POST", "/api/skills/demo/publish", { seq: 1 }), named("demo"));
  assert.equal((await body(back)).published.seq, 1);
  assert.equal((await body(await R.one.GET(req("reader", "GET", "/api/skills/demo"), named("demo")))).files.length, 4);
  assert.equal((await R.publish.POST(req("owner", "POST", "/api/skills/demo/publish", { seq: 99 }), named("demo"))).status, 404);

  const patched = await body(await R.one.PATCH(req("owner", "PATCH", "/api/skills/demo", { tags: ["docs"], autoInstall: true }), named("demo")));
  assert.deepEqual([patched.tags, patched.autoInstall], [["docs"], true]);
  assert.equal((await R.one.PATCH(req("owner", "PATCH", "/api/skills/demo", { tags: "docs" }), named("demo"))).status, 400);

  assert.equal((await R.one.DELETE(req("owner", "DELETE", "/api/skills/demo"), named("demo"))).status, 200);
  assert.equal((await R.one.GET(req("owner", "GET", "/api/skills/demo"), named("demo"))).status, 404);
  assert.equal((await R.file.GET(req("reader", "GET", "/api/skills/demo/file?path=SKILL.md"), named("demo"))).status, 404);
  const emptied = await body(await R.list.GET(req("owner", "GET", "/api/skills")));
  assert.deepEqual([emptied.skills, emptied.totals.skills, emptied.totals.deleted], [[], 0, 1], "gone from the library, counted as restorable");
  // The Skills page lists what can still be restored — for a person who may publish, and only when asked.
  const gone = await body(await R.list.GET(req("owner", "GET", "/api/skills?state=deleted")));
  assert.deepEqual(gone.skills.map((x: { name: string; deletedAt?: string }) => [x.name, typeof x.deletedAt]), [["demo", "string"]]);
  for (const who of ["token", "reader"] as const) {
    const seen = await body(await R.list.GET(req(who, "GET", "/api/skills?state=deleted")));
    assert.deepEqual([seen.skills, seen.totals.deleted], [[], 0], `${who}: a token is told nothing about deleted skills`);
  }
  assert.equal((await R.restore.POST(req("owner", "POST", "/api/skills/demo/restore"), named("demo"))).status, 200);
  assert.equal((await R.one.GET(req("reader", "GET", "/api/skills/demo"), named("demo"))).status, 200);
});

test("the upload addresses get the upload size limit, and the app's own names cannot be skill names", () => {
  assert.equal(maxBodyFor("/api/skills/import"), MAX_UPLOAD_BODY);
  assert.equal(maxBodyFor("/api/skills/uploads/abcDEF_123-abcDEF_123/blobs/" + "ab".repeat(32)), MAX_UPLOAD_BODY);
  assert.equal(maxBodyFor("/api/skills/uploads"), MAX_JSON_BODY);
  assert.equal(maxBodyFor("/api/skills/demo/text"), MAX_JSON_BODY);
  assert.ok(SKILL_LIMITS.zipBytes <= MAX_UPLOAD_BODY && SKILL_LIMITS.partBytes <= MAX_UPLOAD_BODY);
  // Every fixed address directly under /api/skills/ is a name no skill may take.
  for (const fixed of ["uploads", "import", "publish-all", "sync"]) {
    assert.ok(APP_SKILL_NAMES.includes(fixed), fixed);
    const check = checkSkillName(fixed);
    assert.equal(check.ok, false, fixed);
  }
});
