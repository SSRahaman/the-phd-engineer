[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Give Claude your working rules and a task

Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects) → **My website**. Use **SOP** for rules that should apply every time. Use **Prompt** for what you want to happen today.

## Keep a working rule

1. Select **SOP**. This stands for standard operating procedure. Read the starter steps already there.
2. Scroll to **New step**. Enter a rule you can check, such as “Before changing the website, explain your plan and wait for my approval.”
3. Leave the folder and skill fields blank unless the step is specific to a folder or needs a named skill.
4. Choose **Add step**. Find your new step in the list. Use its pencil to correct it.
5. Choose **Copy for Claude** if you want to paste the rules into a conversation yourself.

![Project SOP showing the existing steps, edit controls and Copy for Claude button](screen%20shots/sop.png)

## Prepare one request

1. Open **Prompt** and read **1. Before work starts**. Check which projects are connected. A connection can bring another project’s context into your request.
2. In **2. Request**, write the result you want. Here is an example you can adapt.

> Look at the “Add a Contact button” card on the My website board. Tell me where the button should go and how you would test it on a phone and a laptop. Wait for my approval before editing any files.

3. Read **3. When work is done**. Choose **Copy whole prompt**. Your latest request saves automatically. Keep older versions in **Knowledge → Notes** if you want a history.
4. Start Claude Code in the [linked folder](05-connect-mac.md). Paste the prompt, review it and send it. Copying by itself does not start a job.
5. After reviewing the plan, tell Claude which changes you approve. Ask for a list of checks and what you still need to try. Review the result on the [board](02-board.md).

## Change a card while Claude works on it

You can move a card or rewrite its text at any time. Claude cannot undo it by accident.

| You | Claude, a moment later | What happens |
| --- | --- | --- |
| Move a card to **Done** | Moves it to **Testing** | The card stays in **Done**. Claude is told where it is and who moved it. |
| Rewrite a description, or a step in **SOP** | Sends a text it began before yours | Your text stays. Claude is given it and asked to add its part. |

This covers the lane, the description and the steps in **SOP**, and the description, the setup steps and the two texts for Claude under **Overview → Edit**. For the title, the tags and the priority, the last change counts.

**If the connection drops** while Claude adds a card or a note, Claude may send it again. Within 10 minutes the dashboard keeps it once. To see what happened to a card, open it and read **History**.

## Choose the skills Claude reads first

A copied prompt has a short list called **Load these skills before you start**. It holds the skills your prompt names, the skills Claude used in this project and the skills that fit its technology. Only published skills are listed, eight at most.

1. Open **Prompt** and look at **Skills used in this project**. A skill that is not in the prompt says why: the skills library has no published skill with this name, or the prompt has its eight already.
2. Choose **Remove** next to a skill that does not belong there. It stays off the list, even when Claude uses it again.
3. Choose **Add back** if you change your mind.

![The skills used in a project. One of them says why it is not in the prompt](screen%20shots/prompt-skills.png)

To ask for one skill by name, type `//` in the request and choose it. When Claude learns something a skill does not hold, the prompt asks it to send a new version. That version waits for the owner.

## Start Claude while the dashboard does not answer

You are on a train, or the dashboard is asleep. Claude Code starts all the same, after four seconds at most, and you see one line:

```text
PhD Engineer: the dashboard did not answer. Claude starts with the copy on this computer, from 3 h ago.
```

