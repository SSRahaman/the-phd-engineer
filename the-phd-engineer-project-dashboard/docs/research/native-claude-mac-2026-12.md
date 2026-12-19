# Native Claude Code, the Mac, multi-device sign-in, several GitHub accounts and big repositories — research, December 2026

Asked by the owner on 19 Dec 2026: "do indepth deep research and make the perfect this project a fully
native claude code and mac support system and cloud support multi device log in system. for local it
will native support on mac only", and the same day: "Add multi GitHub account project wise so a user
can works with multiple companies and claude doesnot need to log in again and again. Inject full git
and GitHub stratigy for big repos".

This document is research only. No code changed. Every finding names the page it came from and the
day it was read. "Read" means fetched on **19 Dec 2026** unless a different date is given; where the
fetch tool served a stored copy, the copy's own date is written as "(copy of …)". Anything not read at
its source, or read only in part, is marked **Not verified** or listed in
[§7](#7-what-could-not-be-read-or-verified). Nothing here was run on a Mac or in a live Claude Code
session.

## Summary: the ten changes that matter most

| # | Change | Source |
|---|---|---|
| 1 | **Serve the skills library as native MCP skills** (`skills/list`, `skills/get`, files as `skill://…` resources with SHA-256 digests). Claude Code made skills from MCP servers generally available on 18 Dec 2026; the library already stores every file by SHA-256, which is what the extension's manifest asks for. | [CC changelog 2.1.353](https://code.claude.com/docs/en/changelog.md); [MCP Skills extension](https://modelcontextprotocol.io/extensions/skills/overview) |
| 2 | **Support MCP revision `2026-07-28`** (`server/discover`, `_meta` per request) — the skills extension is defined on it, and Claude Code asks stdio servers for it by default. | [Skills extension "Capabilities"](https://modelcontextprotocol.io/extensions/skills/overview); [CC MCP, channels note](https://code.claude.com/docs/en/mcp#push-messages-with-channels) |
| 3 | **Ship the agent as a real plugin from a marketplace**: a `.claude-plugin/marketplace.json` at the repository root, `skills` paths so the 73 bundled skills load (today only the root `SKILL.md` would), exec-form hooks, `engines`, and `claude plugin validate --strict` in the tests. `phd setup` becomes the fallback, not the default. | [Plugin manifest reference](https://code.claude.com/docs/en/plugins/manifest-reference.md); [Host a marketplace](https://code.claude.com/docs/en/plugins/host-marketplace.md) |
| 4 | **Connect Claude to the dashboard as a remote HTTP MCP server with OAuth**, not through the stdio proxy carrying a device token: Claude Code discovers the dashboard's OAuth server, stores the token in the macOS keychain and refreshes it. Keep the proxy only for the three local tools. | [CC MCP, "Authenticate with remote MCP servers"](https://code.claude.com/docs/en/mcp.md) |
| 5 | **Use the documented SessionStart outputs**: `reloadSkills` after the hook installs skills (today a skill updated at start is missing until the next session), `sessionTitle`, and `CLAUDE_ENV_FILE` to set the project's git/GitHub identity for every Bash command. Put the SOP in `.claude/rules/` instead of editing `CLAUDE.md`. | [CC hooks, SessionStart](https://code.claude.com/docs/en/hooks.md); [CC memory](https://code.claude.com/docs/en/memory.md) |
| 6 | **Bring the OAuth server to the `2026-07-28` authorization rules**: Client ID Metadata Documents (SHOULD; dynamic registration is now deprecated), the `iss` parameter in the authorization response (RFC 9207), validate `resource` and bind tokens to `/api/mcp`, `scope` in `WWW-Authenticate`, `403 insufficient_scope` for a read token that calls a write tool. | [MCP authorization 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/index); [MCP auth tutorial](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/authorization) |
| 7 | **One git identity per project, chosen by remote URL, never by a global switch**: a phd-managed `includeIf "hasconfig:remote.*.url:…"` file per account (name, email, signing key, credential username or SSH key), and short-lived GitHub App installation tokens handed to git by a credential helper — never shown to Claude. | [git-config includes](https://raw.githubusercontent.com/git/git/master/Documentation/config.adoc); [gitcredentials](https://git-scm.com/docs/gitcredentials); [GitHub App installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation) |
| 8 | **For the Mac mini, use Claude Code Remote Control as the "control it from my phone" path** (server mode, a worktree per session, outbound HTTPS only, exit codes meant for a service manager), and send the person to System Settings for Screen Sharing, which a script can no longer turn on. | [CC Remote Control](https://code.claude.com/docs/en/remote-control.md); [CC changelog 2.1.325](https://code.claude.com/docs/en/changelog.md); [Apple: Remote Management](https://support.apple.com/guide/remote-desktop/enable-remote-management-apd8b1c65bd/mac) |
| 9 | **Keep FileVault on and plan the restart around macOS 26's SSH unlock**, and stop relying on copying keychain files for a restore (macOS 26.4 keychains can depend on files outside the keychain). | [Apple: Intro to FileVault](https://support.apple.com/guide/deployment/intro-to-filevault-dep82064ec40/web); [TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains.md) |
| 10 | **Big repositories by default**: `scalar clone` / partial clone + cone sparse checkout, `git maintenance start` (launchd on macOS), the built-in fsmonitor, Claude Code's `worktree.sparsePaths` and `Read` deny rules, a code-intelligence (LSP) plugin, and the code map served as MCP tools. | [scalar](https://git-scm.com/docs/scalar); [git-maintenance](https://git-scm.com/docs/git-maintenance); [git-fsmonitor--daemon](https://git-scm.com/docs/git-fsmonitor--daemon); [CC large codebases](https://code.claude.com/docs/en/large-codebases.md) |

---

## 1. Claude Code, natively

### 1.1 Findings

**Plugins and marketplaces**

- A plugin's manifest is `.claude-plugin/plugin.json`; `name` is the only required key. `engines`
  (`{"claude-code": ">=…"}`) needs Claude Code 2.1.323+, and versions 2.0.15–2.1.75 reject a manifest
  that has it. `network.hosts` (2.1.328+) only lists hosts. `userConfig` options are prompted for when
  the plugin is enabled; a `sensitive` option is stored in Claude Code's credential store, not in
  `settings.json`, and every option reaches hook processes as `CLAUDE_PLUGIN_OPTION_<KEY>`.
  ([manifest reference](https://code.claude.com/docs/en/plugins/manifest-reference.md))
- Standard layout: `skills/<name>/SKILL.md`, `agents/`, `hooks/hooks.json`, `.mcp.json`,
  `output-styles/`, `monitors/`, and `bin/`, whose files go on the Bash tool's `PATH` while the plugin is
  on (claude.ai and Cowork refuse a plugin with a top-level `bin/`). **"A plugin with `SKILL.md` at its
  root, no `skills/`, and no `skills` key loads as a single skill."** A `CLAUDE.md` at the plugin root is
  not loaded. The `skills` key adds directories, and `"."` names the root. (same page)
- `${CLAUDE_PLUGIN_ROOT}` changes with every update; `${CLAUDE_PLUGIN_DATA}`
  (`~/.claude/plugins/data/<id>/`) survives updates and is deleted at uninstall. Exec-form hooks
  (`command` + `args`) take each path as one argument without quoting. (same page)
- `claude plugin validate [--strict]` is the authoritative check; it also checks MCP entries (2.1.281+)
  and names that pass as Anthropic's. (same page)
- A marketplace can be a GitHub repository, any git URL, a hosted `marketplace.json` URL or a shared
  folder. `claude plugin marketplace add <owner/repo> --scope project` writes the project's
  `.claude/settings.json`, so everyone who trusts the folder gets it. Private repositories use the
  user's own non-interactive git credentials (`gh auth login` + `gh auth setup-git`). Auto-update is
  off per marketplace until the user or an admin turns it on, and a plugin updates only when its
  `version` changes (or when `version` is omitted and the commit changes). An `archive` source is a zip
  over HTTPS pinned by `sha256`, with `headers` / `headersHelper` for a private registry. Git LFS
  content arrives as pointer files. ([host a marketplace](https://code.claude.com/docs/en/plugins/host-marketplace.md))

**Skills**

- Locations: managed, `~/.claude/skills`, `.claude/skills`, nested `<subdir>/.claude/skills`,
  `--add-dir`, plugins (`/plugin:skill`), and skills synced from a claude.ai account. Skills change live;
  `/reload-skills` re-scans. ([skills](https://code.claude.com/docs/en/skills.md), first 100,000 of
  109,694 characters read)
- The listing truncates `description` + `when_to_use` at **1,536 characters**. Outside Claude Code (the
  Agent Skills standard at agentskills.io) only `name`, `description`, `license`, `compatibility`,
  `metadata`, `allowed-tools` are allowed. Keep `SKILL.md` under 500 lines; after compaction each skill's
  latest invocation is re-attached, up to 5,000 tokens per skill within 25,000. (same page)
- **Skills from MCP servers** need Claude Code 2.1.331+; their supporting files are read as MCP
  resources; `allowed-tools` and `!` commands are not supported in them. They are on for Pro, Max and
  Ultra sign-ins, API keys and long-lived tokens; on Team and Enterprise an admin turns them on
  (`disableDirectMcpSkills`), and they turn on by default there on 21 Jan 2027.
  ([search results from /en/mcp and /en/settings-reference](https://code.claude.com/docs/en/mcp#requirements-for-skills-from-mcp-servers))
  **2.1.353 (18 Dec 2026): "Skills from MCP servers are now generally available."**
  ([changelog](https://code.claude.com/docs/en/changelog.md))
- The extension (`io.modelcontextprotocol/skills`, SEP-2640, Final): a server declares the `resources`
  capability and the extension in `server/discover` (revision `2026-07-28`), implements `skills/list`
  and `skills/get`, and serves files through `resources/read`. Each entry carries the `SKILL.md` URI,
  the frontmatter unchanged, and a manifest of every file with `sha256:` digest and size; the host
  verifies each file before use, and an approval binds to the manifest. Servers SHOULD NOT exceed
  **512 files or 16 MiB per skill**. Unknown skill: `-32602`.
  ([Skills extension overview](https://modelcontextprotocol.io/extensions/skills/overview))
- Choose a plugin skill when the skill is the same for every user; a server skill when it depends on
  the user's account. A skill in both appears twice.
  ([CC MCP, "Choose between plugin skills and MCP skills"](https://code.claude.com/docs/en/mcp#choose-between-plugin-skills-and-mcp-skills))

**Hooks** ([hooks reference](https://code.claude.com/docs/en/hooks.md), 120,000 characters, read in two passes)

- Events now include `Setup`, `UserPromptExpansion`, `PreSkillShellCommand`, `PostToolBatch`,
  `InstructionsLoaded`, `ConfigChange`, `CwdChanged`, `FileChanged`, `WorktreeCreate`/`Remove`,
  `PostCompact`, `Pre`/`PostModelSwitch`, `Elicitation`, `StopFailure`, `Interrupt`, besides the six the
  agent uses. Common input adds `prompt_id`, `scratchpad_dir` (2.1.257), `permission_mode`, `effort`.
- **SessionStart** accepts only `command` and `mcp_tool` hooks; matchers `startup`, `resume`, `clear`,
  `compact`, `fork`. Output: `additionalContext`, `initialUserMessage`, **`sessionTitle`**,
  **`watchPaths`**, **`reloadSkills`** ("Skill discovery normally runs before SessionStart hooks finish,
  so without it, files a hook writes into `~/.claude/skills/` … can be missing when the first prompt
  runs"). **`CLAUDE_ENV_FILE`** (SessionStart, Setup, CwdChanged, FileChanged): lines written there are
  run before every Bash command of the session.
- Handler types `command`, `http`, `mcp_tool`, `prompt`, `agent`; fields `if`, `timeout`, `async`,
  `asyncRewake`, `args` (exec form), `onFailure` (2.1.295). `additionalContext`, `systemMessage` and
  plain stdout are each capped at 10,000 characters (over it: saved to a file with a 2,000-character
  preview). PreCompact stdout becomes compaction instructions. SessionEnd hooks share a 1.5 s budget.
- 2.1.348 added `attachments` to UserPromptSubmit input; 2.1.353 made `disableAllHooks` in user
  settings win over a project's. ([changelog](https://code.claude.com/docs/en/changelog.md))

**MCP** ([MCP](https://code.claude.com/docs/en/mcp.md), characters 50,000–120,000 read, the rest
through the docs search)

- Scopes: local (`~/.claude.json`, per project), project (`.mcp.json`), user; precedence local > project
  > user > plugin > claude.ai connectors; `managedMcpServers` above all.
- OAuth: a 401/403 flags the server in `/mcp`; discovery tries RFC 9728 Protected Resource Metadata,
  then RFC 8414; dynamic client registration and **Client ID Metadata Documents** are both supported;
  `oauth.scopes` pins scopes, `offline_access` is appended when offered; `403 insufficient_scope`
  produces a "needs additional permissions" message. Stored tokens refresh automatically; the client
  secret goes in the macOS keychain. `claude mcp login|logout <name>` work from a shell (`--no-browser`
  over SSH). **A configured `Authorization` header turns OAuth off for that server.**
- `headersHelper` runs at each connect and on 401; for project and plugin servers Claude Code strips
  credential-looking variables from its environment.
- Resources are attached with `@server:scheme://path`; prompts run as `/mcp__<server>__<prompt>`.
  Plugin tools are named `mcp__plugin_<plugin>_<server>__<tool>`.
- Claude Code asks stdio servers for revision `2026-07-28` by default and falls back to the earlier
  handshake (`MCP_PROTOCOL_NEGOTIATION=legacy` keeps every server on it).
  ([MCP, channels note](https://code.claude.com/docs/en/mcp#push-messages-with-channels))

**Memory** ([memory](https://code.claude.com/docs/en/memory.md))

- `@path` imports resolve against the importing file, four hops deep; an import outside the working
  directory asks once for approval. `.claude/rules/*.md` load every session, or only for matching files
  with `paths:`; `~/.claude/rules/` is personal. `CLAUDE.local.md` is personal. `AGENTS.md` is read
  directly (2.1.277+) when no `CLAUDE.md` exists. Target under 200 lines per `CLAUDE.md`. Auto memory:
  `~/.claude/projects/<project>/memory/MEMORY.md`, first 200 lines or 25 KB, shared across worktrees.

**Sessions** ([sessions](https://code.claude.com/docs/en/sessions.md), read whole)

- Transcripts: `~/.claude/projects/<project>/<session-id>.jsonl`, where `<project>` is the working
  directory with every non-alphanumeric character replaced by `-` (a hash is appended past 200
  characters). **"The entry format is internal to Claude Code and changes between
  versions"**; build on `/export`, `claude -p --output-format json`, hooks' `transcript_path` or the Agent
  SDK. Local retention is 30 days (`cleanupPeriodDays`).
- **`claude --resume <transcript-path>`** resumes from an absolute `.jsonl` path; `--resume <id>` looks in
  the project and its worktrees, then in every other project (only when exactly one holds it).
- Two processes resuming the same session write one transcript and can lose messages; use
  `--fork-session`.
- The Agent SDK has a `SessionStore` (`append`, `load`, `listSessions`, `listSubkeys`, …) that mirrors
  transcripts to your own store, keyed by `{projectKey, sessionId, subpath}` (subagents under
  `subagents/agent-<id>`), deduplicated by `entry.uuid`. It is for SDK apps, not the interactive CLI.
  ([session storage](https://code.claude.com/docs/en/agent-sdk/session-storage.md))

**Remote Control and sessions across machines**

- Remote Control drives a session that runs on your machine from claude.ai/code or the Claude app on a
  phone. Server mode `claude remote-control` takes `--spawn same-dir|worktree|session`, `--capacity`
  (32), `--permission-mode`, `--settings`. Outbound HTTPS only, no inbound port. Pro/Max/Ultra; Team and
  Enterprise owner-enabled; not with an API key or a custom `ANTHROPIC_BASE_URL`. While connected, the
  transcript is stored on Anthropic's servers. Server mode exits after about ten minutes without a
  network. ([Remote Control](https://code.claude.com/docs/en/remote-control.md), headings and five
  sections read)
- 2.1.325: `claude remote-control` "now exits with status 4 when it stops by itself … and 69 when it
  can't register, so a service manager can start it again".
  ([changelog](https://code.claude.com/docs/en/changelog.md) via the docs search)
- Cross-session messaging reaches sessions on other machines only through Remote Control and sends
  text, never history: "To move a whole conversation or its context, resume the session." A hook can post
  into its own session through `CLAUDE_CODE_MESSAGING_SOCKET`.
  ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging.md))
- Channels (an MCP server pushing events into a running session) are a research preview limited to an
  allowlist of plugins. ([channels](https://code.claude.com/docs/en/channels#research-preview))

**Settings** ([admin setup](https://code.claude.com/docs/en/admin-setup#decide-how-settings-reach-devices),
[managed settings](https://code.claude.com/docs/en/managed-settings#where-each-mechanism-stores-the-policy))

- On macOS, managed policy is the `com.anthropic.claudecode` preferences domain or
  `/Library/Application Support/ClaudeCode/managed-settings.json` (+ `managed-settings.d/`,
  `managed-mcp.json`, `CLAUDE.md`). `.claude/settings.local.json` is kept at the repository root.

### 1.2 What we do now, what native looks like, what to change

| Area | What we do now | Native | Change |
|---|---|---|---|
| Install | `phd setup` copies the skill and 73 bundled skills into `~/.claude/skills`, merges six hooks into `~/.claude/settings.json`, registers MCP with `claude mcp add-json`. The plugin form exists but is "use one or the other". | A plugin installed from a marketplace; updates by version; enabled per project through `extraKnownMarketplaces` / `enabledPlugins`. | Add `.claude-plugin/marketplace.json` at the repository root (a `git-subdir` or relative source pointing at `the-phd-engineer/`); make the plugin the documented default; `phd setup` stays for machines without plugins. `phd link` offers `claude plugin marketplace add … --scope project`. |
| Plugin contents | `plugin.json` has no `skills` key and the package has no `skills/` folder, so as a plugin only the root `SKILL.md` loads; `bin/cli.mjs` sits in a top-level `bin/`, which goes on Claude's `PATH` and blocks claude.ai org sync. | `skills: [".", "./programming", "./devops", "./design", "./databases", "./stacks"]`; executables outside `bin/`. | Add the `skills` key; move the CLI to `scripts/` or `cli/` (keep `bin` in `package.json` for npm); add `engines`, `homepage`, `repository`; run `claude plugin validate --strict` in `npm test` when `claude` is present. |
| Hook entries | Shell form `node "${CLAUDE_PLUGIN_ROOT}/bin/cli.mjs" hook <Event>`, `timeout: 10`, no `async`. | Exec form (`command: "node"`, `args: [...]`); `async: true` for work whose output is not read. | Exec form for all six; `async: true` on PostToolUse, Stop and SessionEnd (the hook's own README already notes the flag exists; the plugin form has `engines`, so the version question is settled there). |
| Skills update at start | SessionStart starts a detached update; the new files appear next session. | `reloadSkills: true` re-scans after SessionStart hooks finish. | When the start hook installed or updated something synchronously within its budget, return `reloadSkills: true`. |
| Session title | Not set. | `sessionTitle` from SessionStart. | Title new sessions with the project's name and card ref when a card is in progress (only when `session_title` is absent). |
| SOP in context | Writes `.phd/SOP.md` and inserts an import into the project's `CLAUDE.md`; full SOP on start, digest per prompt. | `.claude/rules/` files load every session without editing `CLAUDE.md`; `paths:` for stack-specific parts. | Write `.claude/rules/phd-sop.md` (git-ignored, or committed by choice) instead of editing `CLAUDE.md`; keep the start brief for what changes (open cards, feedback). Measure whether the per-prompt digest is still needed once the rule file is always loaded. |
| Claude's connection to the dashboard | A stdio proxy (`phd mcp`) forwards JSON-RPC with the device token; three local tools added. | A remote `http` server with OAuth: Claude Code discovers `/.well-known/oauth-protected-resource`, signs in once, keeps and refreshes the token in the keychain. | Register the dashboard as `type: http` at `<url>/api/mcp` (plugin `.mcp.json` with `${user_config.dashboard_url}`); keep a separate small stdio server only for `phd_index_project`, `phd_git_sync`, `phd_sync_session`. |
| Skills library to Claude | Five tools (`phd_list_skills` …) and `phd://skills/…` resources; `phd skills install` copies to disk. | MCP skills: `skills/list` with SHA-256 manifests, files as resources; the host verifies and asks approval. | Implement the extension on revision `2026-07-28` (§1.3 step C2); keep the tools for clients without it and `phd skills install` for offline use. |
| Protocol revision | `2025-11-25` and older; `2026-07-28` not started. | `2026-07-28`, stateless, `server/discover`. | Build it (the server is already stateless). |
| Session sync | Hooks upload `<id>.jsonl` bytes; `phd pull` writes the file back; subagent transcripts not synced. | Transcript format is internal; resume by id or by path; SDK stores key subagents by `subpath`. | Keep byte-for-byte sync (it is the only interactive-CLI way), but: sync `<id>/subagents/*.jsonl` too; make `phd pull` print `claude --resume <path>`; never parse beyond what the dashboard shows; dedupe by `uuid` if a line is ever re-sent. |
| "Continue from my phone" | Read the session on the dashboard; continue only on a computer after `phd pull`. | Remote Control: drive the live session from claude.ai/code or the Claude app. | Document Remote Control as the way to continue live; keep `phd pull` for moving a session to another computer. On the Mac mini, see §2. |
| Card feedback into a live session | Delivered at the next prompt by the UserPromptSubmit hook. | Channels (preview, allowlisted) or the session's own inbox socket from a hook. | No change now; revisit when channels leave preview. |
| Settings scope | Everything in user settings. | Project `.claude/settings.json` for team-wide choices; managed settings for fleets. | `phd link --team` writes the marketplace and `enabledPlugins` into the project's settings for teammates. |

### 1.3 Not read, so not proposed

Status line, output styles, subagent frontmatter, `claude -p` details, the plugin `install` and
`loading` pages, self-hosted environments, Claude Desktop SSH sessions (only one search excerpt) — see
§7. A status line that shows the linked project and the card in progress is an obvious candidate once
the status line input is read.

---

## 2. The Mac, natively

### 2.1 Findings

- **Daemons and agents.** A daemon runs in the system context, "unaware of the users logged on", with no
  window server; an agent runs in the logged-in user's context.
  ([Designing Daemons and Services](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/DesigningDaemons.html),
  archive page dated 2016-09-13, copy of 12 Dec 2026)
- **SMAppService** (macOS 13+) registers login items, launch agents and launch daemons that live inside
  an app's bundle, "subject to user approval", and replaces installing plists in `/Library/LaunchDaemons`;
  `openSystemSettingsLoginItems()` opens the approval pane; `statusForLegacyPlist(at:)` reports on a
  plist installed the old way. ([SMAppService](https://developer.apple.com/documentation/servicemanagement/smappservice.md),
  copy of 15 Dec 2026)
- Plists installed in `/Library/LaunchDaemons` appear under System Settings > General > Login Items >
  Allow in the Background; Apple DTS recommends an `AssociatedBundleIdentifiers` key naming the app that
  is responsible, and for a product with no app "there's a limit to how well the system can do".
  ([Apple Developer Forums thread 732805](https://developer.apple.com/forums/thread/732805), June 2023,
  copy of 18 Oct 2026). Apple's own page calls the column "App Background Activity"
  ([Login Items & Extensions](https://support.apple.com/guide/mac-help/change-login-items-extensions-settings-mtusr003/mac));
  its version list starts at macOS 27.
- **Keychain from a daemon.** "Programs that run outside of a user context, like a `launchd` daemon,
  must target the file-based keychain"; the data protection keychain exists only in a user login context.
  **From macOS 26.4 "a keychain file might not be a standalone item"**: it can reference a protected
  entropy file in `/var/db/SystemKeys`, so a copied keychain file may not open on another Mac.
  ([TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains.md), revised
  2026-09-24)
- **Screen Sharing.** "In macOS 12.1 or later, Screen Sharing can't be enabled by the `kickstart`
  command-line tool"; kickstart gives view-only access; MDM can enable Remote Management.
  ([Enable remote management](https://support.apple.com/guide/remote-desktop/enable-remote-management-apd8b1c65bd/mac),
  copy of 17 Dec 2026)
- **Remote Login.** System Settings > General > Sharing > Remote Login (i): on, optional "Allow full
  disk access for remote users", "Allow access for" all users or named ones; Apple warns it makes the Mac
  less secure. ([Allow a remote computer to access your Mac](https://support.apple.com/guide/mac-help/allow-a-remote-computer-to-access-your-mac-mchlp1066/mac))
- **FileVault.** "On a Mac with Apple silicon and with macOS 26 or later, FileVault can be unlocked over
  ssh after a restart" when Remote Login is on and a network is available.
  ([Intro to FileVault](https://support.apple.com/guide/deployment/intro-to-filevault-dep82064ec40/web),
  copy of 18 Dec 2026)
- **Gatekeeper.** Software from outside the App Store is checked for a Developer ID signature and
  notarization; a program that is not notarized is opened through System Settings > Privacy & Security >
  Open Anyway. ([Safely open apps on your Mac](https://support.apple.com/en-us/102445), published
  27 May 2026)
- **git on macOS uses launchd for itself.** `git maintenance start` writes
  `~/Library/LaunchAgents/org.git-scm.git.{hourly,daily,weekly}.plist`.
  ([git-maintenance](https://git-scm.com/docs/git-maintenance))
- **External disks before login**: no Apple document was found. The key often quoted
  (`AutomountDisksWithoutUserLogin` in `autodiskmount.plist`) appears only in community threads, which
  could not be opened. **Not verified.**

### 2.2 What we do now, what native looks like, what to change

| Area | What the kit does now | Native | Change |
|---|---|---|---|
| The app at boot | Root LaunchDaemon `com.phdengineer.app` runs a wrapper that starts Node as `_phd` on 127.0.0.1. | A daemon is right for a server that must run before anyone logs in. SMAppService needs a signed app. | Keep the LaunchDaemon. Add `AssociatedBundleIdentifiers` only if a signed app is ever shipped (owner's decision, §6). Tell the person, in the setup's last screen, that the item shows under Login Items > Allow in the Background and must stay on. |
| Secrets | System keychain through `security` as root, or a root-only file. | File-based System keychain is the only keychain a daemon can use (TN3137). | Keep. **Fix the restore advice**: "Time Machine keeps the System keychain" is not enough on macOS 26.4+; make `phdctl export-secrets` write the values to an encrypted disk image (`hdiutil` with encryption) and make that the documented way to move secrets. |
| Screen Sharing | Not set up (the owner asked for it "optional or do later"). | Only the person can turn on full Screen Sharing (System Settings or MDM). | The setup wizard's "Remote screen" step explains and opens System Settings > General > Sharing; it then checks that port 5900 answers on the tailnet address. No script toggles it. Over Tailscale, another Mac opens `vnc://<name>.ts.net`; a phone needs a VNC client (a third-party app — owner's decision). |
| Remote Login | Checks it; makes SSH keys-only when on and a key exists. | Same; and on macOS 26+ it is also what unlocks FileVault after a restart. | Keep; add the macOS 26 note and recommend Remote Login with keys when FileVault is on. |
| FileVault and power cuts | Recommends FileVault; notes automatic login is impossible with it; says the Mac then waits at the unlock screen. | macOS 26 on Apple silicon unlocks FileVault over SSH. | Rewrite the advice: FileVault on, Remote Login keys-only, after a power cut `ssh` from the LAN to unlock. **Not verified**: whether a tailnet address is reachable before unlock (the Tailscale app is not running then), and whether the unlock logs the user in. |
| External SSD at boot | Waits for a marker file on the disk; notes macOS may mount disks only at login. | No Apple document found. | In `phd-start.sh`, when the marker is missing but the volume's UUID is attached, try `diskutil mount <UUID>` once per minute before waiting. Test on a Mac. |
| Downloaded installer | The kit is run from a git clone (`bash deploy/macmini/setup.sh`); the owner asked for a file the person drags in. | A downloaded `.command` is quarantined and, not being notarized, needs Open Anyway. A signed, notarized `.pkg` or app avoids that. | Keep the clone-and-run path (a clone is not quarantined). For "drag a file in": either a Developer ID signed and notarized installer (needs a paid Apple Developer membership — owner's decision) or a documented Open Anyway step. The setup then opens the dashboard's own web setup screen at `http://127.0.0.1:4319/setup` for the choices (sign-in methods, database, files location, way in), so the wizard is the dashboard, not a native app. |
| Controlling Claude on the Mac from a phone | Not offered; the Machine screen shows load and processes. | Claude Code Remote Control in server mode (`--spawn worktree`), outbound only; exit codes 4 and 69 for a service manager. | Offer an optional per-user LaunchAgent (in the admin user's own domain, because it signs in with that user's claude.ai account and keychain) running `claude remote-control --spawn worktree`, `KeepAlive` on exit 4. **Not verified**: whether it works with no one logged in to the GUI; until tested, document that it needs the user logged in. |
| Scheduled jobs | LaunchDaemons for housekeeping, backups, Drive call. | Right. | No change. |

---

## 3. Multi-device sign-in in the cloud

### 3.1 What the dashboard has (read from the repository, 19 Dec 2026)

Browser sessions (cookie holds random bytes, store holds the hash; "sign out everywhere"); API tokens;
device tokens `phd_dev_…` (1 year, revocable, bound to a device — removing the device revokes them);
OAuth 2.1 authorization server with RFC 7591 registration (public clients, loopback or https redirect
URIs), PKCE S256, refresh rotation with family revocation, and the RFC 8628 device flow used by
`phd login`; Protected Resource Metadata at `/.well-known/oauth-protected-resource`; `WWW-Authenticate:
Bearer resource_metadata="…"` on a 401 (`src/proxy.ts`, `src/app/api/mcp/route.ts`); scopes `read`,
`write`, `admin` with `read ⊂ write ⊂ admin`. (`src/lib/auth/README.md`, `docs/cloud-contract.md` §3)

The `resource` parameter is accepted and stored on the authorization code
(`src/lib/auth/oauthServer.ts`) but not compared with the MCP endpoint, and tokens carry no audience.

### 3.2 What the current MCP authorization asks (revision `2026-07-28` and the draft)

- Authorization servers MUST implement OAuth 2.1; servers and clients **SHOULD support Client ID
  Metadata Documents**; Dynamic Client Registration is a MAY and **"deprecated and retained for backwards
  compatibility"**; MCP servers MUST implement RFC 9728; authorization servers MUST offer RFC 8414 or
  OpenID Connect discovery.
  ([authorization overview](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/index))
- A client document's `client_id` is an https URL with a path; it holds at least `client_id`,
  `client_name`, `redirect_uris`; the server fetches it, checks the `client_id` matches exactly, checks
  redirect URIs against it, caches by HTTP headers.
  ([2025-11-25 implementation requirements](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization#implementation-requirements))
- The tutorial for `2026-07-28`: the 401 challenge should carry `scope`; the PRM `resource` must be the
  exact URL clients connect to; the client sends `resource` (RFC 8707) to both endpoints; the
  authorization server can return `iss` (RFC 9207, `authorization_response_iss_parameter_supported`) and
  a client that sees it advertised must reject a response without it; metadata can say
  `client_id_metadata_document_supported`; the MCP server "validates the token and checks that the token
  was issued for this server"; a token lacking a scope gets `403` with `error="insufficient_scope"` and
  the client steps up.
  ([authorization tutorial](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/authorization))
- Claude Code supports both registration methods and the step-up message (§1.1).

### 3.3 Gaps and changes

| Gap | Change |
|---|---|
| No Client ID Metadata Documents | Accept a URL `client_id`: fetch over https with a size and time limit, require exact `client_id` match and `redirect_uris`, cache by headers, show the document's host on the consent page; advertise `client_id_metadata_document_supported: true`. Keep registration for older clients. |
| No `iss` in the authorization response | Return `iss` on success and error redirects; advertise `authorization_response_iss_parameter_supported: true`. |
| `resource` not checked, tokens have no audience | Require `resource`, when sent, to equal `<origin>/api/mcp` (or the origin); store it on the token; `/api/mcp` refuses a token whose resource is another. |
| 401 has no `scope`; a read token calling a write tool is a tool error | Add `scope="read write"` to the challenge; answer a write call with a read-only token with `403 insufficient_scope` so clients can step up (keep the tool-level message for clients that do not). |
| Device token lasts a year as a static bearer | The device flow can issue an access token plus a rotating refresh token, as the OAuth clients already get; the agent then holds a short-lived access token. Keep the device binding and "remove this laptop". |
| Agent token in a 0600 JSON file | On macOS, keep it in the user's login keychain (`security add-generic-password`); on other systems keep the file. |
| Person sign-in is password, Google or GitHub | Passkeys would be the native phishing-resistant way on Apple devices. **Not researched here** (no WebAuthn page was read); list it for a later read. |
| Seeing every signed-in device in one place | Already in Access (sessions, devices, connected apps). Add the Claude Code clients that connect by OAuth (they appear as OAuth clients once item 4 of the summary lands). |

---

## 4. Several GitHub accounts, one per project, without signing in again

### 4.1 Findings

- **gh** holds several accounts per host since v2.40.0, in the system keyring, but exactly one is active
  per host, and gh "opted not to address the use case of automatic account switching based on some
  context (e.g. `pwd`, `git remote`)". It suggests `GH_TOKEN=$(gh auth token --user <name>)` for
  scripted switching. ([cli/cli docs/multiple-accounts.md](https://github.com/cli/cli/blob/trunk/docs/multiple-accounts.md),
  copy of 21 Sep 2026; the page is marked historical)
- **git credentials**: a credential's context is a URL; `credential.<url>.*` applies when the context is
  a more specific subset of the pattern, with a path matching as a path prefix; by default the path is
  not used, `credential.useHttpPath=true` turns it on; `credential.username` is the default user.
  ([gitcredentials](https://git-scm.com/docs/gitcredentials), last updated in git 2.51.1, unchanged to
  2.56.1)
- **Git Credential Manager** selects the account from a user name in the remote URL
  (`https://alice@github.com/mona/test`) or `credential.<URL>.username`, and has
  `git credential-manager github list|login|logout`.
  ([GCM multiple users](https://github.com/git-ecosystem/git-credential-manager/blob/main/docs/multiple-users.md),
  copy of 2 Dec 2026)
- **Conditional includes**: `includeIf "gitdir:<glob>"` matches the `.git` location (worktrees resolve to
  the real `.git`); `onbranch:`; `hasconfig:remote.*.url:<glob>` matches any remote URL, and "Files
  included by this option (directly or indirectly) are not allowed to contain remote URLs."
  ([git config.adoc](https://raw.githubusercontent.com/git/git/master/Documentation/config.adoc), copy of
  23 Oct 2026; the git-scm.com page was read only for `gitdir`)
- **GitHub's own guide** for several accounts: HTTPS with `credential.https://github.com.useHttpPath
  true` and a token per account; or SSH with a key per account chosen by `GIT_SSH_COMMAND`, or host
  aliases with `IdentitiesOnly yes` and `url."git@<alias>:<org>/".insteadOf`.
  ([Managing multiple accounts](https://docs.github.com/en/account-and-profile/how-tos/account-management/managing-multiple-accounts),
  copy of 30 Oct 2026)
- **Fine-grained tokens** belong to one resource owner ("Using fine-grained personal access token to
  access multiple organizations at once" is a listed gap), can be limited to repositories, may need
  organization approval, and GitHub recommends a GitHub App "to access resources on behalf of an
  organization, or for long-lived integrations".
  ([Managing your personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens),
  copy of 31 Oct 2026)
- **GitHub App installation tokens** "expire after 1 hour", can be narrowed with `repositories` (up to
  500) and `permissions`, and work for git over HTTPS as user `x-access-token`.
  ([Authenticating as an installation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation),
  copy of 30 Oct 2026)
- Claude Code's own plugin marketplace clones run git with prompts off and use the stored credential
  helper; `GITHUB_TOKEN` in the environment alone does not authenticate.
  ([host a marketplace](https://code.claude.com/docs/en/plugins/host-marketplace.md))

### 4.2 The recommended design

**Principle:** the identity is chosen by *which repository this is* (its remote URL), set once by a
person, and resolved by git itself — no global "switch", and no credential ever enters Claude's context.

**What the dashboard stores** (it already keeps forge tokens encrypted and bound to one API origin,
`src/lib/forgeAuth.ts`):

- *Git identities* (new): a name for people ("Acme work"), host, account login (checked once with the
  API's `/user`), commit name and email, an optional SSH signing public key, and how the device gets
  push access: **GitHub App installation** (preferred for an organization: the dashboard holds the App's
  private key sealed like a forge token and mints one-hour tokens narrowed to the project's repository),
  **fine-grained token** (one owner, sealed as today), or **this machine's own SSH key** (the dashboard
  stores only the key's fingerprint and the host alias).
- Each project points at one identity (the existing per-project credential assignment becomes this).
- Only a signed-in person creates, changes or assigns an identity; a token can only read which one a
  project uses (the same rule as the access portal).

**What `phd link` sets on each machine**:

- One file per identity, `~/.config/phd/git/<identity>.gitconfig`, holding `user.name`, `user.email`,
  `user.signingkey` + `gpg.format ssh` when signing is on, and either
  `credential.https://github.com.username <login>` + the helper below, or `core.sshCommand "ssh -i
  ~/.ssh/<key> -o IdentitiesOnly=yes"` for the SSH method.
- One block in the person's `~/.gitconfig`, managed between markers like the hooks are:
  `[includeIf "hasconfig:remote.*.url:https://github.com/<owner>/**"] path = …` and the same for
  `git@github.com:<owner>/**`. Matching by remote works wherever the folder lives and in every worktree;
  a `gitdir:` rule is offered as an alternative when two identities share an owner.
- The helper for the token methods: `credential.https://github.com/<owner>.helper "!phd git-credential"`
  with `credential.https://github.com.useHttpPath true`. On `get`, `phd` asks the dashboard for a token
  for that repository, answers git with `username`, `password` and `password_expiry_utc`, and keeps
  nothing on disk. A one-hour installation token means a stolen copy is short-lived.
- **Nothing is written to the repository's own `.git/config`**: `phd git --fetch` deliberately refuses to
  run with a credential helper or ssh command set there, and that safeguard stays.
- **gh in Claude's shell**: the SessionStart hook writes to `CLAUDE_ENV_FILE` only *where to find* the
  account, never the token — `GH_CONFIG_DIR=~/.config/phd/gh/<identity>` whose `hosts.yml` names the
  login; gh reads the token from the keyring itself. **Not verified**: that gh selects the keyring
  entry from a separate `GH_CONFIG_DIR`; test before building, and fall back to `GH_HOST` + the helper
  if not.

**What Claude may and may not do with a credential**:

- May: run git and gh in a linked repository; push, pull, open pull requests as the project's identity;
  read which identity a project uses (`phd_git_identity`, read-only).
- May not: print, copy or pass a credential — `gh auth token`, `git credential fill`, reading
  `~/.git-credentials` or the gh config are denied by a PreToolUse hook (the "secret guard" already
  designed in `docs/designs/deploy-ci-git.md` §5.2); change an identity or its assignment; create a
  token; set `user.email` or a helper itself. A commit whose author email does not match the project's
  identity is flagged by `phd doctor`.
- The token is shown once to a person when they paste it in the dashboard; it never appears in a tool
  result, a brief, a transcript or the log.

---

## 5. Git and GitHub for big repositories

### 5.1 Findings

- **scalar** turns on background maintenance, initializes a sparse checkout (only the top-level files
  until directories are added), clones only commits and trees ("By default, only commit and tree objects
  are cloned"), and sets, among others, `commitGraph.changedPaths=true`, `fetch.writeCommitGraph=false`,
  `fetch.unpackLimit=1`, `core.untrackedCache`, `index.version=4`, `index.skipHash=true`, `gc.auto=0`,
  `status.aheadBehind=false`, `fetch.showForcedUpdates=false`, `pack.usePathWalk=true`.
  `--full-clone` skips sparse checkout. ([scalar](https://git-scm.com/docs/scalar), last updated in
  2.53.0)
- **git maintenance**: `register` sets the `incremental` strategy — commit-graph and prefetch hourly,
  loose-objects and incremental-repack daily, pack-refs weekly, `gc` off — and sets `maintenance.auto =
  false`; on macOS `start` uses launchctl and `~/Library/LaunchAgents/org.git-scm.git.*.plist`.
  ([git-maintenance](https://git-scm.com/docs/git-maintenance), 2.56.0)
- **fsmonitor**: `core.fsmonitor=true` starts git's own daemon; it uses a Unix socket on macOS and Linux;
  it refuses network-mounted repositories unless `fsmonitor.allowRemote` (experimental); the socket
  needs a native filesystem (`fsmonitor.socketDir`). ([git-fsmonitor--daemon](https://git-scm.com/docs/git-fsmonitor--daemon),
  2.55.0)
- **Claude Code in a large codebase**: per-directory `CLAUDE.md`, path-scoped rules, `claudeMdExcludes`;
  content search respects `.gitignore`; `Read` deny rules for build output and vendored code; a code
  intelligence plugin (`typescript-lsp@claude-plugins-official` and others) instead of scanning; **`worktree.sparsePaths`**
  (with `symlinkDirectories: ["node_modules"]`) so worktrees check out only what a task needs; per-package
  skills; expose an existing code search "as an MCP tool so Claude queries it instead of reading files
  directly"; plan mode's plan file survives compaction.
  ([large codebases](https://code.claude.com/docs/en/large-codebases.md), read whole)
- Isolated worktree sessions are refused `git maintenance register|start` and scalar's set-up commands
  (2.1.325), so those belong to `phd`, not to Claude inside a worktree.
  ([changelog](https://code.claude.com/docs/en/changelog.md) via the docs search)
- **Merge queue**: first-in first-out, checks run against the latest target; available for public
  repositories owned by an organization and for organization-owned private repositories on GitHub
  Enterprise Cloud; CI must run on `merge_group`; configured with branch protection or rulesets; not with
  wildcard branch patterns. ([managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue),
  copy of 16 Dec 2026)

### 5.2 What Claude should do by default in a big repository

A repository counts as big when `phd index` finds more than about 50,000 tracked files or a
`.git` over 2 GB (thresholds to tune; not from a source). Then:

1. **Clone** with `scalar clone <url>` (or `git clone --filter=blob:none` + `git sparse-checkout set
   --cone <dirs>` when scalar is not wanted). Never a shallow clone for work that will be pushed: depth
   breaks merge bases and `log`; partial clone keeps full history and fetches blobs on demand.
2. **Keep it fast**: `git maintenance start` (launchd on macOS) and `core.fsmonitor=true`, set by `phd`
   outside any worktree; `phd doctor` reports when they are missing.
3. **Scope Claude**: start Claude in the package directory; commit `worktree.sparsePaths` and
   `symlinkDirectories` for parallel work; `Read` deny rules for `dist/`, `build/`, generated and vendored
   code; `claudeMdExcludes` for other teams' packages; a language-server plugin; the code map's tools for
   "where is X defined and used" (the map is already designed as MCP tools — `docs/designs/code-map.md`).
4. **Never** run whole-tree commands: no `git status` without pathspec in a very large tree when fsmonitor
   is off, no `grep -r` over the root, no `git log -p` without a path, no `git gc --aggressive`, no
   `git lfs pull` of everything.
5. **Branches and pull requests**: one card, one branch; small pull requests; CODEOWNERS for each package
   so reviews route themselves; a merge queue where the plan allows it, with CI on `merge_group`;
   rulesets for the protected branches. *This repository's own rule is "No pull requests; push to main"
   — applying item 5 here is the owner's call (§6).*
6. **LFS**: track large binaries with LFS in the project, but keep LFS out of anything Claude Code clones
   for plugins or marketplaces (LFS files arrive there as pointers).

These steps become a `big-repo` section in the `git-authentication` / `ci-cd-pipelines` skills already
designed, a `phd repo tune` command, and four `phd doctor` lines.

---

## 6. Proposed build order

Each item is one push with its tests and its docs, smallest and safest first. Nothing below needs a new
package unless marked.

| # | Piece | Test |
|---|---|---|
| A1 | Plugin manifest: `skills` key for the five folders, exec-form hooks, `engines`, `repository`, `homepage`; move the CLI out of top-level `bin/` (keep `package.json`'s `bin`). | A test that lists every `SKILL.md` the manifest makes visible (73 + 1); `claude plugin validate --strict` when `claude` is on PATH. |
| A2 | `.claude-plugin/marketplace.json` at the repository root; README and `GUIDE.md` say "add the marketplace, install the plugin"; `phd setup` stays as the fallback and detects the plugin. | JSON schema test; a fake `claude` in the agent's tests. |
| A3 | SessionStart: `reloadSkills` when skills changed synchronously; `sessionTitle` when absent. | Hook output tests with the documented JSON. |
| A4 | SOP as `.claude/rules/phd-sop.md`; stop editing `CLAUDE.md` (offer to remove the old import). | Link tests for symlinked `.claude`, as today. |
| A5 | `async: true` on PostToolUse, Stop, SessionEnd in the plugin form only. | Hook config test. |
| B1 | OAuth: `iss` in responses; `resource` check and token audience; `scope` in the 401 challenge; `403 insufficient_scope` for write calls with a read token. | `test/oauth*.test.ts` additions. |
| B2 | OAuth: Client ID Metadata Documents (fetch, validate, cache, consent shows the host). | Unit tests with a stand-in fetch; no network in tests. |
| B3 | Plugin `.mcp.json`: the dashboard as `type: http` with `${user_config.dashboard_url}`; the local tools as their own small stdio server. | Manifest test; proxy tests keep passing. |
| C1 | MCP revision `2026-07-28`: `server/discover`, `_meta`, `resultType`, `ttlMs`/`cacheScope`, `Mcp-Method` header — after reading its lifecycle and transport pages in full. | `test/mcpProtocol.test.ts` extended. |
| C2 | Skills extension: `skills/list`, `skills/get`, `skill://<name>/<path>` resources from the published manifests; refuse skills over 512 files / 16 MiB for this path (they stay on the tools path). | Digest and size match the stored bytes; `-32602` for unknown. |
| D1 | Git identities in the dashboard (store, routes, Access screen), reusing `sealForgeToken`. | Store and route tests; a token cannot change an identity. |
| D2 | `phd git-credential` helper and `phd link` writing the include files and the `~/.gitconfig` block between markers; `phd doctor` lines for identity and author email. | Agent tests against a temporary `HOME` and a real `git` (`git config --show-origin` proves which file wins). |
| D3 | GitHub App installation tokens minted by the dashboard (JWT signing with the App key — `node:crypto` is enough). | Signing test vector; no network. |
| D4 | gh per project through `CLAUDE_ENV_FILE` — **only after** testing `GH_CONFIG_DIR` with the keyring on a Mac. | Manual check on a Mac, then a test. |
| D5 | PreToolUse secret guard (already designed, G6 in `deploy-ci-git.md`) including `git credential fill` and `gh auth token`. | Hook tests. |
| E1 | `phd repo tune` + doctor lines for maintenance, fsmonitor, sparse checkout; big-repo section in the skills. | Agent tests with a temporary repository. |
| F1 | Mac kit: restore advice and `phdctl export-secrets` to an encrypted disk image; FileVault + SSH unlock advice for macOS 26. | Linux harness for the script; reading by the owner. |
| F2 | Mac kit: `diskutil mount <UUID>` before waiting for the disk. | Harness stub; then a real Mac. |
| F3 | Setup wizard in the dashboard's own `/setup` screen: sign-in methods, database (SQLite now), files location, way in; "Remote screen" step that opens System Settings and checks port 5900. | Page tests; a look in a browser. |
| F4 | Optional Remote Control LaunchAgent (`claude remote-control --spawn worktree`). | On a Mac only. |

### Decisions that are the owner's

1. **A paid Apple Developer membership** to sign and notarize an installer or a small app (avoids "Open
   Anyway", lets SMAppService attribute the background items). Without it: the clone-and-run path and
   a documented Open Anyway step.
2. **PostgreSQL on the Mac mini**: needs the `pg` package, which is not in `package.json` and is not
   approved; SQLite needs nothing new. The owner's timeline asks for a choice between them.
3. **A GitHub App** for the git identities (the owner creates and installs it in each organization), or
   fine-grained tokens per organization, or SSH keys only.
4. **Pull requests and a merge queue** for big repositories conflict with this repository's decided rule
   "No pull requests; push to main". Applying §5.2 item 5 to *other* projects is the proposal; changing
   it for this repository is the owner's call.
5. **Remote Control** keeps transcripts on Anthropic's servers while connected and needs a claude.ai plan
   (Team/Enterprise: owner-enabled); whether to offer it on the Mac mini.
6. **A phone VNC client** for Screen Sharing from a phone (a third-party app); a Mac needs nothing.
7. **Keeping the agent's token in the macOS keychain** instead of the 0600 file (changes where `phd`
   keeps its sign-in on a Mac; a keychain prompt may appear the first time).
8. **Publishing the plugin** in Anthropic's directory or only in this repository's own marketplace.

---

## 7. What could not be read or verified

**Read only in part** (large pages; the parts used are named above):
code.claude.com `hooks` (summary of 0–100,000, full text 100,000–120,000), `skills` (last 9,694 of
109,694 characters not read), `mcp` (50,000–120,000 plus search excerpts; the opening sections on
transports and output limits were not read), `remote-control` (headings and five sections), `memory`
(searched, not read end to end), `changelog` (newest 100,000 characters), git-scm.com `git-config`
(only the `gitdir` paragraph; the rest from the git source file).

**Not read at all**: Claude Code `statusline`, `output-styles`, `sub-agents`, `headless`,
`settings-reference` (beyond search excerpts), `plugins/install`, `plugins/loading`,
`self-hosted-environments`, `desktop-ssh` (one excerpt), `authentication`, `channels-reference` (one
excerpt); MCP `server/discover`, the `2026-07-28` lifecycle and transport pages, and the full
client-registration page; Apple `launchd.plist(5)`, `fdesetup(8)`, any page on mounting external disks
before login; git `partial-clone`, `git-sparse-checkout`, `git-worktree`, Git LFS; GitHub rulesets,
CODEOWNERS, pull request size guidance; WebAuthn / passkeys.

**Could not be opened**: Apple Community threads on mounting disks at boot (redirected to the support
home page); the HTML pages of `SMAppService` and TN3137 need JavaScript (their `.md` versions were read
instead).

**Stated as unverified above**: `AutomountDisksWithoutUserLogin`; reaching a tailnet address before
FileVault unlock; whether SSH unlock logs the user in; Remote Control as a LaunchAgent with nobody
logged in; gh selecting a keyring entry from a separate `GH_CONFIG_DIR`; whether gh's git credential
helper honours a user name from git; whether Claude Code needs revision `2026-07-28` from an HTTP server
to load its skills (the extension's examples use it, and Claude Code asks stdio servers for it).

**Not run anywhere**: nothing in this document was tried on a Mac, in a live Claude Code session, or
against GitHub. The thresholds in §5.2 are proposals, not sourced figures.
