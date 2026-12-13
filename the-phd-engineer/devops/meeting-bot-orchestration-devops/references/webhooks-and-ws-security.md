# Webhook & realtime WebSocket security

A bot fleet finishes work outside the request/response cycle that started it —
a recording completes minutes or hours after the join call returned. The app
that cares is notified two ways: a **signed HTTP webhook** (recording done,
meeting failed) and, for live consumers, a **realtime WebSocket** carrying
events or transcript chunks while the meeting is still in progress. Both are
untrusted-network boundaries: anyone who can reach your webhook receiver or WS
port can try to impersonate the fleet unless you verify who's actually
speaking. This file covers signing, verifying, replay defense, secret
rotation, and WS auth — with real code.

Contents:
- [What the anchor repos actually ship](#what-the-anchor-repos-actually-ship)
- [HMAC-SHA256 signing (the wire format)](#hmac-sha256-signing-the-wire-format)
- [Capturing the raw body](#capturing-the-raw-body)
- [Timing-safe verification and the RangeError footgun](#timing-safe-verification-and-the-rangeerror-footgun)
- [Replay windows and delivery-id dedup](#replay-windows-and-delivery-id-dedup)
- [Secret rotation without downtime](#secret-rotation-without-downtime)
- [Securing the realtime WebSocket](#securing-the-realtime-websocket)
- [Full verifier and WS upgrade example](#full-verifier-and-ws-upgrade-example)
- [Checklist and pitfalls](#checklist-and-pitfalls)

## What the anchor repos actually ship

Verified against live source (2026-07-18) so the rest of this file doesn't
oversell what's "standard":

- **screenappai/meeting-bot's real signer** (`src/services/notificationService.ts`)
  is exactly this — no more:
  ```ts
  function signPayload(body: string, secret?: string): string | undefined {
    if (!secret) return undefined;
    return crypto.createHmac('sha256', secret).update(body).digest('hex');
  }
  ```
  It HMAC-SHA256s the JSON-stringified payload **only** — no timestamp is
  mixed into the signed content, no timestamp header is sent, and there's no
  delivery id or nonce. The hex digest goes out in `X-Webhook-Signature`
  (`NOTIFY_WEBHOOK_SECRET` / `NOTIFY_WEBHOOK_URL` / `NOTIFY_WEBHOOK_ENABLED`
  are the controlling env vars). Delivery is fire-and-forget over `axios`
  with a 10 s timeout — a failed POST is logged, not retried. **The shipped
  implementation has no built-in replay defense.** Everything from
  [Replay windows](#replay-windows-and-delivery-id-dedup) on is this skill's
  recommended hardening layered on top of that same primitive, not a claim
  about what the base repo does.
- **screenappai/meeting-bot ships no realtime WebSocket.** Its Express app
  (`src/app/index.ts`) exposes exactly `/isbusy`, `/health`, `/metrics`,
  `/debug`, and the `/google` `/microsoft` `/zoom` join routers; `@types/ws`
  is a **devDependency only** — there's no `ws` runtime dependency or
  upgrade handler wired up anywhere in the source tree. If you need a live
  event/transcript channel you're building it yourself; the pattern in
  [Securing the realtime WebSocket](#securing-the-realtime-websocket) is a
  general production pattern for that, not a documented route from this
  anchor repo. Route names below (`/ws/rt`) are illustrative.
- **recallai's realtime WS is real**: `wss://meeting-data.bot.recall.ai/api/v1/transcript`.
  Its docs describe two auth modes — a **workspace secret** that adds a
  cryptographic signature to headers on every request, or a **token as a URL
  query parameter** (`?token=...`). Recall's own docs don't mention IP
  allowlisting; that's an additional layer this file recommends, not
  something to expect from a Recall-style integration out of the box.

## HMAC-SHA256 signing (the wire format)

The base primitive — HMAC-SHA256 over the request body, hex-encoded — is
sound, and it's exactly what screenappai ships. What it's missing is a way to
tell "this is an old, replayed delivery" from "this is fresh," because
nothing about *when* it was signed is part of the signature. Bind the body to
a point in time and give every delivery an id:

```ts
import crypto from 'node:crypto';

interface SignedDelivery {
  signature: string;   // hex HMAC-SHA256, 64 chars
  timestamp: string;   // unix seconds, as a string, part of the signed content
  deliveryId: string;  // uuid; lets a receiver dedupe retried/replayed deliveries
}

function signDelivery(rawBody: string, secret: string): SignedDelivery {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const deliveryId = crypto.randomUUID();
  const signedContent = `${timestamp}.${rawBody}`;      // binds the body to a time
  const signature = crypto.createHmac('sha256', secret).update(signedContent).digest('hex');
  return { signature, timestamp, deliveryId };
}

// sender
const rawBody = JSON.stringify(payload);
const { signature, timestamp, deliveryId } = signDelivery(rawBody, secret);
await axios.post(url, rawBody, {
  headers: {
    'Content-Type': 'application/json',
    'X-Webhook-Signature': signature,
    'X-Webhook-Timestamp': timestamp,
    'X-Webhook-Delivery-Id': deliveryId,
  },
  timeout: 10_000,
});
```

Header-format conventions vary by ecosystem — verify against whichever
sender you're actually integrating rather than assuming one shape:

| Sender | Header(s) | Format |
|---|---|---|
| screenappai/meeting-bot | `X-Webhook-Signature` | bare hex HMAC-SHA256, body only, no timestamp (verified above) |
| Stripe | `Stripe-Signature` | `t=<unix ts>,v1=<hex hmac of "t.body">` — one header, comma-separated fields |
| GitHub | `X-Hub-Signature-256` | `sha256=<hex hmac of body>` — prefixed, no built-in timestamp either |
| This file's hardened pattern | `X-Webhook-Signature` + `X-Webhook-Timestamp` + `X-Webhook-Delivery-Id` | separate headers; pick this shape (or Stripe's single-header packing) for your own receiver |

## Capturing the raw body

The signature is computed over specific bytes. If your receiver runs a JSON
body-parser before verification, `req.body` is a parsed-and-reconstructable
object — re-`JSON.stringify`-ing it can reorder keys or change whitespace,
and the signature will never match even though the payload is semantically
identical. Capture the raw bytes first:

```ts
import express from 'express';

app.post(
  '/webhooks/meetbot',
  express.raw({ type: 'application/json', limit: '2mb' }), // req.body is a Buffer, not parsed JSON
  (req, res) => {
    const rawBody = req.body as Buffer;
    if (!verifyWebhook(rawBody, req.headers, process.env.WEBHOOK_SECRETS!)) {
      return res.status(401).json({ error: 'invalid signature' });
    }
    const payload = JSON.parse(rawBody.toString('utf8'));
    void handleAsync(payload);           // ack fast, do the real work off the request
    res.status(200).json({ received: true });
  }
);
```

If this route lives on an app that also does `app.use(express.json())`
globally (as most Express services do), mount `express.raw()` on this
specific path **before** the global parser reaches it, or exclude the path
from the global parser — Express runs middleware in registration order, and
whichever parser sees the request first wins.

## Timing-safe verification and the RangeError footgun

Comparing signatures with `===` or `Buffer.equals` leaks timing information a
patient attacker can use to guess the correct value byte-by-byte. Node's
`crypto.timingSafeEqual` is the constant-time primitive — but it **throws
`RangeError [ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH]`** if the two buffers
differ in length, so a naive call crashes the request handler on the first
malformed signature it sees (verified: this is documented Node.js behavior,
not an edge case):

```ts
import crypto from 'node:crypto';

function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  // Length-check first. This is safe to short-circuit on: a SHA-256 hex
  // digest is always 64 chars / 32 bytes — fixed and public — so leaking
  // "the length was wrong" leaks nothing about the secret itself.
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
```

Wrap the comparison; don't call `timingSafeEqual` directly inline in a route
handler. An attacker sending a 3-byte "signature" should get a clean `401`,
not a stack trace.

## Replay windows and delivery-id dedup

Two independent defenses, both cheap:

```ts
function verifyWebhook(rawBody: Buffer, headers: Record<string, unknown>, secretsCsv: string): boolean {
  const received  = String(headers['x-webhook-signature']  ?? '');
  const timestamp = String(headers['x-webhook-timestamp'] ?? '');
  if (!received || !timestamp) return false;

  // Reject anything older than ~5 minutes. Stripe's own documented default
  // tolerance across its SDKs is 300s (5 min) — a reasonable industry
  // baseline that also absorbs ordinary clock skew between sender/receiver.
  const skewSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(skewSeconds) || skewSeconds > 300) return false;

  const signedContent = `${timestamp}.${rawBody.toString('utf8')}`;
  // Rotation-friendly: verify against every currently-active secret; only
  // ever SIGN with the newest (see next section).
  return secretsCsv.split(',').some((secret) =>
    timingSafeEqualHex(
      received,
      crypto.createHmac('sha256', secret.trim()).update(signedContent).digest('hex'),
    ));
}
```

The timestamp check stops an attacker from replaying an intercepted delivery
verbatim after the window closes, but a delivery replayed *within* the
window still verifies — dedupe on `deliveryId` to close that gap:

```ts
async function isReplay(redis: Redis, deliveryId: string): Promise<boolean> {
  // NX: only set if absent. EX: self-expiring, so the set doesn't grow
  // forever — it only needs to outlive the timestamp tolerance plus slack.
  const firstSeen = await redis.set(`webhook:seen:${deliveryId}`, '1', 'EX', 600, 'NX');
  return firstSeen === null;        // null => key already existed => replay
}
```

Check the signature first, `isReplay` second — an invalid signature should
never consume a `deliveryId` slot (that would let an attacker cheaply poison
ids before the real delivery arrives).

## Secret rotation without downtime

Because verification already accepts a **CSV of currently-active secrets**
(`WEBHOOK_SECRETS=current,previous` — one more env var, one more 12-factor
knob; see `multicloud-terraform-deploy.md`), rotation is a deploy-order
problem, not a code problem:

1. Generate a new secret. Deploy the **receiver** first with
   `WEBHOOK_SECRETS=new,current` — it now accepts either.
2. Flip the **sender** to sign with the new secret only
   (`NOTIFY_WEBHOOK_SECRET=new` in screenappai's case, or your hardened
   sender's config).
3. Once every in-flight delivery signed with the old secret has cleared the
   replay window (5 minutes per the tolerance above — round up generously
   for clock drift and queued retries), drop `current` from the receiver's
   list and redeploy.

Sign with exactly one secret (the newest), verify against all active ones —
never the reverse. Signing with multiple secrets adds no security and just
multiplies the ways a compromised old secret keeps working.

## Securing the realtime WebSocket

A live event/transcript socket is a different threat shape than a webhook:
it's long-lived, the "request" is a single upgrade handshake, and a browser
`WebSocket` client can't set arbitrary headers — so token placement is a real
tradeoff, not just a style choice.

- **`wss://` only.** Same TLS story as HTTPS; terminate at the same
  load balancer and never expose a plaintext `ws://` off-host.
- **Token in a header when you control both ends** (a server-to-server or
  Node/Go client). Query strings get written to access logs, proxy logs, and
  occasionally browser history — avoid them when you have the choice.
- **Token in the URL only when the client is a browser** that can't attach
  custom headers at handshake time — this is exactly Recall.ai's documented
  fallback (`?token=...`). Mitigate the logging exposure by making the token
  **short-lived and single-purpose**: mint it per job/session with a Redis
  TTL, not one long-lived secret shared fleet-wide. A leaked per-session
  token then exposes one meeting's stream, not the whole fleet's.
- **IP allowlist as a second, independent factor** — not a replacement for
  the token. Check it at the HTTP **upgrade** request, before the WS
  handshake completes, so a rejected peer never gets a socket at all.
- **Trust `X-Forwarded-For` only behind a proxy you control.** Unless you're
  terminating TLS at a trusted LB that overwrites (not appends) XFF, an
  attacker can spoof the header; prefer `req.socket.remoteAddress` unless
  you've verified the proxy chain.

```ts
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import { URL } from 'node:url';

const ALLOWLIST = new Set((process.env.WS_IP_ALLOWLIST ?? '').split(',').filter(Boolean));
const wss = new WebSocketServer({ noServer: true });   // manual upgrade handling
const httpServer = createServer(app);

httpServer.on('upgrade', (req, socket, head) => {
  const { pathname, searchParams } = new URL(req.url ?? '', 'http://internal');
  if (pathname !== '/ws/rt') {                          // illustrative path — not a literal
    socket.destroy();                                   // route shipped by any anchor repo
    return;                                              // (see "What the anchor repos actually ship")
  }

  const ip = (req.headers['x-forwarded-for'] as string ?? req.socket.remoteAddress ?? '')
    .split(',')[0].trim();
  if (ALLOWLIST.size > 0 && !ALLOWLIST.has(ip)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  const token = searchParams.get('token') ?? '';
  if (!isValidSessionToken(token)) {                    // Redis lookup + timing-safe compare
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});
```

Reject at the socket level (`socket.destroy()` after writing a raw HTTP
status line) rather than completing the WS handshake and closing immediately
after — keep the path/IP/token checks on the same shape of response so an
attacker probing for valid tokens can't easily distinguish "wrong token"
from "wrong IP" from response timing.

## Full verifier and WS upgrade example

Putting the pieces together — the parts a receiver actually wires up, in the
order they run: raw-body capture → signature verify → replay-window check →
delivery-id dedupe → handle. [Timing-safe verification](#timing-safe-verification-and-the-rangeerror-footgun),
[Replay windows](#replay-windows-and-delivery-id-dedup), and
[Securing the realtime WebSocket](#securing-the-realtime-websocket) above are
the reusable pieces; this is the glue:

```ts
app.post('/webhooks/meetbot', express.raw({ type: 'application/json', limit: '2mb' }), async (req, res) => {
  const rawBody = req.body as Buffer;
  if (!verifyWebhook(rawBody, req.headers, process.env.WEBHOOK_SECRETS!)) {
    return res.status(401).json({ error: 'invalid signature' });
  }
  const deliveryId = String(req.headers['x-webhook-delivery-id'] ?? '');
  if (!deliveryId || await isReplay(redis, deliveryId)) {
    return res.status(200).json({ received: true, deduped: true }); // 200: don't make the sender retry a replay
  }
  const payload = JSON.parse(rawBody.toString('utf8'));
  void handleAsync(payload).catch((e) => log.error('webhook handler failed', e));
  res.status(200).json({ received: true });
});
```

Return `200` for a deduped delivery, not `409` or `401` — from the sender's
point of view the delivery already succeeded once; a non-2xx here just
triggers a pointless retry loop.

## Checklist and pitfalls

- [ ] Signature computed over the **exact raw bytes** received, captured
      before any JSON body-parser touches the request.
- [ ] Comparison uses `crypto.timingSafeEqual` with a **length check first**
      (it throws, it doesn't return `false`, on mismatched length).
- [ ] Signed content includes a **timestamp**; reject deliveries outside a
      ~5-minute window (adjust for your clock-skew tolerance, not tighter
      than your NTP drift).
- [ ] Delivery id deduped (Redis `SET NX EX`) so a retried-but-valid
      delivery inside the window can't double-process a job.
- [ ] Verification checks **every active secret**; signing uses **only the
      newest** — rotation is a deploy-order change, not a code change.
- [ ] Realtime WS: `wss://` only, token minted per-session (not one shared
      fleet-wide secret), IP allowlist checked at upgrade time before the
      handshake completes.
- [ ] `X-Forwarded-For` trusted only behind a proxy you control; otherwise
      use the raw socket address.
- [ ] Don't assume another team's sender uses this file's exact header
      names — screenappai signs the bare body with no timestamp, Stripe and
      GitHub each use their own header/format; verify per integration
      before you copy a verifier wholesale.
