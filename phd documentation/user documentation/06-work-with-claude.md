[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Give Claude your working rules and a task

Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects) → **My website**. Use **SOP** for rules that should apply every time. Use **Prompt** for what you want to happen today.

## Keep a working rule

1. Choose **SOP**. This stands for standard operating procedure. A new project already has some rules, so your list is longer than the one in the picture.
2. Scroll down to **New step**, below the last rule. Type a rule you can check, such as “Run the tests before you say it is finished.”
3. Choose **Add step**. The two small boxes above it can stay empty, unless the rule is for one folder or needs a named skill.

![The SOP tab of a project, with a new rule typed into the box New step](screen%20shots/sop-add-step.webp)

**You should see** your rule at the end of the list. The pencil beside it changes the words, and the bin removes it. To paste the rules into a conversation yourself, choose **Copy for Claude** above the list.

Claude can add and change rules too. Leave the page for another tab or app for more than half a minute, and the new rules are there when you come back. A rule that you are changing stays as you are writing it until you choose **Save step** or **Cancel**.

## Prepare one request

Here is a request that you can adapt.

> Look at the “Add a Contact button” card on the My website board. Tell me where the button should go and how you would test it on a phone and a laptop. Wait for my approval before editing any files.

1. Choose **Prompt**. The parts **1. Before work starts** and **3. When work is done** are written for Claude. They are ready, and you can leave them as they are.
2. Scroll down to **2. Request**. Write the result you want into the box.
3. Scroll up again and choose **Copy whole prompt** at the top. Each button named only **Copy** takes one part.
4. Open Terminal in the [linked folder](05-connect-mac.md). On a Mac, type `cd` and a space, drag the folder from Finder into Terminal and press Return.
5. Type `claude` and press Return. Claude Code starts.
6. Paste the prompt, review it and send it.

![The top of the Prompt tab, with Copy whole prompt above part 1](screen%20shots/prompt-copy.webp)

![The box 2. Request with a request in it, and the words Saved to dashboard above it](screen%20shots/prompt-request.webp)

**You should see** the words **Saved to dashboard** above the box a moment after you stop typing. Your latest request is always kept there. Keep older versions in **Knowledge → Notes** if you want a history.

If the project is connected to others, the prompt names them too. You see them under **Connected projects**.

Copying by itself does not start a job. Claude begins when you send the prompt. **Activity** in the project then shows the request you wrote, without the instructions around it. After reviewing the plan, tell Claude which changes you approve. Ask for a list of checks and what you still need to try. Review the result on the [board](02-board.md).

## Change a card while Claude works on it

You can move a card or rewrite its text at any time. Claude cannot undo it by accident.

| You | Claude, a moment later | What happens |
| --- | --- | --- |
| Move a card to **Done** | Moves it to **Testing** | The card stays in **Done**. Claude is told where it is and who moved it. |
| Rewrite a description, or a step in **SOP** | Sends a text it began before yours | Your text stays. Claude is given it and asked to add its part. |

This covers the lane and the description of a card, the steps in **SOP**, both parts of **Prompt**, your cheatsheets under **Code → Stack**, the notes on a product under **Settings → Resources**, and the project’s description, setup steps and two texts for Claude under **Overview → Edit**. For the title, the tags and the priority of a card, the last change counts.

**If the connection drops** while Claude adds a card or a note, Claude may send it again. Within 10 minutes the dashboard keeps it once. To see what happened to a card, open it and read **History**.

## Choose the skills Claude reads first

A copied prompt has a short list called **Load these skills before you start**. It holds the skills your prompt names, the skills Claude used in this project and the skills that fit its technology. Only published skills are listed, eight at most.

1. Choose **Prompt** and scroll down to **Skills used in this project**.
2. Choose **Remove** beside a skill that does not belong there.
3. If you change your mind, choose **Add back**.

![The skills used in a project, with Remove and Add back. One of them says why it is not in the prompt](screen%20shots/prompt-skills.webp)