- **Claude knows** the open cards, the notes on them, the memory and the last log entries, as they were at that time. It also knows that they may have changed, and is told to ask the dashboard once more before it begins.
- **Until the dashboard answers**, Claude cannot move a card or write in the log. When you are online again, ask it to read the project again and to write down what it did.
- **If Claude then says that it does not have the dashboard’s tools**, type `/mcp` in Claude Code and reconnect **phd**. A conversation that began without a connection does not get them by itself.
- **The conversation is not lost.** It is sent later. [See Sessions](07-sessions.md#if-you-worked-without-a-connection).
- **To read the copy yourself**, run `phd context show` in the project folder. It says how old the copy is. The copy is deleted when you sign out.

No such line appears on a computer that has never synced this project. Claude then starts without the project’s cards.

## Continue a request on another computer

1. In **Prompt → 2. Request**, type your request. Leave out passwords and keys.
2. Look for **Saved to dashboard** before switching computers. On the other computer, sign in with the same account and open the same project and app. Your last saved text appears automatically.
3. To start fresh, clear the box and wait for **Saved to dashboard** again.

![A saved request on the Prompt tab](screen%20shots/draft-ready.png)

**If your Mac shuts down**, another computer can recover only what reached the dashboard. If you saw **Saving…** or **Saved in this browser only**, reopen the original browser profile and project when you can. Choose **Retry** once you are online. Clearing browser data can erase unsent changes.

**“Reload after signing in.”** You were signed out, or somebody else signed in with this browser. Your words are still here. Sign in with your account and reload the page.

**If you change part 1 or 3**, choose **Save**. Until then your changes stay in this browser, and you see **Not saved yet** when you come back.

**If two computers edited the same request**, open **View dashboard draft** and compare the text. Copy anything you want to keep before choosing **Keep my draft** or **Use dashboard draft**.

## See what your computer reported

1. Open Terminal in the linked project folder. Use `phd status` to check the project.
2. Run the following commands to refresh the dashboard’s map of your project and Git information.

```sh
phd index
phd git
```

3. In **Code**, use **Features** for a map of what the project does, **Stack** for its technologies, **Directory** for its file structure and **Git** for the branch, changed files and pull requests. Check the reporting device and time before relying on the display.
4. For a project built on Frappe, open **Code → Frappe** to inspect reported apps. **Code → Rust** shows the Rust workspace. Each view needs relevant information from the device. You can select both under **Built on**.
5. Look in **Activity** for recorded work and **Sessions** for the conversation. If there is no device report, check [Mac setup](05-connect-mac.md).

For a quick planning session you can skip the code views and just use **Board**, **SOP** and **Knowledge**.

## Give each Frappe app its own memory

*For projects built on Frappe. Skip this if yours is not.*

Claude keeps notes about each app beside that app’s code, so it does not have to learn the app again in every conversation.

| Folder | What Claude keeps there |
| --- | --- |
| `.claude` inside your app’s folder | Everything about that one app. What it is for, how its forms connect, what runs by itself and the mistakes to avoid. |
| `.claude` in the main bench folder | What all your apps share. How they depend on each other, the sites and the commands you use. |

1. Open **Code → Frappe**. Find the app you work on and press **Set as project app**. Apps marked **Stock app, read-only** belong to Frappe, so they have no button.
2. Open a new Claude Code session in the linked bench folder on your computer. If the app has no notes yet, Claude is told so and writes them before its first change to the code.
3. When Claude has finished, ask it to save the notes to the app’s Git repository. `bench update` stops while an app has unsaved files.
4. On another computer, run `git pull` in the app’s folder to get the same notes.

![The apps of a practice bench. Sales app is the project app, Stock app has a Set as project app button, and Frappe is read-only](screen%20shots/frappe-apps.png)

**If nothing is created**, run `phd status` in the bench folder. Check that it names this project. Then start a new session.

Each app can use its own GitHub account, and an app that another team works on can have a board of its own. [A Frappe bench and all its apps](14-frappe-bench.md) shows both.

## Read the language percentages

1. Open the project’s **Overview → Full report**, or choose **Code → Languages**.
2. Check **Device index** or **GitHub** above the chart to see which copy it describes. If a device has yet to send results, the app can show the saved GitHub repository automatically.
3. For results from this computer, run `phd index` inside the linked folder. Reload the report. If both sources are available, choose **Show GitHub** or **Show device** to switch. **Refresh GitHub** requests current figures.
4. Read the percentage beside each name. The example below found 62.5% TypeScript, 27.5% Python and 10% CSS. A bigger source file contributes more to the percentage than a smaller one.

![A sample device report showing three languages across 23 source files](screen%20shots/languages.png)

The percentages measure the size of recognized source files in bytes. They say nothing about hours worked or how close the project is to completion. The device skips common build and dependency folders. GitHub classifies its own copy separately. Differences can come from local changes or different counting rules. A **Partial report** means some files could not be counted.

## Check whether a computer is up to date with GitHub

First [save the repository address and account](03-github.md) in the dashboard. On the computer, use the [linked folder](05-connect-mac.md) for that same repository. Your Git branch must track a branch on GitHub.

1. In Terminal inside that folder, run `phd status`. Check the project before continuing.
2. Run `phd git --fetch`. This gets the latest Git history and reports the state of this computer. It leaves your working files in place.
3. Open **Code → Git**. Find the computer by name and check the **Reported** time and branch.
4. Choose **Check GitHub**. Wait for a new **checked** time. The dashboard compares the current GitHub branch with the last report from that computer. Changes on your computer after that report need another refresh.
5. Expand **Committed differences** for files that differ between the saved commits. Expand **Changed files** for edits still on your computer. The lists show names and status, with up to 200 entries in each list.

![Office Mac has one extra commit with a new Contact button and an unsaved-to-Git CSS edit](screen%20shots/git-report.png)

| Result | What it means | What to do |
| --- | --- | --- |
| Up to date at the device report | The commits match and the reported working files were clean. | Check the time. If you edited files later, repeat steps 2–4. |
| Commits match · local edits | Your computer still has changes outside the latest commit. | Review **Changed files**. |
| Device ahead | Your computer has commits the tracked branch lacks. | Review the committed differences before deciding whether to share them. |
| Device behind | GitHub has newer commits. | Save your work and review what changed before updating your local copy. |
| Both sides have new commits | The histories differ on both sides. | Ask for a review before combining work. |
| GitHub changed, fetch failed, or status unknown | The comparison needs newer or more complete information. | Check your connection, repository access and branch, then repeat steps 2–4. |
| No tracking branch | The current local branch has no linked remote branch, or you are viewing a particular commit. | Confirm which branch this project should follow before changing Git settings. |

In **Committed differences**, **A** means added on the device, **M** means modified and **D** means missing on the device compared with the tracked branch. A check never pushes, merges or overwrites your work.

## Ask Claude to keep the instructions current

The standing SOP, project prompts and fetch reminders ask Claude to maintain both kinds of documentation. Try this after a feature change.

> Update the developer page with the change, setup steps and tests. Update the user page with the exact steps and a current screenshot. Review outdated pages. Run phd docs sync and tell me about any conflicts.

Check both audiences in [Knowledge → Docs](08-knowledge.md). A sync confirms that the files agree. Read the pages to check that the instructions still match what the product does.

---

[← Previous](05-connect-mac.md)  ·  [Contents](README.md)  ·  [Next · Find a conversation or continue on another Mac →](07-sessions.md)
