# Dashboard and agent releases

## What reaches each device

The dashboard receives the serving revision on the existing authenticated `/api/live` stream. A tab compares it with the revision it loaded. Hidden tabs disconnect and check on return. Visible streams reconnect after about nine minutes. The check adds no polling. For the first rollout, users with earlier code must reload those tabs once.

Only an untouched visible tab without an editor, focused input, dialog or busy state can reload automatically. The session guard prevents rapid reloads. Other tabs offer **Reload dashboard** so the user can save first. The board **Refresh** button fetches board data independently.

Agents are user-installed. Devices and Connect compare the last reported stable version with the package served by the dashboard. Offer an update only to someone who can manage the device. Offline reports can be stale. The next registration refreshes the version. Leave the receiver and background sync preference alone.

## Project SOP distribution

The project briefing and the context snapshot share `sopMarkdown` and `sopHash`. The agent calls `applySop` when linking, on session start and when receiving verified project context. Compare the generated `.phd/SOP.md` with the briefing. Only linked checkouts receive that project’s SOP. Device registration alone does not establish a project link.

An enabled receiver checks linked projects roughly once a minute. With the receiver paused, `phd context pull` inside a linked Git checkout receives the current rules and documentation once. Use a fresh Claude Code session to load them. Never assume a device has applied a release solely because a user is logged in.

## Verify each release

1. Run the affected tests and production build. For changes to the installed agent, increment its package version and test the distribution.
2. From the dashboard folder, run `node deploy/pack-agent.mjs` before a source deployment. Check that `gcloud meta list-files-for-upload .` includes both `server/phd-agent.tgz` and `server/phd-agent.tgz.json`. The manifest contains the version and SHA-256 of the package. A missing or mismatched manifest suppresses update offers.
3. For an authorized deployment, stage a revision without traffic. Compare runtime and scaling settings with the serving revision. Check access controls, the served package, a release event, board updates and saved drafts. Confirm the manual notice with older, current and newer agent versions.
4. Move traffic after the candidate passes. Repeat the checks on the production URL. Verify the Guide and synced documentation. Commit the reviewed changes and log the revision, test results and commit ID. Leave acceptance to the owner.
