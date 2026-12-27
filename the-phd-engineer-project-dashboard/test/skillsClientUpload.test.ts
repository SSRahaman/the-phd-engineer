import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The browser's folder upload, run here against the REAL route handlers.

  >>> WHY this way: the code under test (`clientUpload.ts`, `sha256.ts`) imports nothing from Node
  or the page, so the very same code a browser runs can run in a test. Its `fetch` is replaced by a
  stand-in that hands each request to the route handler a deployed dashboard would run, signed as a
  person. So these tests prove the two halves agree — the list, the parts, the hashes, the commit —
  and not merely that the browser half does what its author expected.
  >>> NOT proved here: a real browser reading a real dropped folder (`readDrop.ts` is DOM-only), and
  an upload to a real Cloud Storage signed address (the stand-in bucket below writes where the
  bucket would).
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-client-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skill-client";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { resetStores, getObjectStore } = await import("../src/lib/store");
const { SKILL_LIMITS, skillStagingKey } = await import("../src/lib/skills/contract");
const { Sha256, sha256OfBlob } = await import("../src/lib/skills/sha256");
const { planFolder, planImport, uploadSkill, UploadError, showPath } = await import("../src/lib/skills/clientUpload");
const R = {
  file: await import("../src/app/api/skills/[name]/file/route"),
  one: await import("../src/app/api/skills/[name]/route"),
  uploads: await import("../src/app/api/skills/uploads/route"),
  upload: await import("../src/app/api/skills/uploads/[id]/route"),
  blob: await import("../src/app/api/skills/uploads/[id]/blobs/[sha256]/route"),
  commit: await import("../src/app/api/skills/uploads/[id]/commit/route"),
};

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const ORIGIN = "https://phd.example.com";
const BUCKET = "https://bucket.example.test";
/** right-to-left override — the character that makes `evil[RLO]txt.exe` read as `evilexe.txt`; built here so it never sits in this file */
const RLO = String.fromCodePoint(0x202e);
const nodeSha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const owner = () => signPrincipal({ kind: "user", userId: "u_owner", name: "Asha", email: null, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
const md = (name: string, body = "Follow the steps.") => `---\nname: ${name}\ndescription: Use when testing the ${name} skill.\n---\n# ${name}\n\n${body}\n`;
const pick = (files: Record<string, string | Uint8Array>) => Object.entries(files).map(([p, c]) => ({ path: p, file: new Blob([typeof c === "string" ? c : new Uint8Array(c)]) }));

interface Seen { method: string; path: string; bytes: number; credentials?: string; headers: Record<string, string> }
interface StandIn {
  fetch: typeof fetch;
  seen: Seen[];
  /** answer 200 to the next PUT of a file WITHOUT storing it — a part lost on the way */
  loseNextPut: boolean;
  /** hand out signed addresses for files above this size (as Cloud Storage would); -1 = never */
  signAbove: number;
  /** what the stand-in bucket does with a PUT: store it where the real bucket would, or fail like a bucket without CORS */
  bucket: "stores" | "fails";
  /** runs before each request is handled */
  before?: (s: Seen) => void;
}

/** A `fetch` that is the deployed dashboard: every app address goes to its real route handler. */
function standIn(): StandIn {
  const s: StandIn = { seen: [], loseNextPut: false, signAbove: -1, bucket: "stores", fetch: undefined as unknown as typeof fetch };
  s.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), ORIGIN);
    const method = init.method ?? "GET";
    const sent = init.body == null ? null : init.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : Buffer.from(String(init.body));
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const entry: Seen = { method, path: url.origin === ORIGIN ? url.pathname + url.search : url.toString(), bytes: sent?.length ?? 0, credentials: init.credentials, headers };
    s.seen.push(entry);
    s.before?.(entry);
    if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");

    if (url.origin === BUCKET) {
      if (s.bucket === "fails") throw new TypeError("Failed to fetch");
      const [, id, sha256] = url.pathname.split("/");
      await getObjectStore().put(skillStagingKey(id, sha256), sent!, "application/octet-stream");
      return new Response(null, { status: 200 });
    }

    const req = new Request(url, { method, headers: { ...headers, [PRINCIPAL_HEADER]: owner() }, body: sent ? new Uint8Array(sent) : undefined });
    const p = url.pathname;
    let m: RegExpMatchArray | null;
    if (p === "/api/skills/uploads" && method === "POST") {
      const res = await R.uploads.POST(req);
      if (s.signAbove < 0 || res.status !== 201) return res;
      const body = await res.json();
      for (const t of body.missing) if (t.size > s.signAbove) { t.url = `${BUCKET}/${body.uploadId}/${t.sha256}?X-Goog-Signature=abc`; t.headers = { "content-type": "application/octet-stream", cookie: "never" }; }
      return Response.json(body, { status: 201 });
    }
    if ((m = p.match(/^\/api\/skills\/uploads\/([^/]+)\/blobs\/([^/]+)$/)) && method === "PUT") {
      if (s.loseNextPut) { s.loseNextPut = false; return Response.json({ sha256: m[2], part: 1, parts: 1, already: false }); }
      return R.blob.PUT(req, { params: Promise.resolve({ id: m[1], sha256: m[2] }) });
    }
    if ((m = p.match(/^\/api\/skills\/uploads\/([^/]+)\/commit$/)) && method === "POST") return R.commit.POST(req, { params: Promise.resolve({ id: m[1] }) });
    if ((m = p.match(/^\/api\/skills\/uploads\/([^/]+)$/)) && method === "DELETE") return R.upload.DELETE(req, { params: Promise.resolve({ id: m[1] }) });
    return new Response("no such route in the stand-in", { status: 500 });
  }) as typeof fetch;
  return s;
}
const puts = (s: StandIn) => s.seen.filter((x) => x.method === "PUT" && x.path.startsWith("/api/"));
const stored = async (name: string, p: string): Promise<Buffer> => {
  const req = new Request(`${ORIGIN}/api/skills/${name}/file?path=${encodeURIComponent(p)}`, { headers: { [PRINCIPAL_HEADER]: owner() } });
  const res = await R.file.GET(req, { params: Promise.resolve({ name }) });
  assert.equal(res.status, 200, `${p} is served`);
  return Buffer.from(await res.arrayBuffer());
};
async function planned(files: Record<string, string | Uint8Array>, into?: string) {
  const plan = await planFolder(pick(files), { into });
  assert.ok(plan.ok, plan.ok ? "" : plan.reasons.join(" | "));
  return plan;
}

