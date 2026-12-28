import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Stored files are never served as something that can run on the dashboard's origin.

  >>> WHY: a write-scope caller (a member, an API key, an MCP client) uploaded `text/html` to the
  Drive or to a project's assets with no known extension. The request's Content-Type was stored and
  echoed back without nosniff, a CSP or an attachment disposition, so one click on the link by the
  owner ran the caller's script with the owner's session (it could mint an admin token). A type such
  as `image/svg+xml; charset=utf-8` also skipped the SVG sanitiser and the sandbox, which compared the
  exact string. These tests drive the real route handlers.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-sec-uploads-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-uploads";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, getObjectStore, resetStores } = await import("../src/lib/store");
const driveUpload = await import("../src/app/api/drive/upload/route");
const driveRaw = await import("../src/app/api/drive/[id]/raw/route");
const assetUpload = await import("../src/app/api/projects/[id]/assets/route");
const assetGet = await import("../src/app/api/assets/[id]/route");
const uploads = await import("../src/app/api/uploads/route");
const uploadGet = await import("../src/app/api/uploads/[key]/route");
const gcpIcon = await import("../src/app/api/gcp-icons/[code]/route");
const gcpOverrides = await import("../src/app/api/gcp-icons/overrides/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const ORIGIN = "https://phd.example.com";
/** A member's write-scope API key — the attacker in the finding. Signed fresh: a principal header lives a minute. */
const writer = () => signPrincipal({ kind: "token", userId: "u_member", name: "ci key", email: null, role: "member", scopes: ["read", "write"], tokenId: "tok_ci", deviceId: null });
const post = (url: string, body: string | Buffer, contentType: string) =>
  new Request(ORIGIN + url, { method: "POST", headers: { [PRINCIPAL_HEADER]: writer(), "content-type": contentType }, body: typeof body === "string" ? body : new Uint8Array(body) });
const get = (url: string) => new Request(ORIGIN + url);
const ctx = <K extends string>(key: K, value: string) => ({ params: Promise.resolve({ [key]: value } as Record<K, string>) });

const HTML = `<script>fetch('/api/access/tokens',{method:'POST',headers:{'content-type':'application/json'},body:'{"name":"x","scope":"admin"}'})</script>`;
const EVIL_SVG = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script><rect onload="alert(1)" width="1" height="1"/></svg>`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** Every stored-bytes response must carry these, whatever the file is. */
function assertLockedDown(res: Response, what: string): void {
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${what}: nosniff`);
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /(^|;)\s*default-src 'none'\s*(;|$)/, `${what}: CSP default-src 'none' (got ${JSON.stringify(csp)})`);
  assert.match(csp, /(^|;)\s*sandbox\s*(;|$)/, `${what}: CSP sandbox (got ${JSON.stringify(csp)})`);
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  assert.ok(!/html|script/.test(type) && (type === "image/svg+xml" || !/xml/.test(type)), `${what}: never served as markup or script (got ${type})`);
}
const isAttachment = (res: Response) => /^attachment\b/i.test(res.headers.get("content-disposition") ?? "");

async function driveFile(name: string, body: string | Buffer, contentType: string): Promise<{ id: string; contentType: string }> {
  const res = await driveUpload.POST(post(`/api/drive/upload?name=${encodeURIComponent(name)}`, body, contentType));
  assert.equal(res.status, 201, `upload ${name}`);
  return (await res.json()) as { id: string; contentType: string };
}
const driveServe = (id: string, query = "") => driveRaw.GET(get(`/api/drive/${id}/raw${query}`), ctx("id", id));

let projectId = "";
async function project(): Promise<string> {
  if (!projectId) projectId = (await (await getStore()).createProject({ name: "Sec", slug: "sec-uploads" })).id;
  return projectId;
}
async function assetFile(name: string, body: string | Buffer, contentType: string): Promise<{ id: string; contentType: string }> {
  const pid = await project();
  const res = await assetUpload.POST(post(`/api/projects/${pid}/assets?name=${encodeURIComponent(name)}`, body, contentType), ctx("id", pid));
  assert.equal(res.status, 201, `asset upload ${name}`);
  return (await res.json()) as { id: string; contentType: string };
}
const assetServe = (id: string) => assetGet.GET(get(`/api/assets/${id}`), ctx("id", id));

/* ── Drive ──────────────────────────────────────────────────────────────────────────────── */

test("drive: text/html with no extension is stored and served as an inert download", async () => {
  const node = await driveFile("report", HTML, "text/html");
  assert.equal(node.contentType, "application/octet-stream", "the request's Content-Type is never stored");
  const res = await driveServe(node.id);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assertLockedDown(res, "drive html");
  assert.ok(isAttachment(res), "not a raster image or a PDF → attachment");
});

