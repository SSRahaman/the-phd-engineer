[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Solve common problems

The dashboard has a short version of this page. Open **Guide → When something goes wrong**. For a word you do not know, open **Guide → Words you will see**.

**A problem on your computer?** Let `phd` look for it first.

1. Open Terminal in the folder of your project and run `phd doctor`. It checks each part. A line with ✗ is a problem, and the line below it, after **fix**, is the command that repairs it.
2. Run that command, then `phd doctor` again, until it says **All good**.

![Terminal where phd doctor found two problems and names phd setup as the fix](screen%20shots/doctor-fix.webp)

**A notice at the top of the page in the browser?** It says what happened. Choose the button at its end. This notice comes when your sign-in has ended.

![The notice Your sign-in has ended above a board, with the button Sign in again](screen%20shots/sign-in-ended.webp)

Something else? Find the row that matches what you see.

| What you see | What to try |
| --- | --- |
| Unsure where to run a sync command | Run `phd context start` or `phd context stop` from any folder. Run `phd context sync` inside the project you linked. [See the Terminal example](05-connect-mac.md#control-background-sync). |
| A setup code prompt in a workspace you already used | Check the [dashboard address](https://phd-engineer-322707862847.asia-south1.run.app/projects) and your account. An existing workspace should not require you to create a second owner. |
| A blue line runs along the top of the window | The next page is on its way. After a break the first page can take a few seconds, because the server sleeps while nobody uses it. |
| “… could not be loaded” with a **Try again** button | Your work is still there. The page could not ask for it. Check the internet connection and choose **Try again**. A list that is really empty says “yet”, for example “No notes yet”. |
| “… could not be read again” | You see what was loaded before, so it may be old. Choose **Try again**. |
| **The server cannot be reached** at the top of the page | Leave the page open. It reads again by itself: at once when your internet connection returns, and within about 15 seconds when it was the server that was away. If the server was away for longer than half a minute, choose **Try again**. |
| **Your sign-in has ended** at the top of the page | Choose **Sign in again**. You come back to the same page, and a longer text you had begun is still there. A sign-in ends after some days, or when someone ends it under **Access → Browser sessions**. |
| **Sign in** is pale and does not react | The page is still loading. On a slow line this takes some seconds. What you have typed stays there. When the button is dark, choose it |
| No projects yet | Check the name in the sidebar. If this is a new workspace, [create a project](01-start.md). A GitHub connection alone does not create a project. |
| “Agent … available” but no update button | On the computer named in the notice, open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect#agent) and copy the first grey command. Paste it into Terminal in any folder and press Return. |
| Devices still shows an older version after an update | On that computer, check `phd --version`. If it matches Connect, restart Claude Code online in a linked project. Devices updates when the computer reports its version. |
| `unknown option --update`, or another **unknown option** or **unknown command** | `phd` on this computer is older than the instructions you are reading. Open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect#agent) on that computer, copy the first grey command and run it. It updates `phd` and then the skill, so you do not need `phd setup --update` afterwards. |
| “Device is offline. Resume it in Devices.” | Someone chose **Mark offline** for this computer. Open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) and choose **Resume device**. Signing in again does not help, even if an older `phd` suggests it. |
| The download fails with 401 | Refresh [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect) and copy the first command again. It expires after 15 minutes. Paste it all at once. |
| `curl`, `node`, `npm` or `git` cannot be found | Install the missing program on that computer, reopen Terminal and repeat the version checks in [computer setup](05-connect-mac.md). |
| `ENOENT` or missing `package.json` | A local install command points to a folder that is missing. Use **Download and install on macOS or Linux** on Connect. It works in any folder. |
| `EACCES` or permission denied | Copy the complete install command from Connect. It uses your own `.local` folder. Avoid adding `sudo`. |
| `phd: command not found` | Use the commands below. The last one makes every new Terminal window find the agent. |
| The approval code is no longer valid | Start `phd login` again using the address shown on Connect. Approve only the new code that matches your terminal. |
| “The dashboard did not accept this machine's token” | The sign-in of this computer has ended, or someone chose **Revoke** for it. Run `phd login` and approve the computer again. |
| Claude shows the rules of the master project in a new service | The folder is not linked on this computer yet. Run `phd link --all` in the master folder. [Add a service later](13-several-services.md#add-a-service-later) shows each step. |
| Claude cannot see a project | Run `phd status` inside its folder. Check the project name, then run `phd doctor`. If the folder is unlinked, run `phd link` and select the existing project. Reopen Claude Code. |
| You linked the wrong folder | Run `phd unlink` in it. It asks what happens with the project, and your files stay as they are. [Take out a project that was linked by mistake](13-several-services.md#take-out-a-project-that-was-linked-by-mistake) explains the answers. |
| “The project of this folder is not in the dashboard any more” | The project is in the Bin, or was removed for good. Open [Bin](https://phd-engineer-322707862847.asia-south1.run.app/bin) and choose **Restore**. For another project, run `phd link --project` with its short name, such as `proj1`. If the link was a mistake, run `phd unlink` in the folder. |
| “The dashboard does not know the folder … for the project” | The folder has the file of the project, and this computer never linked it, for example after `git clone`. Run `phd link` in the folder that the message names, then the same command again. |
| Claude wrote a page, and **Knowledge → Docs** does not show it | Claude Code can work in a second copy of the folder, for one branch. Its pages reach the dashboard when that branch is merged. Ask Claude to merge it, then run `phd docs sync` in the folder of the project. |
| “This is a second working copy (git worktree)” | Claude Code made a copy of the folder for one branch and works there. The pages of the project come from the folder itself. Merge the branch, then run `phd docs sync` in the folder that the message names. |
| “Your local changes to the following files would be overwritten by merge”, and Git names `.phd/SOP.md` | A rule of the project changed, and `phd` wrote it into this file. What you merge or pull brings the file as well. Nothing of yours is in it. Run `git checkout -- .phd/SOP.md` in the folder of the project, then the same Git command again. |
| “The dashboard did not answer” when Claude Code starts | You are offline, or the server was asleep. Claude works with [the copy on this computer](06-work-with-claude.md#start-claude-while-the-dashboard-does-not-answer). When you are online, ask Claude to read the project again. |
| “The dashboard stopped answering after … files” | The files it counts are done. Check your connection and run the same command again. It goes on from there. |
| “… not sent yet” in `phd status` | A conversation ended without a connection. Start Claude Code in a linked folder, or run `phd sync`. |
| “diverged” in `phd status` or `phd sync` | One conversation went on in two places, so this computer and the dashboard each have lines the other lacks. `phd sync --session` with the number shown prints what to do for each choice: keep this computer’s, or keep the dashboard’s. The longer one comes first. |
| “This session ran in … That folder is not linked to a project of this dashboard” | You asked for one conversation by its number, and its folder has no project here. It stays on this computer. If it belongs to a project, run `phd link` in the folder that the message names, then the same command again. |
| “this conversation is not saved in the dashboard” in Claude Code | You started Claude Code in a folder that has no project. It stays on this computer. [Give the folder a project](07-sessions.md#if-claude-code-says-that-a-conversation-is-not-saved) if you want to keep its conversations in the dashboard. |
| “Background sync is off from now on” | An update ended a check that nobody had asked for. Rules and pages still arrive while you work. [To have it back, switch it on](05-connect-mac.md#control-background-sync). |
| A yellow line after `phd index`: “The index names 24 of 31 features …”, or “This is not the whole project” in **Code** | Your project is larger than the map of the code has room for. The largest folders are in it. Only the folders after the words “nothing of” are not counted in the totals. To choose the features yourself, tell Claude in the project folder: “Write the file `.phd-features.json` with the parts of this project, as a list like `[{ "name": "Checkout", "dirs": ["src/cart"] }]`.” Then run `phd index` again. |
| The project is missing languages | Run `phd index` in the linked folder. Check **Code → Languages** for the source and time. For GitHub, check the repository and account. |
| The project is called a Frappe one and is none, and **Code → Git** stays empty | A `phd` older than 0.3.7 took your folder `apps` for a part of Frappe. [Update the agent](05-connect-mac.md#update-an-existing-agent) and run `phd git` in the linked folder. Then open **Overview → Edit** and untick **Frappe** under **Built on**. |
| GitHub and the device disagree | Check the branch and timestamps. Run `phd git --fetch` on that computer, then use **Code → Git → Check GitHub**. See [how to read the result](06-work-with-claude.md). |
| A private repository is unavailable | Check the assigned account, token expiry and selected repositories in [GitHub accounts](03-github.md). The Mac also needs access through its own Git sign-in. |
| A folder upload stops | Keep the computer awake. Check for an existing version before retrying. Try the unzipped folder and review any rejected paths in [Skills](04-skills.md). |
| **Not saved yet** beside a text you wrote | Your words are kept in this browser for 30 days, but the dashboard does not have them. Check the connection, open the same card, note or page in this browser and save it. |
| A message says that something “is too long” | Nothing was cut and nothing is lost. The message names the text and says how many characters fit. Shorten it, or put a part of it somewhere else, and save again. |
| “What you pasted is too long for this field”, or “This field is full” | The field took the beginning only. After a paste, the message counts what is missing. Shorten the text, or put the rest into a field for longer texts, such as a description. |
| “Someone changed … after you began” | Claude or another person saved a newer text. Open **See the other text**, then choose **Keep my text** and save, or **Use the other text**. |
| “This project was deleted for good” when you save | Somebody deleted the project, and it left the Bin too. This page is an old copy of it. Copy the text you still need before you close it. |
| “A person” beside a line in place of a name | The dashboard does not know who it was. It keeps that since 28 December 2026. [See who did something](10-access.md#see-who-did-something) says what each word means. |
| **Needs attention** in **Settings → Cloud** | The text below the name says what to do. A last line with the name **Not checked** means that the list is not complete. The answers took too long, and the line names what is missing. Further down, **Empty** beside a folder is no fault: the folder appears by itself with its first file. **Unknown** means that the storage could not be asked, or did not answer in time. The line **File storage** says more. |
| A file seems lost | Check search filters, **Drive**, the original card and [Bin](09-files.md). Avoid emptying the Bin while investigating. |

## Help Terminal find the agent

Run these two in any folder.

```sh
export PATH="$HOME/.local/bin:$PATH"
phd doctor
```

If `phd doctor` answers, run this line once. On Linux, write `~/.bashrc` in place of `~/.zshrc`.

```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
```

If the problem persists, keep the exact error message and the step that produced it. Remove any passwords, account tokens, temporary install commands, setup codes and private project details before sharing a screenshot.

## Words you may see

- **Agent** is the `phd` program on your computer.
- **Branch** is a line of work in a Git project. **Commit** is a saved point in its history.
- **Fetch** checks the remote history. It leaves the files you are editing in place.
- **Index** is the dashboard’s map of a project folder at the time the agent examined it.
- **Linked folder** is a folder on this computer associated with one dashboard project.
- **MCP** is the connection that lets an assistant use dashboard tools.
- **Repository** is a project stored with its change history.
- **Session** is one conversation. **SOP** is the list of working rules for a project.
- **Token** is a private key that lets an app act with the permissions you granted.

---

[← Previous](10-access.md)  ·  [Contents](README.md)  ·  [Next · Download a backup of everything →](12-backup.md)
