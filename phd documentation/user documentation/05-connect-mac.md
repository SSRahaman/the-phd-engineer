[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Connect a Mac or Linux computer to Claude Code

The **agent** is a small helper called `phd`. It lets Claude Code use your dashboard, sends conversation updates and reports the state of linked projects. You can use the web dashboard without installing it.

**Already seeing an update notice?** Skip the new laptop setup. Scroll to **Update an existing agent** and follow the steps on the computer named in the notice.

## What do I need on a new laptop?

| What you want | What to do |
| --- | --- |
| Use the dashboard in a browser | Sign in. Skip the Terminal steps. |
| Use Claude Code on a new Mac or Linux laptop | Download the agent from **Connect**, sign in and run `phd setup` once. You can do this from any Terminal folder. |
| Use an existing project on the new laptop | Bring over that project’s Git files. Run `phd link` inside the folder and select the existing project. |
| Keep the laptop quiet between sessions | Nothing. It asks the dashboard only while you work in Claude Code, unless you [switch background sync on](#control-background-sync). |

**You can skip both local npm install commands** if you use the download from Connect. You do not need to clone the PhD Engineer repository.

**Already connected on this computer?** Run `phd status` and `phd doctor` in the project folder. If the project is correct and you see **All good**, skip setup. For an additional project, go to **Link your project folder**. You do not need a second server connection.

![Connect a computer in the Guide, with separate steps for the laptop and each project](screen%20shots/laptop-setup.png)

## Download the agent from Terminal

1. On macOS press **Command + Space**, type **Terminal** and press **Return**. On Linux open **Terminal** from your applications menu.
2. Run the following lines one at a time. You need Node.js 18 or newer, npm and curl for installation. Git and Claude Code are used in the next steps.

```sh
node --version
npm --version
curl --version
git --version
claude --version
```

3. Sign in to [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect). Find **Download and install on macOS or Linux**. Press the copy icon at the right of the first command.
4. Paste it into Terminal in any folder. On a Mac use **Command + V**. In many Linux terminals use **Ctrl + Shift + V**. Press **Return** and wait for the version number.
5. Run `phd --version` in the same window to check. Continue with sign-in below. The agent is installed in your own `~/.local` folder.

The command contains a private download pass valid for 15 minutes. If it expires, reload **Connect** and copy a fresh command. Keep the command out of messages and screenshots. The download contains the agent and skills. Your projects stay on your computer.

![Connect with a copy icon beside the first Terminal command. The example pass is a placeholder.](screen%20shots/connect.png)

Use the copy icon on the live page. The example in this picture cannot download the agent.

**Already have a local copy of the PhD Engineer repository?** You can expand **Install from an existing local copy** instead. Use the Desktop command if your download is at `~/Desktop/the-phd-engineer`. For another location, open Terminal in the folder containing both `the-phd-engineer` and `the-phd-engineer-project-dashboard` and use the second command. Keep the repository there if you chose this method.

## Sign in and enable Claude Code

1. Paste this into Terminal and press **Return**.

```sh
phd login --url https://phd-engineer-322707862847.asia-south1.run.app
```

2. Open the link printed by Terminal. Check the dashboard address and make sure the two codes match. Choose **Approve** only for the request you just started.
3. Wait for Terminal to confirm sign-in. Open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) and look for this computer.
4. If you want automatic syncing, run the next command. It installs the skill, registers the dashboard tools in Claude Code and adds automatic actions called hooks.

```sh
phd setup
```

5. On a Mac, run this line once, so that every new Terminal window knows `phd`. On Linux, write `~/.bashrc` in place of `~/.zshrc`.

```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
```

> Conversations in linked projects may include code, pasted text and command output. Check that you are comfortable storing them on this dashboard. Keep passwords and keys out of conversations. If you only need the web board, stop before enabling sync.

## Link your project folder

On Linux, open Terminal in your project folder from the file manager, then continue at step 3.

1. Find the actual folder you work in, such as **My website**, in Finder. This is a separate choice from where you installed the helper.
2. In Terminal, type `cd` followed by a **space**. Drag the project folder from Finder into Terminal. Press **Return**.
3. Type `pwd` and press **Return**. Check the printed path ends with the intended folder. Stop if you see your whole Desktop, home folder or a different project.
4. Run `git status` to make sure the folder belongs to a Git project. If it fails, open a clone of the repository. For a brand-new project only, double-check the path and run `git init` to start Git.
5. Run `phd link`. If a menu appears, enter the number of the existing dashboard project. Type `n` only to create a new project.
6. Check the connection.

```sh
phd status
phd doctor
```

**Check your result.** Confirm the project name and dashboard address. Look for **All good**. Open a fresh Claude Code session in that folder.

Linking writes `.phd.json` and `.phd/SOP.md` and updates `CLAUDE.md` so Claude can read the project rules. Repeat the linking step for each project folder. For a folder that holds several services, read [One product with several services](13-several-services.md) first. Only link a folder you intend to share with this dashboard.

## Connect another computer to this project

1. On the other computer, open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect#agent). Install the agent if it is missing. If you see an update notice, follow **Update an existing agent** below.
2. For first-time setup, sign in on that computer and run `phd setup` once. Open the project’s Git folder. Its location can differ on each machine.
3. Look for the reference under your project title. For **#proj1**, run `phd link --project proj1`. Use the same reference everywhere. Repeating the link command reconnects an existing checkout.
4. Run `phd context sync`. In [Knowledge → Docs](08-knowledge.md), check each computer's name, folder, Git branch, last check and sync status.

## How do I get updates on each computer?

### Dashboard in your browser

If the tab has been open since before update notices were added, save your work and reload it once. After that, an open dashboard checks for a new release when you come back to it. To check now, switch to a different browser tab, wait 30 seconds and come back.

An untouched page can reload by itself. After you interact with the dashboard, look for **Dashboard update available**. Save your edits, then choose **Reload dashboard**. The smaller **Refresh** button beside board search only checks for card changes.

![Dashboard update notice above a board with a search still in place](screen%20shots/dashboard-update.png)

### Update an existing agent

**The update starts when you press Return in Terminal.** The **Update to** link opens instructions. **Review devices** takes you back to the computer list.

**1. Choose the computer.** Open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) and look for **Update to … in Connect**. Use the computer named in that row. In the example below, only **Office Mac** needs an update.

