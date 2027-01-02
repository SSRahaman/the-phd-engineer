# The PhD Engineer — cloud edition: implementation contract

This is the shared contract every implementer works from. It is deliberately precise about
**seams** (interfaces, routes, collection names, env vars) and deliberately silent about
internals. If something here conflicts with the code you find, STOP and report it — do not
invent a second convention.

Repo: `/home/user/the-phd-engineer`
- dashboard (Next.js 16, React 19, TS strict): `the-phd-engineer-project-dashboard/`  (called DASH)
- skill / CLI / MCP package (plain Node ESM, zero deps): `the-phd-engineer/`            (called SKILL)

House rules that are NOT optional (they are this project's own SOP):
- Match the surrounding code: same naming, same comment idiom (`>>> WHY / RULE / RESTRICTION`
  comments at load-bearing spots — write them as you go), same file layout, same UI language
  (tokens + `.card/.btn/.input/.chip/.muted`, lucide icons, the house `Dropdown`, `toast()`,
  `ConfirmButton`, borderless inputs, no native `<select>`, no emoji in UI chrome).
- `lib/*` is server-only (`import "server-only"`); route handlers validate every body and
  return `json()` / `fail()` from `@/lib/api`.
- Never log or return a secret. Hash what only needs verifying; encrypt (lib/secret.ts) what
  must be recovered.
- Every folder you add gets a `README.md`; update the README of every folder you change.
- TypeScript must pass `npx tsc --noEmit`; tests `npm test`; do not weaken either.
- A verification build must not use `.next` if a dev server may be running: use
  `PHD_BUILD_DIR=.next-verify-<yourname> npx next build` and delete the folder afterwards.
  The folder is never inside `public/`: everything there is served to everyone, and build output
  holds the keys that protect Server Actions. `next.config.ts` stops the build if it is.

---------------------------------------------------------------------------------------------

## 0. Runtime modes — `src/lib/runtime.ts`

```ts
export type RuntimeMode = "local" | "hosted";
export function runtimeMode(): RuntimeMode;   // "hosted" when PHD_MODE=hosted or K_SERVICE is set; PHD_MODE=local forces local
export function isHosted(): boolean;
export function authRequired(): boolean;      // hosted → true; local → only when PHD_AUTH=required
export function machineViewOn(): boolean;     // is there a Machine screen here? macOS or Linux, not Cloud Run, AND authRequired()
export function publicRuntime(): PublicRuntime; // the ONLY runtime shape allowed to reach the browser; carries `machine: machineViewOn()`
```
Client side: `src/components/RuntimeProvider.tsx` exports `<RuntimeProvider value>` and
`useRuntime(): PublicRuntime`. The root layout feeds it from `publicRuntime()`, once per tab. Who is
signed in is renewed with each page that is read again (`src/components/ui/LiveRefresh.tsx`).

"local" only means *not on Cloud Run* (a developer's `npm run dev`, the test suite). **It is the
same product**: same Firestore (usually the emulator), same code paths. There is no local-only
feature and no route that reads the user's disk — see §10.

## 1. Config — environment only (`src/lib/config.ts`)

There is no config file and no setup wizard: a container's filesystem is read-only and several
instances must agree. Deploy-time facts come from the environment; settings a person changes
while the app runs live in the DocStore collection `settings`.

| env | meaning |
|---|---|
| `PHD_MODE` | `local` \| `hosted` (default: hosted iff `K_SERVICE` is set) |
| `PHD_DB_BACKEND` | `firestore` (default) \| `memory` (tests / a throw-away trial: data dies with the process) \| `sqlite` (a dashboard on a machine of your own: one file on its disk through Node's own `node:sqlite`, ADR-018. When hosted it also needs `PHD_DISK_DURABLE=1` and `PHD_DATA_DIR`) \| `postgres` (a PostgreSQL server, through `pg`, ADR-018 amended: rows and documents in one schema. Needs `PHD_DATABASE_URL`; when hosted it needs neither `PHD_DISK_DURABLE` nor `PHD_DATA_DIR` for the database, because the server keeps the data) |
| `PHD_SQLITE_FILE` | sqlite: the database file. Default `phd-store.sqlite`. A bare name goes under `PHD_DATA_DIR`; a full path is used as it is |
| `PHD_DATABASE_URL` | postgres: **secret**: the server's address, which may hold a password. Read only where the pool is opened (`pgTarget()` in `store/index.ts`); never in the config object, a log, an error or the self-check (a connection error naming the address is reworded). With no user name in it, the system user the app runs as (as for `psql`). The Mac mini kit stores `postgresql://_phd@/phd?host=/opt/phd/run` in the keychain: a Unix socket and peer authentication, no password |
| `PHD_PG_SCHEMA` | postgres: the schema the tables live in. Default `phd`. A lower-case letter, then up to 40 lower-case letters, digits or `_`; anything else is refused at start. Created on first use, with its number in `meta`; migrated on start (`store/postgres/pool.ts`); a schema written by a newer build, or holding someone else's tables, is refused |
| `PHD_DISK_DURABLE` | `1` \| `0` (default `0`). `1` says this machine's disk outlives the process (a Mac mini, a server with a real disk). Only then may a hosted dashboard keep its database in a SQLite file, and `fs` becomes the hosted default for files when no bucket is set. Any other spelling is refused at start. Never set it on Cloud Run, where the disk is memory |
| `PHD_PLATFORM` | `macmini` when the Mac mini kit (`deploy/macmini/setup.sh`) wrote the settings. Only changes what a self-check tells the owner to do: run that script again, not the Google deploy script |
| `PHD_LIVE_UPDATES` | `1` lets open pages hold a connection to the server and change by themselves. Anything else, or not set: off. Off by default because Cloud Run bills an instance for as long as a request is open (`liveUpdatesOn` in `src/lib/runtime.ts`) |
| `PHD_BACKUP_DIR` | a folder of nightly copies on this machine (the Mac mini kit sets `/opt/phd/backups`). Settings → Cloud then shows the newest finished copy's age (folder names `YYYYMMDDTHHMMSSZ`; a `.partial` folder never counts). It warns when that copy is older than 36 hours, or when none was finished 36 hours after the folder was made. The app only reads folder names |
| `PHD_DATABASE_ELSEWHERE` | `1` when a Mac set up by the kit uses another PostgreSQL than its own. `deploy/macmini/bin/phd-start.sh` finds that out at each start; nobody sets it. The nightly copy cannot hold such a database, so Settings → Cloud speaks of a backup of the files only, and does not judge how that server writes to its disk |
| `PHD_OBJECTS_BACKEND` | `gcs` \| `s3` \| `fs` (default: `s3` when `PHD_S3_BUCKET` is set, else `gcs` when `PHD_GCS_BUCKET` is set or when hosted without `PHD_DISK_DURABLE=1`, else `fs`). Required when both bucket variables are set: the app refuses to guess |
| `PHD_GCP_PROJECT` (fallback `GOOGLE_CLOUD_PROJECT`, `GCLOUD_PROJECT`) | GCP project id |
| `PHD_FIRESTORE_DATABASE` | Firestore database id, default `(default)` |
| `PHD_FIRESTORE_PREFIX` | collection-name prefix, default `phd` (tests use a random one for isolation) |
| `PHD_GCS_BUCKET` | bucket name (required for gcs) |
| `PHD_GCS_PREFIX` | optional key prefix inside the bucket |
| `PHD_S3_BUCKET` | name of an S3 bucket: Amazon S3, or a service that speaks its protocol (Utho object storage, MinIO). Setting it chooses `s3` |
| `PHD_S3_REGION` (fallback `AWS_REGION`, `AWS_DEFAULT_REGION`) | the bucket's region. Required for Amazon; with `PHD_S3_ENDPOINT` it defaults to `us-east-1`, which is only the name the signature carries |
| `PHD_S3_ENDPOINT` | for a service other than Amazon: its address, `https://host` only (no path). Plain `http://` is accepted for localhost alone |
| `PHD_S3_ADDRESSING` | `path` \| `virtual`: where the bucket's name goes in the address. Default: `virtual` for Amazon (`path` when the name has a dot), `path` with `PHD_S3_ENDPOINT` |
| `PHD_S3_PREFIX` | optional key prefix inside the bucket |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (/ `AWS_SESSION_TOKEN`) | the access key for the S3 bucket. Read at each request and never stored. It needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:AbortMultipartUpload` on the bucket's objects and `s3:ListBucket` on the bucket |
| `PHD_SKILLS_MAX_MB` | skills library: most megabytes one version of one skill may hold (default 2000) |
| `PHD_SKILLS_QUOTA_MB` | skills library: most megabytes all skills together may hold (default 20480) |
| `PHD_OBJECTS_DIR`, `PHD_DATA_DIR` | where the `fs` object store, the SQLite file and scratch files go (hosted default `/tmp/phd-data`). `PHD_DATA_DIR` is REQUIRED when a hosted dashboard keeps its database or its files on this machine: a Mac empties `/tmp` at every start |
| `PHD_SECRET` | master secret: vault encryption key + HMAC key derivation. REQUIRED when hosted |
| `PHD_PUBLIC_URL` | canonical origin, e.g. `https://phd-xyz.a.run.app` (falls back to the request's forwarded origin). A whole address, with `https://` or `http://`: `deploy.sh --url` refuses half of one, and Settings → Cloud calls it a failure |
| `PHD_SETUP_CODE` | one-time owner-claim code (printed by the deploy script) |
| `PHD_ALLOWED_EMAILS` | optional comma list of emails allowed to sign in with OAuth |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | optional "Continue with Google" |
| `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` | optional "Continue with GitHub" |
| `PHD_CRON_SECRET` | bearer the scheduler presents to `/api/cron/*` |
| `PHD_AUTH` | `required` forces sign-in even in local mode |
| `PHD_ALLOWED_HOSTS` | local mode WITHOUT sign-in only: comma list of extra host names the dashboard answers to (it always answers to localhost, an IP address, a one-word name, and names ending `.local`, `.test`, `.internal`, `.home.arpa`; the host of `PHD_PUBLIC_URL` is added too). Any other name gets 403 |
| `PHD_CLIENT_IP_HEADER` | a dashboard behind a proxy on the same machine only: the header that proxy sets with the visitor's address, one of `cf-connecting-ip` (Cloudflare Tunnel), `x-real-ip` (Caddy with `header_up X-Real-IP {remote_host}`), `true-client-ip`. Believed only when the request's connection comes from this machine (the body guard reports it) and the header holds one address; otherwise, and when unset, the right-most `X-Forwarded-For` entry. Pair it with the proxy that OVERWRITES that header, never one that passes it through. Settings → Cloud shows which address a request counted as (`client-ip`). Rules: `src/lib/auth/clientAddress.ts` |
| `FIRESTORE_EMULATOR_HOST`, `STORAGE_EMULATOR_HOST` | honoured by the Google SDKs (dev + tests) |

Credentials are Application Default Credentials only (the Cloud Run service account; `gcloud auth
application-default login` on a laptop; on a host outside Google Cloud the file that Google's own
variable `GOOGLE_APPLICATION_CREDENTIALS` names, see `deploy/CLOUDS.md`, section 2). There is no
key-file setting of the app's own.

## 2. Storage seams (`src/lib/store/`)

### 2.1 `DataStore` (domain-shaped) — one implementation over a row-driver seam
`RowStore` (`rowStore.ts`) implements all of `DataStore` once, on top of `RowDriver` (`rows.ts`):
`get / find / write / bump / counter` plus whole-table copy. Drivers: `FirestoreRows`
(`firestore/rows.ts`, production) and `MemoryRows` (`memoryRows.ts`, tests). **On Google Cloud there is no SQL.** A third
driver, `SqliteRows` (`sqlite/rows.ts`), is for a dashboard on a machine of the owner's own
(`PHD_DB_BACKEND=sqlite`, ADR-018); the document store has the same third adapter, on the same file.
A fourth, `PgRows` (`postgres/rows.ts`), is the same on a PostgreSQL server
(`PHD_DB_BACKEND=postgres`, ADR-018 amended), with `PgDocStore` beside it in the same schema. The
two SQL drivers share one layout (`sqlShared.ts`), so a workspace moves between them row for row.

A "table" is a Firestore collection `<prefix>_<table>`; a "row" is a flat document whose fields
are snake_case columns; the document id is the row's primary key; JSON columns stay JSON
**strings** (a big dir tree as a native map would blow Firestore's 40 000
index-entries-per-document limit). Consequences, all intended:
- `rowMap.ts` converts rows to domain objects for every driver;
- the driver has no cascades, joins, unique constraints or ordering — `RowStore` does all of it
  explicitly, in code, ordered so an interrupted operation leaves nothing dangling;
- a row larger than a document is split by the Firestore driver into byte parts and reassembled
  on read (`_blobs`), so a multi-megabyte file tree or bin snapshot just works;
- a missing composite index never errors: the driver answers from memory and records the index
  it wanted (`missingRowIndexes()`), which the cloud self-check shows;
- bin snapshots (`Record<table, Row[]>`) restore by re-creating documents with their ids;
- `rawTables / rawRead / rawWrite / rawCount` copy whole tables — that is how an old local
  SQLite workspace is imported (`scripts/import-sqlite.mjs`).

### 2.2 `DocStore` (NEW seam) — `store.docs`
Every cross-device entity added for the cloud edition (users, sessions, tokens, devices, Claude
sessions, attachments, OAuth, settings, live events, git/index snapshots) lives on this small
document seam: keyed JSON documents, listed by one or two fields. Adapters: Firestore
(`firestore/docs.ts`) and `MemoryDocStore` (`docsMemory.ts`, tests).

```ts
// src/lib/store/docs.ts
export type DocValue = string | number | boolean | null;
export type DocOp = "==" | "<" | "<=" | ">" | ">=";
export interface DocQuery {
  where?: Array<[field: string, op: DocOp, value: DocValue]>;
  orderBy?: [field: string, dir: "asc" | "desc"];
  limit?: number;
}
export type DocRow<T> = T & { id: string };
export interface DocStore {
  get<T = Record<string, unknown>>(coll: string, id: string): Promise<DocRow<T> | null>;
  /** Create or fully replace. */
  set(coll: string, id: string, data: Record<string, unknown>): Promise<void>;
  /** Create ONLY if absent — atomic. false (nothing written) when it already exists. */
  create(coll: string, id: string, data: Record<string, unknown>): Promise<boolean>;
  /** Shallow-merge top-level fields into an EXISTING doc. false when it does not exist. */
  patch(coll: string, id: string, data: Record<string, unknown>): Promise<boolean>;
  delete(coll: string, id: string): Promise<void>;
  query<T = Record<string, unknown>>(coll: string, q?: DocQuery): Promise<DocRow<T>[]>;
  /** Atomically add `by` (default 1) to a numeric field, creating doc/field at 0. Returns the new value. */
  increment(coll: string, id: string, field: string, by?: number): Promise<number>;
  /** Delete every doc that matches. Returns how many. */
  deleteWhere(coll: string, q?: DocQuery): Promise<number>;
  /** OPTIONAL (Firestore only): push-style listener for docs whose `field` > `after`. Returns unsubscribe. */
  watch?(coll: string, field: string, after: DocValue, onDocs: (docs: DocRow<Record<string, unknown>>[]) => void): () => void;
}
```
Rules (bind every adapter AND every caller):
- `coll` grammar: `name` or `name/partition` — `name` matches `/^[a-z][A-Za-z0-9]*$/`, `partition`
  matches `/^[A-Za-z0-9._-]{1,200}$/`. A partitioned collection is how a caller keeps a list small
  and ordered without a composite index (e.g. `claudeTurns/<sessionId>`).
- `id` matches `/^[A-Za-z0-9._-]{1,200}$/`.
- Documents are plain JSON. Only TOP-LEVEL scalar fields may be used in `where`/`orderBy`.
  Callers always write explicit `null` (never omit a filterable field): `["x","==",null]` matches
  explicit nulls only.
- At most ONE field may carry a non-equality operator, and when `orderBy` is present it must be on
  that same field (or there is no inequality). Timestamps are ISO-8601 strings (sort lexically).
- A document stays under ~500 KB; big payloads go to the ObjectStore.
- Firestore adapter: `name` → collection `phd_x_<name>`; `name/partition` →
  `phd_x_<name>/<partition>/rows`. Equality filters run server-side. If a query mixes equality
  filters with an inequality/orderBy it tries the native (composite-index) query and, on
  `FAILED_PRECONDITION` (index missing or still building), falls back to equality-only +
  in-memory sort/limit, logging the index it wanted ONCE. The app must never 500 for want of an index.

Collection registry (name → partition → purpose) lives in `src/lib/store/collections.ts`
as exported string constants; no string literal collection names anywhere else.

### 2.3 `ObjectStore` — gains `list`
```ts
list(prefix: string, limit?: number): Promise<{ key: string; size: number; updatedAt: string }[]>;
```
Adapters: `GcsObjectStore` (`@google-cloud/storage`, ADC credentials, optional `PHD_GCS_PREFIX`) and
`FsObjectStore` (dev + tests). Both clean keys through `objectKey.ts`. The bucket's folders are
declared once in `bucketLayout.ts` (`BUCKET_LAYOUT`, `ensureBucketLayout()`), which the deploy
step and the cloud self-check both use.

Bucket layout (the "folders" the deploy creates and the app maps):

| prefix | holds |
|---|---|
| `rich/` | files pasted / attached into prompts and rich text |
| `assets/<projectId>/…` | project assets (logo, icons, images), each version under an id of its own |
| `drive/` | the workspace Drive's file bytes, each version under an id of its own |
| `documentation/<projectId>/…` | pictures of synced documentation pages, named by their SHA-256 |
| `claude/sessions/<sessionId>/` | raw Claude Code transcript parts (JSONL) |
| `claude/files/<deviceId>/` | synced `.claude` memory files |
| `prompt-templates/` | per-project prompt templates (JSON) |
| `feature-docs/` | per-project (and per-app) feature prose (JSON) |
| `gcp-docs/` | Google Cloud product notes (markdown) and their index |
| `gcp-icons/` | custom Google Cloud icon overrides (SVG) |
| `skills/blobs/`, `skills/manifests/`, `skills/staging/` | the skills library: files, file lists, uploads in progress |

The list in code is `BUCKET_LAYOUT` (`src/lib/store/bucketLayout.ts`). The cloud self-check reports
exactly these folders, and the deploy creates all but `skills/staging/` (`emptied`): the bucket's own
rule clears that one, a marker too. A folder is there when it holds a marker (`.keep`) or a file
(`foldersThere()`). One that is not there yet is no warning, because it comes with its first file.

## 3. Auth (hosted, or local with `PHD_AUTH=required`)

Layers:
1. `src/proxy.ts` — runs on EVERY request (Node runtime). When `authRequired()`:
   authenticates the request (session cookie OR `Authorization: Bearer`), rejects/redirects the
   unauthenticated, enforces CSRF for cookie-authenticated non-GET requests, strips any
   client-supplied `x-phd-principal` header and sets a freshly SIGNED one for the handlers.
   Public (no auth): `/login`, `/setup`, `/_next/*`, static files, `/api/health`,
   `/api/auth/*`, `/api/oauth/*`, `/.well-known/*`, `/api/cron/*` (own secret), `/api/mcp`
   answers 401 + `WWW-Authenticate` itself.
2. `guard(req, need = "write")` in `lib/api.ts` — in auth mode reads + verifies the signed
   principal header and checks the scope; in open local mode behaves exactly as today.
   Admin-only routes call `guard(req, "admin")`.
   **Open local mode, the name rule (`src/proxy.ts`, job 4):** with no sign-in the dashboard
   trusts a same-origin browser request, so it must be sure "same origin" is its own page. A
   request is answered only when `Host` (and `X-Forwarded-Host` and `Origin`, when present) is a
   name nobody on the public internet can point at this computer — see `localRequestOk` in
   `lib/auth/policy.ts` and `PHD_ALLOWED_HOSTS` above. Otherwise: 403 (`code: "host_not_allowed"`;
   a JSON-RPC error on `/api/mcp`; plain text for a page). An API call with a VALID bearer token
   is answered by any name — the proxy checks the token itself, because most GET routes do not
   call `guard()` in this mode. Public paths and the MCP preflight are not held to the rule.
3. Page/server components may call `currentPrincipal()` (`lib/auth/principal.ts`).

```ts
export type Scope = "read" | "write" | "admin";       // admin ⊃ write ⊃ read
export interface Principal {
  kind: "user" | "token" | "local";
  userId: string | null;
  name: string;
  email: string | null;
  role: "owner" | "member" | null;
  scopes: Scope[];
  tokenId: string | null;
  deviceId: string | null;
  family?: string | null;   // what an OAuth token was issued under: the token changes every hour, this stays
  paused?: true;            // its computer is marked offline in Devices (§5)
}
```
Singletons that must be shared between the proxy bundle and the route bundles (stores, caches,
the live bus) hang off `globalThis` (`globalThis.__phd…`) — the proxy can be compiled as a
separate module graph in the same process. Each name belongs to one file (`test/memoryNames.test.ts`):
two parts that used one name broke each other without an error (#card2000).

DocStore collections: `users`, `sessions` (web sessions), `tokens` (API keys + device tokens +
OAuth access/refresh tokens), `invites`, `oauthClients`, `oauthCodes`, `deviceCodes`, `settings`.
`api_keys` rows imported from an old local workspace (DataStore.findApiKeyByHash) keep working as scope `write`.

Token formats (raw value shown once, only the SHA-256 is stored):
`phd_<48 hex>` legacy/API key · `phd_dev_…` device token · `phd_at_…` OAuth access ·
`phd_rt_…` OAuth refresh. Session cookie: `phd_session` (HttpOnly, SameSite=Lax, Secure when https).

### 3.1 Auth data (DocStore) — exact shapes

```ts
// USERS — id = "u_" + the first 20 hex of sha256(lower-case email), so two sign-ups for one address cannot both be created
interface UserDoc { email: string /* lower-case */; name: string; role: "owner" | "member"; passwordHash: string | null /* "scrypt$N$r$p$<salt b64url>$<hash b64url>" */; googleSub: string | null; githubId: string | null; disabled: boolean; createdAt: string; lastLoginAt: string | null }
// SESSIONS — id = sha256hex(cookie value). Cookie `phd_session` = 32 random bytes, base64url.
// expiresAt = createdAt + the sign-in lifetime (settings/signIn.sessionDays); it does not move with use.
// A session is live while expiresAt is ahead AND createdAt + the lifetime now in force is ahead.
interface SessionDoc { sid: string /* public id, nanoid */; userId: string; createdAt: string; lastSeenAt: string; expiresAt: string; expireAt: string; userAgent: string | null; ip: string | null; net?: string | null }
// SETTINGS/signIn — the owner's sign-in choices (Access → Sign-in); missing or out-of-bounds values read as the defaults shown
interface SignInSettingsDoc { methods: { password: boolean /* true */; google: boolean /* true */; github: boolean /* true */ }; multipleSessions: boolean /* true */; maxSessions: number | null /* null; else 2..50 */; sessionDays: number /* 30; 1..90 */; updatedAt: string; updatedBy: string }
// TOKENS — id = sha256hex(raw token)
interface TokenDoc { tid: string /* public id */; kind: "api" | "device" | "oauth_access" | "oauth_refresh"; name: string; prefix: string /* first 12 chars of the raw token */; userId: string | null; scopes: string /* "read" | "read,write" | "read,write,admin" */; projectId: string | null; deviceId: string | null; clientId: string | null; createdAt: string; lastUsedAt: string | null; expiresAt: string | null; expireAt?: string; revokedAt: string | null }
// INVITES — id = sha256hex(lower email).slice(0, 40)
interface InviteDoc { email: string; role: "owner" | "member"; invitedBy: string; createdAt: string; expiresAt: string; expireAt: string }
// OAUTH_CLIENTS — id = client_id ("phdc_" + nanoid)
interface OAuthClientDoc { name: string; redirectUris: string[]; createdAt: string; lastUsedAt: string | null; createdIp: string | null }
// OAUTH_CODES — id = sha256hex(code); DEVICE_CODES — id = sha256hex(device_code), also findable by `userCode`
```
Raw token formats: `phd_<48 hex>` API key · `phd_dev_<48 hex>` device token (1 year, revocable) ·
`phd_at_<48 hex>` OAuth access (1 h) · `phd_rt_<48 hex>` OAuth refresh (60 days, rotated on use).
A user principal: role owner → scopes read,write,admin; member → read,write. A token can never
hold more than its user holds. Tokens cannot mint tokens: every `/api/access/*` mutation and the
OAuth consent need `principal.kind === "user"` (a browser session).

`authenticateRequest` caches a credential lookup for 30 s (globalThis Map, ≤ 5000 entries) — so a
revocation takes effect within 30 s on every instance; revoking in THIS instance evicts immediately.
`lastUsedAt` / `lastSeenAt` are written at most once per 10 min per credential.

### 3.2 Auth routes

Public (`/api/auth/*`, each does its own checks; cookie-setting POSTs verify `csrfOk`):
- `GET  /api/auth/state` → `{ authRequired, claimed, setupCodeRequired, providers: { password, google, github }, user: { id, name, email, role } | null }` — `providers` is what is ON: set up (a provider's client id + secret in the environment) AND not switched off in `settings/signIn`. If no switched-on way in is set up, `password` is true (the lock-out fallback).
- `POST /api/auth/setup` `{ setupCode?, name, email, password }` — only while NO user exists; hosted requires `PHD_SETUP_CODE` to match (constant-time). Creates the owner and signs in.
- `POST /api/auth/login` `{ email, password }` → `{ ok, user, ended }` and sets the cookie. Throttled (8 failures / 15 min per email+ip → 429 with `Retry-After`). Same error text for "no such user" and "wrong password". Password sign-in switched off → 403 `{ code: "method_off" }`, before the body is read or an attempt counted. `ended` = how many of the person's other browser sessions this sign-in ended to keep within `settings/signIn` (least recently used first); the page lands on `next?signed_out=<ended>` and shows it once.
- A way in switched off is refused everywhere a person comes in: the provider start (`/login?error=method_off`; the claim POST 403), the callback (before the code is traded with the provider), `POST /api/auth/join` (403 — a password made there could not be used), `POST /api/auth/setup`. Sign-ins already made are kept.
- `POST /api/auth/logout`
- `GET  /api/auth/{google|github}/start?next=` → 302 to the provider (state + PKCE verifier in a short-lived signed, HttpOnly cookie)
- `GET  /api/auth/{google|github}/callback` → accepts the sign-in when (a) a user with that VERIFIED email exists (links the provider id), or (b) an invite for it exists, or (c) `PHD_ALLOWED_EMAILS` lists it (creates a member), or (d) no user exists yet and the flow was started from `/setup` with a valid setup code (creates the owner). Otherwise `/login?error=not_invited`.
- `GET  /api/auth/me` → `{ user, kind, name, scopes, tokenId, deviceId }` or 401 (works for a cookie and for a token — the CLI uses it), 403 `device_paused` for a computer that is marked offline (§5)
- `GET  /api/auth/join?code=` → `{ email, role, expiresAt }` · `POST /api/auth/join` `{ code, name, password }` — accept an invitation by its link (`/setup?invite=<code>`); creates the person and signs them in. Throttled.

Private (`/api/access/*` — the Access portal's API):
- `GET /api/access/tokens[?all=1]` → `{ tokens: PublicToken[] }` (own; `all=1` needs admin). Legacy `api_keys` rows are listed too (`legacy: true`).
- `POST /api/access/tokens` `{ name, scope: "read" | "write" | "admin", expiresInDays? }` (tokens are workspace-wide; there is no per-project token) → `{ token: PublicToken, secret }` (secret shown once)
- `DELETE /api/access/tokens/{tid}` (revoke; own or admin)
- `GET /api/access/sessions[?user=<id>]` · `DELETE /api/access/sessions/{sid}[?user=<id>]` · `DELETE /api/access/sessions[?user=<id>]` — your own (without `user`, `DELETE` keeps the browser asking: "sign out everywhere else"); `?user=` someone else's, admin only (403 otherwise; 404 for an unknown id, to an admin only), and `DELETE ?user=` ends every one of that person's browsers
- `GET /api/access/sign-in` · `PUT /api/access/sign-in` `{ methods?: { password?, google?, github? }, multipleSessions?, maxSessions?: number | null, sessionDays? }` (admin, a person) → `{ settings, fallback, methods: [{ id, label, switchedOn, configured, on, yours, redirectUri, setUp }], bounds }`. 400 for a setting or a way in that does not exist, a value out of bounds or a provider switched on before it is set up; 409 `{ code: "lockout" }` when no way in that is set up would stay on, or none the asking owner can use (a password they have, a provider their account is linked to). Audited as `signin.settings`. No secret is ever stored or answered: `setUp` names the environment variables and the deploy step.
- `GET /api/access/clients` (apps connected by OAuth, with their live token counts) · `DELETE /api/access/clients/{clientId}` (revokes its tokens; 404 for an app that never connected)
- `GET /api/access/users` · `PATCH /api/access/users/{id}` `{ role?, disabled?, name? }` · `DELETE /api/access/users/{id}` (admin; the last owner cannot be demoted, disabled or deleted)
- `GET /api/access/invites` · `POST /api/access/invites` `{ email, role }` · `DELETE /api/access/invites/{id}` (admin; 404 for one that was used, revoked or never there)
- `PUT /api/access/password` `{ current?, next }` (min 10 chars)
- `GET /api/access/audit?limit=` (admin)
`PublicToken = { tid, kind, name, prefix, scopes: Scope[], projectId, deviceId, clientId, userId, userName, createdAt, lastUsedAt, expiresAt, legacy? }`

OAuth 2.1 authorization server (for MCP clients and the CLI):
- `GET /.well-known/oauth-protected-resource` (and `…/oauth-protected-resource/api/mcp`) → `{ resource: "<origin>/api/mcp", authorization_servers: ["<origin>"], bearer_methods_supported: ["header"], scopes_supported: ["read","write"] }`
- `GET /.well-known/oauth-authorization-server` → issuer `<origin>`, `authorization_endpoint: <origin>/oauth/authorize`, `token_endpoint: <origin>/api/oauth/token`, `registration_endpoint: <origin>/api/oauth/register`, `device_authorization_endpoint: <origin>/api/oauth/device/code`, `revocation_endpoint: <origin>/api/oauth/revoke`, `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:device_code"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`
- `POST /api/oauth/register` (RFC 7591; public, throttled) — public clients only; every redirect URI must be `https://…` or loopback `http://localhost|127.0.0.1|[::1][:port]/…`
- `/oauth/authorize` — a PAGE behind sign-in (consent: client name, redirect host, scopes). It calls
  `POST /api/access/oauth/decision` `{ client_id, redirect_uri, state?, scope, code_challenge, code_challenge_method: "S256", resource?, approve }` → `{ redirect }`
- `POST /api/oauth/token` — `authorization_code` (+ `code_verifier`, exact `redirect_uri`, one-time code, 120 s), `refresh_token` (rotation; reuse of a rotated token revokes the family), `urn:ietf:params:oauth:grant-type:device_code`. Form-encoded or JSON.
- `POST /api/oauth/revoke` (RFC 7009, always 200) — ends a computer's sign-in, or the whole grant of a connected app. An access key made in Access is left as it is, because other computers can use it too: only a person ends it, in Access. `phd logout` says so.
- `POST /api/oauth/device/code` `{ client_name?, scope? }` → `{ device_code, user_code /* "ABCD-EFGH" */, verification_uri: "<origin>/activate", verification_uri_complete, expires_in: 900, interval: 5 }`
- `scope` at `/oauth/authorize`, at a refresh and at `device/code` is `read`, `write` or both; left out, it is both. A `scope` without a known word is refused as `invalid_scope` (400, or `error=` on the redirect), and so is a list in JSON: it counted as left out before (#card1797). `openid`, `profile`, `email`, `offline_access` and `claudeai` alone count as left out.
- `/activate` — a PAGE behind sign-in: enter/confirm the user code, see what is asking, approve → `POST /api/access/device/decision` `{ user_code, approve, name? }` (`GET /api/access/device?code=` describes the waiting request: program, address, age). `approve` is `true` or `false` in both decisions, and anything else is 400. The CLI's next poll of `/api/oauth/token` returns `{ access_token: "phd_dev_…", token_type: "Bearer", scope }`.

## 4. Live change feed

```ts
// src/lib/live.ts
export interface LiveEvent { id: string; ts: string; area: LiveArea; projectId: string | null; entityId: string | null; action: string; by: string | null }
export type LiveArea = "projects" | "boards" | "cards" | "items" | "memory" | "roadmap" | "log" | "sop" | "notes" | "docs" | "assets" | "drive" | "trash" | "claude" | "attachments" | "devices" | "access" | "git" | "settings";
export function publish(ev: Omit<LiveEvent, "id" | "ts">): void;   // fire-and-forget, never throws
export function subscribe(fn: (ev: LiveEvent) => void): () => void;
```
- `getStore()` returns the DataStore wrapped so every successful mutating call publishes one event.
- Firestore backend: events are also written to DocStore `live` (with `expireAt` for a TTL policy)
  and each instance holds one `watch` listener, so a change on instance A reaches SSE clients on B.
- `GET /api/live` with live updates off (the default): `id: off`, `event: release` with the serving release, and the end
  of the answer. A request with `Last-Event-ID: off` gets a 204, so a browser stops reconnecting.
- `GET /api/live` with `PHD_LIVE_UPDATES=1` — SSE (`event: change`, JSON data; heartbeat comment every 25 s; server closes
  after ~10 min; the client reconnects, and disconnects while the tab is hidden).
  `HEAD /api/live` answers with the feed's headers and no body, and subscribes to nothing. It is
  written out on purpose: a route that streams from a push source exports its own HEAD, or each
  HEAD would hold a stream open that nobody reads (`test/streamingHead.test.ts`).
- Client: `src/lib/useLive.ts` → `useLive({ areas?, projectId? }, cb)`, on `src/lib/liveConnection.ts`. Off: nothing is
  held open, and `cb` gets one `resync` when the person comes back to the page (at most every 30 s). On: one
  shared EventSource per tab. Either way, after the browser's `online` or a request that reached nobody the client asks
  again after 1, 2, 4, 8 and 15 s and then stops. The `resync` that follows carries `lost: true`.

## 5. Devices + Claude Code session sync

DocStore: `devices`, `claudeSessions`, `claudeTurns/<sessionId>`, `claudeParts/<sessionId>`,
`claudeFiles/<deviceId>`. Raw transcript bytes: ObjectStore `claude/sessions/<sessionId>/<part>.jsonl`.

```ts
interface Device { id: string; name: string; hostname: string | null; platform: string | null; userId: string | null; tokenId: string | null; agentVersion: string | null; backgroundSync: boolean | null /* null: phd before 0.3.6 does not say */; createdAt: string; lastSeenAt: string; paths: Record<string /*projectId*/, string> }
interface ClaudeSession { id: string /* Claude's session uuid */; projectId: string | null; deviceId: string | null; deviceName: string | null; devices: string[]; cwd: string | null; gitBranch: string | null; title: string | null; model: string | null; startedAt: string; lastActivityAt: string; status: "active" | "idle" | "ended"; turnCount: number; lineCount: number; byteCount: number; parts: number }
interface ClaudeTurn { seq: number; role: "user" | "assistant"; text: string; tools: string[]; ts: string | null; uuid: string | null; attachments: string[] }
```
A computer that is marked offline (`devicePauses`) gets 403 `{ error: "Device is offline. Resume it in Devices.", code: "device_paused" }`
from every route, and 423 with the same body from `/api/devices` and `/api/claude/sync` (`pausedStatus` in `src/lib/auth/policy.ts` says why).
Which computer asks is known from its device token. An access key is a person's and says nothing about the computer, so `phd` (0.3.6 and later) also sends its device id
in `x-phd-device` with every signed-in request. That header can only stop a request: it gives no right. An older `phd` with an access key is refused where its body names the
computer (`/api/claude/sync`, `/api/claude/files`, `/api/skills/sync`, `/api/agent/link`, and every report that goes through `reportingDevice`).

Routes (all need a principal; POST/PUT/DELETE need `write`):
- `POST /api/devices` `{ id?, name, hostname, platform, agentVersion, backgroundSync? }` → Device (upsert by id; binds the calling token)
- `GET /api/devices` · `PATCH /api/devices/{id}` `{ name?, paths? }` · `DELETE /api/devices/{id}` → `{ ok, openKey: string | null, alsoOut: string[] }` (the access key with which the removed computer still comes in, because it belongs to another one; the names of the other computers that are signed out too, because their key belonged to this one)
- `POST /api/claude/sync` `{ deviceId, sessionId, cwd, projectId?, gitBranch?, model?, offset, chunk, event? }`
  `chunk` = whole JSONL lines, ≤ 4 MiB — or exactly ONE line sent alone, ≤ 24 MiB (a pasted image is
  base64 inside one line and cannot be split). The whole body ≤ 32 MB. `offset` = byte offset of the
  chunk in the source transcript.
  If `offset !== session.byteCount` → `409 { expectedOffset, busy? }` (idempotent + resumable;
  `busy` = that very piece is being stored by another request — stop, do not loop).
  → `{ ok: true, byteCount, turnCount, projectId, added }`
- `GET /api/claude/sessions?project=&device=&q=&limit=` · `GET /api/claude/sessions/{id}`
  Each row has `name`, `starred` and, when somebody set one of them, `markedAt`. `q` also finds the beginning of an id.
  `ids=` (up to 200, with commas) gives only these, `starred=1` only those with a star, however old they are.
- `GET /api/claude/sessions/{id}/turns?after=<seq>&limit=` · `GET /api/claude/sessions/{id}/raw` (full JSONL)
- `PATCH /api/claude/sessions/{id}` `{ name?, starred? }` (existing marks) · `DELETE` (drop the synced copy)
- `PUT /api/claude/files` `{ deviceId, files: [{ kind: "memory"|"skill", project, name, rel, description?, content? }] }`
  (replaces that device's report; a row's id is a digest of project + path)
- Names and stars (`phd sessions name`, `star`): the computer keeps its own in `sessions.json` and compares it with `markedAt`. The
  name and the star are merged each by itself, and where both sides changed the later one counts. A dashboard without `markedAt` is
  asked as before, and then the name of the computer that changed it is sent.
- Continuing on another computer (`phd pull`, `phd sessions open`): the agent lists `GET /api/claude/sessions?project=`,
  downloads `…/raw`, writes it into Claude Code's project folder for the LOCAL path and sets its
  sync offset to the file size — the two copies are then byte-identical, so the next upload from
  that computer starts exactly where the stored copy ends.

## 6. Files — everything that was ever uploaded, in one place

The owner must be able to SEE every uploaded file and DELETE what is not needed, per project —
whether it was pasted into a prompt or a card, dropped into the Drive, or attached to a project.

DocStore `attachments` (id = the object's file name under `rich/`) records pasted/attached files:
```ts
interface Attachment { id: string; key: string; projectId: string | null; noProject?: boolean; name: string; contentType: string; size: number; source: "paste" | "drop" | "pick" | "api" | "claude"; sessionId: string | null; uploadedBy: string; createdAt: string }
```
- `POST /api/uploads?name=&project=&source=&session=` (stores the bytes, records the row) · `GET /api/uploads/{key}` (unchanged URL shape, so content saved earlier still renders)
- `GET /api/files?project=<id|_none>&kind=&q=&unused=1&limit=` — ONE list over all three sources:
  ```ts
  interface FileRow { id: string; kind: "attachment" | "asset" | "drive"; name: string; contentType: string; size: number; projectId: string | null; noProject?: boolean; projectName: string | null; url: string; source: string; uploadedBy: string | null; createdAt: string; usedIn: { type: "card" | "note" | "doc" | "memory" | "sop" | "log"; id: string; label: string }[] }
  ```
  → `{ files: FileRow[], totals: { count, bytes, unused, unusedBytes }, retentionDays }`
  (`usedIn` is computed for attachments by scanning rich text for the file's URL; assets and drive files are "used" by existing.
  A request that is not sent yet is a place too, `type: "setting"`, `id: "request"`: neither its words nor its person are in the answer.)
  The scan reads the whole workspace, so this answer takes seconds. The page asks in two parts (#card1368):
  - `GET /api/files?list=1[&project=<id|_none>]` → `{ files, projects: [{ id, name, brandColor }], retentionDays }`: every file of
    that view at once, not cut short, without `usedIn`, `projectName`, `sessionTitle` and totals. A project's list also holds the pasted
    files that are filed nowhere: one of them may turn out to be used in that project only, and then belongs to it. `unused=1` with it is 400.
  - `GET /api/files/places` → `{ places: { [attachmentId]: usedIn }, titles: { [sessionId]: title }, added }`, or 503 when the workspace
    could not be read in full. A file without an entry is shown nowhere, **if it was in a list read before this was asked**. For any other
    file nothing is known. `added` > 0: files without a record turned up, read the list again. `?pasted=0`: the list holds no pasted file,
    so nothing is scanned.
- `DELETE /api/files` `{ ids: [{ kind, id }], force? }` → `{ deleted, skipped: [{ id, reason }] }`. An attachment still referenced by content is skipped unless `force`; the server scans again to know that. Assets and drive files go to the bin (restorable); attachments are deleted for good.
- `POST /api/drive/upload?parent=&name=` and `POST /api/projects/{id}/assets?folder=&name=[&app=]`, the bytes as the body → 201 with the
  file and `replaced`. A file with that name keeps its id and gets the new bytes, and what it held goes to the Bin (`replaced: true`).
  `taken=both` leaves it alone: the new one gets the next free name, which the answer says. `POST /api/drive/doc` replaces by name in the
  same way when it is sent neither `id` nor `was`. A folder of the Drive that is gone: 404, and nothing is stored.
- `POST /api/trash/{id}` → `{ ok, restored }`. `restored.as`: the new name of a file whose own is taken. `restored.atTop`: its folder in the
  Drive was deleted for good, so it is at the top.
- `PATCH /api/attachments/{id}` `{ projectId }` (file an upload under a project. `null`: a person wants it under none, `noProject` says so, and the search for where it is used leaves it there)
- `POST /api/files/clean` `{ project?, olderThanDays? }` → deletes attachments that nothing references and that are older than the cut-off. Without `olderThanDays` the workspace's setting counts, and 0 there means that they are kept for ever.
- Workspace settings `attachmentRetentionDays` and `binRetentionDays` (default 30 each, 0 = never): `GET /api/files/settings` · `PUT /api/files/settings` (admin). Unreferenced attachments older than the first are removed by housekeeping, but none in a workspace without a project, and a file that was found without a record counts from that day (`foundAt`); bin entries older than the second are purged.
- `POST /api/cron/housekeeping` (bearer `PHD_CRON_SECRET`; Cloud Scheduler calls it daily). A visit to Files starts the same run when none came for 20 hours, or for 26 after one that this route started, and never within a day after a backup was loaded or, on Cloud Run, after a deploy (`housekeepingIfDue` in `src/lib/files.ts`). It also purges bin entries older than the bin retention, up to 500 a night from the oldest on, with everything a deleted project left behind (`src/lib/bin.ts`), and runs the skills library's clean-up (upload sessions past their hour; skills deleted more than 30 days ago; then the files in the bucket no version names any more, once a day old). The answer carries `attachments: { deleted, bytes }`, `bin: { purged, objects }` and `skills: { uploads, purged, files, bytes, sweep }`, `at`, and `by: "scheduler"` when this route started the run. A part that did not get through has an `error` and `since`, the last run in which it worked (the answer is a 500 then, and the other parts have run). The same is kept in `settings/housekeeping`: `GET /api/files/settings` gives it as `lastRun`, and Settings → Cloud warns when two nights passed without a run, or without a part (`cleanupCheck` in `src/lib/cloudStatus.ts`).

## 7. Agent endpoints (what the device agent / hooks / MCP call)

- `POST /api/agent/resolve` `{ cwd, deviceId?, remoteUrl? }` → `{ project: { id, ref, name, framework, frappeApp } | null, via: "link" | "remote" | "path" | null }`
  (match order: the device's linked paths → the git remote → a stored root path)
- `POST /api/agent/link` `{ deviceId, projectId, path }` → records `Device.paths[projectId] = path`; `path: null` removes it. When the
  recorded path is a bench and `path` is one of its apps, or a clone or worktree of one, nothing changes, and `repository` has a
  sentence for the person
- `GET  /api/agent/briefing?project=<id>&app=&session=&event=` → `{ project, sopHash, sopMarkdown, text, digest, feedback }`
  (`sopMarkdown` = the content of `.phd/SOP.md`; the agent rewrites the file when `sopHash` changes.
  With `session`, feedback already delivered to that session is not repeated — DocStore `agentState`, one for
  each project, session and caller, expiring. More notes than the answer shows come with the next one.
  `feedback` holds the first five.)
  `text` ≤ 9 500 chars (Claude Code caps hook context at 10 000): the SOP in full, then memory,
  open cards, pending human feedback, connected projects. `digest` ≤ 900 chars: the SOP steps as
  one-liners, for re-injection on every prompt. `event` ∈ start | compact | prompt | resume.
- `POST /api/agent/prompt` `{ projectId, sessionId, prompt, deviceId?, app? }` → logs the user's request (actor "you", 2,000 characters; of a project's whole prompt the request in it) and answers with the `digest`. `app`: the app of a bench whose folder the session is in, `null` where the project app counts. Left out, the digest names no app
- `PATCH /api/projects/{id}` `{ description?, setupGuide?, …, was?: { field: text } }`: `was` holds what those fields were when the edit began. When one of them is another by now, nothing is saved: 409 with `code: "changed"` and `now: { field: text }`, its present words. The same words sent again are no conflict. Code `conflict`: an admin chose a git credential meanwhile. A 409 without a code: the name is taken
- `GET /api/projects/{id}/contents` → `{ cards, notes, steps, memory, log, roadmap, files, pages, ownPages, texts, other, conversations, folders: [{ deviceId, computer, path }] }`: how much is in a project, before somebody disconnects or deletes it. All but `folders` are numbers, over all boards and all apps of a bench. `steps`: steps of the SOP that are not standard ones, which every new project has. `memory`: without the removed notes. `pages`: without the pictures. `ownPages`: those that were last saved in the dashboard, so a repository may not have them. `texts`: the description, the setup guide, the two philosophies, the cheat sheets, the work prompts and the words about features that are filled in. `other`: a further board, a folder of their own, an icon, the logo, a colour, a connection of a single app, a link for a guest. Another number can join them: a caller that does not know one counts it as work. `folders`: the computers that have it linked. 404 `{ error: "project not found" }` when it is not there. An older dashboard has no such address and answers 404 with a page in place of that JSON (#card1716)
- `PUT  /api/projects/{id}/index` `{ index: ProjectIndex, deviceId?, deviceName?, root?, bench? }` → `{ ok, indexedAt, fileCount, features }` · `GET` → `{ indexed, at, deviceName, fileCount }`. 409 for the code of one app when the project is the whole bench, or another app of it. `bench` says that `phd index` ran in the bench: then the app is what the person asked for
- `PUT  /api/projects/{id}/git/snapshot` `{ deviceId, deviceName?, at?, repos: GitRepoState[] }` · `GET /api/projects/{id}/git?app=` → `{ repo, devices: [{ deviceId, deviceName, at, repo }], needsApp? }`. `needsApp`: the computers reported a bench whose project app nobody has chosen, so there is no repository to show. `kept: true` in the answer to the `PUT`: it came from one app of the bench this computer linked, or from a clone of one, and the report of the whole bench stays
- `PUT  /api/projects/{id}/facets/{frappe|rust}` `{ deviceId?, deviceName?, data }` · `GET` → `{ facet }`. The answers to this `PUT` and to the one of `git/snapshot` name the project app (`frappeApp`, or `null`). `phd index` sends the bench first and then indexes that app, so a choice in the dashboard counts without a new `phd link` (#card1659)
  (`GitRepoState`, `FrappeFacet`, `RustFacet`: exact shapes in `src/lib/deviceData.ts`)
- `PUT  /api/projects/{id}/app-api` `{ deviceId?, data: { app, branch, commitAt, commits, folder, functions, docTypes, left } }` → `{ ok, kept?, from? }`: what one own Frappe app offers. `commits`: the last 50, the newest first. `folder`: 12 characters that stand for this copy of the app on the computer. `kept: true`: the list of the computer `from` stays, because it has something that is not here yet. `data: { app, apart: true }`: the app has a project of its own now, and its lists leave this one · `GET` `?app=&branch=` → `{ lists, api, connected }`: every list with its numbers, the one that was asked for or `null`, and the Frappe apps this project is connected to when it has no list of its own
  (shapes in `src/lib/appApiText.ts`; the rules in `What a Frappe app offers.md` in `phd documentation/dev documentation`)
- Cards: `POST /api/cards` `{ projectId | boardId | columnId, lane?, title, body?, kind?, tags?, priority?, app? }` (every place that is named has to hold: the lane is on that board, the board in that project. `lane` is a title, and does not go with `columnId`) ·
  `PATCH /api/cards/{id}` edit `{ title?, body?, tags?, kind?, priority?, app?, titleWas?, bodyWas?, tagsWas? }` (409 when the card holds another title, description or other tags by now than the edit began with) or move `{ toColumnId, toPosition, fromColumnId?, note?, brief? }` (without `toColumnId` the others are refused; `toPosition`: a place in the lane, 0 = top, or `"end"`; 404 when the card or the lane is gone, 400 for a lane of another board, 409 when the card is not in `fromColumnId` any more; a token gets the project's brief back unless `brief` is false) ·
  `GET /api/cards/{id}` (with its briefing) · `GET /api/cards/{id}/text` → `{ title, content, updatedAt }` · `GET /api/boards/{id}` (`?list=1`: without the descriptions and `counts`) · `POST /api/cards/{id}/feedback` `{ note, rework?, toColumnId? }` (with `rework` the card moves back to `toColumnId`, which goes with nothing else, and the note is the reason of the move; 404 when the card or the lane is gone) · `GET /api/ref/{ref}` → `{ type, entity, … }` (a project as `GET /api/projects/{id}` answers it)
- `DELETE` of a card, note, step, memory entry, roadmap item, connection, lane, board or project: 404 when no such thing is there (the id counts, not `#card1`). Deleted a second time it is "ok", because it is in the Bin (a memory entry: among the removed ones): two tabs do that, and a press that is sent again after a lost answer. A group has no Bin, so its second time is a 404, and so are the one of a page of the documentation and the one of an entry of the Bin.
- Who did it: where `by` (the history of a card), `actor` (the log), `author` (the memory), `deletedBy` (the Bin) or `addedBy` (the Drive) says `you`, `person` can stand beside it. Left out: the person who asks, and a token asks for its person. A name: somebody else. `null`: nobody knows. Never an account or an address. A caller that does not know the field reads what it read before. (`Who did it.md` in `phd documentation/dev documentation`)
- An edit of any other text can name what it began from as well: 409, and nothing saved, when somebody saved another text since. The same words sent again are no conflict, and a caller that names nothing replaces the text. ([drafts.md](drafts.md))
  `PATCH /api/notes/{id}` and `PATCH /api/docs/{id}` `base` (the `updatedAt` the edit saw) · `PUT /api/projects/{id}/template` `beforeWas`, `afterWas` (`beforeSaved` and `afterSaved` of its GET) · `PUT /api/resources/{code}` `was` · `POST /api/projects/{id}/cheatsheets` `was` ("" for none) · `PATCH /api/assets/{id}` `tagsWas` (all tags of the file) · `POST /api/projects/{id}/palette` `was` (all colours) · `POST /api/drive/doc` `id` with `was` (`id`: the file that is edited, whatever its name and folder are by now; when it is gone, a new file under a free name), and `was` "" without `id` for a new document (409: the name is taken) · `PATCH /api/projects/{id}` `was` (above)
- `POST /api/projects/{id}/notes` `{ title, content?, format?, tags?, app?, doc?, header?, footer?, pageNumbers?, pinned?, id? }`: a document (`format: "doc"`) can come with its tabs and pages (`doc: { tabs: [{ title, pages: [{ html }] }] }`). Without them it gets one page with `content`. An edit of a document sends `doc`, and one of a Markdown note `content`.
  `id` here and in `POST /api/projects/{id}/docs`: `new-` and 24 hex digits, chosen by the caller, so that a save sent twice makes one. A taken one answers 200 with the note or page when the words are the same, 409 otherwise. Another shape is ignored.
- `GET /api/projects/{id}/context?app=` — everything at once (project, sop, memory, recentLog, roadmap, boards, `openWork`, connected, git, frappeApps, rust). With `app`, `openWork` has that app's cards, and `cardsWithoutApp` is one line with the open cards that name no app. `&list=1`: the boards without the cards' descriptions, the project without its file tree, code graph and documentation index. `phd_project_context` gives a part of it, sized for one answer (`contextForModel.ts`)
- `GET /api/resources?format=md` → the resource catalogue as one markdown digest (the server no longer writes into any skill folder).
- `GET /api/cloud/status` (admin) → the deployment self-check `{ ok, mode, database, bucket, indexes, checks: [{ id, label, state: ok|warn|fail, detail, fix? }] }` (`fix`, what to do, on every line that is not `ok`; `indexes.missing` is null when nobody could ask the database). It ends 22 seconds after it began. A last line with the id `unasked` names what there was no time for ·
  `POST /api/cloud/setup` (admin) → the same after repairing what it can (bucket folders), without that end ·
  `POST /api/cron/setup` (the same as the one before, bearer `PHD_CRON_SECRET`; the deploy script calls it) → 200, or 503 when a check fails.
  `?scheduled=1` from the script, and from `phdctl restore` on a Mac: the daily call of the clean-up was set up in this run, or the
  data is another one now, so its line waits for the night.
- `GET /api/host` (a signed-in person with admin; a token gets 403 `person_required`) → the machine the dashboard runs on:
  `{ available: true, snapshot: HostSnapshot, sessions: { [pid]: { id, title, status, lastActivityAt } } }`, or
  `{ available: false, reason: "platform" | "sign-in", message }` on Cloud Run, on Windows, and wherever sign-in is not required.
  Never cached (`cache-control: no-store`). Shapes: `src/lib/host/types.ts`. It is not part of the cloud product: on Cloud Run it always answers `available: false`.
- `POST /api/mcp` — Streamable-HTTP MCP (JSON-RPC 2.0, stateless). `initialize`, `tools/list`, `tools/call`, `ping`,
  `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`.
  Revisions `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`; `initialize` answers in the one asked for, else the newest.
  A `MCP-Protocol-Version` header naming any other revision → `400` with `error.data.supported` (no header is fine; a lone
  `initialize` is always negotiated). To a `2025-11-25` client `serverInfo` also carries `description`, `icons` (this origin's
  `/icon1.png`, `/icon2.png`, `/icon.svg`, open without sign-in) and `websiteUrl`.
  Every tool carries a `title` and its `readOnlyHint` / `destructiveHint` / `openWorldHint`. Resources are
  `phd://guide`, `phd://projects/{id}/brief`, `phd://skills/{name}`, `phd://skills/{name}/{+path}`; an unknown
  one is error `-32002` with `data.uri`. Prompts are `use_skill`, `start_work` and `write_skill`. All three only read (`write_skill` gives the method and the template; and the standard to check it against first; the skill is then sent with `phd_publish_skill` as an update request and waits for the owner).
  A call to a tool that adds something counts once: the same call from the same sign-in within 10 minutes gets the first result
  (DocStore `mcpCalls`, one for each such call, expiring). `phd_move_card` names the lane it saw the card in (`from`),
  and a tool that replaces a whole text the version of the one it began with: `phd_update_card` (`bodyVersion`), `phd_update_sop`,
  `phd_update_project`, `phd_set_cheatsheet`, `phd_set_work_prompt` and `phd_set_resource_doc` (`textVersion`). An empty place asks for none.
  `phd_tag_asset` (`tagsVersion`) and `phd_set_palette` (`paletteVersion`) ask only when a tag or a colour that is there would go.
  Unauthenticated → `401` + `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource"`.
  A computer that is marked offline → `403` with a JSON-RPC error under the id of the call, and no `WWW-Authenticate`.

## 8. Removed for good (product decisions — do not re-introduce, do not leave stubs)

1. Mind-map / flows (pages, canvas, routes, store methods, MCP tools, `flows` table usage, `depFlowId`).
2. Project "Structure" tab (`structure`, `/structure` route, `phd_set_structure`).
3. The dedicated Tasks & Issues section: `ProjectItem` (task / issue / improvement), the project
   "Tasks & Issues" tab, `/work`, `/raise`, `/api/items*`, `/api/projects/{id}/items`, `/api/all-work`,
   the items mirrored onto boards, MCP `phd_list_items / phd_raise_item / phd_set_item_status /
   phd_set_item_app / phd_move_item`. **Board cards are the only unit of work.** A card carries
   `kind: "task" | "bug" | null` (see §9). Existing items are MIGRATED onto cards, never dropped.
4. Machine-control panels (they cannot exist on a hosted server and were remote command execution):
   `/ports` + kill-port, the bench command runner and dev-server supervisor (`RunJob`, `BenchServer`,
   `commandJob`, `benchProcess`, `/run`, `/serve`), bench DB credentials (`db-creds`, `DbRootResetHelp`,
   `system/dbReset`), `frappe-preflight`, `FrappeBootstrap`, MCP `phd_serve / phd_serve_status /
   phd_run_status / phd_list_ports / phd_kill_port`.
   KEPT: Frappe *awareness* — per-app scoping (`appRef`), the apps list, app connections.
5. Every SQL backend: SQLite (`sqlite.ts`, `schema.ts`), Postgres / MySQL / MariaDB (`sqlStore.ts`,
   `sqlDialect.ts`, `sqlDriver.ts`), the `pg` / `mysql2` dependencies, `phd.config.json`, the setup
   wizard, the storage / backup settings and the never-implemented `mongodb` / `minio` options.
   **The database is Firestore; files are in Cloud Storage.** `scripts/import-sqlite.mjs` copies an
   old local workspace in, once. *(Amended 27 Dec 2026: **Settings → Backup** is new and not that old
   setting. The owner asked for a downloaded backup on 19 Dec 2026, see ADR-021.)*
6. Server-written key files: `lib/projectKeyFile.ts`, `/api/projects/{id}/keyfile`, the Overview "Write key
   file to folder" row. A device is connected once with `phd login`; a folder is tied to a project with
   `phd link`. (The agent still READS an existing `tpe-api-key.json` so old setups keep working.)
7. Dead code: `/keys` page + `/api/keys*` + `KeysManager` (→ the Access portal), `ActivityBell` + `/api/activity` + `lib/activity.ts`
   (→ the live feed), `config.checkApiToken`, the `mcp` npm script.

## 9. Cards are the only unit of work

```ts
export type CardKind = "task" | "bug";
interface Card { …existing…; kind: CardKind | null }
```
- `POST /api/cards` and `PATCH /api/cards/{id}` accept `kind` (`"task" | "bug" | null`); a kind
  change is written to the card's history (`cardEditNote` → "Edited kind").
- Board UI: a small kind badge on the card (bug = danger tone, task = neutral), a filter
  (All / Tasks / Bugs), kind picker in the card drawer and in "add card".
- MCP: `phd_add_card` takes `kind`; `phd_update_card` (new) can set `kind`, `title`, `body`, `tags`,
  `priority`, `appRef`. The skill tells Claude: every piece of work is a card; tag it bug or task.
- One-time migration (guarded by a `counters` flag, idempotent, runs in `init()`): every
  `project_items` row becomes a card on its project's board — same lane when `column_id` still
  exists on that board; otherwise open → the first lane, closed/resolved → the last lane
  (the "Done" lane). `kind`: task → "task", issue → "bug", improvement → "task" + tag
  `improvement`. `dir_ref` becomes a tag. **The item's `ref` (`task34`, `bug7`, `imp3`) becomes the
  card's `ref`**, so every `#task34` already written in a log, a memory or a note still resolves
  (`resolveRef`). `created_at` is preserved. The `project_items` table is left in place, unread.
- "Open work" everywhere (briefing, project context, home) = cards that are neither in UAT nor in the board's last lane.

## 10. The server never reads the user's machine

The app is hosted; the code is on the user's laptops. Facts about a machine — the code index, git
state, Claude Code sessions, the Frappe apps of a bench, the Rust workspace — are DEVICE DATA:
computed there by the device agent (`phd` CLI and the Claude Code hooks it installs) and pushed
through §5 and §7. The server validates, stores and shows them, always with the device and the
time ("from laptop · 4 min ago").

- No route opens a project folder, runs `git`, or executes a command. Those routes were deleted.
- `project.rootPath` is informational. Each device keeps its own path (`Device.paths[projectId]`).
- Anything that needs the working tree (fetch / pull / push / commit, `bench`, `cargo`) is done by
  Claude in the terminal it already has; the hooks push a fresh snapshot afterwards.
- What the server DOES do on the network: pull requests through the forge API with a stored,
  encrypted credential (`lib/forge.ts`).

## 11. UI direction (the redesign — details in `ui-spec.md`, same folder)

The owner asked for the UI to be fixed and the "AI slop" removed. That means: one restrained
design system applied everywhere (a real type scale, spacing scale and component set instead of
14 ad-hoc font sizes and inline styles), fewer and better-grouped screens, concrete copy (no
slogans, no filler helper paragraphs), keyboard focus states, a responsive shell that works on a
phone, no decorative motion. Every NEW screen is built to `ui-spec.md` from the start.

## 12. Skills library

The full design is `designs/skills-library.md`; the frozen names, limits and pure rules are in
`src/lib/skills/contract.ts`, and where any text and that file differ, the file wins. What binds
the server, the agent and the UI:

- **Where a skill lives.** File bytes under `skills/blobs/<2 hex>/<sha256>`, immutable and shared;
  one manifest per version under `skills/manifests/`; unfinished uploads under `skills/staging/`.
  The skill, its versions and its upload sessions are documents (names in `collections.ts`).
- **Two pointers.** `pending` is the newest version nobody has approved; `published` is the one
  Claude and the devices are given. The OWNER's own upload is published at once unless it carries a
  blocking review flag. Everything else is an update request and waits: a team member's upload, a
  version sent with a token (the owner's own token included), or with `?ai=1`.
- **Only the owner publishes.** `publish`, `reject`, `restore`, `publish-all`, `PATCH` and `DELETE`
  answer a token with 403 `person_required` and a team member with 403 `owner_required`. Each is
  written to the audit log.
- **The standard checks.** A version row carries `flags` (`tools`, `hooks`, `commands`, `secret`
  block one-click publishing; `scripts`, `noindex`, `links` are noted) and `missingLinks` (up to 20
  files SKILL.md or index.md name that are not in the skill). A skill's `pending` carries the
  request's `note`, `from` (`"you"` or `"ai"`) and `changes`, so a list needs no read per skill.
- **Reading.** `GET /api/skills`, `/api/skills/{name}` and under it `manifest`, `file` (with
  `Range`), `text` (by line), `search`, `diff` and `package.zip`: scope `read`. `?published=1`
  narrows a read to published versions; the MCP tools and the agent always send it.
- **Sending.** `POST /api/skills/import` takes a `.zip` in one request. Anything larger opens an
  upload session (`POST /api/skills/uploads`), which answers with the files the bucket lacks; each
  goes either straight to the bucket at a signed address (one file, one exact size, 30 minutes) or
  through the app in parts of 8 MB; `…/commit` checks every file and writes the version. A session
  lasts one hour.
- **Devices.** `POST /api/skills/sync` tells the dashboard what a computer holds and returns what
  it should hold. A computer only ever moves to a published version.
- **MCP.** `phd_list_skills`, `phd_get_skill`, `phd_read_skill_file`, `phd_search_skill`,
  `phd_publish_skill` (saved as a waiting version). A person can also attach a published skill
  (`phd://skills/{name}`) or one of its files, and start the `use_skill` prompt; these serve the
  same published version in the same words as the tools.
- **Limits.** `PHD_SKILLS_MAX_MB` (one version of one skill, default 2000) and
  `PHD_SKILLS_QUOTA_MB` (all skills together, default 20480); the rest are `SKILL_LIMITS`.
