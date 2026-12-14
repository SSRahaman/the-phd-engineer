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
  lets a parallel burst through. Password sign-in also has a per-ACCOUNT ceiling across all
  addresses; a browser that has signed in to that account before (`phd_known` cookie, http.ts)
  has its own bucket instead, so a stranger failing on purpose cannot lock the owner's browsers out.
- **RULE: token queries ask for live rows only** (`revokedAt == null`, which `mintToken` writes
  explicitly) and revocation loops until a page comes back short. Dead rows are kept 30 days and
  sort by the token's hash, so a capped query without that filter could be steered past a live
  token. OAuth refreshes are throttled per grant (30 an hour).
- **The workspace is claimed** when the claim document exists or an active owner does — never just
  because some user exists. Until then the invitation and allow-list paths admit nobody
  (`not_invited`); only the setup code (password or Google/GitHub) makes the first owner.
- **`safeNext` resolves, it does not pattern-match:** control characters and `\` are refused, the
  rest is parsed the way a browser will parse it, and the result must be a path on this site.

The wire contract (routes, token formats, flows) is in `docs/cloud-contract.md` §3.
