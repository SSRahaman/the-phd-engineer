import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import http from "node:http";
import { networkInterfaces } from "node:os";
import type { AddressInfo } from "node:net";

/*
  The caller's address behind a proxy on the same machine (src/lib/auth/clientAddress.ts; the design
  is docs/designs/macmini.md §3). Each numbered rule in that file has a test here, and the last two
  tests drive a real http.Server with the production body guard loaded, because only the guard knows
  a request's TCP peer.
*/

const { CLIENT_IP_HEADERS, pickClientIp, isLoopback, clientIpHeaderSetting, connectionPeer, clientAddress } =
  await import("../src/lib/auth/clientAddress");

const h = (o: Record<string, string>) => new Headers(o);
const CF = { "cf-connecting-ip": "203.0.113.50", "x-forwarded-for": "198.51.100.7, 203.0.113.50", "x-real-ip": "6.6.6.6" };

async function withEnv<T>(env: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const old: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}

test("rule 5: with no setting, the right-most X-Forwarded-For entry, exactly as before", () => {
  assert.deepEqual(pickClientIp(h(CF), "127.0.0.1", null), { ip: "203.0.113.50", via: "forwarded-for" });
  assert.deepEqual(pickClientIp(h({ "x-forwarded-for": " 1.1.1.1 , , 9.9.9.9 " }), null, null), { ip: "9.9.9.9", via: "forwarded-for" });
  assert.deepEqual(pickClientIp(h({}), "127.0.0.1", null), { ip: null, via: "none" });
});

test("rule 1: only a header on the list is ever believed; x-forwarded-for and free names are refused", async () => {
  assert.deepEqual([...CLIENT_IP_HEADERS].sort(), ["cf-connecting-ip", "true-client-ip", "x-real-ip"]);
  assert.equal(CLIENT_IP_HEADERS.has("x-forwarded-for"), false);
  await withEnv({ PHD_CLIENT_IP_HEADER: " CF-Connecting-IP " }, () => assert.deepEqual(clientIpHeaderSetting(), { header: "cf-connecting-ip", invalid: null }));
  await withEnv({ PHD_CLIENT_IP_HEADER: "x-forwarded-for" }, () => assert.deepEqual(clientIpHeaderSetting(), { header: null, invalid: "x-forwarded-for" }));
  await withEnv({ PHD_CLIENT_IP_HEADER: "x-my-ip" }, () => assert.deepEqual(clientIpHeaderSetting(), { header: null, invalid: "x-my-ip" }));
  await withEnv({ PHD_CLIENT_IP_HEADER: undefined }, () => assert.deepEqual(clientIpHeaderSetting(), { header: null, invalid: null }));
  // pickClientIp itself refuses a name off the list even if a caller passes one
  assert.equal(pickClientIp(h({ "x-my-ip": "6.6.6.6", "x-forwarded-for": "1.2.3.4" }), "127.0.0.1", "x-my-ip").ip, "1.2.3.4");
});

test("rule 2: the header is believed only from a loopback peer, and never when the peer is unknown", () => {
  assert.deepEqual(pickClientIp(h(CF), "127.0.0.1", "cf-connecting-ip"), { ip: "203.0.113.50", via: "header" });
  assert.deepEqual(pickClientIp(h(CF), "::ffff:127.0.0.1", "x-real-ip"), { ip: "6.6.6.6", via: "header" });
  assert.deepEqual(pickClientIp(h(CF), "::1", "cf-connecting-ip"), { ip: "203.0.113.50", via: "header" });
  // a stranger on the network forging the header: ignored, the old rule answers
  assert.deepEqual(pickClientIp(h({ "cf-connecting-ip": "6.6.6.6", "x-forwarded-for": "192.0.2.9" }), "192.0.2.9", "cf-connecting-ip"), { ip: "192.0.2.9", via: "forwarded-for" });
  // no guard loaded (next dev, tests): ignored
  assert.equal(pickClientIp(h(CF), null, "cf-connecting-ip").via, "forwarded-for");
  for (const yes of ["127.0.0.1", "127.8.9.10", "::1", "[::1]", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1"]) assert.equal(isLoopback(yes), true, yes);
  for (const no of [null, "", "128.0.0.1", "10.0.0.1", "::2", "::ffff:10.0.0.1", "localhost", "127.0.0.1.evil"]) assert.equal(isLoopback(no), false, String(no));
});

test("rule 3: the header must hold exactly one address", () => {
  for (const bad of ["", "unknown", "1.2.3.4, 5.6.7.8", "1.2.3.4:80", "999.1.1.1", "<script>"]) {
    const r = pickClientIp(h({ "x-real-ip": bad, "x-forwarded-for": "198.51.100.1" }), "127.0.0.1", "x-real-ip");
    assert.deepEqual(r, { ip: "198.51.100.1", via: "forwarded-for" }, bad);
  }
  assert.equal(pickClientIp(h({ "x-real-ip": "[2001:db8::1]" }), "127.0.0.1", "x-real-ip").ip, "[2001:db8::1]");
  assert.equal(pickClientIp(h({ "x-real-ip": "2001:db8::1" }), "127.0.0.1", "x-real-ip").ip, "2001:db8::1");
});

test("rule 4, measured case E7: behind cloudflared → Caddy two visitors are told apart; without the setting they are one", () => {
  const visitor = (ip: string) => h({ "cf-connecting-ip": ip, "x-forwarded-for": "127.0.0.1" });
  assert.equal(pickClientIp(visitor("203.0.113.50"), "127.0.0.1", null).ip, pickClientIp(visitor("203.0.113.99"), "127.0.0.1", null).ip);
  assert.notEqual(pickClientIp(visitor("203.0.113.50"), "127.0.0.1", "cf-connecting-ip").ip, pickClientIp(visitor("203.0.113.99"), "127.0.0.1", "cf-connecting-ip").ip);
});

test("without the guard no peer is known, and clientAddress falls back to the old rule", async () => {
  assert.equal(connectionPeer(), null);
  await withEnv({ PHD_CLIENT_IP_HEADER: "cf-connecting-ip" }, () => {
    assert.deepEqual(clientAddress({ headers: h(CF) }), { ip: "203.0.113.50", via: "forwarded-for", peer: null });
  });
});

// ── with the production guard loaded: the peer is the real socket's, per request ───────────────
const require = createRequire(import.meta.url);
require("../server/bodyGuard.cjs");

async function serve(host: string, onRequest: () => Promise<unknown>): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(async (_req, res) => {
    await new Promise((r) => setTimeout(r, 5)); // across an await, as in a route handler
    const out = await onRequest();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(out));
  });
  await new Promise<void>((r) => server.listen(0, host, r));
  return { port: (server.address() as AddressInfo).port, close: () => new Promise((r) => server.close(() => r())) };
}

