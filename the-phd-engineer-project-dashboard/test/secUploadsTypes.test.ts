import { test } from "node:test";
import assert from "node:assert/strict";
import { attachmentDisposition, fileHeaders, isSvg, mediaType, servedType, typeForName } from "../src/lib/contentType";
import { sanitizeSvg } from "../src/lib/sanitize";

/*
  The one table that decides a stored file's type, and the headers its bytes are served with.
  >>> WHY: see lib/contentType.ts — a type taken from the request, or compared as an exact string,
  let a write-scope caller store a page that ran on the dashboard's origin.
*/

test("a stored type comes from the name's extension only", () => {
  assert.equal(typeForName("photo.PNG"), "image/png");
  assert.equal(typeForName("a.b.jpeg"), "image/jpeg");
  assert.equal(typeForName("logo.svg"), "image/svg+xml");
  assert.equal(typeForName("spec.pdf"), "application/pdf");
  assert.equal(typeForName("notes.md"), "text/markdown");
  for (const name of ["report", "x.xhtml", "x.xsl", "x.svgz", "x.", "favicon", "x.svg ", "x.wasm"]) {
    assert.equal(typeForName(name), "application/octet-stream", name);
  }
  // Round two: code and markup files are plain TEXT (so the Drive viewer shows them), never their own
  // active type — servedType below sends text/plain as an attachment, so nothing renders or runs.
  for (const name of ["page.html", "page.htm", "x.js", "x.mjs", "x.xml"]) assert.equal(typeForName(name), "text/plain", name);
});

test("parameters are stripped and case ignored before any comparison", () => {
  assert.equal(mediaType("Image/SVG+XML ; charset=utf-8"), "image/svg+xml");
  assert.equal(mediaType(null), "");
  for (const t of ["image/svg+xml", "image/svg+xml; charset=utf-8", "IMAGE/SVG+XML", " image/svg+xml;"]) assert.ok(isSvg(t), t);
  assert.ok(!isSvg("image/svg"));
  assert.ok(!isSvg("text/html; image/svg+xml"));
});

test("a stored type is re-checked when served: only the list is echoed, text is flattened", () => {
  assert.equal(servedType("text/html"), "application/octet-stream");
  assert.equal(servedType("text/html; charset=utf-8"), "application/octet-stream");
  assert.equal(servedType("application/xhtml+xml"), "application/octet-stream");
  assert.equal(servedType("text/xml"), "application/octet-stream");
  assert.equal(servedType(undefined), "application/octet-stream");
  assert.equal(servedType("image/svg+xml; charset=utf-8"), "image/svg+xml");
  assert.equal(servedType("IMAGE/PNG"), "image/png");
  for (const t of ["text/plain", "text/markdown", "application/json", "text/csv"]) assert.equal(servedType(t), "text/plain; charset=utf-8", t);
});

test("headers: nosniff + sandbox CSP always; inline only for raster images", () => {
  const inline = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/x-icon", "image/avif", "image/bmp"];
  // A PDF is an attachment since round two: the sandbox disables the browser's PDF viewer, so inline it showed blank.
  const attached = ["image/svg+xml", "application/pdf", "text/markdown", "text/plain", "application/json", "text/html", "application/octet-stream"];
  for (const t of [...inline, ...attached]) {
    const h = fileHeaders(t, { name: "f", cache: "private, max-age=1" });
    assert.equal(h["x-content-type-options"], "nosniff", t);
    assert.match(h["content-security-policy"], /^default-src 'none';.*\bsandbox$/, t);
    assert.equal(h["cache-control"], "private, max-age=1");
    assert.equal("content-disposition" in h, attached.includes(t), `${t} disposition`);
  }
  assert.match(fileHeaders("image/png", { name: "a.png", cache: "x", download: true })["content-disposition"], /^attachment; filename="a\.png"/);
});

test("the download name is always a valid header value", () => {
  assert.equal(attachmentDisposition("a.txt"), `attachment; filename="a.txt"; filename*=UTF-8''a.txt`);
  assert.equal(attachmentDisposition('x"y\\z.txt'), `attachment; filename="x_y_z.txt"; filename*=UTF-8''x%22y%5Cz.txt`);
  assert.equal(attachmentDisposition("it's (1)*.txt"), `attachment; filename="it's (1)*.txt"; filename*=UTF-8''it%27s%20%281%29%2A.txt`);
  assert.equal(attachmentDisposition("bad\uD800.txt"), `attachment; filename="bad_.txt"`, "a lone surrogate keeps the ASCII form only");
  assert.equal(attachmentDisposition("\r\n"), `attachment; filename="__"; filename*=UTF-8''%0D%0A`);
  for (const name of ["日本語.pdf", "a\r\nSet-Cookie: x=1", "\u{1F600}"]) assert.doesNotThrow(() => new Headers({ "content-disposition": attachmentDisposition(name) }), name);
});

test("sanitizeSvg also removes namespace-prefixed active elements", () => {
  const out = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script><svg:foreignObject><p/></svg:foreignObject><rect/></svg>');
  assert.doesNotMatch(out, /script|alert|foreignObject/i);
  assert.match(out, /<rect\/>/);
  assert.equal(sanitizeSvg('<svg><use href="#a"></use><script >x</script ></svg>'), "<svg></svg>", "no stray closing tag left to break the XML");
});
