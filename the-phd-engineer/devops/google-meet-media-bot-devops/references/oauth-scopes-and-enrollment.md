# OAuth scopes, auth model, and Developer Preview enrollment

Getting Meet integrations into production is as much an **authorization and enrollment**
project as a code project. Two things sink teams: choosing the wrong auth model
(service account where only user-auth works) and underestimating **restricted-scope
verification**. This reference is the map through both.

## Contents
- [Scope reference (verified)](#scopes)
- [Which scopes per path](#per-path)
- [Auth model: user-auth only, DWD as impersonation](#auth-model)
- [`meetings.space.created` is principal-scoped](#principal)
- [Developer Preview enrollment (Media API)](#enrollment)
- [Verification & consent-screen effort](#verification)
- [Getting a token to test](#token)
- [Official docs](#docs)

<a id="scopes"></a>
## Scope reference (verified 2026-07-17)

| Scope | Grants | Sensitivity |
|---|---|---|
| `https://www.googleapis.com/auth/meetings.space.settings` | Edit/view Meet call settings (incl. **auto-artifact** config) | **Non-sensitive** |
| `https://www.googleapis.com/auth/meetings.space.created` | Create/modify/read metadata for spaces **your app created** (principal-scoped) | **Sensitive** |
| `https://www.googleapis.com/auth/meetings.space.readonly` | Read metadata about **any** space the user can access | **Sensitive** |
| `https://www.googleapis.com/auth/meetings.conference.media.readonly` | Media API: capture real-time **audio+video** | Restricted (preview) |
| `https://www.googleapis.com/auth/meetings.conference.media.audio.readonly` | Media API: **audio only** | Restricted (preview) |
| `https://www.googleapis.com/auth/meetings.conference.media.video.readonly` | Media API: **video only** | Restricted (preview) |
| `https://www.googleapis.com/auth/drive.readonly` | Download recording MP4 / transcript Doc from Drive | **Restricted** |
| `https://www.googleapis.com/auth/drive.meet.readonly` | View **only** Drive files created/edited by Meet (narrower) | **Restricted** |

Prefer the **narrowest** scope that works — `drive.meet.readonly` over `drive.readonly`
if you only touch Meet-generated files; an `.audio.readonly`/`.video.readonly` media
scope if you don't need both tracks.

<a id="per-path"></a>
## Which scopes per path

**Path 1 — REST artifacts (no bot):**

- Read spaces/records/artifacts: **`meetings.space.readonly`** (any accessible space) or
  **`meetings.space.created`** (only spaces your app made).
- Pre-enable recording/transcription: **`meetings.space.settings`**.
- Download the file bytes: **`drive.readonly`** (or `drive.meet.readonly`). The Meet
  API only returns Drive/Docs **ids and URIs** — never the content.

**Path 2 — Media API (WebRTC):**

- Broker the connection: **`meetings.conference.media.readonly`** (or the audio-only /
  video-only variants).
- Read roster/space metadata to negotiate: **`meetings.space.readonly`** as well.

<a id="auth-model"></a>
## Auth model: user-auth only, DWD as impersonation

The Meet REST API is **user-authentication only** — there is **no** pure service-account
flow where a service account acts as itself. Two legitimate patterns:

1. **3-legged OAuth** — a real user consents; you act as that user. Correct for
   consumer apps and single-workspace tools.
2. **Domain-wide delegation (DWD)** — a service account **impersonates** a user in a
   Workspace domain. This *is* considered user authentication (the request runs as the
   impersonated user), so it's the way to run unattended/backend Meet automation across
   an org. Configure DWD in the Admin console and grant the exact scopes to the service
   account's client id.

```python
# Domain-wide delegation: service account impersonating a user (backend automation)
from google.oauth2 import service_account

SCOPES = [
    "https://www.googleapis.com/auth/meetings.space.readonly",
    "https://www.googleapis.com/auth/drive.readonly",
]
creds = service_account.Credentials.from_service_account_file(
    "sa.json", scopes=SCOPES,
).with_subject("organizer@your-domain.com")   # the user being impersonated
```

<a id="principal"></a>
## `meetings.space.created` is principal-scoped — the silent-empty trap

`meetings.space.created` only grants access to spaces the **token's own principal**
created. Under a service account **without** DWD, calls **silently return empty or
partial results** — no error, just nothing. Symptoms: "my `conferenceRecords.list`
returns `[]` even though the meeting happened." Fixes:

- Use **`meetings.space.readonly`** to read spaces the impersonated user can access, or
- Ensure the **space was created by the same principal**, or
- Use **DWD** so the request runs as a user who owns/attends the space.

<a id="enrollment"></a>
## Developer Preview enrollment (Media API only)

The **Meet Media API is in Developer Preview**, gated by the **Google Workspace
Developer Preview Program**. The hard requirement: the **Cloud project**, the **OAuth
principal**, **and every participant in the conference** must be enrolled. Practical
consequences:

- You **cannot** point the Media API at a call with **external/unenrolled guests**
  today — the connection is refused. Plan pilots inside one enrolled workspace.
- Enroll the project and the identities you'll test with **before** writing code, or
  `connectActiveConference` returns 403 regardless of correct SDP/scopes.
- The REST API (Path 1) is **GA** and needs **no** preview enrollment — another reason
  to prefer it unless you truly need in-call media.

Admins can also govern this from the Workspace side ("Control Media API access in Google
Meet"), so a correct app can still be blocked by admin policy — check with the domain
admin.

<a id="verification"></a>
## Verification & consent-screen effort

Google classifies scopes by sensitivity, and that dictates the OAuth **verification**
you must pass before the consent screen works for users outside your project:

- **Non-sensitive** (`meetings.space.settings`) — basic verification.
- **Sensitive** (`meetings.space.readonly`, `meetings.space.created`) — **additional app
  verification** (brand review, scope justification).
- **Restricted** (`drive.readonly`, `drive.meet.readonly`) — **full restricted-scope
  verification** and, if you store/transmit Drive data server-side, a likely
  **third-party security assessment (CASA)**. Budget **weeks**, and prefer
  `drive.meet.readonly` to shrink the review surface.

Until verified, keep the app in **testing** with allow-listed test users.

<a id="token"></a>
## Getting a token to test

For quick manual tests, mint a token with the **OAuth 2.0 Playground** (select the Meet
+ Drive scopes, authorize as the organizer, exchange for an access token) and pass it to
the reference clients:

```bash
# C++ reference client (headless media worker)
./meet_media_cli --meeting_space_id=abc-defg-hij --oauth_token="$ACCESS_TOKEN"
```

Use the **same Google account that started/owns the meeting**, and (for the Media API)
an **enrolled** account. For anything beyond a test, use a proper OAuth flow or DWD —
Playground tokens are short-lived.

<a id="docs"></a>
## Official docs

- Meet REST API auth — https://developers.google.com/workspace/meet/api/guides/authenticate-authorize
- Meet Media API get-started (scopes, enrollment) — https://developers.google.com/workspace/meet/media-api/guides/get-started
- Control Media API access (admin) — https://knowledge.workspace.google.com/admin/meet/control-media-api-access-in-google-meet
- Workspace Developer Preview Program — https://developers.google.com/workspace/preview
- OAuth scopes & verification — https://developers.google.com/identity/protocols/oauth2/scopes and https://support.google.com/cloud/answer/13463073
- Domain-wide delegation — https://developers.google.com/workspace/guides/create-credentials#optional_set_up_domain-wide_delegation_for_a_service_account
