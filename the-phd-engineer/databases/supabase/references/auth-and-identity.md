# Auth & identity (GoTrue)

Auth is a Go microservice (a fork of Netlify **GoTrue**) sitting between external
providers and Postgres. Identities, sessions, and hashed credentials live in a
dedicated **`auth` schema** (isolated from public API exposure, but reachable via FK
constraints and triggers from your tables — e.g. FK to `auth.users(id)`).

## The JWT and its claims

On login GoTrue issues a **JWT** — the cryptographic proof of identity across all
Supabase services. Its payload drives RLS.

| Claim | Meaning | Use |
|---|---|---|
| `sub` | subject | the user's UUID — read via `auth.uid()` in policies. |
| `role` | Postgres role | usually `authenticated` or `anon`; the execution privilege PostgREST assumes. |
| `aal` | Authenticator Assurance Level | `aal1` = password, `aal2` = MFA passed; gate sensitive tables on `aal2` in RLS. |
| `aud` | audience | target platform; mitigates token-replay in OAuth. |

Read claims in SQL with `auth.jwt()` (e.g. `auth.jwt() ->> 'user_role'`), and the
user id with `auth.uid()`.

## OAuth 2.1 / PKCE / OIDC

Supabase implements **OAuth 2.1 with PKCE by default** and can act as an **OpenID
Connect provider**. Third-party apps, AI agents (Model Context Protocol), and
microservices can request **scoped** tokens to act on behalf of a user; the injected
`client_id` claim lets you write RLS that restricts access **per invoking
application** (least privilege by client).

## Enterprise SSO — SAML 2.0

For B2B, integrate enterprise directories (Azure AD, Google Workspace, Okta) via
**SAML 2.0 SSO**: parse the IdP **Metadata XML**, map trust chains to email domains.
Crucially, define **attribute mapping** so GoTrue parses the incoming
`saml:AttributeStatement` (department, clearance, AD groups) into the user's
**`app_metadata`** JSON. Because `app_metadata` is **not client-editable**, it's a
secure, automated foundation for multi-tenant RLS.

## Auth Hooks — programmable auth pipeline

Auth Hooks are **synchronous Postgres functions** GoTrue invokes **inside the auth
transaction** before finalizing an event — no proxy server needed.

The key one is the **Custom Access Token Hook**: arbitrarily modify JWT claims at
issue time. This is the backbone of **scalable RBAC**: instead of a per-request
`JOIN` against `user_roles` on every API call, the hook queries `user_roles` **once
at login**, retrieves the role, and embeds it as a `user_role` claim. Subsequent
requests just read `auth.jwt() ->> 'user_role'` — instant authorization, zero disk
lookup.

**Security (mandatory):** define hook functions in a secure schema, **REVOKE
EXECUTE** from `anon`, `authenticated`, and `public`, and **GRANT** only to the
internal `supabase_auth_admin` role.

## Abuse prevention & rate limits

Public auth endpoints are prime targets (credential stuffing, SMS toll fraud,
enumeration). Built-in throttles: OTP requests default to **60 s per user** and
**~30/hour globally** per project; token refresh and MFA verification are governed by
**IP tracking**.

**Behind a proxy (Cloudflare/app proxy)?** The auth cluster otherwise attributes all
traffic to the proxy IP → global rate limits trip → systemic auth failures. Fix:
enable **IP Address Forwarding** in Auth config, have the proxy propagate the client
IP via `x-forwarded-for`, and configure the SDK to append it (`sb-forwarded-for`).

## Topic-wise official reference URLs

- Auth overview — https://supabase.com/docs/guides/auth
- Auth architecture — https://supabase.com/docs/guides/auth/architecture
- JWTs — https://supabase.com/docs/guides/auth/jwts · JWT fields — https://supabase.com/docs/guides/auth/jwt-fields
- OAuth 2.1 server — https://supabase.com/docs/guides/auth/oauth-server · token security — https://supabase.com/docs/guides/auth/oauth-server/token-security
- SAML SSO — https://supabase.com/docs/guides/auth/enterprise-sso/auth-sso-saml
- Auth Hooks — https://supabase.com/docs/guides/auth/auth-hooks
- Custom claims & RBAC — https://supabase.com/docs/guides/api/custom-claims-and-role-based-access-control-rbac
- Rate limits — https://supabase.com/docs/guides/auth/rate-limits
