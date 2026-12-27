import http from "node:http";
import type { AddressInfo } from "node:net";
import { CRC32C } from "@google-cloud/storage";
import { GcsObjectStore } from "../src/lib/store/gcsObjects";

/*
  A small stand-in for Cloud Storage, in this process: storing an object, looking it up, reading it,
  copying it, deleting it and listing. That is all a walk over the files needs (the backup, `listAfter`),
  and a restore.

  >>> WHY, when test/objects.test.ts already runs on fake-gcs-server: that server is a download, so on
  most computers the Cloud Storage half of the suite is skipped, and the live dashboard runs on Cloud
  Storage. The listing cursor is the one part where the services differ: `startOffset` INCLUDES the
  key it names. An adapter that forgets it copies the same thousand files for ever.
  >>> WHAT IT IS NOT: proof that Cloud Storage behaves this way. The listing rules come from Google's
  description of `objects.list`; fake-gcs-server and a real bucket remain the proof.
*/

export interface FakeGcs {
  store: GcsObjectStore;
  /** For a dashboard in another process: STORAGE_EMULATOR_HOST. Its bucket is "phd-test". */
  address: string;
  objects: Map<string, { body: Buffer; updated: string; /** Which version it is. A write counts it up. */ generation?: number }>;
  /** Every request, as `METHOD path?query`, decoded. */
  log: string[];
  /** Asked before a request is carried out; a number is answered as that HTTP error instead. "lost": it is carried out, and the connection breaks before its answer. "silent": nothing ever comes. */
  before: ((request: string) => number | "lost" | "silent" | void) | null;
  close(): Promise<void>;
}

const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
/** The client compares this with its own sum of what it sent, and deletes the object when they differ. */
const crc32c = (b: Buffer): string => { const sum = new CRC32C(); sum.update(b); return sum.toString(); };

export async function startFakeGcs(prefix?: string): Promise<FakeGcs> {
  const objects: FakeGcs["objects"] = new Map();
  const state: { log: string[]; before: FakeGcs["before"] } = { log: [], before: null };
  let versions = 1;
  const save = (name: string, body: Buffer) => objects.set(name, { body, updated: new Date().toISOString(), generation: ++versions });
  const versionOf = (name: string) => String(objects.has(name) ? objects.get(name)!.generation ?? 1 : 0);
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = new URL(req.url ?? "/", "http://gcs");
    const request = `${req.method} ${decodeURIComponent(url.pathname)}?${decodeURIComponent(url.search.slice(1))}`;
    state.log.push(request);
    const json = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    const forced = state.before?.(request);
    if (forced === "silent") return;
    if (forced === "lost") res.end = () => { req.socket.destroy(); return res; };
    else if (forced) return json(forced, { error: { code: forced, message: "made to fail" } });
    const meta = (name: string) => {
      const o = objects.get(name)!;
      return { name, size: String(o.body.length), updated: o.updated, crc32c: crc32c(o.body), generation: versionOf(name), metageneration: "1" };
    };
    if (url.pathname.startsWith("/upload/") && url.searchParams.get("uploadType") === "resumable") {
      // From a stream: the client asks for an address first, then sends the bytes there in one request.
      if (req.method === "POST") { res.writeHead(200, { location: `http://${req.headers.host}${req.url}&upload_id=1` }); res.end(); return; }
      const name = url.searchParams.get("name")!;
      save(name, Buffer.concat(chunks));
      return json(200, meta(name));
    }
    if (url.pathname.startsWith("/upload/")) {
      // multipart/related: the metadata, then the bytes
      const body = Buffer.concat(chunks);
      const boundary = `--${/boundary="?([^"]+)"?/.exec(String(req.headers["content-type"]))![1]}`;
      const second = body.indexOf(boundary, boundary.length);
      const from = body.indexOf("\r\n\r\n", second) + 4;
      const name = url.searchParams.get("name")!, only = url.searchParams.get("ifGenerationMatch");
      if (only !== null && only !== versionOf(name)) return json(412, { error: { code: 412, message: "At least one of the pre-conditions you specified did not hold." } });
      save(name, Buffer.from(body.subarray(from, body.lastIndexOf(`\r\n${boundary}--`))));
      return json(200, meta(name));
    }
    const copy = /^\/storage\/v1\/b\/[^/]+\/o\/([^/]+)\/rewriteTo\/b\/[^/]+\/o\/([^/]+)$/.exec(url.pathname);
    if (copy) {
      const [from, to] = copy.slice(1).map(decodeURIComponent), source = objects.get(from);
      if (!source) return json(404, { error: { code: 404, message: `No such object: ${from}` } });
      save(to, source.body);
      return json(200, { done: true, resource: meta(to) });
    }
    const name = decodeURIComponent(/^\/storage\/v1\/b\/[^/]+\/o\/?(.*)$/.exec(url.pathname)?.[1] ?? "");
    if (!name) {
      const q = (k: string) => url.searchParams.get(k) ?? "";
      const names = [...objects.keys()].sort(bytewise)
        .filter((n) => n.startsWith(q("prefix")) && bytewise(n, q("startOffset")) >= 0 && (!q("pageToken") || bytewise(n, Buffer.from(q("pageToken"), "base64url").toString()) > 0));
      const page = names.slice(0, Math.min(1000, Number(q("maxResults") || 1000)));
      return json(200, { items: page.map(meta), ...(page.length < names.length ? { nextPageToken: Buffer.from(page[page.length - 1]).toString("base64url") } : {}) });
    }
    const found = objects.get(name), wanted = url.searchParams.get("generation");
    if (!found || (wanted !== null && wanted !== versionOf(name))) return json(404, { error: { code: 404, message: `No such object: ${name}` } });
    if (req.method === "DELETE") { objects.delete(name); res.writeHead(204); res.end(); return; }
    if (url.searchParams.get("alt") !== "media") return json(200, meta(name));
    const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ""));
    const body = range ? found.body.subarray(Number(range[1]), range[2] ? Number(range[2]) + 1 : undefined) : found.body;
    res.writeHead(range ? 206 : 200, { "content-type": "application/octet-stream", "content-length": body.length });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // The client reads the address once, when it is made.
  const saved = process.env.STORAGE_EMULATOR_HOST, address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.STORAGE_EMULATOR_HOST = address;
  let store: GcsObjectStore;
  try { store = new GcsObjectStore({ bucket: "phd-test", projectId: "demo-phd", prefix }); }
  finally { if (saved === undefined) delete process.env.STORAGE_EMULATOR_HOST; else process.env.STORAGE_EMULATOR_HOST = saved; }
  return {
    store, address, objects,
    get log() { return state.log; },
    get before() { return state.before; },
    set before(fn) { state.before = fn; },
    async close() { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); },
  };
}
