# `src/lib/auth/` — who is calling, and what they may do

Every request is answered by one question first: **who is asking?** `src/proxy.ts` asks it once
per request (when sign-in is required), and hands the route handlers a signed answer.

| File | What it decides |
|------|-----------------|
| `policy.ts` | pure rules: which paths are public, read vs write vs admin, cross-site posts, body size limits (unit-tested in `test/authPolicy.test.ts`) |
| `authenticate.ts` | request → `Principal`: a session cookie, or a bearer token |
| `principal.ts` | the `Principal` shape, scopes (`read ⊂ write ⊂ admin`), and the signed header that carries it from the proxy to a route |
| `current.ts` | the same answer for Server Components |
| `signIn.ts` | every way a person gets in: owner claim (setup code), password, Google/GitHub, an invitation; with Firebase keeping the passwords, which account a Firebase sign-in opens (`passwordKeeper`, `signInWithFirebaseGoogle`) |
| `firebase.ts` | Firebase Authentication (`PHD_IDENTITY=firebase`): the Identity Toolkit REST calls on `fetch`, and the ID-token check by Firebase's published rules (RS256, Google's certificates, `aud`, `iss`, `exp`, `iat`, `auth_time`, `sub`). No package. Unit-tested in `test/firebaseAuth.test.ts` |
| `users.ts` · `invites.ts` | people, roles, invitations; which name a person can have (`cleanName`, `nameTaken`, unit-tested in `test/personNames.test.ts`) |
| `sessions.ts` | browser sessions (the cookie holds random bytes; the database only their hash); the lifetime and the per-person limit the owner set (`trimSessions`) |
| `signInSettings.ts` | the owner's sign-in choices (Access → Sign-in): which ways in are on, browsers per person, how long a sign-in lasts; the lock-out rule (unit-tested in `test/signInControls.test.ts`) |
| `signInCheck.ts` | the "Sign-in" line of the self-check (Settings → Cloud), and "Passwords (Firebase)" when Firebase keeps them |
| `endedNotice.ts` | the "you were signed out of N other browsers" notice a sign-in lands with (pure; the page shows it once) |
| `tokens.ts` | API tokens, device tokens, OAuth access/refresh tokens — stored as hashes, listed with last use |
| `oauthServer.ts` · `oauthHttp.ts` | the OAuth 2.1 authorization server: client registration, PKCE code flow, device flow |
| `providers.ts` | "Continue with Google / GitHub" — set up when their client id + secret are in the environment; on unless the owner switched it off |
| `audit.ts` | the audit trail and the attempt counters that throttle guessing |
| `credentialCache.ts` | a 30-second memory of a credential's principal, so a page load is not a dozen lookups |
| `crypto.ts` · `http.ts` | hashing, signing, cookies, the caller's address |
| `clientAddress.ts` | which address a request came from: the right-most `X-Forwarded-For` entry, or, behind a proxy on the same machine, the header named by `PHD_CLIENT_IP_HEADER`, believed only from a loopback connection (rules at the top of the file; `test/clientIp.test.ts`) |

## Rules

- **RULE: a credential is stored only as something that cannot be turned back into it.** Tokens
  and session ids are SHA-256 hashes; passwords are scrypt. The raw value is shown once.
- **Who keeps the passwords: `PHD_IDENTITY`** — `app` (the default: scrypt hashes here) or
  `firebase` (Firebase Authentication of `PHD_FIREBASE_PROJECT`, asked with `PHD_FIREBASE_API_KEY`;
  Google goes through Firebase when `PHD_FIREBASE_GOOGLE=1`). Firebase proves who someone is; the
  app still decides who comes in: sessions, roles, invitations, tokens and MCP sign-in are the app's
  own either way. **RULE: fails closed** — Firebase chosen and not answering refuses a password; an
  old hash here never stands in for it. **RULE: an account is matched by its Firebase uid, then by
  email only when Firebase says the email is verified** (or the password typed is that account's
  own hash here, which then moves to Firebase): a Firebase project shared with another app lets
  anyone sign up there with anyone's address. `deploy/GOOGLE-UTHO.md` is the guide.
- **RULE: a route never authenticates by itself.** It calls `guard()` / `caller()` / `person()`
  from `lib/api.ts`, which read the principal the proxy signed (or, in open local mode, apply the
  local rules). A new route is protected by `policy.ts` before its code runs.