test("drive: an .html file does not take the caller's type: it is plain text that downloads", async () => {
  // Round two stores .html as text/plain so the Drive viewer shows its source; it was octet-stream.
  const node = await driveFile("page.html", HTML, "text/html; charset=utf-8");
  assert.equal(node.contentType, "text/plain");
  const res = await driveServe(node.id);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assertLockedDown(res, "drive .html");
  assert.ok(isAttachment(res));
});

test("drive: an SVG header on a name with no type is an inert download; an .svg name is always scrubbed", async () => {
  // Round two scrubs only what is STORED as SVG (decided by the name). A header that merely claims SVG
  // on a typeless name is stored as an octet-stream download — nothing renders it, so nothing to scrub.
  for (const [name, type] of [["logo", "image/svg+xml; charset=utf-8"], ["logo2", "Image/SVG+XML"]] as const) {
    const node = await driveFile(name, EVIL_SVG, type);
    assert.equal(node.contentType, "application/octet-stream", `${name}: the header never picks the type`);
    const res = await driveServe(node.id);
    assert.equal(res.headers.get("content-type"), "application/octet-stream");
    assertLockedDown(res, `drive ${name}`);
    assert.ok(isAttachment(res), `${name}: downloads`);
  }
  const node = await driveFile("logo3.svg", EVIL_SVG, "text/plain");
  const res = await driveServe(node.id);
  assert.equal(res.headers.get("content-type"), "image/svg+xml");
  assert.doesNotMatch(await res.text(), /<script|onload=/i, "logo3.svg (text/plain): the sanitiser ran");
  assertLockedDown(res, "drive svg logo3.svg");
  assert.ok(isAttachment(res), "an SVG opened directly downloads");
});

test("drive: images still display inline; PDFs and text download", async () => {
  const png = await driveFile("photo.png", PNG, "text/html");
  assert.equal(png.contentType, "image/png", "the name decides, not the header");
  const p = await driveServe(png.id);
  assert.equal(p.headers.get("content-type"), "image/png");
  assertLockedDown(p, "drive png");
  assert.equal(p.headers.get("content-disposition"), null, "a raster image is shown inline (Drive thumbnails, previews)");
  assert.ok(Buffer.from(await p.arrayBuffer()).equals(PNG), "bytes are untouched");

  const pdf = await driveFile("spec.pdf", "%PDF-1.4\n%%EOF", "application/pdf");
  const d = await driveServe(pdf.id);
  assert.equal(d.headers.get("content-type"), "application/pdf");
  assertLockedDown(d, "drive pdf");
  // Round two: the sandbox CSP disables the browser's PDF viewer, so an inline PDF showed blank.
  assert.ok(isAttachment(d), "a PDF downloads and opens in the person's own viewer");

  const md = await driveFile("notes.md", "# hi <script>x</script>", "text/html");
  assert.equal(md.contentType, "text/markdown", "kept for the Drive's markdown viewer");
  const m = await driveServe(md.id);
  assert.equal(m.headers.get("content-type"), "text/plain; charset=utf-8");
  assertLockedDown(m, "drive md");
  assert.ok(isAttachment(m));

  const dl = await driveServe(png.id, "?download=1");
  assert.match(dl.headers.get("content-disposition") ?? "", /^attachment; filename="photo\.png"/, "?download=1 still names the file");
});

test("drive: a file stored BEFORE the fix with a bad type is served safely (decided at read time)", async () => {
  const store = await getStore();
  const objects = getObjectStore();
  const cases: Array<[name: string, stored: string, body: string, served: string, attachment: boolean]> = [
    ["legacy-report", "text/html", HTML, "application/octet-stream", true],
    ["legacy-xhtml", "application/xhtml+xml", HTML, "application/octet-stream", true],
    ["legacy-logo", "image/svg+xml; charset=utf-8", EVIL_SVG, "image/svg+xml", true],
    ["legacy-photo", "IMAGE/PNG", "png bytes", "image/png", false],
    ["legacy-js", "text/javascript", "alert(1)", "application/octet-stream", true],
  ];
  for (const [name, stored, body, served, attachment] of cases) {
    const node = await store.upsertDriveFile({ key: `drive/${name}`, parentId: null, name, contentType: stored, size: body.length, addedBy: "you" });
    await objects.put(node.objectKey!, body, stored);
    const res = await driveServe(node.id);
    assert.equal(res.headers.get("content-type"), served, `${stored} → ${served}`);
    assertLockedDown(res, `legacy ${stored}`);
    assert.equal(isAttachment(res), attachment, `${stored}: attachment=${attachment}`);
  }
});

test("drive: a renamed file with any name still downloads (no header crash)", async () => {
  const store = await getStore();
  const node = await driveFile("plain.txt", "hello", "text/plain");
  await store.updateDriveNode(node.id, { name: 'Résumé "final"\u{1F600}.txt' });
  const res = await driveServe(node.id, "?download=1");
  assert.equal(res.status, 200);
  const cd = res.headers.get("content-disposition") ?? "";
  assert.match(cd, /^attachment; filename="R_sum_ _final__\.txt"; filename\*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22%F0%9F%98%80\.txt$/);
});

