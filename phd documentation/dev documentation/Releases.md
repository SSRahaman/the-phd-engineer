# Dashboard and agent releases

## What reaches each device

A tab learns which revision is serving when its reader comes back to it: it asks the authenticated `/api/live` once, at most every 30 seconds, and the server answers with the revision and hangs up. It compares the answer with the revision it loaded. A tab nobody returns to asks for nothing.

A tab opened before live updates were turned off still expects a stream. Its first request gets the revision, so it shows the update notice. The browser then reconnects by itself with `Last-Event-ID: off` and gets a 204, the one answer after which an `EventSource` stops trying. Keep both answers in `src/app/api/live/route.ts`.

### Live updates are off by default

| `PHD_LIVE_UPDATES` | An open, visible tab |
| --- | --- |
| not set, or anything but `1` | Holds no connection. Pages are read again when the reader comes back, after the reader's own changes, and on **Refresh** |
| `1` | Holds one stream open and changes by itself. The **Live** dot is shown |

**Why.** Cloud Run bills an instance for as long as a request is open. On 23 December 2026 a request was open for 15.8 hours with the stream and for 0.5 hours without it. Each change also made every open board read all its cards again. The owner turned the feature off that day.

**To turn it on again,** set the variable on the server and restart it. On Cloud Run: `gcloud run services update phd-engineer --region REGION --update-env-vars PHD_LIVE_UPDATES=1`. `deploy.sh` keeps it on later deployments. It suits a server that costs the same whether it is busy or not.

The server still publishes change events to its own instances. Search and the file totals use them to drop what they hold in memory. `test/liveUpdates.test.ts` holds these rules.


Only an untouched visible tab without an editor, focused input, dialog or busy state can reload automatically. The session guard prevents rapid reloads. Other tabs offer **Reload dashboard** so the user can save first. The board **Refresh** button fetches board data independently.

A page reads itself again when its reader comes back (`LiveRefresh`), but not while someone may be writing (`mayBeWriting` in `src/lib/useLive.ts`). After a release Next answers that request by loading the whole page. Until 24 December 2026 that took the text out of an open editor 0.3 seconds after the notice appeared. To check it: open a card, choose **Edit** and type, stay in another tab for more than 30 seconds while a release goes live, and come back. The text is still there, with the notice above it.

The read that was held back is owed: `LiveRefresh` makes it as soon as the person goes to another tab of the page or closes the card. Without that, **Overview** showed the project as it was before, and an edit there put old words back over newer ones (#card1430). The project form sends only the fields the person changed (`src/lib/changedFields.ts`), so an old form leaves the others alone. With them goes what each was when the person began (`was`). When one holds other words by now, nothing is saved, and the person chooses between the two texts (#card1562, `test/projectForm.test.ts`). A tab of a release before sends no `was` and is served as before.

Agents are user-installed. Devices and Connect compare the last reported stable version with the package served by the dashboard. Offer an update only to someone who can manage the device. Offline reports can be stale. The next registration refreshes the version. The choice of background sync belongs to the person, so leave it alone. Agent 0.3.6 made one exception, once: it switches off what an older release had switched on by itself ([Documentation sync](Documentation%20sync.md#who-asks-and-when)).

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
| Background sync that a release before 0.3.6 ran without being asked | Switches it off and says so once, with the command that switches it on. What a person chose stays. |
| No skill copy and no hooks | Changes nothing. Prints the sign-in and setup commands. |
| A folder that is linked to a project | Sends what the dashboard does not have of it: a bench that changed, and the code index as this release reads it. One line says what was sent, or why nothing was. Nothing in the folder is changed ([Linking a folder](Linking%20a%20folder.md#a-bench-reports-itself)). |

It then reports the version to Devices, if the computer is signed in. It never registers the MCP server, signs in, links a project or starts background sync. `phd doctor` reports a skill copy or hooks that are behind and gives the same command as the fix.

`skillInstall` builds the skill-only command. It needs curl and tar, uses the same 15-minute download pass and writes only to the skill folder. It leaves out `.claude-plugin`, `.mcp.json` and `hooks`. Claude Code loads a skills folder with those files as a plugin, and its hooks send prompts and conversations once the computer is signed in. The packaged download leaves out the reference books in `books/`. A computer that already has them keeps them.

Tests: `test/setup.test.mjs` in the agent and `test/agentInstall.test.ts` in the dashboard, which runs the commands exactly as Connect shows them.

## Project SOP distribution

The project briefing and the context snapshot share `sopMarkdown` and `sopHash`. The agent calls `applySop` when linking, on session start and when receiving verified project context. Compare the generated `.phd/SOP.md` with the briefing. Only linked checkouts receive that project’s SOP. Device registration alone does not establish a project link.

`SKILL_RULE` in `src/lib/standingRules.ts` tells Claude what to do on a computer that has the project but not the skill. The hash covers the project name, the steps and every standing rule, so a change to one writes `.phd/SOP.md` once more in each linked checkout at its next session. Commit that file in each repository. `test/standingRules.test.ts` holds the expected hash, so this cannot happen by accident.

The next Claude Code session in a linked checkout receives the current rules and pages. It also sends what a newer agent reads differently: the report of a bench and the code index. `phd context pull` inside the checkout does it at once. Where a person switched background sync on, the computer looks for them every minute. Use a fresh Claude Code session to load them. Never assume a device has applied a release solely because a user is logged in.

## Verify each release

1. Run the affected tests and production build. For changes to the installed agent, increment its package version and test the distribution. When only its README files changed, the version stays: an offer would send people through an update that changes nothing on their computer.
2. From the dashboard folder, run `node deploy/pack-agent.mjs` before a source deployment. Check that `gcloud meta list-files-for-upload .` includes both `server/phd-agent.tgz` and `server/phd-agent.tgz.json`. The manifest contains the version and SHA-256 of the package. A missing or mismatched manifest suppresses update offers.
3. For an authorized deployment, stage a revision without traffic. Compare runtime and scaling settings with the serving revision. Check access controls, the served package, a release event, board updates and saved drafts. Confirm the manual notice with older, current and newer agent versions.
4. Move traffic after the candidate passes. Read [Two releases at one moment](#two-releases-at-one-moment) first, above all before you send traffic back to an older release. End with `gcloud run services update-traffic SERVICE --to-latest`. A revision that is staged without traffic, or named with `--to-revisions`, fixes the traffic to one version, and then the next `./deploy/deploy.sh` makes a version that nobody gets. Repeat the checks on the production URL. Verify the Guide and synced documentation. Commit the reviewed changes and log the revision, test results and commit ID. Leave acceptance to the owner.

## Two releases at one moment

A server keeps lists in memory and asks only for what was written since (`Database reads.md`). It sees that by a time, `_at`, which every release since 24 Dec 2026 writes. So a candidate may show boards and lists while the live release works, and traffic can move without a wait.

- **Did a release from before 24 Dec 2026 serve a moment ago?** Traffic went back to it, or an installation skipped the releases since. Then deploy the new source once more after the old one has stopped. The old one writes no `_at`. A server of the newer revision that is awake keeps its lists for up to 12 hours, and there a card moved meanwhile stands in its old lane. A new revision starts with nothing in memory. Waiting does not help.
- **After going back, reload the open dashboard tabs.** A newer tab asks for things the old release does not know. Nothing is lost: an accepted card lands on top of Done, and a card’s description cannot be loaded.
- **Move traffic when nobody is writing.** Tabs from before 24 Dec 2026 load anew when their reader returns, also with an editor open. Later ones wait.
- **Claude may hear a note of the last day once more** after the move, because each session’s memory of what it was told has a new key.
