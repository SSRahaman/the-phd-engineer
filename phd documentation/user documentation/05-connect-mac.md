[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Connect a Mac or Linux computer to Claude Code

The **agent** is a small helper called `phd`. It lets Claude Code use your dashboard, sends conversation updates and reports the state of linked projects. You can use the web dashboard without installing it.

| What you want | What to do |
| --- | --- |
| Use the dashboard in a browser | Sign in. Skip this page |
| Use Claude Code on a new Mac or Linux computer | Do **Once for each computer**, then **Once for each project folder** |
| Use one more project on a connected computer | Do **Once for each project folder** |
| Update a computer named in an update notice | Go to [Update an existing agent](#update-an-existing-agent) |
| Keep the laptop quiet between sessions | Nothing. It asks the dashboard only while you work in Claude Code, unless you [switch background sync on](#control-background-sync) |

**Already connected on this computer?** Run `phd status` and `phd doctor` in the project folder. If the project is correct and you see **All good**, you are finished.

## Before you start

You need Node.js 18 or newer, Git and Claude Code on the computer.

1. On a Mac press **Command + Space**, type **Terminal** and press **Return**. On Linux open **Terminal** from your applications menu.
2. Type `node --version` and press **Return**. A number such as `v22.1.0` is right.
3. Do the same with `git --version` and with `claude --version`.

If Terminal says **command not found**, install that program first. Node.js comes from [nodejs.org](https://nodejs.org). Then open a new Terminal window and check again.

## Once for each computer

Open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect) on that computer. Each command there is in a grey box, and the button at its right end copies it. Paste it into Terminal with **Command + V** and press **Return**. In many Linux terminals you paste with **Ctrl + Shift + V**. Any folder will do.

1. Run the command under **Download and install on macOS or Linux**. It ends with a line such as **phd 0.3.9 is installed**. The two commands in that line are steps 3 and 4.
2. Run the command under **Keep phd available in every new Terminal window**. It says nothing, and that is right. On Linux, write `~/.bashrc` in place of `~/.zshrc`.
3. Run the command under **Sign in to this dashboard**. The page **Approve a device** opens in your browser. Check that it shows the same code as Terminal, give the computer a name if you like, and choose **Approve**.
4. Run the command under **Set up Claude Code**. It installs the skill, registers the dashboard tools in Claude Code and adds automatic actions called hooks.

![The page Connect with its four commands and the copy button of each](screen%20shots/connect-commands.webp)

The first command contains a private download pass that is valid for 15 minutes. If it has expired, reload **Connect** and copy a fresh one. Keep the command out of messages and screenshots. Your projects stay on your computer.

This is the page of step 3. Choose **Approve** only for a request you have just started yourself.

![The page Approve a device with the code, the name Home Mac and the button Approve](screen%20shots/approve-device.webp)

**You should see** the computer in [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices).

> Conversations in linked projects may include code, pasted text and command output. Check that you are comfortable storing them on this dashboard. Keep passwords and keys out of conversations. If you only need the web board, stop before step 4.

**Already have a local copy of the PhD Engineer repository?** You do not need one. If you prefer it, open **Install from an existing local copy** on Connect and use a command from there in place of step 1. Keep the copy on the disk afterwards.

## Once for each project folder

The folder has to be on this computer already. If its files are missing, get them with Git first.

1. Open Terminal in the folder of your project, such as **My website**. On a Mac, type `cd` and a space, drag the folder from Finder into Terminal and press **Return**. On Linux, open Terminal from the folder in your file manager.
2. Run `git status`. If it says **not a git repository**, this may be the wrong folder. For a project you got from GitHub, open the folder that came from there. Only for a brand-new project, run `git init` here.
3. Run `phd link`. Type the number that stands in front of your project and press **Return**. Type `n` only to make a new project.
4. Run `phd doctor`.

![Terminal with git status and phd link, where 3 was typed for the project My website](screen%20shots/link-folder.webp)

**You should see** the words **All good** at the end. Open a new Claude Code conversation in that folder.

**Took the wrong project?** In the list in Terminal, each project has a short name behind it, such as **#proj1**. In the same folder, run `phd link --project proj1` with the short name of the right one.

**Linked a folder by mistake?** In that folder, run `phd unlink`. It asks what happens with the project, and your files stay as they are. [Take out a project that was linked by mistake](13-several-services.md#take-out-a-project-that-was-linked-by-mistake) explains the answers.

Linking writes `.phd.json` and `.phd/SOP.md` and updates `CLAUDE.md`, so that Claude can read the project rules. Only link a folder you want to share with this dashboard. For a folder that holds several services, read [Several services in one folder](13-several-services.md) first. For a Frappe bench, read [A Frappe bench and all its apps](14-frappe-bench.md).

### The same project on another computer

Do both parts on that computer, and choose the same project in step 3. Its folder may be in another place there. Then run `phd context sync` in the folder. [Knowledge → Docs](08-knowledge.md) shows each computer's name, folder, last check and sync status.

## How do I get updates on each computer?

### Dashboard in your browser

An open dashboard checks for a new release when you come back to its tab. An untouched page reloads by itself. After you interact with it, you see **Dashboard update available**. Save your edits, then choose **Reload dashboard**. The smaller **Refresh** beside the board search only checks for card changes.

![The notice Dashboard update available above a board, with the button Reload dashboard](screen%20shots/dashboard-update.webp)

### Update an existing agent

1. In [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices), look for **Update to** beside a computer. The link opens Connect. It does not update anything yet.
2. On that computer, open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect#agent), copy the first command again and run it in Terminal. Any folder will do.
3. Restart Claude Code.

![Devices, where Office Mac has a link that begins with Update to](screen%20shots/devices-update.webp)

**You should see** a line such as `✓ skill: 0.3.8 → 0.3.9` in Terminal, and the new version in [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices). The PhD Engineer skill in Claude Code is updated too. If the computer was offline, Devices shows the new version after your next Claude Code session in a linked project.

An update keeps your sign-in and your linked projects, and background sync if you switched it on yourself. Skip `phd login`, `phd setup` and `phd link`.

**Do you want another name for a computer?** In [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices), choose **Rename** beside it. Type a name, then choose **Save**. The name stays, also after an update.

**Did Terminal say “Background sync is off from now on”?** Older versions looked for changes every minute, also where nobody had asked for it. That has ended. New rules and pages still arrive while you work in Claude Code. If you want the regular check, [switch it on](#control-background-sync).

**Not sure the skill is up to date?** Run `phd doctor` from any folder. If it says the skill is older than `phd`, run `phd setup --update`. That command does not update `phd` itself. If Terminal answers **unknown option --update**, `phd` is still the older one: start again at step 1 above, and the copied command does both.

### Only the skill, without the agent

A **skill** is a folder of instructions that Claude Code reads. The PhD Engineer skill holds the working method. `phd setup` installs it, so most people can ignore this part. Use it on a computer where Claude Code should know the method and send nothing to the dashboard.

1. On that computer, open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect#agent) and choose **Optional · Only the skill, without the agent**. Copy the command there.
2. Paste it into Terminal in any folder and press **Return**. Wait for **Skill installed**.
3. Restart Claude Code. Type `/the-phd-engineer` to check that Claude finds it.

The skill is stored in `~/.claude/skills/the-phd-engineer`. The `~` stands for your home folder.

### Project rules (SOP)

Each project has its own rules, its **SOP**. In a linked folder, Claude Code gets the current ones when a session starts online, so there is nothing to do. An offline computer catches up on the next successful check. A change to the SOP needs no agent upgrade.

To fetch the rules and documentation now, run this inside the linked project folder. Then open a new Claude Code session.

```sh
phd context pull
```

## Control background sync

**Background sync is off unless you switch it on.** New rules and pages arrive while you work in Claude Code: when a session starts, after each answer and when the session ends. Your own pages are sent after each answer. When Claude works in a second copy of the folder (a Git worktree), they are sent after that branch is merged. For most people that is enough.

Switched on, the computer also looks for changes in its linked projects every minute, and for marked skills every five minutes, even when Claude is not running. Use it if you want to read new pages in the folder without opening Claude Code.

**Start or stop from any folder in Terminal. For a one-time sync, open the linked project folder.** Once you sign in with `phd login`, you can close the browser.

| What you want | Where to run it | Command |
| --- | --- | --- |
| See whether it is on | Any folder | `phd status` |
| Switch background sync on | Any folder | `phd context start` |
| Switch it off again | Any folder | `phd context stop` |
| Refresh one project and sync its documentation once | That project’s linked Git folder | `phd context sync` |

Each computer has its own setting. [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) shows **Background sync on** or **Background sync off** beside a computer with `phd` 0.3.6 or later.

**To sync once**

1. Open Terminal in your linked project. On a Mac, you can type `cd` followed by a space, drag the project folder from Finder into Terminal and press Return.
2. Run `phd status`. Check the project name and folder before continuing. If you see the wrong project, change folders.
3. Run `phd context sync` and wait for the word **Synced**.

![Terminal with phd status, then phd context sync that ends with Synced](screen%20shots/sync-once.webp)

To see it in the dashboard, open the project, then **Knowledge → Docs**, and choose **Refresh status**. It shows the last check of each computer.

**While it runs**, Terminal shows each step. A project with thousands of pages takes some minutes the first time. After that only changed files are sent.

```text
  ✓ Read 1,350 files on this computer
  ✓ Compared: 1,230 files already the same, 120 files to send (31.0 MB)
  Syncing 45 of 120  37%  11.2 MB of 31.0 MB  about 2 min left
```

| What happens | What to do |
| --- | --- |
| It says **Synced** | Nothing. Both copies are the same |
| You want to stop | Press **Control + C**. Nothing is left half done. Run the command again later and it goes on from there |
| The internet drops | Wait. It tries again by itself. After 100 seconds without an answer it stops and names the files that are not done. Run the command again when you are online. Finished files are not sent twice |
| It lists files under a heading | Read the line below the names. It says what to do. All other files are done |
| It says **Not sent to the dashboard** | Each line names a file that stays on your computer, and why. A page needs a name that ends in `.md`, a picture belongs in the folder **screen shots**, and a name cannot have `?` or `:`. Rename or move the file, then run the command again |
| A file is too large | Make the picture smaller than 5.5 MB, or split a page of more than 100,000 characters |

**After the computer restarts**, background sync begins again with your next Claude Code session, if you had switched it on. To begin at once, run `phd context start`.

**To skip skill checks even when Claude starts**, run `phd skills auto off` from any folder. Use `phd skills auto on` to allow them again. You can always check marked skills once with `phd skills sync`.

### If two copies differ

If you and the dashboard both changed a page, the sync leaves that file alone and names it. The other files are done.

1. Save your own text in a file outside the project folder, for example on the desktop.
2. In the project folder, run `phd docs pull --accept-cloud`. The replaced files are kept outside the project.
3. Copy your changes back in and run `phd docs sync`.

### If you deleted a page on this computer

1. In the project folder, run `phd docs sync`. It names each page that is missing here and removes nothing. Read the names.
2. If all of them should go, run `phd docs sync --delete`. It removes them from the dashboard at once, without asking again. They go to the **Bin**.

### Pause everything from one computer

[Pause just one computer](10-access.md#pause-just-one-computer) shows where to choose **Mark offline**. All sync from that computer then stops until you resume it.

## Tools only

If you want a separate client to use dashboard tools without the computer agent, use **Alternative · Connect an MCP client directly** on [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect). MCP is the connection that lets an assistant ask the dashboard to read or change information. For a client that asks for the server address, use `https://phd-engineer-322707862847.asia-south1.run.app/api/mcp` and complete its sign-in. This option leaves out automatic conversation and Git updates.

If something goes wrong, use [Installation and sign-in help](11-help.md).

---

[← Previous](04-skills.md)  ·  [Contents](README.md)  ·  [Next · Give Claude your working rules and a task →](06-work-with-claude.md)