test("the hand-written SHA-256 agrees with Node's at every length around a block edge", () => {
  const data = randomBytes(300);
  for (const n of [0, 1, 3, 54, 55, 56, 57, 62, 63, 64, 65, 118, 119, 120, 121, 127, 128, 129, 191, 192, 255, 256, 300]) {
    assert.equal(new Sha256().update(data.subarray(0, n)).digestHex(), nodeSha(data.subarray(0, n)), `${n} bytes`);
  }
  assert.equal(new Sha256().update(Buffer.from("abc")).digestHex(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "the published test vector");
});

test("input that arrives in odd-sized pieces hashes the same as in one piece", () => {
  const data = randomBytes(1_000_003);
  for (const step of [1, 7, 63, 64, 65, 1000, 65_537]) {
    const h = new Sha256();
    const limit = step === 1 ? 5000 : data.length; // one byte at a time over a megabyte only proves patience
    for (let at = 0; at < limit; at += step) h.update(data.subarray(at, Math.min(at + step, limit)));
    assert.equal(h.digestHex(), nodeSha(data.subarray(0, limit)), `pieces of ${step}`);
  }
  const h = new Sha256();
  h.update(data);
  assert.equal(h.digestHex(), h.digestHex(), "asking twice gives the same answer");
  assert.throws(() => h.update(data), /finished/);
});

test("a file is hashed the same by the browser's own code and piece by piece, and reports its progress", async () => {
  const data = randomBytes(9_000_001);
  const blob = new Blob([new Uint8Array(data)]);
  let seen = 0;
  assert.equal(await sha256OfBlob(blob, { subtleMax: 0, onBytes: (n) => { seen += n; } }), nodeSha(data), "piece by piece (3 reads)");
  assert.equal(seen, data.length);
  assert.equal(await sha256OfBlob(blob), nodeSha(data), "in one call");
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(sha256OfBlob(blob, { subtleMax: 0, signal: stop.signal }));
});

test("a dropped folder becomes one skill: its wrapper folder is dropped, and what never belongs is left out and named", async () => {
  const plan = await planFolder(pick({
    "/my-skill/SKILL.md": md("demo-skill"),
    "/my-skill/reference/guide.md": "# Guide\n",
    "/my-skill/.git/config": "[core]",
    "/my-skill/.env": "KEY=1",
    "/my-skill/node_modules/x/index.js": "x",
    "/my-skill/.DS_Store": "x",
    "my-skill\\scripts\\run.sh": "echo hi\n",
  }));
  assert.ok(plan.ok);
  assert.equal(plan.name, "demo-skill", "the name SKILL.md gives itself");
  assert.deepEqual(plan.files.map((f) => f.path), ["SKILL.md", "reference/guide.md", "scripts/run.sh"]);
  assert.equal(plan.description, "Use when testing the demo-skill skill.");
  assert.deepEqual(plan.leftOut.map((l) => l.why).sort(), ["environment file", "git data", "installed packages", "system file"]);
  assert.equal(plan.bytes, plan.files.reduce((n, f) => n + f.size, 0));

  const noName = await planFolder(pick({ "folder-name/SKILL.md": "---\ndescription: Use when testing.\n---\n# x\n" }));
  assert.ok(!noName.ok, "SKILL.md must name itself the same as the skill — the folder's name does not replace it");
  const loose = await planFolder(pick({ "SKILL.md": md("loose"), "a.md": "a" }));
  assert.ok(loose.ok && loose.name === "loose", "loose files with SKILL.md among them are a skill too");
});

test("what is wrong is said before a single byte is sent — every reason, in plain words", async () => {
  const reasonsOf = async (files: Record<string, string>, into?: string) => {
    const plan = await planFolder(pick(files), { into });
    assert.ok(!plan.ok);
    return plan.reasons.join(" | ");
  };
  assert.match(await reasonsOf({ "a/readme.md": "x", "a/b.md": "y" }), /no SKILL\.md/);
  assert.match(await reasonsOf({ "a/readme.md": "x", "a/inner/SKILL.md": md("x"), "b/other.md": "y" }), /not at the top/);
  assert.match(await reasonsOf({ "SKILL.md": md("x"), "Guide.md": "a", "guide.md": "b" }), /differ only in capital letters/);
  for (const text of ["# no front matter at all\n", "", "Name: x\n---\n"]) {
    assert.equal(await reasonsOf({ "SKILL.md": text }), "SKILL.md has no name and no description at its top. They stand before the text, between two lines of ---.");
  }
  assert.match(await reasonsOf({ "SKILL.md": "---\nname: x\n---\n# x\n" }), /description/i);
  assert.match(await reasonsOf({ "SKILL.md": md("the-phd-engineer") }), /./, "a reserved name is refused here too");
  assert.match(await reasonsOf({ "SKILL.md": md("x"), [`a${RLO}txt.exe`]: "x" }), /invisible/);
  assert.doesNotMatch(await reasonsOf({ "SKILL.md": md("x"), [`a${RLO}txt.exe`]: "x" }), new RegExp(RLO), "the message never repeats the character it refuses");
  assert.match(await reasonsOf({ ".git/config": "x", ".env": "y" }), /never keeps/);
  assert.match(await reasonsOf({}), /Nothing was chosen/);
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`bad${i}?.md`, "x"]));
  assert.match(await reasonsOf({ "SKILL.md": md("x"), ...many }), /and 12 more/);
  assert.equal(showPath(`a${String.fromCodePoint(0)}b${String.fromCodePoint(0x200f)}c`), "a?b?c");
});