function get(port: number, host: string, headers: Record<string, string>, localAddress?: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: "/", headers, localAddress, agent: false }, (res) => {
      let body = ""; res.setEncoding("utf8"); res.on("data", (c) => (body += c)); res.on("end", () => resolve(JSON.parse(body)));
    });
    req.on("error", reject); req.end();
  });
}

test("with the guard: a loopback peer is seen, the named header is believed, and nothing is known outside a request", async () => {
  await withEnv({ PHD_CLIENT_IP_HEADER: "cf-connecting-ip" }, async () => {
    const s = await serve("127.0.0.1", async () => clientAddress({ headers: h({ "cf-connecting-ip": "203.0.113.50", "x-forwarded-for": "127.0.0.1" }) }));
    try {
      const r = await get(s.port, "127.0.0.1", {});
      assert.equal(r.ip, "203.0.113.50");
      assert.equal(r.via, "header");
      assert.equal(r.peer, "127.0.0.1");
      assert.equal(connectionPeer(), null, "outside any request the guard answers nothing");
    } finally { await s.close(); }
  });
});

const lanAddress = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;

test("with the guard: a peer on the network forging the header is not believed", { skip: lanAddress ? false : "this machine has no non-loopback IPv4 address" }, async () => {
  await withEnv({ PHD_CLIENT_IP_HEADER: "cf-connecting-ip" }, async () => {
    const s = await serve("0.0.0.0", async () => clientAddress({ headers: h({ "cf-connecting-ip": "6.6.6.6", "x-forwarded-for": lanAddress! }) }));
    try {
      const r = await get(s.port, lanAddress!, {}, lanAddress);
      assert.equal(r.peer, lanAddress);
      assert.equal(r.ip, lanAddress);
      assert.equal(r.via, "forwarded-for");
    } finally { await s.close(); }
  });
});

// ── the self-check line (Settings → Cloud, and the Mac's `phdctl check`) ───────────────────────
test("self-check: a refused name fails, a proxied request seen as this machine warns, a visitor's address is ok", async () => {
  const { clientIpCheck } = await import("../src/lib/cloudStatus");
  const req = (o: Record<string, string>) => new Request("http://127.0.0.1/api/cloud/status", { headers: o });
  await withEnv({ PHD_CLIENT_IP_HEADER: "x-forwarded-for" }, () => {
    const c = clientIpCheck(req({}));
    assert.equal(c.state, "fail"); assert.match(c.fix!, /cf-connecting-ip/);
  });
  await withEnv({ PHD_CLIENT_IP_HEADER: undefined }, () => {
    const viaTunnelAndCaddy = clientIpCheck(req({ "cf-ray": "8e1-LHR", "x-forwarded-for": "127.0.0.1" }));
    assert.equal(viaTunnelAndCaddy.state, "warn"); assert.match(viaTunnelAndCaddy.detail, /lock everyone out together/);
    const tailscale = clientIpCheck(req({ "x-forwarded-host": "mini.tail1234.ts.net", "x-forwarded-for": "100.101.102.103" }));
    assert.equal(tailscale.state, "ok"); assert.match(tailscale.detail, /100\.101\.102\.103/);
    // >>> WHY both headers: Next adds them to a request that has neither (next/dist/server/base-server.js), so this is how
    // `phdctl check` arrives. Without them this test passed while every healthy Mac was warned (#card1918).
    for (const here of ["127.0.0.1:4319", "localhost:3000", "[::1]:4319", "phd.localhost:3000"]) {
      const direct = { host: here, "x-forwarded-host": here, "x-forwarded-for": "127.0.0.1" };
      assert.equal(clientIpCheck(req(direct)).state, "ok", `a check run on the machine itself, with no proxy, is fine (${here})`);
      assert.equal(clientIpCheck(req({ ...direct, referer: `http://${here}/settings?tab=cloud` })).state, "ok", `and so is its own page (${here})`);
      // nginx passes its own name on unless it is told otherwise. The page that asked still names the address people use.
      assert.equal(clientIpCheck(req({ ...direct, referer: "https://phd.example.com/settings?tab=cloud" })).state, "warn", here);
    }
  });
  await withEnv({ PHD_CLIENT_IP_HEADER: "cf-connecting-ip" }, () => {
    // the guard is loaded in this file, but this call is outside any request: no peer is known
    const c = clientIpCheck(req({ "cf-connecting-ip": "203.0.113.50" }));
    assert.equal(c.state, "warn"); assert.match(c.fix!, /bodyGuard/);
  });
});
