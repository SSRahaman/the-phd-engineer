/**
 * The in-app Guide — how to host the dashboard, connect a computer, and work so that context is
 * never lost. Plain-markdown sections, so the same source renders for people (GuideView) and is
 * served to Claude (`/api/guide`, `phd_guide`): Claude on ANY surface can re-read it.
 *
 * >>> RULE: keep this factual. Every command, page and tool named here must exist — the `phd`
 * commands are the ones in `the-phd-engineer/bin/cli.mjs`, the tools the ones in
 * `src/app/api/mcp/tools.ts` (34 read + 31 write) plus the agent's three local ones. No counts
 * that will go stale, no invented commands; when a tool is added or renamed, change it here in
 * the same commit.
 */

export interface GuideSection { id: string; title: string; body: string }

export const GUIDE: GuideSection[] = [
  {
    id: "overview",
    title: "What this is",
    body: `**The PhD Engineer** is the single source of truth for a programmer who works with Claude: what each project is, what is being worked on, what was decided, and what Claude did — readable from any device.

It has two parts:

- **This dashboard** — hosted on Google Cloud Run. Data is in Firestore, files are in a Cloud Storage bucket. It never reads your computer.
- **\`phd\`, the device agent** — a small command-line tool on each computer where you use Claude Code. It signs the machine in, keeps the project's SOP in front of Claude, and sends the dashboard what only that machine can know: the code index, git state, and your Claude Code sessions.

Claude reaches the dashboard through its **MCP tools** (\`phd_*\`). You reach it through the browser — the layout adapts to a phone or a tablet, so you can check on work away from your desk.

What you will find here:

| Page | What it holds |
|---|---|
| **Projects** | One page per project: board, SOP, prompt, sessions, code, knowledge, files, activity |
| **Boards** | Every board; each card is a task or a bug |
| **Sessions** | Claude Code sessions from all your computers, live |
| **Devices** | The computers that are signed in, and what each last sent |
| **Machine** | Only when the dashboard runs on your own machine with sign-in on: its processor, memory, disk, open ports and the Claude Code programs running on it. Admins only |
| **Connect** | The exact commands to connect a new computer |
| **Files** | Everything that was ever uploaded, per project, with delete |
| **Drive** | Shared documents and folders |
| **Access** | Tokens, devices, connected apps, people, the audit log |`,
  },
  {
    id: "deploy",
    title: "Put it on Google Cloud",
    body: `One command creates everything and can be run again at any time to update:

\`\`\`
./deploy/deploy.sh --project <your Google Cloud project> --region <region>
\`\`\`

Run it from **Cloud Shell** (nothing to install) or any machine with the \`gcloud\` CLI signed in. It:

1. turns on the APIs it needs;
2. creates the **Firestore** database, its **indexes** and expiry rules (from \`deploy/firestore.indexes.json\`);
3. creates the **Cloud Storage bucket** and the folders the app uses;
4. creates a service account with access to only that database and bucket;
5. creates the secrets (in Secret Manager — never printed into a file);
6. builds and deploys the app to **Cloud Run**, with every setting mapped;
7. schedules the nightly clean-up;
8. asks the running app to check itself, and prints the address and a one-time **setup code**.

Afterwards **Settings → Cloud** shows the same self-check (database, indexes, bucket folders, secrets, scheduler) with a **Repair** button.

**Trying it without Google Cloud:** \`PHD_DB_BACKEND=memory npm run dev\` starts it on \`http://127.0.0.1:4319\` with nothing saved. To run against the real database engine locally, start the Firestore emulator (\`npm run emulators\`) and set \`FIRESTORE_EMULATOR_HOST=127.0.0.1:8085\`.

**Coming from the old local version?** \`npm run import-sqlite -- --db ./data/phd.db --objects ./data/objects\` copies that workspace into Firestore and the bucket once: projects, boards, cards (old tasks and issues become cards), notes, files. Add \`--dry-run\` first to see what would move. API keys and stored git credentials are not copied — make new ones.`,
  },
  {
    id: "first-run",
    title: "First sign-in, people and access",
    body: `1. Open the address the deploy printed and enter the **setup code**, your name, email and a password. The first person to do this becomes the **owner**; the code is not needed again.
2. **Access → People** invites others with a link. Each person signs in with their own account.
3. If enabled, choose **Log in with GitHub** or **Continue with Google**. Use the verified email for your workspace invitation. If Firebase asks you to link GitHub, confirm your existing Google account or password once. Firebase also emails reset links through **Forgot your password?**. Signing in does not save a repository connection.
4. **Access → Sign-in** (owners) chooses which ways in are on — email and password, Google, GitHub — whether a person may be signed in on several browsers at once (and at most how many), and how many days a sign-in lasts (1 to 90; 30 to start). You cannot switch off the last way in that you use yourself. Switching a way off stops new sign-ins with it; browsers already signed in stay until you sign them out.

**Access** is where everything that can reach the workspace is listed, and can be cut off:

| Tab | What it is |
|---|---|
| **Tokens** | API tokens for scripts and CI. Shown once when created. Scope: read, write or admin |
| **Devices** | Computers signed in with \`phd login\`. Removing one revokes its token |
| **Connected apps** | MCP clients that signed in through the browser (OAuth) |
| **Browser sessions** | Where you are signed in; sign any of them out |
| **People** | Members, roles, invitations; **Sign-ins** shows a person's browsers and devices and signs them out of one or all; turn someone off (signs them out, stops their tokens) or remove them |
| **Sign-in** | Owners: the ways in, browsers per person, how long a sign-in lasts |
| **Audit** | Sign-ins, token use, refusals, changes to the sign-in settings |

When a workspace allows one browser at a time (or a set number), signing in on a new browser signs that person out of the one they used least recently, and the page tells them. Computers signed in with \`phd login\` and API tokens are never signed out by this.

A token is a secret: paste it only into the tool that needs it — never into a chat, a card or a commit.`,
  },
  {
    id: "connect",
    title: "Connect a computer",
    body: `**Only using the dashboard?** Sign in through your browser. Skip all Terminal steps.

**Using Claude Code on a new laptop?** Install the agent once. You can download it directly from **Connect** without cloning the PhD Engineer repository.

**Already connected?** Run \`phd status\` in your project folder. If the right project appears and \`phd doctor\` says **All good**, skip setup.

### Once per Mac or Linux computer

1. Make sure Node.js 18 or newer, npm, curl, Git and Claude Code are installed.
2. Open [Connect](/connect). Copy **Download and install on macOS or Linux** and paste it into Terminal from **any folder**. Wait for the version number. The private command expires in 15 minutes. Reload Connect if you need a fresh one.
3. Copy the \`phd login --url\` command from Connect into the same Terminal window. Check that the codes match and approve the computer in your browser.
4. After Terminal confirms sign-in, run \`phd setup\` once to enable Claude Code tools, session uploads and Git updates. You can close the browser.

**Skip the local install commands if you used the download.** If you already have the PhD Engineer repository and prefer to install from it, expand **Install from an existing local copy** on Connect. Choose one command matching your folder in place of step 2. Keep that copy on disk.

### Once per project folder

1. Open your actual Git project on the new laptop. If its files are missing, first clone or transfer that project. On a Mac, type \`cd\` and a space in Terminal, drag the folder from Finder and press Return.
2. Run \`phd link\` in that folder. Choose the **existing project** to keep its board and documentation. If you know its reference, you can use a command such as \`phd link --project proj1\` instead. Choose \`n\` only for a new project.
3. Run \`phd status\` to check the folder and project name, then \`phd doctor\` to check the connection. Open a fresh Claude Code session there.

**Prefer to sync only while working?** Run \`phd context stop\` from any folder on this laptop. Claude can still sync during work. See **Control background sync** for how to refresh one project or resume regular checks.

### Get updates on each computer

The dashboard checks for a new release when its live connection opens or reconnects. An untouched tab can reload automatically. If you see **Dashboard update available**, save your work and choose **Reload dashboard**. A hidden tab checks when you return.

**The Terminal agent updates manually.** In [Devices](/devices), look for **Update to** beside an older agent. On that computer, open [Connect](/connect#agent) and run the download command in any Terminal folder. Check the printed version. Your sign-in and project links stay in place. Restart Claude Code to use the new agent. Devices shows the last version the computer reported.

### Command reference

Use these commands as needed. If Terminal cannot find \`phd\`, add \`~/.local/bin\` to your PATH.

Linking creates \`.phd.json\` with the project reference and \`.phd/SOP.md\` with its instructions. The link command adds an import for the instructions to \`CLAUDE.md\`. GitHub and GitLab remotes are detected automatically. Choose the account under **Code** for private repository access.

| Command | Does |
|---|---|
| \`phd status\` | who am I, which project is this folder, when things last synced |
| \`phd doctor\` | checks address, token, hooks, MCP — and prints the fix for each problem |
| \`phd index\` | walk the code → features, stack, directory, Rust crates, Frappe apps |
| \`phd git\` | send the git state (add \`--fetch\` to refresh "behind") |
| \`phd sync\` | upload Claude Code sessions (the hooks do this during and after every turn) |
| \`phd pull\` | bring this project's latest session from another computer, to continue it here |
| \`phd context sync\` | Refresh the project snapshot and sync docs in this Git checkout |
| \`phd docs sync --delete\` | Publish reviewed page removals to the Bin |
| \`phd setup --remove\` | take out exactly what setup added |
| \`phd logout\` | forget and revoke this machine's token |

**Keep every computer up to date**

1. In the Git folder, run \`phd setup\` and \`phd link\`. The agent creates \`phd documentation/dev documentation\` and \`phd documentation/user documentation/screen shots\`.
2. Write developer and user pages as Markdown. Save pictures in **screen shots**. Claude gets the documentation rule in the SOP, prompts and fetch reminders.
3. Use \`phd context sync\` or let Claude finish a turn. Check **Knowledge → Docs** for each computer’s folder, branch, last report, context and local and cloud documentation times. See **Guide → Control background sync** for how to pause downloads between Claude sessions or refresh a single project.
4. Use **Devices → Mark offline** to pause that machine for all linked projects. Choose **Resume device** to let it catch up.
5. For a conflict, save the local text separately and compare it with the cloud. \`phd docs pull --accept-cloud\` saves replaced files outside Git and downloads the cloud versions. Merge your edits, then run \`phd docs sync\`. Review all removed files before using \`phd docs sync --delete\`.

Run \`phd context status\` for the private context file location. Use \`phd context show\` to read the last copy offline. This includes instructions, boards, memory, notes, roadmap, recent activity, session and file listings, and Git reports. Use \`phd pull\` for a full conversation and Git to exchange code.

**Only the tools, nothing installed** — any MCP client can connect straight to the hosted endpoint and sign in through the browser:

\`\`\`
claude mcp add --transport http phd https://<your dashboard>/api/mcp
\`\`\`

That gives Claude the tools, but not the hooks: without \`phd setup\` the SOP is not re-injected and sessions are not synced.`,
  },
  {
    id: "sync",
    title: "Control background sync",
    body: `**Start or stop from any folder in Terminal. For a one-time sync, open the linked project folder.** Once you sign in with \`phd login\`, you can close the browser.

| What you want | Where to run it | Command |
| --- | --- | --- |
| Pause background downloads on this computer | Any folder | \`phd context stop\` |
| Resume background downloads on this computer | Any folder | \`phd context start\` |
| Refresh one project and sync its documentation once | That project’s linked Git folder | \`phd context sync\` |

**To keep your laptop quiet between sessions**, run \`phd context stop\` once. This pauses recurring checks for all linked projects and marked skills on this computer. Other computers keep their settings. Claude Code can still send conversation and Git updates, sync documentation when it finishes a turn, and check marked skills when you open a linked project.

**To sync once while background downloads are off**

1. Open Terminal in your linked project. On a Mac, you can type \`cd\` followed by a space, drag the project folder from Finder into Terminal and press Return.
2. Run \`phd status\`. Check the project name and folder before continuing. If you see the wrong project, change folders.
3. Run \`phd context sync\`. Review the uploaded and downloaded file counts. In **Knowledge → Docs**, refresh the status and look for your computer’s latest check. Background downloads stay off.

For example, if your linked folder is called **My website** on the Desktop, start here.

\`\`\`sh
cd "$HOME/Desktop/My website"
phd status
\`\`\`

After confirming the project name, run this command.

\`\`\`sh
phd context sync
\`\`\`

**To resume regular checks**, run \`phd context start\`. While running, the agent checks for project changes about once a minute and marked skills about every five minutes. After a restart, run the start command again if you want regular checks.

**To skip skill checks even when Claude starts**, run \`phd skills auto off\` from any folder. Use \`phd skills auto on\` to allow them again. You can always check marked skills once with \`phd skills sync\`.`,
  },
  {
    id: "sharing",
    title: "Read, export and share",
    body: `**Read Markdown**

Use the eye for **Preview** or the two columns for **Side by side** in a Markdown field. The expand button opens the full screen. Press Escape to return. On a saved page, use the expand icon beside the text. Editing in full screen does not save a draft automatically.

**Find a page in its folder**

1. Open a project and choose **Knowledge → Docs**. The list follows the folders inside \`phd documentation\`. Select a folder to open or close it, or use **Expand all**.
2. Type a word from a title or a folder in **Search pages**. Each result shows its folder. Guests get the same list for the pages you share.
3. On a Frappe bench, keep one folder for each app. Start file names with \`01-\`, \`02-\` to set the order. \`README.md\` comes first.

**Download documentation**

1. Open a project and choose **Knowledge → Docs**. Select the project or app you want.
2. Choose **Download ZIP** to save both audiences and synced screenshots in that selection. Extract the ZIP before opening pages so relative image links work.

**Give someone read access**

1. As the owner, choose **Share docs**, **Share project**, or open a folder in Drive and choose **Share folder**. A project view shows the name, description, columns and card titles. Drive includes all files and subfolders, including later additions. Share a dedicated folder if only a few files should be visible.
2. Enter the reader’s exact Google account email. For docs, select an open page, one audience or both. Leave ZIP downloads off unless you want to allow them. A shared audience includes future pages.
3. Choose **Grant view access**, then **Copy link** and send it to the reader yourself. They can also choose **Open Guest Portal** on the login page and sign in with that Google account.
4. Return to the same sharing dialog or open **Access → Guest Portal** to review all links and **Revoke** a link. Each grant is independent. Check for overlapping access, including parent folders and existing workspace membership. Revocation stops future access through that link. Readers can keep copies of anything they have already seen or saved.`,
  },
  {
    id: "sop",
    title: "How Claude never forgets the SOP",
    body: `Each project has a numbered **SOP** (its tab on the project page): the steps to follow for every change. A long session forgets instructions it was given once, so the SOP is put in front of Claude **four ways**, all automatic after \`phd setup\` + \`phd link\`:

1. **At session start** — and again on resume — a hook injects the standing brief: the SOP in full, what you are waiting on, open cards, memory.
2. **After every compaction** the same brief is injected again, so a summarised conversation still has the rules verbatim.
3. **With every prompt** a short digest of the SOP rides along, plus any new feedback you left on a card — each piece of feedback is shown once per session.
4. **In the repository**: \`.phd/SOP.md\` is rewritten when the SOP changes and \`CLAUDE.md\` imports it, so the rules are in context even on a machine where the hooks are not installed.

A hook never blocks you: if the dashboard cannot be reached it stays silent and Claude Code carries on.

The working loop the SOP asks for:

- **Put the work on the board first** — one card in *Working on it*, with what, why, and how you will know it is right.
- **Log as you go** (\`phd_log\`) — the request in your words, then what was done and why.
- **Write down what the code cannot tell** (\`phd_add_memory\`) — a constraint, a decision, a reason.
- **Never mark a card Done.** Claude moves it to *UAT* with how to check it; you accept it.

The test: if this session ended right now, could the next one — on another computer — pick up from the board, the log and the memory alone?`,
  },
  {
    id: "board",
    title: "The board: one card per piece of work",
    body: `Cards are the only unit of work. A card is tagged **task** or **bug** (you or Claude can set or change the tag) and moves through the lanes:

*To do → Working on it → Testing → UAT → Done*

- **Both of you write to it.** Claude adds and moves cards and records why on each move; you can add, edit, move and delete cards. Every change lands in the card's history with who made it.
- **UAT is the review lane.** Leave feedback, **Request rework** (the card goes back with your reason) or **Accept** — the only way to *Done*, and yours alone. Claude sees your feedback with its next prompt.
- **Refresh** gets the latest board without clearing your search or filters. While the page is visible, changes from Claude or another device appear automatically. Return to a hidden tab to catch up.
- **All**, **Tasks** and **Bugs** count open work in To do, Working on it and Testing. UAT and Done stay visible and searchable. Requesting rework puts the card back in the count.
- A card has a short reference such as \`#card12\`; projects have \`#proj3\`. Claude's tools accept either the id or the reference.

**On a Frappe bench** one board serves many apps, so each card also names its **app** (a chip on the card). The picker above the lanes narrows the board to one app, or to the cards not filed under any. When Claude picks up a card, the briefing it gets — folder, that app's SOP, connected projects — is for the card's app.

On a phone the lanes sit side by side and you swipe between them; open a card to read it and move it with its lane picker.`,
  },
  {
    id: "sessions",
    title: "Claude sessions on every device",
    body: `While Claude works — after a tool call, at most every 20 seconds — and again when it has answered, the agent uploads what is new in the Claude Code transcript, so **Sessions** shows every conversation from every computer — live, and readable from a phone. (A computer set up before December 16, 2026 uploads at the end of each turn until \`phd setup\` is run on it once more; \`phd doctor\` says so.) Open one to read it turn by turn; a session belongs to the project its folder is linked to.

- **Name** a session so you can find it again, and **star** the ones you return to. Search matches the name, the title, the folder and the device.
- **Continue on another computer:** in the same project folder there, run

  \`\`\`
  phd pull
  claude --resume <session id>      # phd pull prints the exact line
  \`\`\`

  \`phd pull\` downloads the latest session of this project (or the one you name) into Claude Code's own folder. It never overwrites local work: if this machine has turns the dashboard does not, it tells you to run \`phd sync\` first.
- An image pasted into Claude Code is saved as a file of that project — see **Files**.
- **Delete** a session from the dashboard to drop its synced copy; the transcript on the computer is never touched.

The transcript is stored exactly as Claude Code wrote it. It contains whatever Claude read — file contents, command output — so treat access to the dashboard like access to your code.`,
  },
  {
    id: "files",
    title: "Files: everything that was uploaded",
    body: `**Files** lists every file in the workspace, whichever way it arrived:

| Source | Where it came from |
|---|---|
| **Pasted / dropped / picked** | an image put into a card, a note, a document or the SOP in the browser |
| **Claude** | an image pasted into a Claude Code prompt on any of your computers |
| **Asset** | a logo, icon or picture added to a project's assets |
| **Drive** | a file uploaded to the Drive |

**Drag and drop** files from your computer into an open **Drive** folder or **Project → Files → Assets**. In **Skills → Add skill**, drop a folder or ZIP, review it, then choose **Add skill**. In **Settings → Resources**, open a Google Cloud product and drop one SVG on **Replace icon**. You can also use the buttons to choose files. In Drive, drop on blank space for the open folder or directly on a folder in the grid or list. Check the highlighted destination before releasing.

To add a picture, drop it into a document, a rich text box or the **Write** or **Side by side** view of a Markdown editor. You can also paste it or choose **Insert image**. Save the page after the picture appears.

**Find a documentation page** in **Knowledge → Docs** or the **Guest Portal**. Choose an audience if both are available. Type part of a title in **Search pages** and select a result. On a phone the list appears above the page. A single shared page opens directly.

Filter by project, by kind, or to the ones **not used anywhere**; each row shows its size, who added it, when, and where it is shown. The same list, already narrowed, is on each project's **Files** tab.

- **Delete** one file, or select many and delete them together. A file that a card or note still shows is skipped and you are told where it is used; delete it anyway only if you mean to.
- **Automatic clean-up:** once a night, pasted files that nothing shows any more and that are older than the retention period are removed. Set the period (or turn it off) under **Settings → Files**. Assets and Drive files go to the **Bin** first, which empties on its own schedule.`,
  },
  {
    id: "search",
    title: "Search: find anything from any page",
    body: `Press **Ctrl K** (**Cmd K** on a Mac) on any page, or **Search** on top of the sidebar (the magnifier in the top bar on a phone). One box searches the whole workspace: projects, boards, cards, notes, documents, memory, roadmap items, SOP steps, cheat sheets, abbreviations, Drive file names, sessions, devices and skills.

- **Type a few words.** Every word has to be found, so more words narrow the list. A title match comes before a match in the text, and a ref such as \`#task34\` goes straight to that card. Capitals and accents do not matter; spelling does.
- **Move with Up and Down, open with Enter.** Ctrl or Cmd with Enter opens in a new tab. Esc closes.
- **With nothing typed** the box shows what you opened lately and every page of the app, so it is also the quickest way to move around. The list of what you opened is kept in this browser only and is cleared when you sign out.
- **What it does not look in:** the Bin, the text inside a session's transcript, the contents of files, and the log. A session is found by its name, the first thing asked in it, its folder, branch and device; a file by its name.
- **When part of the workspace could not be read,** the box says which part was left out, so an empty answer is never mistaken for "it does not exist".

Claude has the same search as the tool \`phd_search\`, and uses it before asking you where something is.`,
  },
  {
    id: "skills",
    title: "App global skills: kept in one place, updated in one click",
    body: `A **skill** is a folder with a \`SKILL.md\` and any other files Claude needs for one kind of work: references, scripts, data. The **App global skills** (the **Skills** page) keep the workspace's skills in the dashboard's object store — Cloud Storage, S3 or a folder on your Mac — so every project, every computer and every Claude has the same ones, with no default limit on folder size, file size, file count or total library storage.

- **Add one:** press **Add skill** and choose a whole folder or a ZIP. For a regular folder, check the generated skill name before uploading. Subfolders stay together. Extract unusual or very large archives first. Keep this tab open until the upload finishes. From a computer: \`phd skills push <folder>\`. Only the files the bucket does not have yet are sent, and a large file goes straight to the bucket.
- **Lay a big skill out so Claude reads little:** \`SKILL.md\`; \`index.md\` with every topic in one table (topic, file, one line) and the sources it came from; \`topics/<topic>.md\`, one topic a file; and \`learn/\`, a guide for someone new to the subject, part by part from the first step to expert, each part saying what it needs first. **Download template** on the Skills page gives you these files to fill in. A large skill without an \`index.md\` is marked **No index.md**; it still works and can still be published.
- **Claude reads it when a task needs it:** Claude lists the skills, opens one skill's \`SKILL.md\`, reads its \`index.md\` when it has one, then only the topic files the task needs. Nothing else is loaded. The session brief names the published skills.
- **Name a skill in a prompt:** in a project's **Prompt** tab, type \`//\` and choose from the list; it inserts \`skill:<name>\`. The work prompt Claude gets then tells it to load that skill before it starts.
- **When a skill is missing:** Claude says so and offers to write it. When you agree, it researches the subject at its official sources and proposes the skill in this layout (or start it yourself with the \`write_skill\` prompt). When Claude learns something a skill should hold, it sends an update request with a note of what changed and where it came from.
- **Update requests wait for the owner:** a version sent by Claude, by a computer or by someone on your team is saved as an update request and used by nobody. **Update requests** on the Skills page lists each one with who sent it, what they say changed, and how it stands against the standard checks. A request's own page shows every check, passed or to look at, and what would change against the published version. **Update all** publishes everything waiting. A version that pre-approves tools, defines hooks, runs a command on load or seems to hold a credential is not included: open it, look, and press **Publish**. Only the owner publishes; a team member cannot, and a token never can, not even the owner's own.
- **The standard checks:** SKILL.md has a name and a description; no pre-approved tools, hooks or command on load unless meant; no file that looks like a key or password; scripts are noted; a large skill has an \`index.md\`; every file SKILL.md and index.md link to is in the skill; and a note says what changed. Claude is told the same list and checks before it sends.
- **Auto-sync on your computers**. On **Skills**, mark the published skills you want or choose **Select all shown** after filtering. Choose **Enable auto-sync**. Only those skills download and receive published updates in \`~/.claude/skills\`. **Disable auto-sync** keeps local copies. After installing the latest agent from **Connect**, run \`phd skills auto on\`. Marked skills are checked when you start a linked Claude Code session and about every five minutes while background downloads run. See **Guide → Control background sync** to pause either check. Use \`phd skills sync\` to check now and \`phd skills status\` to review skipped changes.
- **Manual transfers**. Run \`phd skills install <name> --full\` to download any published skill. Run \`phd skills push ~/.claude/skills/<name>\` to send a folder for review. Uploads always require your action. Replace \`<name>\` with the actual skill name. Edited copies remain local. Project skills stay separate.
- **Versions:** every version is kept. Open an older one and publish it to go back.
- **Deleting:** a deleted skill is gone from every list and tool at once, and can be restored for 30 days from **Deleted** on the Skills page.

Whether big files can go straight to the bucket is shown under **Settings → Cloud** as **Big files**. When they cannot, they pass through the app in parts: slower, and nothing else changes.`,
  },
  {
    id: "code",
    title: "Code, Git, Rust and Frappe",
    body: `The dashboard cannot see your disk, so the project's **Code** tab shows what the agent last sent:

- **Features · Stack · Directory** — from \`phd index\`: the folder map, the features it found, libraries, and which feature depends on which.
- **Languages** under **Code** shows the percentage of recognized source bytes per language. Run \`phd index\` in the linked project folder to update the local counts. Where a GitHub repository is set, you can also see GitHub’s report.
- **Compare a computer** under **Code → Git**. Run \`phd git --fetch\` inside its linked folder, then press **Check GitHub** for that device. Compare the timestamps. Open **Committed differences** for files changed between commits and review uncommitted files separately. A check never merges or pushes changes.
- **Built on** lets you pick multiple technologies in **New project** or **Overview → Edit**. Check each item, click outside the list, then create or save the project. Choose **Clear** to return to **Not set**. A project can show both **Frappe** and **Rust** under **Code**.
- **GitHub token status**. Open **Settings → Git credentials**. Each saved GitHub account shows the last check and expiry date in local time when available. **Active** means GitHub accepted the key. **Expired** means the known date has passed. **Invalid or revoked** means access failed. **Could not verify** means you can try **Check status** again. The dashboard warns the owner 7 days before a known expiry. **No expiry reported** means GitHub supplied no date, so advance reminders are unavailable for that key.
- **Update GitHub access**. In **Settings → Git credentials**, find the row showing your project. Choose **Update access** and select **Fine-grained token**, **Classic token** or **GitHub OAuth**. For a token, enter the replacement, use **Check only** to test it and choose **Check and update**. For OAuth, choose **Reconnect with GitHub** and authorize the same account. The app checks the account and pull request access for every linked project before saving. Each project keeps its assignment. For a new GitHub account, use **Add account**.
- **Connect GitHub** is optional. Local Git, documentation and context sync work without a GitHub token. Enter the GitHub repository address under **Overview → Edit** or **New project**. Choose **Connect GitHub**. Select **Include private repositories** only if needed. Choose **Authorize on GitHub**, check the account and permissions, then **Save** the project. From **Code → Git**, confirm the displayed repository with **Use it**. Repeat for another account. GitHub OAuth can grant read and write access across repositories. For access to just one repository, choose a fine-grained token instead.
- **Git** — from \`phd git\`: branch, ahead/behind, changed files, per computer. To add GitHub accounts using tokens, open **Settings → Git credentials → Add account** for each one. Give it a name, paste a token for that account, use **Check only** to verify the username and then **Check and save**. In **New project** or **Overview → Edit**, enter the repository address and select a **GitHub account**. Each project uses one account for pull requests. Check **Code → Git** to see which account is in use. Fetch, pull, commit and push stay in your terminal.
- **Rust** — for a project whose framework is **Rust**: the workspace's crates, editions, features, dependencies and binaries, read from \`Cargo.toml\`. A Rust project also gets Rust steps in its default SOP (\`cargo fmt\`, \`clippy\`, tests; typed errors; \`// SAFETY:\` on every \`unsafe\`).
- **Frappe** — for a bench: its apps, each with its own modules and doctypes. Press **Set as project app** beside the app you work on. Claude keeps in-depth memory of that app in \`apps/<app>/.claude\` and what all apps share in the bench’s own \`.claude\`. If the memory is missing, Claude writes it in the next session on a linked computer and commits it in the app’s repository. Apps marked **Stock app, read-only** are never changed.

Choose the framework when you create the project, or with \`phd link --create "Name" --framework rust\`. Re-run \`phd index\` after large changes; Claude can do it with the local tool \`phd_index_project\`.`,
  },
  {
    id: "tools",
    title: "MCP tools Claude uses",
    body: `A token with **read** scope sees only the read tools. Nothing that manages access (tokens, people, settings) is a tool.

- **Start here:** \`phd_briefing\` (the standing brief for a project), \`phd_project_context\`, \`phd_guide\`, \`phd_health\`, \`phd_resolve_ref\`.
- **Find anything:** \`phd_search\` (one search over projects, boards, cards, notes, docs, memory, roadmap, SOP, cheat sheets, abbreviations, Drive file names, sessions, devices and skills; best match first, with the ref or id the next tool takes). Use it before asking a person where something is.
- **Projects:** \`phd_list_projects\`, \`phd_get_project\`, \`phd_create_project\`, \`phd_update_project\`, \`phd_connections\`, \`phd_connect_app\`.
- **Board:** \`phd_list_boards\`, \`phd_get_board\`, \`phd_get_card\`, \`phd_card_history\`, \`phd_create_board\`, \`phd_add_card\`, \`phd_update_card\`, \`phd_move_card\`, \`phd_card_feedback\`.
- **SOP, prompt, memory, log:** \`phd_list_sop\`, \`phd_add_sop\`, \`phd_update_sop\`, \`phd_work_prompt\`, \`phd_set_work_prompt\`, \`phd_list_memory\`, \`phd_add_memory\`, \`phd_delete_memory\`, \`phd_revive_memory\`, \`phd_list_log\`, \`phd_log\`, \`phd_add_roadmap\`.
- **Docs and stack:** \`phd_list_docs\`, \`phd_add_doc\`, \`phd_set_feature_docs\`, \`phd_list_cheatsheets\`, \`phd_set_cheatsheet\`, \`phd_resources\`, \`phd_resource_doc\`, \`phd_add_resource\`, \`phd_set_resource_doc\`.
- **Files, assets, Drive:** \`phd_list_files\`, \`phd_delete_files\`, \`phd_list_assets\`, \`phd_list_folders\`, \`phd_add_folder\`, \`phd_set_icon\`, \`phd_tag_asset\`, \`phd_set_palette\`, \`phd_list_drive\`, \`phd_search_drive\`, \`phd_drive_folder\`, \`phd_add_drive_doc\`.
- **App global skills (the skills library):** \`phd_list_skills\` (what each skill is for), \`phd_get_skill\` (its SKILL.md and file list), \`phd_read_skill_file\` (one file, a part at a time), \`phd_search_skill\`, \`phd_publish_skill\` (saved as an update request, then waits for the owner to publish it). Only published versions are served.
- **Sessions:** \`phd_list_sessions\`, \`phd_get_session\`.
- **Git:** \`phd_git_status\`, \`phd_git_prs\`, \`phd_git_create_pr\`, \`phd_git_merge_pr\` (merging is your call).
- **Local, from the agent on this computer:** \`phd_index_project\`, \`phd_git_sync\`, \`phd_sync_session\`.

Tools are for Claude to call. Two more things are for **you**:

- **Attach** something to the conversation as a resource: the guide (\`phd://guide\`), a project's standing brief (\`phd://projects/<id>/brief\`), a published skill (\`phd://skills/<name>\`) or one of its files (\`phd://skills/<name>/<path>\`). Your Claude client lists them where it lists things to attach.
- **Start** a prompt from your client's command list: \`use_skill\` (a skill's name, and optionally the task) loads that skill and tells Claude to work by it; \`start_work\` (a project) loads the project's standing brief first; \`write_skill\` (a name, and optionally the subject) has Claude research a missing skill and propose it.

Both only read, and both show only published skills.

A project is named by its id or its reference (\`#proj3\`); a card by its id or \`#card12\`; a lane by its title.`,
  },
  {
    id: "data",
    title: "Where your data lives",
    body: `- **Firestore** holds every project, board, card, note, log entry and session index. Collections are named \`phd_…\`.
- **The Cloud Storage bucket** holds file bytes: pasted images, assets, Drive files and the raw Claude Code transcripts.
- **Secret Manager** holds the secrets the app needs. Stored git credentials are encrypted with a key kept there.
- Nothing is kept on the Cloud Run instance, so it can scale to zero and restart without losing anything — and several of your devices can be open at once and see each other's changes live.

**Deleting:** almost everything you delete — a project, board, lane, card, note, document, SOP step, asset or Drive file — goes to the **Bin** and can be put back exactly where it was until the Bin empties. Pasted files and synced sessions are deleted immediately.

**Backups** are Google Cloud's: turn on Firestore scheduled backups or point-in-time recovery, and object versioning on the bucket, for the retention you want (\`deploy/README.md\` has the commands).

**Because the state lives here and not in the chat**, you can \`/clear\` or close Claude Code freely: the next session — on any computer — starts from the brief.`,
  },
];

/** One combined markdown document (for Claude to read the whole guide at once). */
export const guideMarkdown = (): string =>
  GUIDE.map((s) => `# ${s.title}\n\n${s.body}`).join("\n\n---\n\n");
