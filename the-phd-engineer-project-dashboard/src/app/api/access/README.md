# /api/access — who and what may reach this workspace

The API behind the **Access** page: tokens, browser sessions, apps connected by OAuth, people,
invitations, the audit trail — plus the two "a person approves a program" decisions
(`oauth/decision` for an MCP client, `device/decision` for `phd login`).

Rules that bind every handler here:

- **A person, never a token.** Every handler here — reads as well as changes — starts with
  `person(req)` (lib/api.ts): a token cannot mint a token, approve a device, grant a consent, or
  change who has access. If a leaked key could create another key, revoking the leaked one would
  not end the incident. Reads are person-only too: browser sessions carry IP addresses, and the
  token / app inventory is not what a read-only key was given for. (Only `GET /api/auth/me` tells
  a token about itself.)
- **Own things by default.** A member sees and revokes their own tokens / sessions / apps, and changes
  the name of their own account (`PATCH users/{id}` with `{ name }` and nothing else, #card1719).
  `?all=1`, `sessions?user=<id>`, people, invitations, the sign-in settings (`sign-in`) and the
  audit trail need the `admin` permission (owners). The same
  holds for devices (`/api/devices/{id}`): a person renames or removes their own, an owner any,
  a device token only itself. The server refuses (403) whoever may not. The Devices page tells
  each `DeviceRow` whose device it is (`userId`), and the row offers Rename / Remove only to its
  owner or a workspace owner (components/devices/canManage.ts `canManageDevice`). A row without
  `userId` still shows both, and the server's answer stands.
- **Removing a device revokes the tokens that are bound to it.** An access key is bound to the first
  computer that signed in with it. Another one that is removed can still come in with that key, so
  the answer names it (`openKey`, `keyThatStays` in lib/devices.ts). When the first one is removed,
  the key goes, and the answer names the computers that are signed out with it (`alsoOut`,
  `signedOutWith`). The page says either in a window. A browser on that computer stays signed in.
- **Lists are complete.** Token and app listings read every live row, not the first page
  (lib/auth/tokens.ts `liveTokens`, N reads for N rows, no composite index needed);
  `complete: false` appears only past 50,000 live rows, and the Tokens and Connected apps tabs
  then say that not every row is listed.
  The Sessions list shows the person's live sessions, most recently used first, with
  `more: true` when there are more than 200; "sign out everywhere" ends every one of them.
- **Revoking reaches every live row.** Token queries ask for `revokedAt == null` and revocation
  loops until nothing is left (lib/auth/tokens.ts), so dead rows can never hide a live one.
  Revoking an OAuth token revokes the token clicked AND its whole grant; Disconnect revokes every
  live token of that app for that person.
- **Guessing is bounded under concurrency.** The device-code lookup / decision and the
  password change reserve an attempt BEFORE checking (`reserveAttempts`, lib/auth/audit.ts).
  Consent approvals (`oauth/decision`) are limited to 20 per person per hour — each one becomes
  a grant that lives up to 60 days; a declined or invalid request is not counted.
- **Only `true` approves and only `false` declines** in `oauth/decision` and `device/decision`. "true" in quotes declined, and the
  code of the computer was used up (#card1797).
- **Making tokens is bounded per person.** `POST tokens`: 20 new API keys an hour (429 with
  `Retry-After`) and 100 working keys at once (409 "You already have 100 API tokens …").
  `POST device/decision`: 20 approvals an hour (429) and 100 working device tokens at once (409
  "You already have 100 devices signed in with phd login …"); declining is never limited. The
  hour's slot is reserved first. A new key or an approval keeps it, and so does the 409 (it reads
  all the person's tokens of that kind, so asking again and again must not be free); a missing
  name or one that is too long, a permission the person does not hold, a code that is not waiting or an error gives it
  back.
- **A name has at most 80 characters**: of a key, a person (also at `/setup` and with an invitation) and a computer that is approved
  here. A longer one is 413, and nothing is made. What a provider or a program sends by itself is still cut.
- **A secret is shown once.** `POST tokens` and `POST invites` return the raw token / link in
  that one response; only a SHA-256 is stored.
- **The last owner is permanent.** The final active owner cannot be demoted, disabled or removed —
  a workspace nobody can administer cannot be recovered from inside the app.
- **Who is removed keeps their name in what they did.** `DELETE users/{id}` writes it into `settings/formerPeople` before the
  account goes (`keepName` in lib/whoDidIt.ts, #card1676).
- **The sign-in settings cannot lock the owner out.** `PUT sign-in` is refused (409 `lockout`)
  when no way in that is set up would stay on, or none the owner making the change can use
  (lib/auth/signInSettings.ts). Switching a way in off ends nobody's sign-in.
- **What is not there is 404.** `DELETE invites/{id}` said "ok" for a wrong id, and the link still let somebody in (#card1797).
  When two owners revoke the same invitation, the page of the second one says so and reads both lists again.
- Everything that changes access writes an audit entry and publishes an `access` live event.

On an open local dashboard (no sign-in) there are no people or sessions: those lists are empty,
and tokens belong to "the workspace".
