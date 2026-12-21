# Prompt drafts

**Prompt → 2. Request** keeps one draft per dashboard identity, project and app. Parts 1 and 3 still use the project template. Drafts stay out of templates, project context, guest sharing, agent tools and the activity log.

## Saving and recovery

- `usePromptDraft` stages unsent text in browser storage on edit when available. It schedules a write after 400 ms idle or two seconds of continuous typing, and attempts a flush when hidden or leaving. The dashboard acknowledgement clears the pending copy. Browser storage is local to the profile. Avoid sensitive data on shared computers.
- `GET` and `PUT /api/projects/[id]/template/draft?app=…` require a dashboard person. The server checks `x-phd-draft-owner` against the authenticated identity so a stale tab cannot save into a new account. Local mode uses the shared local identity.
- `PUT` accepts `{ text, revision }` up to 120,000 characters. A null revision creates once. Updates use a conditional DocStore patch. Clearing advances the revision so a stale device cannot silently revive old text. Equal retries succeed. A different stale write returns 409 with the current draft for comparison. Choosing the browser copy retries against that revision.
- Focus, reconnect and reopening check for changes. Failed pending saves retry every ten seconds. Only acknowledged changes can be recovered from another device. There is no version history.

## Verification

Run `test/promptDraft.test.ts` and the DocStore conformance suite. Use two browser profiles signed in to the same dashboard account. Check restoration, offline reload, stale edits and clearing. Check that changing projects, apps or users does not carry the draft across.