const BIG = randomBytes(SKILL_LIMITS.partBytes * 2 + 4321);

test("a folder with a 16 MB file arrives whole: hashed here, sent in parts, published for the person who sent it", async () => {
  const s = standIn();
  const plan = await planned({ "big/SKILL.md": md("big"), "big/data/model.bin": BIG, "big/empty.txt": "", "big/notes.md": "one\n", "big/copy-of-notes.md": "one\n" });
  const phases: string[] = [];
  let lastSent = 0;
  const out = await uploadSkill({ name: plan.name, note: "first", files: plan.files, fetch: s.fetch, onProgress: (p) => {
    if (phases.at(-1) !== p.phase) phases.push(p.phase);
    if (p.phase === "sending") { assert.ok(p.doneBytes >= lastSent && p.doneBytes <= p.totalBytes, "progress only goes forward and never past the total"); lastSent = p.doneBytes; }
  } });
  assert.ok(!out.unchanged);
  assert.equal(out.result.published, true, "a person's own upload is published at once");
  assert.equal(out.result.skill.name, "big");
  assert.deepEqual(phases, ["reading", "sending", "finishing"]);
  assert.equal(out.sentFiles, 3, "SKILL.md, the big file, and ONE of the two identical notes; the empty file never travels");
  assert.equal(out.sentBytes, BIG.length + Buffer.byteLength(md("big")) + 4);
  assert.deepEqual(puts(s).filter((x) => x.path.includes("?part=")).map((x) => x.bytes).sort((a, b) => a - b), [4321, SKILL_LIMITS.partBytes, SKILL_LIMITS.partBytes]);
  assert.ok(puts(s).every((x) => x.bytes <= SKILL_LIMITS.partBytes), "no request is larger than one part");

  assert.ok((await stored("big", "data/model.bin")).equals(BIG), "the library serves exactly the bytes that were dropped");
  assert.equal((await stored("big", "copy-of-notes.md")).toString(), "one\n");
  assert.equal((await stored("big", "empty.txt")).length, 0);
});

