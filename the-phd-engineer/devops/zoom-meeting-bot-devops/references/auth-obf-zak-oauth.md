# OAuth, OBF, and ZAK — the full authentication lifecycle

There are **four different tokens** in play for a Zoom Meeting SDK bot, and conflating
them is the single biggest source of confusion in this stack. This reference untangles
them, then walks the OAuth flow, minting, and the presence trap end to end.

## Contents
- [The four tokens — do not conflate these](#four-tokens)
- [OAuth scopes (verified)](#scopes)
- [Step 1: the OAuth authorization code flow](#oauth-flow)
- [Step 2: minting ZAK](#zak)
- [Step 3: minting OBF](#obf)
- [Step 4: the SDK Auth JWT — a fifth, unrelated token](#sdk-jwt)
- [Passing tokens into the native SDK join](#native-join)
- [Presence coupling: why OBF sessions die](#presence)
- [Enforcement timeline](#timeline)
- [RTMS sidesteps this entire problem](#rtms-sidestep)
- [Gotchas](#gotchas)
- [Official docs](#docs)

<a id="four-tokens"></a>
## The four tokens — do not conflate these

| Token | Proves | Lifetime | Where it goes |
|---|---|---|---|
| **OAuth access/refresh token** | Your app has a user's consent | Access ~1h, refresh long-lived | Server-side only; used to call the Zoom REST API |
| **ZAK** (Zoom Access Key) | The bot is acting **as** a specific Zoom user | Short-lived, configurable `ttl` | `param.userZAK` (native) / `zak` (Web SDK) |
| **OBF** (On-Behalf-Of) | The app is acting **on the authority of** a user who is live in the meeting | Short-lived, single-use, scoped to one `meeting_id` | `param.onBehalfToken` (native) / `obfToken` (Web SDK) |
| **SDK Auth JWT** | The *app itself* is allowed to use the Meeting SDK at all | You control `exp`/`tokenExp`, minted per session | `AuthContext.jwt_token` → `SDKAuth()` — **every** join needs this, independent of ZAK/OBF |

A fifth token, the **local recording / app-privilege token**, controls raw-data
recording privilege, not join identity — that one belongs in
`raw-media-capture-ffmpeg.md`, not here. Keep "can I join" and "can I record" as two
separate questions; Zoom does.

`zak` and `obfToken` are **mutually exclusive** on a single join call — pick one based
on the decision in `SKILL.md`'s "Auth is the gate" section (ZAK = the bot acts as a
person you control; OBF = the bot acts on an external user's authority).

<a id="scopes"></a>
## OAuth scopes (verified)

| Scope | Grants | Used for |
|---|---|---|
| `user:read:zak` | Read a user's ZAK | Minting ZAK via the unified token endpoint |
| `user:read:token` | Read a user's OBF token | Minting OBF via the unified token endpoint |
| `user:read` / `user:read:admin` | Broad user profile read | The **older** `/users/{userId}/zak` shorthand endpoint some SDKs/Postman collections still document — prefer the scoped `user:read:zak` + unified endpoint below for new builds |

Request only the scope for the token type you actually mint. A bot that only ever
joins within your own account needs neither — no ZAK/OBF is required for same-account
joins.

<a id="oauth-flow"></a>
## Step 1: the OAuth authorization code flow

Both ZAK and OBF require a real user to have authorized your app first. This is
standard OAuth 2.0 authorization code exchange — nothing Zoom-specific except the
token URL:

```bash
# Step 1a: your app redirects the user to Zoom's consent screen
# https://zoom.us/oauth/authorize?response_type=code&client_id={CLIENT_ID}&redirect_uri={REDIRECT_URI}

# Step 1b: exchange the returned `code` for access + refresh tokens
curl -X POST "https://zoom.us/oauth/token" \
  -H "Authorization: Basic $(echo -n '{CLIENT_ID}:{CLIENT_SECRET}' | base64)" \
  -d "grant_type=authorization_code&code={AUTH_CODE}&redirect_uri={REDIRECT_URI}"
```

Response contains `access_token`, `refresh_token`, and `expires_in` (seconds, access
tokens are short-lived — typically ~3600s). Store both server-side, keyed by the
authorizing user's Zoom user ID.

```bash
# Refresh when the access token expires
curl -X POST "https://zoom.us/oauth/token" \
  -H "Authorization: Basic $(echo -n '{CLIENT_ID}:{CLIENT_SECRET}' | base64)" \
  -d "grant_type=refresh_token&refresh_token={REFRESH_TOKEN}"
```

Zoom rotates the refresh token on every use — persist the **new** `refresh_token`
from every refresh response or the next refresh will fail.

<a id="zak"></a>
## Step 2: minting ZAK

```bash
curl -X GET "https://api.zoom.us/v2/users/me/token?type=zak&ttl=7200" \
  -H "Authorization: Bearer {ACCESS_TOKEN}"
# -> { "token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..." }
```

- `me` resolves to whichever user the `ACCESS_TOKEN` belongs to; swap in a specific
  `{userId}` if your app holds tokens for multiple users and needs to mint on behalf
  of a non-caller (admin-level app only).
- `ttl` is in seconds; treat 7200 (2h) as a sane default and re-verify the current
  min/max bounds against your Marketplace app's live API reference before shipping —
  Zoom has iterated ZAK TTL limits across API versions, and an older sibling endpoint
  (`GET /users/{userId}/zak`, scope `user:read`/`user:read:admin`) still circulates in
  community references with a default 5-minute expiry and its own max. **Any Zoom
  account's ZAK works** — it does not need to belong to a meeting participant. Run one
  dedicated service account (e.g. `meeting-bot@yourcompany.com`) and mint ZAKs from it
  for every bot instead of minting per end-user.
- ZAK is **not** presence-coupled: if the token's owner leaves the meeting, a bot
  already connected stays connected.

<a id="obf"></a>
## Step 3: minting OBF

```bash
curl -X GET "https://api.zoom.us/v2/users/{userId}/token?type=onbehalf&meeting_id={meetingId}" \
  -H "Authorization: Bearer {ACCESS_TOKEN}"
# -> { "token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..." }
```

- `{userId}` **must** be a user who authorized your app via the OAuth flow above with
  the `user:read:token` scope, **and who is actually present in the target meeting**
  — minting succeeds independent of presence, but the *join* fails until they're in
  (see [Presence coupling](#presence)).
- `meeting_id` scopes the token to one specific meeting — unlike ZAK, an OBF token is
  not portable across meetings.
- Mint **just-in-time**, immediately before the join call. OBF tokens are short-lived
  and effectively single-use; do not cache and reuse one across multiple join
  attempts beyond the retry window described below.
- You need a way to map "which user is in which meeting" before you can mint —
  typically the Zoom Meetings API (`GET /users/{userId}/meetings`) or your own
  calendar integration (Google Calendar / Outlook invite parsing).

<a id="sdk-jwt"></a>
## Step 4: the SDK Auth JWT — a fifth, unrelated token

Every native-SDK join — regardless of ZAK, OBF, or neither — first authenticates the
**app** with a separate HS256 JWT passed to `SDKAuth()`. This is generated entirely
server-side from your Client ID/Secret and has nothing to do with meeting identity:

```json
{
  "appKey": "{CLIENT_ID}",
  "iat": 1753142400,
  "exp": 1753144200,
  "tokenExp": 1753144200
}
```

Constraints (verified against `developers.zoom.us/docs/meeting-sdk/auth/`):
- `exp` must be **at least `iat` + 1800 seconds** (30 min) and Zoom's docs cap it at
  `iat` + 2 days for the *authorized-token* exp window — mint short-lived in practice
  (minutes, not days) and re-mint per session.
- `tokenExp` has the same 30-minute floor as `exp`.
- Sign with `HS256`, secret = your Client Secret.

This is a **different JWT** from the Web/Component SDK's per-meeting join signature
(which additionally carries `mn` and `role` claims) — native platforms treat `mn`/
`role` as optional since the meeting number is passed separately in `JoinParam`.

```cpp
// AuthServiceEventListener wires the completion callback; join happens on success.
ZOOM_SDK_NAMESPACE::AuthContext ctx;
ctx.jwt_token = generatedJwt.c_str();
m_authService->SetEvent(new AuthServiceEventListener(&OnAuthenticationComplete));
m_authService->SDKAuth(ctx);
```

This matches `zoom/meetingsdk-headless-linux-sample`'s `src/Zoom.cpp` (`m_authService->SDKAuth(param)`
after `param.jwt_token = m_jwt.c_str()`), and the sample's `vcpkg.json` pulls in
`jwt-cpp` specifically so the container can mint this JWT itself from a client
ID/secret passed in at startup — convenient for a sample, but for production keep
Client Secret out of the bot container image and inject it via a secret store /
runtime env var, never bake it into a layer.

<a id="native-join"></a>
## Passing tokens into the native SDK join

Real `JoinParam4WithoutLogin` wiring from `meetingsdk-headless-linux-sample`'s
`src/Zoom.cpp` — this is the exact site where ZAK, OBF, and the local-recording
privilege token converge on one join call:

```cpp
JoinParam joinParam;
joinParam.userType = ZOOM_SDK_NAMESPACE::SDK_UT_WITHOUT_LOGIN;

JoinParam4WithoutLogin& param = joinParam.param.withoutloginuserJoin;
param.meetingNumber = meetingNumber;
param.userName       = userName;
param.psw             = psw;
param.vanityID        = nullptr;
param.customer_key    = nullptr;
param.webinarToken    = nullptr;
param.isVideoOff      = false;
param.isAudioOff      = false;

if (!m_config.zak().empty()) {
    param.userZAK = m_config.zak().c_str();                 // ZAK path
}
if (!m_config.joinToken().empty()) {
    param.app_privilege_token = m_config.joinToken().c_str(); // recording privilege, NOT identity
}
if (!m_config.onBehalfToken().empty()) {
    param.onBehalfToken = m_config.onBehalfToken().c_str();  // OBF path
}

return m_meetingService->Join(joinParam);
```

The sample's CLI mirrors this 1:1 (`Config.cpp`): `-z,--zak`, `-b,--on-behalf`,
`-t,--join-token` (app-privilege/recording token), plus `--client-id`/`--client-secret`
(required, used for the SDK Auth JWT) and `-u,--join-url` or `-m,--meeting-id` +
`-p,--password`. Set exactly one of `--zak`/`--on-behalf` per the mutual-exclusivity
rule above.

Web SDK equivalent (`ZoomMtg.join`):

```javascript
ZoomMtg.join({
  signature: sdkAuthSignature,   // always required, separate from zak/obfToken
  sdkKey: clientId,
  meetingNumber,
  passWord: password,
  userName: "Meeting Bot",
  obfToken,                       // OR zak — never both
  success: () => console.log("joined"),
  error: (err) => console.error(err.errorCode, err.errorMessage),
});
```

<a id="presence"></a>
## Presence coupling: why OBF sessions die

OBF's defining property: **the SDK session is tied to the authorizing user's live
presence in the meeting.**

- Before that user joins, `Join()` fails — repeatedly, if you retry immediately —
  with the native `MEETING_FAIL_AUTHORIZED_USER_NOT_INMEETING` fail code (SDK
  ≥6.6.10) or Web SDK error `4017` ("authorized user not in meeting"). Retry with
  backoff, reusing the **same** minted OBF token; see
  `error-codes-and-reliability.md` for the exact retry pattern — minting a fresh OBF
  token on every retry attempt triggers a fresh authorization email/notification to
  the host on some account configurations, which is both noisy and needless.
- Once joined, if the authorizing user **leaves**, Zoom ends the SDK session — the
  bot is evicted, not merely warned. Treat `MEETING_STATUS_ENDED` (or an RTMS-style
  `STOP_BC_USER_LEFT` if you're mixing paths) as a hard stop for that session, not
  something to reconnect through with the same token.
- Zoom's server-side OBF check verifies more than the raw user ID — it cross-checks
  session/email identity. A Zoom staff response on a 4017 report notes: *"the OBF
  authorization check verifies the complete identity of the authorized user, including
  both user ID and email/session information — not just the user ID alone."* Two
  simultaneous sessions for the same person (e.g. signed into desktop **and** browser
  under different session contexts) can trigger spurious 4017s even though the "right"
  user is technically in the room.

<a id="timeline"></a>
## Enforcement timeline

| Date | What changes |
|---|---|
| Now | JWT signature always required; ZAK optional for same-account joins |
| Nov 8, 2025 | SDK **6.6.10** ships the explicit `MEETING_FAIL_AUTHORIZED_USER_NOT_INMEETING` fail code (previously a bare `MEETING_FAIL_UNKNOWN`) |
| **March 2, 2026** | **Hard enforcement**: any app joining a meeting hosted by an external account must present a valid OBF or ZAK token, or use RTMS instead. Source: `developers.zoom.us/docs/meeting-sdk/obf-faq/` and the transition blog post. |

Community references disagree on whether there's a softer partial-enforcement date in
early/mid-February 2026 (some cite Feb 7, others Feb 23) ahead of the hard March 2
cutover — **this earlier date is not confirmed on the primary OBF FAQ page** as of
this writing and should be re-verified against `developers.zoom.us/docs/meeting-sdk/obf-faq/`
before you rely on it for a rollout plan. The March 2, 2026 hard cutover is confirmed
on the primary FAQ and the official transition blog post independently.

<a id="rtms-sidestep"></a>
## RTMS sidesteps this entire problem

Zoom's own transition blog is explicit that the March 2026 requirement is satisfied by
**"OBF or ZAK tokens, or RTMS."** Because RTMS never joins a meeting as a participant
— Zoom's cloud pushes media to your WebSocket server instead — it is not subject to
the cross-join / anonymous-join checks (4011/4012) or the presence coupling described
above at all. If your use case tolerates RTMS's cost model (paid credits) and can't
justify appearing in the participant roster, it eliminates this entire auth surface —
see `rtms-websocket-streaming.md`.

<a id="gotchas"></a>
## Gotchas

- **`zak` and `obfToken` are mutually exclusive per join** — setting both is
  undefined/rejected behavior, not "OBF wins."
- **One OBF token per SDK session, tied to one user.** If that user needs to be
  swapped mid-session (rare), you must leave and rejoin with a new token for the new
  authorizing user.
- **The SDK Auth JWT is not optional and is not the same as ZAK/OBF.** A bot with a
  perfectly valid OBF token still fails to even initialize if `SDKAuth()` wasn't
  called first with a valid app-level JWT.
- **Publish the app to cross-join.** An unpublished Marketplace app joining an
  external account's meeting hits web error `4011 NOT_ALLOW_CROSS_JOIN` regardless of
  token validity — publishing is a separate gate from OBF/ZAK.
- **Never ship Client Secret in the bot image.** The JWT signing, OAuth exchange, and
  OBF/ZAK minting all belong in a server-side control plane; the container should
  receive only a freshly-minted, short-lived token at launch time (env var or a
  small local hand-off, not baked into the image or committed config).

<a id="docs"></a>
## Official docs

- OBF FAQ — https://developers.zoom.us/docs/meeting-sdk/obf-faq/
- OBF transition announcement — https://developers.zoom.us/blog/transition-to-obf-token-meetingsdk-apps/
- Meeting SDK authentication (SDK Auth JWT claims) — https://developers.zoom.us/docs/meeting-sdk/auth/
- Zoom OAuth — https://developers.zoom.us/docs/integrations/oauth/
- Headless Linux sample (real join/auth wiring) — https://github.com/zoom/meetingsdk-headless-linux-sample
