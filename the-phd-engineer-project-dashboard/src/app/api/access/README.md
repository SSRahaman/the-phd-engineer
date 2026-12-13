# /api/access — who and what may reach this workspace

The API behind the **Access** page: tokens, browser sessions, apps connected by OAuth, people,
invitations, the audit trail — plus the two "a person approves a program" decisions
(`oauth/decision` for an MCP client, `device/decision` for `phd login`).

Rules that bind every handler here:

- **A person, never a token.** Each mutation starts with `person(req)` (lib/api.ts): a token
  cannot mint a token, approve a device, grant a consent, or change who has access. If a leaked
  key could create another key, revoking the leaked one would not end the incident.
- **Own things by default.** A member sees and revokes their own tokens / sessions / apps.
  `?all=1`, people, invitations and the audit trail need the `admin` permission (owners).
- **A secret is shown once.** `POST tokens` and `POST invites` return the raw token / link in
  that one response; only a SHA-256 is stored.
- **The last owner is permanent.** The final active owner cannot be demoted, disabled or removed —
  a workspace nobody can administer cannot be recovered from inside the app.
- Everything that changes access writes an audit entry and publishes an `access` live event.

On an open local dashboard (no sign-in) there are no people or sessions: those lists are empty,
and tokens belong to "the workspace".
