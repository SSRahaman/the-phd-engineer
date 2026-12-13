# App hardening: flask-talisman and defense in depth

Deep dive on: flask-talisman's HTTP security headers, the `force_https` local-dev
and load-balancer gotchas, safe CSP rollout, and how app-layer hardening fits
alongside IAP, Binary Authorization, and Cloud Armor on Cloud Run/GKE.

## Contents
- [What flask-talisman does](#what-flask-talisman-does)
- [The upstream moved — verify before you vendor](#the-upstream-moved--verify-before-you-vendor)
- [Full parameter reference](#full-parameter-reference)
- [The force_https local-dev gotcha](#the-force_https-local-dev-gotcha)
- [The force_https load-balancer gotcha](#the-force_https-load-balancer-gotcha)
- [Rolling out a CSP without breaking the app](#rolling-out-a-csp-without-breaking-the-app)
- [Defense in depth beyond headers](#defense-in-depth-beyond-headers)
- [Pitfalls](#pitfalls)

## What flask-talisman does

Talisman is one Flask extension (`Talisman(app)`) that sets a bundle of
security-relevant response headers on every response and enforces a couple of
request-time behaviors: forces HTTPS, sends HSTS, sets a restrictive default
Content-Security-Policy, sets `X-Frame-Options`, and hardens session cookie flags.
It is entirely app-layer — it has no idea what's in front of it (a raw socket, a
load balancer, Cloud Run's edge), which is the source of most of the gotchas below.

```python
from flask import Flask
from flask_talisman import Talisman

app = Flask(__name__)
Talisman(app, force_https=not app.debug,
         content_security_policy={'default-src': "'self'", 'object-src': "'none'"})
```

## The upstream moved — verify before you vendor

Verified via the GitHub API this session: `GoogleCloudPlatform/flask-talisman` shows
`archived: true`, archived by its owner on **2026-04-18**. The `flask-talisman`
package on PyPI (current release **1.1.0** at verification time) now lists its
Homepage as `https://github.com/wntrblm/flask-talisman` — a community fork under the
Winterbloom org that has picked up maintenance. **`pip install flask-talisman` is
still the correct, unchanged package name** — only the canonical source repository
moved. Update any internal docs, vendoring scripts, or dependency-review tooling that
hardcode the `GoogleCloudPlatform/flask-talisman` URL, and don't expect Google to
ship further security fixes to their copy.

## Full parameter reference

Verified against the current (1.1.0) `wntrblm/flask-talisman` README, since that's
now the canonical upstream:

| Parameter | Default | Notes |
|---|---|---|
| `force_https` | `True` | Redirects to HTTPS; **skipped automatically when Flask's `debug` is enabled** |
| `force_https_permanent` | `False` | `301` instead of `302` for the HTTPS redirect |
| `frame_options` | `SAMEORIGIN` | `SAMEORIGIN`, `DENY`, or `ALLOWFROM` |
| `frame_options_allow_from` | `None` | Origin string, only used with `ALLOWFROM` |
| `strict_transport_security` | `True` | Sends the `Strict-Transport-Security` (HSTS) header |
| `strict_transport_security_max_age` | one year (seconds) | How long browsers should remember to force HTTPS for this origin |
| `strict_transport_security_include_subdomains` | `True` | Extends HSTS to subdomains |
| `strict_transport_security_preload` | `False` | Adds `preload`; only set once you've actually submitted to the HSTS preload list |
| `content_security_policy` | `default-src 'self', object-src 'none'` | Dict or string; the main XSS mitigation |
| `content_security_policy_nonce_in` | `[]` | e.g. `['script-src']` — adds a per-request nonce accessible as `{{ csp_nonce() }}` in Jinja |
| `content_security_policy_report_only` | `False` | Report-only mode — send `Content-Security-Policy-Report-Only` instead of enforcing |
| `content_security_policy_report_uri` | `None` | Endpoint the browser POSTs violation reports to |
| `referrer_policy` | `strict-origin-when-cross-origin` | Controls the `Referer` header sent on outbound navigation/requests |
| `permissions_policy` | `{'browsing-topics': '()'}` | The **current** header name; defaults to opting out of the Topics API |
| `feature_policy` | `{}` | The **legacy**, superseded header name — kept only for older-browser back-compat |
| `document_policy` | `{}` | Sets the `Document-Policy` header |
| `session_cookie_secure` | `True` | Adds the `Secure` flag to Flask's session cookie |
| `session_cookie_http_only` | `True` | Adds `HttpOnly` — blocks JS access to the session cookie |
| `session_cookie_samesite` | `Lax` | `Lax` or `Strict` |
| `x_content_type_options` | `True` | Sends `X-Content-Type-Options: nosniff` — blocks MIME-sniffing attacks |
| `x_xss_protection` | `False` | The old `X-XSS-Protection` header — off by default; deprecated, modern browsers ignore it, CSP supersedes it |
| `force_file_save` | `False` | Sends `X-Download-Options: noopen` when enabled |

Note the header-naming history: the W3C draft that defined `Feature-Policy` was
superseded by `Permissions-Policy`. Talisman keeps both parameters — `feature_policy`
for older browsers that never picked up the new header, `permissions_policy` as the
one that matters going forward — and sets both if you configure both.

## The force_https local-dev gotcha

`force_https` defaults to `True`, and Talisman issues a redirect (302 by default) to
the HTTPS version of any plain-HTTP request. Two consequences that catch teams
immediately:

- **A redirect on `POST`/`PUT` silently turns into a `GET`**, dropping the request
  body — so a local `curl -X POST http://localhost:5000/...` against a
  Talisman-protected dev server looks like it "loses" form data rather than failing
  loudly.
- Talisman **explicitly checks Flask's `debug` flag and skips the redirect** when
  debug mode is on — which is convenient for `flask run --debug` but means it's easy
  to end up with `force_https=False` (or equivalently, debug-mode-only enforcement)
  baked into a *shared* config file that later gets deployed to production unchanged.

The safe pattern is to derive `force_https` from environment, not to hardcode
`False` anywhere a production config could inherit it:

```python
Talisman(app, force_https=not app.debug)
# or, more explicitly, keyed off a deploy-time environment variable:
Talisman(app, force_https=os.environ.get("ENV") == "production")
```

## The force_https load-balancer gotcha

This one bites in production, not locally, and is easy to miss in testing because
`flask run` never reproduces it: behind **any** TLS-terminating edge — Cloud Run's
Google Front End, an external Application Load Balancer, a reverse proxy — the
container/backend receives the forwarded request as **plain HTTP**, with the
original scheme carried in a forwarded-proto header, not in the connection Flask
actually sees. If Talisman's `force_https` redirect logic isn't told to trust that
signal, it sees "this request came in over HTTP" on *every single request* — even
ones that were HTTPS all the way to the edge — and issues a redirect to HTTPS, which
the edge then terminates and forwards again as HTTP, which redirects again: a loop,
or at minimum a permanent unnecessary redirect on every request.

Two ways out, and either is legitimate depending on how much you trust the edge:

- Terminate that ambiguity before it reaches Talisman — a `ProxyFix`-style WSGI
  middleware (Werkzeug ships one) that reads the standard forwarded-proto header from
  the edge and rewrites `request.scheme` accordingly, so Flask (and Talisman) see the
  request as HTTPS when it genuinely was at the edge.
- Or simply set `force_https=False` and let the edge be the enforcement point
  instead — legitimate on Cloud Run specifically, since every `*.run.app` URL is
  HTTPS-only by construction (there is no plaintext-HTTP path to the service from the
  public internet at all), so app-layer redirect enforcement is redundant there. HSTS
  (`strict_transport_security`) is still worth keeping on regardless of which option
  you pick — it protects the browser on the *next* visit even if this one somehow
  arrived over HTTP.

Verify whichever forwarded-header contract your specific load balancer/edge actually
sets and which trust mechanism your WSGI stack expects — get this from your current
platform's docs rather than assuming a header name, since it genuinely differs across
front ends and mis-trusting a spoofable header from the wrong hop is its own security
bug.

## Rolling out a CSP without breaking the app

The default `default-src 'self', object-src 'none'` blocks inline `<script>` tags and
`style=""` attributes — which is the point (that's most of what makes CSP an
effective XSS mitigation), but it will break templates that were never written with a
CSP in mind. Roll out in two phases instead of flipping it on cold in production:

1. Ship with `content_security_policy_report_only=True` and
   `content_security_policy_report_uri` pointed at a collector — the browser sends
   violation reports but doesn't block anything yet. Watch reports for a realistic
   traffic window.
2. Fix the real violations (move inline scripts to external files, or adopt
   `content_security_policy_nonce_in=['script-src']` and `{{ csp_nonce() }}` in Jinja
   templates that must stay inline), then flip to enforcing
   (`content_security_policy_report_only=False` or just omit it).

Never respond to a broken CSP by adding `'unsafe-inline'` as a blanket fix — that
removes the exact protection CSP exists to provide and is functionally equivalent to
not having one.

## Defense in depth beyond headers

flask-talisman protects the browser's interpretation of *your own* responses. It says
nothing about who's allowed to reach the app, whether the container running is the
one you actually built, or what happens at the network edge. Layer it with:

- **Identity-Aware Proxy (IAP) for web apps** — an identity-aware gate in front of the
  whole app, independent of anything Flask does. On Cloud Run this is a single flag
  at deploy time (`gcloud run deploy --iap`), authorized via
  `roles/iap.httpsResourceAccessor` on whoever should reach the service — distinct
  from **IAP TCP forwarding** (used for SSH/RDP to a VM; covered in the
  `gcp-compute-networking-devops` skill, not here).
- **Binary Authorization** — verifies the container image itself was built and signed
  by a trusted pipeline before GKE/Cloud Run will run it, using an attestor backed by
  a Cloud KMS signing key (`references/kms-hsm-integrations.md`). Headers can't help
  if the image running isn't the one you think it is.
- **Cloud Armor** — WAF rules, rate limiting, and Adaptive Protection at the load
  balancer, in front of everything, including malformed/oversized requests that never
  need to reach your Flask process at all. Covered in `gcp-compute-networking-devops`.
- **Secret Manager**, not environment variables baked into an image, for anything the
  app needs at runtime (`references/secrets-and-cloudsql-iam.md`) — a hardened HTTP
  response layer doesn't help if the container image itself has a credential baked
  into a layer.

None of these substitute for the others — a CSP doesn't stop an unauthenticated
caller from reaching the app, and IAP doesn't stop XSS within an authenticated
session. Stack them.

## Pitfalls

- **Shipping `force_https=False` (or effectively-off via a shared debug config) to
  production.** Gate it off environment, not a hand-edited default.
- **Redirect loops behind Cloud Run/an external ALB.** The single most common
  "Talisman broke prod" report — the app never sees "HTTPS" the way it expects to;
  either trust the forwarded-proto signal explicitly or let the edge own HTTPS
  enforcement instead.
- **Adding `'unsafe-inline'` to silence CSP violations.** Defeats the header's
  purpose; fix the template (external file or nonce) instead.
- **Enforcing a brand-new CSP without a report-only rollout first.** You will break
  something you didn't anticipate — a third-party widget, an inline analytics
  snippet, a Jinja macro that emits `style=""`.
- **Referencing `GoogleCloudPlatform/flask-talisman` as the live upstream.** It's
  archived (2026-04-18); the package name on PyPI is unchanged, but point
  vendoring/dependency-review tooling at `wntrblm/flask-talisman`.
- **Treating security headers as sufficient on their own.** They're one layer;
  authentication (IAP), image provenance (Binary Authorization), and edge filtering
  (Cloud Armor) are separate, necessary layers Talisman has no visibility into.
