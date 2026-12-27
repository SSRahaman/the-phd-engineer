# GitHub credential health

## Verification and identity

The server sends the decrypted credential to the pinned GitHub API origin via `forgeUser`. The check reads `GET /user` and normalizes the `GitHub-Authentication-Token-Expiration` response header to UTC. A saved GitHub ID takes precedence over the legacy username comparison. A successful check verifies the account identity. Repository permissions are checked separately when linking or updating access.

`saveGithubCredential` validates replacements before updating the existing record. Only a completed save seeds the new status. A trial check leaves both the credential and its status untouched. Project assignments keep the same credential ID.

A replacement is accepted only when it can still read every repository the account works on: those of projects and those of single apps of a bench (`accountsInUse` in `src/lib/appAccounts.ts`).

## State and refresh

- `src/lib/githubHealth.ts` stores one status per credential in settings. A fingerprint of the sealed ciphertext prevents reuse across rotations. Status checks leave the project usage timestamp alone.
- A passed deadline means expired. A rejected key or identity mismatch means invalid. Network errors, missing verification data and rate limits mean unknown. An earlier known date survives a failed check of that same key. Missing dates never produce a guessed deadline.
- `GET /api/settings/forge/status` requires a dashboard administrator. It checks stale saved GitHub credentials at most four at a time. Successful and invalid checks are cached for 6 hours. Unknown checks retry after 15 minutes on the next request. `POST` with a saved ID forces a same-origin check for one entry.
- The owner dashboard requests statuses when opened, when the tab becomes visible and hourly while visible. It checks the 7-day reminder window locally every minute when a date is present.
- `GET /api/agent/github-reminders` returns only upcoming UTC dates to an authenticated, paired owner device. The registered token and owner must match and the device must be online. No credential identifiers, account names, token fragments or full vault results are returned. The local helper `deploy/github-reminders.mjs` makes a read-only request using the saved device configuration and a matching HTTPS origin.

## Regression checks

Run `node --import ./test/resolve-ts.mjs --test test/firebaseAuth.test.ts test/secForge*.test.ts` in the dashboard. Fixtures cover date parsing, the exact reminder boundary, missing expiry, revocation, outages, device restrictions and replacement. On desktop and mobile verify that **Review Git credentials** opens the saved accounts, **Check status** refreshes the selected entry, and **Update access** retains assigned projects.