test("a second upload sends only what changed, and an identical one sends nothing", async () => {
  const s = standIn();
  const plan = await planned({ "big/SKILL.md": md("big"), "big/data/model.bin": BIG, "big/empty.txt": "", "big/notes.md": "two\n", "big/copy-of-notes.md": "one\n" }, "big");
  const out = await uploadSkill({ name: plan.name, files: plan.files, fetch: s.fetch });
  assert.ok(!out.unchanged);
  assert.equal(out.sentFiles, 1);
  assert.equal(out.sentBytes, 4);
  assert.equal(out.heldFiles, 3, "the big file was not sent again");
  assert.equal(puts(s).length, 1);
  assert.equal((await stored("big", "notes.md")).toString(), "two\n");

  const again = standIn();
  const same = await uploadSkill({ name: plan.name, files: plan.files, fetch: again.fetch });
  assert.equal(same.unchanged, true);
  assert.deepEqual(again.seen.map((x) => `${x.method} ${x.path}`), ["POST /api/skills/uploads"], "one request, and no session to clean up");
});

test("a file lost on the way is sent once more when the server names it", async () => {
  const s = standIn();
  s.loseNextPut = true;
  const plan = await planned({ "SKILL.md": md("lossy"), "a.md": "alpha\n" });
  const out = await uploadSkill({ name: plan.name, files: plan.files, fetch: s.fetch, parallel: 1 });
  assert.ok(!out.unchanged);
  assert.equal(s.seen.filter((x) => x.path.endsWith("/commit")).length, 2, "the first commit said what was missing; the second filed the version");
  assert.equal((await stored("lossy", "SKILL.md")).toString(), md("lossy"));
  assert.equal((await stored("lossy", "a.md")).toString(), "alpha\n");
});