**You should see** the words **Removed from the prompt** below the name. The skill stays off the list, even when Claude uses it again. Any other skill that is not in the prompt says why: the skills library has no published skill with this name, or the prompt has its eight already.

To ask for one skill by name, type `//` in the request and choose it. When Claude learns something a skill does not hold, the prompt asks it to send a new version. That version waits for the owner.

## Start Claude while the dashboard does not answer

You are on a train, or the dashboard is asleep. Claude Code starts all the same, after four seconds at most, and you see one line:

> PhD Engineer: the dashboard did not answer. Claude starts with the copy on this computer, from 3 h ago.

- **Claude knows** the open cards, the notes on them, the memory and the last log entries, as they were at that time. It also knows that they may have changed, and is told to ask the dashboard once more before it begins.
- **Until the dashboard answers**, Claude cannot move a card or write in the log. When you are online again, ask it to read the project again and to write down what it did.
- **If Claude then says that it does not have the dashboard’s tools**, type `/mcp` in Claude Code and reconnect **phd**. A conversation that began without a connection does not get them by itself.
- **The conversation is not lost.** It is sent later. [See Sessions](07-sessions.md#if-you-worked-without-a-connection).
- **To read the copy yourself**, run `phd context show` in the project folder. You read the rules, what people wrote on cards, the open cards, the notes and the last entries of the log. It says how old the copy is. The copy is deleted when you sign out.

No such line appears on a computer that has never synced this project. Claude then starts without the project’s cards.

## Continue a request on another computer

1. In **Prompt → 2. Request**, type your request. Leave out passwords and keys.
2. Wait for **Saved to dashboard** above the box, as in the picture under [Prepare one request](#prepare-one-request).
3. On the other computer, sign in with the same account. Open the same project and choose **Prompt**. On a Frappe bench, choose the same app too.

**You should see** your last saved text. To start fresh, clear the box and wait for **Saved to dashboard** again.

**If your Mac shuts down**, another computer can recover only what reached the dashboard. If you saw **Saving…** or **Saved in this browser only**, reopen the original browser profile and project when you can. Choose **Retry** once you are online. Clearing browser data can erase unsent changes.

**“Reload after signing in.”** You were signed out, or somebody else signed in with this browser. Your words are still here. Sign in with your account and reload the page.

**If you change part 1 or 3**, choose **Save**. Until then your changes stay in this browser, and you see **Not saved yet** when you come back.

**If two computers edited the same request**, open **View dashboard draft** and compare the text. Copy anything you want to keep before choosing **Keep my draft** or **Use dashboard draft**.

## See what your computer reported

1. Open Terminal in the linked project folder. On a Mac, type `cd` and a space, drag the folder from Finder into Terminal and press Return.
2. Run `phd status` and check the project beside **this folder**.
3. Run the two commands below. They send the dashboard a map of your project and its Git information.

```sh
phd index
phd git
```

4. Look for a yellow line in the answers. It names what the dashboard did not get, and why. The rest was sent.
5. In the dashboard, open the project and choose **Code**. Check the computer and the time before relying on the display.

| View | What you find there |
| --- | --- |
| **Features** | What the project does, part by part. |
| **Stack** | The technologies and packages it uses. |
| **Languages** | How much of the code is in each language. |
| **Directory** | The folders and their sizes. |
| **Git** | The branch, the changed files and the pull requests. |
| **Frappe** | The apps of a Frappe bench. |
| **Rust** | The parts of a Rust workspace. |

**Frappe** and **Rust** stand there when you select them under **Overview → Edit → Built on**.

Look in **Activity** for recorded work and in **Sessions** for the conversation. If there is no device report, check [Mac setup](05-connect-mac.md).

For a quick planning session you can skip the code views and just use **Board**, **SOP** and **Knowledge**.

## Give each Frappe app its own memory

*For projects built on Frappe. Skip this if yours is not.*

Claude keeps notes about each app beside that app’s code, so it does not have to learn the app again in every conversation.

| Folder | What Claude keeps there |
| --- | --- |
| `.claude` inside your app’s folder | Everything about that one app. What it is for, how its forms connect, what runs by itself and the mistakes to avoid. |
| `.claude` in the main bench folder | What all your apps share. How they depend on each other, the sites and the commands you use. |

### Choose the app

1. Open the project and choose **Code → Frappe**.
2. Find the app you work on and choose **Set as project app**. Apps marked **Stock app, read-only** belong to Frappe, so they have no button.

![The apps of a practice bench. Sales app is the project app, stock app has a button, and Frappe is read-only](screen%20shots/frappe-apps.webp)

**You should see** the words **Project app** beside your app.

### Let Claude write the notes

1. Open a new Claude Code session in the linked bench folder on your computer. If the app has no notes yet, Claude is told so and writes them before its first change to the code.
2. When Claude has finished, ask it to save the notes to the app’s Git repository. `bench update` stops while an app has unsaved files.
3. On another computer, run `git pull` in the app’s folder to get the same notes.

**If nothing is created**, run `phd status` in the bench folder. Check that it names this project. Then start a new session.

Each app can use its own GitHub account, and an app that another team works on can have a board of its own. [A Frappe bench and all its apps](14-frappe-bench.md) shows both.

## Read the language percentages

1. Open the project and choose **Code → Languages**. **Full report** on **Overview** leads there too.
2. Look above the chart. **Device index** describes the copy on a computer, and **GitHub** the copy on GitHub.
3. If both are available, choose **Show GitHub** or **Show device** to switch.

![A report showing three languages across 23 source files, with Show GitHub at the top](screen%20shots/languages.webp)

**You should see** a percentage beside each name. The example found 62.5% TypeScript, 27.5% Python and 10% CSS. A bigger source file contributes more to the percentage than a smaller one.

For new results from this computer, run `phd index` inside the linked folder and load the page again. For GitHub, choose **Refresh GitHub**. If a device has yet to send results, the app can show the saved GitHub repository automatically.

The percentages measure the size of recognized source files in bytes. They say nothing about hours worked or how close the project is to completion. The device skips common build and dependency folders. GitHub classifies its own copy separately. Differences can come from local changes or different counting rules. A **Partial report** means some files could not be counted.

## Check whether a computer is up to date with GitHub

First [save the repository address and account](03-github.md) in the dashboard. On the computer, use the [linked folder](05-connect-mac.md) for that same repository. Its Git branch must track a branch on GitHub. In a folder that came from GitHub with `git clone`, it does.

1. In Terminal inside that folder, run `phd status`. Check the project before continuing.
2. Run `phd git --fetch`. This gets the latest Git history and reports the state of this computer. It leaves your working files in place.
3. Open the project and choose **Code → Git**. Find the computer by name. Check when it **Reported**, and the branch.
4. Choose **Check GitHub**. Wait for the word **checked** and a new time.
5. Choose **Committed differences** to see the files that differ between the saved commits.
6. Choose **Changed files** to see the edits that are still only on your computer.

![Office Mac has one more commit than GitHub, with a new Contact button, and one edit that is in no commit yet](screen%20shots/git-report.webp)

**You should see** one of the results below beside **Check GitHub**. The dashboard compares the current GitHub branch with the last report from that computer. Changes on your computer after that report need another refresh. The lists show names and status, with up to 200 entries in each list.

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

At every start, Claude is told to keep two sets of pages up to date: one for developers and one for the people who use your product. After a change you can also ask for it, for example like this.

> Update the developer page with the change, setup steps and tests. Update the user page with the exact steps and a current screenshot. Review outdated pages. Run phd docs sync and tell me about any conflicts.

Look at both sets in [Knowledge → Docs](08-knowledge.md), under **For developers** and **For users**. A sync confirms only that the files agree. Read the pages to check that they still match what the product does.

---

[← Previous](05-connect-mac.md)  ·  [Contents](README.md)  ·  [Next · Find a conversation or continue on another Mac →](07-sessions.md)
