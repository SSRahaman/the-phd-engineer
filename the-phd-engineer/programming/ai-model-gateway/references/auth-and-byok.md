# Authentication & BYOK

Two questions decide the whole auth design: **who is allowed to use a model**,
and **where does the API key live**. Get these right and the gateway is safe;
get them wrong and you leak a key or bill.

**Table of contents**
- [The two paradigms](#the-two-paradigms)
- [Subscription (JWT / RBAC tiers)](#subscription--jwt--rbac-tiers)
- [BYOK: the three key-storage strategies](#byok-the-three-key-storage-strategies)
- [The security checklist](#the-security-checklist-non-negotiable)
- [How kflow does it](#how-kflow-does-it)

---

## The two paradigms

| | **Subscription** | **BYOK (Bring Your Own Key)** |
|---|---|---|
| Who pays the LLM bill | You (the app operator) | The user |
| Key location | One backend key (your vault) | Each user's own key |
| Access control | Your JWT + RBAC tiers | The user's own quota/limits |
| Best for | SaaS with plans; you meter usage | Local-first / self-hosted apps; power users; privacy |
| Risk | Runaway cost if access isn't gated | Storing someone else's secret safely |

Many apps offer **both**: subscription for convenience, BYOK for users who'd
rather use (and pay for) their own key. kflow does exactly this — a provider can
declare `authModes: ["api_key", "subscription"]`.

A third, local-only variant: **subscription via a signed-in CLI** (the `claude`
/ `gemini` CLIs on the host, authenticated to the user's own Pro/Max plan). No
key is stored at all — you shell out to the CLI. Only works where that CLI runs
(the server host), but it's the cleanest "no secret to manage" option.

---

## Subscription / JWT / RBAC tiers

The pattern: the user authenticates to *your* app (session or JWT); your
server checks their **role/tier** before calling the LLM with *your* backend
key. The model list they can pick from is a function of their tier.

- **Gate on the server, always.** The client picker is convenience; the actual
  completion call must re-check permission server-side (a hidden `<option>` is
  not access control).
- **Tier → model allow-list.** e.g. free → small/cheap models; pro → flagship +
  reasoning; enterprise → everything + higher rate limits. Store the mapping
  server-side; return only the allowed subset to each user's picker.
- **Meter and cap.** With one shared key, a single abusive user can run up the
  bill. Track tokens per user; enforce per-tier quotas; fail closed.
- **JWT specifics:** keep tier/entitlements as claims, but re-validate against
  the source of truth on sensitive calls (a stale JWT shouldn't grant a tier the
  user no longer pays for). Short expiry + refresh.

---

## BYOK: the three key-storage strategies

When the user brings their own key, you must store/handle it. Three strategies,
increasing operator responsibility:

### 1. Local / on-device (no server ever sees the key)
The key lives only on the user's machine (localStorage, OS keychain, a local
config file) and the model calls go **directly** from the client (or a
local-only backend) to the provider.
- **Best for:** local-first, single-user, self-hosted apps. Maximum privacy —
  the operator never holds the secret.
- **Trade-off:** can't do server-side orchestration/caching of the key; exposed
  to XSS if in `localStorage` and calls are from the browser.

### 2. Client-side encrypted (zero-knowledge)
The key is encrypted in the browser with a key derived from the user's password/
passphrase before it's sent to the server; the server stores only ciphertext and
**cannot decrypt** it. Decryption happens client-side when needed.
- **Best for:** multi-device SaaS that wants sync without being able to read
  user keys.
- **Trade-off:** complex; lose the passphrase → lose the key; the plaintext
  still exists in the browser at call time.

### 3. Server-side vault (encrypted at rest)
The server encrypts the key with a **server-held** master key (AES-256-GCM,
envelope encryption, or a KMS/secrets manager) and decrypts it only in memory to
make the provider call.
- **Best for:** managed SaaS where the server must call providers on the user's
  behalf (background jobs, orchestration).
- **Trade-off:** the operator *can* technically decrypt — so the master key
  must be strongly protected (KMS/HSM, never in the repo, rotated), and you owe
  users a clear trust statement.
- **This is what kflow uses** — a local-first app whose server makes the calls,
  so the key is AES-256-GCM encrypted at rest with a secret that lives only in
  `kflow.config.json` (chmod 600, gitignored).

**Choosing:** local-first/offline → **(1)**. Sync without trust → **(2)**.
Server must call on the user's behalf → **(3)**.

---

## The security checklist (non-negotiable)

Independent of strategy, every BYOK/gateway implementation MUST:

- **Never log, echo, or print the key** — not in server logs, not in error
  messages, not in analytics, not in a stack trace. Redact before logging
  request details.
- **Never return the key to the browser.** Cross the boundary with a **has-key
  flag** only (`{ hasKey: true }`), never the value — even masked. (kflow's
  `AIProviderPublic` carries `hasKey`, never the key.)
- **Never put the key in a URL you log or that a browser sees.** Gemini's native
  endpoint *requires* `?key=` — so that call must be **server-side only** and
  the full URL must never be logged.
- **Encrypt at rest** (strategy 3) with an authenticated cipher (AES-256-**GCM**,
  not ECB/CBC-without-MAC). Store the master secret outside the repo and outside
  the database.
- **Write-only inputs.** The settings field that accepts a key is write-only:
  the user can replace it, never read it back. Show "•••• connected", offer
  "Disconnect".
- **Validate the key server-side** before saving (a cheap `/models` call) so a
  typo fails fast — but treat the validation response as sensitive too.
- **Scope least-privilege.** If you proxy, don't request more than chat scope;
  don't let a BYOK key reach code paths it isn't needed for.
- **Rate-limit and timeout** provider calls (the fetcher uses an
  `AbortSignal.timeout`) so a hung provider can't stall the app or be used to
  probe.
- **TLS end to end.** Never send a key over plain HTTP, including to a
  self-hosted aggregator on the LAN.

---

## How kflow does it

- **Both paradigms per provider** — `authModes` in `providerKinds.ts`:
  `api_key` (BYOK) and/or `subscription` (the signed-in `claude`/`gemini` CLI).
- **BYOK strategy 3** — the key is AES-256-GCM encrypted (`lib/crypto/secrets.ts`)
  and stored via `lib/data/aiProviders.ts`; the master secret lives only in
  `kflow.config.json`.
- **Has-key boundary** — `AIProviderPublic` exposes `hasKey: boolean`, never the
  key; the panel is write-only with an Edit/Disconnect affordance.
- **Server-side use only** — `models.ts` and `complete.ts` are `import
  "server-only"`; the key is decrypted in memory for the call and never logged
  or returned. Gemini's `?key=` fetch happens only there.
- **RBAC** — every mutating provider action re-checks permission with the auth
  guard; the client `useCan()` gating is convenience only.
