# Dashboard and agent releases

## What reaches each device

The dashboard receives the serving revision on the existing authenticated `/api/live` stream. A tab compares it with the revision it loaded. Hidden tabs disconnect and check on return. Visible streams reconnect after about nine minutes. The check adds no polling. For the first rollout, users with earlier code must reload those tabs once.

Only an untouched visible tab without an editor, focused input, dialog or busy state can reload automatically. The session guard prevents rapid reloads. Other tabs offer **Reload dashboard** so the user can save first. The board **Refresh** button fetches board data independently.

Agents are user-installed. Devices and Connect compare the last reported stable version with the package served by the dashboard. Offer an update only to someone who can manage the device. Offline reports can be stale. The next registration refreshes the version. Leave the receiver and background sync preference alone.

## What an agent update changes on a computer

Two copies of the agent live on a computer. npm installs the `phd` command in `~/.local`. `phd setup` copies the same package to `~/.claude/skills/the-phd-engineer`, where Claude Code reads the skill and runs the hooks. Devices shows the version of the copy that reported last, which is normally the hooks' copy.

The install command on Connect ends with `phd setup --update` (`src/lib/agentInstall.ts`). It serves a first install and an update.

| On the computer | What `phd setup --update` does |
| --- | --- |
| A skill copy from an earlier release | Copies this release over it. Files of the person's own stay. |
| Hooks written by `phd setup` | Adds events that are new in this release. Hooks that call an older separate install move to the updated copy. |
| Design skills that `phd setup` installed | Refreshes the ones still there and keeps files the person added. A removed one stays removed. |
| A copy from a newer release | Leaves the copy and its hooks as they are and says so. |
| A link, for the whole folder or for something inside it | Leaves it as it is and names it. |
| A copy that is only the skill | Updates the skill. Adds no hooks and no dashboard tools. |
| No skill copy and no hooks | Changes nothing. Prints the sign-in and setup commands. |

It then reports the version to Devices, if the computer is signed in. It never registers the MCP server, signs in, links a project or starts background sync. `phd doctor` reports a skill copy or hooks that are behind and gives the same command as the fix.

`skillInstall` builds the skill-only command. It needs curl and tar, uses the same 15-minute download pass and writes only to the skill folder. It leaves out `.claude-plugin`, `.mcp.json` and `hooks`. Claude Code loads a skills folder with those files as a plugin, and its hooks send prompts and conversations once the computer is signed in. The packaged download leaves out the reference books in `books/`. A computer that already has them keeps them.

Tests: `test/setup.test.mjs` in the agent and `test/agentInstall.test.ts` in the dashboard, which runs the commands exactly as Connect shows them.

## Project SOP distribution

The project briefing and the context snapshot share `sopMarkdown` and `sopHash`. The agent calls `applySop` when linking, on session start and when receiving verified project context. Compare the generated `.phd/SOP.md` with the briefing. Only linked checkouts receive that project’s SOP. Device registration alone does not establish a project link.

`SKILL_RULE` in `src/lib/standingRules.ts` tells Claude what to do on a computer that has the project but not the skill. The hash covers the project name, the steps and every standing rule, so a change to one writes `.phd/SOP.md` once more in each linked checkout at its next session. Commit that file in each repository. `test/standingRules.test.ts` holds the expected hash, so this cannot happen by accident.

An enabled receiver checks linked projects roughly once a minute. With the receiver paused, `phd context pull` inside a linked Git checkout receives the current rules and documentation once. Use a fresh Claude Code session to load them. Never assume a device has applied a release solely because a user is logged in.

## Verify each release

1. Run the affected tests and production build. For changes to the installed agent, increment its package version and test the distribution.
2. From the dashboard folder, run `node deploy/pack-agent.mjs` before a source deployment. Check that `gcloud meta list-files-for-upload .` includes both `server/phd-agent.tgz` and `server/phd-agent.tgz.json`. The manifest contains the version and SHA-256 of the package. A missing or mismatched manifest suppresses update offers.
3. For an authorized deployment, stage a revision without traffic. Compare runtime and scaling settings with the serving revision. Check access controls, the served package, a release event, board updates and saved drafts. Confirm the manual notice with older, current and newer agent versions.
4. Move traffic after the candidate passes. Repeat the checks on the production URL. Verify the Guide and synced documentation. Commit the reviewed changes and log the revision, test results and commit ID. Leave acceptance to the owner.