- **RULE: a computer that is marked offline in Devices is told so** (#card1433), and not that its token
  is unknown: signing in again does not help, only Resume does. `principalForToken` knows it and gives
  it no scopes (`paused`). The proxy and `guard()` answer 403 with `DEVICE_PAUSED` (`policy.ts`). Two
  calls get 423 instead: from a 403 on `POST /api/devices` an installed `phd` takes a new device id, and
  from one on `/api/claude/sync` it never offers that session again, also after Resume (tried with 0.3.2
  to 0.3.5). An unknown, expired or revoked token stays 401. A route that looks up the computer named in
  the body, as `phd link` does, answers with the same `DEVICE_PAUSED`: to any other 403 `phd` adds "sign
  in again" (#card1720). `test/devicePause.test.ts` runs it all.
- **RESTRICTION: nothing that manages access is reachable with a bearer token** — tokens, people,
  sessions and settings need a signed-in person (`person()`), so a leaked API token cannot mint
  another one.
- **Modes.** `PHD_MODE=hosted` (set in the container) or `PHD_AUTH=required` → sign-in required.
  Otherwise the dashboard is open on localhost: same-origin browser requests and any bearer token
  the workspace issued are accepted.
- **RULE: without sign-in, the dashboard answers only to private names.** "Same origin" proves
  nothing by itself: a website the owner visits can re-point its own name at 127.0.0.1 (DNS
  rebinding) and its requests arrive same-origin, with no credential to forge. So in the open
  posture the proxy refuses (403) any request whose `Host` — or `X-Forwarded-Host`, or `Origin` —
  is a name someone on the internet could own. Private: an IP address, a one-word name, and names
  under `.localhost`, `.local`, `.test`, `.internal`, `.home.arpa`. The owner adds others with
  `PHD_ALLOWED_HOSTS` (or `PHD_PUBLIC_URL`). The rule is `localRequestOk` in `policy.ts`;
  `test/localHost.test.ts` runs it through the real proxy.
- **RESTRICTION: in the open posture a token is checked by the proxy, not left to the route.**
  Most GET routes never call `guard()` there. Letting a request through because it merely
  CARRIES an `Authorization` header would let a rebound page read everything.
- Secrets (`PHD_SECRET`, OAuth client secrets, `PHD_CRON_SECRET`) are read from the environment at
  their one point of use and never returned by any route.
- **RULE: a throttle reserves before it checks.** `reserveAttempts` (audit.ts) increments first and
  refuses the (limit+1)-th request before any password, code or secret is looked at; a request
  that turns out not to be a guess gives its attempt back. "Read the counter, check, then count"
  lets a parallel burst through. If the store fails part-way, what was already taken is given
  back before the error is rethrown. Per-address keys count an IPv6 caller by its /64
  (`throttleAddress`, http.ts); the audit trail keeps the full address.
- **Password sign-in has a per-ACCOUNT ceiling** (30 failures / 15 min from anywhere), so rotating
  addresses cannot reset the guessing budget. A browser that has signed in to that account before
  (`phd_known` cookie, http.ts) has its own bucket instead, and so does a network where the person
  signed in and is still signed in (`signedInFrom`, sessions.ts; a session records the address it
  signed in from, an IPv6 caller by its /64, and keeps it), so a stranger failing on purpose cannot
  lock the owner's usual browsers and networks out. Other browsers on other networks DO wait: the
  429 (`code: "sign_in_paused"`) says what still works (a browser used before, a network where you
  signed in on another device that is still signed in, Google/GitHub when set up) and how long to
  wait, and the first refusal per window writes `login.paused` ("sign-in paused for <email>") to
  the audit trail. The message is the same for every email, registered or not.
- **RULE: a paused sign-in does the same work for every email.** It looks up the user by email
  and the sessions of the id that email has (`userIdFor`), registered or not. A paused refusal
  costs the caller nothing, so any difference in work could be timed again and again and would
  tell who has an account. `signedInFrom` pages on past expired sessions (up to 500 per field) and
  costs one empty query per field for an address where nobody signed in.
- **RULE: token queries ask for live rows only** (`revokedAt == null`, which `mintToken` writes
  explicitly) and revocation loops until a page comes back short. Dead rows are kept 30 days and
  sort by the token's hash, so a capped query without that filter could be steered past a live
  token. Listings read every live row too (`liveTokens`: pages of 1,000 in document-id order with
  the `afterId` cursor), so nobody's many grants can push someone else's token out of the owner's
  `?all=1` view; past 50,000 live rows a listing says `complete: false`. A listing of N live rows
  costs N reads and needs no composite index.
- **RESTRICTION: a token query has equality filters only.** An `orderBy` or a range on another
  field needs a composite index; until one exists the Firestore adapter answers from every
  equality match in memory, on every page — a walk of N rows would read about N²/1,000 documents.
  A query that must sort (the Sessions list) declares its index in `store/firestore/indexes.ts`.
- **Making live tokens is limited**, so no member can pile up rows that every listing must read:
  API keys 20 new an hour per person and 100 working at once (`POST /api/access/tokens`), device
  approvals 20 an hour per person and 100 working device tokens at once (`POST
  /api/access/device/decision`), consent approvals 20 an hour per person, OAuth refreshes 30 an
  hour per grant. The hour's slot is reserved first; a key or an approval keeps it, and so does
  the 409 at 100 (it reads all the person's tokens of that kind, so asking again must not be free).
- **RULE: ending sessions reaches every row.** `endAllSessions` (sign out everywhere, a password
  change, turning a person off, an owner signing a person out of every browser) loops until a page comes back short; successful sign-ins are not
  throttled, so one capped read could be outnumbered. The Sessions list shows live sessions only,
  most recently used first, and says when there are more than it shows.
- **RULE: a single-use credential is checked again after it is spent.** When the same refresh
  token or authorization code is presented twice at once, the winner reads the use counter again
  once its new pair is written, and revokes the family if the other presentation already
  happened; otherwise the other one's revocation runs late enough to find the new pair. Either
  way neither party keeps a working token (oauthServer.ts `presentedAgain`). The price: a client
  that sends the same refresh token twice at once (two parallel requests that both saw a 401)
  loses its grant and must connect again. An OAuth client must refresh one request at a time.
- **The workspace is claimed** when the claim document exists or an active owner does — never just
  because some user exists. Until then the invitation and allow-list paths admit nobody
  (`not_invited`); only the setup code (password or Google/GitHub) makes the first owner.
- **`safeNext` resolves, it does not pattern-match:** control characters and `\` are refused, the
  rest is parsed the way a browser will parse it, and the result must be a path on this site.

- **RULE: the owner chooses the ways in, and cannot lock themself out.** Access → Sign-in switches
  email and password, Google and GitHub on and off (`settings/signIn`, read through a 15-second
  cache shared by the proxy and the routes). A provider is a way in only when it is set up (client
  id and secret in the environment or the deploy's secret store — never in the database) AND
  switched on; it can be switched on only once set up. `PUT /api/access/sign-in` refuses (409
  `lockout`) a change that leaves no way in that is set up, or none the owner making it can use —
  a password they have, or a provider their account is linked to. If a redeploy later removes the
  last switched-on provider, email and password counts as on again and the self-check warns.
- **RULE: a switched-off way in is refused where people come in** — the login route (403
  `method_off`, before any attempt is counted or anything is read), the provider's start, its
  callback (before the code is traded), and joining by invitation with a password — and again in
  `signIn.ts`. It ends nobody's sign-in: the owner does that under People → Sign-ins.
- **RULE: browsers per person.** "Several at once" is on by default, with no limit. One at a time,
  or a limit of 2 to 50: a new sign-in ends the person's LEAST RECENTLY USED live sessions after
  the new one is written (`trimSessions` reads every row first), and the sign-in says how many
  (`ended`; the landing page shows it once). Device tokens, API tokens and OAuth grants are never
  ended by it.
- **RULE: a sign-in lasts the owner's number of days (1 to 90, 30 to start) from when it was
  made.** The cookie's Max-Age and `expiresAt` are that instant; using a session stamps
  `lastSeenAt` and does not move it (the cookie would not move either). A SHORTER setting ends
  older sessions at once (`findSession` checks `createdAt`); a longer one does not lengthen them.
- **RULE: a person sees and ends only their own sign-ins.** `/api/access/sessions?user=<id>` and
  `/api/access/sessions/{sid}?user=<id>` need the admin permission (403 otherwise, whether the id
  exists or not); without `user`, a session is looked up by the caller's own id.

## Known limits

- **Two refreshes at once end a grant.** Re-use detection cannot tell a thief's refresh from the
  client's own second request, so an OAuth client that refreshes in parallel must connect again.
  Clients should refresh one request at a time. (The phd agent uses the device grant: unaffected.)
- **The password pause can be held.** About 32 wrong passwords per 15 minutes, from 4 addresses
  (or 4 IPv6 /64s), keep password sign-in paused for one account. A browser that signed in to the
  account before, a network where the person signed in and is still signed in, and Google/GitHub
  keep working; a new browser on a new network has to wait until the attack stops. The owner sees one
  `login.paused` line per window (at most 96 a day). Removing the ceiling would leave guessing
  from many addresses with no bound at all.
- **A revoked credential can work for up to 30 seconds** on another server instance (the
  credential cache, `credentialCache.ts`).
- **The Sessions list needs its index.** Until the composite index sessions (userId, expiresAt
  desc) exists — the first minutes after a deploy creates it — each load reads all of the
  person's sessions. Token and app listings need no composite index.
- **A listing stops at 50,000 live rows** and says `complete: false`. Which rows fall past that
  point depends on their document ids (random).
- **A session counts for the network it signed in from**, not the one it is used from now: a
  laptop that signed in at home and is carried to the office does not make the office familiar
  during a pause. The laptop itself still works: it is signed in. The paused message says "a
  network where you signed in".
- **Expired sessions can hide a live one** from `signedInFrom` only past 500 rows from one network
  that the TTL sweep has not removed yet (it removes them within about a day).
- **Two sign-ins at the same moment can end one session too many** under a browser limit: each
  sees the other. Over-ending is the safe side; the person signs in again.
- **A change to the sign-in settings reaches other server instances within 15 seconds**, and a
  browser they already authenticated within 30 more (the credential cache).
- **`signedInFrom` (the password pause's "familiar network") does not apply a shortened
  lifetime**: a session the owner's shorter setting has ended still counts until its stored expiry.
  It changes only which bucket a failed guess is counted in.
- **Each 100 is passed by at most one burst.** 100 working API keys or device tokens is checked
  before the new one is made, so parallel requests at 99 can each pass it, at most 20 an hour.

The wire contract (routes, token formats, flows) is in `docs/cloud-contract.md` §3.