/* ── Project assets ─────────────────────────────────────────────────────────────────────── */

test("assets: text/html is never stored or served as a page", async () => {
  const a = await assetFile("page", HTML, "text/html");
  assert.equal(a.contentType, "application/octet-stream");
  const res = await assetServe(a.id);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assertLockedDown(res, "asset html");
  assert.ok(isAttachment(res));
});

test("assets: an SVG header on a typeless name is an inert download; an .svg logo is scrubbed and sandboxed but still an image", async () => {
  const a = await assetFile("icon", EVIL_SVG, "image/svg+xml;charset=utf-8");
  assert.equal(a.contentType, "application/octet-stream", "stored by its name, not the header (round two: no scrub needed)");
  const r = await assetServe(a.id);
  assert.equal(r.headers.get("content-type"), "application/octet-stream");
  assertLockedDown(r, "asset svg (no extension)");
  assert.ok(isAttachment(r));

  const logo = await assetFile("logo.svg", EVIL_SVG, "image/svg+xml");
  assert.equal(logo.contentType, "image/svg+xml", "still an image to the Assets tab (logo, icons)");
  const l = await assetServe(logo.id);
  assert.equal(l.headers.get("content-type"), "image/svg+xml", "an <img> needs the SVG type to draw it");
  assert.doesNotMatch(await l.text(), /<script|onload=/i);
  assertLockedDown(l, "asset .svg");
  assert.ok(isAttachment(l), "opened directly, an SVG downloads; <img> ignores the disposition");
});

test("assets: a PNG logo is served inline; a legacy text/html asset is served inert", async () => {
  const png = await assetFile("logo.png", PNG, "application/octet-stream");
  const p = await assetServe(png.id);
  assert.equal(p.headers.get("content-type"), "image/png");
  assertLockedDown(p, "asset png");
  assert.equal(p.headers.get("content-disposition"), null);

  const pid = await project();
  const key = `assets/${pid}/assets/old-page`;
  await getObjectStore().put(key, HTML, "text/html");
  const old = await (await getStore()).upsertAsset({ projectId: pid, folder: "assets", name: "old-page", key, contentType: "text/html", size: HTML.length, appRef: null });
  const o = await assetServe(old.id);
  assert.equal(o.headers.get("content-type"), "application/octet-stream");
  assertLockedDown(o, "legacy asset html");
  assert.ok(isAttachment(o));
});

/* ── Pasted / dropped images (attachments) ──────────────────────────────────────────────── */

test("uploads: html is refused; a pasted PNG displays inline; any SVG spelling is scrubbed and sandboxed", async () => {
  const refused = await uploads.POST(post("/api/uploads?name=x", HTML, "text/html"));
  assert.equal(refused.status, 400);

  const pngRes = await uploads.POST(post("/api/uploads?name=", PNG, "image/png"));
  assert.equal(pngRes.status, 201);
  const png = (await pngRes.json()) as { id: string; url: string };
  const p = await uploadGet.GET(get(png.url), ctx("key", png.id));
  assert.equal(p.headers.get("content-type"), "image/png");
  assertLockedDown(p, "pasted png");
  assert.equal(p.headers.get("content-disposition"), null, "an image pasted into an editor still shows");

  const svgRes = await uploads.POST(post("/api/uploads?name=", EVIL_SVG, "IMAGE/SVG+XML; charset=utf-8"));
  assert.equal(svgRes.status, 201);
  const svg = (await svgRes.json()) as { id: string; url: string };
  assert.match(svg.id, /\.svg$/);
  const s = await uploadGet.GET(get(svg.url), ctx("key", svg.id));
  assert.equal(s.headers.get("content-type"), "image/svg+xml");
  assert.doesNotMatch(await s.text(), /<script|onload=/i);
  assertLockedDown(s, "pasted svg");
  assert.ok(isAttachment(s));
});

/* ── Google Cloud icon overrides ────────────────────────────────────────────────────────── */

test("gcp icons: shipped and replaced artwork are both served locked down", async () => {
  const code = "gcp:cloud_run";
  // The page encodes the code in the address, and Next hands the route the decoded one (#card1720).
  const shipped = await gcpIcon.GET(get(`/api/gcp-icons/${encodeURIComponent(code)}`), ctx("code", code));
  assert.equal(shipped.status, 200);
  assert.equal(shipped.headers.get("content-type"), "image/svg+xml");
  assertLockedDown(shipped, "gcp icon");

  const put = await gcpOverrides.POST(post(`/api/gcp-icons/overrides?code=${encodeURIComponent(code)}`, EVIL_SVG, "text/html"));
  assert.equal(put.status, 201);
  const custom = await gcpIcon.GET(get(`/api/gcp-icons/${encodeURIComponent(code)}`), ctx("code", code));
  assert.doesNotMatch(await custom.text(), /<script|onload=/i);
  assertLockedDown(custom, "gcp override");
  assert.ok(isAttachment(custom));
});
