import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Round two of "stored files are safe": the gaps and regressions the verifiers found after the
  type allow-list went in (see lib/contentType.ts and lib/sanitize.ts).

  >>> WHY each block exists:
  - U1/U2  code and text files lost their Drive preview, and AVIF/BMP pictures their thumbnails,
           because everything outside the first short list became an octet-stream.
  - U3     a header that CLAIMED SVG sent a .png through the SVG scrub, whose UTF-8 round trip
           corrupted the picture.
  - U4     `x.__proto__` / `x.constructor` looked up a plain object's prototype, so the stored "type"
           was an object or a function and every listing that showed it crashed.
  - U5     the SVG scrub took quadratic time (100 KB of `<script ` took over a second), and it could
           be fooled into building a new tag out of the pieces around one it deleted.
  - U6     the sandbox CSP disables the browser's PDF viewer, so a PDF opened inline was blank.
  - U7     the Drive's own 50 MB cap could never be reached behind the 32 MB request limit.
  - U8     housekeeping read only the first 5,000 attachments.
  Round three (the verifiers' findings on the fixes above):
  - U8     paging by createdAt failed for everyone once one device synced 10,000 images that share
           a time; the listing now pages by document id.
  - U5     dropping every DOCTYPE broke Illustrator files that declare their namespaces as
           entities (`xmlns="&ns_svg;"`); plain-string entities are now expanded first.
  - U1     more text formats (.diff, .lua, .tex, .vtt, .proto, …) are plain text again.
  Round four:
  - U5     the 2 MB expansion budget counted characters, not the bytes written: a `"` in an
           attribute is written as `&quot;`, so one 2 MB upload could be stored as about 25 MB.
  - wording an editor's failed image upload ended with two periods when the server's reason was
           already a sentence (the SVG limit).
  These tests drive the real route handlers and library code.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-sec-uploads2-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-uploads-round-two";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;
// The Files listing starts the daily housekeeping in the background; keep it from racing U8 below.
(globalThis as unknown as { __phdHousekeptDay?: string }).__phdHousekeptDay = new Date().toISOString().slice(0, 10);

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, getDocStore, resetStores } = await import("../src/lib/store");
const { ATTACHMENTS } = await import("../src/lib/store/collections");
const { MAX_UPLOAD_BODY } = await import("../src/lib/auth/policy");
const ct = await import("../src/lib/contentType");
const { sanitizeSvg, MAX_SVG_BYTES } = await import("../src/lib/sanitize");
const { imageExt, imageTypeFor, listAttachments } = await import("../src/lib/attachments");
const { cleanAttachments, runHousekeeping } = await import("../src/lib/files");
const { localPrincipal } = await import("../src/lib/auth/principal");
const { registerDevice } = await import("../src/lib/devices");
const { applySync } = await import("../src/lib/claude/sync");
const driveUpload = await import("../src/app/api/drive/upload/route");
const driveRaw = await import("../src/app/api/drive/[id]/raw/route");
const driveNode = await import("../src/app/api/drive/[id]/route");
const driveList = await import("../src/app/api/drive/route");
const assetRoute = await import("../src/app/api/projects/[id]/assets/route");
const assetGet = await import("../src/app/api/assets/[id]/route");
const uploads = await import("../src/app/api/uploads/route");
const uploadGet = await import("../src/app/api/uploads/[key]/route");
const gcpOverrides = await import("../src/app/api/gcp-icons/overrides/route");
const filesRoute = await import("../src/app/api/files/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const ORIGIN = "https://phd.example.com";
const writer = () => signPrincipal({ kind: "token", userId: "u_member", name: "ci key", email: null, role: "member", scopes: ["read", "write"], tokenId: "tok_ci", deviceId: null });
const post = (url: string, body: string | Buffer, contentType: string) =>
  new Request(ORIGIN + url, { method: "POST", headers: { [PRINCIPAL_HEADER]: writer(), "content-type": contentType }, body: typeof body === "string" ? body : new Uint8Array(body) });
const get = (url: string) => new Request(ORIGIN + url, { headers: { [PRINCIPAL_HEADER]: writer() } });
const ctx = <K extends string>(key: K, value: string) => ({ params: Promise.resolve({ [key]: value } as Record<K, string>) });
const isAttachment = (res: Response) => /^attachment\b/i.test(res.headers.get("content-disposition") ?? "");
function assertLockedDown(res: Response, what: string): void {
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${what}: nosniff`);
  assert.match(res.headers.get("content-security-policy") ?? "", /^default-src 'none';.*\bsandbox$/, `${what}: sandbox CSP`);
}

/** A real PNG: its bytes are not valid UTF-8 (0x89 first), so a text round trip would change them. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const EVIL_SVG = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script><rect onload="alert(1)" width="1" height="1"/></svg>`;

async function driveFile(name: string, body: string | Buffer, contentType: string): Promise<{ id: string; contentType: unknown; name: string }> {
  const res = await driveUpload.POST(post(`/api/drive/upload?name=${encodeURIComponent(name)}`, body, contentType));
  assert.equal(res.status, 201, `upload ${name}`);
  return (await res.json()) as { id: string; contentType: unknown; name: string };
}
const driveServe = (id: string) => driveRaw.GET(new Request(`${ORIGIN}/api/drive/${id}/raw`), ctx("id", id));

let projectId = "";
async function project(): Promise<string> {
  if (!projectId) projectId = (await (await getStore()).createProject({ name: "Sec2", slug: "sec-uploads-two" })).id;
  return projectId;
}
async function assetPost(name: string, body: string | Buffer, contentType: string): Promise<Response> {
  const pid = await project();
  return assetRoute.POST(post(`/api/projects/${pid}/assets?name=${encodeURIComponent(name)}`, body, contentType), ctx("id", pid));
}

/* ── U1: code and text files are plain text again, so the Drive viewer shows them ─────────── */

test("U1: code, config and log files are stored as text/plain; the Drive viewer gets their text; served bytes stay inert", async () => {
  const cases: Array<[string, string]> = [
    ["app.log", "text/plain"], ["conf.yaml", "application/x-yaml"], ["c.yml", ""], ["data.xml", "text/xml"], ["page.html", "text/html"],
    ["old.htm", "text/html"], ["style.css", "text/css"], ["theme.scss", ""], ["app.js", "text/javascript"], ["m.mjs", ""], ["c.cjs", ""],
    ["index.ts", "video/mp2t"], ["App.tsx", ""], ["View.jsx", ""], ["main.py", "text/x-python"], ["x.rb", ""], ["main.go", ""], ["lib.rs", ""],
    ["Main.java", ""], ["A.kt", ""], ["a.c", ""], ["a.h", ""], ["a.cpp", ""], ["run.sh", "application/x-sh"], ["Cargo.toml", ""], ["php.ini", ""], ["q.sql", ""],
  ];
  for (const [name, header] of cases) {
    const node = await driveFile(name, `hello from ${name} <script>alert(1)</script>`, header);
    assert.equal(node.contentType, "text/plain", `${name}: stored as plain text`);
    const viewer = await driveNode.GET(get(`/api/drive/${node.id}`), ctx("id", node.id));
    const j = (await viewer.json()) as { content?: string };
    assert.equal(j.content, `hello from ${name} <script>alert(1)</script>`, `${name}: GET /api/drive/{id} returns the text for the preview`);
    const raw = await driveServe(node.id);
    assert.equal(raw.headers.get("content-type"), "text/plain; charset=utf-8", `${name}: served as text`);
    assertLockedDown(raw, name);
    assert.ok(isAttachment(raw), `${name}: downloads when opened directly`);
  }
  // What DriveManager.tsx decides from the stored type: isText → it fetches the content and shows it.
  assert.ok(ct.typeForName("style.css").startsWith("text/"));
});

/* ── U2: AVIF and BMP are raster images again ─────────────────────────────────────────────── */

test("U2: .avif and .bmp are images (thumbnails) and display inline, locked down", async () => {
  for (const [name, type] of [["photo.avif", "image/avif"], ["scan.BMP", "image/bmp"]] as const) {
    const node = await driveFile(name, Buffer.from([0, 1, 2, 3, 0xff]), "application/octet-stream");
    assert.equal(node.contentType, type, name);
    const raw = await driveServe(node.id);
    assert.equal(raw.headers.get("content-type"), type);
    assertLockedDown(raw, name);
    assert.equal(raw.headers.get("content-disposition"), null, `${name}: a raster image is shown inline`);
  }
  for (const t of ["image/avif", "image/bmp"]) assert.equal(ct.servedType(t), t);
});

/* ── U3: the scrub runs only for what is STORED as SVG ─────────────────────────────────────── */

test("U3: a .png sent with an SVG header keeps its exact bytes (Drive and assets)", async () => {
  const node = await driveFile("photo.png", PNG, "image/svg+xml");
  assert.equal(node.contentType, "image/png");
  const raw = await driveServe(node.id);
  assert.ok(Buffer.from(await raw.arrayBuffer()).equals(PNG), "Drive: the PNG was not round-tripped through UTF-8");

  const res = await assetPost("logo.png", PNG, "IMAGE/SVG+XML; charset=utf-8");
  assert.equal(res.status, 201);
  const asset = (await res.json()) as { id: string; contentType: string };
  assert.equal(asset.contentType, "image/png");
  const served = await assetGet.GET(new Request(`${ORIGIN}/api/assets/${asset.id}`), ctx("id", asset.id));
  assert.ok(Buffer.from(await served.arrayBuffer()).equals(PNG), "assets: the PNG was not round-tripped through UTF-8");
});

test("U3: an .svg name is always scrubbed, whatever the header says", async () => {
  const node = await driveFile("x.SVG", EVIL_SVG, "image/png");
  assert.equal(node.contentType, "image/svg+xml");
  assert.doesNotMatch(await (await driveServe(node.id)).text(), /<script|onload=/i);
  const res = await assetPost("y.svg", EVIL_SVG, "application/octet-stream");
  const a = (await res.json()) as { id: string };
  assert.doesNotMatch(await (await assetGet.GET(new Request(`${ORIGIN}/api/assets/${a.id}`), ctx("id", a.id))).text(), /<script|onload=/i);
});

/* ── U4: prototype keys are never a type ──────────────────────────────────────────────────── */

const PROTO_NAMES = ["evil.__proto__", "x.constructor", "x.toString", "x.hasOwnProperty", "x.valueOf", "x.__defineGetter__"];

test("U4: table lookups use own keys only", () => {
  for (const name of PROTO_NAMES) assert.equal(ct.typeForName(name), "application/octet-stream", name);
  for (const ext of ["__proto__", "constructor", "toString", "valueOf"]) {
    assert.equal(imageTypeFor(ext), undefined, ext);
    assert.equal(ct.ownType(ct.FILE_TYPES, ext), undefined, ext);
  }
  assert.equal(imageExt("x.constructor", ""), null);
  assert.equal(imageExt("x.__proto__", "text/plain"), null);
  assert.equal(imageExt("", "__proto__"), null, "a header is looked up by own key too");
  assert.equal(imageExt("", "constructor"), null);
  assert.equal(imageExt("a.png", "__proto__"), "png");
});

test("U4: prototype-key names are stored with a string type, and the Drive, Assets and Files listings stay readable", async () => {
  for (const name of PROTO_NAMES) {
    const node = await driveFile(name, "hello", "text/plain");
    assert.equal(node.contentType, "application/octet-stream", `drive ${name}`);
    const res = await assetPost(name, "hello", "text/plain");
    assert.equal(res.status, 201);
    assert.equal(((await res.json()) as { contentType: unknown }).contentType, "application/octet-stream", `asset ${name}`);
  }
  const drive = (await (await driveList.GET(get("/api/drive"))).json()) as { nodes: Array<{ name: string; contentType: unknown }> };
  const pid = await project();
  const assets = (await (await assetRoute.GET(get(`/api/projects/${pid}/assets`), ctx("id", pid))).json()) as Array<{ name: string; contentType: unknown }>;
  const filesRes = await filesRoute.GET(get("/api/files"));
  assert.equal(filesRes.status, 200);
  const files = ((await filesRes.json()) as { files: Array<{ name: string; contentType: unknown }> }).files;
  for (const [where, rows] of [["drive", drive.nodes], ["assets", assets], ["files", files]] as const) {
    assert.ok(rows.length > 0, where);
    for (const r of rows) {
      assert.equal(typeof r.contentType, "string", `${where} ${r.name}: ${String(r.contentType)}`);
      assert.doesNotThrow(() => (r.contentType as string).startsWith("image/"), `${where} ${r.name}: the UI's isImage`);
    }
  }
});

test("U4: /api/uploads refuses a prototype-key name or header instead of failing on it", async () => {
  for (const [name, header] of [["x.constructor", "text/html"], ["x.__proto__", ""], ["", "__proto__"], ["", "constructor"]]) {
    const res = await uploads.POST(post(`/api/uploads?name=${encodeURIComponent(name)}`, "<b>hi</b>", header));
    assert.equal(res.status, 400, `${name} / ${header}`);
    assert.match(((await res.json()) as { error: string }).error, /only image uploads/);
  }
  for (const key of ["x.constructor", "x.__proto__", "x.toString"]) {
    assert.equal((await uploadGet.GET(new Request(`${ORIGIN}/api/uploads/${key}`), ctx("key", key))).status, 404, key);
  }
});

/* ── U5: the SVG scrub is linear, refuses over 2 MB, and cannot be fooled into building a tag ── */

test("U5: 200 KB of unclosed tags is scrubbed in milliseconds, not seconds", () => {
  // The paired-tag regex took ~1.3 s for 100 KB and grew with the square of the size (~5 s here).
  for (const unit of ["<script ", "<s:script ", "<foreignObject ", "<a x=\"", "<!--", "< ", "<![CDATA[", "<!DOCTYPE x ["]) {
    const s = unit.repeat(Math.floor((200 * 1024) / unit.length));
    const t = performance.now();
    sanitizeSvg(s);
    const ms = performance.now() - t;
    assert.ok(ms < 750, `${JSON.stringify(unit)} × 200 KB took ${ms.toFixed(0)} ms`);
  }
});

test("U5: every path that scrubs refuses an SVG over 2 MB with a plain sentence", async () => {
  const big = `<svg xmlns="http://www.w3.org/2000/svg">${" ".repeat(MAX_SVG_BYTES)}</svg>`;
  const expect413 = async (res: Response, where: string) => {
    assert.equal(res.status, 413, where);
    assert.match(((await res.json()) as { error: string }).error, /^An SVG file can be at most 2 MB\. /, where);
  };
  await expect413(await driveUpload.POST(post("/api/drive/upload?name=big.svg", big, "image/svg+xml")), "drive");
  await expect413(await assetPost("big.svg", big, "image/svg+xml"), "assets");
  await expect413(await uploads.POST(post("/api/uploads?name=big.svg", big, "image/svg+xml")), "uploads by name");
  await expect413(await uploads.POST(post("/api/uploads?name=", big, "image/svg+xml")), "uploads by header");
  await expect413(await gcpOverrides.POST(post(`/api/gcp-icons/overrides?code=${encodeURIComponent("gcp:cloud_run")}`, big, "image/svg+xml")), "gcp icon");
  // Only SVG is held to 2 MB: the same bytes under a name that is not scrubbed are stored.
  assert.equal((await driveUpload.POST(post("/api/drive/upload?name=big.txt", big, "text/plain"))).status, 201);
});

test("U5: the scrub builds its output, so removed pieces cannot join into a new tag", () => {
  const cases: Array<[string, string]> = [
    ["<svg><scr<script>ipt>alert(1)</scr<script>ipt></svg>", "a tag split by a removed tag"],
    ["<svg><scr<script></script>ipt>alert(1)</script></svg>", "a tag split by a removed element"],
    ['<!DOCTYPE svg [<!ENTITY e "&#60;script&#62;alert(1)&#60;/script&#62;">]><svg xmlns="http://www.w3.org/2000/svg">&e;</svg>', "markup inside a DTD entity"],
    ['<svg><a><set attributeName="href" to="javascript:alert(1)"/><text>x</text></a></svg>', "<set to=javascript:>"],
    ['<svg><a><animate attributeName="href" values="#a;java&#x09;script:alert(1)"/></a></svg>', "<animate values=…javascript:>"],
    ['<svg><a href="&#106;avascript:alert(1)">x</a><a xlink:href="&#x000000000006A;avascript:alert(1)">y</a></svg>', "character-reference javascript: URLs"],
    ['<svg><set attributeName="onclick" to="alert(1)"/></svg>', "animating an event handler"],
    ['<svg onload=alert(1)><rect ONCLICK="alert(1)" x:onmouseover="alert(1)"/></svg>', "handlers in any case or namespace"],
    ['<svg><title><![CDATA[<script>alert(1)</script>]]></title></svg>', "CDATA"],
    ['<svg><rect o<script>nload="alert(1)"/></svg>', "a handler split by a removed tag"],
    ['<svg><html:iframe xmlns:html="http://www.w3.org/1999/xhtml" src="data:text/html,x"></html:iframe><svg:script>alert(1)</svg:script></svg>', "namespaced HTML and script"],
    ['<svg><a title="</style><img src=x onerror=alert(1)>">t</a></svg>', "markup inside an attribute value"],
  ];
  for (const [input, what] of cases) {
    const out = sanitizeSvg(input);
    assert.doesNotMatch(out, /<(?:[\w.-]+:)?(?:script|iframe|img)\b|javascript:|<!ENTITY/i, `${what}: ${out}`);
    // Attribute values are always written double-quoted with `"` escaped; outside them, no handler.
    assert.doesNotMatch(out.replace(/"[^"]*"/g, '""'), /\son\w+\s*=/i, `${what}: ${out}`);
    // Every `<` left in the output starts a tag the scrub wrote itself: never a stray one to join with.
    for (const m of out.matchAll(/</g)) assert.match(out.slice(m.index), /^<\/?[A-Za-z_][\w.:-]*(?:\s[^<>]*)?\/?>/, `${what}: stray < in ${out}`);
  }
});

test("U5: a real drawing comes through the scrub intact", () => {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<!-- exported -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" width='24'>
  <defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>
  <path d="M0 0h24v24H0z" fill="url(#g)" style="fill-opacity: .5"/>
  <a href="https://example.com/a?b=1&amp;c=2" title="x > y"><text x="1" y="2">a &amp; b &lt; c</text></a>
  <image href="data:image/png;base64,iVBORw0K" width="1" height="1"/>
</svg>`;
  assert.equal(sanitizeSvg(svg), `

<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" width="24">
  <defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>
  <path d="M0 0h24v24H0z" fill="url(#g)" style="fill-opacity: .5"/>
  <a href="https://example.com/a?b=1&amp;c=2" title="x > y"><text x="1" y="2">a &amp; b &lt; c</text></a>
  <image href="data:image/png;base64,iVBORw0K" width="1" height="1"/>
</svg>`);
});

/* ── U6: a PDF downloads ──────────────────────────────────────────────────────────────────── */

test("U6: a PDF is served as an attachment, still locked down; ?download is unchanged", async () => {
  const node = await driveFile("spec.pdf", "%PDF-1.4\n%%EOF", "application/pdf");
  const raw = await driveServe(node.id);
  assert.equal(raw.headers.get("content-type"), "application/pdf");
  assertLockedDown(raw, "pdf");
  assert.match(raw.headers.get("content-disposition") ?? "", /^attachment; filename="spec\.pdf"/);
  assert.equal(ct.fileHeaders("image/png", { name: "a.png", cache: "x" })["content-disposition"], undefined, "images stay inline");
});

/* ── U7: the Drive's size limit is the request limit ──────────────────────────────────────── */

test("U7: the Drive refuses a body over the upload limit (32 MB), not over an unreachable 50 MB", async () => {
  const res = await driveUpload.POST(post("/api/drive/upload?name=big.bin", Buffer.alloc(MAX_UPLOAD_BODY + 1), "application/octet-stream"));
  assert.equal(res.status, 413);
  assert.match(((await res.json()) as { error: string }).error, /larger than 32 MB/);
});

/* ── U8: attachment listing and clean-up see every record ─────────────────────────────────── */

const BULK = "bulk-u8";
async function bulkAttachments(rows: Array<{ id: string; createdAt: string }>): Promise<void> {
  const docs = await getDocStore();
  for (const r of rows) {
    await docs.set(ATTACHMENTS, r.id, { key: `rich/${r.id}`, projectId: null, name: r.id, contentType: "image/gif", size: 1, source: "paste", sessionId: null, uploadedBy: BULK, createdAt: r.createdAt });
  }
}
const bulkCount = async () => (await listAttachments()).filter((a) => a.uploadedBy === BULK).length;

test("U8: listAttachments pages past 5,000, including a run of rows that share one time", async () => {
  const same = "2025-02-02T00:00:00.000Z";
  const rows: Array<{ id: string; createdAt: string }> = [];
  // 2,500 rows with ONE createdAt (more than a page), then 3,100 with their own times.
  for (let i = 0; i < 2500; i++) rows.push({ id: `tie${String(i).padStart(5, "0")}.gif`, createdAt: same });
  for (let i = 0; i < 3100; i++) rows.push({ id: `old${String(i).padStart(5, "0")}.gif`, createdAt: new Date(Date.parse("2025-03-01T00:00:00.000Z") + i * 1000).toISOString() });
  await bulkAttachments(rows);
  const listed = (await listAttachments()).filter((a) => a.uploadedBy === BULK);
  assert.equal(listed.length, 5600, "every record is listed once");
  assert.equal(new Set(listed.map((a) => a.id)).size, 5600, "no duplicates across pages");
  assert.ok(listed.every((a, i) => i === 0 || listed[i - 1].createdAt >= a.createdAt), "newest first");
});

test("U8: a failed page deletes nothing; then cleanAttachments removes every unused one, not just 5,000", async () => {
  const docs = await getDocStore();
  const before = await bulkCount();
  assert.equal(before, 5600);
  const original = docs.query.bind(docs);
  let calls = 0;
  docs.query = (async (coll: string, q?: Parameters<typeof original>[1]) => {
    if (coll === ATTACHMENTS && ++calls === 3) throw new Error("the database is unavailable (test)");
    return original(coll, q);
  }) as typeof docs.query;
  try {
    await assert.rejects(cleanAttachments({ olderThanDays: 1 }), /unavailable/);
  } finally {
    docs.query = original;
  }
  assert.equal(await bulkCount(), before, "a listing that failed part-way deleted nothing");

  const r = await cleanAttachments({ olderThanDays: 1 });
  assert.equal(r.deleted, 5600, "every unused old attachment, past the first 5,000");
  assert.equal(await bulkCount(), 0);
});

/* ── Round three ──────────────────────────────────────────────────────────────────────────── */

test("R3 U8: one device's sync of 10,000 images that share one time leaves the Files list and housekeeping working", async () => {
  // A transcript image takes its createdAt from the turn, and the device chooses the turn's time.
  const d = await registerDevice({ id: "dev-ties-r3-01", name: "Ties" }, localPrincipal());
  assert.ok(!("error" in d));
  const ts = "2020-01-01T00:00:00.000Z";
  let chunk = "";
  let n = 0;
  for (let t = 0; t < 1250; t++) {
    const content: unknown[] = [];
    for (let k = 0; k < 8; k++) {
      const b = Buffer.alloc(8);
      b.writeUInt32BE(n++, 0);
      content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: b.toString("base64") } });
    }
    chunk += JSON.stringify({ type: "user", timestamp: ts, uuid: `r3u${t}`, message: { role: "user", content } }) + "\n";
  }
  const r = await applySync({ deviceId: "dev-ties-r3-01", sessionId: "0a1b2c3d-1111-2222-3333-444455559901", offset: 0, chunk }, localPrincipal());
  assert.ok(r.ok, JSON.stringify(r));

  const tied = (await listAttachments()).filter((a) => a.createdAt === ts);
  assert.equal(tied.length, 10_000, "every image is listed, once");
  assert.equal(new Set(tied.map((a) => a.id)).size, 10_000);
  const files = await filesRoute.GET(get("/api/files"));
  assert.equal(files.status, 200, "the Files page still loads");
  await cleanAttachments({ olderThanDays: 1 });
  const report = await runHousekeeping();
  assert.equal(report.attachments.error, undefined, "housekeeping read the attachment list");
});

test("R3 U8: listing pages by document id, one query per page and no extra read for equal times", async () => {
  const docs = await getDocStore();
  const original = docs.query.bind(docs);
  const seen: Array<Parameters<typeof original>[1]> = [];
  docs.query = (async (coll: string, q?: Parameters<typeof original>[1]) => {
    if (coll === ATTACHMENTS) seen.push(q);
    return original(coll, q);
  }) as typeof docs.query;
  let total = 0;
  try {
    total = (await listAttachments()).length;
  } finally {
    docs.query = original;
  }
  assert.ok(total >= 10_000);
  assert.equal(seen.length, Math.floor(total / 1000) + 1, "one query per 1,000 rows");
  for (const q of seen) {
    assert.equal(q?.orderBy, undefined, "no createdAt order");
    assert.equal(typeof q?.afterId, "string", "an id cursor");
    assert.equal(q?.where, undefined, "no equality read of a tie");
  }
});

test("R3 U5: an Illustrator file's namespace entities are expanded, so it still renders", () => {
  const ai = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 16.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
	<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
	<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
	<!ENTITY ns_graphs "http://ns.adobe.com/Graphs/1.0/">
	<!ENTITY ns_svg "http://www.w3.org/2000/svg">
	<!ENTITY ns_xlink "http://www.w3.org/1999/xlink">
	<!ENTITY st0 'fill:#FF0000;'>
]>
<svg version="1.1" id="Layer_1" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;" xmlns:graph="&ns_graphs;"
	 xmlns="&ns_svg;" xmlns:xlink="&ns_xlink;" x="0px" y="0px" width="100px" height="100px"
	 viewBox="0 0 100 100" enable-background="new 0 0 100 100" xml:space="preserve">
<rect x="10" y="10" style="&st0;" width="80" height="80"/>
<text>&ns_graphs; &amp; &lt;</text>
</svg>
`;
  const out = sanitizeSvg(ai);
  assert.match(out, /<svg version="1\.1" id="Layer_1" xmlns:x="http:\/\/ns\.adobe\.com\/Extensibility\/1\.0\/" xmlns:i="http:\/\/ns\.adobe\.com\/AdobeIllustrator\/10\.0\/" xmlns:graph="http:\/\/ns\.adobe\.com\/Graphs\/1\.0\/" xmlns="http:\/\/www\.w3\.org\/2000\/svg" xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink" /);
  assert.match(out, /<rect x="10" y="10" style="fill:#FF0000;" width="80" height="80"\/>/);
  assert.match(out, /<text>http:\/\/ns\.adobe\.com\/Graphs\/1\.0\/ &amp; &lt;<\/text>/, "in text too; XML's own references are untouched");
  assert.doesNotMatch(out, /<!DOCTYPE|<!ENTITY/, "the DOCTYPE itself is still dropped");
  // Every reference left is one XML defines without a DOCTYPE, so the output parses.
  for (const m of out.matchAll(/&([^;\s]*);/g)) assert.match(m[1], /^(?:lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+)$/i, `undefined entity &${m[1]};`);
});

test("R3 U5: only plain-string entities are expanded, and the attribute check sees the expanded value", () => {
  const dt = (decls: string, body: string) => `<!DOCTYPE svg [${decls}]><svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
  // A URL scheme hidden in an entity is checked after expansion.
  let out = sanitizeSvg(dt(`<!ENTITY js "javascript:alert(1)"><!ENTITY on "onload">`, `<a href="&js;" xlink:href="java&js;">x</a><set attributeName="&on;" to="alert(1)"/>`));
  assert.doesNotMatch(out, /javascript:|href=|attributeName=/i, out);
  // Markup, references, parameter and external entities stay undefined: such a file fails closed.
  for (const decl of [`<!ENTITY e "&#60;script&#62;alert(1)&#60;/script&#62;">`, `<!ENTITY e "<script>alert(1)</script>">`, `<!ENTITY e "&other;">`, `<!ENTITY e SYSTEM "file:///etc/passwd">`, `<!ENTITY % e "x">`]) {
    out = sanitizeSvg(dt(decl, `<text>&e;</text><a title="&e;">t</a>`));
    assert.match(out, /<text>&e;<\/text><a title="&e;">t<\/a>/, `${decl}: ${out}`);
  }
  // XML's own five keep their meaning, whatever a DOCTYPE says.
  out = sanitizeSvg(dt(`<!ENTITY lt "x"><!ENTITY amp "y">`, `<text>&lt;&amp;</text>`));
  assert.match(out, /<text>&lt;&amp;<\/text>/);
  // Quotes and `>` in a value cannot leave the attribute or close CDATA in text.
  out = sanitizeSvg(dt(`<!ENTITY q '" onload="alert(1)'><!ENTITY g ">">`, `<a title="&q;">x</a><text>]]&g;</text>`));
  assert.match(out, /<a title="&quot; onload=&quot;alert\(1\)">x<\/a><text>\]\]&gt;<\/text>/, out);
  // The first declaration wins, as in XML.
  assert.match(sanitizeSvg(dt(`<!ENTITY a "one"><!ENTITY a "two">`, `<text>&a;</text>`)), /<text>one<\/text>/);
});

test("R3 U5: entity expansion cannot blow a small file up", () => {
  // A 500,000-character value, referenced 300,000 times: unbounded, that is 375 GB of output.
  // Each `>` is written as `&gt;`, so the stored size is measured in bytes, not characters.
  const svg = `<!DOCTYPE svg [<!ENTITY a "${"x>".repeat(250_000)}">]><svg xmlns="http://www.w3.org/2000/svg"><text>${"&a;".repeat(300_000)}</text></svg>`;
  const t = performance.now();
  const out = sanitizeSvg(svg);
  const ms = performance.now() - t;
  assert.ok(Buffer.byteLength(out) <= Buffer.byteLength(svg) + MAX_SVG_BYTES, `output ${Buffer.byteLength(out)} bytes`);
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  // Many declarations and references stay linear too.
  const decls = Array.from({ length: 20_000 }, (_, i) => `<!ENTITY e${i} "v${i}">`).join("");
  const refs = Array.from({ length: 20_000 }, (_, i) => `<rect class="&e${i};"/>`).join("");
  const t2 = performance.now();
  const out2 = sanitizeSvg(`<!DOCTYPE svg [${decls}]><svg>${refs}</svg>`);
  assert.ok(performance.now() - t2 < 2000);
  assert.match(out2, /<rect class="v19999"\/><\/svg>$/);
});

/* ── Round four ── */

test("R4 U5: entity expansion is charged the bytes it writes, so escaping cannot multiply it", () => {
  const bytes = (s: string) => Buffer.byteLength(s);
  const doc = (value: string, body: string) => `<!DOCTYPE svg [<!ENTITY a '${value}'>]><svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
  const refs = "&a;".repeat(2097);
  // [what, value, where it is used, bytes one reference writes]
  const cases: Array<[string, string, string, number]> = [
    ["quotes in an attribute (each written as &quot;)", '"'.repeat(1000), `<g x="${refs}"/>`, 6000],
    ["> in text (each written as &gt;)", ">".repeat(1000), `<text>${refs}</text>`, 4000],
    ["three-byte characters", "€".repeat(1000), `<text>${refs}</text>`, 3000],
    ["four-byte characters", "😀".repeat(500), `<text>${refs}</text>`, 2000],
  ];
  for (const [what, value, body, cost] of cases) {
    const svg = doc(value, body);
    const out = sanitizeSvg(svg);
    // Nothing else in these files needs escaping, so the whole output is within input + 2 MB.
    assert.ok(bytes(out) <= bytes(svg) + MAX_SVG_BYTES, `${what}: ${bytes(svg)} bytes in, ${bytes(out)} out`);
    // References past the cap stay as they are (the file then fails closed, as for any undefined entity).
    assert.equal((out.match(/&a;/g) ?? []).length, 2097 - Math.floor(MAX_SVG_BYTES / cost), what);
  }
  // The verifier's file: the same entity, plus raw quotes in a single-quoted attribute. The quotes are
  // escaped whatever happens (that is the scrub's own growth); expansion adds at most 2 MB on top.
  const body = `<g x="${refs}"/><g y='${'"'.repeat(1_500_000)}'/>`;
  const expanded = sanitizeSvg(doc('"'.repeat(1000), body));
  const notExpanded = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
  assert.ok(bytes(expanded) <= bytes(notExpanded) + MAX_SVG_BYTES, `expansion added ${bytes(expanded) - bytes(notExpanded)} bytes`);
});

test("R4: an editor's failed image upload reads as one sentence, ending with one period", async () => {
  const { uploadImage } = await import("../src/components/ui/uploadImage");
  // The editor's own fetch, answered by the real upload route (signed in as the writer).
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set(PRINCIPAL_HEADER, writer());
    return uploads.POST(new Request(ORIGIN + String(input), { ...init, headers }));
  }) as typeof fetch;
  try {
    const big = new File([`<svg xmlns="http://www.w3.org/2000/svg"><text>${"x".repeat(MAX_SVG_BYTES)}</text></svg>`], "big.svg", { type: "image/svg+xml" });
    assert.deepEqual(await uploadImage(big, { via: "paste" }),
      { error: "The image was not uploaded: An SVG file can be at most 2 MB. Make the file smaller, or save it as a PNG and upload that." });
    // A reason with no period of its own still ends with one.
    const notImage = new File(["hello"], "notes.txt", { type: "text/plain" });
    assert.deepEqual(await uploadImage(notImage, { via: "paste" }),
      { error: "The image was not uploaded: only image uploads are allowed here (png, jpg, gif, webp, svg)." });
    // A good image still comes back as a URL.
    const ok = await uploadImage(new File([new Uint8Array(PNG)], "dot.png", { type: "image/png" }), { via: "paste" });
    assert.ok("url" in ok, JSON.stringify(ok));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("R3 U1: more text formats are plain text, so the Drive viewer shows them", async () => {
  const names = ["fix.diff", "fix.patch", "run.pl", "init.lua", "paper.tex", "README.rst", "subs.vtt", "meet.ics", "card.vcf", "App.scala",
    "Main.hs", "log.jsonl", "log.ndjson", "App.vue", "App.svelte", "post.mdx", "app.properties", "build.gradle", "main.tf", "schema.graphql", "api.proto"];
  for (const name of names) assert.equal(ct.typeForName(name), "text/plain", name);
  const node = await driveFile("fix.patch", "--- a\n+++ b\n<script>alert(1)</script>", "text/x-diff");
  assert.equal(node.contentType, "text/plain");
  const raw = await driveServe(node.id);
  assert.equal(raw.headers.get("content-type"), "text/plain; charset=utf-8");
  assertLockedDown(raw, "fix.patch");
  assert.ok(isAttachment(raw));
});

/* ── R5: a Mac's disk folds names — an asset never replaces another one's bytes ───────────── */

test("R5: an asset whose name differs only in letter case is refused (409) where the disk folds names, and kept apart where it does not", async () => {
  const pid = await project();
  const up = (name: string, body: string, folder = "clash") =>
    assetRoute.POST(post(`/api/projects/${pid}/assets?folder=${folder}&name=${encodeURIComponent(name)}`, body, "image/png"), ctx("id", pid));
  const served = async (id: string) => Buffer.from(await (await assetGet.GET(new Request(`${ORIGIN}/api/assets/${id}`), ctx("id", id))).arrayBuffer()).toString("utf8");
  const first = await up("Logo.png", "first upload");
  assert.equal(first.status, 201);
  const firstAsset = (await first.json()) as { id: string };

  // Measured on the disk the store is on, never assumed from the platform.
  const { stat: statOf, writeFile: write, rm: remove } = await import("node:fs/promises");
  const probe = path.join(dir, "Fold-Probe");
  await write(probe, "x");
  const folds = (await statOf(path.join(dir, "fold-probe")).catch(() => null)) !== null;
  await remove(probe, { force: true });

  const second = await up("logo.png", "second upload");
  if (folds) {
    assert.equal(second.status, 409, "the disk would have stored it over Logo.png");
    assert.match(((await second.json()) as { error: string }).error, /same name as/);
  } else {
    assert.equal(second.status, 201);
    assert.equal(await served(((await second.json()) as { id: string }).id), "second upload");
  }
  assert.equal(await served(firstAsset.id), "first upload", "Logo.png keeps its own bytes either way");

  // A move into a folder whose name differs only in case from an existing one: refused, nothing lost.
  const icon = (await (await up("i.png", "in Icons", "Icons")).json()) as { id: string };
  const other = (await (await up("j.png", "in other", "other")).json()) as { id: string };
  const move = await assetGet.PATCH(new Request(`${ORIGIN}/api/assets/${other.id}`, {
    method: "PATCH", headers: { [PRINCIPAL_HEADER]: writer(), "content-type": "application/json" }, body: JSON.stringify({ folder: "icons" }),
  }), ctx("id", other.id));
  assert.equal(move.status, folds ? 409 : 200);
  assert.equal(await served(other.id), "in other", "the moved (or refused) asset still serves its bytes");
  assert.equal(await served(icon.id), "in Icons");
});
