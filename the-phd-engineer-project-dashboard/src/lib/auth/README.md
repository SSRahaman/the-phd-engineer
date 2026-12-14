# `src/lib/auth/` — who is calling, and what they may do

Every request is answered by one question first: **who is asking?** `src/proxy.ts` asks it once
per request (when sign-in is required), and hands the route handlers a signed answer.

| File | What it decides |
|------|-----------------|
| `policy.ts` | pure rules: which paths are public, read vs write vs admin, cross-site posts, body size limits (unit-tested in `test/authPolicy.test.ts`) |
| `authenticate.ts` | request → `Principal`: a session cookie, or a bearer token |
| `principal.ts` | the `Principal` shape, scopes (`read ⊂ write ⊂ admin`), and the signed header that carries it from the proxy to a route |
| `current.ts` | the same answer for Server Components |
| `signIn.ts` | every way a person gets in: owner claim (setup code), password, Google/GitHub, an invitation |
| `users.ts` · `invites.ts` | people, roles, invitations |
| `sessions.ts` | browser sessions (the cookie holds random bytes; the database only their hash) |
| `tokens.ts` | API tokens, device tokens, OAuth access/refresh tokens — stored as hashes, listed with last use |
| `oauthServer.ts` · `oauthHttp.ts` | the OAuth 2.1 authorization server: client registration, PKCE code flow, device flow |
| `providers.ts` | "Continue with Google / GitHub" — on only when their client id + secret are set |
| `audit.ts` | the audit trail and the attempt counters that throttle guessing |
| `credentialCache.ts` | a 30-second memory of a credential's principal, so a page load is not a dozen lookups |
| `crypto.ts` · `http.ts` | hashing, signing, cookies, the caller's address |

## Rules

- **RULE: a credential is stored only as something that cannot be turned back into it.** Tokens
  and session ids are SHA-256 hashes; passwords are scrypt. The raw value is shown once.
- **RULE: a route never authenticates by itself.** It calls `guard()` / `caller()` / `person()`
  from `lib/api.ts`, which read the principal the proxy signed (or, in open local mode, apply the
  local rules). A new route is protected by `policy.ts` before its code runs.
- **RESTRICTION: nothing that manages access is reachable with a bearer token** — tokens, people,
  sessions and settings need a signed-in person (`person()`), so a leaked API token cannot mint
  another one.
- **Modes.** `PHD_MODE=hosted` (set in the container) or `PHD_AUTH=required` → sign-in required.
  Otherwise the dashboard is open on localhost: same-origin browser requests and any bearer token
  the workspace issued are accepted.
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
  (`phd_known` cookie, http.ts) has its own bucket instead, so a stranger failing on purpose cannot
  lock the owner's usual browsers out. Other browsers DO wait: the 429 (`code: "sign_in_paused"`)
  says what still works (a browser used before, Google/GitHub when set up) and how long to wait,
  and the first refusal per window writes `login.paused` ("sign-in paused for <email>") to the
  audit trail. The message is the same for every email, registered or not.
- **RULE: token queries ask for live rows only** (`revokedAt == null`, which `mintToken` writes
  explicitly) and revocation loops until a page comes back short. Dead rows are kept 30 days and
  sort by the token's hash, so a capped query without that filter could be steered past a live
  token. Listings read every live row too (`liveTokens`: one page, then a walk in `tid` order),
  so nobody's many grants can push someone else's token out of the owner's `?all=1` view; past
  50,000 live rows a listing says `complete: false`. OAuth refreshes are throttled per grant
  (30 an hour); consent approvals per person (20 an hour).
- **RULE: ending sessions reaches every row.** `endAllSessions` (sign out everywhere, a password
  change, turning a person off) loops until a page comes back short; successful sign-ins are not
  throttled, so one capped read could be outnumbered. The Sessions list shows live sessions only,
  most recently used first, and says when there are more than it shows.
- **RULE: a single-use credential is checked again after it is spent.** When the same refresh
  token or authorization code is presented twice at once, the winner reads the use counter again
  once its new pair is written, and revokes the family if the other presentation already
  happened; otherwise the other one's revocation runs late enough to find the new pair. Either
  way neither party keeps a working token (oauthServer.ts `presentedAgain`).
- **The workspace is claimed** when the claim document exists or an active owner does — never just
  because some user exists. Until then the invitation and allow-list paths admit nobody
  (`not_invited`); only the setup code (password or Google/GitHub) makes the first owner.
- **`safeNext` resolves, it does not pattern-match:** control characters and `\` are refused, the
  rest is parsed the way a browser will parse it, and the result must be a path on this site.

The wire contract (routes, token formats, flows) is in `docs/cloud-contract.md` §3.