test("a signed address is used for a large file without the page's sign-in, and a bucket that refuses the browser falls back to the app", async () => {
  const s = standIn();
  s.signAbove = 100;
  const body = randomBytes(5000);
  const plan = await planned({ "SKILL.md": md("direct"), "blob.bin": body });
  const out = await uploadSkill({ name: plan.name, files: plan.files, fetch: s.fetch });
  assert.ok(!out.unchanged);
  const toBucket = s.seen.filter((x) => x.path.startsWith(BUCKET));
  assert.equal(toBucket.length, 1, "the large file; SKILL.md is small and got no signed address");
  for (const x of toBucket) {
    assert.equal(x.credentials, "omit", "the session cookie never goes to the bucket");
    assert.deepEqual(Object.keys(x.headers), ["content-type"], "only the headers a signed upload needs — never one the answer smuggled in");
  }
  assert.deepEqual(puts(s).map((x) => x.bytes), [Buffer.byteLength(md("direct"))], "only the small SKILL.md went through the app");
  assert.ok((await stored("direct", "blob.bin")).equals(body), "the server hashed what the bucket holds and filed it");

  const f = standIn();
  f.signAbove = 100;
  f.bucket = "fails";
  const other = randomBytes(6000);
  const plan2 = await planned({ "SKILL.md": md("direct"), "blob.bin": other }, "direct");
  const out2 = await uploadSkill({ name: plan2.name, files: plan2.files, fetch: f.fetch });
  assert.ok(!out2.unchanged);
  assert.equal(puts(f).length, 1, "the same file went through the app instead");
  assert.ok((await stored("direct", "blob.bin")).equals(other));
});

test("cancelling stops the upload, deletes its session and adds nothing", async () => {
  const s = standIn();
  const stop = new AbortController();
  s.before = (x) => { if (x.method === "PUT") stop.abort(); };
  const plan = await planned({ "SKILL.md": md("gone"), "a.md": "alpha\n", "b.md": "beta\n" });
  await assert.rejects(uploadSkill({ name: plan.name, files: plan.files, fetch: s.fetch, signal: stop.signal }), (e: unknown) => e instanceof UploadError && e.code === "cancelled");
  const deleted = s.seen.find((x) => x.method === "DELETE");
  assert.ok(deleted, "the session was given up");
  const id = deleted.path.split("/").pop()!;
  const late = await R.commit.POST(new Request(`${ORIGIN}/api/skills/uploads/${id}/commit`, { method: "POST", headers: { [PRINCIPAL_HEADER]: owner() } }), { params: Promise.resolve({ id }) });
  assert.ok(late.status >= 400, "a cancelled session cannot be committed afterwards");
  const one = await R.one.GET(new Request(`${ORIGIN}/api/skills/gone`, { headers: { [PRINCIPAL_HEADER]: owner() } }), { params: Promise.resolve({ name: "gone" }) });
  assert.equal(one.status, 404, "the skill does not exist");

  const before = new AbortController();
  before.abort();
  const idle = standIn();
  await assert.rejects(uploadSkill({ name: plan.name, files: plan.files, fetch: idle.fetch, signal: before.signal }), (e: unknown) => e instanceof UploadError && e.code === "cancelled");
  assert.equal(idle.seen.length, 0, "cancelled before anything was sent: no request at all");
});

test("the server's own words reach the person when it refuses, and a file that changed mid-upload is named", async () => {
  const s = standIn();
  await assert.rejects(
    uploadSkill({ name: "the-phd-engineer", files: [{ path: "SKILL.md", size: 3, file: new Blob(["abc"]) }], fetch: s.fetch }),
    (e: unknown) => e instanceof UploadError && e.status >= 400 && e.message.length > 10 && e.code !== "http",
  );
  assert.equal(s.seen.length, 1, "refused at the start: nothing to clean up");

  // The file's bytes change after it was hashed: the stand-in swaps the body of the PUT.
  const t = standIn();
  const real = t.fetch;
  t.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) =>
    real(input, init.method === "PUT" && init.body instanceof Blob && init.body.size === 6 ? { ...init, body: new Blob(["OTHER\n"]) } : init)) as typeof fetch;
  // (bytes the library does not hold yet — a file it already holds would not travel at all)
  const plan = await planned({ "SKILL.md": md("shifty"), "a.md": "omega\n" });
  await assert.rejects(uploadSkill({ name: plan.name, files: plan.files, fetch: t.fetch }), (e: unknown) => e instanceof UploadError && e.code === "sha_mismatch" && /a\.md changed while it was being sent/.test(e.message));
  assert.ok(t.seen.some((x) => x.method === "DELETE"), "and its session was deleted");
});

