# Shipping updates to connected computers

The [release checklist](../../phd%20documentation/dev%20documentation/Releases.md) covers staging, production verification and the final commit. The [computer guide](../../phd%20documentation/user%20documentation/05-connect-mac.md) shows the update notice.

`src/lib/runtime.ts` derives a short release identifier from Cloud Run's `K_REVISION`. The browser compares its boot identifier with the named `release` event of `/api/live`, which it asks for once when the reader comes back to the tab. With live updates on, the same event comes first on the shared stream. Keep release detection on that one route. Each tab handles its own interaction history and reload guard.

`deploy/pack-agent.mjs` produces both the distributable archive and its version manifest. `src/lib/agentDownload.ts` verifies the digest once per server process. Only advertise an upgrade through Connect when the verified package is newer than the device report. Leave installation to the user.
