# Edge Functions (Deno V8 isolates)

Edge Functions run server-side logic globally, close to the user — for third-party
API calls and logic outside SQL's reach.

## V8 isolate mechanics

They use **V8 Isolates** on the **Deno** (TypeScript/JS) runtime, **not** containers.
An isolate is a sandboxed environment sharing the runtime process but with
**segregated memory heaps**, so **cold starts are near-zero** (requests begin in
milliseconds). Deploy via the Supabase CLI → functions compile to compact **ESZip**
bundles replicated across the CDN; a **Global API Gateway** routes each request to
the nearest edge. Because they're distributed, functions are **strictly stateless
and idempotent** — no cross-invocation state.

## Authorization: `verify_jwt` (the key config)

Set per-function in `supabase/config.toml`.

- **User interactions (`verify_jwt = true`):** clients send the session JWT in the
  `Authorization` header. The **gateway validates it against the project signing key
  before spinning up the isolate** (invalid → blocked). Initialize the Supabase
  client with the user's token (`auth: 'user'`) so all DB ops run under the user's
  **RLS** privileges.
  ```ts
  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: req.headers.get("Authorization")! } },
  });
  ```
- **External webhooks (`verify_jwt = false`):** third parties (Stripe, GitHub) don't
  have JWTs — they send **payload signatures**. Disable JWT verification, init with
  `auth: 'none'`, and **you** must: read the **raw request body**, fetch the signing
  secret from Deno env, and **cryptographically verify the provider signature**
  before running any logic. (For Stripe use the async signature verifier and the raw
  body — parsing/JSON before verifying breaks the signature.)

```ts
const sig = req.headers.get("stripe-signature")!;
const body = await req.text();  // RAW body — do not JSON.parse first
const event = await stripe.webhooks.constructEventAsync(body, sig, WEBHOOK_SECRET);
```

## Scheduling

Combine with **pg_cron + pg_net** (see architecture reference) to invoke a function on
a schedule from inside the database — no external scheduler.

## Topic-wise official reference URLs

- Edge Functions — https://supabase.com/docs/guides/functions
- Architecture — https://supabase.com/docs/guides/functions/architecture
- Securing edge functions — https://supabase.com/docs/guides/functions/auth
- Function configuration (`verify_jwt`) — https://supabase.com/docs/guides/functions/function-configuration
- Stripe webhooks example — https://supabase.com/docs/guides/functions/examples/stripe-webhooks
- Scheduling functions — https://supabase.com/docs/guides/functions/schedule-functions