test("a normal folder can be uploaded directly, including nested files and excluding private files", async () => {
  const original = [
    { path: "Site Guide/notes/info.md", file: new Blob(["Hello"]) },
    { path: "Site Guide/.env", file: new Blob(["skip me"]) },
  ];
  const { plan } = await planImport(original);
  assert.ok(plan.ok);
  assert.equal(plan.name, "site-guide");
  assert.equal(plan.leftOut.length, 1);
  assert.deepEqual(plan.files.map(f => f.path), ["SKILL.md", "notes/info.md"]);
  const s = standIn();
  await uploadSkill({ name: plan.name, files: plan.files, fetch: s.fetch });
  assert.equal((await stored(plan.name, "notes/info.md")).toString(), "Hello");
  assert.match((await stored(plan.name, "SKILL.md")).toString(), /name: site-guide/);
  const huge = [{ path: "More/SKILL.md", file: new Blob(["a".repeat(140_000)]) }];
  assert.equal((await planImport(huge)).plan.ok, false);
  const wrapped = await planImport(huge, { reference: true, name: "renamed" });
  assert.ok(wrapped.plan.ok);
  assert.equal(wrapped.plan.files.find(f => f.path === "source/SKILL.md")?.size, 140_000);
  assert.equal((await planImport([{ path: "Bad/../notes", file: new Blob() }])).plan.ok, false);
});

test("more than 20,000 files arrive as a single version through bounded requests", async () => {
  const s = standIn();
  const empty = new Blob([]);
  const picked = Array.from({ length: 20_001 }, (_, i) => ({ path: "Many/data/" + i + ".txt", file: empty }));
  const { plan } = await planImport(picked);
  assert.ok(plan.ok);
  const out = await uploadSkill({ name: plan.name, files: plan.files, fetch: s.fetch });
  assert.ok(!out.unchanged);
  assert.equal(out.result.version.files, 20_002);
  const pages = s.seen.filter(r => r.path === "/api/skills/uploads");
  assert.equal(pages.length, 21);
  assert.ok(pages.every(r => r.bytes < 8_000_000));
  assert.equal(puts(s).length, 1);
  assert.equal((await stored(plan.name, "data/20000.txt")).length, 0);
});

test("paged metadata is private, ordered and checked for duplicates across page boundaries", async () => {
  const { announceUpload } = await import("../src/lib/skills/uploads");
  const files = [{ path: "SKILL.md", sha256: nodeSha("x"), size: 1 }];
  const part = await announceUpload({ name: "pages", files, page: 0, more: true }, "user:a");
  assert.ok("manifestId" in part);
  const last = { name: "pages", files, page: 1, more: false, manifestId: part.manifestId };
  await assert.rejects(announceUpload(last, "user:b"), { code: "no_upload" });
  await assert.rejects(announceUpload({ ...last, page: 2 }, "user:a"), { code: "bad_request" });
  await assert.rejects(announceUpload(last, "user:a"), { code: "bad_manifest" });
});

test("a ZIP over the single-request ceiling opens locally, with nested files and CRC checks", async () => {
  const { unpackForUpload } = await import("../src/lib/skills/browserZip");
  const { writeZip } = await import("../src/lib/skills/zip");
  const { deflateRaw } = await import("../src/lib/skills/zipNode");
  const data = new Uint8Array(SKILL_LIMITS.zipBytes + 1);
  const archive = writeZip([{ name: "sample/data.bin", data }]);
  const files = await unpackForUpload(new Blob([new Uint8Array(archive)]));
  assert.equal(files[0].file.size, data.byteLength);
  const tiny = writeZip([{ name: "sample/nested/message.txt", data: Buffer.from("hello".repeat(1000)) }], deflateRaw);
  const inflated = await unpackForUpload(new Blob([new Uint8Array(tiny)]));
  assert.equal(await inflated[0].file.text(), "hello".repeat(1000));
  archive[512] ^= 1;
  await assert.rejects(unpackForUpload(new Blob([new Uint8Array(archive)])), /damaged/);
});