![Only Office Mac shows Update to 0.3.6 in Connect. The two other computers say whether background sync is on](screen%20shots/device-update.png)

**2. Copy the first command.** On that computer, open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect#agent) and refresh the page. Under **Download and install on macOS or Linux**, click **Copy command** (the two overlapping squares at the right edge of the first grey command box). A check mark confirms the copy.

![The Copy command button on the right of the first grey box under Download and install on macOS or Linux](screen%20shots/connect-update.png)

Use the command on the live page. The picture uses a sample pass. Keep your command private. If 15 minutes have passed, refresh Connect and copy a fresh command.

**3. Run it in Terminal from any folder.** On a Mac, press **Command + Space**, type **Terminal** and press **Return**. Paste with **Command + V**. On Linux, open Terminal and paste with **Ctrl + Shift + V**. Press **Return** to start the update. Wait for the version number.

**4. Check the result.** Look for a line like `✓ skill: 0.3.2 → 0.3.3`. It means the PhD Engineer skill that Claude Code uses is updated too. The new number should match the version offered on Connect.

**5. Restart Claude Code.** [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) shows the new version for this computer and the notice clears. If the computer was offline, the notice clears after your next Claude Code session in a linked project.

**Did Terminal say “Background sync is off from now on”?** Older versions looked for changes every minute, also where nobody had asked for it. That has ended. New rules and pages still arrive while you work in Claude Code. If you want the regular check, [switch it on](#control-background-sync).

An update keeps your sign-in and your linked projects, and background sync if you switched it on yourself. If this computer and project are already set up, skip `phd login`, `phd setup` and `phd link`. Repeat the update only on other computers that need it.

**Not sure the skill is up to date?** Run `phd doctor` from any folder. If it says the skill is older than `phd`, run `phd setup --update`. That command does not update `phd` itself. If Terminal answers **unknown option --update**, `phd` is still the older one: start again at step 1 above, and the copied command does both.

### Only the skill, without the agent

A **skill** is a folder of instructions that Claude Code reads. The PhD Engineer skill holds the working method. `phd setup` installs it, so most people can ignore this part.

Use it on a computer where Claude Code should know the method and send nothing to the dashboard.

1. On that computer, open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect#agent). Open **Optional · Only the skill, without the agent** and press the copy icon.
2. Paste the command into Terminal in any folder and press **Return**. Wait for **Skill installed**.
3. Restart Claude Code. Type `/the-phd-engineer` to check that Claude finds it.

The skill is stored in `~/.claude/skills/the-phd-engineer`. The `~` stands for your home folder.

### Project rules (SOP)

Signing in lets you read a project’s **SOP** in the browser. To give Claude Code those rules on a laptop, open the project’s Git folder and run `phd status`. If the folder has no link, run `phd link` and pick the **existing** project. Each project has its own rules.

With the hooks installed, the next online Claude Code session reads the current rules and refreshes `.phd/SOP.md`. If you switched [background sync](#control-background-sync) on, the computer also checks linked projects once a minute. An offline computer catches up on the next successful check.

To fetch the rules and documentation now, run this inside the linked project folder.

```sh
phd context pull
```

Then open a fresh Claude Code session. You can close the browser. A change to the SOP alone needs no agent upgrade.

## Control background sync

**Background sync is off unless you switch it on.** New rules and pages arrive while you work in Claude Code: when a session starts, after each answer and when the session ends. Your own pages are sent after each answer. For most people that is enough.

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
3. Run `phd context sync` and wait for the result. In **Knowledge → Docs**, refresh the status and look for your computer’s latest check.

For example, if your linked folder is called **My website** on the Desktop, start here.

```sh
cd "$HOME/Desktop/My website"
phd status
```

After confirming the project name, run this command.

```sh
phd context sync
```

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
| A file is too large | Make the picture smaller than 5.5 MB, or split a page of more than 100,000 characters |

**After the computer restarts**, background sync begins again with your next Claude Code session, if you had switched it on. To begin at once, run `phd context start`.

**To skip skill checks even when Claude starts**, run `phd skills auto off` from any folder. Use `phd skills auto on` to allow them again. You can always check marked skills once with `phd skills sync`.

Open [Guide → Control background sync](https://phd-engineer-322707862847.asia-south1.run.app/guide?section=sync) to see these commands in the dashboard.

![The Guide shows which Terminal folder to use for each sync command](screen%20shots/sync-control.png)

## Tools only

If you want a separate client to use dashboard tools without the computer agent, use **Alternative · Connect an MCP client directly** on [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect). MCP is the connection that lets an assistant ask the dashboard to read or change information. For a client that asks for the server address, use `https://phd-engineer-322707862847.asia-south1.run.app/api/mcp` and complete its sign-in. This option leaves out automatic conversation and Git updates.

If something goes wrong, use [Installation and sign-in help](11-help.md).

---

[← Previous](04-skills.md)  ·  [Contents](README.md)  ·  [Next · Give Claude your working rules and a task →](06-work-with-claude.md)
